import { useState } from 'react'
import type { ParentInfo } from '../../lib/office'
import { supabase } from '../../lib/supabase'
import { overLimitText, useIncomeLimit } from '../../lib/income'
import type { SectionProps } from './ApplicationPage'
import { SaveBar, type StepProblem, useSave, useStepProblem } from './SaveBar'

type Tri = '' | 'yes' | 'no'
type Guardian = ParentInfo & { relationship?: string }
const toTri = (b: boolean | null): Tri => (b === null ? '' : b ? 'yes' : 'no')
const str = (v: number | null | undefined) => (v == null ? '' : String(v))

/**
 * Step 2, part I of the office's "Scholar / Grantee Information Sheet": personal (height, weight, siblings,
 * order of birth, years in Mandaluyong) and parents / legal guardian (name, occupation, birthdate, company and
 * address, annual income). The voter and other-scholarship questions are asked here too (step 2 checks them).
 */
export function InfoSheetSection({ data, readOnly, reload }: SectionProps) {
  const a = data.app
  const [height, setHeight] = useState(str(a.height_in))
  const [weight, setWeight] = useState(str(a.weight_kg))
  const [siblings, setSiblings] = useState(str(a.siblings))
  const [order, setOrder] = useState(str(a.birth_order))
  const [years, setYears] = useState(str(a.years_in_city))
  const [father, setFather] = useState<ParentInfo>({ status: 'living', ...(a.parents?.father ?? {}) })
  const [mother, setMother] = useState<ParentInfo>({ status: 'living', ...(a.parents?.mother ?? {}) })
  // neither parent with the family: the office asks for the legal guardian instead (owner, Dec 3)
  const [guardian, setGuardian] = useState<Guardian>({ ...(a.parents?.guardian ?? {}) })
  const noParents = father.status !== 'living' && mother.status !== 'living'
  const [voter, setVoter] = useState<Tri>(toTri(a.is_registered_voter))
  const [other, setOther] = useState<Tri>(toTri(a.other_scholarship))
  const [otherName, setOtherName] = useState(a.other_scholarship_name ?? '')
  const save = useSave()

  const problem = infoSheetProblem({ height, weight, siblings, order, years, father, mother, guardian, other, otherName })
  useStepProblem('info', problem)

  async function onSave() {
    // always save what is typed; a number the database cannot take yet is saved as empty (owner, Dec 3)
    const n = (v: string, lo: number, hi: number, int = false) => {
      const x = Number(v)
      return v === '' || !Number.isFinite(x) || x < lo || x > hi || (int && !Number.isInteger(x)) ? null : x
    }
    const clean = (p: ParentInfo): ParentInfo =>
      p.status !== 'living' ? { status: p.status } : {
        status: 'living', name: p.name?.trim(), occupation: p.occupation?.trim(), birthdate: p.birthdate || undefined,
        company: p.company?.trim() || undefined, annual_income: p.annual_income != null && p.annual_income >= 0 ? p.annual_income : null,
      }
    await save.run(async () => {
      const { error } = await supabase.from('applications').update({
        height_in: n(height, 36, 96),
        weight_kg: n(weight, 20, 250),
        siblings: n(siblings, 0, 30, true),
        birth_order: n(order, 1, 31, true),
        years_in_city: n(years, 0, 120, true),
        parents: { father: clean(father), mother: clean(mother),
          ...(noParents ? { guardian: { name: guardian.name?.trim(), relationship: guardian.relationship?.trim(), occupation: guardian.occupation?.trim(),
            company: guardian.company?.trim() || undefined, annual_income: guardian.annual_income != null && guardian.annual_income >= 0 ? guardian.annual_income : null } } : {}) },
        is_registered_voter: voter === '' ? null : voter === 'yes',
        other_scholarship: other === '' ? null : other === 'yes',
        other_scholarship_name: other === 'yes' ? otherName.trim() || null : null,
      }).eq('id', a.id)
      if (error) throw error
      await reload()
    })
  }

  const yesNo = (name: string, value: Tri, set: (v: Tri) => void) => (
    <div className="inline-radios">
      <label><input type="radio" name={name} checked={value === 'yes'} onChange={() => set('yes')} disabled={readOnly} /> Yes</label>
      <label><input type="radio" name={name} checked={value === 'no'} onChange={() => set('no')} disabled={readOnly} /> No</label>
    </div>
  )

  // income guideline (owner, Dec 3): warn in red when a parent, or both together, earn over the limit
  const limit = useIncomeLimit()
  const earn = (p: ParentInfo) => (p.status === 'living' ? Number(p.annual_income) || 0 : 0)
  const guardianOver = noParents && (Number(guardian.annual_income) || 0) > limit
  const combined = earn(father) + earn(mother)
  const bothOver = earn(father) <= limit && earn(mother) <= limit && combined > limit

  const parent = (label: string, p: ParentInfo, set: (p: ParentInfo) => void, last = false) => {
    const over = earn(p) > limit
    const warn = over ? overLimitText(`${label}'s income is`, earn(p), limit)
      : last && bothOver ? overLimitText("Your parents' combined income is", combined, limit) : null
    return (
    <fieldset className="sheet-block">
      <legend>{label}</legend>
      <div className="inline-radios">
        {([['living', 'Living with / supporting the family'], ['deceased', 'Deceased'], ['absent', 'Not with the family']] as const).map(([v, t]) => (
          <label key={v}><input type="radio" name={`${label}-status`} checked={p.status === v} onChange={() => set({ ...p, status: v })} disabled={readOnly} /> {t}</label>
        ))}
      </div>
      {p.status === 'living' && (
        <>
          <div className="row">
            <label className="field">{label}&rsquo;s name<input id={`ap-${label.toLowerCase()}-name`} value={p.name ?? ''} onChange={(e) => set({ ...p, name: e.target.value })} disabled={readOnly} /></label>
            <label className="field">Birthdate<input type="date" value={p.birthdate ?? ''} onChange={(e) => set({ ...p, birthdate: e.target.value })} disabled={readOnly} /></label>
          </div>
          <div className="row">
            <label className="field">Occupation<input id={`ap-${label.toLowerCase()}-occupation`} value={p.occupation ?? ''} onChange={(e) => set({ ...p, occupation: e.target.value })} placeholder="e.g. Tricycle driver, None" disabled={readOnly} /></label>
            <label className="field">Annual income (PHP)
              <input type="number" min={0} step={1000} value={p.annual_income ?? ''} onChange={(e) => set({ ...p, annual_income: e.target.value === '' ? null : Number(e.target.value) })} disabled={readOnly}
                aria-invalid={warn ? true : undefined} />
              {warn && <span className="field-error" role="alert">{warn}</span>}
            </label>
          </div>
          <label className="field">Company &amp; address <span className="small muted">(write &ldquo;Self-employed&rdquo; if none)</span>
            <input value={p.company ?? ''} onChange={(e) => set({ ...p, company: e.target.value })} disabled={readOnly} />
          </label>
        </>
      )}
    </fieldset>
    )
  }

  return (
    <section className="card">
      <h2>Information sheet: personal and family</h2>
      <p className="muted" style={{ marginTop: 0 }}>
        Part I of the office&rsquo;s Scholar / Grantee Information Sheet. Your name, address, birthday and contact come from your profile.
      </p>
      <div className="row">
        <label className="field">Height (inches)<input type="number" step="0.5" id="ap-height" value={height} onChange={(e) => setHeight(e.target.value)} disabled={readOnly} /></label>
        <label className="field">Weight (kg)<input type="number" step="0.5" id="ap-weight" value={weight} onChange={(e) => setWeight(e.target.value)} disabled={readOnly} /></label>
      </div>
      <div className="row">
        <label className="field">No. of siblings<input type="number" min={0} id="ap-siblings" value={siblings} onChange={(e) => setSiblings(e.target.value)} disabled={readOnly} /></label>
        <label className="field">Order of birth<input type="number" min={1} id="ap-order" value={order} onChange={(e) => setOrder(e.target.value)} placeholder="1 = eldest" disabled={readOnly} /></label>
        <label className="field">No. of years in Mandaluyong<input type="number" min={0} id="ap-years" value={years} onChange={(e) => setYears(e.target.value)} disabled={readOnly} /></label>
      </div>

      <h2 className="mt">Parents / legal guardian</h2>
      {parent('Father', father, setFather)}
      {parent('Mother', mother, setMother, true)}
      {noParents && (
        <fieldset className="sheet-block">
          <legend>Guardian</legend>
          <p className="small muted" style={{ marginTop: 0 }}>Neither parent is with the family, so give the person who takes care of you. Add them to the household list too (relationship: Guardian).</p>
          <div className="row">
            <label className="field">Guardian&rsquo;s name<input id="ap-guardian-name" value={guardian.name ?? ''} onChange={(e) => setGuardian({ ...guardian, name: e.target.value })} disabled={readOnly} /></label>
            <label className="field">Relationship to you<input value={guardian.relationship ?? ''} onChange={(e) => setGuardian({ ...guardian, relationship: e.target.value })} placeholder="e.g. Grandmother, Aunt" disabled={readOnly} /></label>
          </div>
          <div className="row">
            <label className="field">Occupation<input id="ap-guardian-occupation" value={guardian.occupation ?? ''} onChange={(e) => setGuardian({ ...guardian, occupation: e.target.value })} placeholder="e.g. Vendor, None" disabled={readOnly} /></label>
            <label className="field">Annual income (PHP)
              <input type="number" min={0} step={1000} value={guardian.annual_income ?? ''} onChange={(e) => setGuardian({ ...guardian, annual_income: e.target.value === '' ? null : Number(e.target.value) })} disabled={readOnly}
                aria-invalid={guardianOver ? true : undefined} />
              {guardianOver && <span className="field-error" role="alert">{overLimitText("Your guardian's income is", Number(guardian.annual_income), limit)}</span>}
            </label>
          </div>
          <label className="field">Company &amp; address <span className="small muted">(write &ldquo;Self-employed&rdquo; if none)</span>
            <input value={guardian.company ?? ''} onChange={(e) => setGuardian({ ...guardian, company: e.target.value })} disabled={readOnly} />
          </label>
        </fieldset>
      )}
      <p className="muted small">
        If a guardian supports you instead of a parent, write the guardian&rsquo;s details in the father&rsquo;s or mother&rsquo;s block and add them
        to the household list as &ldquo;Guardian&rdquo;.
      </p>

      <h2 className="mt">Eligibility questions</h2>
      <div className="question">
        <span>Are you a registered voter in Mandaluyong City?</span>
        {yesNo('voter', voter, setVoter)}
      </div>
      <div className="question">
        <span>Do you currently receive another scholarship or educational grant?</span>
        {yesNo('other', other, setOther)}
      </div>
      {other === 'yes' && (
        <label className="field">
          Name of the scholarship or grant
          <input id="ap-other-name" value={otherName} onChange={(e) => setOtherName(e.target.value)} disabled={readOnly} />
        </label>
      )}
      {!readOnly && <SaveBar state={save} onSave={onSave} watch={[height, weight, siblings, order, years, father, mother, guardian, voter, other, otherName]} />}
    </section>
  )
}

function parentProblem(label: string, p: ParentInfo | undefined): StepProblem | null {
  if (!p || p.status !== 'living') return null
  if (!p.name?.trim() || !p.occupation?.trim()) return {
    text: `Give the ${label}'s name and occupation (write "None" if not working), or mark them as deceased / not with the family.`,
    field: `ap-${label}-${p.name?.trim() ? 'occupation' : 'name'}`,
  }
  return null
}

/**
 * What is still missing or wrong in the information sheet (null = complete). Used live by the form and, on the saved
 * answers, by ApplicationPage to decide whether this part is done.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function infoSheetProblem(v: { height: string; weight: string; siblings: string; order: string; years: string;
  father?: ParentInfo; mother?: ParentInfo; guardian?: Guardian; other: Tri | boolean | null; otherName: string }): StepProblem | null {
  const nums: [string, string][] = [[v.height, 'ap-height'], [v.weight, 'ap-weight'], [v.siblings, 'ap-siblings'], [v.order, 'ap-order'], [v.years, 'ap-years']]
  const notNum = nums.find(([x]) => x !== '' && Number.isNaN(Number(x)))
  if (notNum) return { text: 'Use numbers for height, weight, siblings, order of birth and years.', field: notNum[1] }
  if (v.height === '') return { text: 'Give your height in inches.', field: 'ap-height' }
  if (Number(v.height) < 36 || Number(v.height) > 96) return { text: 'Height is in inches (for example 63 for 5’3”).', field: 'ap-height' }
  if (v.siblings && v.order && Number(v.order) > Number(v.siblings) + 1) return { text: 'Order of birth cannot be more than the number of siblings + 1.', field: 'ap-order' }
  const pf = parentProblem('father', v.father ?? { status: 'living' }) ?? parentProblem('mother', v.mother ?? { status: 'living' })
  if (pf) return pf
  const noParents = (v.father?.status ?? 'living') !== 'living' && (v.mother?.status ?? 'living') !== 'living'
  if (noParents && !v.guardian?.name?.trim()) return { text: "Neither parent is with the family: give your guardian's name and occupation.", field: 'ap-guardian-name' }
  if (noParents && !v.guardian?.occupation?.trim()) return { text: "Give your guardian's occupation (write \"None\" if not working).", field: 'ap-guardian-occupation' }
  if ((v.other === 'yes' || v.other === true) && !v.otherName.trim()) return { text: 'Name the other scholarship or grant.', field: 'ap-other-name' }
  return null
}
