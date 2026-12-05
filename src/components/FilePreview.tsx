import { useEffect, useRef, useState } from 'react'
import { DOCX_TYPE } from '../lib/files'

/** A Word file shown in the page (docx-preview, loaded only when a Word file is opened), with a download link. */
export function WordPreview({ url }: { url: string }) {
  const box = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<'loading' | 'ok' | 'failed'>('loading')
  useEffect(() => {
    let live = true
    ;(async () => {
      try {
        const [{ renderAsync }, res] = await Promise.all([import('docx-preview'), fetch(url)])
        if (!res.ok) throw new Error(String(res.status))
        const blob = await res.blob()
        if (!live || !box.current) return
        box.current.innerHTML = ''
        await renderAsync(blob, box.current, undefined, { inWrapper: false, ignoreWidth: true, ignoreHeight: true, breakPages: false })
        if (live) setState('ok')
      } catch {
        if (live) setState('failed')
      }
    })()
    return () => { live = false }
  }, [url])
  return (
    <div style={{ width: '100%' }}>
      {state === 'loading' && <p className="muted">Opening the Word file…</p>}
      {state === 'failed' && <p className="error">The Word file could not be shown here. Download it to check it.</p>}
      <div ref={box} className="word-preview" />
      <a className="btn btn-outline" style={{ marginTop: 10 }} href={url} target="_blank" rel="noreferrer">Download the Word file (link valid 5 minutes)</a>
    </div>
  )
}

/** The uploaded file itself: a photo, a PDF (shown in the page, with a link to open it) or a Word file. */
export function FilePreview({ url, mime, alt }: { url: string | null; mime: string | null; alt: string }) {
  if (!url) return <p className="muted">Opening your file…</p>
  if (mime === 'application/pdf') {
    return (
      <div className="pdf-preview">
        <iframe src={url} title={alt} />
        <a className="btn btn-outline small" href={url} target="_blank" rel="noreferrer">Open the PDF in a new tab</a>
      </div>
    )
  }
  if (mime === DOCX_TYPE) return <WordPreview url={url} />
  return <img src={url} alt={alt} />
}
