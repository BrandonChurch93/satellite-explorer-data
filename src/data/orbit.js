// Orbit math, shared by the page's worker and by the helpers (kit/spec/DATA.md, Orbit math in the browser;
// Sunlight and shadow). Plain JavaScript with its types beside it, so a .mjs helper calls it with no loader.
// Nothing here reads a clock: every function takes the moment it is asked about.
import { degreesLat, degreesLong, eciToEcf, eciToEcfVelocity, eciToGeodetic, gstime, jday, json2satrec, propagate, sunPos } from 'satellite.js'
import settings from '../../config/showcase.json' with { type: 'json' }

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
const METERS_PER_KM = 1000
// The sine of an angle from the line through the Sun and the Earth's middle under which a place counts as on it.
const STRAIGHT_BEHIND = 1e-6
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

const checkedNear = (within) => {
  if (!(within?.nearMeters > 0)) throw new Error("the fold's nearMeters is not given: it is data.fold.nearMeters of the settings")
  if (!(Number.isInteger(within?.nearSteps) && within.nearSteps > 0)) throw new Error("the fold's nearSteps is not given: it is data.fold.nearSteps of the settings")
  return within
}
// A row's record for the library, made once a row: null where the library takes no record from it.
const recordOf = new WeakMap()
const recordFor = (row) => {
  let record = recordOf.get(row)
  if (record === undefined) {
    try { record = toSatrec(row) } catch { record = null }
    recordOf.set(row, record)
  }
  return record
}
/** How far apart two records stand at a moment, metres; not a number where the library cannot place one. */
const metersApart = (a, b, date) => {
  const [p, q] = [propagate(a, date)?.position, propagate(b, date)?.position]
  return p && q ? Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) * METERS_PER_KM : Number.NaN
}

/**
 * A row that stands by a station (Lead's ruling, Dec 10, 2026: the fold by place): by SGP4 on the two rows its
 * place stays nearer than `within.nearMeters` to the station's row's place at every step across one lap of the
 * station from the later of the two epochs, the lap cut into `within.nearSteps` steps and both its ends held.
 * Gives the greatest of those distances, metres; null when a step is not that near or the library cannot place a
 * row there. The first step is the later epoch alone: a row that is not near there is measured no further.
 */
export function nearStation(row, station, within) {
  checkedNear(within)
  const [own, its] = [recordFor(row), recordFor(station)]
  if (own === null || its === null) return null
  const from = Math.max(epochOf(row).getTime(), epochOf(station).getTime())
  const lapMs = MS_PER_DAY / station.MEAN_MOTION
  if (!Number.isFinite(from) || !Number.isFinite(lapMs)) return null
  let greatest = 0
  for (let step = 0; step <= within.nearSteps; step += 1) {
    const apart = metersApart(own, its, new Date(from + (lapMs * step) / within.nearSteps))
    if (!(apart < within.nearMeters)) return null
    if (apart > greatest) greatest = apart
  }
  return greatest
}

/**
 * One entry of the fold list (the published index.json, `folded`: by a station's catalog number, the rows folded
 * into it): the row's catalog number, then its own EPOCH and elements as they stood when it folded, in the order
 * of FOLD_FIELDS. A row folded by place (`nearStation`) has one item more, last: `meters`, its greatest distance
 * from the station's row over the lap when it folded, in whole metres. A row that equals the station's has none.
 */
export const foldEntry = (row, meters = null) => [row.NORAD_CAT_ID, ...FOLD_FIELDS.map((field) => row[field]), ...(meters === null ? [] : [Math.round(meters)])]

/** True where a row in hand is the very row an entry of the fold list names: the same EPOCH and elements to the digit. */
export const isFoldEntry = (row, entry) => Array.isArray(entry) && entry[0] === row.NORAD_CAT_ID && FOLD_FIELDS.every((field, at) => entry[at + 1] === row[field])

/**
 * The rows folded into a station (Planner's ruling, Dec 8, 2026; Lead's ruling, Dec 10, 2026): those that share
 * its epoch and elements (`sameElements`), the station's own row among them; those the last publication's list
 * names under it (`listed`) while each one's own row is unchanged; and those that stand by it (`nearStation`), a
 * docked ship the source gives a row of its own. A ship whose row lags an update behind its station's stays folded
 * by the list; it leaves when its own row changes and neither equals the station's nor stands by it.
 */
export function foldedInto(rows, station, within, listed = null) {
  checkedNear(within)
  return rows.filter((row) => sameElements(row, station, within) || (Array.isArray(listed) && listed.some((entry) => isFoldEntry(row, entry))) || nearStation(row, station, within) !== null)
}

/**
 * The fold list of the rows in hand: by station, an entry (`foldEntry`) for each row folded into it, the station's
 * own row left out. `last`: the list of the publication before, or null. A station with no row in hand keeps its
 * last entries. A row the last list names, unchanged, keeps the entry it has there, with the distance of the day
 * it folded if it folded by place; any other row that does not equal the station's is there by place and says so.
 */
export function foldList(rows, stations, within, last = null) {
  const list = {}
  for (const number of stations) {
    const station = rows.find((row) => row.NORAD_CAT_ID === number)
    const kept = Array.isArray(last?.[String(number)]) ? last[String(number)] : null
    const entryOf = (row) => kept?.find((entry) => isFoldEntry(row, entry)) ?? (sameElements(row, station, within) ? foldEntry(row) : foldEntry(row, nearStation(row, station, within)))
    if (station) list[String(number)] = foldedInto(rows, station, within, kept).filter((row) => row !== station).map(entryOf)
    else if (kept) list[String(number)] = kept
  }
  return list
}

/** The entries of a fold list that say their row folded by place: each has its distance, whole metres, last. */
export const foldedByPlace = (entries) => (Array.isArray(entries) ? entries.filter((entry) => Array.isArray(entry) && entry.length > FOLD_FIELDS.length + 1) : [])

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

// One number of config/showcase.json by its path. Read when it is first asked for and not when this file loads:
// the scheduled job loads this file beside a config that holds its own keys alone, and asks for none of these.
function setting(path) {
  let at = settings
  for (const name of path.split('.')) at = at === null || typeof at !== 'object' ? undefined : at[name]
  if (typeof at !== 'number' || !Number.isFinite(at)) throw new Error(`config/showcase.json: ${path} is not a number`)
  return at
}

let drawn = null
/**
 * The body the Earth's shadow is reckoned against, and the Sun's disc: the Earth as the app draws it
 * (world.scale.earthEquatorRadiusM, world.scale.earthInverseFlattening) and the disc as wide as it draws it
 * (world.sun.widthDeg). { equatorKm, flattening, sunWidthDeg }.
 */
export function drawnBody() {
  if (drawn === null) drawn = { equatorKm: setting('world.scale.earthEquatorRadiusM') / METERS_PER_KM, flattening: 1 / setting('world.scale.earthInverseFlattening'), sunWidthDeg: setting('world.sun.widthDeg') }
  return drawn
}

/**
 * How much of the Sun's disc the Earth hides at a place: 0 in full sunlight, 1 in the Earth's full shadow, a
 * value between in the half shadow, and 0.5 the crossing (kit/spec/DATA.md, Sunlight and shadow). The one test:
 * every point's colour, count, band, pass line, word and light reads it, through describeState or the swarm.
 * By Brandon's yes of Dec 9, 2026 (through Partner) the Earth is the flattened body the app draws and the disc
 * is as wide as the app draws it; before, the library's shadowFraction, a ball and the day's own disc.
 * `rsun`: the Sun from the Earth's middle (sunAt), any length; `position`: the place, km; both in a frame whose
 * z is the Earth's axis (TEME or Earth-fixed alike). The Sun's direction is the one vector that lights the
 * whole world: it is not taken again from the place.
 * The way: both are stretched along the axis until the body is a ball of its equator's radius. A stretch keeps
 * straight lines straight, so what the body hides stays hidden, and the ball's edge is a circle seen from any
 * place. The round disc is stretched with them into an oval, and its half width toward that edge is taken, so
 * the first and last light fall where the disc's rim meets the edge; the share between is the two circles'.
 */
export function earthShadow(rsun, position, body = drawnBody()) {
  const stretch = 1 / (1 - body.flattening)
  const px = position.x, py = position.y, pz = position.z * stretch
  const sx = rsun.x, sy = rsun.y, sz = rsun.z * stretch
  const far = Math.hypot(px, py, pz)
  const sunFar = Math.hypot(sx, sy, sz)
  // The Sun's direction after the stretch, and how far the place lies from the middle along the way from the Sun.
  const ux = sx / sunFar, uy = sy / sunFar, uz = sz / sunFar
  const behind = -(px * ux + py * uy + pz * uz)
  if (behind <= 0) return 0
  // Seen from the place: the ball's half width, and the angle from its middle to the Sun's.
  const earth = Math.asin(Math.min(1, body.equatorKm / far))
  const apart = Math.acos(Math.min(1, behind / far))
  const half = (body.sunWidthDeg * DEG) / 2
  // The oval is nowhere wider than the disc times the stretch: outside that no more is asked.
  if (apart <= earth - half * stretch) return 1
  if (apart >= earth + half * stretch) return 0
  // From the Sun's middle toward the ball's middle, across the line of sight: the way the edge lies.
  const nx = -px / far - (behind / far) * ux, ny = -py / far - (behind / far) * uy, nz = -pz / far - (behind / far) * uz
  const across = Math.hypot(nx, ny, nz)
  // Straight behind the Earth no way is nearer the edge than another, and the sum above holds only rounding.
  let sun = half
  if (across > STRAIGHT_BEHIND) {
    // The disc's half width that way after the stretch: the stretch of that way, less its part along the
    // Sun's own unstretched direction, over the stretch of the direction itself.
    const sunLength = Math.hypot(rsun.x, rsun.y, rsun.z)
    const tx = rsun.x / sunLength, ty = rsun.y / sunLength, tz = rsun.z / sunLength
    const wx = nx / across, wy = ny / across, wz = (nz / across) * stretch
    const along = wx * tx + wy * ty + wz * tz
    sun = (half * Math.hypot(wx - along * tx, wy - along * ty, wz - along * tz)) / (sunFar / sunLength)
  }
  if (apart <= earth - sun) return 1
  if (apart >= earth + sun) return 0
  // Two circles on a flat sheet laid on the sky at the Sun: the part of the Sun's that the Earth's covers, over
  // the Sun's whole face. The Earth's edge on the sky bends as a circle of the tangent of its half width does on
  // the sheet, so that is its circle there, set so that its edge stays as far from the Sun's middle.
  const round = Math.tan(earth)
  const off = apart + round - earth
  // Far past the shadow's tip the Earth is a dot inside the Sun's face: the share is the two faces'.
  if (off <= sun - round) return (round * round) / (sun * sun)
  const cut = (a, b) => a * a * Math.acos(Math.max(-1, Math.min(1, (off * off + a * a - b * b) / (2 * off * a))))
  const lens = cut(sun, round) + cut(round, sun) - 0.5 * Math.sqrt(Math.max(0, (-off + sun + round) * (off + sun - round) * (off - sun + round) * (off + sun + round)))
  return Math.max(0, Math.min(1, lens / (Math.PI * sun * sun)))
}

/** What a TEME state is over the turning Earth at a moment: Earth-fixed km, the point under it, height, speed, shadow. */
export function describeState(position, velocity, date, sun = sunAt(date)) {
  const gmst = gstime(date)
  const ecf = eciToEcf(position, gmst)
  const geodetic = eciToGeodetic(position, gmst)
  const shadow = earthShadow(sun.rsun, position)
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
