// Which craft a row is drawn as (kit/spec/DATA.md, What each satellite is, Family). Tested in this order;
// the first that fits wins. Shared by the job, which writes the family id into catalog.json, and by the page.
// The four single craft and the name and bus rules are the table's own; the config holds no key for them.

/** Catalog numbers of the four single craft. */
export const SINGLE_CRAFT = { 25544: 'iss', 48274: 'tiangong', 20580: 'hubble', 49260: 'landsat_9' }

const GOES_NAMES = ['GOES 16', 'GOES 17', 'GOES 18', 'GOES 19']
const V2_MINI_BUSES = ['Starlink V2M', 'Starlink V2MO', 'Starlink V2MD']
/** The catalog's Owner code of Planet Labs. */
const DOVE_OWNER = 'PLAN'

export const isStarlink = (name) => name.startsWith('STARLINK')
export const isNavstar = (name) => name.includes('NAVSTAR')
/** One lap a day, near enough: the band of the geostationary rule, laps a day. */
export const isGeoBand = (meanMotion) => meanMotion >= 0.99 && meanMotion <= 1.01
/** A Starlink counted as a true V2 Mini. */
export const isV2Mini = (bus) => V2_MINI_BUSES.includes(bus ?? '')
/** A 3U CubeSat by the catalog's Bus: the family's own rule, and what a Dove is one of. */
export const isCubesat3U = (bus) => (bus ?? '').startsWith('Cubesat 3U')
/**
 * One of Planet's Doves among the 3U CubeSats (the Gallery tile's "109 of them Planet Doves"): the catalog's
 * Owner, its codes parted by "/", holds Planet's. MEASURED in the starter files: 109 of the 375 rows whose Bus
 * starts "Cubesat 3U", every one with the catalog's second name "Dove ..."; Planet's other rows are no 3U.
 */
export const isDove = (bus, owner) => isCubesat3U(bus) && (owner ?? '').split('/').includes(DOVE_OWNER)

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
  if (isCubesat3U(bus)) return 'cubesat_3u'
  if (isGeoBand(row.MEAN_MOTION)) return 'geo_comsat'
  return null
}

/** The first part of a Category, its doubt mark dropped: "COM/MET-RO" and "COM?" both give "COM". */
export const kindCode = (category) => (category ? category.split('/')[0].replace(/[?*]/g, '') : null)

/** A weather satellite by the catalog's Category: the part before any "/" is exactly MET (DATA.md, Chips and Layers). */
export const isMet = (category) => (category ?? '').split('/')[0] === 'MET'

/**
 * One line for each fetched list of groups.json whose count differs from its derived rule's by more than `share`
 * (`data.celestrak.listDifferShare`), with both counts: a short list is then seen and not taken for a cause.
 * No screen shows it. The rule, in one line: a list and its rule differ when the difference of the two counts is
 * more than `share` of the smaller count (32 against 40 differ by 8, more than a fifth of 32; lead's ruling,
 * Dec 7, 2026).
 * The lists compared are the ones the kit gives a derived rule and a count is read from: gps (the name holds
 * NAVSTAR), weather (Category MET) and geo (the one-lap-a-day band). A list that is itself derived is not compared.
 * groups: groups.json or null; rows: the orbit file's rows; categoryOf: a catalog number to the catalog's
 * Category, or null where no catalog is in hand (weather is then not compared).
 */
export function listLines(groups, rows, categoryOf, share) {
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
    if (Math.abs(listed - derived) > share * Math.min(listed, derived)) lines.push(`the ${name} list holds ${listed} of the orbit file's satellites and its derived rule gives ${derived}: they differ by more than ${share * 100} in 100 of the smaller count`)
  }
  return lines
}
