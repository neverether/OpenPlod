import { useSyncExternalStore } from 'react'

export interface Question { id: number; message: string; answer: (confirmed: boolean) => void }

let question: Question | null = null
let asked = 0
const listeners = new Set<() => void>()
const show = (next: Question | null) => { question = next; for (const listener of listeners) listener() }

/**
 * Asks the user to confirm, in place of `window.confirm`. The macOS app's web view cannot show the
 * browser's own dialog and answers "Cancel" without asking. Asking again while a question is open
 * cancels the first one.
 */
export const confirmAction = (message: string) => new Promise<boolean>(resolve => {
  question?.answer(false)
  show({ id: ++asked, message, answer: confirmed => { show(null); resolve(confirmed) } })
})

/** The open question, if any. */
export const useQuestion = () => useSyncExternalStore(
  listener => { listeners.add(listener); return () => { listeners.delete(listener) } }, () => question)
