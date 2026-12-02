import { useEffect, useRef, useState, useSyncExternalStore } from 'react'

// Every part of the application saves by itself (owner, Dec 3: "why do I need to click save, it should be automatic").
// A part saves AUTO_SAVE_MS after the student stops changing it, and right away when they leave the part. Saves run
// one after another, never at the same time. What is typed is always saved (a value the database cannot take yet is
// saved as empty); what is still missing or wrong is shown only when the student tries to go to the next part
// (owner, Dec 3: "just save it always and let them know when they try to click to the next page").

const AUTO_SAVE_MS = 1200

/** What is still missing in each part, for the Continue button (set by the part, read by ApplicationPage). */
export interface StepProblem { text: string; field?: string }
const problems: Record<string, StepProblem | null> = {}
const listeners = new Set<() => void>()
let version = 0
// eslint-disable-next-line react-refresh/only-export-components
export function useStepProblem(step: string, problem: string | StepProblem | null) {
  const text = problem == null ? null : typeof problem === 'string' ? problem : problem.text
  const field = problem != null && typeof problem !== 'string' ? problem.field : undefined
  useEffect(() => {
    const cur = problems[step]
    if ((cur?.text ?? null) !== text || cur?.field !== field) {
      problems[step] = text == null ? null : { text, field }
      version++
      listeners.forEach((l) => l())
    }
  }, [step, text, field])
  useEffect(() => () => { problems[step] = null; version++; listeners.forEach((l) => l()) }, [step])
}
// eslint-disable-next-line react-refresh/only-export-components
export function useStepProblems(): Record<string, StepProblem | null> {
  useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, () => version)
  return problems
}

export interface SaveState {
  busy: boolean
  message: { kind: 'ok' | 'error'; text: string } | null
  run: (fn: () => Promise<void>) => Promise<void>
  fail: (text: string) => void
}

// eslint-disable-next-line react-refresh/only-export-components
export function useSave(): SaveState {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<SaveState['message']>(null)
  const chain = useRef<Promise<void>>(Promise.resolve())
  return {
    busy,
    message,
    fail: (text) => setMessage({ kind: 'error', text }),
    run: (fn) => {
      // queue behind the previous save so two saves never overlap
      const next = chain.current.then(async () => {
        setBusy(true)
        try {
          await fn()
          setMessage({ kind: 'ok', text: `Saved automatically at ${new Date().toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit' })}.` })
        } catch (e) {
          setMessage({ kind: 'error', text: `Not saved: ${(e as { message?: string }).message ?? 'try again.'}` })
        } finally {
          setBusy(false)
        }
      })
      chain.current = next.catch(() => undefined)
      return next
    },
  }
}

/**
 * Saves `onSave` by itself whenever `watch` (the part's answers) changes, and shows whether it saved.
 * `label` is kept for old call sites and ignored.
 */
export function SaveBar({ state, onSave, watch }: { state: SaveState; onSave: () => void | Promise<void>; watch: unknown; label?: string }) {
  const latest = useRef(onSave)
  latest.current = onSave
  const key = JSON.stringify(watch ?? null)
  const lastKey = useRef(key)
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => {
    if (key === lastKey.current) return
    lastKey.current = key
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      timer.current = undefined
      void latest.current()
    }, AUTO_SAVE_MS)
  }, [key])

  // leaving the part (Continue, Back, another step): save what is still waiting
  useEffect(() => () => {
    if (timer.current !== undefined) {
      window.clearTimeout(timer.current)
      void latest.current()
    }
  }, [])

  const waiting = timer.current !== undefined
  return (
    <div className="save-bar autosave" aria-live="polite">
      {state.busy ? (
        <span className="muted" role="status">Saving…</span>
      ) : state.message ? (
        <span className={state.message.kind === 'ok' ? 'success' : 'error'} role="status">{state.message.text}</span>
      ) : (
        <span className="muted small" role="status">{waiting ? 'Saving…' : 'Your answers save automatically as you type.'}</span>
      )}
    </div>
  )
}

/** Scroll to the box with the problem, put the cursor in it and outline it red until the student changes it. */
// eslint-disable-next-line react-refresh/only-export-components
export function showProblemBox(field?: string) {
  if (!field) return
  const el = document.getElementById(field)
  if (!el) return
  el.scrollIntoView({ block: 'center', behavior: 'smooth' })
  const typing = el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement
  if (typing) el.focus({ preventScroll: true })
  el.classList.add('problem-box')
  const clear = () => {
    el.classList.remove('problem-box')
    el.removeEventListener('input', clear)
    el.removeEventListener('change', clear)
    el.removeEventListener('click', clear)
  }
  el.addEventListener('input', clear)
  el.addEventListener('change', clear)
  if (!typing) el.addEventListener('click', clear)
}
