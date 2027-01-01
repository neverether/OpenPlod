import { afterEach, beforeAll, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../db/client';
import { initializeDatabase } from '../db/setup';
import { recordings, transcripts } from '../db/schema';
import { saveGeneratedTranscript } from '../library/transcript-history';
import { writeStoredCloudToken } from '../sync/plaud-cloud';
import app from './plaud';

const originalFetch = globalThis.fetch;
const previousLibraryPath = process.env.OPENPLOD_LIBRARY_PATH;
const token = `header.${Buffer.from(JSON.stringify({ sub: 'fixture-owner' })).toString('base64url')}.signature`;
const serial = '8810000000000001';
const created: string[] = [];

beforeAll(() => initializeDatabase());
afterEach(async () => {
  globalThis.fetch = originalFetch;
  // Test files share one database, so remove these rows and, with them, their transcripts.
  await db.delete(recordings).where(inArray(recordings.id, created.splice(0)));
  if (previousLibraryPath === undefined) delete process.env.OPENPLOD_LIBRARY_PATH;
  else process.env.OPENPLOD_LIBRARY_PATH = previousLibraryPath;
});

/** A linked account holding one recording. */
async function linkAccount(cloudId: string, start: number, recorder = serial) {
  process.env.OPENPLOD_LIBRARY_PATH = join(mkdtempSync(join(tmpdir(), 'openplod-cloud-import-')), 'recordings');
  await writeStoredCloudToken(token);
  const requested: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input); requested.push(url);
    if (url.includes('/file/simple/web')) return Response.json({ status: 0, data_file_list: [
      { id: cloudId, filename: 'Meeting', start_time: start * 1000 + 400, duration: 1000, serial_number: recorder },
    ] });
    if (url.includes('/file/temp-url/')) return Response.json({ status: 0, temp_url: 'https://audio.invalid/file' });
    if (url.includes('/ai/transsumm/')) return Response.json({ status: 1, data_result: [{ start_time: 0, end_time: 900, content: 'From Plaud', speaker: 'Speaker 1' }] });
    return new Response(`audio ${cloudId}`);
  }) as typeof fetch;
  return requested;
}

/** A recording fetched over Bluetooth before its real start time was stored. */
async function saveDeviceCopy(start: number) {
  const [row] = await db.insert(recordings).values({ filePath: `/vault/${start}.m4a`, recordingType: 'other', recordedAt: '2026-12-31T00:00:00.000Z',
    sourceProvider: 'plaud', sourceTransport: 'ble', sourceRecordingId: `${serial}:${start}` }).returning({ id: recordings.id });
  created.push(row!.id);
  return row!.id;
}

async function saveCloudCopy(cloudId: string, start: number) {
  const [row] = await db.insert(recordings).values({ filePath: `/vault/${cloudId}.ogg`, recordingType: 'other', recordedAt: new Date(start * 1000).toISOString(),
    sourceProvider: 'plaud', sourceTransport: 'cloud', sourceRecordingId: cloudId }).returning({ id: recordings.id });
  created.push(row!.id);
  return row!.id;
}

async function importAll() {
  const started = await (await app.request('/cloud/import', { method: 'POST', body: '{}' })).json() as { data: { id: string } };
  for (;;) {
    const { data } = await (await app.request(`/cloud/import/${started.data.id}`)).json() as { data: { state: string; imported: { recordingId: string; added: boolean }[] } };
    if (data.state !== 'running') return data;
    await Bun.sleep(5);
  }
}
const transcriptOf = async (id: string) => (await db.select().from(transcripts).where(eq(transcripts.recordingId, id)))[0]?.fullText;
const listedId = async () => ((await (await app.request('/cloud')).json()) as { data: { recordings: { recordingId: string }[] } }).data.recordings[0]!.recordingId;

test('a cloud import keeps the Bluetooth copy and adds the Plaud transcript it lacks', async () => {
  const start = 1_798_100_000, requested = await linkAccount('f_bluetooth_first', start), id = await saveDeviceCopy(start);
  expect(await listedId()).toBe(id);
  expect(await importAll()).toMatchObject({ state: 'complete', imported: [{ recordingId: id, added: false }] });
  expect(requested.some(url => url.includes('temp-url'))).toBe(false);
  expect(await transcriptOf(id)).toBe('From Plaud');
});

test.each([['ten seconds later', serial, 10], ['at the same time on another recorder', '8810000000000002', 0]] as const)(
  'a cloud import adds a separate recording made %s', async (_case, recorder, later) => {
    const start = 1_798_150_000 + later, cloudId = `f_separate_${later}`;
    await linkAccount(cloudId, start, recorder);
    const id = await saveDeviceCopy(1_798_150_000), job = await importAll();
    created.push(...job.imported.map(item => item.recordingId));
    expect(job).toMatchObject({ state: 'complete', imported: [{ added: true }] });
    expect(await transcriptOf(job.imported[0]!.recordingId)).toBe('From Plaud');
    expect(await transcriptOf(id)).toBeUndefined();
  });

test.each(['Bluetooth', 'cloud'])('a cloud import does not replace a transcript made here for a %s copy', async source => {
  const start = source === 'cloud' ? 1_798_200_000 : 1_798_250_000, cloudId = `f_local_transcript_${source}`;
  await linkAccount(cloudId, start);
  const id = source === 'cloud' ? await saveCloudCopy(cloudId, start) : await saveDeviceCopy(start);
  saveGeneratedTranscript({ recordingId: id, fullText: 'Made here', segments: [], wordCount: 2, speakerCount: null, confidence: null });
  expect(await importAll()).toMatchObject({ state: 'complete', imported: [{ recordingId: id, added: false }] });
  expect(await transcriptOf(id)).toBe('Made here');
});

test('a recording already saved both ways stays linked to its cloud copy', async () => {
  const start = 1_798_300_000; await linkAccount('f_saved_twice', start); const deviceId = await saveDeviceCopy(start);
  const id = await saveCloudCopy('f_saved_twice', start);
  expect(await listedId()).toBe(id);
  expect(await importAll()).toMatchObject({ state: 'complete', imported: [{ recordingId: id, added: false }] });
  expect(await transcriptOf(id)).toBe('From Plaud');
  expect(await transcriptOf(deviceId)).toBeUndefined();
});
