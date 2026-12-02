import { useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import type { SectionProps } from './ApplicationPage'
import { SaveBar, useSave, useStepProblem } from './SaveBar'

/**
 * Step 1 grades, exactly as the office's online application asks them:
 *  - incoming 1st year:  Grade 12 1st semester grade, 2nd semester grade, general weighted average (percent)
 *  - incoming 2nd year:  SHS general weighted average + 1st-year college 1st / 2nd semester grade and general
 *                        weighted average on RTU's 1.00-5.00 scale (1.00 is highest)
 * The grade used for the GWA cut-off and the ranking (C4) is the last general weighted average.
 */
export function GradesSection({ data, readOnly, reload }: SectionProps) {
  const a = data.app
  const year = data.applicant.year_level
  const college = year === 2
  const [shs, setShs] = useState(a.shs_gwa?.toString() ?? (!college && a.gwa_declared != null ? a.gwa_declared.toString() : ''))
  const [s1, setS1] = useState(a.grade_sem1?.toString() ?? '')
  const [s2, setS2] = useState(a.grade_sem2?.toString() ?? '')
  const [gwa, setGwa] = useState(college && a.gwa_declared != null ? a.gwa_declared.toString() : '')
  const save = useSave()

  const pct = (v: string) => v !== '' && Number(v) >= 60 && Number(v) <= 100
  const one5 = (v: string) => v !== '' && Number(v) >= 1 && Number(v) <= 5
  const firstBad = (pairs: [string, string][], ok: (v: string) => boolean) => pairs.find(([v]) => !ok(v))?.[1]
  const problem = !pct(shs) ? { text: 'Senior high school general weighted average is a percentage between 60 and 100.', field: 'ap-shs' }
    : college && (!one5(s1) || !one5(s2) || !one5(gwa))
      ? { text: '1st-year college grades use RTU’s 1.00 to 5.00 scale (1.00 is highest).', field: firstBad([[s1, 'ap-s1'], [s2, 'ap-s2'], [gwa, 'ap-gwa']], one5) }
    : !college && (!pct(s1) || !pct(s2))
      ? { text: 'Grade 12 semester grades are percentages between 60 and 100.', field: firstBad([[s1, 'ap-s1'], [s2, 'ap-s2']], pct) }
    : null
  useStepProblem('school', year === 1 || year === 2 ? problem : 'Set your year level in your profile first.')

  if (year !== 1 && year !== 2) {
    return (
      <section className="card">
        <h2>Grades</h2>
        <p className="banner warn" style={{ margin: 0 }}>
          Set your year level (1st or 2nd Year College) in your <Link to="/profile">profile</Link> first: the grades asked depend on it.
        </p>
      </section>
    )
  }

  async function onSave() {
    // always save what is valid; the average used for the cut-off is set only when every grade is valid
    const okSem = college ? one5 : pct
    const valid = (v: string, ok: (v: string) => boolean) => (ok(v) ? Number(v) : null)
    await save.run(async () => {
      const { error } = await supabase
        .from('applications')
        .update({
          shs_gwa: valid(shs, pct),
          grade_sem1: valid(s1, okSem),
          grade_sem2: valid(s2, okSem),
          gwa_declared: problem ? null : college ? Number(gwa) : Number(shs),
          gwa_scale: college ? 'one_to_five' : 'percent',
        })
        .eq('id', a.id)
      if (error) throw error
      await reload()
    })
  }

  const num = (label: string, value: string, set: (v: string) => void, hint: string, id: string, step = '0.01') => (
    <label className="field">
      {label}
      <input id={id} type="number" step={step} inputMode="decimal" value={value} onChange={(e) => set(e.target.value)} disabled={readOnly} />
      <span className="muted small">{hint}</span>
    </label>
  )

  return (
    <section className="card">
      <h2>{college ? 'Grades: incoming 2nd year college' : 'Grades: incoming 1st year college'}</h2>
      <p className="muted" style={{ marginTop: 0 }}>
        {college
          ? 'Your senior high school average and your 1st-year college grades at RTU. Upload the 1st and 2nd semester grades (or your IER) in Documents.'
          : 'Your Grade 12 grades. Upload your Grade 12 report card in Documents.'}
      </p>
      {college ? (
        <>
          {num('General weighted average (Senior High School)', shs, setShs, 'Percentage, e.g. 89.50', 'ap-shs')}
          <div className="row">
            {num('1st semester grade (1st year college)', s1, setS1, '1.00 to 5.00 (1.00 is highest)', 'ap-s1')}
            {num('2nd semester grade (1st year college)', s2, setS2, '1.00 to 5.00', 'ap-s2')}
          </div>
          {num('General weighted average (1st year college)', gwa, setGwa, `Used for the cut-off (${data.cycle.gwa_cutoff}% after conversion) and the ranking`, 'ap-gwa')}
        </>
      ) : (
        <>
          <div className="row">
            {num('1st semester grade (Grade 12)', s1, setS1, 'Percentage, e.g. 88.75', 'ap-s1')}
            {num('2nd semester grade (Grade 12)', s2, setS2, 'Percentage', 'ap-s2')}
          </div>
          {num('General weighted average (Senior High School)', shs, setShs, `At least ${data.cycle.gwa_cutoff}%. Used for the cut-off and the ranking`, 'ap-shs')}
        </>
      )}
      {!readOnly && <SaveBar state={save} onSave={onSave} watch={[shs, s1, s2, gwa]} />}
    </section>
  )
}
