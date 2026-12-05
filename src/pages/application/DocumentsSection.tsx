import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { ACCEPT, extOf, formatBytes, isPhoto, prepareUpload, sha256Hex, toDrawable } from '../../lib/files'
import { Icon } from '../../components/Icons'
import { supabase } from '../../lib/supabase'
import { docNeeded, type DocumentRow, type DocumentType } from '../../lib/types'
import { FIELD_LABEL, KIND_WORDS, linesOf, type Correction, type KindCheck, type ReadField, type ReadLine } from '../../lib/ocrFields'
import { DocReadModal } from './DocReadModal'
import type { SectionProps } from './ApplicationPage'

const STATUS_TEXT: Record<DocumentRow['verification_status'], string> = {
  pending: 'Uploaded – waiting for checking',
  pass: 'Checked – OK',
  review: 'Will be checked by hand by MESO staff',
  accepted: 'Accepted by staff',
  rejected: 'Rejected – please upload a clearer or correct copy',
}

const HINTS: Record<string, string> = {
  cor: 'Your RTU Registration Form (COR) for the current term: proof of enrollment. All corners visible; name, course, year and term readable.',
  gwa_certificate: 'Incoming 1st year: your Grade 12 report card or certified copy of grades. Incoming 2nd year: your 1st and 2nd semester grades from 1st year college (or your IER). Must show your average.',
  barangay_indigency: 'Barangay residency or indigency certificate from your Mandaluyong barangay; must still be valid.',
  voter_certificate: "Your voter's ID or COMELEC certificate: name, precinct and barangay visible.",
  voter_father: "Your father's voter's ID or COMELEC certificate. Not needed if your information sheet says he is deceased or not with the family.",
  voter_mother: "Your mother's voter's ID or COMELEC certificate. Not needed if your information sheet says she is deceased or not with the family.",
  voter_guardian: "Your guardian's voter's ID or COMELEC certificate: asked because neither parent is with the family. Name, precinct and barangay visible.",
  income_proof: '2025 ITR (annual income up to PHP 250,000), or an Affidavit of Non-Filing with the BIR certification.',
  medical_certificate: 'From a government or private physician, for the household member with an illness or disability.',
  photo_2x2: 'Two 2x2 ID pictures in one photo or scan, plain background.',
  statement: 'In your own handwriting, on a separate sheet: why the office should consider you as a scholar / grantee. Take a clear photo of the whole page.',
}

/**
 * Which document is being read right now (owner, Dec 2: while a file is read, the student cannot move on to another
 * document or step). Shared by every card and by the step buttons on ApplicationPage.
 */
let readingName: string | null = null
const listeners = new Set<() => void>()
function setReadingName(name: string | null) {
  readingName = name
  listeners.forEach((l) => l())
}
export function useDocReading(): string | null {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, () => readingName)
}

export function DocumentsSection({ data, readOnly, reload }: SectionProps) {
  return (
    <section className="card">
      <h2>Documents</h2>
      <p className="muted">
        Take photos in good light with the page flat and the whole page in the frame, or upload a PDF or Word (.docx) file.
        Any phone photo works, iPhone photos included. Photos are reduced in size on your phone before upload. Unclear documents go to a staff member; they are never rejected automatically.
      </p>
      <div className="doc-list">
        {data.docTypes.filter((t) => t.stage <= (data.app.stage ?? 1) && docNeeded(t, data.app, data.members)).map((t) => (
          <DocCard
            key={t.code}
            yearLevel={data.applicant.year_level}
            type={t.required ? t : { ...t, required: true }}
            files={data.documents.filter((d) => d.type_code === t.code).sort((a, b) => a.uploaded_at.localeCompare(b.uploaded_at))}
            appId={data.app.id}
            applicantId={data.app.applicant_id}
            readOnly={readOnly}
            reload={reload}
          />
        ))}
      </div>
    </section>
  )
}

/** Quick readability check on the phone before uploading (redesign, Nov 24): too dark, too blurry or too small.
 *  Advice only: the applicant can still upload. PDFs and Word files are not checked. */
async function readability(file: File): Promise<string | null> {
  if (!isPhoto(file)) return null
  try {
    const bmp = await createImageBitmap(await toDrawable(file))
    if (Math.min(bmp.width, bmp.height) < 600) return 'The photo is small, so the text may be hard to read.'
    const w = 320, h = Math.round((bmp.height / bmp.width) * 320)
    const c = document.createElement('canvas'); c.width = w; c.height = h
    const ctx = c.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(bmp, 0, 0, w, h)
    const px = ctx.getImageData(0, 0, w, h).data
    const g = new Float32Array(w * h)
    let sum = 0
    for (let i = 0; i < w * h; i++) { g[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2]; sum += g[i] }
    const mean = sum / (w * h)
    if (mean < 70) return 'The photo looks too dark.'
    // sharpness: variance of a simple Laplacian
    let lsum = 0, lsq = 0, n = 0
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      const l = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - w] - g[i + w]
      lsum += l; lsq += l * l; n++
    }
    const variance = lsq / n - (lsum / n) ** 2
    if (variance < 60) return 'The photo looks blurry.'
    return null
  } catch {
    return null
  }
}

/**
 * The name and hint of a document slot. The grades slot asks only for the document that fits the student's year level
 * from the profile (owner, Dec 2): incoming 1st year = Grade 12 report card, incoming 2nd year = 1st-year college grades.
 */
export function docText(type: DocumentType, yearLevel: number | null | undefined): { name: string; hint: string | undefined } {
  if (type.code === 'gwa_certificate' && Number(yearLevel) === 1) {
    return { name: 'Grade 12 report card (Form 138)', hint: 'Your Grade 12 report card or a certified copy of your Grade 12 grades. Must show your general average.' }
  }
  if (type.code === 'gwa_certificate' && Number(yearLevel) === 2) {
    return { name: '1st-year college grades / IER', hint: 'Your 1st and 2nd semester grades from 1st year college, or your IER (Individual Evaluation Report). Must show your average.' }
  }
  return { name: type.name, hint: HINTS[type.code] }
}

/** What the upload check found (owner, Dec 2). */
interface Notice { kind: string; looksLike: string | null; missing: string[]; mismatched: string[]; outcome: string; corrected: string[] }

/** The details the check looks for, in words for the student (fields from ml/src/beneficiary_ml/documents.py). */
const FIELD_WORDS: Record<string, string> = {
  student_name: 'your name', resident_name: 'your name', name: 'the name', school: 'the school (RTU)',
  student_number: 'your student number', year_level: 'your year level', course: 'your course', school_year: 'the school year',
  gwa: 'your general average', barangay: 'the barangay', issue_date: 'the date it was issued', tin: 'the TIN',
  taxable_year: 'the tax year', gross_annual_income: 'the income', patient_name: "the patient's name", physician: "the doctor's name",
  readable_writing: 'enough clear writing',
}

/** The notice from a check result: what kind of document it looks like, and which details were missing or differ. */
function toNotice(kind: { verdict: string; looks_like: string | null } | null, missing: string[], mismatched: string[], outcome: string,
  corrected: string[] = []): Notice {
  return {
    outcome,
    corrected: [...new Set(corrected.map((f) => FIELD_WORDS[f] ?? (FIELD_LABEL[f] ?? f).toLowerCase()))],
    kind: kind?.verdict ?? 'match',
    looksLike: kind?.looks_like ?? null,
    missing: [...new Set(missing.map((f) => FIELD_WORDS[f]).filter(Boolean))],
    mismatched: [...new Set(mismatched.map((f) => FIELD_WORDS[f]).filter(Boolean))],
  }
}

/** The notice after an upload: fine, or what may be wrong. The student can always continue. */
function UploadNotice({ notice, docName }: { notice: Notice; docName: string }) {
  const wrong = notice.kind !== 'match'
  const them = notice.corrected.length === 1 ? 'it' : 'them'
  if (!wrong && !notice.missing.length && !notice.mismatched.length) {
    if (notice.corrected.length) {
      return <div className="small muted">You corrected {list(notice.corrected)}. MESO staff will compare {them} with your file by hand.</div>
    }
    // nothing the student can fix, but the check still wants a person to look (e.g. an old date): say so plainly
    return notice.outcome === 'pass'
      ? <div className="small success">Checked: this looks like the right document.</div>
      : <div className="small muted">Received. MESO staff will look at this file by hand.</div>
  }
  return (
    <div className="doubt upload-notice" role="alert">
      <b>Please check this file.</b>
      <ul>
        {notice.kind === 'unreadable' && <li>We could hardly read any text in it.</li>}
        {notice.kind === 'wrong_type' && (
          <li>{notice.looksLike ? `It looks like ${KIND_WORDS[notice.looksLike] ?? 'a different document'}, not the ${docName}.` : `It does not look like the ${docName}.`}</li>
        )}
        {notice.kind !== 'unreadable' && notice.missing.length > 0 && <li>We could not find {list(notice.missing)} on it.</li>}
        {notice.mismatched.length > 0 && <li>{cap(list(notice.mismatched))} on it {notice.mismatched.length === 1 ? 'does' : 'do'} not match what you entered.</li>}
        {notice.corrected.length > 0 && <li>You corrected {list(notice.corrected)}. MESO staff will compare {them} with your file.</li>}
      </ul>
      <span>
        You can still continue. If this is the right document, keep it: MESO staff will check it by hand, so your application
        may take longer. To avoid the delay, upload a clearer or the correct file with <b>Replace</b>. If the document has more pages, add them with <b>Add another file</b>.
      </span>
    </div>
  )
}
const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)
const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1)

/** Most files one document can have (owner, Dec 6: "accept multiple files"), e.g. an affidavit and its BIR certification. */
export const MAX_FILES = 5

export function DocCard(props: {
  type: DocumentType
  /** every file the applicant has for this document, oldest first */
  files: DocumentRow[]
  appId: string
  applicantId: string
  readOnly: boolean
  reload: () => Promise<void>
  /** the applicant's year level from the profile: picks which grades document is asked for */
  yearLevel?: number | null
}) {
  const { type, files, appId, applicantId, readOnly, reload } = props
  const text = docText(type, props.yearLevel)
  const [busy, setBusy] = useState<string | null>(null)   // what is happening: "Uploading 1 of 2…"
  const [error, setError] = useState<string | null>(null)
  const [doubt, setDoubt] = useState<{ files: File[]; replaces: DocumentRow | null; reason: string } | null>(null)
  const [readable, setReadable] = useState(false)
  const [readingId, setReadingId] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const readingOther = useDocReading()
  const blocked = readingOther !== null
  const [blockedMsg, setBlockedMsg] = useState(false)
  const room = MAX_FILES - files.length
  const full = `This document already has ${MAX_FILES} files. Remove one first, or put the pages in one PDF.`
  /** stops the file picker opening while another document is still being read */
  const guard = (e: { preventDefault: () => void }) => {
    if (blocked) { e.preventDefault(); setBlockedMsg(true) } else setBlockedMsg(false)
  }

  /** New files (or one file in place of `replaces`): a quick look at each photo first, then upload and read them. */
  async function pick(list: File[], replaces: DocumentRow | null = null) {
    setError(null)
    setReadable(false)
    if (!list.length) return
    if (!replaces && list.length > room) {
      setError(room > 0
        ? `You can add ${room} more file${room === 1 ? '' : 's'} here (${MAX_FILES} at most). Choose fewer, or put the pages in one PDF.`
        : full)
      return
    }
    const reasons = (await Promise.all(list.map(readability))).filter(Boolean) as string[]
    if (reasons.length) {
      return setDoubt({ files: list, replaces, reason: list.length > 1 ? `${reasons.length} of the ${list.length} photos: ${reasons[0].toLowerCase()}` : reasons[0] })
    }
    setDoubt(null)
    await uploadAll(list, replaces)
  }

  async function uploadAll(list: File[], replaces: DocumentRow | null) {
    setError(null)
    const ids: string[] = []
    try {
      for (let i = 0; i < list.length; i++) {
        setBusy(list.length > 1 ? `Uploading ${i + 1} of ${list.length}…` : 'Uploading…')
        ids.push(await uploadOne(list[i]))
      }
      if (replaces) {
        // keep the old row for the audit trail, but it no longer counts
        const old = await supabase.from('documents').update({ is_current: false }).eq('id', replaces.id)
        if (old.error) throw old.error
      }
    } catch (e) {
      setError((e as { message?: string }).message ?? 'Upload failed. Try again.')
    } finally {
      setBusy(null)
      await reload()
    }
    if (type.code !== 'photo_2x2') for (const id of ids) await readNow(id)
    if (ids.length && list.every(isPhoto)) setReadable(true)
  }

  async function uploadOne(file: File): Promise<string> {
    const blob = await prepareUpload(file)
    const hash = await sha256Hex(blob)
    const ext = extOf(blob)
    // folder per applicant, then application: matches the storage policy
    const path = `${applicantId}/${appId}/${type.code}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.${ext}`
    const up = await supabase.storage.from('documents').upload(path, blob, { contentType: blob.type, upsert: false })
    if (up.error) throw up.error
    const ins = await supabase.from('documents')
      .insert({ application_id: appId, type_code: type.code, storage_path: path, sha256: hash, mime_type: blob.type, size_bytes: blob.size })
      .select('id').single()
    if (ins.error) throw ins.error
    return ins.data.id
  }

  /**
   * Read the document right after upload (owner, Dec 2): is it the right document, and are the needed details on it?
   * Only a notice: the file is kept and the student can continue; a doubtful file is checked by hand by MESO.
   */
  async function readNow(documentId: string) {
    setReadingId(documentId)
    setReadingName(text.name)
    let data: unknown = null
    let err: unknown = null
    try {
      ({ data, error: err } = await supabase.functions.invoke('doc-check', { body: { document_id: documentId } }))
    } catch (e) {
      err = e
    } finally {
      setReadingId(null)
      setReadingName(null)    // always unlocks, even if the check fails
    }
    if (err || !data) return    // the reader is unavailable: staff still check the file
    await reload()
    setTick((t) => t + 1)       // each file loads its saved check and what was read
  }

  /** Take one file off the application (owner, Dec 2). The row is kept for the audit trail but no longer counts. */
  async function remove(doc: DocumentRow) {
    setBusy('Removing…')
    setError(null)
    const { error: e } = await supabase.from('documents').update({ is_current: false }).eq('id', doc.id)
    setBusy(null)
    if (e) { setError('Could not remove the file. Try again.'); return }
    setReadable(false)
    await reload()
  }

  const addButtons = (
    <>
      {/* phones: opens the back camera directly */}
      <label className={`button ${files.length ? 'doc-btn' : 'ghost'} small file-button mobile-only`} onClick={(e) => { guard(e); if (!blocked && room <= 0) { e.preventDefault(); setError(full) } }}>
        <Icon name="camera" size={18} /> Take a photo
        {fileInput((fs) => void pick(fs), false, true)}
      </label>
      <label className={`button ${files.length ? 'doc-btn' : ''} small file-button`}
        onClick={(e) => { guard(e); if (!blocked && room <= 0) { e.preventDefault(); setError(full) } }}>
        {busy ? 'Please wait…' : files.length ? 'Add another file' : 'Upload files'}
        {fileInput((fs) => void pick(fs), true)}
      </label>
    </>
  )

  function fileInput(onFiles: (fs: File[]) => void, multiple: boolean, camera = false) {
    return <input type="file" accept={camera ? 'image/*' : ACCEPT} multiple={multiple} disabled={!!busy} {...(camera ? { capture: 'environment' as const } : {})}
      onChange={(e) => { const fs = Array.from(e.target.files ?? []); e.target.value = ''; onFiles(fs) }} />
  }

  return (
    <div id={`doc-${type.code}`} className={`doc-card ${files.length ? 'has-doc' : ''}`}>
      <div>
        <strong>{text.name}</strong> {type.required ? <span className="pill small">required</span> : <span className="muted small">optional</span>}
        <div className="muted small">{text.hint}</div>
        {files.length > 0 && (
          <ol className="doc-files">
            {files.map((f, i) => (
              <DocFile key={f.id} doc={f} n={files.length > 1 ? i + 1 : null} type={type} docName={text.name} yearLevel={props.yearLevel}
                readOnly={readOnly} reading={readingId === f.id} tick={tick} busy={!!busy} guard={guard} blocked={blocked}
                onReplace={(fs) => void pick(fs.slice(0, 1), f)} onRemove={() => remove(f)} onReread={() => readNow(f.id)}
                onSaved={async () => { setTick((t) => t + 1); await reload() }} onError={setError} fileInput={fileInput}
                extra={!readOnly && i === files.length - 1 ? addButtons : null} />
            ))}
          </ol>
        )}
        {readingId && <div className="small reading-now" role="status"><span className="spinner" aria-hidden="true" /> Reading your document to check it. This can take up to a minute. Please wait here until it is done.</div>}
        {busy && !readingId && <div className="small muted" role="status">{busy}</div>}
        {blockedMsg && blocked && <div className="error small" role="alert">Wait until the {readingOther} has been read, then upload this one.</div>}
        {readable && !error && !readingId && files.length > 0 && <div className="small success">Looks readable. Uploaded.</div>}
        {doubt && (
          <div className="doubt" role="alert">
            <b>{doubt.reason}</b> Take it again in good light, with the whole page flat and in focus.
            <span style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
              <button type="button" className="button small doc-btn" onClick={() => { const d = doubt; setDoubt(null); void uploadAll(d.files, d.replaces) }}>
                Upload {doubt.files.length > 1 ? 'them' : 'this one'} anyway
              </button>
            </span>
          </div>
        )}
        {error && <div className="error small" role="alert">{error}</div>}
        {!readOnly && files.length > 0 && type.code !== 'photo_2x2' && (
          <div className="small muted">More than one page? Add each page as its own file{room > 0 ? ` (${room} more allowed)` : ''}.</div>
        )}
      </div>
      {!readOnly && !files.length && <div className="doc-actions">{addButtons}</div>}
    </div>
  )
}

/** One uploaded file of a document: its status, the notice from the check, and its own buttons. */
function DocFile(props: {
  doc: DocumentRow
  /** "File 2" when the document has more than one file */
  n: number | null
  type: DocumentType
  docName: string
  yearLevel?: number | null
  readOnly: boolean
  reading: boolean
  tick: number
  busy: boolean
  blocked: boolean
  guard: (e: { preventDefault: () => void }) => void
  onReplace: (fs: File[]) => void
  onRemove: () => Promise<void>
  onReread: () => Promise<void>
  onSaved: () => Promise<void>
  onError: (m: string) => void
  fileInput: (onFiles: (fs: File[]) => void, multiple: boolean) => React.ReactNode
  /** the document's own buttons (Add another file), shown in the last file's row so all buttons sit together */
  extra?: React.ReactNode
}) {
  const { doc, type, readOnly } = props
  // the notice stays when the student leaves this part and comes back (owner, Dec 3): rebuilt from the saved check
  // only while nobody at the office has decided on the file yet
  const liveId = ['pending', 'pass', 'review'].includes(doc.verification_status) ? doc.id : null
  // what the check found, what OCR read and what the student corrected (owner, Dec 5: see and correct what was read)
  const [read, setRead] = useState<{
    id: string; kind: KindCheck | null; lines: ReadLine[] | null; outcome: string; fields: ReadField[]; corrections: Correction[]
  } | null>(null)
  useEffect(() => {
    if (!liveId || type.code === 'photo_2x2') { setRead(null); return }
    let gone = false
    void (async () => {
      const [chk, flds, cor] = await Promise.all([
        supabase.from('document_checks').select('layers,outcome').eq('document_id', liveId).is('reviewer_decision', null)
          .order('id', { ascending: false }).limit(1).maybeSingle(),
        supabase.from('extracted_fields').select('field,value,confidence,matches_form').eq('document_id', liveId).order('id'),
        supabase.from('document_corrections').select('field,ocr_value,student_value,updated_at').eq('document_id', liveId),
      ])
      if (gone) return
      if (!chk.data) { setRead(null); return }   // not read yet: nothing to show
      setRead({
        id: liveId,
        kind: (chk.data.layers as { document_type?: KindCheck } | null)?.document_type ?? null,
        lines: linesOf(chk.data.layers),
        outcome: (chk.data as { outcome?: string }).outcome ?? 'review',
        fields: (flds.data ?? []) as ReadField[],
        corrections: (cor.data ?? []) as Correction[],
      })
    })()
    return () => { gone = true }
  }, [liveId, type.code, props.tick])
  const corrections = useMemo(() => new Map((read?.corrections ?? []).map((c) => [c.field, c])), [read])
  const notice = useMemo(() => {
    if (!read || read.id !== liveId) return null
    // a corrected detail is no longer "missing" or "different": the student has answered it, staff compare it
    const open = read.fields.filter((f) => !corrections.has(f.field))
    return toNotice(read.kind,
      open.filter((f) => f.value == null || f.value === '').map((f) => f.field),
      open.filter((f) => f.value != null && f.matches_form === false).map((f) => f.field),
      read.outcome, [...corrections.keys()].filter((k) => read.fields.some((f) => f.field === k)))
  }, [read, liveId, corrections])
  // the file beside what the system found and read, in a window (owner, Dec 5)
  const [showRead, setShowRead] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)

  async function view() {
    const { data, error } = await supabase.storage.from('documents').createSignedUrl(doc.storage_path, 60)
    if (error) return props.onError(error.message)
    window.open(data.signedUrl, '_blank', 'noopener')
  }

  return (
    <li className="doc-file">
      <div className="doc-file-main">
        <div className="small">
          {props.n != null && <b>File {props.n} · </b>}
          <span className={`status-dot ${doc.verification_status}`} /> {STATUS_TEXT[doc.verification_status]} ·{' '}
          {formatBytes(doc.size_bytes ?? 0)} · {new Date(doc.uploaded_at).toLocaleString('en-PH')} ·{' '}
          <button className="link-button link" onClick={view}>View</button>
        </div>
        {notice && !props.reading && <UploadNotice notice={notice} docName={props.docName} />}
        <div className="doc-file-actions">
          {/* every read file, right or not (owner, Dec 6): the details it has, filled in from the reading, editable */}
          {read && read.id === liveId && !props.reading && (
            <button type="button" className="button small doc-btn" aria-haspopup="dialog" onClick={() => setShowRead(true)}>
              {readOnly ? 'View details' : 'Check details'}
            </button>
          )}
          {!readOnly && (
            <>
              <label className="button small doc-btn file-button" onClick={props.guard}>
                Replace
                {props.fileInput(props.onReplace, false)}
              </label>
              <button type="button" className="button small doc-btn doc-btn-remove" disabled={props.busy}
                onClick={(e) => { props.guard(e); if (!props.blocked) setConfirmRemove(true) }}>
                Remove
              </button>
            </>
          )}
          {props.extra}
        </div>
      </div>
      {confirmRemove && (
        <div className="doubt remove-confirm" role="alertdialog" aria-label="Remove this file?">
          <b>Remove this file?</b> It will no longer be part of your application.
          <div className="remove-actions">
            <button type="button" className="button small doc-btn doc-btn-remove" disabled={props.busy}
              onClick={async () => { await props.onRemove(); setConfirmRemove(false) }}>{props.busy ? 'Removing…' : 'Yes, remove it'}</button>
            <button type="button" className="button small doc-btn" onClick={() => setConfirmRemove(false)} disabled={props.busy}>Keep it</button>
          </div>
        </div>
      )}
      {showRead && read && read.id === doc.id && (
        <DocReadModal
          docName={props.docName} typeCode={type.code} yearLevel={props.yearLevel} documentId={doc.id}
          storagePath={doc.storage_path} mime={doc.mime_type ?? null}
          kind={read.kind} lines={read.lines} fields={read.fields}
          onReread={readOnly ? undefined : props.onReread} rereading={props.reading} corrections={corrections} readOnly={readOnly}
          onClose={() => setShowRead(false)}
          onSaved={props.onSaved}
        />
      )}
    </li>
  )
}
