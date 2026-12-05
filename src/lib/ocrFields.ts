/** The details OCR reads from a document (ml/src/beneficiary_ml/documents.py), in words for people. */
export const FIELD_LABEL: Record<string, string> = {
  student_name: 'Name', name: 'Name', resident_name: 'Name', patient_name: 'Patient', school: 'School', student_number: 'Student number',
  year_level: 'Year level', course: 'Course', school_year: 'School year', gwa: 'General average', barangay: 'Barangay', issue_date: 'Date issued',
  precinct: 'Precinct', document_kind: 'Kind', tin: 'TIN', taxable_year: 'Taxable year', gross_annual_income: 'Gross income (year)',
  physician: 'Physician', term: 'Term', enrollment_status: 'Enrolment', school_name: 'School', period: 'Period',
  signatory: 'Signed by', certifies: 'Certifies', vin: "Voter's ID no.", diagnosis: 'Diagnosis', word_count: 'Words read',
  about_scholarship: 'About studies / scholarship', readable_writing: 'Enough readable writing',
  address: 'Address', certificate_kind: 'Kind of certificate', purpose: 'Purpose', control_number: 'Control / O.R. no.',
  lrn: 'LRN', employer: 'Employer', license_number: "Doctor's license no.", hospital: 'Hospital / clinic',
}

/** Worked out by the system, not words on the page: the applicant cannot correct these (same list as the database). */
export const LOCKED_FIELDS = new Set(['document_kind', 'word_count', 'readable_writing', 'certifies', 'about_scholarship'])

/** What OCR read for one detail. */
export interface ReadField { field: string; value: string | null; confidence: number | null; matches_form: boolean | null }

/** The applicant's correction of one detail (owner, Dec 5): staff see both. */
export interface Correction { field: string; ocr_value: string | null; student_value: string; updated_at: string }

/** Input hints so phones show the right keyboard. */
export function inputKind(field: string): { type: string; inputMode?: 'numeric' | 'decimal' } {
  if (field === 'issue_date') return { type: 'date' }
  if (field === 'year_level' || field === 'taxable_year') return { type: 'text', inputMode: 'numeric' }
  if (field === 'gwa' || field === 'gross_annual_income') return { type: 'text', inputMode: 'decimal' }
  return { type: 'text' }
}

/** What a file seems to be (ml/src/beneficiary_ml/identify.py NAMES), in words for the applicant. */
export const KIND_WORDS: Record<string, string> = {
  cor: 'a Certificate of Registration (COR)', gwa_certificate: 'a grades document', barangay_indigency: 'a barangay certificate',
  voter: "a voter's ID or certificate", income_proof: 'an ITR or BIR document', medical_certificate: 'a medical certificate',
  statement: 'a written statement', research_paper: 'a research paper or thesis', id_card: 'an ID card',
  receipt: 'a receipt or proof of payment', birth_certificate: 'a birth, marriage or death certificate',
  form: 'a blank or filled-in form', slides_or_notes: 'class notes, slides or a worksheet',
}

/** One sign of a document kind (its title, or words it usually has) and whether it was found on the file. */
export interface Sign { label: string; strong: boolean; found: boolean }

/** The document-kind check saved with the OCR check. Older checks have no signs or evidence. */
export interface KindCheck { verdict: string; looks_like: string | null; signs?: Sign[]; evidence?: string[] }

/** One detail the applicant enters from their document. */
export interface DetailSpec { field: string; label: string; placeholder?: string; type?: 'text' | 'date'; options?: [string, string][] }

/**
 * The details a document usually has, which the applicant types in from the paper (owner, Dec 5: "enter the
 * information that a barangay format usually has, not just barangay"). Same field names as the OCR, so an entry can
 * be compared with what was read. Must match public.doc_detail_fields in the database.
 */
export function detailsFor(code: string, yearLevel: number | null | undefined): DetailSpec[] {
  if (code === 'barangay_indigency') {
    return [
      { field: 'resident_name', label: 'Name on the certificate' },
      { field: 'barangay', label: 'Barangay', placeholder: 'e.g. San Jose' },
      { field: 'address', label: 'Address written on it', placeholder: 'House no. and street' },
      { field: 'certificate_kind', label: 'Kind of certificate', options: [
        ['Certificate of Indigency', 'Certificate of Indigency'], ['Certificate of Residency', 'Certificate of Residency'],
        ['Barangay Certification', 'Barangay Certification'], ['Barangay Clearance', 'Barangay Clearance']] },
      { field: 'purpose', label: 'Purpose written on it', placeholder: 'e.g. scholarship application' },
      { field: 'issue_date', label: 'Date issued', type: 'date' },
      { field: 'signatory', label: 'Signed by', placeholder: 'Name of the Punong Barangay or Kagawad' },
      { field: 'control_number', label: 'Control or O.R. number', placeholder: 'If there is one' },
    ]
  }
  if (code === 'cor') {
    return [
      { field: 'student_name', label: 'Name on the COR' },
      { field: 'student_number', label: 'Student number', placeholder: 'e.g. 2026-00122' },
      { field: 'school', label: 'School', placeholder: 'Rizal Technological University' },
      { field: 'course', label: 'Course' },
      { field: 'year_level', label: 'Year level', options: [['1', '1st year'], ['2', '2nd year'], ['3', '3rd year'], ['4', '4th year']] },
      { field: 'school_year', label: 'School year', placeholder: 'e.g. 2026-2027' },
      { field: 'term', label: 'Term', placeholder: 'e.g. 1st Semester' },
      { field: 'enrollment_status', label: 'Enrollment status', placeholder: 'e.g. Regular' },
    ]
  }
  if (code === 'gwa_certificate') {
    return Number(yearLevel) === 2 ? [
      { field: 'student_name', label: 'Name on the grades' },
      { field: 'student_number', label: 'Student number', placeholder: 'e.g. 2026-00122' },
      { field: 'school_name', label: 'School' },
      { field: 'period', label: 'School year', placeholder: 'e.g. 2025-2026' },
      { field: 'gwa', label: 'Average (GWA)', placeholder: 'e.g. 1.75' },
      { field: 'signatory', label: 'Signed by', placeholder: 'e.g. the registrar' },
    ] : [
      { field: 'student_name', label: 'Name on the report card' },
      { field: 'lrn', label: 'LRN', placeholder: '12-digit Learner Reference Number' },
      { field: 'school_name', label: 'School' },
      { field: 'period', label: 'School year', placeholder: 'e.g. 2025-2026' },
      { field: 'gwa', label: 'General average', placeholder: 'e.g. 92' },
      { field: 'signatory', label: 'Signed by', placeholder: 'Adviser or principal' },
    ]
  }
  if (code.startsWith('voter_')) {
    return [
      { field: 'name', label: 'Name of the voter' },
      { field: 'vin', label: "VIN (Voter's ID number)" },
      { field: 'precinct', label: 'Precinct number' },
      { field: 'barangay', label: 'Barangay' },
      { field: 'address', label: 'Address' },
    ]
  }
  if (code === 'income_proof') {
    return [
      { field: 'name', label: 'Name of the taxpayer' },
      { field: 'tin', label: 'TIN', placeholder: '000-000-000-000' },
      { field: 'taxable_year', label: 'Taxable year', placeholder: 'e.g. 2025' },
      { field: 'gross_annual_income', label: 'Gross income for the year (PHP)', placeholder: 'e.g. 180000' },
      { field: 'employer', label: 'Employer', placeholder: 'If there is one' },
    ]
  }
  if (code === 'medical_certificate') {
    return [
      { field: 'patient_name', label: 'Name of the patient' },
      { field: 'diagnosis', label: 'Diagnosis' },
      { field: 'physician', label: 'Doctor' },
      { field: 'license_number', label: "Doctor's license (PRC) number" },
      { field: 'hospital', label: 'Hospital or clinic' },
      { field: 'issue_date', label: 'Date issued', type: 'date' },
    ]
  }
  return []
}

/** One line of text as the OCR read it, with how sure it was (0..1). Saved with checks made after Dec 5. */
export interface ReadLine { text: string; conf: number }

/** Below this, a line is shown as "unsure" (the reader was guessing at some letters). */
export const UNSURE_LINE = 0.6

/** The lines saved with a check: every line read (newer checks), or the plain text (a few checks of Dec 5). */
export function linesOf(layers: unknown): ReadLine[] | null {
  const l = layers as { lines?: ReadLine[]; text?: string } | null
  if (Array.isArray(l?.lines)) return l.lines
  if (typeof l?.text === 'string') return l.text.split('\n').filter((t) => t.trim()).map((text) => ({ text, conf: 1 }))
  return null
}
