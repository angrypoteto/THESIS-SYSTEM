import { useState } from 'react'
import {
  ASSETS,
  HOUSING_TENURE,
  PARENT_EDUCATION,
  PARENT_OCCUPATION,
  WALL_MATERIAL,
  WATER_SOURCE,
  type SesInputs,
} from '../../lib/ses'
import { supabase } from '../../lib/supabase'
import type { SectionProps } from './ApplicationPage'
import { SaveBar, useSave, useStepProblem, type StepProblem } from './SaveBar'

type Options = readonly (readonly [string, string])[]

export function LivingSection({ data, readOnly, reload }: SectionProps) {
  const [s, setS] = useState<SesInputs>({ assets: [], ...data.app.ses_inputs })
  const save = useSave()

  const radio = (key: keyof SesInputs, title: string, options: Options) => (
    <fieldset className="radio-group" id={`ap-${key}`} disabled={readOnly}>
      <legend>{title}</legend>
      {options.map(([v, l]) => (
        <label key={v}>
          <input type="radio" name={key} checked={s[key] === v} onChange={() => setS({ ...s, [key]: v })} /> {l}
        </label>
      ))}
    </fieldset>
  )

  // what is still unanswered is told on Continue, with the box marked (same as the other parts, owner Dec 3)
  useStepProblem('living', livingProblem(s))

  async function onSave() {
    await save.run(async () => {
      const { error } = await supabase.from('applications').update({ ses_inputs: s }).eq('id', data.app.id)
      if (error) throw error
      await reload()
    })
  }

  return (
    <section className="card">
      <h2>Living conditions</h2>
      <p className="muted">
        These answers describe your home and family. They are scored separately from income, and the office may verify them
        during a home visit.
      </p>
      <div className="grid two">
        {radio('housing_tenure', 'Your house is…', HOUSING_TENURE)}
        {radio('wall_material', 'Outer walls are mostly made of…', WALL_MATERIAL)}
        {radio('water_source', 'Main source of water for household use (cooking, washing, bathing)', WATER_SOURCE)}
        <fieldset className="radio-group" id="ap-has_electricity" disabled={readOnly}>
          <legend>Does the house have electricity?</legend>
          <label>
            <input type="radio" name="elec" checked={s.has_electricity === true} onChange={() => setS({ ...s, has_electricity: true })} />{' '}
            Yes
          </label>
          <label>
            <input type="radio" name="elec" checked={s.has_electricity === false} onChange={() => setS({ ...s, has_electricity: false })} />{' '}
            No
          </label>
        </fieldset>
        {radio('parent_education', "Highest education of either parent or guardian", PARENT_EDUCATION)}
        {radio('parent_occupation', "Main work of the household's main earner", PARENT_OCCUPATION)}
      </div>
      <fieldset className="radio-group" disabled={readOnly}>
        <legend>The household owns (tick all that apply)</legend>
        <div className="check-grid">
          {ASSETS.map(([v, l]) => (
            <label key={v}>
              <input
                type="checkbox"
                checked={s.assets?.includes(v) ?? false}
                onChange={(e) =>
                  setS({ ...s, assets: e.target.checked ? [...(s.assets ?? []), v] : (s.assets ?? []).filter((a) => a !== v) })
                }
              />{' '}
              {l}
            </label>
          ))}
        </div>
      </fieldset>
      {!readOnly && <SaveBar state={save} onSave={onSave} watch={s} />}
    </section>
  )
}

/** The first living-conditions question still unanswered (also used for the step tick on the saved answers). */
// eslint-disable-next-line react-refresh/only-export-components
export function livingProblem(s: Partial<SesInputs>): StepProblem | null {
  const ask: [boolean, string, string][] = [
    [!s.housing_tenure, 'housing_tenure', 'Answer: is your house owned, rented, or something else?'],
    [!s.wall_material, 'wall_material', 'Answer: what the outer walls are made of.'],
    [!s.water_source, 'water_source', 'Answer: the main source of water.'],
    [s.has_electricity === undefined || s.has_electricity === null, 'has_electricity', 'Answer: does the house have electricity?'],
    [!s.parent_education, 'parent_education', 'Answer: the highest education of either parent or guardian.'],
    [!s.parent_occupation, 'parent_occupation', "Answer: the main work of the household's main earner."],
  ]
  const first = ask.find(([missing]) => missing)
  return first ? { text: first[2], field: `ap-${first[1]}` } : null
}
