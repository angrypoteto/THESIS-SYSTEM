import { useState } from 'react'
import { useAuth } from '../../auth/AuthProvider'
import { RELATIONSHIPS } from '../../lib/ses'
import { supabase } from '../../lib/supabase'
import type { HouseholdMember } from '../../lib/types'
import { rosterProblems } from '../../lib/validation'
import type { SectionProps } from './ApplicationPage'
import { SaveBar, useSave, useStepProblem } from './SaveBar'
import { overLimitText, useIncomeLimit } from '../../lib/income'

const blank = (): HouseholdMember => ({
  full_name: '',
  relationship: 'sibling',
  age: 0,
  is_studying: false,
  is_working: false,
  monthly_income: 0,
  has_illness: false,
})

export function HouseholdSection({ data, readOnly, reload }: SectionProps) {
  const { profile } = useAuth()
  const initial =
    data.members.length > 0
      ? data.members
      : [{ ...blank(), full_name: profile?.full_name ?? '', relationship: 'self', is_studying: true }]
  const [members, setMembers] = useState<HouseholdMember[]>(initial)
  const [income, setIncome] = useState<string>(data.app.declared_monthly_income?.toString() ?? '')
  const save = useSave()

  const total = members.reduce((s, m) => s + (Number(m.monthly_income) || 0), 0)
  const problems = rosterProblems(members)
  const perCapita = members.length ? (Number(income || total) / members.length) : 0
  // income guideline (owner, Dec 3): warn in red when the household earns over the limit a year
  const limit = useIncomeLimit()
  const annual = Number(income || total) * 12
  const overLimit = annual > limit

  const update = (i: number, patch: Partial<HouseholdMember>) =>
    setMembers(members.map((m, j) => (j === i ? { ...m, ...patch } : m)))

  const declaredNow = income === '' ? total : Number(income)
  // which box the first roster problem is in (for the Continue button)
  const selfIdx = members.findIndex((m) => m.relationship === 'self')
  const secondSelf = members.findIndex((m, j) => j > selfIdx && m.relationship === 'self')
  const noName = members.findIndex((m) => !m.full_name.trim())
  const badAge = members.findIndex((m) => m.age < 0 || m.age > 120 || !Number.isFinite(m.age))
  const youngParent = selfIdx < 0 ? -1 : members.findIndex((m) => (m.relationship === 'father' || m.relationship === 'mother') && m.age - members[selfIdx].age < 15)
  const rosterField = selfIdx < 0 ? 'ap-member-0-rel' : secondSelf >= 0 ? `ap-member-${secondSelf}-rel`
    : noName >= 0 ? `ap-member-${noName}-name` : badAge >= 0 ? `ap-member-${badAge}-age`
    : youngParent >= 0 ? `ap-member-${youngParent}-age` : undefined
  const problem = problems.length ? { text: problems[0], field: rosterField }
    : !Number.isFinite(declaredNow) || declaredNow < 0 ? { text: 'Enter a valid monthly household income.', field: 'ap-household-income' } : null
  useStepProblem('household', problem)

  async function onSave() {
    // always save the roster (values the database cannot take yet are cleaned); the household income counts only
    // once the roster is complete, so this part is not marked done early (owner, Dec 3)
    const declared = problem ? null : declaredNow
    await save.run(async () => {
      // replace the roster: simplest correct approach for a small list
      const del = await supabase.from('household_members').delete().eq('application_id', data.app.id)
      if (del.error) throw del.error
      const ins = members.length === 0 ? { error: null } : await supabase.from('household_members').insert(
        members.map((m) => ({
          application_id: data.app.id,
          full_name: m.full_name.trim(),
          relationship: m.relationship,
          age: Math.min(120, Math.max(0, Math.round(Number(m.age)) || 0)),
          is_studying: m.is_studying,
          is_working: m.is_working,
          monthly_income: Math.max(0, Number(m.monthly_income) || 0),
          has_illness: m.has_illness,
        })),
      )
      if (ins.error) throw ins.error
      const up = await supabase.from('applications').update({ declared_monthly_income: declared }).eq('id', data.app.id)
      if (up.error) throw up.error
      await reload()
    })
  }

  return (
    <section className="card">
      <h2>Household roster</h2>
      <p className="muted">
        List everyone who lives and eats with you in the same house, including yourself. Your household size is counted from
        this list. Tick <b>Ill / PWD</b> for anyone with an illness or disability: you will then be asked for a medical
        certificate, and the office takes it into account.
      </p>
      <div className="roster">
        <div className="roster-head">
          <span>Name</span>
          <span>Relationship</span>
          <span>Age</span>
          <span>Studying</span>
          <span>Working</span>
          <span>Ill / PWD</span>
          <span>Monthly income (PHP)</span>
          <span />
        </div>
        {members.map((m, i) => (
          <div className="roster-row" key={i}>
            <input
              id={`ap-member-${i}-name`}
              aria-label="Name"
              value={m.full_name}
              disabled={readOnly}
              onChange={(e) => update(i, { full_name: e.target.value })}
            />
            <select
              id={`ap-member-${i}-rel`}
              aria-label="Relationship"
              value={m.relationship}
              disabled={readOnly}
              onChange={(e) => update(i, { relationship: e.target.value })}
            >
              {RELATIONSHIPS.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
            <input
              id={`ap-member-${i}-age`}
              aria-label="Age"
              type="number"
              min={0}
              max={120}
              value={m.age}
              disabled={readOnly}
              onChange={(e) => update(i, { age: Number(e.target.value) })}
            />
            <label className="cell-check">
              <input
                type="checkbox"
                checked={m.is_studying}
                disabled={readOnly}
                onChange={(e) => update(i, { is_studying: e.target.checked })}
              />
              <span className="sr">Studying</span>
            </label>
            <label className="cell-check">
              <input
                type="checkbox"
                checked={m.is_working}
                disabled={readOnly}
                onChange={(e) => update(i, { is_working: e.target.checked })}
              />
              <span className="sr">Working</span>
            </label>
            <label className="cell-check">
              <input
                type="checkbox"
                checked={m.has_illness}
                disabled={readOnly}
                onChange={(e) => update(i, { has_illness: e.target.checked })}
              />
              <span className="sr">Has an illness or disability</span>
            </label>
            <input
              aria-label="Monthly income"
              type="number"
              min={0}
              step={100}
              value={m.monthly_income}
              disabled={readOnly}
              onChange={(e) => update(i, { monthly_income: Number(e.target.value) })}
            />
            <button
              className="link-button"
              disabled={readOnly || members.length === 1}
              onClick={() => setMembers(members.filter((_, j) => j !== i))}
              aria-label="Remove member"
            >
              Remove
            </button>
          </div>
        ))}
      </div>
      {!readOnly && (
        <button className="button ghost small" onClick={() => setMembers([...members, blank()])}>
          + Add member
        </button>
      )}

      <h2 className="mt">Household income</h2>
      <div className="row">
        <label className="field">
          Total monthly household income (PHP)
          <input
            type="number"
            min={0}
            step={100}
            id="ap-household-income"
            placeholder={String(total)}
            value={income}
            disabled={readOnly}
            onChange={(e) => setIncome(e.target.value)}
            aria-invalid={overLimit ? true : undefined}
          />
          {overLimit && <span className="field-error" role="alert">{overLimitText('Your household income is', annual, limit)}</span>}
          <span className="muted small">
            Sum of the roster: PHP {total.toLocaleString()}. Leave blank to use it. Include pensions, remittances and
            regular support.
          </span>
        </label>
        <div className="stat">
          <div className="stat-value">{members.length}</div>
          <div className="stat-label">household members · PHP {Math.round(perCapita).toLocaleString()} per person</div>
        </div>
      </div>
      {!readOnly && <SaveBar state={save} onSave={onSave} watch={[members, income]} />}
    </section>
  )
}
