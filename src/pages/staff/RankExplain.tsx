import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'

/*
 * "Why is this applicant ranked here?" (owner, Dec 6): clicking a name on Ranking opens this window. First a summary in
 * plain words, then the full calculation with the formulas, redone from the stored run (its criteria snapshot and the
 * values of everyone in the same run) and checked against the stored score.
 */

export interface ExplainRow {
  rank: number; closeness: number; recommended: boolean; application_id: string
  criterion_values: Record<string, number>
  criterion_points: Record<string, number> | null; points_pct: number | null; exam_score: number | null; final_score: number | null
  applications: { applicants: { profiles: { full_name: string } | null } | null } | null
}
interface SnapCriterion { code: string; name: string; weight?: number; direction: 'benefit' | 'cost'; source_field: string; cutoffs?: number[] }

const nameOf = (r: ExplainRow) => r.applications?.applicants?.profiles?.full_name ?? 'Applicant'
const f = (x: number, d = 4) => (Number.isFinite(x) ? Number(x.toFixed(d)).toString() : '—')
const pctTxt = (x: number) => `${Math.round(x)}%`

function snapshot(raw: unknown): { list: SnapCriterion[]; share: number } {
  const s = raw as { criteria?: SnapCriterion[]; exam_share?: number } | SnapCriterion[] | null
  const list = (Array.isArray(s) ? s : s?.criteria ?? []) as SnapCriterion[]
  const share = !Array.isArray(s) && s?.exam_share != null ? Number(s.exam_share) : 0.5
  return { list, share }
}

/** How a value reads on screen. */
function show(c: SnapCriterion, x: number) {
  if (x == null || !Number.isFinite(Number(x))) return '—'
  if (c.source_field.startsWith('per_capita_income')) return `PHP ${Math.round(x).toLocaleString()}`
  if (c.source_field === 'gwa') return `${x}%`
  if (c.source_field === 'household_size') return `${x}`
  return Number(x).toFixed(2)
}
/** The range of a points box, in words. Benefit: points = 1 + count(x >= cut). Cost: points = 5 - count(x > cut). */
function rangeOf(c: SnapCriterion, n: number) {
  const k = c.cutoffs ?? []
  const s = (x: number) => show(c, x)
  if (k.length !== 4) return ''
  if (c.direction === 'benefit') {
    if (n === 1) return `below ${s(k[0])}`
    if (n === 5) return `${s(k[3])} and up`
    return `${s(k[n - 2])} to below ${s(k[n - 1])}`
  }
  if (n === 5) return `${s(k[0])} or less`
  if (n === 1) return `over ${s(k[3])}`
  return `over ${s(k[4 - n])} up to ${s(k[5 - n])}`
}
/** Share of the pool this applicant does better than on one criterion (lower is better for cost criteria). */
function beats(c: SnapCriterion, x: number, pool: number[]) {
  if (pool.length < 2) return 50
  const worse = pool.filter((y) => (c.direction === 'cost' ? y > x : y < x)).length
  return (100 * worse) / (pool.length - 1)
}
const PLAIN: Record<string, [string, string]> = {
  per_capita_income: ['lower income per person than', 'income per person'],
  per_capita_income_annual: ['lower income per person than', 'income per person'],
  ses_index: ['poorer living conditions than', 'living conditions (SES)'],
  household_size: ['a bigger household than', 'household size'],
  gwa: ['higher grades than', 'grades (GWA)'],
}

export function RankExplain({ row, pool, method, snapshotRaw, slots, yearly, onClose }: {
  row: ExplainRow; pool: ExplainRow[]; method: string; snapshotRaw: unknown; slots: number; yearly: boolean; onClose: () => void
}) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])

  const { list, share } = snapshot(snapshotRaw)
  const crit = list.filter((c) => row.criterion_values?.[c.code] != null)
  const n = pool.length
  const score = (r: ExplainRow) => (method === 'points' ? Number(r.final_score ?? 0) : Number(r.closeness))
  const fmtScore = (x: number) => (method === 'points' ? x.toFixed(2) : x.toFixed(3))
  const scoreName = method === 'points' ? 'final score' : method === 'topsis' ? 'closeness' : 'SAW score'
  const above = pool.find((r) => r.rank === row.rank - 1)
  const below = pool.find((r) => r.rank === row.rank + 1)
  const lastIn = slots > 0 ? pool.find((r) => r.rank === slots) : undefined
  const firstOut = slots > 0 ? pool.find((r) => r.rank === slots + 1) : undefined
  const inSlots = slots > 0 && row.rank <= slots

  // ---- per-criterion standing in the pool (used by the summary for every method)
  const stand = crit.map((c) => {
    const vals = pool.map((r) => Number(r.criterion_values?.[c.code])).filter(Number.isFinite)
    return { c, x: Number(row.criterion_values[c.code]), beat: beats(c, Number(row.criterion_values[c.code]), vals) }
  })
  const strong = [...stand].sort((a, b) => b.beat - a.beat).filter((s) => s.beat >= 60).slice(0, 2)
  const weak = [...stand].sort((a, b) => a.beat - b.beat).filter((s) => s.beat < 40).slice(0, 2)
  const word = (s: (typeof stand)[number]) => PLAIN[s.c.source_field]?.[1] ?? s.c.name

  // ---- normalised weights (the database divides each weight by the sum of the weights used)
  const wSum = crit.reduce((t, c) => t + Number(c.weight ?? 0), 0) || 1
  const w = (c: SnapCriterion) => Number(c.weight ?? 0) / wSum

  // ---- TOPSIS, redone
  const topsis = method === 'topsis' ? (() => {
    const rows = crit.map((c) => {
      const vals = pool.map((r) => Number(r.criterion_values?.[c.code]))
      const norm = Math.sqrt(vals.reduce((t, y) => t + y * y, 0))
      const vs = vals.map((y) => (w(c) * y) / (norm || 1))
      const best = c.direction === 'benefit' ? Math.max(...vs) : Math.min(...vs)
      const worst = c.direction === 'benefit' ? Math.min(...vs) : Math.max(...vs)
      const x = Number(row.criterion_values[c.code])
      const r = x / (norm || 1)
      const v = w(c) * r
      return { c, x, norm, r, v, best, worst, dp: (v - best) ** 2, dm: (v - worst) ** 2 }
    })
    const dPlus = Math.sqrt(rows.reduce((t, r) => t + r.dp, 0))
    const dMinus = Math.sqrt(rows.reduce((t, r) => t + r.dm, 0))
    const C = dPlus + dMinus === 0 ? 0.5 : dMinus / (dPlus + dMinus)
    return { rows, dPlus, dMinus, C }
  })() : null

  // ---- SAW, redone
  const saw = method === 'saw' ? (() => {
    const rows = crit.map((c) => {
      const vals = pool.map((r) => Number(r.criterion_values?.[c.code]))
      const lo = Math.min(...vals), hi = Math.max(...vals)
      const x = Number(row.criterion_values[c.code])
      const s = hi === lo ? 1 : c.direction === 'benefit' ? (x - lo) / (hi - lo) : (hi - x) / (hi - lo)
      return { c, x, lo, hi, s, ws: w(c) * s }
    })
    return { rows, S: rows.reduce((t, r) => t + r.ws, 0) }
  })() : null

  // ---- points, redone
  const pts = method === 'points' ? (() => {
    const rows = crit.map((c) => ({ c, x: Number(row.criterion_values[c.code]), p: Number(row.criterion_points?.[c.code] ?? 0) }))
    const got = rows.reduce((t, r) => t + r.p, 0)
    const most = rows.length * 5
    const pct = most ? (100 * got) / most : 0
    const exam = Number(row.exam_score ?? 0)
    return { rows, got, most, pct, exam, final: (1 - share) * pct + share * exam }
  })() : null

  const redone = topsis?.C ?? saw?.S ?? (pts ? pts.final : NaN)
  const stored = score(row)
  const matches = Math.abs(redone - stored) < (method === 'points' ? 0.01 : 0.0005)

  // ---- the summary sentences
  const tieAbove = above && Math.abs(score(above) - stored) < 1e-9
  const tieBelow = below && Math.abs(score(below) - stored) < 1e-9
  const headline = inSlots
    ? `Rank ${row.rank} of ${n}: within the ${slots} scholarship slots.`
    : slots > 0 ? `Rank ${row.rank} of ${n}: on the waitlist (number ${row.rank - slots} in line).` : `Rank ${row.rank} of ${n}.`

  return createPortal(
    <>
      <div className="drawer-shade" onClick={onClose} />
      <div className="modal rx-modal" role="dialog" aria-modal="true" aria-labelledby="rx-h">
        <div className="modal-head">
          <div>
            <h2 id="rx-h">Why {nameOf(row)} is rank {row.rank}</h2>
            <p className="small muted">
              {method === 'points' ? 'Points method' : method === 'topsis' ? 'TOPSIS with the AHP weights' : 'SAW with the AHP weights'} · compared with the {n} applicants in this ranking
            </p>
          </div>
          <button type="button" className="drawer-close" aria-label="Close" onClick={onClose}>×</button>
        </div>
        <div className="modal-body">
          {/* ---------- 1. summary in plain words ---------- */}
          <section className={`rx-summary ${inSlots ? 'in' : slots > 0 ? 'out' : ''}`} aria-label="Summary">
            <h3>Summary</h3>
            <p className="rx-head">{headline}</p>
            <ul>
              {method === 'points' && pts && (
                <li>
                  They got <b>{pts.got} of {pts.most} points</b> ({f(pts.pct, 1)}%) and <b>{f(pts.exam, 2)}</b> on the exam, for a final score of <b>{f(pts.final, 2)}</b>.
                </li>
              )}
              {method === 'topsis' && topsis && (
                <li>
                  Their closeness is <b>{fmtScore(stored)}</b>. That means they sit about <b>{(Math.round(stored * 1000) / 10).toFixed(1)}%</b> of the way from the
                  weakest possible case in this group to the strongest possible case (the most in need with the best grades).
                </li>
              )}
              {method === 'saw' && saw && <li>Their weighted score is <b>{fmtScore(stored)}</b> out of 1.</li>}
              {strong.length > 0 && (
                <li>
                  <b>What helps them:</b>{' '}
                  {strong.map((s, i) => <span key={s.c.code}>{i ? '; ' : ''}{PLAIN[s.c.source_field]?.[0] ?? `better ${s.c.name} than`} {pctTxt(s.beat)} of applicants ({show(s.c, s.x)})</span>)}.
                </li>
              )}
              {weak.length > 0 && (
                <li>
                  <b>What holds them back:</b>{' '}
                  {weak.map((s, i) => <span key={s.c.code}>{i ? '; ' : ''}{word(s)} ({show(s.c, s.x)}), where {pctTxt(100 - s.beat)} of applicants have a stronger case on this</span>)}.
                </li>
              )}
              {method !== 'points' && (
                <li>
                  Income per person counts the most ({pctTxt(100 * w(crit.find((c) => c.code === 'C1') ?? crit[0]))} of the weight), so it moves the rank more than the other criteria.
                </li>
              )}
              {above && (
                <li>
                  {tieAbove
                    ? <>They have the same {scoreName} as <b>{nameOf(above)}</b> (rank {above.rank}); the tie goes to the lower income per person, then the higher GWA, then the earlier submission.</>
                    : <>Just above them is <b>{nameOf(above)}</b> (rank {above.rank}) with {fmtScore(score(above))}, ahead by {fmtScore(score(above) - stored)}.</>}
                </li>
              )}
              {below && !tieBelow && <li>Just below is <b>{nameOf(below)}</b> (rank {below.rank}) with {fmtScore(score(below))}, behind by {fmtScore(stored - score(below))}.</li>}
              {below && tieBelow && <li>They have the same {scoreName} as <b>{nameOf(below)}</b> (rank {below.rank}) and win the tie: lower income per person, then higher GWA, then earlier submission.</li>}
              {slots > 0 && inSlots && firstOut && (
                <li>They are {fmtScore(stored - score(firstOut))} above the first waitlisted applicant ({fmtScore(score(firstOut))}), so they keep a slot.</li>
              )}
              {slots > 0 && !inSlots && lastIn && (
                <li>To reach the last slot (rank {slots}, {fmtScore(score(lastIn))}) they would need {fmtScore(score(lastIn) - stored)} more. They move up if someone above gives up a slot.</li>
              )}
            </ul>
          </section>

          {/* ---------- 2. the full calculation ---------- */}
          <section className="rx-detail" aria-label="Detailed calculation">
            <h3>Detailed calculation</h3>

            {pts && (
              <>
                <p className="rx-step"><b>Step 1. Points for each criterion.</b> Each value falls into one range of the points table that was in use for this ranking.
                  For criteria where more is better: points = 1 + (number of cut-offs the value reaches). For criteria where less is better: points = 5 − (number of cut-offs the value is above).</p>
                <div className="scroll-box"><table className="table rx-table">
                  <thead><tr><th>Criterion</th><th className="num">Value</th><th>Cut-offs</th><th>Range it falls in</th><th className="num">Points</th></tr></thead>
                  <tbody>
                    {pts.rows.map((r) => (
                      <tr key={r.c.code}>
                        <td>{r.c.code} {r.c.name}<div className="small muted">{r.c.direction === 'cost' ? 'less is better' : 'more is better'}</div></td>
                        <td className="num">{show(r.c, r.x)}</td>
                        <td className="mono">{(r.c.cutoffs ?? []).join(' · ')}</td>
                        <td>{rangeOf(r.c, r.p)}</td>
                        <td className="num"><b>{r.p}</b></td>
                      </tr>
                    ))}
                  </tbody>
                </table></div>
                <p className="rx-step"><b>Step 2. Points score.</b></p>
                <pre className="rx-math">{`points     = ${pts.rows.map((r) => r.p).join(' + ')} = ${pts.got} of ${pts.most}
points %   = ${pts.got} ÷ ${pts.most} × 100 = ${f(pts.pct, 2)}%`}</pre>
                <p className="rx-step"><b>Step 3. Final score.</b> The exam counts for {Math.round(share * 100)}% and the points for {Math.round((1 - share) * 100)}%.</p>
                <pre className="rx-math">{`final = (1 − s) × points % + s × exam        s = ${share}
      = ${f(1 - share, 2)} × ${f(pts.pct, 2)} + ${f(share, 2)} × ${f(pts.exam, 2)}
      = ${f((1 - share) * pts.pct, 4)} + ${f(share * pts.exam, 4)}
      = ${f(pts.final, 2)}`}</pre>
              </>
            )}

            {topsis && (
              <>
                <p className="rx-step"><b>Step 1. Weights.</b> The AHP weights in use, scaled so they add up to 1: w = weight ÷ Σ weights (Σ = {f(wSum, 4)}).</p>
                <p className="rx-step"><b>Step 2. Normalise.</b> Each value is divided by the length of its column over all {n} applicants, so criteria in pesos and in percent can be compared:
                  r = x ÷ √(Σ x²).</p>
                <p className="rx-step"><b>Step 3. Weight.</b> v = w × r.</p>
                <p className="rx-step"><b>Step 4. Best and worst cases.</b> A⁺ is the best v in the group (highest for “more is better”, lowest for “less is better”); A⁻ is the worst.</p>
                <div className="scroll-box"><table className="table rx-table">
                  <thead><tr><th>Criterion</th><th className="num">x</th><th className="num">√(Σx²)</th><th className="num">r = x ÷ √(Σx²)</th><th className="num">w</th><th className="num">v = w × r</th><th className="num">A⁺</th><th className="num">A⁻</th><th className="num">(v − A⁺)²</th><th className="num">(v − A⁻)²</th></tr></thead>
                  <tbody>
                    {topsis.rows.map((r) => (
                      <tr key={r.c.code}>
                        <td>{r.c.code} {r.c.name}<div className="small muted">{r.c.direction === 'cost' ? 'less is better' : 'more is better'}</div></td>
                        <td className="num">{show(r.c, r.x)}</td>
                        <td className="num mono">{f(r.norm, 4)}</td>
                        <td className="num mono">{f(r.r, 6)}</td>
                        <td className="num mono">{f(w(r.c), 4)}</td>
                        <td className="num mono">{f(r.v, 6)}</td>
                        <td className="num mono">{f(r.best, 6)}</td>
                        <td className="num mono">{f(r.worst, 6)}</td>
                        <td className="num mono">{r.dp.toExponential(3)}</td>
                        <td className="num mono">{r.dm.toExponential(3)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table></div>
                <p className="rx-step"><b>Step 5. Gap to the best and worst case.</b> Not a distance in kilometres (home distance is not a criterion).
                  D⁺ is how far the student's four numbers are from the best possible case (A⁺), and D⁻ is how far they are from the worst possible case (A⁻).
                  It adds the squared gaps from the table and takes the square root. A small D⁺ means they are close to the best case. A big D⁻ means they are far from the worst case.</p>
                <pre className="rx-math">{`D⁺ = √( ${topsis.rows.map((r) => r.dp.toExponential(3)).join(' + ')} ) = ${f(topsis.dPlus, 6)}
D⁻ = √( ${topsis.rows.map((r) => r.dm.toExponential(3)).join(' + ')} ) = ${f(topsis.dMinus, 6)}`}</pre>
                <p className="rx-step"><b>Step 6. Closeness (the score they are ranked by).</b> The share of the way from the worst case to the best case:
                  1 means exactly the best case and 0 means exactly the worst case. A student is ranked higher when they are far from the worst case and near the best one.</p>
                <pre className="rx-math">{`C = D⁻ ÷ (D⁺ + D⁻)
  = ${f(topsis.dMinus, 6)} ÷ (${f(topsis.dPlus, 6)} + ${f(topsis.dMinus, 6)})
  = ${f(topsis.C, 4)}`}</pre>
              </>
            )}

            {saw && (
              <>
                <p className="rx-step"><b>Step 1. Scale each value to 0–1</b> using the lowest and highest in the group. More is better: (x − min) ÷ (max − min). Less is better: (max − x) ÷ (max − min).</p>
                <div className="scroll-box"><table className="table rx-table">
                  <thead><tr><th>Criterion</th><th className="num">x</th><th className="num">min</th><th className="num">max</th><th className="num">scaled</th><th className="num">w</th><th className="num">w × scaled</th></tr></thead>
                  <tbody>
                    {saw.rows.map((r) => (
                      <tr key={r.c.code}>
                        <td>{r.c.code} {r.c.name}<div className="small muted">{r.c.direction === 'cost' ? 'less is better' : 'more is better'}</div></td>
                        <td className="num">{show(r.c, r.x)}</td><td className="num">{show(r.c, r.lo)}</td><td className="num">{show(r.c, r.hi)}</td>
                        <td className="num mono">{f(r.s, 4)}</td><td className="num mono">{f(w(r.c), 4)}</td><td className="num mono">{f(r.ws, 4)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table></div>
                <pre className="rx-math">{`S = Σ w × scaled = ${saw.rows.map((r) => f(r.ws, 4)).join(' + ')} = ${f(saw.S, 4)}`}</pre>
              </>
            )}

            <p className="rx-step"><b>{method === 'points' ? 'Step 4' : method === 'topsis' ? 'Step 7' : 'Step 2'}. Rank.</b> Everyone is sorted by {scoreName}, highest first.
              Ties go to the lower income per person, then the higher GWA, then the earlier submission.
              {slots > 0 && <> The first {slots} get a scholarship slot; the rest are waitlisted in order.</>}</p>
            <p className={`small ${matches ? 'muted' : 'error'}`}>
              {matches
                ? `Check: redone here = ${fmtScore(redone)}, stored in the ranking = ${fmtScore(stored)}. They match.`
                : `Check: redone here = ${fmtScore(redone)}, but the ranking stored ${fmtScore(stored)}. The stored value is the one used for the rank.`}
              {yearly ? '' : ' Income here is per person per month (this ranking was made before income became yearly).'}
            </p>
          </section>
        </div>
        <div className="modal-foot">
          <span className="small muted">Values and tables are the ones saved with this ranking, so the explanation stays the same later.</span>
          <div className="modal-foot-btns">
            <Link className="button doc-btn" to={`/staff/applicants/${row.application_id}`} state={{ from: '/staff/ranking' }}>Open full applicant profile</Link>
            <button type="button" className="btn" onClick={onClose}>Close</button>
          </div>
        </div>
      </div>
    </>,
    document.body,
  )
}
