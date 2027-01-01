/**
 * Plaud recorders write a second logical stream next to the Opus audio. Its
 * first packet starts with "PLAUD.AI". Players skip it, but Deepgram answers
 * the whole file with HTTP 400.
 */
const MARKER = 'PLAUD.AI';
const HEADER_BYTES = 27;
const BEGINNING_OF_STREAM = 0x02;

/**
 * Returns the same audio without that stream. Pages are copied unchanged, so
 * nothing is re-encoded. A file without that stream, or one that is not made of
 * whole Ogg pages (another format, or cut off inside a page), is returned as is.
 */
export function withoutPlaudStream(file: Buffer): Buffer {
  const kept: Buffer[] = [];
  const extra = new Set<number>();
  let start = 0;
  while (start < file.length) {
    if (start + HEADER_BYTES > file.length || file.toString('latin1', start, start + 4) !== 'OggS') return file;
    const body = start + HEADER_BYTES + file.readUInt8(start + 26);
    if (body > file.length) return file;
    let end = body;
    for (let index = start + HEADER_BYTES; index < body; index += 1) end += file.readUInt8(index);
    if (end > file.length) return file;
    const serial = file.readUInt32LE(start + 14);
    const first = (file.readUInt8(start + 5) & BEGINNING_OF_STREAM) !== 0;
    if (first && file.toString('latin1', body, Math.min(end, body + MARKER.length)) === MARKER) extra.add(serial);
    if (!extra.has(serial)) kept.push(file.subarray(start, end));
    start = end;
  }
  return extra.size > 0 ? Buffer.concat(kept) : file;
}
