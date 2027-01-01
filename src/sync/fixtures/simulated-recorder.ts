/**
 * Stands in for `plaud-bridge connect` with a recorder behind it, so tests run the real connection,
 * encryption, download, decoding and import code. It follows the protocol the service implements; it
 * cannot show that a real recorder behaves the same way.
 *
 * Usage: bun simulated-recorder.ts <folder> connect <identifier>
 * The folder holds `recorder.json` and the recordings, and receives `commands.log`.
 */
import { constants, createPrivateKey, privateDecrypt, publicEncrypt, randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';

export interface RecorderSetup {
  bindingToken: string;
  recordings: { sessionId: number; file: string }[];
  /** Lose the Bluetooth connection once, after sending this many bytes of a recording. */
  disconnectAfter?: number;
}

if (import.meta.main) {
  const folder = process.argv[2]!;
  const setup = JSON.parse(readFileSync(join(folder, 'recorder.json'), 'utf8')) as RecorderSetup;
  const recordings = setup.recordings.map(item => ({ ...item, bytes: readFileSync(join(folder, item.file)) }));
  const emit = (event: object) => process.stdout.write(`${JSON.stringify(event)}\n`);
  const sendRaw = (packet: Uint8Array) => emit({ event: 'packet', data: Buffer.from(packet).toString('base64') });
  const log = (line: string) => appendFileSync(join(folder, 'commands.log'), `${line}\n`);

  const material = randomBytes(56);
  const cipher = () => chacha20poly1305(material.subarray(0, 32), material.subarray(32, 44), material.subarray(44, 56));
  let sent = 0, publicKey = Buffer.alloc(0), encrypted = false;
  const send = (packet: Uint8Array) => {
    const counter = Buffer.alloc(4); counter.writeUInt32LE(sent++);
    sendRaw(cipher().encrypt(Buffer.concat([counter, packet])));
  };
  const control = (opcode: number, payload: Uint8Array) => {
    const head = Buffer.from([1, 0, 0]); head.writeUInt16LE(opcode, 1); send(Buffer.concat([head, payload]));
  };
  const uint32 = (value: number) => { const bytes = Buffer.alloc(4); bytes.writeUInt32LE(value); return bytes; };

  const handshake = (packet: Buffer) => {
    const opcode = packet.readUInt16LE(0), last = packet[3] === packet[2]! - 1;
    if (opcode === 0xfe10 && last) sendRaw(Buffer.from([0x11, 0xfe]));
    if (opcode !== 0xfe12) return;
    publicKey = Buffer.concat([publicKey, packet.subarray(4)]);
    if (!last) return;
    const wrapped = publicEncrypt({ key: publicKey.toString(), padding: constants.RSA_PKCS1_PADDING },
      Buffer.concat([material, cipher().encrypt(Buffer.from('PLAUD.AI'))]));
    encrypted = true;
    for (let index = 0; index < 3; index++) sendRaw(Buffer.concat([Buffer.from([0x12, 0xfe, 3, index]), wrapped.subarray(index * 100, (index + 1) * 100)]));
  };

  const command = (packet: Buffer) => {
    const opcode = packet.readUInt16LE(1), payload = packet.subarray(3);
    if (opcode === 1) {
      const accepted = payload.subarray(3).toString().startsWith(setup.bindingToken);
      log('handshake');
      control(1, Buffer.from([accepted ? 0 : 2, 20, 0, 0, 0, 1, 0, 0, 1]));
    } else if (opcode === 26) {
      log('list');
      const count = Buffer.from([recordings.length, 0, 0, 0]);
      control(26, Buffer.concat([payload.subarray(0, 4), count, ...recordings.map(item =>
        Buffer.concat([uint32(item.sessionId), uint32(item.bytes.length), Buffer.from([0, 0])]))]));
    } else if (opcode === 28) {
      const sessionId = payload.readUInt32LE(0), offset = payload.readUInt32LE(4), end = payload.readUInt32LE(8);
      log(`download ${sessionId} from ${offset}`);
      const { bytes } = recordings.find(item => item.sessionId === sessionId)!;
      const disconnected = join(folder, 'disconnected');
      const stop = setup.disconnectAfter !== undefined && !existsSync(disconnected) ? setup.disconnectAfter : Infinity;
      control(28, Buffer.concat([uint32(sessionId), Buffer.from([0])]));
      for (let position = offset; position < end; position += 200) {
        if (position - offset >= stop) {
          writeFileSync(disconnected, '');
          setTimeout(() => emit({ event: 'closed', reason: 'disconnected' }), 200);
          return;
        }
        const chunk = bytes.subarray(position, Math.min(end, position + 200));
        send(Buffer.concat([Buffer.from([2]), uint32(sessionId), uint32(position), Buffer.from([chunk.length]), chunk]));
      }
      control(29, Buffer.concat([uint32(sessionId), Buffer.from([0, 0])]));
    } else log(`unexpected command ${opcode}`);
  };

  /** The bridge unwraps keys itself, because Bun refuses this padding. */
  const unwrap = (data: string, key: string) => {
    const padded = privateDecrypt({ key: createPrivateKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'pkcs1' }), padding: constants.RSA_NO_PADDING }, Buffer.from(data, 'base64'));
    return padded.subarray(padded.indexOf(0, 2) + 1).toString('base64');
  };

  emit({ event: 'ready' });
  createInterface({ input: process.stdin }).on('line', line => {
    const request = JSON.parse(line) as { id: number; op: string; data: string; key: string };
    if (request.op === 'rsa-decrypt') { emit({ event: 'reply', id: request.id, ok: true, data: unwrap(request.data, request.key) }); return; }
    const packet = Buffer.from(request.data, 'base64');
    emit({ event: 'reply', id: request.id, ok: true });
    if (!encrypted) handshake(packet);
    else command(Buffer.from(cipher().decrypt(packet)).subarray(4));
  }).on('close', () => process.exit(0));
}
