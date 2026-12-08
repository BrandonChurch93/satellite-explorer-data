// The job's own conversions: what a source sends, turned into the published shapes
// (kit/spec/DATA.md, The published files). Pure: text in, objects out; no file, no call, no clock.
import { familyOf, isGeoBand, isMet } from '../src/data/families.js'
import { ELEMENTS_HEADER, NUMBER_FIELDS, epochOf, j2000ToTeme, parseElements, sameElements, toSatrec } from '../src/data/orbit.js'

const NUMBER_AT = ELEMENTS_HEADER.split(',').indexOf('NORAD_CAT_ID')

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const two = (n) => String(n).padStart(2, '0')

/** A tab-separated GCAT table: { header, updated, rows } with every value trimmed and "-" as null. */
export function parseGcat(text) {
  const lines = text.split(/\r?\n/)
  const header = lines[0].replace(/^#/, '').split('\t').map((name) => name.trim())
  const updatedLine = lines.find((line) => line.startsWith('# Updated')) ?? null
  const rows = []
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i]
    if (line === '' || line.startsWith('#')) continue
    const cells = line.split('\t')
    const row = {}
    for (let c = 0; c < header.length; c += 1) {
      const value = (cells[c] ?? '').trim()
      row[header[c]] = value === '' || value === '-' ? null : value
    }
    rows.push(row)
  }
  return { header, updated: updatedLine ? gcatTime(updatedLine.replace('# Updated', '').trim()) : null, rows }
}

/** "2026 Dec  5 0229:57" as ISO UTC, or null. */
export function gcatTime(text) {
  const found = /^(\d{4}) ([A-Z][a-z]{2}) +(\d{1,2}) (\d{2})(\d{2}):(\d{2})/.exec(text)
  if (!found || !MONTHS.includes(found[2])) return null
  return `${found[1]}-${two(MONTHS.indexOf(found[2]) + 1)}-${two(found[3])}T${found[4]}:${found[5]}:${found[6]}Z`
}

/** "1998 Nov 20 0640:00" or "1964 Oct  6" as "1998-11-20"; a date without a day gives null. */
export function gcatDay(text) {
  const found = /^(\d{4}) ([A-Z][a-z]{2}) +(\d{1,2})/.exec(text ?? '')
  if (!found || !MONTHS.includes(found[2])) return null
  return `${found[1]}-${two(MONTHS.indexOf(found[2]) + 1)}-${two(found[3])}`
}

const amount = (text) => {
  if (text === null || text === undefined) return null
  const value = Number.parseFloat(text)
  return Number.isFinite(value) ? value : null
}

/** GCAT's "S25544" or its Satcat "25544" as a whole number, or null ("A" and "T" rows do not join). */
const jcatNumber = (text) => (/^S\d+$/.test(text ?? '') ? Number(text.slice(1)) : null)
const satcatNumber = (text) => (/^\d+$/.test(text ?? '') ? Number(text) : null)

/**
 * catalog.json. The join is by whole number, never by text. Where both files hold a row: name, launch date, owner
 * and state from the active list; mass, length, span and bus from the big catalog. A satellite in only one of the
 * two takes every field that file has. Rows are in the elements file's order; a satellite in neither has no row.
 */
export function makeCatalog({ elements, active, satcat, orgs, gps, made }) {
  const byActive = new Map()
  for (const row of active.rows) { const n = jcatNumber(row.JCAT); if (n !== null && !byActive.has(n)) byActive.set(n, row) }
  const bySatcat = new Map()
  for (const row of satcat.rows) { const n = satcatNumber(row.Satcat); if (n !== null && !bySatcat.has(n)) bySatcat.set(n, row) }
  const names = new Map()
  for (const row of orgs.rows) if (row.Code) names.set(row.Code, row.EName ?? row.Name)

  const owners = {}
  const rows = []
  const counts = { inActive: 0, inSatcat: 0, inEither: 0, withBus: 0, noRow: 0 }
  for (const element of elements) {
    const number = element.NORAD_CAT_ID
    const a = byActive.get(number)
    const s = bySatcat.get(number)
    if (a) counts.inActive += 1
    if (s) counts.inSatcat += 1
    if (!a && !s) { counts.noRow += 1; continue }
    counts.inEither += 1
    const owner = a?.Owner ?? s?.Owner ?? null
    for (const code of (owner ?? '').split('/')) {
      if (code === '' || code.endsWith('?')) continue
      const name = names.get(code)
      if (name) owners[code] = name
    }
    const bus = s?.Bus ?? null
    if (bus) counts.withBus += 1
    rows.push([
      number,
      a?.Name ?? s?.Name ?? null,
      gcatDay(a?.LaunchDate ?? s?.LDate),
      owner,
      a?.OwnState ?? s?.State ?? null,
      a?.Category ?? null,
      a?.Class ?? null,
      s ? amount(s.Mass) : amount(a?.LaunchMass),
      amount(s?.Length),
      amount(s?.Span),
      bus,
      familyOf(element, bus, gps),
    ])
  }
  const sorted = Object.fromEntries(Object.keys(owners).sort().map((code) => [code, owners[code]]))
  return { catalog: { made, owners: sorted, rows }, counts }
}

/** The rows folded into a station: those that share its epoch and elements (within `fold`, the settings' `data.fold`), the station's own row among them. */
export const foldedInto = (elements, station, fold) => elements.filter((row) => sameElements(row, station, fold))

/**
 * groups.json without a fetched list: every list is derived by its rule (DATA.md, What each satellite is, Chips
 * and Layers). `visual` has no rule and stays empty. lists: fetched lists by name, where the job has them.
 */
export function makeGroups({ elements, catalog, stations, lists = {}, made }) {
  const category = new Map(catalog.rows.map((row) => [row[0], row[5]]))
  const family = new Map(catalog.rows.map((row) => [row[0], row[11]]))
  const derived = []
  const pick = (name, rule) => {
    if (Array.isArray(lists[name]) && lists[name].length > 0) return lists[name]
    if (rule) derived.push(name)
    return rule ? elements.filter(rule).map((row) => row.NORAD_CAT_ID) : []
  }
  return {
    made,
    stations: pick('stations', (row) => stations.includes(row.NORAD_CAT_ID)),
    gps: pick('gps', (row) => family.get(row.NORAD_CAT_ID) === 'gps'),
    weather: pick('weather', (row) => isMet(category.get(row.NORAD_CAT_ID))),
    geo: pick('geo', (row) => isGeoBand(row.MEAN_MOTION)),
    visual: pick('visual', null),
    derived,
  }
}

/** NASA's path file (CCSDS OEM, J2000) as iss-path.json (TEME; km to 3 places, km/s to 6). Throws on a failed check. */
export function makeIssPath(text, minStates) {
  const lines = text.split(/\r?\n/)
  const meta = {}
  const states = []
  for (const line of lines) {
    const pair = /^([A-Z_]+)\s*=\s*(.+?)\s*$/.exec(line)
    if (pair) { meta[pair[1]] = pair[2]; continue }
    const cells = line.trim().split(/\s+/)
    if (cells.length !== 7 || !/^\d{4}-\d{2}-\d{2}T/.test(cells[0])) continue
    const date = new Date(`${cells[0]}Z`)
    const turn = j2000ToTeme(date)
    const p = turn({ x: Number(cells[1]), y: Number(cells[2]), z: Number(cells[3]) })
    const v = turn({ x: Number(cells[4]), y: Number(cells[5]), z: Number(cells[6]) })
    states.push([date.getTime() / 1000, ...[p.x, p.y, p.z].map((n) => Number(n.toFixed(3))), ...[v.x, v.y, v.z].map((n) => Number(n.toFixed(6)))])
  }
  if (meta.REF_FRAME !== 'EME2000') throw new Error(`the path file's frame is ${meta.REF_FRAME}, not EME2000`)
  if (meta.TIME_SYSTEM !== 'UTC') throw new Error(`the path file's time system is ${meta.TIME_SYSTEM}, not UTC`)
  if (states.length < minStates) throw new Error(`the path file holds ${states.length} states, under ${minStates}`)
  for (let i = 1; i < states.length; i += 1) if (!(states[i][0] > states[i - 1][0])) throw new Error(`the path file's times do not rise at state ${i + 1}`)
  const iso = (stamp) => (stamp ? `${stamp.replace(/Z$/, '')}Z` : null)
  return { created: iso(meta.CREATION_DATE), start: iso(meta.USEABLE_START_TIME), stop: iso(meta.USEABLE_STOP_TIME), frame: 'TEME', states }
}

/** onboard.json with no answer from its source: no people, no ships, the ships counted from the element rows. */
export function makeOnboard({ elements, stations, modules, fold }) {
  const out = { fetched: null, stations: {} }
  for (const number of stations) {
    const station = elements.find((row) => row.NORAD_CAT_ID === number)
    const prefixes = modules[String(number)] ?? []
    const ships = station ? foldedInto(elements, station, fold).filter((row) => !prefixes.some((prefix) => row.OBJECT_NAME.startsWith(prefix))) : null
    out.stations[String(number)] = { fetched: null, people: null, ships: null, shipsByElements: ships ? ships.length : null }
  }
  return out
}

/** The elements task's checks before publishing (DATA.md, The scheduled job). Returns the rows; throws with the reason. */
export function checkElements(csv, minRows, mustHold) {
  const rows = parseElements(csv)
  if (rows.length < minRows) throw new Error(`the elements file holds ${rows.length} rows, under ${minRows}`)
  if (!rows.some((row) => row.NORAD_CAT_ID === mustHold)) throw new Error(`the elements file has no row ${mustHold}`)
  for (const row of rows) {
    let record = null
    // The library takes a value that is not a number without complaint, so the numbers are checked first.
    const numbers = NUMBER_FIELDS.every((field) => Number.isFinite(row[field]))
    try { record = numbers ? toSatrec(row) : null } catch { record = null }
    if (!record || record.error) throw new Error(`row ${row.OBJECT_NAME} (${row.text.split(',')[NUMBER_AT]}) does not load in the library`)
  }
  return rows
}

/**
 * The source's own time for an elements file, ISO UTC: the newest epoch among the rows, leaving out a row whose
 * epoch lies more than a day past the epoch that 99 in 100 rows are no newer than (an element set written ahead
 * of its time; MEASURED in the starter file: one row, 2 days ahead).
 */
export function newestEpoch(rows) {
  const times = rows.map((row) => epochOf(row).getTime()).sort((a, b) => a - b)
  const limit = times[Math.floor((times.length - 1) * 0.99)] + 86400000
  let newest = times[0]
  for (const time of times) if (time <= limit) newest = time
  return new Date(newest).toISOString()
}
