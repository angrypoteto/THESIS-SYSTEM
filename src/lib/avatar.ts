import { supabase } from './supabase'
import { toDrawable } from './files'

/** Where a person's profile photo is kept (bucket "avatars", one per person). */
export const avatarPath = (uid: string) => `${uid}/photo.jpg`

const SIDE = 400

/** The middle square of the photo, 400 x 400 JPEG (iPhone HEIC included). */
export async function squarePhoto(file: File): Promise<Blob> {
  if (!/^image\//.test(file.type) && !/\.(heic|heif|jpe?g|png|webp)$/i.test(file.name)) throw new Error('Choose a photo (JPG, PNG or an iPhone photo).')
  if (file.size > 20 * 1024 * 1024) throw new Error('This photo is too large. Choose one under 20 MB.')
  let bmp: ImageBitmap
  try {
    bmp = await createImageBitmap(await toDrawable(file))
  } catch {
    throw new Error('This photo could not be opened. Try another one.')
  }
  const s = Math.min(bmp.width, bmp.height)
  const canvas = document.createElement('canvas')
  canvas.width = SIDE
  canvas.height = SIDE
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('This browser cannot process images.')
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(bmp, (bmp.width - s) / 2, (bmp.height - s) / 2, s, s, 0, 0, SIDE, SIDE)
  bmp.close()
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not save the photo.'))), 'image/jpeg', 0.88))
}

/** A short-lived link to the person's photo, or null when they have none. */
export async function avatarUrl(uid: string): Promise<string | null> {
  const { data, error } = await supabase.storage.from('avatars').createSignedUrl(avatarPath(uid), 3600)
  return error || !data ? null : data.signedUrl
}
