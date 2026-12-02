// The scholarship's household income guideline (setting income_review_annual, PHP 250,000 a year by default).
// Going over it is not an automatic fail: the evaluator reviews it (client, Nov 7). The student is warned as they type
// (owner, Dec 3) so they know they might not be eligible.
import { useEffect, useState } from 'react'
import { supabase } from './supabase'

export const DEFAULT_INCOME_LIMIT = 250000
let cached: number | null = null

/** The annual household income limit in PHP, read once from app_settings. */
export function useIncomeLimit(): number {
  const [limit, setLimit] = useState<number>(cached ?? DEFAULT_INCOME_LIMIT)
  useEffect(() => {
    if (cached != null) return
    supabase.from('app_settings').select('value').eq('key', 'income_review_annual').maybeSingle().then(({ data }) => {
      const v = Number(data?.value)
      cached = Number.isFinite(v) && v > 0 ? v : DEFAULT_INCOME_LIMIT
      setLimit(cached)
    })
  }, [])
  return limit
}

export const peso = (n: number) => `PHP ${Math.round(n).toLocaleString('en-PH')}`

/** The warning shown under an income box that is over the limit. */
export function overLimitText(what: string, annual: number, limit: number): string {
  return `${what} ${peso(annual)} a year, above the scholarship's income limit of ${peso(limit)}. You might not be eligible. ` +
    'You can still continue: the evaluator will review your household income.'
}
