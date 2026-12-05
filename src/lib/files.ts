// Browser-side file preparation before upload (Build Plan 12.5: shrink photos to ~300 KB
// so the 1 GB free storage holds ~800 applicants).
// Every format students commonly send works (owner, Nov 30): any phone or scanner photo (JPG, PNG, WEBP, HEIC from
// iPhones, TIFF from scanners, BMP, GIF, AVIF) becomes a JPEG; PDFs and Word (.docx) files are stored as they are.
// The OCR service reads all three kinds (photo, PDF typed or scanned, Word text and the pictures inside it).

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024
export const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

/** What the file picker offers: extensions as well as types, because Windows often gives HEIC or Word files no type. */
export const ACCEPT = [
  '.jpg', '.jpeg', '.png', '.webp', '.heic', '.heif', '.tif', '.tiff', '.bmp', '.gif', '.avif', '.pdf', '.docx',
  // listed so the student gets a clear "save it as PDF" message instead of a file the picker hides
  '.doc', '.odt', '.rtf', '.pages',
  'image/*', 'application/pdf', DOCX_TYPE,
].join(',')
export const FORMATS_TEXT = 'a photo, a PDF or a Word (.docx) file'

type Kind = 'image' | 'heic' | 'tiff' | 'pdf' | 'docx' | 'old-doc' | 'other'

function kindOf(file: File): Kind {
  const ext = (file.name.match(/\.([a-z0-9]+)$/i)?.[1] ?? '').toLowerCase()
  const t = file.type.toLowerCase()
  if (t === 'image/heic' || t === 'image/heif' || ext === 'heic' || ext === 'heif') return 'heic'
  if (t === 'image/tiff' || ext === 'tif' || ext === 'tiff') return 'tiff'
  if (t === 'application/pdf' || ext === 'pdf') return 'pdf'
  if (t === DOCX_TYPE || ext === 'docx') return 'docx'
  if (['doc', 'odt', 'rtf', 'pages'].includes(ext) || t === 'application/msword') return 'old-doc'
  if (t.startsWith('image/') || ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif', 'avif'].includes(ext)) return 'image'
  return 'other'
}

/** The first bytes, to make sure a ".pdf" really is a PDF (a renamed file would fail later, at the office). */
async function startsWith(file: Blob, sig: number[]): Promise<boolean> {
  const b = new Uint8Array(await file.slice(0, sig.length).arrayBuffer())
  return sig.every((v, i) => b[i] === v)
}

const MAX_SIDE = 2600 // px; small print on certificates stays sharp enough for OCR (was 1800)
const TARGET_BYTES = 1200 * 1024   // was 350 KB: heavier compression blurred the letters

/** A photo in a format the browser can draw (iPhone HEIC and scanner TIFF are converted first). */
export async function toDrawable(file: File): Promise<Blob> {
  const k = kindOf(file)
  if (k === 'heic') {
    const { default: heic2any } = await import('heic2any')   // loaded only for iPhone photos
    const out = await heic2any({ blob: file, toType: 'image/jpeg', quality: 0.92 })
    return Array.isArray(out) ? out[0] : out
  }
  if (k === 'tiff') {
    const UTIF = (await import('utif2')).default            // loaded only for scanner TIFFs
    const buf = await file.arrayBuffer()
    const ifds = UTIF.decode(buf)
    if (!ifds.length) throw new Error('This TIFF file has no page in it.')
    UTIF.decodeImage(buf, ifds[0])
    const rgba = UTIF.toRGBA8(ifds[0])
    const canvas = document.createElement('canvas')
    canvas.width = ifds[0].width
    canvas.height = ifds[0].height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('This browser cannot process images.')
    ctx.putImageData(new ImageData(Uint8ClampedArray.from(rgba), canvas.width, canvas.height), 0, 0)
    return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not read the TIFF file.'))), 'image/png'))
  }
  return file
}

/** True for any photo format (the readability check runs on these). */
export function isPhoto(file: File): boolean {
  return ['image', 'heic', 'tiff'].includes(kindOf(file))
}

/**
 * Ready to upload: photos become a JPEG (longest side <= 2600 px, ~1.2 MB, same shape as the photo); PDFs and Word files pass through.
 * Throws a message the student can act on for anything else.
 */
export async function prepareUpload(file: File): Promise<Blob> {
  const k = kindOf(file)
  if (k === 'old-doc') throw new Error('This kind of file cannot be read. Open it and save it as PDF (File > Save as > PDF), then upload the PDF.')
  if (k === 'other') throw new Error(`Upload ${FORMATS_TEXT}.`)
  if (k === 'pdf' || k === 'docx') {
    if (file.size > MAX_UPLOAD_BYTES) throw new Error(`The file is larger than 10 MB (${formatBytes(file.size)}). Save it smaller or take a photo instead.`)
    if (k === 'pdf' && !(await startsWith(file, [0x25, 0x50, 0x44, 0x46]))) throw new Error('This file is not a real PDF. Save it again as PDF and upload that.')
    if (k === 'docx' && !(await startsWith(file, [0x50, 0x4b, 0x03, 0x04]))) throw new Error('This Word file looks damaged. Save it again (or as PDF) and upload that.')
    return new Blob([file], { type: k === 'pdf' ? 'application/pdf' : DOCX_TYPE })
  }

  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(await toDrawable(file))
  } catch {
    throw new Error('This photo could not be opened. Take it again, or save it as JPG or PDF.')
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('This browser cannot process images.')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()

  let quality = 0.92
  let blob = await toJpeg(canvas, quality)
  while (blob.size > TARGET_BYTES && quality > 0.65) {
    quality -= 0.07
    blob = await toJpeg(canvas, quality)
  }
  return blob
}

/** File extension for the stored copy. */
export function extOf(blob: Blob): string {
  return blob.type === 'application/pdf' ? 'pdf' : blob.type === DOCX_TYPE ? 'docx' : 'jpg'
}

function toJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode image'))), 'image/jpeg', quality),
  )
}

/** SHA-256 of the uploaded bytes: used to spot the same image reused across applicants (Plan 8.3 layer 3). */
export async function sha256Hex(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

export function formatBytes(n: number): string {
  return n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`
}
