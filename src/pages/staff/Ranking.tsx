import { useRequired } from '../../components/useRequired'
import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useStaff } from '../../components/StaffLayout'
import { supabase } from '../../lib/supabase'
import { RankExplain } from './RankExplain'

interface Run { id: number; method: string; is_official: boolean; applicant_count: number; started_at: string; weight_set_id: number; criteria_snapshot: unknown }

/** Did this run use the yearly per-person income for C1 (from 2026-12-06), or the older monthly one? */
function yearly(run: Run | undefined): boolean {
  const snap = run?.criteria_snapshot as { criteria?: unknown[] } | unknown[] | undefined
  const list = (Array.isArray(snap) ? snap : snap?.criteria ?? []) as { code?: string; source_field?: string }[]
  return list.some((c) => c.code === 'C1' && c.source_field === 'per_capita_income_annual')
}
interface Result {
  rank: number; closeness: number; recommended: boolean; pay_tier_amount: number | null; application_id: string
  criterion_values: Record<string, number>
  criterion_points: Record<string, number> | null; points_pct: number | null; exam_score: number | null; final_score: number | null
  applications: { applicants: { profiles: { full_name: string } | null } | null } | null
}

/** Kendall's tau-a between two rankings of the same applicants (agreement of the office's points ranking with TOPSIS). */
function kendall(a: Map<string, number>, b: Map<string, number>): number | null {
  const ids = [...a.keys()].filter((k) => b.has(k))
  if (ids.length < 2) return null
  let s = 0
  for (let i = 0; i < ids.length; i++)
    for (let j = i + 1; j < ids.length; j++)
      s += Math.sign((a.get(ids[i])! - a.get(ids[j])!) * (b.get(ids[i])! - b.get(ids[j])!))
  return s / ((ids.length * (ids.length - 1)) / 2)
}

/** Design screen 8. */
export function Ranking() {
  const { cycle } = useStaff()
  const [runs, setRuns] = useState<Run[]>([])
  const [runId, setRunId] = useState<number | null>(null)
  const [results, setResults] = useState<Result[]>([])
  const [tau, setTau] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [tab, setTab] = useState<'ranking' | 'waitlist' | 'how' | null>(null)
  const [picked, setPicked] = useState<Result | null>(null)   // 'why this rank' window (owner, Dec 6)
  const cycleId = cycle?.id

  const loadRuns = useCallback(async () => {
    if (cycleId == null) return
    setMsg(null)
    // ranked automatically (client, 2026-11-21): re-ranks only if something changed since the last ranking
    const auto = await supabase.rpc('ensure_current_ranking', { p_cycle: cycleId })
    if (auto.error) setMsg({ kind: 'error', text: auto.error.message })
    const { data } = await supabase.from('ranking_runs').select('id,method,is_official,applicant_count,started_at,weight_set_id,criteria_snapshot').eq('cycle_id', cycleId).order('started_at', { ascending: false })
    const list = (data as Run[]) ?? []
    setRuns(list)
    setRunId((cur) => (cur && list.some((r) => r.id === cur) ? cur : (list.find((r) => r.is_official) ?? list.find((r) => r.method === 'points') ?? list[0])?.id ?? null))
  }, [cycleId])

  useEffect(() => {
    loadRuns()
  }, [loadRuns])

  useEffect(() => {
    if (runId == null) return setResults([])
    let live = true
    ;(async () => {
      const { data } = await supabase
        .from('results')
        .select('rank,closeness,recommended,pay_tier_amount,application_id,criterion_values,criterion_points,points_pct,exam_score,final_score,applications(applicants(profiles(full_name)))')
        .eq('run_id', runId)
        .order('rank')
      if (!live) return
      const rs = (data as unknown as Result[]) ?? []
      setResults(rs)
      const run = runs.find((r) => r.id === runId)
      const other = runs.find((r) => r.method === 'topsis' && r.id !== runId)
      if (run?.method === 'points' && other) {
        const { data: s } = await supabase.from('results').select('application_id,rank').eq('run_id', other.id)
        if (!live) return
        const a = new Map(rs.map((r) => [r.application_id, r.rank]))
        const b = new Map(((s as { application_id: string; rank: number }[]) ?? []).map((r) => [r.application_id, r.rank]))
        setTau(kendall(a, b))
      } else setTau(null)
    })()
    return () => {
      live = false
    }
  }, [runId, runs])

  /** TOPSIS (AHP weights) for comparison only; the office's points ranking itself runs automatically */
  async function compareTopsis() {
    if (cycleId == null) return
    setBusy(true)
    setMsg(null)
    const { error } = await supabase.rpc('run_ranking', { p_cycle: cycleId, p_method: 'topsis', p_official: false })
    setBusy(false)
    if (error) return setMsg({ kind: 'error', text: error.message })
    setMsg({ kind: 'ok', text: 'TOPSIS comparison saved; Kendall tau shows how close the two orders are.' })
    await loadRuns()
  }

  const current = runs.find((r) => r.id === runId)
  const hasOfficial = runs.some((r) => r.is_official)
  const slots = cycle?.slots ?? 0
  const recommended = results.filter((r) => r.recommended)
  const total = recommended.reduce((s, r) => s + Number(r.pay_tier_amount ?? 0), 0)
  const deadline = cycle?.step2_closes_at ? new Date(cycle.step2_closes_at) : null
  const fmt = (d: Date) => d.toLocaleString('en-PH', { dateStyle: 'long', timeStyle: 'short' })
  const finalizedAt = cycle?.selection_finalized_at ?? null
  const below = results.filter((r) => !r.recommended)
  const shownTab = tab ?? 'ranking'   // always opens on the full ranking (owner, Dec 6)

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Ranking</h1>
          <p>{cycle?.name} · {current?.method === 'points' || !current ? 'points from Criteria & points, combined with the exam score'
            : current.is_official ? `${current.method.toUpperCase()} with the AHP weights (ranked before the points method)`
            : `${current.method.toUpperCase()} comparison run`}</p>
        </div>
        {!hasOfficial && results.length > 0 && (
          <div className="actions" style={{ marginTop: 0 }}>
            <button className="btn btn-plain" aria-busy={busy} disabled={busy} onClick={compareTopsis}>Compare with TOPSIS</button>
          </div>
        )}
      </div>

      <div className="status-line" role="status">
        {current ? (
          <>
            <span className="pill info small">{current.applicant_count} ranked</span>
            <span className="pill small">{slots} slots</span>
            {current.is_official && <span className="pill ok small">official</span>}
            <span className="sep">·</span>
            {finalizedAt ? <span>Final selection made automatically <b>{fmt(new Date(finalizedAt))}</b>.</span>
              : hasOfficial ? <span>The ranking is official; the system is making the final selection.</span>
              : deadline ? <span>Updates by itself. Final selection is automatic after <b>{fmt(deadline)}</b>, once every interview is settled{deadline.getTime() < Date.now() ? ' (step 2 has closed)' : ''}.</span>
              : <span>Updates by itself.</span>}
          </>
        ) : <span>Nobody to rank yet. Applicants appear here by themselves once their interview is marked Passed.</span>}
      </div>

      {msg && <p className={msg.kind === 'ok' ? 'success' : 'error'} role="status">{msg.text}</p>}
      {!hasOfficial && !deadline && (
        <div className="banner warn" role="note">
          No step 2 deadline is set, so the final selection cannot happen yet. <Link to="/admin/cycles">Set it on Cycles &amp; slots</Link>.
        </div>
      )}

      <div className="chips" role="group" aria-label="Ranking views">
        <button type="button" className="chip" aria-pressed={shownTab === 'ranking'} onClick={() => setTab('ranking')}>
          Ranking<span className="count">{results.length}</span>
        </button>
        {hasOfficial && (
          <button type="button" className="chip" aria-pressed={shownTab === 'waitlist'} onClick={() => setTab('waitlist')}>
            Waitlist<span className="count">{below.length}</span>
          </button>
        )}
        <button type="button" className="chip" aria-pressed={shownTab === 'how'} onClick={() => setTab('how')}>
          How the ranking works
        </button>
      </div>

      {shownTab === 'ranking' && (
        <section className="card" aria-label="Ranking">
          {results.length === 0 ? <p className="muted" style={{ margin: 0 }}>{runs.length ? 'This run has no rows.' : 'Nobody to rank yet. Applicants appear here by themselves once their interview is marked Passed.'}</p> : (
            <>
              <div className="scroll-box" style={{ maxHeight: 'calc(100vh - var(--stick-top) - 250px)' }}>
                <ResultTable rows={results} slots={slots} points={current?.method === 'points'} yearly={yearly(current)} onPick={setPicked} />
              </div>
              <p className="small muted" style={{ margin: '8px 0 0' }}>The labelled line marks the {slots} slots: applicants above it are within the slots, those below it are waitlisted in rank order.</p>
            </>
          )}
        </section>
      )}

      {shownTab === 'waitlist' && hasOfficial && cycleId != null && (
        <>
          <Waitlist cycleId={cycleId} slots={slots} finalizedAt={finalizedAt} />
          <section className="card" aria-label="Waitlist in order">
            {below.length === 0 ? <p className="muted" style={{ margin: 0 }}>Nobody is below the slot line.</p> : (
              <div className="scroll-box"><ResultTable rows={below} slots={0} points={current?.method === 'points'} yearly={yearly(current)} onPick={setPicked} /></div>
            )}
          </section>
        </>
      )}

      {shownTab === 'how' && (
        <section className="card" aria-label="How the ranking works">
          <p style={{ marginTop: 0 }}>
            Applicants who passed the interview get 1 to 5 points on each of four criteria, from the tables on <Link to="/admin/criteria">Criteria &amp; points</Link>:
            yearly income per household member and the living-conditions (SES) index (lower earns more points), household size and GWA (higher earns more).
            The points add up to a score out of 20 as a percentage; the final score is half that percentage and half the exam score. Ties go to the lower
            income per person, then the higher GWA, then the earlier submission. The whole pool is ranked in one stored run, so the order is reproducible.
          </p>
          <div className="grid four" style={{ marginBottom: 12 }}>
            <div className="stat"><div className="stat-value">{recommended.length} of {results.length}</div><div className="stat-label">Within the slots</div></div>
            {total > 0 && <div className="stat"><div className="stat-value">PHP {total.toLocaleString()}</div><div className="stat-label">Allowances per release</div></div>}
            <div className="stat"><div className="stat-value">{tau == null ? '—' : tau.toFixed(2)}</div><div className="stat-label">Kendall τ vs TOPSIS</div></div>
          </div>
          {tau == null && !hasOfficial && results.length > 0 && <p className="small muted">Press <b>Compare with TOPSIS</b> to rank the same pool with TOPSIS and the AHP weights and see how close the two orders are.</p>}
          {runs.length > 1 && (
            <label className="field" style={{ maxWidth: 420 }}>Show run
              <select value={runId ?? ''} onChange={(e) => { setRunId(Number(e.target.value)); setTab('ranking') }}>
                {runs.map((r) => <option key={r.id} value={r.id}>#{r.id} · {r.method.toUpperCase()} · {new Date(r.started_at).toLocaleString('en-PH')}{r.is_official ? ' · official' : ''}</option>)}
              </select>
            </label>
          )}
        </section>
      )}
      {picked && current && (
        <RankExplain row={picked} pool={results} method={current.method} snapshotRaw={current.criteria_snapshot} slots={slots}
          yearly={yearly(current)} onClose={() => setPicked(null)} />
      )}
    </>
  )
}

function ResultTable({ rows, slots, points, yearly, onPick }: { rows: Result[]; slots: number; points: boolean; yearly: boolean; onPick: (r: Result) => void }) {
  const cols = points ? 11 : 8
  const p = (r: Result, c: string) => (r.criterion_points?.[c] != null ? <span className="pts-chip" title={`${r.criterion_points[c]} points`}>{r.criterion_points[c]}</span> : null)
  return (
    <table className="table" style={{ minWidth: points ? 1080 : 860 }}>
      <thead>
        <tr>
          <th className="num">Rank</th><th>Applicant</th>
          {points ? <><th className="num">Final score</th><th className="num">Points</th><th className="num">Exam</th></> : <th>Closeness</th>}
          <th className="num">{yearly ? 'Income / person / year' : 'Income / person / month'}</th><th className="num">SES</th><th className="num">Household</th><th className="num">GWA</th><th>Selection</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => {
          const v = r.criterion_values
          const got = r.criterion_points ? Object.values(r.criterion_points).reduce((a, b) => a + Number(b), 0) : null
          const most = r.criterion_points ? Object.keys(r.criterion_points).length * 5 : null
          return [
            // the slot line, labelled (owner, Dec 6: "add to this line what it is")
            slots > 0 && i === slots ? (
              <tr key="slot-line" className="slot-label-row">
                <td colSpan={cols}><span className="slot-label">Slot line · {slots} scholarship slots end here. Applicants below are on the waitlist, in rank order.</span></td>
              </tr>
            ) : null,
            <tr key={r.application_id} className={r.recommended ? '' : 'below-line'}>
              <td className="num"><strong>{r.rank}</strong></td>
              <td><button type="button" className="link-btn" style={{ fontWeight: 600 }} title="Why this rank?" onClick={() => onPick(r)}>{r.applications?.applicants?.profiles?.full_name ?? 'Applicant'}</button></td>
              {points ? (
                <>
                  <td className="num"><strong>{r.final_score != null ? Number(r.final_score).toFixed(2) : '—'}</strong></td>
                  <td className="num">{got != null ? `${got}/${most} = ${Number(r.points_pct ?? 0).toFixed(0)}%` : '—'}</td>
                  <td className="num">{r.exam_score != null ? Number(r.exam_score).toFixed(2) : '—'}</td>
                </>
              ) : (
                <td><span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><span className="bar" style={{ width: Math.max(4, Number(r.closeness) * 80) }} />{Number(r.closeness).toFixed(3)}</span></td>
              )}
              <td className="num">{v.C1 != null ? `PHP ${Math.round(v.C1).toLocaleString()}` : '—'} {p(r, 'C1')}</td>
              <td className="num">{v.C2 != null ? Number(v.C2).toFixed(2) : '—'} {p(r, 'C2')}</td>
              <td className="num">{v.C3 ?? '—'} {p(r, 'C3')}</td>
              <td className="num">{v.C4 != null ? `${v.C4}%` : '—'} {p(r, 'C4')}</td>
              <td>{r.recommended ? <span className="pill ok small">{r.pay_tier_amount ? `PHP ${Number(r.pay_tier_amount).toLocaleString()}` : 'Within slots'}</span> : <span className="pill small">Waitlist</span>}</td>
            </tr>,
          ]
        })}
      </tbody>
    </table>
  )
}

/** After the official ranking: open slots (slots minus approved) and promotion of the best-ranked waitlisted applicant. */
function Waitlist({ cycleId, slots, finalizedAt }: { cycleId: number; slots: number; finalizedAt: string | null }) {
  const [ranked, setRanked] = useState<number | null>(null)
  const [approved, setApproved] = useState<number | null>(null)
  const [waiting, setWaiting] = useState<number | null>(null)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const need = useRequired(reason, 'Write the reason first (it is logged).')

  const load = useCallback(async () => {
    const [a, w, rk] = await Promise.all([
      supabase.from('applications').select('id', { count: 'exact', head: true }).eq('cycle_id', cycleId).eq('status', 'approved'),
      supabase.from('applications').select('id', { count: 'exact', head: true }).eq('cycle_id', cycleId).eq('status', 'waitlisted'),
      supabase.from('applications').select('id', { count: 'exact', head: true }).eq('cycle_id', cycleId).eq('status', 'ranked'),
    ])
    setRanked(rk.count ?? 0)
    setApproved(a.count ?? 0)
    setWaiting(w.count ?? 0)
  }, [cycleId])

  useEffect(() => {
    load()
  }, [load])

  async function promote() {
    setBusy(true)
    setMsg(null)
    const { data, error } = await supabase.rpc('promote_from_waitlist', { p_cycle: cycleId, p_reason: reason.trim() })
    setBusy(false)
    if (error) return setMsg({ kind: 'error', text: error.message })
    setMsg({ kind: 'ok', text: 'Promoted and approved; the applicant was emailed.' })
    setReason('')
    load()
    return data
  }

  const open = approved == null ? null : Math.max(0, slots - approved)
  return (
    <section className="card" aria-labelledby="waitlist">
      <h2 id="waitlist">Final selection</h2>
      {!finalizedAt && <p className="small muted" style={{ marginTop: 0 }}>The ranking is official; the system is selecting the final beneficiaries ({ranked ?? '…'} ranked applicant{ranked === 1 ? '' : 's'} waiting).</p>}
      {finalizedAt && <p className="small muted" style={{ marginTop: 0 }}>Selection finalized automatically {new Date(finalizedAt).toLocaleString('en-PH')}. A slot freed by a withdrawal goes to the next on the waitlist automatically. A change to one applicant needs a written reason on their file and is logged as an override.</p>}
      <p style={{ marginTop: 0 }}>
        <strong>{approved ?? '…'}</strong> of {slots} slots approved · <strong>{open ?? '…'}</strong> open · <strong>{waiting ?? '…'}</strong> on the waitlist
      </p>
      {open != null && open > 0 && (waiting ?? 0) > 0 ? (
        <div className="row" style={{ alignItems: 'end' }}>
          <label className="field">Reason (logged)
            <input {...need.props} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Slot freed: scholar transferred school" />
            {need.error}
          </label>
          <div><button className="btn" disabled={busy} onClick={() => need.check() && promote()}>Approve the next on the waitlist</button></div>
        </div>
      ) : (
        <p className="small muted" style={{ margin: 0 }}>
          {open === 0 ? 'All slots are filled. When an approved scholar withdraws (Withdraw on their file), a slot opens here.' : 'Nobody is on the waitlist.'}
        </p>
      )}
      {msg && <p className={msg.kind === 'ok' ? 'success' : 'error'} role="status">{msg.text}</p>}
    </section>
  )
}
