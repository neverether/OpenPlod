import { afterEach, expect, spyOn, test } from 'bun:test'
import { api } from './api'

const original = globalThis.fetch
afterEach(() => { globalThis.fetch = original })

test('an import survives a status check that times out while the service is busy', async () => {
  const replies: (() => Response)[] = [
    () => Response.json({ success: true, data: { id: 'job' } }),
    () => { throw new Error('request timed out') },
    () => Response.json({ success: true, data: { state: 'complete', result: { recording: { id: 'saved' } } } }),
  ]
  globalThis.fetch = (async () => replies.shift()!()) as unknown as typeof fetch
  const timeout = spyOn(AbortSignal, 'timeout').mockReturnValueOnce(AbortSignal.abort())
  try { expect(await api.importDeviceRecording(1)).toBe('saved') }
  finally { timeout.mockRestore() }
})
