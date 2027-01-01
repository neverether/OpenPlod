import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The programs are shell scripts, and the engine reads its folders when it loads, so it runs in its own process.
test.skipIf(process.platform === 'win32')('large models run from the user\'s folder first, then the app\'s, and a missing one is named', () => {
  const root = mkdtempSync(join(tmpdir(), 'openplod-whisper-test-'));
  try {
    const mine = join(root, 'mine'), app = join(root, 'app'), bin = join(root, 'bin'), used = join(root, 'used.txt'), audio = join(root, 'audio.ogg');
    for (const folder of [mine, app, bin]) mkdirSync(folder);
    for (const path of [join(mine, 'ggml-large-v3-turbo.bin'), join(app, 'ggml-large-v3-turbo.bin'), join(app, 'ggml-large-v3.bin'), audio]) writeFileSync(path, '');
    const program = (name: string, script: string) => { writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`); chmodSync(join(bin, name), 0o755); };
    program('ffmpeg', 'exit 0');
    program('whisper-cli', `echo "$2" >> "${used}"
while [ "$1" != -of ]; do shift; done
echo '{"transcription":[{"text":" Hello","offsets":{"from":0,"to":900}}]}' > "$2.json"`);
    const transcribe = (model: string) => {
      const script = `import { WhisperEngine } from ${JSON.stringify(join(import.meta.dir, 'whisper.ts'))};
        console.log(JSON.stringify(await new WhisperEngine().transcribeFile(${JSON.stringify(audio)}, { model: ${JSON.stringify(model)} })));`;
      const run = Bun.spawnSync([process.execPath, '-e', script], { env: { ...process.env, HOME: root, PATH: `${bin}:${process.env.PATH}`,
        WHISPER_BIN: join(bin, 'whisper-cli'), WHISPER_MODELS_DIR: mine, OPENPLOD_DEFAULT_WHISPER_MODELS_DIR: app } });
      return JSON.parse(run.stdout.toString()) as { success: boolean; fullText: string; error?: string };
    };
    expect(transcribe('large-v3-turbo')).toMatchObject({ success: true, fullText: 'Hello' });
    expect(transcribe('large-v3')).toMatchObject({ success: true, fullText: 'Hello' });
    expect(transcribe('medium')).toMatchObject({ success: false, error: expect.stringContaining('ggml-medium.bin') });
    expect(readFileSync(used, 'utf8').trim().split('\n')).toEqual([join(mine, 'ggml-large-v3-turbo.bin'), join(app, 'ggml-large-v3.bin')]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
