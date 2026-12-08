// The job's one reading a UTC day (kit/spec/DATA.md, The scheduled job, Proof it works): "`index.json` at
// `data.base` shows an elements time under 3 hours old and a clouds time under 2 hours old on three checks a day
// apart, and no CelesTrak status other than 200 in that week, a \"not updated yet\" answer left aside."
// The index carries the readings itself (key `days`), so the line can be judged from the host alone, on any
// machine: the first run of each UTC day writes the day's reading (the ages at that run), and every run of the day
// adds the CelesTrak statuses it saw. Nothing here reads a clock or a file.

/** A 403 that only says the source has not updated since the job's own last download (DATA.md, source 1). */
export const NOT_UPDATED = 'not updated yet'
/** A try that got no answer at all. */
export const NO_ANSWER = 'no answer'

const DAY = 86400000
const MINUTE = 60000
const isReading = (one) => one !== null && typeof one === 'object' && /^\d{4}-\d{2}-\d{2}$/.test(String(one.day)) && typeof one.at === 'string' && one.celestrak !== null && typeof one.celestrak === 'object'

/** How a try of CelesTrak is named in a reading: its HTTP status, or the two cases that have none of their own. */
export const statusWord = (status, notUpdated = false) => (notUpdated ? NOT_UPDATED : status === 0 ? NO_ANSWER : String(status))

/** The readings of an index as a list, oldest day first; what is not a reading is left out. */
export const readingsOf = (days) => (Array.isArray(days) ? days.filter(isReading) : []).sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))

/**
 * The readings after a run at `nowMs`. `elementsFetched`: the time of the last good elements file, or null;
 * `cloudsNewestMs`: the moment of the newest cloud hour published, or null; `statuses`: the words (statusWord)
 * of each try of CelesTrak this run made. The first run of a UTC day writes its reading: the day, the run's
 * time and the two ages in whole minutes at that run (null with nothing to be old). Every run adds its statuses
 * to its day's. `daysKept` (`data.job.daysKept`): the days of readings the index keeps, the week the kit's line
 * asks for and the day before it; a day that many days back or more is dropped.
 */
export function noteDay(days, { nowMs, elementsFetched, cloudsNewestMs, statuses, daysKept }) {
  const day = new Date(nowMs).toISOString().slice(0, 10)
  const minutes = (since) => (since === null || Number.isNaN(since) ? null : Math.max(0, Math.floor((nowMs - since) / MINUTE)))
  const list = readingsOf(days).map((one) => ({ ...one, celestrak: { ...one.celestrak } }))
  let today = list.find((one) => one.day === day)
  if (!today) {
    today = { day, at: new Date(nowMs).toISOString(), elementsMinutes: minutes(elementsFetched === null ? null : Date.parse(elementsFetched)), cloudsMinutes: minutes(cloudsNewestMs), celestrak: {} }
    list.push(today)
  }
  for (const word of statuses) today.celestrak[word] = (today.celestrak[word] ?? 0) + 1
  return list.filter((one) => Date.parse(day) - Date.parse(one.day) < daysKept * DAY)
}

/** A reading in words, for the run's own line and the helper's. */
export function dayWords(one) {
  const age = (minutes) => (minutes === null || minutes === undefined ? 'none in hand' : `${minutes} min old`)
  const seen = Object.entries(one.celestrak).sort(([a], [b]) => (a < b ? -1 : 1)).map(([word, count]) => `${word}: ${count}`)
  return `${one.day}: read ${one.at}, elements ${age(one.elementsMinutes)}, clouds ${age(one.cloudsMinutes)}; CelesTrak that day: ${seen.length === 0 ? 'not asked' : seen.join(', ')}`
}
