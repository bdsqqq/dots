import { useEffect, useRef, type ReactNode } from 'react'

/**
 * A modal that is open while it is mounted. It never closes itself on an outcome: the caller decides,
 * so a failed action can leave it open with what was typed. Escape and the backdrop ask to dismiss.
 */
export function Dialog({ label, onDismiss, children, className }: { label: string; onDismiss: () => void; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    if (!dialog.open) dialog.showModal()
    return () => { if (dialog.open) dialog.close() }
  }, [])
  return (
    <dialog ref={ref} className={'dialog ' + (className ?? '')} aria-label={label}
      onCancel={event => { event.preventDefault(); onDismiss() }}
      onClick={event => { if (event.target === ref.current) onDismiss() }}>
      {children}
    </dialog>
  )
}
