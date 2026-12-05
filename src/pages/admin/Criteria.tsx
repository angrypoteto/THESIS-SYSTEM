import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { useAuth } from '../../auth/AuthProvider'
import { supabase } from '../../lib/supabase'
import type { Criterion } from '../../lib/types'

/*
 * Criteria and points (owner, Dec 6, from the office's paper sheet: "MI 5, SES 3, HS 5, GWA 1 = 14/20 = 70% x .50, 80 x .50").
 * Each criterion has a points table 1-5, set as four cut-offs. An applicant's points add up to a score out of 20 (a %),
 * and the final score is that % blended with the qualifying exam score (public.run_ranking, method 'points').
 */

const POINTS = [1, 2, 3, 4, 5]

/** What a better position on each criterion means, in plain words. */
const FAVOURS: Record<string, string> = {
  per_capita_income: 'lower income per person in the family',
  per_capita_income_annual: 'lower yearly income per person in the family',
  ses_index: 'poorer living conditions (house, water, appliances, parents’ schooling and work)',
  household_size: 'a bigger household',
  gwa: 'higher grades',
  distance_km: 'living farther from RTU',
}

function fmt(c: Criterion, n: number) {
  if (c.source_field === 'per_capita_income' || c.source_field === 'per_capita_income_annual') return `PHP ${n.toLocaleString('en-PH', { maximumFractionDigits: 2 })}`
  if (c.source_field === 'gwa') return `${n}`
  return n.toLocaleString('en-PH', { maximumFractionDigits: 2 })
}

/** The range of values that earns each number of points, worded for people. */
function band(c: Criterion, cut: number[], pts: number): string {
  const whole = c.source_field === 'household_size'
  const f = (n: number) => fmt(c, n)
  if (c.direction === 'cost') {
    // 5 points: up to c1; 4: over c1 up to c2; ... 1: over c4
    const i = 5 - pts
    if (i === 0) return `${f(cut[0])} or less`
    if (i === 4) return `over ${f(cut[3])}`
    return `over ${f(cut[i - 1])} up to ${f(cut[i])}`
  }
  // benefit: 1 point below c1; 2: c1 to under c2; ... 5: c4 or more
  const i = pts - 1
  if (whole) {
    if (i === 0) return cut[0] - 1 <= 1 ? '1' : `1 to ${cut[0] - 1}`
    if (i === 4) return `${cut[3]} or more`
    return cut[i] - 1 === cut[i - 1] ? `${cut[i - 1]}` : `${cut[i - 1]} to ${cut[i] - 1}`
  }
  if (i === 0) return `below ${f(cut[0])}`
  if (i === 4) return `${f(cut[3])} and up`
  return `${f(cut[i - 1])} to below ${f(cut[i])}`
}

/** Design screen 9: points tables per criterion and how the final score is computed. */
export function Criteria() {
  const { profile } = useAuth()
  // real applicants' values, to show how many land in each column (owner, Dec 6: "will more or less pass")
  const [people, setPeople] = useState<Record<string, number>[]>([])
  useEffect(() => {
    supabase.from('v_application_criteria_source').select('per_capita_income_annual,per_capita_income,ses_index,household_size,gwa,distance_km')
      .not('ses_index', 'is', null).not('household_size', 'is', null).not('gwa', 'is', null).not('per_capita_income_annual', 'is', null)
      .then(({ data }) => setPeople(((data as Record<string, number>[]) ?? []).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Number(v)])))))
  }, [])
  const [criteria, setCriteria] = useState<Criterion[]>([])
  const [cut, setCut] = useState<Record<string, string[]>>({})
  const [share, setShare] = useState(0.5)
  const [problems, setProblems] = useState<Record<string, string>>({})
  const [editing, setEditing] = useState(false)   // cut-off boxes stay hidden until asked for
  const [suggest, setSuggest] = useState(false)   // the suggested spreads panel
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  // the try-it example (owner's sheet: 5, 3, 5, 1 and an exam of 80)
  const [rate, setRate] = useState<Record<string, number>>({ C1: 5, C2: 3, C3: 5, C4: 1 })
  const [exam, setExam] = useState('80')
  const [examHelp, setExamHelp] = useState(false)   // the ? beside the exam box (owner, Dec 6)

  async function load() {
    const [c, p, s] = await Promise.all([
      supabase.from('criteria').select('*').eq('is_active', true).order('display_order'),
      supabase.from('criteria_points').select('criterion_code,cutoffs'),
      supabase.from('app_settings').select('value').eq('key', 'points_exam_share').maybeSingle(),
    ])
    setCriteria((c.data as Criterion[]) ?? [])
    const m: Record<string, string[]> = {}
    for (const r of (p.data as { criterion_code: string; cutoffs: number[] }[]) ?? []) m[r.criterion_code] = r.cutoffs.map(String)
    setCut(m)
    const v = Number((s.data as { value: unknown } | null)?.value)
    if (Number.isFinite(v)) setShare(v)
  }
  useEffect(() => {
    load()
  }, [])

  /** The four cut-offs as numbers, or a message saying what is wrong. */
  function parsed(code: string): number[] | string {
    const raw = cut[code] ?? ['', '', '', '']
    const n = raw.map((x) => Number(String(x).replace(/[, ]/g, '')))
    if (raw.some((x) => String(x).trim() === '') || n.some((x) => !Number.isFinite(x))) return 'Fill in all four numbers.'
    for (let i = 1; i < 4; i++) if (!(n[i] > n[i - 1])) return 'Each number must be bigger than the one before it.'
    return n
  }

  async function save() {
    if (!profile) return
    const bad: Record<string, string> = {}
    const rows: { criterion_code: string; cutoffs: number[]; updated_by: string; updated_at: string }[] = []
    for (const c of criteria) {
      const p = parsed(c.code)
      if (typeof p === 'string') bad[c.code] = p
      else rows.push({ criterion_code: c.code, cutoffs: p, updated_by: profile.id, updated_at: new Date().toISOString() })
    }
    setProblems(bad)
    const first = Object.keys(bad)[0]
    if (first) {
      setMsg({ kind: 'error', text: 'Some points tables need fixing (marked in red).' })
      document.getElementById(`pts-${first}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      return
    }
    setBusy(true)
    setMsg(null)
    const { error } = await supabase.from('criteria_points').upsert(rows)
    setBusy(false)
    setMsg(error ? { kind: 'error', text: error.message } : { kind: 'ok', text: 'Saved. The ranking now uses these points tables; earlier official rankings keep the ones they used.' })
    if (!error) load()
  }

  const got = criteria.reduce((p, c) => p + (rate[c.code] ?? 3), 0)
  const most = criteria.length * 5
  const pct = most ? (100 * got) / most : 0
  const examN = Math.min(100, Math.max(0, Number(exam) || 0))
  const final = (1 - share) * pct + share * examN
  const sh = (x: number) => `${Math.round(x * 100)}%`
  const shareTxt = useMemo(() => share.toFixed(2).replace(/0$/, ''), [share])

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Criteria and points</h1>
          <p>Each applicant gets 1 to 5 points on each criterion. The points add up to a score out of {most || 20}, which is then combined with the exam score.</p>
        </div>
      </div>
      {msg && <p className={msg.kind === 'ok' ? 'success' : 'error'} role="status">{msg.text}</p>}

      <div className="split criteria-split">
        <section className="main card" aria-labelledby="tables">
          <div className="pts-top">
            <div>
              <h2 id="tables" style={{ margin: 0 }}>Points for each criterion</h2>
              <p className="small muted" style={{ margin: '4px 0 0' }}>Pick one circle in each row (the number is the points) to try an applicant's score.</p>
            </div>
            <div className="pts-actions">
              {people.length > 0 && (
                <button type="button" className="button doc-btn" aria-expanded={suggest} onClick={() => setSuggest(!suggest)}>
                  Suggest ranges
                </button>
              )}
              <button type="button" className="button doc-btn" aria-expanded={editing} onClick={() => setEditing(!editing)}>
                {editing ? 'Done changing ranges' : 'Change the ranges'}
              </button>
            </div>
          </div>
          {suggest && (
            <Suggestions criteria={criteria} people={people} current={cut} onClose={() => setSuggest(false)}
              onUse={(code, cuts) => {
                setCut((prev) => ({ ...prev, [code]: cuts.map(String) }))
                setProblems((prev) => ({ ...prev, [code]: '' }))
                setMsg({ kind: 'ok', text: 'Suggestion applied. Press Save to keep it.' })
              }} />
          )}
          {/* rating matrix like the owner's example: criteria down the side, points 1-5 across, a circle per cell */}
          <div className="rm-wrap">
            <table className="rm">
              <tbody>
                {criteria.map((c) => {
                  const p = parsed(c.code)
                  const ok = typeof p !== 'string'
                  const raw = cut[c.code] ?? ['', '', '', '']
                  const showCuts = editing || Boolean(problems[c.code]) || !ok
                  return [
                    <tr key={c.code} id={`pts-${c.code}`} className={problems[c.code] ? 'problem-box' : ''}>
                      <th scope="row">
                        <span className="rm-label">{c.name}</span>
                        <span className="rm-hint">More points for {FAVOURS[c.source_field] ?? (c.direction === 'cost' ? 'a lower value' : 'a higher value')}</span>
                      </th>
                      {POINTS.map((n) => {
                        const on = (rate[c.code] ?? 3) === n
                        return (
                          <td key={n}>
                            <button type="button" className={`rm-cell${on ? ' on' : ''}`} aria-pressed={on}
                              aria-label={`${c.name}: ${n} points, ${ok ? band(c, p, n) : ''}`} onClick={() => setRate({ ...rate, [c.code]: n })}>
                              <span className="rm-dot" aria-hidden="true">
                                {on ? <svg viewBox="0 0 24 24" width="18" height="18"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" /></svg> : n}
                              </span>
                              <span className="rm-range">{ok ? band(c, p, n) : '—'}</span>
                              {ok && people.length > 0 && <span className="rm-share">{shareOf(people, c, p, n)}% of applicants</span>}
                            </button>
                          </td>
                        )
                      })}
                    </tr>,
                    showCuts ? (
                      <tr key={c.code + '-cuts'} className="rm-cuts-row">
                        <td colSpan={POINTS.length + 1}>
                          <div className="pts-cuts">
                            <span className="small muted">{c.name} cut-offs:</span>
                            {[0, 1, 2, 3].map((i) => (
                              <input key={i} inputMode="decimal" aria-label={`${c.name}, cut-off ${i + 1}`} value={raw[i] ?? ''}
                                onChange={(e) => {
                                  const next = [...raw]
                                  next[i] = e.target.value
                                  setCut({ ...cut, [c.code]: next })
                                  if (problems[c.code]) setProblems({ ...problems, [c.code]: '' })
                                }} />
                            ))}
                            <span className="small muted">where one column ends and the next begins</span>
                          </div>
                          {(problems[c.code] || !ok) && <p className="error" style={{ margin: '6px 0 0' }}>{problems[c.code] || (p as string)}</p>}
                        </td>
                      </tr>
                    ) : null,
                  ]
                })}
              </tbody>
            </table>
          </div>
          <Meaning criteria={criteria} rate={rate} parsed={parsed} pct={pct} final={final} exam={examN} people={people} />
        </section>

        <aside className="side">
          <section className="card" aria-labelledby="try">
            <h2 id="try">How the score is computed</h2>
            <p className="small muted" style={{ marginTop: 0 }}>Pick one circle in each row on the left, then type the exam score.</p>
            {criteria.map((c) => (
              <div key={c.code} className="try-line"><span>{c.code} {c.name}</span><b>{rate[c.code] ?? 3}</b></div>
            ))}
            <div className="field" style={{ marginTop: 8 }}>
              <span className="help-label">
                <label htmlFor="try-exam">Exam score (0 to 100)</label>
                <button type="button" className="help-q" aria-label="What is the exam score box for?" aria-expanded={examHelp}
                  aria-controls="exam-help" onClick={() => setExamHelp((v) => !v)}>?</button>
              </span>
              {examHelp && (
                <div id="exam-help" className="help-pop" role="note">
                  <p><b>What it is.</b> A practice exam score for the example applicant you are building with the circles on the left.
                    It only changes the numbers in this box. No applicant's real score or ranking changes.</p>
                  <p><b>How it is used.</b> The final score is half points and half exam. Type a score here to see the example
                    applicant's final score.</p>
                  <p><b>When to use it</b></p>
                  <ul>
                    <li>Before saving new ranges, to check what a typical applicant would end up with.</li>
                    <li>To see how much the exam can make up for: for example, a student with low points but an exam of 95.</li>
                    <li>To see the exam score a student needs to reach the high group.</li>
                    <li>To explain the scoring to staff, a parent or an applicant using an example.</li>
                  </ul>
                  <p className="muted">The real ranking uses each applicant's actual result from the Exam scores page.</p>
                </div>
              )}
              <input id="try-exam" inputMode="decimal" value={exam} onChange={(e) => setExam(e.target.value)} />
            </div>
            <div className="w-calc">
              <p>Points<br /><b>{criteria.map((c) => rate[c.code] ?? 3).join(' + ')} = {got} of {most}</b></p>
              <p>Points score<br /><b>{got} ÷ {most} = {pct.toFixed(1)}%</b></p>
              <p>Final score<br /><b>{pct.toFixed(1)} × {shareTxt === '0.5' ? '.50' : (1 - share).toFixed(2)} + {examN} × {shareTxt === '0.5' ? '.50' : share.toFixed(2)} = {final.toFixed(2)}</b></p>
              <p className="small muted" style={{ margin: 0 }}>
                The final score is {sh(1 - share)} points score and {sh(share)} exam score (the same as adding the two and dividing by 2). Applicants are
                ranked from the highest final score; ties go to the lower income per person, then the higher GWA, then the earlier submission.
              </p>
            </div>
            <button className="btn btn-lg btn-block" style={{ marginTop: 14 }} disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
          </section>
        </aside>
      </div>
    </>
  )
}

/*
 * Suggested ranges (owner, Dec 6: "a button where I can see the suggested spread out, with many choices, with a
 * description"). Each preset says what share of applicants should land on 1..5 points; the cut-offs are read from the
 * real applicants' values and rounded to tidy numbers. The shares shown are the real ones after rounding.
 */
const PRESETS: { key: string; name: string; shares: number[]; desc: string }[] = [
  { key: 'even', name: 'Even spread', shares: [20, 20, 20, 20, 20],
    desc: 'About the same number of applicants in every box. Best for telling applicants apart, because every point level is used.' },
  { key: 'bell', name: 'Most in the middle', shares: [10, 20, 40, 20, 10],
    desc: 'Most applicants get 3 points; only the clear extremes get 1 or 5. Good when you only want the stand-outs to be rewarded or held back.' },
  { key: 'generous', name: 'Generous', shares: [5, 10, 20, 30, 35],
    desc: 'Most applicants get 4 or 5 points. This criterion then hardly lowers anyone\u2019s score; it mainly holds back the few at the bottom.' },
  { key: 'strict', name: 'Strict', shares: [30, 30, 20, 15, 5],
    desc: 'Full points are rare (about 1 in 20). Use it when only the strongest cases should get the top score on this criterion.' },
  { key: 'top10', name: 'Reward the top 10%', shares: [20, 20, 25, 25, 10],
    desc: 'A fairly even spread, but only the best 10% reach 5 points. Separates the top group clearly without being harsh on the rest.' },
  { key: 'bottom', name: 'Hold back the bottom 10%', shares: [10, 25, 25, 20, 20],
    desc: 'Only the weakest 10% get 1 point; the rest are spread evenly. Use it to flag the clearly weaker cases.' },
  { key: 'pass', name: 'Pass or not', shares: [15, 5, 5, 5, 70],
    desc: 'Most applicants get the full 5 points and only about 15% get 1. Works like a simple pass/fail check rather than a ranking.' },
]

/*
 * Focus suggestions (owner, Dec 6: "focus on household size or grades"). Every criterion is worth up to 5 points, so a
 * criterion shapes the ranking only when applicants are spread across its points. A focus spreads out the chosen
 * criteria and makes the others generous (most applicants get 4 or 5), so they barely change the order.
 */
const NEED = ['per_capita_income_annual', 'per_capita_income', 'ses_index', 'household_size']
const FOCUS: { key: string; name: string; desc: string; style: (field: string) => string }[] = [
  { key: 'f-balanced', name: 'Balanced', style: () => 'even',
    desc: 'Every criterion is spread out evenly, so income, living conditions, family size and grades all shape the ranking about the same.' },
  { key: 'f-need', name: 'Focus on financial need', style: (f) => (NEED.includes(f) ? 'even' : 'generous'),
    desc: 'Income, living conditions and family size are spread out; grades are generous, so most applicants get 4 or 5 for grades and the poorest families rise to the top.' },
  { key: 'f-income', name: 'Focus on income', style: (f) => (f.startsWith('per_capita_income') ? 'even' : 'generous'),
    desc: 'Only income is spread out. Everything else is generous, so the ranking mostly follows how little the family earns per person.' },
  { key: 'f-ses', name: 'Focus on living conditions', style: (f) => (f === 'ses_index' ? 'even' : 'generous'),
    desc: 'Only the living-conditions (SES) score is spread out, so the house, water, appliances and parents’ work decide most of the order.' },
  { key: 'f-household', name: 'Focus on household size', style: (f) => (f === 'household_size' ? 'even' : 'generous'),
    desc: 'Only family size is spread out, so applicants from bigger households move up. The other criteria barely change the order.' },
  { key: 'f-grades', name: 'Focus on grades', style: (f) => (f === 'gwa' ? 'even' : 'generous'),
    desc: 'Only grades are spread out, so the ranking mostly follows GWA. Need still counts, but most applicants get 4 or 5 on it.' },
  { key: 'f-merit-need', name: 'Need first, grades as tie-breaker', style: (f) => (NEED.includes(f) ? 'even' : 'top10'),
    desc: 'Need criteria are spread out; for grades only the top 10% get full points, so grades separate applicants who are close on need.' },
]
/** Style used for one criterion under a chosen spread or focus. */
function styleFor(choice: string, c: Criterion) {
  const f = FOCUS.find((x) => x.key === choice)
  return PRESETS.find((x) => x.key === (f ? f.style(c.source_field) : choice)) ?? PRESETS[0]
}

function quantile(sorted: number[], q: number) {
  if (!sorted.length) return 0
  const pos = Math.min(1, Math.max(0, q)) * (sorted.length - 1)
  const lo = Math.floor(pos), hi = Math.ceil(pos)
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo)
}
function tidy(c: Criterion, x: number) {
  switch (c.source_field) {
    case 'per_capita_income_annual': return Math.round(x / 1000) * 1000
    case 'per_capita_income': return Math.round(x / 100) * 100
    case 'household_size': return Math.round(x)
    case 'gwa': return Math.round(x * 2) / 2
    case 'ses_index': return Math.round(x * 100) / 100
    default: return Math.round(x * 100) / 100
  }
}
const STEP: Record<string, number> = { per_capita_income_annual: 1000, per_capita_income: 100, household_size: 1, gwa: 0.5, ses_index: 0.01 }

/** Four ascending cut-offs that put roughly the preset's share of applicants on each number of points. */
function suggestCuts(c: Criterion, people: Record<string, number>[], shares: number[]): number[] {
  const xs = people.map((r) => r[c.source_field]).filter((x) => Number.isFinite(x)).sort((a, b) => a - b)
  // Whole numbers with few values (household size): splitting by percentages lands badly because many applicants
  // share one value, so try every set of four cut-offs and keep the one closest to the wanted shares (owner, Dec 6).
  const distinct = [...new Set(xs)]
  if (xs.length && distinct.length <= 30) {
    const cand = [...distinct.slice(1), distinct[distinct.length - 1] + 1]   // every box can be reached by someone
    let best: number[] | null = null
    let bestErr = Infinity
    for (let a = 0; a < cand.length; a++)
      for (let b = a + 1; b < cand.length; b++)
        for (let d = b + 1; d < cand.length; d++)
          for (let e = d + 1; e < cand.length; e++) {
            const cut = [cand[a], cand[b], cand[d], cand[e]]
            const got = [0, 0, 0, 0, 0]
            for (const x of xs) got[pointsFor(x, cut, c.direction) - 1]++
            const err = got.reduce((t, g, i) => t + (100 * g / xs.length - shares[i]) ** 2, 0)
            if (err < bestErr) { bestErr = err; best = cut }
          }
    if (best) return best
  }
  // benefit: 1 point at the bottom, so cut k sits after the first p1+..+pk; cost: 5 points at the bottom (lowest values)
  const order = c.direction === 'cost' ? [...shares].reverse() : shares
  const cuts: number[] = []
  let cum = 0
  for (let k = 0; k < 4; k++) {
    cum += order[k]
    cuts.push(tidy(c, quantile(xs, cum / 100)))
  }
  // the database needs strictly increasing cut-offs (whole numbers such as household size can repeat)
  const step = STEP[c.source_field] ?? 0.01
  for (let k = 1; k < 4; k++) if (cuts[k] <= cuts[k - 1]) cuts[k] = Math.round((cuts[k - 1] + step) * 100) / 100
  return cuts
}

function Suggestions({ criteria, people, current, onUse, onClose }: {
  criteria: Criterion[]; people: Record<string, number>[]; current: Record<string, string[]>
  onUse: (code: string, cuts: number[]) => void; onClose: () => void
}) {
  // shown as a modal (owner, Dec 6); Escape closes it
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  const [preset, setPreset] = useState(FOCUS[0].key)
  const [q, setQ] = useState('')   // search the styles (owner, Dec 6)
  const hit = (x: { name: string; desc: string }) => { const t = q.trim().toLowerCase(); return !t || `${x.name} ${x.desc}`.toLowerCase().includes(t) }
  const focusHits = FOCUS.filter(hit)
  const spreadHits = PRESETS.filter(hit)
  const p = FOCUS.find((x) => x.key === preset) ?? PRESETS.find((x) => x.key === preset) ?? FOCUS[0]
  const same = (code: string, cuts: number[]) => (current[code] ?? []).map(Number).join() === cuts.join()
  return (
    createPortal(<>
    <div className="drawer-shade" onClick={onClose} />
    <div className="modal sg-modal" role="dialog" aria-modal="true" aria-labelledby="sg-h">
      <div className="modal-head">
        <div>
          <h2 id="sg-h">Suggested ranges</h2>
          <p className="small muted">Based on {people.length} applicants already in the system. Pick a style, then use it for one criterion or all of them. Nothing is kept until you press Save.</p>
        </div>
        <button type="button" className="drawer-close" aria-label="Close" onClick={onClose}>×</button>
      </div>
      <div className="modal-body">
      <div className="sg-layout">
      <div className="sg-main">
      <p className="sg-desc"><b>{p.name}.</b> {p.desc}</p>
      <div className="sg-list">
        {criteria.map((c) => {
          const st = styleFor(preset, c)
          const cuts = suggestCuts(c, people, st.shares)
          const real = POINTS.map((n) => shareOf(people, c, cuts, n))
          return (
            <div key={c.code} className="sg-row">
              <div className="sg-name">{c.name}<span className="sg-tag">{st.name}</span></div>
              <div className="sg-bars" aria-label={`Applicants per points: ${real.map((v, k) => `${k + 1} point${k ? 's' : ''} ${v}%`).join(', ')}`}>
                {real.map((v, k) => (
                  <div key={k} className="sg-bar">
                    <div className="sg-fill" style={{ height: Math.max(2, Math.round((v / Math.max(...real, 1)) * 62)) }} />
                    <span>{v}%</span>
                    <small>{k + 1}</small>
                  </div>
                ))}
              </div>
              <span />
              <div>
                {same(c.code, cuts)
                  ? <span className="pill small ok">In use</span>
                  : <button type="button" className="button doc-btn" onClick={() => onUse(c.code, cuts)}>Use for {c.name.split(' ')[0].toLowerCase() === 'per-capita' ? 'income' : c.name}</button>}
              </div>
              <div className="sg-cuts small">
                {POINTS.map((n) => <div key={n}><b>{n}</b> {band(c, cuts, n)}</div>)}
              </div>
            </div>
          )
        })}
      </div>
      </div>
      {/* the styles down the left side (owner, Dec 6; placed by CSS) */}
      <div className="sg-styles" role="group" aria-label="Styles">
        <input type="search" className="sg-search" placeholder="Search styles, e.g. grades, income, strict" aria-label="Search styles"
          value={q} onChange={(e) => setQ(e.target.value)} />
        {!focusHits.length && !spreadHits.length && <p className="sg-none">No style matches “{q.trim()}”.</p>}
        {focusHits.length > 0 && <div className="sg-group">What should matter most?</div>}
        {focusHits.map((x) => (
          <button key={x.key} type="button" className={`sg-style${preset === x.key ? ' on' : ''}`} aria-pressed={preset === x.key} onClick={() => setPreset(x.key)}>
            <b>{x.name}</b>
            <span>{x.desc}</span>
          </button>
        ))}
        {spreadHits.length > 0 && <div className="sg-group">Or one spread for every criterion</div>}
        {spreadHits.map((x) => (
          <button key={x.key} type="button" className={`sg-style${preset === x.key ? ' on' : ''}`} aria-pressed={preset === x.key} onClick={() => setPreset(x.key)}>
            <b>{x.name}</b>
            <span>{x.desc}</span>
          </button>
        ))}
      </div>
      </div>
      </div>
      <div className="modal-foot">
        <span className="small muted">Using a style fills in the ranges on the page. Press Save there to keep them.</span>
        <div className="modal-foot-btns">
          <button type="button" className="button doc-btn" onClick={onClose}>Close</button>
          <button type="button" className="btn" onClick={() => { criteria.forEach((c) => onUse(c.code, suggestCuts(c, people, styleFor(preset, c).shares))); onClose() }}>
            Use “{p.name}” for all criteria
          </button>
        </div>
      </div>
    </div>
    </>, document.body)
  )
}

/** Points for one value, the same rule as public.criterion_points. */
function pointsFor(x: number, cut: number[], direction: string) {
  return direction === 'cost' ? 5 - cut.filter((c) => x > c).length : 1 + cut.filter((c) => x >= c).length
}
/** Percentage of the applicants who would get n points on this criterion. */
function shareOf(people: Record<string, number>[], c: Criterion, cut: number[], n: number) {
  if (!people.length) return 0
  return Math.round((100 * people.filter((r) => pointsFor(r[c.source_field], cut, c.direction) === n).length) / people.length)
}

/**
 * Summary in everyday words (owner, Dec 6: explain like a normal conversation, and say what the ranges do to the
 * applicants: will more or fewer get the points). Part one is about all applicants, from the real data; part two is
 * about the example picked in the circles. Coloured by the example's final score.
 */
function Meaning({ criteria, rate, parsed, pct, final, exam, people }: {
  criteria: Criterion[]; rate: Record<string, number>; parsed: (code: string) => number[] | string
  pct: number; final: number; exam: number; people: Record<string, number>[]
}) {
  if (!criteria.length) return null
  const pts = (c: Criterion) => rate[c.code] ?? 3
  const level = final >= 80 ? 'ok' : final >= 65 ? 'lean' : 'heavy'
  const short = (c: Criterion) => ({ per_capita_income_annual: 'income', per_capita_income: 'income', ses_index: 'living conditions',
    household_size: 'family size', gwa: 'grades' } as Record<string, string>)[c.source_field] ?? c.name.toLowerCase()

  // part one: how the ranges treat the real applicants
  const lines: string[] = []
  let avg = 0
  if (people.length) {
    for (const c of criteria) {
      const cut = parsed(c.code)
      if (typeof cut === 'string') continue
      const top = shareOf(people, c, cut, 5), bottom = shareOf(people, c, cut, 1)
      const high = top + shareOf(people, c, cut, 4), low = bottom + shareOf(people, c, cut, 2)
      if (top < 50 && high >= 70) lines.push(`Almost everyone (${high}%) gets 4 or 5 points for ${short(c)}, so ${short(c)} won’t change the ranking much. Raise the ranges if you want ${short(c)} to count for more.`)
      else if (low >= 70) lines.push(`Most applicants (${low}%) only get 1 or 2 points for ${short(c)}, so it’s pulling a lot of scores down. Loosen the ranges if that feels too strict.`)
      else if (top >= 50) lines.push(`Most applicants (${top}%) already get the full 5 points for ${short(c)}, so it won\u2019t really set anyone apart. If you want ${short(c)} to matter more, make the 5-point range harder to reach.`)
      else if (bottom >= 40) lines.push(`A lot of applicants (${bottom}%) only get 1 point for ${short(c)}, so this one will drag many scores down. Loosen the lower ranges if that feels too strict.`)
      else if (top <= 10) lines.push(`Full points for ${short(c)} are hard to get: only ${top}% of applicants make it to 5.`)
      else lines.push(`Applicants are nicely spread out on ${short(c)} (${bottom}% get 1 point, ${top}% get 5), so it helps tell them apart.`)
    }
    avg = people.reduce((a, r) => a + criteria.reduce((b, c) => {
      const cut = parsed(c.code)
      return b + (typeof cut === 'string' ? 0 : pointsFor(r[c.source_field], cut, c.direction))
    }, 0), 0) / people.length
  }

  // part two: the example picked in the circles
  const hi = Math.max(...criteria.map(pts)), lo = Math.min(...criteria.map(pts))
  const good = criteria.filter((c) => pts(c) >= 4).map(short), bad = criteria.filter((c) => pts(c) <= 2).map(short)
  const join = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)
  const examNeed = level === 'ok' ? null : Math.ceil(((level === 'lean' ? 80 : 65) - 0.5 * pct) / 0.5)
  const story = [
    `This student would end up with ${final.toFixed(2)}.`,
    good.length ? `They score well on ${join(good)}.` : '',
    bad.length ? `${join(bad).charAt(0).toUpperCase() + join(bad).slice(1)} ${bad.length > 1 || /s$/.test(bad[0]) ? 'are' : 'is'} holding them back.` : '',
    hi === lo ? `They get the same points on everything.` : '',
    exam >= pct + 2 ? `Their exam (${exam}) helps them a lot here.` : exam <= pct - 2 ? `Their exam (${exam}) pulls them down a bit.` : '',
    examNeed != null && examNeed <= 100 ? `With an exam of about ${examNeed}, they would move up to ${level === 'lean' ? 'the high group' : 'the middle group'}.` : '',
  ].filter(Boolean).join(' ')
  const chance = level === 'ok'
    ? 'Scores like this usually make it into the slots, so this student has a good chance of getting the scholarship.'
    : level === 'lean'
      ? 'Scores like this sit around the cut-off, so it could go either way. If they miss it, they go on the waitlist and only get in if someone gives up their slot.'
      : 'Scores like this usually fall below the cut-off, so this student would most likely end up on the waitlist.'

  return (
    <div className={`meaning meaning-${level}`} aria-labelledby="meaning">
      <h3 id="meaning">Summary</h3>
      {people.length > 0 && (
        <div className="meaning-impact">
          <b>How these ranges affect applicants</b>
          <p className="small muted" style={{ marginTop: 0 }}>Based on {people.length} applicants already in the system.</p>
          <ul className="meaning-list">{lines.map((l, k) => <li key={k}>{l}</li>)}</ul>
          <p>On average, an applicant would get about {avg.toFixed(1)} of {criteria.length * 5} points.</p>
        </div>
      )}
      <div className="meaning-verdict" role="status">
        <b>This example: {level === 'ok' ? 'high' : level === 'lean' ? 'middle' : 'low'} score ({final.toFixed(2)})</b>
      </div>
      <p>{story}</p>
      <p style={{ marginBottom: 0 }}>{chance}</p>
    </div>
  )
}
