// The names of a GOES satellite's own pictures (kit/spec/DATA.md, source 6): the job finds the time stamps, the
// page loads the dated name of one. Plain JavaScript, shared by both. No clock is read.

/** The part of a dated name between the folder and the size (DATA.md, source 6, Dated names). */
export const PICTURE_KIND = '-ABI-FD-GEOCOLOR-'

/** The reach of "Play the last 24 hours", in hours (DATA.md, Clouds and pictures of the Earth): the kit's number. */
export const PLAY_HOURS = 24

/** The folder of the GOES satellites' own pictures inside a recorded set (DATA.md, The recorded set): then `<folder>/<dated name>`. */
export const SET_PICTURES = 'goes/'

const two = (n) => String(n).padStart(2, '0')

/** A moment (ms since 1970 UTC) as the source's dated name: YYYYDDDHHMM_<folder>-ABI-FD-GEOCOLOR-<size>.jpg, DDD the day of the year. */
export function datedName(ms, folder, size) {
  const date = new Date(ms)
  const day = Math.floor((Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) - Date.UTC(date.getUTCFullYear(), 0, 1)) / 86400000) + 1
  return `${date.getUTCFullYear()}${String(day).padStart(3, '0')}${two(date.getUTCHours())}${two(date.getUTCMinutes())}_${folder}${PICTURE_KIND}${size}.jpg`
}

/** The moments (ms) of every dated name of a folder and size found in a text, such as the folder's listing; rising, each once. */
export function momentsIn(text, folder, size) {
  const found = new Set()
  const names = new RegExp(`(\\d{4})(\\d{3})(\\d{2})(\\d{2})_${folder}${PICTURE_KIND}${size}\\.jpg`, 'g')
  for (const match of text.matchAll(names)) found.add(Date.UTC(Number(match[1]), 0, Number(match[2]), Number(match[3]), Number(match[4])))
  return [...found].sort((a, b) => a - b)
}

/** A picture's name inside a recorded set: the set's folder for them, the craft's folder, the dated name. */
export const setPictureName = (ms, folder, size) => `${SET_PICTURES}${folder}/${datedName(ms, folder, size)}`
