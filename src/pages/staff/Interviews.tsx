import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useStaff } from '../../components/StaffLayout'
import { supabase } from '../../lib/supabase'
import type { ReportRow } from '../../lib/report'

interface Interview {
  id: number; application_id: string; slot_start: string; slot_end: string; location: string | null
  status: 'scheduled' | 'done' | 'no_show' | 'cancelled' | 'forfeited'; notes: string | null; batch_id: number | null
}
interface Batch { id: number; label: string; starts_at: string; ends_at: string }
/** One batch time on the scheduling form: a date and a from-to window (the id is only for React). */
interface Window { id: number; date: string; from: string; to: string }
let nextWindowId = 1

const INTERVIEWABLE = ['eligible', 'ranked', 'approved', 'waitlisted', 'submitted', 'under_review']
const day = (iso: string) => new Date(iso).toLocaleDateString('en-PH', { weekday: 'short', month: 'short', day: 'numeric' })
const time = (iso: string) => new Date(iso).toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit' })
const span = (a: string, b: string) => `${day(a)}, ${time(a)} to ${time(b)}`
const p2 = (n: number) => String(n).padStart(2, '0')
const ymd = (d: Date) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`
/** An ISO time as a datetime-local value in the browser's time zone. */
const toLocalInput = (iso: string | null | undefined) => {
  if (!iso) return ''
  const d = new Date(iso)
  return `${ymd(d)}T${p2(d.getHours())}:${p2(d.getMinutes())}`
}
const minutesOf = (hhmm: string) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m }
const hhmm = (mins: number) => `${p2(Math.floor(mins / 60) % 24)}:${p2(mins % 60)}`

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const clock = (t: string) => new Date(`2000-01-01T${t}`).toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit' })
const longDay = (date: string) =>new Date(`${date}T00:00`).toLocaleDateString('en-PH', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
/** Batch times in the order applicants fill them: by date, then start time. */
const byTime = (a: Window, b: Window) => (a.date + a.from).localeCompare(b.date + b.from)

function tomorrow(): string {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  if (d.getDay() === 0) d.setDate(d.getDate() + 1)
  return ymd(d)
}

/**
 * Interviews in batches (owner, Dec 3). Staff pick applicants, put them in rank or surname order, say how many go in a
 * batch and list the batch times (e.g. ranks 1-5 Tuesday 11:00 to 2:00, ranks 6-10 Tuesday 2:00 to 4:00). Everyone in
 * a batch comes within its time. Missed interviews are listed together; marking No show emails the make-up dates, and a
 * No show can still be marked Passed until the cut-off for late interviews.
 */
export function Interviews() {
  const { cycle, reloadCycles } = useStaff()
  const [rows, setRows] = useState<ReportRow[] | null>(null)
  const [ivs, setIvs] = useState<Interview[]>([])
  const [batches, setBatches] = useState<Map<number, Batch>>(new Map())
  const [names, setNames] = useState<Map<string, string>>(new Map())   // application id -> "Surname, First" for sorting
  // the exam rank (combined score), used before the final ranking exists, which is the case at interview time
  const [examRank, setExamRank] = useState<Map<string, number>>(new Map())
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [order, setOrder] = useState<'rank' | 'name'>('rank')
  const [size, setSize] = useState(5)
  const [windows, setWindows] = useState<Window[]>([])
  const [month, setMonth] = useState(() => tomorrow().slice(0, 7))   // "2026-12", the month on show
  // how the batch times are laid out
  const [startDay, setStartDay] = useState(tomorrow())
  const [dayStart, setDayStart] = useState('09:00')
  const [dayEnd, setDayEnd] = useState('17:00')
  const [batchLen, setBatchLen] = useState(120)   // minutes
  const [saturdays, setSaturdays] = useState(false)
  const [location, setLocation] = useState('Mandaluyong Educational Service Office, City Hall')
  const [formProblem, setFormProblem] = useState<{ at: number | 'count' | 'size' | 'start' | 'hours' | 'single'; text: string } | null>(null)   // number = a batch time's id
  const [step, setStep] = useState<1 | 2 | 3 | null>(null)   // null: the first step with work in it
  // one applicant at a time (schedule, move, or a new time after a missed interview)
  const [single, setSingle] = useState<ReportRow | null>(null)
  // a batch's settings: change its date, time or place (everyone in it moves and is emailed)
  const [batchEdit, setBatchEdit] = useState<{ id: number; label: string; count: number; date: string; from: string; to: string; place: string } | null>(null)
  const [batchProblem, setBatchProblem] = useState<string | null>(null)
  const [sDate, setSDate] = useState(tomorrow())
  const [sFrom, setSFrom] = useState('09:00')
  const [sTo, setSTo] = useState('09:30')
  const [panel, setPanel] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [notes, setNotes] = useState<Record<number, string>>({})
  const [forfeitFor, setForfeitFor] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const [reasonMissing, setReasonMissing] = useState(false)
  const [makeup, setMakeup] = useState('')
  const [cutoff, setCutoff] = useState('')
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const cycleId = cycle?.id
  // the batch window's left column scrolls with the page until its last part is in view, then stays there while the
  // (longer) batch list keeps scrolling: no empty space beside a long list (owner, Dec 3)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const leftRef = useRef<HTMLDivElement | null>(null)
  const [leftTop, setLeftTop] = useState(18)
  useEffect(() => {
    const body = bodyRef.current, left = leftRef.current
    if (!panel || !body || !left) return
    const fit = () => setLeftTop(Math.min(18, body.clientHeight - left.offsetHeight - 18))
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(body)
    ro.observe(left)
    return () => ro.disconnect()
  }, [panel])

  useEffect(() => {
    setMakeup(cycle?.interview_makeup ?? '')
    setCutoff(toLocalInput(cycle?.interview_cutoff_at))
  }, [cycle?.interview_makeup, cycle?.interview_cutoff_at])

  const load = useCallback(async () => {
    if (cycleId == null) return
    const { data, error } = await supabase.rpc('cycle_report', { p_cycle: cycleId })
    if (error) return setMsg({ kind: 'error', text: error.message })
    // step 2 applicants only (a step-1 "submitted" application has no exam result yet)
    const list = ((data as ReportRow[]) ?? []).filter((r) => INTERVIEWABLE.includes(r.status)
      && (!['submitted', 'under_review'].includes(r.status) || r.exam_result === 'passed'))
    setRows(list)
    const ids = list.map((r) => r.application_id)
    if (ids.length === 0) return setIvs([])
    const [iv, bt, apps] = await Promise.all([
      supabase.from('interviews').select('id,application_id,slot_start,slot_end,location,status,notes,batch_id')
        .in('application_id', ids).order('slot_start', { ascending: false }),
      supabase.from('interview_batches').select('id,label,starts_at,ends_at').eq('cycle_id', cycleId),
      supabase.from('applications').select('id,applicant_id,academic_rank').in('id', ids),
    ])
    setIvs((iv.data as Interview[]) ?? [])
    setBatches(new Map(((bt.data as Batch[]) ?? []).map((b) => [b.id, b])))
    // surnames for the alphabetical order (the report only has the full name)
    const appRows = (apps.data as { id: string; applicant_id: string; academic_rank: number | null }[]) ?? []
    setExamRank(new Map(appRows.filter((a) => a.academic_rank != null).map((a) => [a.id, a.academic_rank!])))
    const byApplicant = new Map(appRows.map((a) => [a.applicant_id, a.id]))
    if (byApplicant.size) {
      const { data: ps } = await supabase.from('profiles').select('id,surname,first_name').in('id', [...byApplicant.keys()])
      setNames(new Map(((ps as { id: string; surname: string | null; first_name: string | null }[]) ?? [])
        .map((p) => [byApplicant.get(p.id)!, `${p.surname ?? ''}, ${p.first_name ?? ''}`.toLowerCase()])))
    }
  }, [cycleId])

  useEffect(() => {
    load()
  }, [load])

  const active = useMemo(() => {
    const m = new Map<string, Interview>()
    for (const i of ivs) if (i.status === 'scheduled') m.set(i.application_id, i)
    return m
  }, [ivs])
  const latest = useMemo(() => {
    const m = new Map<string, Interview>()
    for (const i of ivs) if (i.status !== 'cancelled' && !m.has(i.application_id)) m.set(i.application_id, i)
    return m
  }, [ivs])

  // the picked applicants in the chosen order (rows are already in rank order)
  const ordered = useMemo(() => {
    const list = (rows ?? []).filter((r) => picked.has(r.application_id))
    if (order === 'rank') list.sort((x, y) => rankOf(x) - rankOf(y))
    if (order === 'name') {
      const key = (r: ReportRow) => names.get(r.application_id) ?? r.full_name.toLowerCase()
      list.sort((x, y) => key(x).localeCompare(key(y)))
    }
    return list
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, picked, order, names, examRank])
  function rankOf(r: ReportRow): number { return r.rank ?? examRank.get(r.application_id) ?? Number.MAX_SAFE_INTEGER }
  const groups = useMemo(() => {
    const out: ReportRow[][] = []
    const n = Math.floor(size)
    if (!(n >= 1)) return out   // the box is empty: no batches until a number is typed
    for (let k = 0; k < ordered.length; k += n) out.push(ordered.slice(k, k + n))
    return out
  }, [ordered, size])

  function toggle(id: string) {
    const next = new Set(picked)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setPicked(next)
  }

  // batch k is windows[k] and gets groups[k]: a batch keeps its applicants when staff move it to another day
  const sorted = useMemo(() => [...windows].sort(byTime), [windows])   // for showing them by day
  const batchNo = (w: Window) => windows.findIndex((x) => x.id === w.id)
  const [moving, setMoving] = useState<number | null>(null)            // the batch picked to move to another day

  function setWindow(id: number, w: Partial<Window>) {
    setWindows(windows.map((x) => (x.id === id ? { ...x, ...w } : x)))
    setFormProblem(null)
  }
  // interviews already booked, by day. A day that has interviews is taken: no new batch goes there (owner, Dec 3:
  // "prevent multiple interview batches in a day")
  const booked = useMemo(() => {
    const m = new Map<string, { key: string; start: string; end: string; label: string | null; names: string[] }[]>()
    const nameOf = new Map((rows ?? []).map((r) => [r.application_id, r.full_name]))
    for (const i of active.values()) {
      const date = ymd(new Date(i.slot_start))
      const key = i.batch_id != null ? `b${i.batch_id}` : `i${i.id}`
      const list = m.get(date) ?? []
      let slot = list.find((x) => x.key === key)
      if (!slot) {
        slot = { key, start: i.slot_start, end: i.slot_end, label: i.batch_id != null ? batches.get(i.batch_id)?.label ?? null : null, names: [] }
        list.push(slot)
      }
      slot.names.push(nameOf.get(i.application_id) ?? 'Applicant')
      m.set(date, list)
    }
    for (const list of m.values()) list.sort((a, b) => a.start.localeCompare(b.start))
    return m
  }, [active, rows, batches])
  const taken = (date: string) => (booked.get(date) ?? []).length > 0

  /** The batch times, laid out automatically (owner: "make it automatic and adjust based on the persons per batch"):
   *  one batch per group, back to back from the first day's start time; when the next batch would end after the day's
   *  end it moves to the next working day (no Sundays; Saturdays only if ticked). Staff can still change a batch's
   *  time; changing a setting or the number per batch lays them out again. */
  const layoutProblem = useMemo(() => {
    const free = minutesOf(dayEnd) - minutesOf(dayStart)
    if (!dayStart || !dayEnd || free <= 0) return 'The day must end after it starts.'
    if (batchLen > free) return `A ${batchLen / 60}-hour batch does not fit between ${clock(dayStart)} and ${clock(dayEnd)}.`
    return null
  }, [dayStart, dayEnd, batchLen])
  useEffect(() => {
    if (layoutProblem || !startDay) return setWindows([])
    const out: Window[] = []
    const d = new Date(`${startDay}T00:00`)
    // no Sundays, no Saturdays unless ticked, and no day that already has interviews
    const skip = () => { while (d.getDay() === 0 || (d.getDay() === 6 && !saturdays) || booked.has(ymd(d))) d.setDate(d.getDate() + 1) }
    skip()
    let t = minutesOf(dayStart)
    for (let k = 0; k < groups.length; k++) {
      if (t + batchLen > minutesOf(dayEnd)) { d.setDate(d.getDate() + 1); skip(); t = minutesOf(dayStart) }
      out.push({ id: nextWindowId++, date: ymd(d), from: hhmm(t), to: hhmm(t + batchLen) })
      t += batchLen
    }
    setWindows(out)
    setMoving(null)
    setFormProblem(null)
  }, [groups.length, startDay, dayStart, dayEnd, batchLen, saturdays, layoutProblem, booked])

  // the month grid: blanks before the 1st, then each day
  const calendar = useMemo(() => {
    const [y, m] = month.split('-').map(Number)
    const cells: (string | null)[] = Array(new Date(y, m - 1, 1).getDay()).fill(null)
    for (let d = 1; d <= new Date(y, m, 0).getDate(); d++) cells.push(`${month}-${p2(d)}`)
    return { y, m, cells }
  }, [month])
  function shiftMonth(by: number) {
    const [y, m] = month.split('-').map(Number)
    const d = new Date(y, m - 1 + by, 1)
    setMonth(`${d.getFullYear()}-${p2(d.getMonth() + 1)}`)
  }
  const today = ymd(new Date())

  /** Checks the form like the database will, marking the box with the problem (nothing is greyed out). */
  function checkForm(): boolean {
    if (!(size >= 1 && size <= 200)) { setFormProblem({ at: 'size', text: 'A batch has 1 to 200 applicants.' }); return false }
    if (!startDay || startDay < ymd(new Date())) { setFormProblem({ at: 'start', text: 'Pick a first day from today on.' }); return false }
    if (layoutProblem) { setFormProblem({ at: 'hours', text: layoutProblem }); return false }
    for (let k = 0; k < Math.min(windows.length, groups.length); k++) {
      const w = windows[k]
      const fail = (text: string) => { setFormProblem({ at: w.id, text }); return false }
      if (!w.from || !w.to) return fail(`Batch ${k + 1}: give the time.`)
      if (minutesOf(w.to) <= minutesOf(w.from)) return fail(`Batch ${k + 1} must end after it starts.`)
      if (new Date(`${w.date}T${w.from}`) < new Date()) return fail(`Batch ${k + 1} starts in the past.`)
      if (taken(w.date)) return fail(`${longDay(w.date)} already has interviews. Click Batch ${k + 1} and pick a free day.`)
    }
    if (windows.length < groups.length) {
      const more = groups.length - windows.length
      setFormProblem({ at: 'count', text: `${ordered.length} applicants in batches of ${size} need ${groups.length} batch times. Pick a day on the calendar and add ${more} more.` })
      return false
    }
    return true
  }

  async function schedule() {
    if (ordered.length === 0 || !cycle || !checkForm()) return
    setBusy('schedule')
    setMsg(null)
    const { data, error } = await supabase.rpc('schedule_interview_batches', {
      p_cycle: cycle.id, p_apps: ordered.map((r) => r.application_id), p_size: size,
      p_windows: windows.slice(0, groups.length).map((w) => ({
        start: new Date(`${w.date}T${w.from}`).toISOString(), end: new Date(`${w.date}T${w.to}`).toISOString(),
      })),
      p_location: location, p_order: order,
    })
    setBusy(null)
    if (error) return setMsg({ kind: 'error', text: error.message })
    setMsg({ kind: 'ok', text: `Scheduled ${data} applicant${data === 1 ? '' : 's'} in ${groups.length} batch${groups.length === 1 ? '' : 'es'}. Each one was emailed their batch time.` })
    setPicked(new Set())
    setWindows([])
    setPanel(false)
    load()
  }

  async function setStatus(i: Interview, status: 'done' | 'no_show' | 'cancelled') {
    setBusy(String(i.id))
    setMsg(null)
    const { error } = await supabase.rpc('set_interview_status', { p_interview: i.id, p_status: status, p_notes: notes[i.id]?.trim() || null })
    setBusy(null)
    if (error) return setMsg({ kind: 'error', text: error.message })
    if (status === 'no_show') setMsg({ kind: 'ok', text: 'Marked as No show. The applicant was emailed and is now under Second chance.' })
    load()
  }

  async function markAllNoShow(list: Interview[]) {
    setBusy('noshow')
    setMsg(null)
    const { data, error } = await supabase.rpc('mark_interviews_no_show', { p_interviews: list.map((i) => i.id) })
    setBusy(null)
    if (error) return setMsg({ kind: 'error', text: error.message })
    setMsg({ kind: 'ok', text: `Marked ${data} as No show and emailed them. They are under Second chance.` })
    load()
  }

  async function saveFollowup() {
    if (!cycle) return
    setBusy('followup')
    setMsg(null)
    const { error } = await supabase.rpc('set_interview_followup', {
      p_cycle: cycle.id, p_makeup: makeup, p_cutoff: cutoff ? new Date(cutoff).toISOString() : null,
    })
    setBusy(null)
    if (error) return setMsg({ kind: 'error', text: error.message })
    setMsg({ kind: 'ok', text: 'Saved the cut-off for late interviews.' })
    reloadCycles()
  }

  async function forfeit(appId: string) {
    if (!reason.trim()) return setReasonMissing(true)
    setBusy(appId)
    setMsg(null)
    const { error } = await supabase.rpc('forfeit_application', { p_app: appId, p_reason: reason.trim() })
    if (error && /before the final selection/.test(error.message)) {
      setBusy(null)
      return setMsg({ kind: 'error', text: 'This applicant already has a final result, so the interview result can no longer change it.' })
    }
    setBusy(null)
    if (error) return setMsg({ kind: 'error', text: error.message })
    setMsg({ kind: 'ok', text: 'Marked as did not pass. The applicant is out of the ranking and sees the reason in the portal.' })
    setForfeitFor(null)
    setReason('')
    load()
  }

  /** Someone else's interview on that day (for one applicant: their own interview does not count). */
  function otherOnDay(date: string) {
    return [...active.values()].some((i) => ymd(new Date(i.slot_start)) === date && i.application_id !== single?.application_id)
  }

  function openBatchEdit(i: Interview, count: number) {
    const st = new Date(i.slot_start), en = new Date(i.slot_end)
    setBatchEdit({ id: i.batch_id!, label: batches.get(i.batch_id!)?.label ?? '', count, date: ymd(st),
      from: `${p2(st.getHours())}:${p2(st.getMinutes())}`, to: `${p2(en.getHours())}:${p2(en.getMinutes())}`, place: i.location ?? '' })
    setBatchProblem(null)
  }

  async function saveBatchEdit() {
    if (!batchEdit) return
    const { id, date, from, to, place } = batchEdit
    if (!date || !from || !to) return setBatchProblem('Give the date and the time.')
    if (minutesOf(to) <= minutesOf(from)) return setBatchProblem('The batch must end after it starts.')
    const start = new Date(`${date}T${from}`)
    if (start < new Date()) return setBatchProblem('This time has passed. Pick a later one.')
    if ([...active.values()].some((i) => i.batch_id !== id && ymd(new Date(i.slot_start)) === date)) {
      return setBatchProblem(`${longDay(date)} already has interviews. Pick a free day.`)
    }
    setBusy('batchedit')
    setMsg(null)
    const { data, error } = await supabase.rpc('move_interview_batch', {
      p_batch: id, p_start: start.toISOString(), p_end: new Date(`${date}T${to}`).toISOString(), p_location: place,
    })
    setBusy(null)
    if (error) return setBatchProblem(error.message)
    setMsg({ kind: 'ok', text: `Batch ${batchEdit.label} moved to ${span(start.toISOString(), new Date(`${date}T${to}`).toISOString())}. ${data} applicant${data === 1 ? ' was' : 's were'} emailed the new time.` })
    setBatchEdit(null)
    load()
  }

  function openSingle(r: ReportRow) {
    const a = active.get(r.application_id)
    if (a) {
      const st = new Date(a.slot_start), en = new Date(a.slot_end)
      setSDate(ymd(st)); setSFrom(`${p2(st.getHours())}:${p2(st.getMinutes())}`); setSTo(`${p2(en.getHours())}:${p2(en.getMinutes())}`)
      if (st < new Date()) setSDate(tomorrow())
    }
    setFormProblem(null)
    setSingle(r)
  }

  /** One applicant: schedule, move, or a new time after a missed interview (schedule_interview cancels an open slot). */
  async function scheduleOne() {
    if (!single) return
    const fail = (text: string) => setFormProblem({ at: 'single', text })
    if (!sDate || !sFrom || !sTo) return fail('Give the date and the time.')
    const mins = minutesOf(sTo) - minutesOf(sFrom)
    if (mins <= 0) return fail('The interview must end after it starts.')
    if (mins < 5 || mins > 240) return fail('An interview lasts 5 minutes to 4 hours.')
    const start = new Date(`${sDate}T${sFrom}`)
    if (start < new Date()) return fail('This time has passed. Pick a later one.')
    if (otherOnDay(sDate)) return fail(`${longDay(sDate)} already has interviews. Pick a free day.`)
    setBusy('single')
    setMsg(null)
    const { error } = await supabase.rpc('schedule_interview', {
      p_app: single.application_id, p_start: start.toISOString(), p_minutes: mins, p_location: location,
    })
    setBusy(null)
    if (error) return fail(error.message)
    setMsg({ kind: 'ok', text: `${single.full_name} is scheduled on ${span(start.toISOString(), new Date(`${sDate}T${sTo}`).toISOString())} and was emailed the time.` })
    setSingle(null)
    load()
  }

  if (!cycle) return <p className="muted">No program cycle yet.</p>

  const now = new Date()
  const savedCutoff = cycle.interview_cutoff_at ? new Date(cycle.interview_cutoff_at) : null
  const lateOpen = !savedCutoff || now <= savedCutoff
  const all = rows ?? []
  const todayKey = now.toDateString()
  const decided = (r: ReportRow) => ['approved', 'waitlisted', 'not_selected', 'ranked'].includes(r.status)
  const settled = (r: ReportRow) => ['done', 'forfeited'].includes(latest.get(r.application_id)?.status ?? '')
  // every applicant is in exactly one step of the flow
  const stepOf = (r: ReportRow): 1 | 2 | 3 | 'done' => {
    if (decided(r) || settled(r)) return 'done'
    const a = active.get(r.application_id)
    if (a) return new Date(a.slot_end) < now ? 3 : 2
    return latest.get(r.application_id)?.status === 'no_show' ? 3 : 1
  }
  const bySlot = (x: ReportRow, y: ReportRow) => active.get(x.application_id)!.slot_start.localeCompare(active.get(y.application_id)!.slot_start)
  const toSchedule = all.filter((r) => stepOf(r) === 1).sort((x, y) => rankOf(x) - rankOf(y))
  const upcoming = all.filter((r) => stepOf(r) === 2).sort(bySlot)
  const missed = all.filter((r) => stepOf(r) === 3).sort((x, y) => rankOf(x) - rankOf(y))
  const finished = all.filter((r) => stepOf(r) === 'done').sort((x, y) => rankOf(x) - rankOf(y))
  const open = toSchedule.length + upcoming.length + missed.length
  const passedRows = finished.filter((r) => latest.get(r.application_id)?.status === 'done' || decided(r))
  const notPassedRows = finished.filter((r) => latest.get(r.application_id)?.status === 'forfeited' && !decided(r))
  const unmarkedPast = missed.map((r) => active.get(r.application_id)).filter((a): a is Interview => !!a)
  const shown = step ?? (toSchedule.length ? 1 : upcoming.length || !missed.length ? 2 : 3)
  const slotText = (i: Interview) => `${span(i.slot_start, i.slot_end)}${i.batch_id && batches.get(i.batch_id) ? ` · Batch ${batches.get(i.batch_id)!.label}` : ''}`
  const go = (s: 1 | 2 | 3) => { setStep(s); setPicked(new Set()); setForfeitFor(null) }

  // the upcoming interviews by day, then by batch (or single slot)
  const days: { key: string; label: string; slots: { key: string; i: Interview; rows: ReportRow[] }[] }[] = []
  for (const r of upcoming) {
    const a = active.get(r.application_id)!
    const dk = new Date(a.slot_start).toDateString()
    let d = days.find((x) => x.key === dk)
    if (!d) { d = { key: dk, label: `${day(a.slot_start)}${dk === todayKey ? ' · Today' : ''}`, slots: [] }; days.push(d) }
    const sk = a.batch_id != null ? `b${a.batch_id}` : `t${a.slot_start}${a.slot_end}`
    let s = d.slots.find((x) => x.key === sk)
    if (!s) { s = { key: sk, i: a, rows: [] }; d.slots.push(s) }
    s.rows.push(r)
  }

  const who = (r: ReportRow) => (
    <><Link to={`/staff/applicants/${r.application_id}`} state={{ from: '/staff/interviews' }}>{r.full_name}</Link>
      <div className="small muted">{r.student_number ?? ''}</div></>
  )
  const pickBox = (r: ReportRow) => (
    <input type="checkbox" aria-label={`Select ${r.full_name}`} checked={picked.has(r.application_id)} onChange={() => toggle(r.application_id)} />
  )
  const notPassedButton = (r: ReportRow) => (
    <button className="btn-danger-link" onClick={() => { setForfeitFor(r.application_id); setReason(''); setReasonMissing(false) }}>Did not pass…</button>
  )
  // the "did not pass" reason box, in place of a row's buttons
  const forfeitBox = (r: ReportRow) => forfeitFor !== r.application_id ? null : (
    <span style={{ display: 'grid', gap: 6 }}>
      <textarea aria-label="Why did the applicant not pass?" aria-invalid={reasonMissing && !reason.trim()} rows={2}
        placeholder="Why? (required) e.g. did not come before the cut-off; income higher than declared"
        value={reason} onChange={(e) => setReason(e.target.value)} style={{ minWidth: 260 }} />
      {reasonMissing && !reason.trim() && <span className="field-error" role="alert">Write why the applicant did not pass.</span>}
      <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button className="btn btn-danger-outline" aria-busy={busy === r.application_id} disabled={busy === r.application_id}
          onClick={() => forfeit(r.application_id)}>Mark as did not pass</button>
        <button className="btn-danger-link" onClick={() => { setForfeitFor(null); setReason(''); setReasonMissing(false) }}>Back</button>
      </span>
    </span>
  )
  const notesBox = (i: Interview) => (
    <input aria-label="Interview notes" placeholder="Notes (optional)" style={{ maxWidth: 170 }}
      value={notes[i.id] ?? ''} onChange={(e) => setNotes({ ...notes, [i.id]: e.target.value })} />
  )
  const selectAll = (list: ReportRow[]) => list.length > 1 && (
    <button type="button" className="btn btn-plain small" onClick={() => setPicked(picked.size === list.length ? new Set() : new Set(list.map((r) => r.application_id)))}>
      {picked.size === list.length ? 'Clear the selection' : `Select all ${list.length}`}
    </button>
  )

  const STEPS: { n: 1 | 2 | 3; title: string; sub: string; count: number }[] = [
    { n: 1, title: 'To schedule', sub: toSchedule.length ? `${toSchedule.length} without a time` : 'Everyone has a time', count: toSchedule.length },
    { n: 2, title: 'Interviews', sub: upcoming.length ? `${upcoming.length} coming up` : 'None coming up', count: upcoming.length },
    { n: 3, title: 'Second chance', sub: missed.length ? `${missed.length} missed` : 'Nobody missed', count: missed.length },
  ]

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Interviews</h1>
          <p>Schedule the eligible applicants, interview them, and give those who missed a second chance. The ranking starts
            when every interview is done; only applicants marked <b>Passed</b> are ranked.</p>
        </div>
      </div>

      {cycle.selection_finalized_at && (
        <div className="banner info" role="note">
          The final selection for this cycle was made on {new Date(cycle.selection_finalized_at).toLocaleString('en-PH', { dateStyle: 'long', timeStyle: 'short' })}.
          Interview results can no longer change it.
        </div>
      )}

      <nav className="iv-flow" aria-label="Interview steps">
        {STEPS.map((s) => {
          const done = s.count === 0 && all.length > 0
          return (
            <button key={s.n} type="button" className={`iv-step${done ? ' done' : ''}`} aria-current={shown === s.n ? 'step' : undefined} onClick={() => go(s.n)}>
              <span className="num" aria-hidden="true">{done ? '✓' : s.n}</span>
              <span><span className="t">{s.title}</span><span className="s">{s.sub}</span></span>
            </button>
          )
        })}
      </nav>

      {all.length > 0 && (
        <p className={`iv-gate ${open ? '' : 'ok'}`} role="status">
          {open
            ? <>The ranking starts when every interview is done: <b>{open}</b> still open ({[toSchedule.length && `${toSchedule.length} to schedule`, upcoming.length && `${upcoming.length} coming up`, missed.length && `${missed.length} missed`].filter(Boolean).join(', ')}).</>
            : <>Every interview is done: {passedRows.length} passed, {notPassedRows.length} did not pass. The ranking can start: see <Link to="/staff/ranking">Ranking</Link>.</>}
        </p>
      )}

      {msg && <p className={msg.kind === 'ok' ? 'success' : 'error'} role="status">{msg.text}</p>}

      {shown === 1 && (
        <section className="card" aria-labelledby="s1-h">
          <div className="iv-sec-head">
            <div>
              <h2 id="s1-h">1. Eligible applicants to schedule</h2>
              <p className="muted small">Applicants who passed step 2 and have no interview time yet. Schedule one with <b>Schedule</b>,
                or tick several and schedule them in batches. Each one is emailed the time.</p>
            </div>
            {selectAll(toSchedule)}
          </div>
          {rows && toSchedule.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>{all.length ? <>Everyone has an interview time. <button className="link-btn" onClick={() => go(2)}>See the interviews</button></> : 'Nobody yet. Applicants appear here once they have submitted step 2 and it is checked.'}</p>
          ) : (
            <div className="scroll-box" style={{ maxHeight: 'calc(100vh - var(--stick-top) - 300px)' }}>
              <table className="table" style={{ minWidth: 720 }}>
                <thead><tr><th><span className="sr">Select</span></th><th>Rank</th><th>Applicant</th><th>Interview</th></tr></thead>
                <tbody>
                  {toSchedule.map((r) => (
                    <tr key={r.application_id} style={picked.has(r.application_id) ? { background: 'var(--blue-tint)' } : undefined}>
                      <td>{pickBox(r)}</td>
                      <td>{rankOf(r) === Number.MAX_SAFE_INTEGER ? '—' : rankOf(r)}</td>
                      <td>{who(r)}</td>
                      <td>{forfeitBox(r) ?? (
                        <span className="iv-actions">
                          <button className="btn" onClick={() => openSingle(r)}>Schedule</button>
                          {notPassedButton(r)}
                        </span>
                      )}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {shown === 2 && (
        <section aria-labelledby="s2-h">
          <div className="card iv-sec-head" style={{ marginBottom: 12 }}>
            <div>
              <h2 id="s2-h">2. Interviews</h2>
              <p className="muted small">After you interview someone, mark <b>Passed</b>. If they do not come, mark <b>No show</b>: they move to
                Second chance and are emailed. Anyone whose time passes without a result moves there too.</p>
            </div>
          </div>
          {days.length === 0 && <section className="card"><p className="muted" style={{ margin: 0 }}>No interviews coming up.{toSchedule.length > 0 && <> <button className="link-btn" onClick={() => go(1)}>Schedule the {toSchedule.length} without a time</button></>}</p></section>}
          {days.map((d) => (
            <section key={d.key} className="card" aria-label={d.label}>
              <h3 style={{ margin: '0 0 10px' }}>{d.label}</h3>
              {d.slots.map((s) => (
                <div key={s.key} className="day-batch">
                  <div className="iv-slot-head">
                    <strong>{s.i.batch_id && batches.get(s.i.batch_id) ? `Batch ${batches.get(s.i.batch_id)!.label}` : 'Interview'} · {time(s.i.slot_start)} to {time(s.i.slot_end)}</strong>
                    <span className="iv-slot-meta">
                      <span className="small muted">{s.i.location ?? ''} · {s.rows.length} applicant{s.rows.length === 1 ? '' : 's'}
                        {new Date(s.i.slot_start) <= now && new Date(s.i.slot_end) >= now ? ' · happening now' : ''}</span>
                      {s.i.batch_id != null && (
                        <button type="button" className="btn btn-plain small" onClick={() => openBatchEdit(s.i, s.rows.length)}>
                          <span aria-hidden="true">⚙</span> Change date or time
                        </button>
                      )}
                    </span>
                  </div>
                  <table className="table">
                    <tbody>
                      {s.rows.map((r) => {
                        const a = active.get(r.application_id)!
                        return (
                          <tr key={r.application_id}>
                            <td style={{ width: '38%' }}>{who(r)}</td>
                            <td>{forfeitBox(r) ?? (
                              <span className="iv-actions">
                                {notesBox(a)}
                                <button className="btn btn-ok" disabled={busy === String(a.id)} onClick={() => setStatus(a, 'done')}>Passed</button>
                                <button className="btn btn-plain" disabled={busy === String(a.id)} onClick={() => setStatus(a, 'no_show')}>No show</button>
                                <button className="link-btn small" onClick={() => openSingle(r)}>Move</button>
                                {notPassedButton(r)}
                              </span>
                            )}</td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              ))}
            </section>
          ))}
          {finished.length > 0 && (
            <section className="card" aria-label="Interview results">
              <h3 style={{ marginTop: 0 }}>Done ({finished.length})</h3>
              <table className="table">
                <thead><tr><th>Rank</th><th>Applicant</th><th>Result</th><th>Interview</th></tr></thead>
                <tbody>
                  {finished.map((r) => {
                    const last = latest.get(r.application_id)
                    return (
                      <tr key={r.application_id}>
                        <td>{rankOf(r) === Number.MAX_SAFE_INTEGER ? '—' : rankOf(r)}</td>
                        <td>{who(r)}</td>
                        <td>{decided(r) ? <span className={`pill small ${r.status === 'approved' ? 'ok' : ''}`}>Final: {r.status === 'approved' ? 'selected' : r.status === 'not_selected' ? 'not selected' : r.status}</span>
                          : last?.status === 'done' ? <span className="pill ok small">Passed</span> : <span className="pill small">Did not pass</span>}</td>
                        <td className="small muted">{last ? `${slotText(last)}${last.notes ? ` · ${last.notes}` : ''}` : ''}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </section>
          )}
        </section>
      )}

      {shown === 3 && (
        <>
          <section className="card" aria-labelledby="mk-h">
            <div className="iv-sec-head">
              <div>
                <h2 id="mk-h">3. Second chance</h2>
                <p className="muted small">Applicants who missed their interview. Give them a new time (one by one, or tick several for a make-up
                  batch). One who comes late can still be marked <b>Passed (late)</b> until the cut-off.</p>
              </div>
              <div className="iv-cutoff">
                <label className="field" style={{ margin: 0 }}>Late interviews accepted until
                  <input type="datetime-local" value={cutoff} onChange={(e) => setCutoff(e.target.value)} />
                </label>
                <button className="btn btn-plain" aria-busy={busy === 'followup'} disabled={busy === 'followup'} onClick={saveFollowup}>Save</button>
                {savedCutoff && <span className={`small ${lateOpen ? 'muted' : 'error'}`} style={{ flexBasis: '100%' }}>
                  {lateOpen ? `Open until ${savedCutoff.toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' })}.` : 'The cut-off has passed: late interviews are closed.'}
                </span>}
              </div>
            </div>
            <div className="iv-sec-head">
              <div>
                {unmarkedPast.length > 0 && (
                  <p className="small" style={{ margin: 0 }}>
                    {unmarkedPast.length} applicant{unmarkedPast.length === 1 ? '' : 's'} whose time passed {unmarkedPast.length === 1 ? 'has' : 'have'} no result yet.{' '}
                    <button className="btn btn-plain small" aria-busy={busy === 'noshow'} disabled={busy === 'noshow'} onClick={() => markAllNoShow(unmarkedPast)}>
                      Mark {unmarkedPast.length === 1 ? 'them' : `all ${unmarkedPast.length}`} as No show and email them
                    </button>
                  </p>
                )}
              </div>
              {selectAll(missed)}
            </div>
            {missed.length === 0 ? <p className="muted" style={{ margin: 0 }}>Nobody missed an interview.</p> : (
              <div className="scroll-box" style={{ maxHeight: 'calc(100vh - var(--stick-top) - 300px)' }}>
                <table className="table" style={{ minWidth: 820 }}>
                  <thead><tr><th><span className="sr">Select</span></th><th>Applicant</th><th>What happened</th><th>Second chance</th></tr></thead>
                  <tbody>
                    {missed.map((r) => {
                      const a = active.get(r.application_id)
                      const last = latest.get(r.application_id)!
                      return (
                        <tr key={r.application_id} style={picked.has(r.application_id) ? { background: 'var(--blue-tint)' } : undefined}>
                          <td>{pickBox(r)}</td>
                          <td>{who(r)}</td>
                          <td>{a
                            ? <><span className="pill warn small">No result yet</span><div className="small muted">{slotText(a)}</div></>
                            : <><span className="pill small">No show</span><div className="small muted">{slotText(last)}</div></>}</td>
                          <td>{forfeitBox(r) ?? (
                            <span className="iv-actions">
                              {a ? <>
                                <button className="btn btn-ok" disabled={busy === String(a.id)} onClick={() => setStatus(a, 'done')} title="They came: interviewed">Passed</button>
                                <button className="btn btn-plain" disabled={busy === String(a.id)} onClick={() => setStatus(a, 'no_show')}>No show</button>
                              </> : <>
                                {lateOpen && <>{notesBox(last)}<button className="btn btn-ok" disabled={busy === String(last.id)} onClick={() => setStatus(last, 'done')}
                                  title="Came late, before the cut-off">Passed (late)</button></>}
                                <button className="btn btn-plain" onClick={() => openSingle(r)}>Give a new time</button>
                              </>}
                              {notPassedButton(r)}
                            </span>
                          )}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      {picked.size > 0 && !panel && (
        <div className="action-bar" role="region" aria-label="Selected applicants">
          <strong>{picked.size} selected</strong>
          <button className="btn" onClick={() => { setFormProblem(null); setPanel(true) }}>{shown === 3 ? 'Schedule a make-up batch…' : 'Schedule in batches…'}</button>
          <button type="button" className="link-light" onClick={() => setPicked(new Set())}>Clear</button>
        </div>
      )}

      {batchEdit && (
        <>
          <div className="drawer-shade" onClick={() => setBatchEdit(null)} />
          <aside className="drawer center" role="dialog" aria-modal="true" aria-labelledby="be-h">
            <div className="drawer-head">
              <h2 id="be-h">Batch {batchEdit.label} settings</h2>
              <button type="button" className="drawer-close" aria-label="Close" onClick={() => setBatchEdit(null)}>×</button>
            </div>
            <p className="small muted" style={{ margin: 0 }}>Change the date, time or place. All {batchEdit.count} applicant{batchEdit.count === 1 ? '' : 's'} in
              this batch move with it and are emailed the new time; the reminder is sent again the day before.</p>
            <div className="settings-grid">
              <label className="field" style={{ margin: 0, gridColumn: '1 / -1' }}>Date
                <input type="date" value={batchEdit.date} min={ymd(new Date())} aria-invalid={batchProblem ? true : undefined}
                  onChange={(e) => { setBatchEdit({ ...batchEdit, date: e.target.value }); setBatchProblem(null) }} />
              </label>
              <label className="field" style={{ margin: 0 }}>From
                <input type="time" value={batchEdit.from} aria-invalid={batchProblem ? true : undefined}
                  onChange={(e) => { setBatchEdit({ ...batchEdit, from: e.target.value }); setBatchProblem(null) }} />
              </label>
              <label className="field" style={{ margin: 0 }}>To
                <input type="time" value={batchEdit.to} aria-invalid={batchProblem ? true : undefined}
                  onChange={(e) => { setBatchEdit({ ...batchEdit, to: e.target.value }); setBatchProblem(null) }} />
              </label>
              <label className="field" style={{ margin: 0, gridColumn: '1 / -1' }}>Place
                <input value={batchEdit.place} onChange={(e) => setBatchEdit({ ...batchEdit, place: e.target.value })} />
              </label>
            </div>
            {batchProblem && <span className="field-error" role="alert">{batchProblem}</span>}
            <div className="modal-foot-btns" style={{ justifyContent: 'flex-end', borderTop: '1px solid var(--line)', paddingTop: 14 }}>
              <button className="btn btn-plain" onClick={() => setBatchEdit(null)}>Cancel</button>
              <button className="btn" aria-busy={busy === 'batchedit'} disabled={busy === 'batchedit'} onClick={saveBatchEdit}>
                {busy === 'batchedit' ? 'Saving…' : `Save and email ${batchEdit.count}`}
              </button>
            </div>
          </aside>
        </>
      )}

      {single && (
        <>
          <div className="drawer-shade" onClick={() => setSingle(null)} />
          <aside className="drawer center" role="dialog" aria-modal="true" aria-labelledby="one-h">
            <div className="drawer-head">
              <h2 id="one-h">{active.has(single.application_id) ? 'Move the interview' : latest.get(single.application_id)?.status === 'no_show' ? 'Give a new time' : 'Schedule an interview'}</h2>
              <button type="button" className="drawer-close" aria-label="Close" onClick={() => setSingle(null)}>×</button>
            </div>
            <p style={{ margin: 0 }}><b>{single.full_name}</b> <span className="muted small">{single.student_number ?? ''}</span></p>
            {active.get(single.application_id) && <p className="small muted" style={{ margin: 0 }}>Now: {slotText(active.get(single.application_id)!)}. The old time is cancelled.</p>}
            <div className="settings-grid">
              <label className="field" style={{ margin: 0, gridColumn: '1 / -1' }}>Date
                <input type="date" value={sDate} min={ymd(new Date())} aria-invalid={formProblem?.at === 'single' ? true : undefined} onChange={(e) => { setSDate(e.target.value); setFormProblem(null) }} />
              </label>
              <label className="field" style={{ margin: 0 }}>From
                <input type="time" value={sFrom} aria-invalid={formProblem?.at === 'single' ? true : undefined} onChange={(e) => { setSFrom(e.target.value); setFormProblem(null) }} />
              </label>
              <label className="field" style={{ margin: 0 }}>To
                <input type="time" value={sTo} aria-invalid={formProblem?.at === 'single' ? true : undefined} onChange={(e) => { setSTo(e.target.value); setFormProblem(null) }} />
              </label>
              <label className="field" style={{ margin: 0, gridColumn: '1 / -1' }}>Place<input value={location} onChange={(e) => setLocation(e.target.value)} /></label>
            </div>
            {formProblem?.at === 'single' && <span className="field-error" role="alert">{formProblem.text}</span>}
            {formProblem?.at !== 'single' && sDate && otherOnDay(sDate) && (
              <span className="field-error" role="alert">{longDay(sDate)} already has interviews. Pick a free day.</span>
            )}
            <div className="modal-foot-btns" style={{ justifyContent: 'flex-end', borderTop: '1px solid var(--line)', paddingTop: 14 }}>
              <button className="btn btn-plain" onClick={() => setSingle(null)}>Cancel</button>
              <button className="btn" aria-busy={busy === 'single'} disabled={busy === 'single'} onClick={scheduleOne}>
                {busy === 'single' ? 'Scheduling…' : 'Schedule and email'}
              </button>
            </div>
          </aside>
        </>
      )}

      {panel && (() => {
        const dates = [...new Set(windows.slice(0, groups.length).map((w) => w.date))].sort()
        const movingW = windows.find((w) => w.id === moving) ?? null
        const lastDate = dates[dates.length - 1]
        const surnameOf = (r: ReportRow) => (names.get(r.application_id)?.split(',')[0] || r.full_name).replace(/(^|\s)\S/g, (c) => c.toUpperCase())
        return (
          <>
            <div className="drawer-shade" onClick={() => setPanel(false)} />
            <div className="modal" role="dialog" aria-modal="true" aria-labelledby="sched-h">
              <header className="modal-head">
                <div>
                  <h2 id="sched-h">Schedule {ordered.length} applicant{ordered.length === 1 ? '' : 's'} in batches</h2>
                  <p className="muted small">Everyone in a batch comes within its time and is interviewed in the order they arrive.
                    Each one is emailed their batch time and reminded the day before.</p>
                </div>
                <button type="button" className="drawer-close" aria-label="Close" onClick={() => setPanel(false)}>×</button>
              </header>

              <div className="modal-body" ref={bodyRef}>
                <div className="modal-cols">
                  <div className="modal-col m-left" ref={leftRef} style={{ top: leftTop }}>
                    <section className="m-sec">
                      <h3><span className="m-num">1</span>Who goes first</h3>
                      <div className="seg" role="radiogroup" aria-label="Order">
                        <button type="button" role="radio" aria-checked={order === 'rank'} onClick={() => setOrder('rank')}>By rank</button>
                        <button type="button" role="radio" aria-checked={order === 'name'} onClick={() => setOrder('name')}>Alphabetical (surname)</button>
                      </div>
                      <label className="field m-inline">Applicants per batch
                        <input type="number" min={1} max={200} value={size > 0 ? size : ''} placeholder="5" aria-invalid={formProblem?.at === 'size' ? true : undefined}
                          onChange={(e) => { setSize(Number(e.target.value)); setFormProblem(null) }} />
                      </label>
                      {formProblem?.at === 'size'
                        ? <span className="field-error" role="alert">{formProblem.text}</span>
                        : size > 0
                          ? <span className="small muted">{ordered.length} applicant{ordered.length === 1 ? '' : 's'} → <b>{groups.length} batch{groups.length === 1 ? '' : 'es'}</b></span>
                          : <span className="small muted">Type how many applicants go in one batch.</span>}
                    </section>

                    <section className={`m-sec${movingW ? ' moving' : ''}`}>
                      <h3><span className="m-num">2</span>{movingW ? `Pick a new day for Batch ${batchNo(movingW) + 1}` : 'Pick the first day'}</h3>
                      {movingW
                        ? <p className="small" style={{ margin: 0 }}>Only Batch {batchNo(movingW) + 1} moves; it keeps its applicants and its time ({clock(movingW.from)} to {clock(movingW.to)}).
                            {' '}<button type="button" className="link-btn" onClick={() => setMoving(null)}>Done</button></p>
                        : <p className="small muted" style={{ margin: 0 }}>The batches follow one another from this day. To move one batch only, click it in the preview.</p>}
                      <div className={`mini-cal${formProblem?.at === 'start' ? ' bad' : ''}`}>
                        <div className="mini-cal-head">
                          <button type="button" className="cal-nav" aria-label="Previous month" onClick={() => shiftMonth(-1)}>‹</button>
                          <strong aria-live="polite">{MONTHS[calendar.m - 1]} {calendar.y}</strong>
                          <button type="button" className="cal-nav" aria-label="Next month" onClick={() => shiftMonth(1)}>›</button>
                        </div>
                        {formProblem?.at === 'start' && <div className="mini-why" role="alert">{formProblem.text}</div>}
                        <div className="mini-grid">
                          {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d, k) => <span key={k} className="dow" aria-hidden="true">{d}</span>)}
                          {calendar.cells.map((date, k) => {
                            if (!date) return <span key={`b${k}`} />
                            const isNew = dates.includes(date)
                            const isBooked = (booked.get(date) ?? []).length > 0
                            const isPicked = movingW ? date === movingW.date : date === startDay
                            const cls = `${isPicked ? ' start' : ''}${isNew ? ' new' : ''}${date === today ? ' today' : ''}`
                            const marks = <>{Number(date.slice(8))}{isBooked && <i className="dot" aria-hidden="true" />}</>
                            // a day that cannot be picked still answers a click with the reason
                            const why = date < today
                              ? `${longDay(date)} has passed. Pick a day from today on.`
                              : isBooked
                                ? `${longDay(date)} is taken: ${(booked.get(date) ?? []).map((b) => `${b.label ? `Batch ${b.label}, ` : ''}${time(b.start)} to ${time(b.end)} (${b.names.length} applicant${b.names.length === 1 ? '' : 's'})`).join('; ')} ${(booked.get(date) ?? []).length === 1 ? 'is' : 'are'} already scheduled that day. Pick a free day.`
                                : null
                            if (why) {
                              return <button type="button" key={date} className={`d ${date < today ? 'past' : 'taken'}`} title={why} aria-label={why}
                                onClick={() => setFormProblem({ at: 'start', text: why })}>{date < today ? Number(date.slice(8)) : marks}</button>
                            }
                            return <button type="button" key={date} className={`d${cls}`} aria-pressed={isPicked}
                                  aria-label={`${longDay(date)}${isNew ? ', has new batches' : ''}${isBooked ? ', has interviews already' : ''}`}
                                  onClick={() => { if (movingW) setWindow(movingW.id, { date }); else setStartDay(date); setFormProblem(null) }}>{marks}</button>
                          })}
                        </div>
                        <div className="mini-legend">
                          <span><i className="k start" />{movingW ? `Batch ${batchNo(movingW) + 1}'s day` : 'First day'}</span><span><i className="k new" />New batches</span><span><i className="dot" />Taken (already has interviews)</span>
                        </div>
                      </div>
                    </section>

                    <section className="m-sec">
                      <h3><span className="m-num">3</span>Hours</h3>
                      <div className="m-three">
                        <label className="field" style={{ margin: 0 }}>Each batch
                          <select value={batchLen} onChange={(e) => setBatchLen(Number(e.target.value))}>
                            {[30, 60, 90, 120, 150, 180, 240].map((m) => <option key={m} value={m}>{m < 60 ? `${m} min` : `${m / 60} hour${m === 60 ? '' : 's'}`}</option>)}
                          </select>
                        </label>
                        <label className="field" style={{ margin: 0 }}>Day starts
                          <input type="time" value={dayStart} aria-invalid={layoutProblem ? true : undefined} onChange={(e) => setDayStart(e.target.value)} />
                        </label>
                        <label className="field" style={{ margin: 0 }}>Day ends
                          <input type="time" value={dayEnd} aria-invalid={layoutProblem ? true : undefined} onChange={(e) => setDayEnd(e.target.value)} />
                        </label>
                      </div>
                      {layoutProblem && <span className="field-error" role="alert">{layoutProblem}</span>}
                      <label className="check-line small"><input type="checkbox" checked={saturdays} onChange={(e) => setSaturdays(e.target.checked)} /> Also use Saturdays (Sundays are always skipped)</label>
                    </section>

                    <section className="m-sec">
                      <h3><span className="m-num">4</span>Place</h3>
                      <input aria-label="Place" value={location} onChange={(e) => setLocation(e.target.value)} />
                    </section>
                  </div>

                  <div className="modal-col">
                    <section className="m-sec m-preview" aria-live="polite">
                      <h3>Preview</h3>
                      {groups.length === 0 || layoutProblem ? <p className="muted small" style={{ margin: 0 }}>{layoutProblem ? 'Fix the hours to see the batches.' : 'Type the number of applicants per batch to see the batches.'}</p> : dates.map((date, di) => {
                        const dayWins = sorted.filter((w) => w.date === date && groups[batchNo(w)])
                        const dayPeople = dayWins.reduce((n, w) => n + groups[batchNo(w)].length, 0)
                        return (
                          <div key={date} className="pv-day">
                            <div className="pv-date">
                              <span><span className="pv-daynum">Day {di + 1}</span>{longDay(date)}</span>
                              <span className="small muted">{dayWins.length} batch{dayWins.length === 1 ? '' : 'es'} · {dayPeople} applicant{dayPeople === 1 ? '' : 's'}</span>
                            </div>
                            {sorted.filter((w) => w.date === date).map((w) => {
                              const k = batchNo(w)
                              const g = groups[k]
                              if (!g) return null
                              const bad = formProblem?.at === w.id
                              return (
                                <div key={w.id} className={`pv-batch${moving === w.id || (moving == null && k === 0) ? ' picked' : ''}`} aria-invalid={bad ? true : undefined}
                                  role="button" tabIndex={0} aria-pressed={moving === w.id} aria-label={`Batch ${k + 1}: select to change its day`}
                                  onClick={(e) => {
                                    // clicking the time boxes selects the batch but never unselects it
                                    const inBox = !!(e.target as HTMLElement).closest('input')
                                    if (moving === w.id && !inBox) setMoving(null)
                                    else { setMoving(w.id); setMonth(w.date.slice(0, 7)) }
                                  }}
                                  onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); setMoving(moving === w.id ? null : w.id) } }}>
                                  <div className="pv-top">
                                    <span className="pv-name">
                                      <strong>Batch {k + 1}</strong>
                                      {moving === w.id && <span className="pill info small">Selected: pick its day on the calendar</span>}
                                      {moving == null && k === 0 && groups.length > 1 && <span className="pill info small">The calendar sets this day; the rest follow</span>}
                                      {moving == null && k === 0 && groups.length === 1 && <span className="pill info small">The calendar sets this day</span>}
                                    </span>
                                    <span className="pv-time">
                                      <input type="time" aria-label={`Batch ${k + 1} starts`} value={w.from} aria-invalid={bad ? true : undefined} onChange={(e) => setWindow(w.id, { from: e.target.value })} />
                                      <span className="muted">to</span>
                                      <input type="time" aria-label={`Batch ${k + 1} ends`} value={w.to} aria-invalid={bad ? true : undefined} onChange={(e) => setWindow(w.id, { to: e.target.value })} />
                                    </span>
                                  </div>
                                  {bad && <span className="field-error" role="alert">{formProblem!.text}</span>}
                                  <div className="small muted">{order === 'rank' ? `Ranks ${rankOf(g[0])} to ${rankOf(g[g.length - 1])}` : `${surnameOf(g[0])} to ${surnameOf(g[g.length - 1])}`} · {g.length} applicant{g.length === 1 ? '' : 's'}</div>
                                  <ul className="pv-names">{g.map((r) => <li key={r.application_id}>{r.full_name}</li>)}</ul>
                                </div>
                              )
                            })}
                          </div>
                        )
                      })}
                      {formProblem?.at === 'count' && <div className="field-error" role="alert">{formProblem.text}</div>}
                    </section>
                  </div>
                </div>
              </div>

              <footer className="modal-foot">
                <span className="small muted">
                  {groups.length > 0 && dates.length > 0 && !layoutProblem
                    ? <>{groups.length} batch{groups.length === 1 ? '' : 'es'} · {day(`${dates[0]}T12:00:00`)}{lastDate !== dates[0] ? ` to ${day(`${lastDate}T12:00:00`)}` : ''} · {location}</>
                    : ''}
                </span>
                <span className="modal-foot-btns">
                  <button className="btn btn-plain" onClick={() => setPanel(false)}>Cancel</button>
                  <button aria-busy={busy === 'schedule'} className="btn" disabled={busy === 'schedule'} onClick={schedule}>
                    {busy === 'schedule' ? 'Scheduling…' : `Schedule and email ${ordered.length}`}
                  </button>
                </span>
              </footer>
            </div>
          </>
        )
      })()}
    </>
  )
}
