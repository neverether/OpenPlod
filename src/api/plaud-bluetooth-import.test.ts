import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { constants, generateKeyPairSync, publicEncrypt, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { chacha20 } from '@noble/ciphers/chacha.js';
import { like } from 'drizzle-orm';
import { db } from '../db/client';
import { initializeDatabase } from '../db/setup';
import { recordings } from '../db/schema';
import type { RecorderSetup } from '../sync/fixtures/simulated-recorder';
import app from './plaud';

const serial = '88100000000000B1', bindingToken = 'simulated-owner', start = 1_798_400_000;
const settings = ['OPENPLOD_LIBRARY_PATH', 'OPENPLOD_DEVICE_IDENTITY', 'OPENPLOD_BLE_BRIDGE'] as const;
const previous = settings.map(name => process.env[name]);
const keys = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs1', format: 'der' } });
let root = '';

beforeAll(() => initializeDatabase());
afterEach(async () => {
  await db.delete(recordings).where(like(recordings.sourceRecordingId, `${serial}:%`));
  settings.forEach((name, index) => { if (previous[index] === undefined) delete process.env[name]; else process.env[name] = previous[index]; });
  rmSync(root, { recursive: true, force: true });
});

/** Six seconds of Opus audio, encrypted the way the recorder stores it. */
function recordAudio() {
  const ogg = join(root, 'spoken.ogg');
  const made = Bun.spawnSync(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'anoisesrc=duration=6:sample_rate=48000', '-ac', '1', '-c:a', 'libopus', '-b:a', '128k', ogg]);
  if (made.exitCode !== 0) throw new Error(made.stderr.toString());
  const audio = readFileSync(ogg), key = randomBytes(32), nonce = randomBytes(12), header = Buffer.alloc(512);
  header.write('PLAUD.AI');
  for (const [offset, value] of [[8, 1], [10, 512], [48, 1], [50, 1], [52, 1]] as const) header.writeUInt16LE(value, offset);
  nonce.copy(header, 132);
  publicEncrypt({ key: keys.publicKey, padding: constants.RSA_PKCS1_PADDING }, key).copy(header, 256);
  return { audio, stored: Buffer.concat([header, chacha20(key, nonce, audio)]) };
}

/** A recorder in range holding one recording, and this computer authorized for it. */
function connectRecorder(stored: Buffer, options: Partial<RecorderSetup> = {}) {
  writeFileSync(join(root, 'recording.plaud'), stored);
  writeFileSync(join(root, 'recorder.json'), JSON.stringify({ bindingToken, recordings: [{ sessionId: start, file: 'recording.plaud' }], ...options }));
  const bridge = join(root, 'plaud-bridge');
  writeFileSync(bridge, `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dir, '../sync/fixtures/simulated-recorder.ts')}" "${root}" "$@"\n`);
  chmodSync(bridge, 0o755);
  const identity = join(root, 'identity.json');
  writeFileSync(identity, JSON.stringify({ identifier: 'AA:BB:CC:DD:EE:FF', serial, bindingToken, signature: randomBytes(256).toString('base64'),
    publicKey: keys.publicKey, privateKey: keys.privateKey.toString('base64') }), { mode: 0o600 });
  process.env.OPENPLOD_LIBRARY_PATH = join(root, 'vault', 'recordings');
  process.env.OPENPLOD_DEVICE_IDENTITY = identity;
  process.env.OPENPLOD_BLE_BRIDGE = bridge;
}

async function importRecording() {
  const started = await (await app.request('/device-import', { method: 'POST', body: JSON.stringify({ sessionId: start, confirm: true }) })).json() as { data: { id: string } };
  for (;;) {
    const { data } = await (await app.request(`/device-import/${started.data.id}`)).json() as { data: { state: string; error?: string; progress?: { resumedBytes: number }; result?: { added: boolean } } };
    if (data.state !== 'running') return data;
    await Bun.sleep(10);
  }
}
const saved = () => db.select().from(recordings).where(like(recordings.sourceRecordingId, `${serial}:%`));
const commands = () => readFileSync(join(root, 'commands.log'), 'utf8').trim().split('\n');
const unfinished = () => readdirSync(join(root, 'vault', 'incoming', 'plaud-resume'));

// Needs ffmpeg, which CI installs, and a shell script in place of the bridge.
describe.skipIf(!Bun.which('ffmpeg') || process.platform === 'win32')('importing from a simulated recorder', () => {
  test('a dropped connection resumes, and the recording is saved once with its audio and real start time', async () => {
    root = mkdtempSync(join(tmpdir(), 'openplod-bluetooth-'));
    const { audio, stored } = recordAudio();
    connectRecorder(stored, { disconnectAfter: 40_000 });

    const job = await importRecording();
    expect(job).toMatchObject({ state: 'complete', result: { added: true }, progress: { stage: 'complete', receivedBytes: stored.length, totalBytes: stored.length } });
    expect(job.progress!.resumedBytes).toBeGreaterThan(0);
    const [recording] = await saved();
    expect(recording).toMatchObject({ recordedAt: new Date(start * 1000).toISOString(), durationSeconds: 6 });
    const originals = join(dirname(recording!.filePath), 'originals', recording!.id);
    expect(readFileSync(join(originals, 'decoded-original.ogg'))).toEqual(audio);
    expect(readFileSync(join(originals, 'device-original.plaud'))).toEqual(stored);
    expect(unfinished()).toEqual([]);

    expect(await importRecording()).toMatchObject({ state: 'complete', result: { added: false } });
    expect(await saved()).toHaveLength(1);
    // The second connection continued from saved bytes, and the recorder was only ever asked to list and send.
    const sent = commands(), offsets = sent.flatMap(line => /^download \d+ from (\d+)$/.exec(line)?.[1] ?? []).map(Number);
    expect(offsets[0]).toBe(0);
    expect(offsets[1]).toBeGreaterThan(0);
    expect(sent.filter(line => !/^(handshake|list|download )/.test(line))).toEqual([]);
  }, 30_000);

  test('audio damaged on the way is refused and nothing is added to the library', async () => {
    root = mkdtempSync(join(tmpdir(), 'openplod-bluetooth-'));
    const { stored } = recordAudio();
    stored[stored.length - 100]! ^= 1;
    connectRecorder(stored);
    expect(await importRecording()).toMatchObject({ state: 'failed', error: 'Ogg checksum mismatch' });
    expect(await saved()).toEqual([]);
    expect(existsSync(process.env.OPENPLOD_LIBRARY_PATH!) ? readdirSync(process.env.OPENPLOD_LIBRARY_PATH!) : []).toEqual([]);
  }, 30_000);
});
