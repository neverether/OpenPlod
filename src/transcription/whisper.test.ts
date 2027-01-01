import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { speechCapabilities, speechLanguages, timestampGranularity } from '../ai/capabilities';
import { speechPrices } from '../ai/pricing';
import { resolveWhisperModel } from './whisper';

describe('Whisper model selection', () => {
  test('every selectable model has languages, timestamps and a price', () => {
    for (const model of speechCapabilities.whisper.models) {
      expect(speechLanguages('whisper', model)).not.toBeNull();
      expect(timestampGranularity('whisper', model)).toBe('segment');
      expect(speechPrices.whisper[model]?.usdPerMinute).toBe(0);
    }
  });

  test('uses the first folder that holds the model and skips unset folders', () => {
    const chosen = join('chosen', 'ggml-large-v3-turbo.bin'), fallback = join('fallback', 'ggml-large-v3-turbo.bin');
    const files = new Set([chosen, fallback]);
    const resolve = (model: string, folders: (string | undefined)[]) => resolveWhisperModel(model, folders, path => files.has(path));
    expect(resolve('large-v3-turbo', ['chosen', 'fallback'])).toBe(chosen);
    expect(resolve('large-v3-turbo', ['', undefined, 'fallback'])).toBe(fallback);
    expect(resolve('large-v3', ['chosen', 'fallback'])).toBeNull();
    files.delete(chosen);
    expect(resolve('large-v3-turbo', ['chosen', 'fallback'])).toBe(fallback);
  });
});
