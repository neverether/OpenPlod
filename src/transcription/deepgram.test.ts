import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DeepgramEngine } from './deepgram';

/** One Ogg page. The checksum is left at zero because pages are only copied. */
function page(serial: number, body: string, flags = 0): Buffer {
  const header = Buffer.alloc(27);
  header.write('OggS', 0, 'latin1'); header.writeUInt8(flags, 5); header.writeUInt32LE(serial, 14);
  const lacing: number[] = [];
  let rest = body.length;
  while (rest >= 255) { lacing.push(255); rest -= 255; }
  lacing.push(rest);
  header.writeUInt8(lacing.length, 26);
  return Buffer.concat([header, Buffer.from(lacing), Buffer.from(body, 'latin1')]);
}
const head = page(1, 'OpusHead', 2), tags = page(1, 'OpusTags'), audio = page(1, 'x'.repeat(600)), last = page(1, 'end', 4);
const marker = page(2, `PLAUD.AI${'\0'.repeat(292)}`, 2), markerData = page(2, '\0'.repeat(23), 4);

const plain = Buffer.concat([head, tags, audio, last]);
const truncated = Buffer.concat([head, marker, tags, audio.subarray(0, 100)]);

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

test.each([
  ['a Plaud recording without its extra stream', Buffer.concat([head, marker, tags, audio, last, markerData]), plain],
  ['an ordinary Ogg file unchanged', plain, plain],
  ['a cut-off recording unchanged', truncated, truncated],
  ['another format unchanged', Buffer.from('ID3 audio'), Buffer.from('ID3 audio')],
])('Deepgram receives %s, and the saved file stays as it was', async (_case, original, expected) => {
  const root = mkdtempSync(join(tmpdir(), 'openplod-deepgram-'));
  try {
    const path = join(root, 'recording.ogg');
    writeFileSync(path, original);
    let sent: Buffer | null = null;
    globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
      sent = Buffer.from(init.body as Uint8Array);
      return Response.json({ results: { channels: [{ alternatives: [{ transcript: 'Hello', words: [] }] }] } });
    }) as unknown as typeof fetch;
    // The saved transcript must name the model that was used, not always nova-2.
    expect(await new DeepgramEngine('key').transcribeFile(path, { model: 'nova-3' })).toMatchObject({ success: true, fullText: 'Hello', metadata: { model: 'nova-3' } });
    expect(sent!).toEqual(expected);
    expect(readFileSync(path)).toEqual(original);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
