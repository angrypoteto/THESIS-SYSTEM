import { useEffect, useState } from 'react'
import { FilePreview } from '../../components/FilePreview'
import { supabase } from '../../lib/supabase'
import { FIELD_LABEL, KIND_WORDS, LOCKED_FIELDS, UNSURE_LINE, detailsFor, inputKind, type Correction, type DetailSpec, type KindCheck, type ReadField, type ReadLine } from '../../lib/ocrFields'

/**
 * What a document should have, in words for the applicant (owner, Dec 5: "make them see what you read and what a
 * Form 138 should have"). The grades slot follows the year level, like its name and hint.
 */
function shouldHave(code: string, yearLevel: number | null | undefined): string {
  if (code === 'gwa_certificate' && Number(yearLevel) === 1) {
    return 'Your Grade 12 report card (Form 138 / SF9) from DepEd. It has the title "Report Card", "Form 138" or "SF9", your name '
      + 'and LRN, your school, your subjects (learning areas) with grades per quarter or semester, your General Average, and the '
      + "adviser's or principal's signature."
  }
  if (code === 'gwa_certificate' && Number(yearLevel) === 2) {
    return 'Your 1st-year college grades or IER from RTU. It has the title "Certificate of Grades", "Grade Report" or "Individual '
      + 'Evaluation Report", your name and student number, your subjects with units and final grades for both semesters, and '
      + 'your average, signed by the registrar.'
  }
  if (code.startsWith('voter_')) {
    return 'A voter\'s ID or a voter\'s certification from COMELEC. It shows "COMELEC" or "Commission on Elections", the voter\'s '
      + 'name, the precinct number, and the barangay in Mandaluyong.'
  }
  return ({
    cor: 'Your RTU Certificate of Registration (COR) for this term. It has the title "Certificate of Registration" or "Registration '
      + 'Form", your name and student number, your course and year level, the school year and term, and your subjects with units '
      + 'and fees.',
    gwa_certificate: 'Your grades: a Grade 12 report card (Form 138) or your 1st-year college grades / IER. It has a title such as '
      + '"Report Card" or "Certificate of Grades", your name, your subjects with grades, and your General Average.',
    barangay_indigency: 'A certificate from your Mandaluyong barangay. It has the title "Certificate of Indigency", "Certificate '
      + 'of Residency" or "Barangay Certification", says "This is to certify" that you live in the barangay, shows the barangay '
      + 'and the date it was issued, and is signed by the Punong Barangay or a Kagawad.',
    income_proof: 'An Income Tax Return (BIR Form 1700, 1701 or 2316), or an Affidavit of Non-Filing with the BIR certification. It '
      + 'shows the BIR, the taxpayer\'s name and TIN, the taxable year and the gross income.',
    medical_certificate: 'A medical certificate from a physician. It has the title "Medical Certificate", the patient\'s name, the '
      + 'diagnosis, the doctor\'s name and license number, and the date.',
    statement: 'A page you wrote by hand, in your own words, explaining why you should be chosen as a scholar: about you, your '
      + 'family, your studies and your goals.',
  } as Record<string, string>)[code] ?? 'The document asked for in this slot, with your details readable.'
}

const list = (xs: string[], joiner = 'and') =>
  xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} ${joiner} ${xs[xs.length - 1]}`
const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1)

/**
 * The file beside what the system found (owner, Dec 5): the uploaded file on the left; on the right
 *   1 whether it looks like the right document, and why not
 *   2 what such a document should have (titles and usual words, found or not)
 *   3 what the system really read: each detail as read, and all the text (read-only)
 *   4 the details the applicant types in from the paper (all the details such a document has, not only the ones read)
 * Entries are saved beside what was read; one that differs from or fills in what was read sends the file to staff.
 */
export function DocReadModal(props: {
  docName: string
  typeCode: string
  yearLevel?: number | null
  documentId: string
  storagePath: string
  mime: string | null
  kind: KindCheck | null
  /** every line the system read, with how sure it was (checks made after the Dec 5 update); null: not saved */
  lines: ReadLine[] | null
  /** read the file again (for files read before every line was saved); undefined when not allowed */
  onReread?: () => Promise<void>
  rereading?: boolean
  fields: ReadField[]
  corrections: Map<string, Correction>
  readOnly: boolean
  onClose: () => void
  onSaved: () => Promise<void>
}) {
  const { docName, kind, fields, corrections, readOnly, onClose } = props
  // 3: what was read (words on the page, not values the system works out)
  const shown = fields.filter((f) => !LOCKED_FIELDS.has(f.field))
  const readOf = new Map(fields.map((f) => [f.field, f]))
  // 4: every detail such a document has, plus anything else the system read
  const specs: DetailSpec[] = [...detailsFor(props.typeCode, props.yearLevel)]
  for (const f of shown) if (!specs.some((d) => d.field === f.field)) specs.push({ field: f.field, label: FIELD_LABEL[f.field] ?? f.field })
  /** what the detail is now: the applicant's entry, else what the system read */
  const savedValue = (field: string) => corrections.get(field)?.student_value ?? readOf.get(field)?.value ?? ''
  const [draft, setDraft] = useState<Record<string, string>>(() => Object.fromEntries(specs.map((d) => [d.field, savedValue(d.field)])))
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [url, setUrl] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    void supabase.storage.from('documents').createSignedUrl(props.storagePath, 300).then(({ data }) => {
      if (live) setUrl(data?.signedUrl ?? null)
    })
    return () => { live = false }
  }, [props.storagePath])
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [onClose])

  async function save() {
    const changes: Record<string, string> = {}
    for (const d of specs) {
      const typed = (draft[d.field] ?? '').trim()
      if (typed !== savedValue(d.field).trim()) changes[d.field] = typed
    }
    if (!Object.keys(changes).length) return setMsg({ kind: 'error', text: 'Nothing was changed. Type the details from your document first.' })
    setSaving(true)
    setMsg(null)
    const { data, error } = await supabase.rpc('correct_document_fields', { p_doc: props.documentId, p_values: changes })
    setSaving(false)
    if (error) return setMsg({ kind: 'error', text: `${cap(error.message.replace(/\.$/, ''))}.` })
    setMsg({ kind: 'ok', text: Number(data) > 0
      ? 'Saved. Some details differ from what the system read, so MESO staff will check the file by hand.'
      : 'Saved.' })
    await props.onSaved()
  }

  // 1. is it the right document, and why not
  // the grades slot asks for one document by year level: show only that document's titles
  const year = Number(props.yearLevel)
  const offTitle = props.typeCode !== 'gwa_certificate' ? null
    : year === 1 ? 'the title "Certificate of Grades"' : year === 2 ? 'the title "Report Card"' : null
  const signs = (kind?.signs ?? []).filter((s) => !offTitle || !s.label.startsWith(offTitle))
  const titles = signs.filter((s) => s.strong)
  const words = signs.filter((s) => !s.strong)
  const missingTitles = titles.filter((s) => !s.found).map((s) => s.label)
  const evidence = (kind?.evidence ?? []).slice(0, 5)
  const looks = kind?.looks_like ? KIND_WORDS[kind.looks_like] ?? 'a different document' : null
  const right = !kind || kind.verdict === 'match'
  // entries that differ from or fill in what the system read: these send the file to a person
  const differs = [...corrections.keys()].filter((f) => readOf.has(f)).length

  return (
    <>
      <div className="drawer-shade" onClick={onClose} />
      <div className="modal doc-modal" role="dialog" aria-modal="true" aria-labelledby="dm-h">
        <div className="modal-head">
          <div>
            <h2 id="dm-h">{docName}</h2>
            <p className="small muted">Your file on the left. On the right: what the system found and read{readOnly ? '' : ', and the details for you to enter'}.</p>
          </div>
          <button type="button" className="drawer-close" aria-label="Close" onClick={onClose}>×</button>
        </div>

        <div className="modal-body">
          <div className="modal-cols">
            <div className="modal-col dm-file">
              <div className="doc-image"><FilePreview url={url} mime={props.mime} alt={`Your uploaded ${docName}`} /></div>
              <p className="small muted" style={{ margin: 0 }}>The file you uploaded. To change it, close this window and press <b>Replace</b>.</p>
            </div>

            <div className="modal-col">
              {kind && (
                <section className={`m-sec dm-verdict ${right ? 'ok' : 'bad'}`} aria-labelledby="dm-v">
                  <h3 id="dm-v"><span className="m-num">1</span>Is this the right document?</h3>
                  {kind.verdict === 'match' ? (
                    <p>Yes. This looks like your {docName}.</p>
                  ) : kind.verdict === 'unreadable' ? (
                    <p>We could hardly read any text in this file. The photo may be blurry, too dark, cut off, or not of a document.
                      Take a clear photo of the whole page in good light and upload it with <b>Replace</b>.</p>
                  ) : (
                    <>
                      <p><b>{looks ? `This looks like ${looks}, not your ${docName}.` : `This does not look like your ${docName}.`}</b></p>
                      {looks && evidence.length > 0 && <p>Why: we found {list(evidence)} on it.</p>}
                      {missingTitles.length > 0 && <p>We could not find {list(missingTitles, 'or')}, which your {docName} should have.</p>}
                      {!signs.length && <p>We could not find the title or the words your {docName} usually has.</p>}
                      <p className="small">If this is the right document, keep it: MESO staff will check it by hand. If not, upload the right
                        file with <b>Replace</b>.</p>
                    </>
                  )}
                </section>
              )}

              <section className="m-sec" aria-labelledby="dm-s">
                <h3 id="dm-s"><span className="m-num">2</span>What your {docName} should have</h3>
                <p>{shouldHave(props.typeCode, props.yearLevel)}</p>
                {titles.length > 0 && (
                  <div>
                    <div className="dm-sub">Its title (at least one of these)</div>
                    <ul className="dm-checks">{titles.map((s) => <Check key={s.label} s={s} />)}</ul>
                  </div>
                )}
                {words.length > 0 && (
                  <div>
                    <div className="dm-sub">Words it usually has · we found {words.filter((s) => s.found).length} of {words.length}</div>
                    <ul className="dm-checks two">{words.map((s) => <Check key={s.label} s={s} />)}</ul>
                  </div>
                )}
              </section>

              <section className="m-sec" aria-labelledby="dm-r">
                <h3 id="dm-r"><span className="m-num">3</span>What the system read</h3>
                <div>
                  <div className="dm-sub">
                    Everything it read on your file{props.lines ? ` · ${props.lines.length} line${props.lines.length === 1 ? '' : 's'}` : ''}
                  </div>
                  {props.lines && props.lines.length > 0 ? (
                    <>
                      <ol className="dm-lines" aria-label="Every line the system read">
                        {props.lines.map((l, i) => (
                          <li key={i} className={l.conf < UNSURE_LINE ? 'unsure' : undefined}>
                            <span className="dm-line-text">{l.text}</span>
                            {l.conf < UNSURE_LINE && <span className="dm-unsure">unsure</span>}
                          </li>
                        ))}
                      </ol>
                      <p className="small muted">This is all the text the system could read, even words that have nothing to do with your
                        form. Lines marked <i>unsure</i> were hard to read: a clearer photo helps.</p>
                    </>
                  ) : props.lines ? (
                    <p className="muted">The system could not read any text on this file. Take a clear photo of the whole page and upload it
                      with <b>Replace</b>.</p>
                  ) : (
                    <div className="dm-reread">
                      <p className="small muted">This file was read before the system kept every line it reads.
                        {props.onReread ? ' Read it again to see everything it reads.' : ''}</p>
                      {props.onReread && (
                        <button type="button" className="button ghost small" aria-busy={props.rereading} disabled={props.rereading}
                          onClick={() => void props.onReread?.()}>
                          {props.rereading ? 'Reading your file…' : 'Read my file again'}
                        </button>
                      )}
                    </div>
                  )}
                </div>
                <div className="dm-sub" style={{ marginTop: 4 }}>The details it picked out</div>
                {shown.length === 0 ? (
                  <p className="muted">The system did not pick out any of your details on this file.</p>
                ) : (
                  <table className="dm-read">
                    <tbody>
                      {shown.map((f) => (
                        <tr key={f.field}>
                          <th scope="row">{FIELD_LABEL[f.field] ?? f.field}</th>
                          <td>
                            {f.value ? <span className="dm-val">{f.value}</span> : <span className="muted">Nothing</span>}
                            <div className="small">
                              {f.value == null || f.value === '' ? <span className="warn-text">Not found on the file</span>
                                : f.matches_form === false ? <span className="warn-text">Does not match your form</span>
                                : f.matches_form === true ? <span className="ok-text">Matches your form</span> : null}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>

              {specs.length > 0 && (
                <section className="m-sec" aria-labelledby="dm-e">
                  <h3 id="dm-e"><span className="m-num">4</span>{readOnly ? 'The details you entered' : `Enter the details on your ${docName}`}</h3>
                  {!readOnly && (
                    <p className="small muted">Type each detail exactly as it is written on your document. Boxes the system could read are
                      filled in for you: check them and fix any mistakes. Leave a box empty if it is not on your document. If a detail you
                      enter is different from what the system read, MESO staff will check the file by hand.</p>
                  )}
                  <div className="ocr-rows">
                    {specs.map((d) => {
                      const r = readOf.get(d.field)
                      const c = corrections.get(d.field)
                      const id = `dm-e-${d.field}`
                      const k = d.type === 'date' ? { type: 'date' as const, inputMode: undefined } : inputKind(d.field)
                      const value = draft[d.field] ?? ''
                      return (
                        <div className="ocr-row" key={d.field}>
                          <label htmlFor={id}>{d.label}</label>
                          {readOnly ? (
                            <span id={id}>{savedValue(d.field) || <span className="muted">Not entered</span>}</span>
                          ) : d.options ? (
                            <select id={id} value={value} onChange={(e) => { setDraft({ ...draft, [d.field]: e.target.value }); setMsg(null) }}>
                              <option value="">Choose…</option>
                              {d.options.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                              {value && !d.options.some(([v]) => v === value) && <option value={value}>{value}</option>}
                            </select>
                          ) : (
                            <input id={id} type={k.type} inputMode={k.inputMode} maxLength={200} value={value} placeholder={d.placeholder}
                              onChange={(e) => { setDraft({ ...draft, [d.field]: e.target.value }); setMsg(null) }} />
                          )}
                          <span className="small ocr-note">
                            {c && r ? (
                              <>
                                {r.value ? `Different from what the system read (“${r.value}”).` : 'The system could not read this.'} MESO staff
                                will check it.
                                {!readOnly && r.value && (
                                  <> <button type="button" className="link-btn" onClick={() => { setDraft({ ...draft, [d.field]: r.value ?? '' }); setMsg(null) }}>
                                    Use what the system read
                                  </button></>
                                )}
                              </>
                            ) : !c && r?.value && !readOnly ? 'Filled in from what the system read. Check it.' : null}
                          </span>
                        </div>
                      )
                    })}
                  </div>
                </section>
              )}
            </div>
          </div>
        </div>

        <div className="modal-foot">
          <span className="small" role={msg?.kind === 'error' ? 'alert' : 'status'}>
            {msg ? <span className={msg.kind === 'ok' ? 'success' : 'error'}>{msg.text}</span>
              : differs > 0 ? <span className="muted">{differs} detail{differs === 1 ? '' : 's'} you entered {differs === 1 ? 'differs' : 'differ'} from what the system read. MESO staff will check the file by hand.</span>
              : null}
          </span>
          <div className="modal-foot-btns">
            <button type="button" className="button ghost small" onClick={onClose}>Close</button>
            {!readOnly && specs.length > 0 && (
              <button type="button" className="button small" aria-busy={saving} disabled={saving} onClick={save}>
                {saving ? 'Saving…' : 'Save details'}
              </button>
            )}
          </div>
        </div>
      </div>
    </>
  )
}

function Check({ s }: { s: { label: string; found: boolean } }) {
  return (
    <li className={s.found ? 'found' : 'not-found'}>
      <span className="dm-mark" aria-hidden="true">{s.found ? '✓' : '✗'}</span>
      <span>{cap(s.label)}</span>
      <span className="sr-only">{s.found ? ' (found)' : ' (not found)'}</span>
    </li>
  )
}
