// Which craft a row is drawn as (kit/spec/DATA.md, What each satellite is, Family). Tested in this order;
// the first that fits wins. Shared by the job, which writes the family id into catalog.json, and by the page.
// The four single craft and the name and bus rules are the table's own; the config holds no key for them.

/** Catalog numbers of the four single craft. */
export const SINGLE_CRAFT = { 25544: 'iss', 48274: 'tiangong', 20580: 'hubble', 49260: 'landsat_9' }

const GOES_NAMES = ['GOES 16', 'GOES 17', 'GOES 18', 'GOES 19']
const V2_MINI_BUSES = ['Starlink V2M', 'Starlink V2MO', 'Starlink V2MD']

export const isStarlink = (name) => name.startsWith('STARLINK')
export const isNavstar = (name) => name.includes('NAVSTAR')
/** One lap a day, near enough: the band of the geostationary rule, laps a day. */
export const isGeoBand = (meanMotion) => meanMotion >= 0.99 && meanMotion <= 1.01
/** A Starlink counted as a true V2 Mini. */
export const isV2Mini = (bus) => V2_MINI_BUSES.includes(bus ?? '')

/**
 * The craft id of a row, or null for a satellite of no family.
 * row: { NORAD_CAT_ID, OBJECT_NAME, MEAN_MOTION }; bus: the catalog's Bus or null; gps: a Set of the gps list or null.
 */
export function familyOf(row, bus, gps) {
  const single = SINGLE_CRAFT[row.NORAD_CAT_ID]
  if (single) return single
  if (GOES_NAMES.includes(row.OBJECT_NAME)) return 'goes_r'
  if (gps ? gps.has(row.NORAD_CAT_ID) : isNavstar(row.OBJECT_NAME)) return 'gps'
  if (isStarlink(row.OBJECT_NAME)) return 'starlink_v2_mini'
  if ((bus ?? '').startsWith('Cubesat 3U')) return 'cubesat_3u'
  if (isGeoBand(row.MEAN_MOTION)) return 'geo_comsat'
  return null
}

/** The first part of a Category, its doubt mark dropped: "COM/MET-RO" and "COM?" both give "COM". */
export const kindCode = (category) => (category ? category.split('/')[0].replace(/[?*]/g, '') : null)

/** A weather satellite by the catalog's Category: the part before any "/" is exactly MET (DATA.md, Chips and Layers). */
export const isMet = (category) => (category ?? '').split('/')[0] === 'MET'

/**
 * How far a fetched list and its derived rule may differ before a line says so, as a share of the smaller of the
 * two counts (lead's ruling, Dec 7, 2026: "by more than a fifth"). The settings hold no key for it.
 */
export const LIST_DIFFERS = 0.2

/**
 * One line for each fetched list of groups.json whose count differs from its derived rule's by more than
 * LIST_DIFFERS, with both counts: a short list is then seen and not taken for a cause. No screen shows it.
 * The lists compared are the ones the kit gives a derived rule and a count is read from: gps (the name holds
 * NAVSTAR), weather (Category MET) and geo (the one-lap-a-day band). A list that is itself derived is not compared.
 * groups: groups.json or null; rows: the orbit file's rows; categoryOf: a catalog number to the catalog's
 * Category, or null where no catalog is in hand (weather is then not compared).
 */
export function listLines(groups, rows, categoryOf) {
  if (!groups || !Array.isArray(groups.derived)) return []
  const inFile = new Set(rows.map((row) => row.NORAD_CAT_ID))
  const rules = {
    gps: (row) => isNavstar(row.OBJECT_NAME),
    weather: categoryOf ? (row) => isMet(categoryOf(row.NORAD_CAT_ID)) : null,
    geo: (row) => isGeoBand(row.MEAN_MOTION),
  }
  const lines = []
  for (const [name, rule] of Object.entries(rules)) {
    if (rule === null || !Array.isArray(groups[name]) || groups.derived.includes(name)) continue
    const listed = groups[name].filter((number) => inFile.has(number)).length
    const derived = rows.filter(rule).length
    if (Math.abs(listed - derived) > LIST_DIFFERS * Math.min(listed, derived)) lines.push(`the ${name} list holds ${listed} of the orbit file's satellites and its derived rule gives ${derived}: they differ by more than ${LIST_DIFFERS * 100} in 100 of the smaller count`)
  }
  return lines
}
