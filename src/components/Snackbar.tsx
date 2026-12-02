import { useEffect, useRef } from 'react'

/**
 * A short message at the bottom of the screen (owner, Dec 3: the red line under Continue "looks like a code").
 * Closes by itself after `ms`, or with the × button. Rendered only while `open`.
 */
export function Snackbar({ open, title, text, onClose, ms = 7000 }: {
  open: boolean; title: string; text: string; onClose: () => void; ms?: number
}) {
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    if (!open) return
    const t = window.setTimeout(() => close.current(), ms)
    return () => window.clearTimeout(t)
  }, [open, text, ms])
  if (!open) return null
  return (
    <div className="snackbar" role="alert">
      <div className="snackbar-body">
        <strong>{title}</strong>
        <span>{text}</span>
      </div>
      <button type="button" className="snackbar-close" aria-label="Close" onClick={onClose}>×</button>
    </div>
  )
}
