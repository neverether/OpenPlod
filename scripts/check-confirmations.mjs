// Runs the built app in a browser that answers every native confirm() with Cancel, as the macOS app
// does, and checks that actions which ask first still work. It starts its own service with an empty
// vault in a temporary folder.
//
//   bun run build && bun run check:confirmations
//
// Uses Google Chrome, or the browser in OPENPLOD_CHROMIUM.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const root = mkdtempSync(join(tmpdir(), 'openplod-confirm-'));
const inbox = join(root, 'inbox');
mkdirSync(inbox);
const samples = 16_000, wav = Buffer.alloc(44 + samples * 2); // one second of silence
wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(samples, 24); wav.writeUInt32LE(samples * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40);
writeFileSync(join(inbox, 'meeting.wav'), wav);

const port = await new Promise(resolve => { const probe = createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); }); });
const origin = `http://127.0.0.1:${port}`;
let output = '';
const service = spawn('bun', ['run', 'src/index.ts'], { env: { PATH: process.env.PATH, HOME: root, PORT: String(port), HOST: '127.0.0.1', DATABASE_URL: join(root, 'vault.db'),
  OPENPLOD_LIBRARY_PATH: join(root, 'recordings'), OPENPLOD_DEVICE_IDENTITY: join(root, 'identity.json'), OPENPLOD_PAIRING_TOKEN: '', PLAUD_SYNC_PATH: inbox } });
for (const stream of [service.stdout, service.stderr]) stream.on('data', data => { output += data; });
const stopped = new Promise(resolve => service.once('exit', resolve));
const api = async (path, init) => {
  const response = await fetch(`${origin}/api${path}`, init && { ...init, headers: { 'Content-Type': 'application/json' } });
  assert(response.ok, `${path}: HTTP ${response.status}`);
  return (await response.json()).data;
};
const recordings = (retention = 'active') => api(`/recordings?retention=${retention}`);

let browser;
try {
  for (let attempt = 0; ; attempt++) {
    try { await api('/recordings'); break; }
    catch (error) { if (attempt === 100 || service.exitCode !== null) throw error; await new Promise(resolve => setTimeout(resolve, 100)); }
  }
  await api('/onboarding/complete', { method: 'POST', body: '{"skipped":true}' });
  await api('/settings/autoTranscribe', { method: 'PUT', body: '{"value":"false"}' });

  browser = await chromium.launch(process.env.OPENPLOD_CHROMIUM ? { executablePath: process.env.OPENPLOD_CHROMIUM } : { channel: 'chrome' });
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const button = name => page.getByRole('button', { name, exact: true });
  const question = page.getByRole('alertdialog');
  const answer = async (text, choice) => {
    await question.filter({ hasText: text }).getByRole('button', { name: choice, exact: true }).click();
    await question.waitFor({ state: 'detached' });
  };

  // Importing a file.
  await page.goto(`${origin}/import`);
  await page.getByRole('checkbox', { name: /meeting\.wav/ }).check();
  await button('Import selected').click();
  await answer('Import 1 selected file', 'Cancel');
  assert.equal((await recordings()).length, 0, 'Cancel must not import the file');
  await button('Import selected').click();
  await answer('Import 1 selected file', 'Continue');
  await page.getByText('Import completed.').waitFor();
  const [recording] = await recordings();
  console.log('PASS import a file');

  // Leaving a note with unsaved changes, by link, from a menu and by opening another note.
  const seeded = spawnSync('bun', ['-e', `new (require('bun:sqlite').Database)(process.argv[1]).run("INSERT INTO transcripts (id, recording_id, full_text) VALUES ('t', ?, 'Saved text')", [process.argv[2]])`, join(root, 'vault.db'), recording.id], { encoding: 'utf8' });
  assert.equal(seeded.status, 0, seeded.stderr);
  const note = await api('/v1/documents/from-transcript', { method: 'POST', body: JSON.stringify({ recordingId: recording.id }) });
  await api('/v1/documents', { method: 'POST', body: JSON.stringify({ title: 'Other note', content: 'Other text', folderId: null, idempotencyKey: crypto.randomUUID() }) });
  const editor = page.getByRole('textbox', { name: 'Markdown content', exact: true });
  const editNote = async () => {
    await page.goto(`${origin}/notes?document=${note.id}`);
    await page.getByRole('radio', { name: 'Markdown', exact: true }).click();
    await editor.fill('Unsaved text');
  };
  await editNote();
  const sourceLink = page.locator('.notes-location').getByRole('link', { name: 'Source transcript' });
  await sourceLink.click();
  await page.keyboard.press('Escape');
  await question.waitFor({ state: 'detached' });
  assert.equal(await editor.inputValue(), 'Unsaved text', 'Escape must keep the changes');
  await sourceLink.click();
  await answer('Leave without saving', 'Continue');
  await page.waitForURL(`${origin}/transcripts/${recording.id}`);
  await editNote();
  await button('Document actions').click();
  await page.getByRole('menuitem', { name: 'Source transcript' }).click();
  await answer('Leave without saving', 'Continue');
  await page.waitForURL(`${origin}/transcripts/${recording.id}`);
  await button('More recording actions').click({ trial: true }); // The menu must not keep blocking the page.
  await editNote();
  const otherNote = page.locator('.notes-list-item').filter({ hasText: 'Other note' });
  await otherNote.click();
  await answer('Discard the unsaved changes', 'Cancel');
  await page.reload();
  await page.getByText('Unsaved draft recovered').waitFor();
  await otherNote.click();
  await answer('Discard the unsaved changes', 'Continue');
  await page.locator('.notes-document-body').getByText('Other text').waitFor();
  await editNote();
  assert.equal(await page.getByText('Unsaved draft recovered').count(), 0);
  console.log('PASS leave a note with unsaved changes');

  // Restoring an older version, asked from inside another dialog.
  await editor.fill('Second version');
  await button('Save note').click();
  await button('Document actions').click();
  await page.getByRole('menuitem', { name: 'Note history' }).click();
  await page.getByRole('dialog').getByRole('button', { name: new RegExp(`^Revision ${note.revision}\\b`) }).click();
  await button('Restore version').click();
  await answer('Restore this content', 'Cancel');
  await page.waitForFunction(() => document.activeElement.textContent === 'Restore version'); // The focus returns.
  await button('Restore version').click();
  await answer('Restore this content', 'Continue');
  await page.waitForFunction(saved => document.querySelector('[aria-label="Markdown content"]')?.value === saved, note.content);
  console.log('PASS restore an older version of a note');

  // Moving a recording to Trash, then deleting it. Search stays closed during a question, and Back cancels it.
  const openRecording = async () => {
    await page.goto(`${origin}/transcripts`);
    await page.locator(`a[href^="/transcripts/${recording.id}"]`).first().click();
  };
  const moveToTrash = async () => {
    await button('More recording actions').click();
    await page.getByRole('menuitem', { name: 'Move to Trash' }).click();
    await question.waitFor();
  };
  await openRecording();
  await moveToTrash();
  await page.keyboard.press('Control+k');
  assert.equal(await page.getByRole('dialog').count(), 0, 'Search must not open behind a question');
  await page.goBack();
  await question.waitFor({ state: 'detached' });
  assert.equal((await recordings()).length, 1, 'Back must not move the recording to Trash');
  await openRecording();
  await moveToTrash();
  await answer('Move this recording to Trash', 'Continue');
  await page.waitForURL(`${origin}/`);
  assert.equal((await recordings('trash')).length, 1);
  await page.goto(`${origin}/?view=trash`);
  const remove = page.getByRole('button', { name: /^Permanently delete / });
  await remove.click();
  await answer('Permanently delete this recording', 'Cancel');
  assert.equal((await recordings('trash')).length, 1, 'Cancel must keep the recording');
  await remove.click();
  await answer('Permanently delete this recording', 'Continue');
  await remove.waitFor({ state: 'detached' });
  assert.equal((await recordings('trash')).length, 0);
  console.log('PASS move a recording to Trash and delete it');
  assert.deepEqual(errors, []);
} catch (error) {
  console.error(output.trim().split('\n').slice(-15).join('\n'));
  throw error;
} finally {
  await browser?.close();
  service.kill();
  await stopped;
  rmSync(root, { recursive: true, force: true });
}
