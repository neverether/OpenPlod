import { useEffect, useRef } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Button } from '@/components/ui/button'
import { useQuestion, type Question } from '@/lib/confirm'
import { t } from '@/i18n'
import './confirm-dialog.css'

/** Shows the question asked with `confirmAction`. */
export function ConfirmDialog() {
  const question = useQuestion()
  return question && <QuestionDialog key={question.id} {...question} />
}

/** Cancel comes first, so every new question starts with the focus on it. */
function QuestionDialog({ message, answer }: Question) {
  const returnFocus = useRef(document.activeElement as HTMLElement | null)
  // Going back leaves the page that asked, so it cancels the question.
  useEffect(() => {
    const cancel = () => answer(false)
    window.addEventListener('popstate', cancel)
    return () => window.removeEventListener('popstate', cancel)
  }, [answer])
  return <Dialog.Root open onOpenChange={() => answer(false)}><Dialog.Portal>
    <Dialog.Overlay className="confirm-dialog-overlay" />
    <Dialog.Content className="confirm-dialog" role="alertdialog" aria-describedby={undefined} onInteractOutside={event => event.preventDefault()}
      onCloseAutoFocus={event => { event.preventDefault(); returnFocus.current?.focus() }}>
      <Dialog.Title>{message}</Dialog.Title>
      <footer>
        <Button variant="outline" onClick={() => answer(false)}>{t('Cancel')}</Button>
        <Button onClick={() => answer(true)}>{t('Continue')}</Button>
      </footer>
    </Dialog.Content>
  </Dialog.Portal></Dialog.Root>
}
