// Orbit math, shared by the page's worker and by the helpers (kit/spec/DATA.md, Orbit math in the browser;
// Sunlight and shadow). Plain JavaScript with its types beside it, so a .mjs helper calls it with no loader.
// Nothing here reads a clock: every function takes the moment it is asked about.
import { degreesLat, degreesLong, eciToEcf, eciToEcfVelocity, eciToGeodetic, gstime, jday, json2satrec, propagate, shadowFraction, sunPos } from 'satellite.js'

/** The header row of the elements file, as the source writes it (DATA.md, source 1). */
export const ELEMENTS_HEADER = 'OBJECT_NAME,OBJECT_ID,EPOCH,MEAN_MOTION,ECCENTRICITY,INCLINATION,RA_OF_ASC_NODE,ARG_OF_PERICENTER,MEAN_ANOMALY,EPHEMERIS_TYPE,CLASSIFICATION_TYPE,NORAD_CAT_ID,ELEMENT_SET_NO,REV_AT_EPOCH,BSTAR,MEAN_MOTION_DOT,MEAN_MOTION_DDOT'

/** The ten fields turned with Number(); EPOCH stays text. */
export const NUMBER_FIELDS = ['NORAD_CAT_ID', 'MEAN_MOTION', 'ECCENTRICITY', 'INCLINATION', 'RA_OF_ASC_NODE', 'ARG_OF_PERICENTER', 'MEAN_ANOMALY', 'BSTAR', 'MEAN_MOTION_DOT', 'MEAN_MOTION_DDOT']

/** The fields that, when equal to a station's, make a row part of that station (DATA.md, What each satellite is, Folding). */
export const FOLD_FIELDS = ['EPOCH', 'MEAN_MOTION', 'ECCENTRICITY', 'INCLINATION', 'RA_OF_ASC_NODE', 'ARG_OF_PERICENTER', 'MEAN_ANOMALY']

/** Words for numbers: one mile in km, the Sun's unit in km. */
export const KM_PER_MILE = 1.609344
export const KM_PER_AU = 149597870.7

const DEG = Math.PI / 180
const ARCSEC = DEG / 3600
const MS_PER_DAY = 86400000

/**
 * The elements file as rows. Each row keeps every column as the source wrote it (text) under `text`,
 * and carries the ten number fields as numbers. Throws when the header is not the source's own.
 */
export function parseElements(csv) {
  const lines = csv.split(/\r?\n/)
  if (lines[0] !== ELEMENTS_HEADER) throw new Error('the elements file does not start with the header row of its source')
  const names = ELEMENTS_HEADER.split(',')
  const rows = []
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i] === '') continue
    const cells = lines[i].split(',')
    if (cells.length !== names.length) throw new Error(`line ${i + 1} of the elements file has ${cells.length} values, not ${names.length}`)
    const row = {}
    for (let c = 0; c < names.length; c += 1) row[names[c]] = cells[c]
    for (const field of NUMBER_FIELDS) row[field] = Number(row[field])
    row.text = lines[i]
    rows.push(row)
  }
  return rows
}

/** A row as the library's record. Never from two-line elements. */
export const toSatrec = (row) => json2satrec(row)

/** The time of a row's elements, as a Date (EPOCH is UTC with no Z). */
export const epochOf = (row) => new Date(row.EPOCH.endsWith('Z') ? row.EPOCH : `${row.EPOCH}Z`)

/**
 * How near two rows' elements are when they are the same elements is the settings' `data.fold`: nearer than one
 * unit of the last digit a two-line set holds (laps a day `meanMotion`, eccentricity `eccentricity`, each angle
 * `angleDeg` of a degree). The source prints one row of a docked group at those digits and the others longer, so
 * a rounded and a cut number both pass. This is the width of one field in a `within` so given.
 */
const withinOf = (within, field) => (field === 'MEAN_MOTION' ? within.meanMotion : field === 'ECCENTRICITY' ? within.eccentricity : within.angleDeg)
const checked = (within) => {
  for (const name of ['meanMotion', 'eccentricity', 'angleDeg']) if (!(within?.[name] > 0)) throw new Error(`the fold's ${name} is not given: it is data.fold.${name} of the settings`)
  return within
}
const TURN_DEGREES = 360
const ROUND_ANGLES = ['RA_OF_ASC_NODE', 'ARG_OF_PERICENTER', 'MEAN_ANOMALY']

/**
 * True when two rows share epoch and elements (DATA.md, What each satellite is): the epoch text against text,
 * each element within `within` (the settings' `data.fold`), an angle that runs round the circle measured the
 * short way.
 */
export function sameElements(a, b, within) {
  checked(within)
  if (a.EPOCH !== b.EPOCH) return false
  for (const field of FOLD_FIELDS) {
    if (field === 'EPOCH') continue
    let apart = Math.abs(a[field] - b[field])
    if (ROUND_ANGLES.includes(field) && apart > TURN_DEGREES / 2) apart = TURN_DEGREES - apart
    if (!(apart < withinOf(within, field))) return false
  }
  return true
}

/**
 * One entry of the fold list (the published index.json, `folded`: by a station's catalog number, the rows folded
 * into it): the row's catalog number, then its own EPOCH and elements as they stood when it folded, in the order
 * of FOLD_FIELDS.
 */
export const foldEntry = (row) => [row.NORAD_CAT_ID, ...FOLD_FIELDS.map((field) => row[field])]

/** True where a row in hand is the very row an entry of the fold list names: the same EPOCH and elements to the digit. */
export const isFoldEntry = (row, entry) => Array.isArray(entry) && entry[0] === row.NORAD_CAT_ID && FOLD_FIELDS.every((field, at) => entry[at + 1] === row[field])

/**
 * The rows folded into a station (Planner's ruling, Dec 8, 2026): those that share its epoch and elements
 * (`sameElements`), the station's own row among them, and those the last publication's list names under it
 * (`listed`) while each one's own row is unchanged. A ship whose row lags an update behind its station's stays
 * folded so; it leaves when its own row changes and does not equal the station's.
 */
export const foldedInto = (rows, station, within, listed = null) => rows.filter((row) => sameElements(row, station, within) || (Array.isArray(listed) && listed.some((entry) => isFoldEntry(row, entry))))

/**
 * The fold list of the rows in hand: by station, an entry (`foldEntry`) for each row folded into it, the station's
 * own row left out. `last`: the list of the publication before, or null. A station with no row in hand keeps its
 * last entries.
 */
export function foldList(rows, stations, within, last = null) {
  const list = {}
  for (const number of stations) {
    const station = rows.find((row) => row.NORAD_CAT_ID === number)
    const kept = Array.isArray(last?.[String(number)]) ? last[String(number)] : null
    if (station) list[String(number)] = foldedInto(rows, station, within, kept).filter((row) => row !== station).map(foldEntry)
    else if (kept) list[String(number)] = kept
  }
  return list
}

/**
 * The rows gathered by `sameElements`: for each row, the place in `rows` of the first row of its group. The one
 * gathering behind the fold into a station and the one point of any other rows with the same elements and epoch.
 * `folded`: the fold list in hand, or null: a row it names under a station, unchanged, is of that station's group.
 */
export function sameElementGroups(rows, within, folded = null) {
  checked(within)
  const first = new Int32Array(rows.length)
  const byEpoch = new Map()
  rows.forEach((row, at) => {
    first[at] = at
    const list = byEpoch.get(row.EPOCH)
    if (list) list.push(at)
    else byEpoch.set(row.EPOCH, [at])
  })
  const head = (at) => {
    while (first[at] !== at) at = first[at]
    return at
  }
  // Inside one epoch the rows stand by laps a day, so a row is held only against the few as near as the rule lets.
  for (const list of byEpoch.values()) {
    if (list.length < 2) continue
    list.sort((a, b) => rows[a].MEAN_MOTION - rows[b].MEAN_MOTION || a - b)
    for (let i = 1; i < list.length; i += 1) {
      for (let j = i - 1; j >= 0 && rows[list[i]].MEAN_MOTION - rows[list[j]].MEAN_MOTION < within.meanMotion; j -= 1) {
        const a = head(list[i])
        const b = head(list[j])
        if (a !== b && sameElements(rows[list[i]], rows[list[j]], within)) first[Math.max(a, b)] = Math.min(a, b)
      }
    }
  }
  for (let at = 0; at < first.length; at += 1) first[at] = head(at)
  if (folded) {
    const placeOf = new Map(rows.map((row, at) => [row.NORAD_CAT_ID, at]))
    for (const [station, entries] of Object.entries(folded)) {
      const own = placeOf.get(Number(station))
      if (own === undefined || !Array.isArray(entries)) continue
      for (const entry of entries) {
        const at = placeOf.get(entry?.[0])
        if (at === undefined || first[at] === first[own] || !isFoldEntry(rows[at], entry)) continue
        // The row leaves its own group (the lowest of the rest leads it then) and joins the station's.
        const from = first[at]
        if (from === at) {
          let lead = -1
          for (let other = at + 1; other < first.length; other += 1) if (first[other] === at) { if (lead < 0) lead = other; first[other] = lead }
        }
        const to = first[own]
        if (at < to) { for (let other = to; other < first.length; other += 1) if (first[other] === to) first[other] = at; first[at] = at }
        else first[at] = to
      }
    }
  }
  return first
}

const length = (v) => Math.hypot(v.x, v.y, v.z)

/** The Sun at a moment: rsun in AU (the frame of `propagate`), its Earth-fixed unit direction, the point under it. */
export function sunAt(date) {
  const { rsun } = sunPos(jday(date))
  const ecf = eciToEcf(rsun, gstime(date))
  const r = length(ecf)
  const direction = { x: ecf.x / r, y: ecf.y / r, z: ecf.z / r }
  return { rsun, direction, latitude: Math.asin(direction.z) / DEG, longitude: Math.atan2(direction.y, direction.x) / DEG }
}

/** What a TEME state is over the turning Earth at a moment: Earth-fixed km, the point under it, height, speed, shadow. */
export function describeState(position, velocity, date, sun = sunAt(date)) {
  const gmst = gstime(date)
  const ecf = eciToEcf(position, gmst)
  const geodetic = eciToGeodetic(position, gmst)
  const shadow = shadowFraction(sun.rsun, position)
  return {
    teme: position,
    velocity,
    ecf,
    ecfVelocity: eciToEcfVelocity(position, velocity, gmst),
    latitude: degreesLat(geodetic.latitude),
    longitude: degreesLong(geodetic.longitude),
    height: geodetic.height,
    speed: length(velocity),
    shadow,
    sunlit: shadow < 0.5,
  }
}

/** Where a satellite is at a moment, or null when the library cannot place it (it is then not drawn and not counted). */
export function placeAt(satrec, date, sun) {
  const state = propagate(satrec, date)
  if (!state || !state.position || !state.velocity) return null
  const { position, velocity } = state
  if (!Number.isFinite(position.x) || !Number.isFinite(position.y) || !Number.isFinite(position.z)) return null
  return describeState(position, velocity, date, sun)
}

const r1 = (a, v) => { const c = Math.cos(a); const s = Math.sin(a); return { x: v.x, y: c * v.y + s * v.z, z: -s * v.y + c * v.z } }
const r2 = (a, v) => { const c = Math.cos(a); const s = Math.sin(a); return { x: c * v.x - s * v.z, y: v.y, z: s * v.x + c * v.z } }
const r3 = (a, v) => { const c = Math.cos(a); const s = Math.sin(a); return { x: c * v.x + s * v.y, y: -s * v.x + c * v.y, z: v.z } }

/**
 * The turns from J2000 to TEME at a moment (DATA.md, Orbit math in the browser, The conversion):
 * precession (IAU 1976), then nutation in two terms. Returns a function for vectors; velocities take the same turns.
 */
export function j2000ToTeme(date) {
  const T = (date.getTime() / MS_PER_DAY + 2440587.5 - 2451545.0) / 36525
  const zeta = (2306.2181 * T + 0.30188 * T * T + 0.017998 * T * T * T) * ARCSEC
  const theta = (2004.3109 * T - 0.42665 * T * T - 0.041833 * T * T * T) * ARCSEC
  const z = (2306.2181 * T + 1.09468 * T * T + 0.018203 * T * T * T) * ARCSEC
  const omega = (125.04452 - 1934.136261 * T) * DEG
  const L = (280.4665 + 36000.7698 * T) * DEG
  const eps = (23.439291 - 0.0130042 * T) * DEG
  const dpsi = (-17.2 * Math.sin(omega) - 1.32 * Math.sin(2 * L)) * ARCSEC
  const deps = (9.2 * Math.cos(omega) + 0.57 * Math.cos(2 * L)) * ARCSEC
  return (v) => {
    const meanOfDate = r3(-z, r2(theta, r3(-zeta, v)))
    return r3(dpsi * Math.cos(eps), r1(-(eps + deps), r3(-dpsi, r1(eps, meanOfDate))))
  }
}

/**
 * The station's state from its path at a moment: cubic Hermite between the two states either side, using their
 * velocities. states: [[unix seconds, x, y, z, vx, vy, vz]], times rising. Null outside the path.
 */
export function pathStateAt(states, date) {
  const t = date.getTime() / 1000
  if (states.length < 2 || t < states[0][0] || t > states[states.length - 1][0]) return null
  let lo = 0
  let hi = states.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (states[mid][0] <= t) lo = mid
    else hi = mid
  }
  const a = states[lo]
  const b = states[hi]
  const h = b[0] - a[0]
  const s = (t - a[0]) / h
  const s2 = s * s
  const s3 = s2 * s
  const h00 = 2 * s3 - 3 * s2 + 1
  const h10 = s3 - 2 * s2 + s
  const h01 = -2 * s3 + 3 * s2
  const h11 = s3 - s2
  const d00 = (6 * s2 - 6 * s) / h
  const d10 = 3 * s2 - 4 * s + 1
  const d01 = (-6 * s2 + 6 * s) / h
  const d11 = 3 * s2 - 2 * s
  const p = (i) => h00 * a[i] + h10 * h * a[i + 3] + h01 * b[i] + h11 * h * b[i + 3]
  const v = (i) => d00 * a[i] + d10 * a[i + 3] + d01 * b[i] + d11 * b[i + 3]
  return { position: { x: p(1), y: p(2), z: p(3) }, velocity: { x: v(1), y: v(2), z: v(3) } }
}

/** The straight distance between two points, km. */
export const distanceKm = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
