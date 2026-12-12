// The scheduled job: each task as fetch, check, convert, write (kit/spec/DATA.md, The scheduled job, The published
// files, Source down, and each source's own section). A file that fails its check is not published: the last good
// one stays and index.json says why. Each task is due by its own last try, read from index.json, never by the
// clock of the run's start. One try per source per run; no retry inside a run.
//
// Nothing here reads a clock, a network or the settings file by itself: the moment, the fetcher, the wait and the
// settings are passed in, so the tests run every task on files and on made-up answers.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { listLines } from '../src/data/families.js'
import { ELEMENTS_HEADER, foldEntry, foldedByPlace, isFoldEntry } from '../src/data/orbit.js'
import { tmpdir } from 'node:os'
import { bandOf, boxMean, cellsOf, cloudOf, grayOf, gridFault, nextBands, plainWarmth, pngOf, readGrid, referenceOf, webpOf } from './clouds.mjs'
import { dayWords, noteDay, statusWord } from './days.mjs'
import { halfSlot, slotMinutes } from './next.mjs'
import { numberOf } from './settings.mjs'
import { datedName, momentsIn } from '../src/data/pictures.js'
import { checkElements, foldList, foldedInto, makeCatalog, makeGroups, makeIssPath, newestEpoch, parseGcat } from './shapes.mjs'

// How a note of the source's own ports begins: a try with no answer keeps it by these words.
const PORTS_NOTE = 'the source lists'
// The checks the settings hold no key for.
// CATALOG_MIN_ROWS: kit/spec/DATA.md, The scheduled job, the table of tasks, the catalog row: "at least 10,000 rows".
export const CATALOG_MIN_ROWS = 10000
// PATH_MIN_STATES: the same table, the iss-path row: "at least 1,000 states". The kit's number.
export const PATH_MIN_STATES = 1000
// BODY_SHOWN: kit/spec/DATA.md, source 1, A 403 that is not a block: "The job's log prints the first 300
// characters of the body of any answer that is not 200". The kit's number.
export const BODY_SHOWN = 300
// The headers of GCAT's tables as measured (DATA.md, source 2).
export const ACTIVE_HEADER = 'JCAT Piece Name LaunchDate LState Owner OwnState UNState Manu ManuState LaunchMass DryMass Class Category TF MVR Perigee Apogee Inc GeoLong OpOrbit'.split(' ')
export const SATCAT_HEADER = 'JCAT Satcat Launch_Tag Piece Type Name PLName LDate Parent SDate Primary DDate Status Dest Owner State Manufacturer Bus Motor Mass MassFlag DryMass DryFlag TotMass TotFlag Length LFlag Diameter DFlag Span SpanFlag Shape ODate Perigee PF Apogee AF Inc IF OpOrbit OQUAL AltNames'.split(' ')
export const ORGS_HEADER = 'Code UCode StateCode Type Class TStart TStop ShortName Name Location Longitude Latitude Error Parent ShortEName EName UName'.split(' ')
// The big catalog cut to the craft in hand, and the owners' names: the job's own state under the published folder
// (it has no other store); the app never loads them.
export const SATCAT_STATE = 'state/gcat-satcat-rows.tsv'
export const ORGS_STATE = 'state/gcat-orgs.tsv'
// The folder of the long-wave mosaic in NOAA's bucket (DATA.md, source 5: "The long-wave folder GMGSI_LW only").
export const CLOUD_FOLDER = 'GMGSI_LW'
// The two places the job samples to say which end of the gray band is cloud (DATA.md, Clouds and pictures of the
// Earth, "Which end is cloud"): the Sahara near latitude 23, longitude 13, and the deep tropics near latitude 5
// north all the way round. Each as [[south, north], [west, east]]. The two middles are the kit's; the reach of
// two degrees each side (and all longitudes for the tropics) is the builder's own. MEASURED on the three hours
// of `data -- --clouds 3` (Dec 7, 2026): cloud 0 to 255 read 15.4, 22.8 and 27.6 in the desert box and 38.2, 38.6
// and 39.2 in the tropics box, the tropics cloudier in each.
// The clear-sky state's form is the settings' own: data.clouds.clearSky.bands (the bands of a day, in each of the
// state's two blocks), standingFrom and standingTo, leadOff (how much of the bands' lead is taken off the level,
// 0 to 1; clouds.mjs, referenceOf) and minHours (the hours of a day's worth of bands before a cell's own level is
// trusted: two days at each time of day; measured on Dec 3 to 5, 2026: with one day held the deep cloud of that
// day is in the level and is drawn thin).
export const DESERT_BOX = [[21, 25], [11, 15]]
export const TROPICS_BOX = [[3, 7], [-180, 180]]
// The tasks in the order they run.
export const TASKS = ['elements', 'catalog', 'groups', 'iss-path', 'onboard', 'goes', 'clouds']
// The published file each of these tasks is due by: its entry in index.json holds the task's last try.
const FILE_OF = { elements: 'elements.csv', catalog: 'catalog.json', groups: 'groups.json', 'iss-path': 'iss-path.json', onboard: 'onboard.json' }
export const NOT_BUILT = []

const MINUTE = 60000
const HOUR = 3600000
const DAY = 86400000
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const json = (value) => Buffer.from(`${JSON.stringify(value)}\n`)
const stampOf = (date) => `${date.toISOString().slice(0, 16).replace(/[-:]/g, '')}Z`
const stampTime = (stamp) => Date.parse(`${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:00Z`)

/** An index.json with nothing published. */
export const blankIndex = () => ({ made: null, files: {}, elementsCopies: [], cloudHours: [], clearSky: { hours: 0 }, goes: { west: [], east: [] }, notes: { counted403: 0, noAnswer: 0, firstOfRow: null, blockedRunner: null, elementsOld: null, ships: {}, fold: { own: {}, left: {} }, goes: {}, clouds: {} } })

/** The job's last line when the runner is blocked from the elements source, or null. */
export function blockedLine(index) {
  const blocked = index.notes?.blockedRunner
  if (!blocked) return null
  return `a blocked runner: ${blocked.tries} tries of the elements source in a row gave no file (${blocked.noAnswer} with no answer, ${blocked.counted403} counted HTTP 403) since ${blocked.since}; the elements task alone moves to the Vercel Cron function (kit/spec/DATA.md, A blocked runner)`
}

/** The time named in the body of a CelesTrak 403 ("... at 2026-03-26 08:10:22 UTC"), as milliseconds, or null. */
export function timeInBody(body) {
  const found = /(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?: ?UTC|Z)?/.exec(body)
  if (!found) return null
  const time = Date.parse(`${found[1]}T${found[2]}Z`)
  return Number.isNaN(time) ? null : time
}

/** The keep-alive: the line to add to keepalive.txt when the newest commit is older than the days given, else null. */
export const keepAliveLine = (newestCommitMs, nowMs, days) => (nowMs - newestCommitMs > days * DAY ? `kept alive ${new Date(nowMs).toISOString()}` : null)

/**
 * Runs the tasks that are due, once.
 * data: the `data` object of the settings. stations: catalog numbers. caller: the User-Agent line.
 * folder: the published folder, holding what was published last. now: a Date.
 * fetcher(url, headers): { status, bytes, error }; status 0 when there was no answer.
 * wait(ms): a pause between two calls of one source. only: task names, or null for all.
 * world: the `world` object of the settings (the cloud task reads world.clouds.clearSkyDays).
 * reader(file): the reader of a cloud file. cloudCount: how many of the newest cloud hours one run takes.
 * Returns { index, tasks: [{ task, ran, lines, wrote, refused }] } and leaves index.json written.
 */
export async function runJob({ data, world, caller, folder, now, fetcher, wait, log = () => {}, only = null, reader = readGrid, cloudCount = 1 }) {
  const nowMs = now.getTime()
  const nowIso = now.toISOString()
  const at = (name) => resolve(folder, ...name.split('/'))
  const have = (name) => existsSync(at(name))
  const read = (name) => readFileSync(at(name))
  const stations = Object.keys(data.onboard.stations).map(Number)

  let index = blankIndex()
  if (have('index.json')) index = { ...blankIndex(), ...JSON.parse(read('index.json').toString('utf8')) }
  // An index written before no-answer tries were counted: a last try with no answer is the first of its row.
  const uncounted = index.notes?.noAnswer === undefined && index.files['elements.csv']?.status === 0
  index.notes = { ...blankIndex().notes, ...(index.notes ?? {}) }
  if (uncounted) { index.notes.noAnswer = 1; index.notes.firstOfRow = index.files['elements.csv'].tried }

  // The tries of CelesTrak this run makes, and those of them that only said "not updated yet".
  const celestrakHost = new URL(data.celestrak.url).host
  const celestrakTries = []
  const notUpdated = new Set()

  const entry = (name) => index.files[name]
  const due = (name, gapMs) => !entry(name)?.tried || nowMs - Date.parse(entry(name).tried) >= gapMs
  const nextTry = (name, gapMs) => new Date(Date.parse(entry(name).tried) + gapMs).toISOString()
  // A rule of "every N hours" or "every N days" is a beat of the schedule's slots: its gap less half a slot, so
  // the seconds a run begins into its slot never push a task one slot on. The elements task's gap is its source's
  // own floor and is given whole.
  const beat = (gapMs) => gapMs - halfSlot(slotMinutes(data.job.cron))
  const put = (name, bytes, { sourceTime = null, status = 200 } = {}) => {
    mkdirSync(dirname(at(name)), { recursive: true })
    writeFileSync(at(name), bytes)
    index.files[name] = { bytes: bytes.length, sha256: sha256(bytes), fetched: nowIso, tried: nowIso, sourceTime, status, why: null }
  }
  // The last good file stays; only the try, its status and the reason change.
  const refuse = (name, status, why) => {
    const last = entry(name) ?? { bytes: null, sha256: null, fetched: null, sourceTime: null }
    index.files[name] = { bytes: last.bytes, sha256: last.sha256, fetched: last.fetched, tried: nowIso, sourceTime: last.sourceTime, status, why }
  }
  // A task that could not start called no source: that is not a try, so it is due again on the next run.
  const waitFor = (name, why) => {
    const last = entry(name) ?? { bytes: null, sha256: null, fetched: null, tried: null, sourceTime: null, status: null }
    index.files[name] = { ...last, why }
  }
  // The status of the last answer a source gave each task in this run: a task with one has tried its source.
  const answered = new Map()
  const call = async (url, report, method = 'GET') => {
    const answer = await fetcher(url, { 'User-Agent': caller, 'Accept-Encoding': 'gzip, br' }, method)
    if (!answer.kept) answered.set(report.task, answer.status)
    // Every answer of CelesTrak's own host is one of the day's statuses (days.mjs); a copy kept on this machine is no try.
    if (!answer.kept && new URL(url).host === celestrakHost) celestrakTries.push(answer)
    const line = answer.kept ? `the copy kept on this machine, ${answer.bytes.length.toLocaleString('en-US')} bytes, no source called` : answer.status === 0 ? `no answer (${answer.error ?? 'unknown'})` : `HTTP ${answer.status}, ${answer.bytes.length.toLocaleString('en-US')} bytes`
    report.lines.push(`${method === 'GET' ? '' : `${method} `}${url} : ${line}`)
    if (answer.status !== 200 && answer.bytes.length > 0) report.lines.push(`body: ${answer.bytes.toString('latin1').slice(0, BODY_SHOWN).replace(/\s+/g, ' ')}`)
    return answer
  }
  const whyNot = (answer) => (answer.status === 0 ? `no answer: ${answer.error ?? 'unknown'}` : `HTTP ${answer.status}`)
  const elementsInHand = () => (have('elements.csv') ? checkElements(read('elements.csv').toString('latin1'), data.celestrak.minRows, stations[0]) : null)
  // The rows folded into each station (DATA.md, What each satellite is, Folding; Planner's ruling, Dec 8, 2026): the
  // list is published in the index (`folded`), and a row the last publication folded stays folded while its own
  // row is unchanged, so a ship whose row lags an update behind its station's is still a ship of it. Made from the
  // rows in hand and the list before; with the same rows it gives the same list again.
  const foldsOf = (elements) => {
    const last = index.folded ?? null
    index.folded = foldList(elements, stations, data.fold, last)
    noteLeft(elements, last, index.folded)
    return index.folded
  }
  // A row that leaves the fold while its station's own row stands (Planner's ruling, Dec 8, 2026: it leaves for
  // that publication, and the case is to be seen): `notes.fold.left` keeps, by station, each such row's catalog
  // number, the run that saw it leave and, once it is folded again, the run that saw that. One that is still out
  // when the station's row changes has an orbit of its own and is no case any more; one that folded again is
  // kept data.keepHours. `notes.fold.own` is each station's own row as last published, to tell that it stood.
  // A row that is gone from the file has not left the fold: it is not counted. The same rows give the same note.
  const noteLeft = (elements, last, list) => {
    const note = index.notes.fold = { own: { ...(index.notes.fold?.own ?? {}) }, left: { ...(index.notes.fold?.left ?? {}) } }
    for (const number of stations) {
      const key = String(number)
      const station = elements.find((row) => row.NORAD_CAT_ID === number)
      if (!station) continue
      const stood = isFoldEntry(station, note.own[key])
      const folded = new Set((list[key] ?? []).map((entry) => entry[0]))
      let left = Array.isArray(note.left[key]) ? note.left[key] : []
      if (stood) {
        for (const [row] of Array.isArray(last?.[key]) ? last[key] : []) {
          if (!folded.has(row) && elements.some((one) => one.NORAD_CAT_ID === row) && !left.some((one) => one.row === row && one.back === null)) left = [...left, { row, left: nowIso, back: null }]
        }
      }
      left = left.map((one) => (one.back === null && folded.has(one.row) ? { ...one, back: nowIso } : one))
      if (!stood) left = left.filter((one) => one.back !== null)
      left = left.filter((one) => one.back === null || nowMs - Date.parse(one.back) <= data.keepHours * HOUR)
      if (left.length > 0) note.left[key] = left
      else delete note.left[key]
      note.own[key] = foldEntry(station)
    }
  }
  // In words: how many rows each station holds, which of them are there by place (a docked ship the source gives a
  // row of its own, with its greatest distance when it folded) and which only the list keeps there.
  const foldWords = (elements, list) => stations.map((number) => {
    const station = elements.find((row) => row.NORAD_CAT_ID === number)
    const entries = list[String(number)] ?? []
    const lag = station ? entries.filter((entry) => !foldedInto(elements, station, data.fold).some((row) => row.NORAD_CAT_ID === entry[0])).map((entry) => entry[0]) : []
    const left = index.notes.fold?.left?.[String(number)] ?? []
    const out = left.filter((one) => one.back === null).map((one) => one.row)
    const back = left.filter((one) => one.back === nowIso).map((one) => one.row)
    const rowsOf = (count) => `${count} row${count === 1 ? '' : 's'}`
    const near = foldedByPlace(entries)
    return `${number}: ${entries.length} rows${near.length > 0 ? `, ${near.length} of them by place, within data.fold.nearMeters (${data.fold.nearMeters} m) of the station's row over a lap (${near.map((entry) => `${entry[0]} at ${entry[entry.length - 1]} m`).join(', ')})` : ''}${lag.length > 0 ? `, ${lag.length} of them by the last list alone, their own rows unchanged (${lag.join(', ')})` : ''}${out.length > 0 ? `, ${rowsOf(out.length)} out of the fold that left while the station's row stood (${out.join(', ')})` : ''}${back.length > 0 ? `, ${rowsOf(back.length)} that left so folded again in this run (${back.join(', ')})` : ''}`
  }).join('; ')
  const catalogInHand = () => (have('catalog.json') ? JSON.parse(read('catalog.json').toString('utf8')) : { made: null, owners: {}, rows: [] })

  // No good elements file for data.keepHours hours (DATA.md, source 1: "If the job has had no 200 from CelesTrak
  // for `data.keepHours` hours ... the status says so"): noted with the try that first found it, and kept until a
  // good file lands. The reading of the site prints it while it lasts.
  const noteOldElements = (report) => {
    const lastGood = entry('elements.csv')?.fetched ?? null
    if (lastGood === null || nowMs - Date.parse(lastGood) < data.keepHours * HOUR) return
    index.notes.elementsOld = { lastGood, since: index.notes.elementsOld?.since ?? nowIso }
    report.lines.push(`no good elements file since ${lastGood}, over ${data.keepHours} hours (data.keepHours): noted since ${index.notes.elementsOld.since}`)
  }

  const tasks = {
    async elements(report) {
      const name = 'elements.csv'
      const gap = data.celestrak.minGapMinutes * MINUTE
      if (!due(name, gap)) return report.skip(`not due until ${nextTry(name, gap)}`)
      const lastGood = entry(name)?.fetched ?? null
      const answer = await call(data.celestrak.url, report)
      if (answer.status !== 200) {
        // A 403 that names the job's own last download only says the source has not updated since (source 1).
        const named = answer.status === 403 ? timeInBody(answer.bytes.toString('latin1')) : null
        const own = named !== null && lastGood !== null && Math.abs(named - Date.parse(lastGood)) <= data.celestrak.sameDownloadSeconds * 1000
        if (own) { notUpdated.add(answer); refuse(name, 403, 'not updated yet'); noteOldElements(report); return report.refuse('not updated yet: the source names our own last download; not counted') }
        // A counted 403 and a try with no answer at all are one row: data.celestrak.blockedAfter of them (DATA.md,
        // The scheduled job, A blocked runner), of either kind, with no
        // good file between, is the blocked-runner case. Any other answer is the source speaking: it is not counted.
        const counts = answer.status === 403 || answer.status === 0
        if (answer.status === 403) index.notes.counted403 += 1
        if (answer.status === 0) index.notes.noAnswer += 1
        const row = index.notes.counted403 + index.notes.noAnswer
        if (counts && row === 1) index.notes.firstOfRow = nowIso
        index.notes.blockedRunner = row >= numberOf(data, 'celestrak.blockedAfter') ? { tries: row, noAnswer: index.notes.noAnswer, counted403: index.notes.counted403, since: index.notes.firstOfRow } : null
        const why = counts ? `${whyNot(answer)}, counted, ${row} in a row` : whyNot(answer)
        refuse(name, answer.status, why)
        noteOldElements(report)
        if (index.notes.blockedRunner) report.lines.push(blockedLine(index))
        return report.refuse(why)
      }
      index.notes.counted403 = 0
      index.notes.noAnswer = 0
      index.notes.firstOfRow = null
      index.notes.blockedRunner = null
      let rows
      try { rows = checkElements(answer.bytes.toString('latin1'), data.celestrak.minRows, stations[0]) } catch (error) {
        refuse(name, 200, error.message)
        noteOldElements(report)
        return report.refuse(error.message)
      }
      index.notes.elementsOld = null
      put(name, answer.bytes, { sourceTime: newestEpoch(rows) })
      report.wrote.push(name)
      // An older copy for Replay each copyEveryHours, kept keepHours.
      const copies = [...index.elementsCopies].sort()
      const newest = copies.at(-1)
      if (!newest || nowMs - stampTime(newest) >= data.elements.copyEveryHours * HOUR) {
        const stamp = stampOf(now)
        const copy = `elements/${stamp}.csv`
        mkdirSync(dirname(at(copy)), { recursive: true })
        writeFileSync(at(copy), answer.bytes)
        copies.push(stamp)
        report.wrote.push(copy)
      }
      index.elementsCopies = copies.filter((stamp) => {
        const keep = nowMs - stampTime(stamp) <= data.keepHours * HOUR
        if (!keep) rmSync(at(`elements/${stamp}.csv`), { force: true })
        return keep
      })
      report.lines.push(`${rows.length.toLocaleString('en-US')} satellites, every row loads; newest elements ${entry(name).sourceTime}; ${index.elementsCopies.length} older cop${index.elementsCopies.length === 1 ? 'y' : 'ies'} kept`)
      report.lines.push(`folded into the stations: ${foldWords(rows, foldsOf(rows))}`)
    },

    async catalog(report) {
      const name = 'catalog.json'
      const gap = beat(data.gcat.everyHours * HOUR)
      if (!due(name, gap)) return report.skip(`not due until ${nextTry(name, gap)}`)
      const elements = elementsInHand()
      if (!elements) { waitFor(name, 'waits: no elements in hand to join the facts to; no source called'); return report.skip('waits: no elements in hand to join the facts to; no source called') }
      const answer = await call(data.gcat.url, report)
      if (answer.status !== 200) { refuse(name, answer.status, whyNot(answer)); return report.refuse(whyNot(answer)) }
      const active = parseGcat(answer.bytes.toString('utf8'))
      const fault = active.header.join(' ') !== ACTIVE_HEADER.join(' ') ? "the facts file's header is not its source's"
        : active.rows.length < CATALOG_MIN_ROWS ? `the facts file holds ${active.rows.length} rows, under ${CATALOG_MIN_ROWS}`
          : !active.rows.some((row) => row.JCAT === `S${String(stations[0]).padStart(5, '0')}`) ? `the facts file has no row S${stations[0]}` : null
      if (fault) { refuse(name, 200, fault); return report.refuse(fault) }

      // The big files, once every satcatEveryDays days: cut to the craft in hand and kept as the job's state.
      const bigGap = beat(data.gcat.satcatEveryDays * DAY)
      if (due(SATCAT_STATE, bigGap) || !have(SATCAT_STATE) || !have(ORGS_STATE)) {
        const wanted = new Set(elements.map((row) => row.NORAD_CAT_ID))
        const kept = []
        let head = null
        let bigFault = null
        let status = 200
        for (const url of [data.gcat.satcatUrl, data.gcat.satcat100kUrl]) {
          const big = await call(url, report)
          if (big.status !== 200) { bigFault = whyNot(big); status = big.status; break }
          const lines = big.bytes.toString('utf8').split(/\r?\n/)
          const names = lines[0].replace(/^#/, '').split('\t').map((cell) => cell.trim())
          if (names.join(' ') !== SATCAT_HEADER.join(' ')) { bigFault = "the big catalog's header is not its source's"; break }
          const column = names.indexOf('Satcat')
          if (head === null) head = lines.slice(0, 2).filter((line) => line.startsWith('#'))
          for (const line of lines) {
            if (line === '' || line.startsWith('#')) continue
            const number = (line.split('\t')[column] ?? '').trim()
            if (/^\d+$/.test(number) && wanted.has(Number(number))) kept.push(line)
          }
        }
        if (!bigFault && kept.length < CATALOG_MIN_ROWS) bigFault = `the big catalog gives ${kept.length} rows for the craft in hand, under ${CATALOG_MIN_ROWS}`
        if (bigFault) { refuse(SATCAT_STATE, status, bigFault); report.lines.push(`the big catalog is not replaced: ${bigFault}`) }
        else { put(SATCAT_STATE, Buffer.from(`${[...head, ...kept].join('\n')}\n`), { sourceTime: parseGcat(head.join('\n')).updated }); report.wrote.push(SATCAT_STATE) }
        const orgsAnswer = await call(data.gcat.orgsUrl, report)
        const orgsFault = orgsAnswer.status !== 200 ? whyNot(orgsAnswer) : parseGcat(orgsAnswer.bytes.toString('utf8')).header.join(' ') !== ORGS_HEADER.join(' ') ? "the owners' file's header is not its source's" : null
        if (orgsFault) { refuse(ORGS_STATE, orgsAnswer.status, orgsFault); report.lines.push(`the owners' names are not replaced: ${orgsFault}`) }
        else { put(ORGS_STATE, orgsAnswer.bytes, { sourceTime: parseGcat(orgsAnswer.bytes.toString('utf8')).updated }); report.wrote.push(ORGS_STATE) }
      }
      const none = { header: [], updated: null, rows: [] }
      const satcat = have(SATCAT_STATE) ? parseGcat(read(SATCAT_STATE).toString('utf8')) : none
      const orgs = have(ORGS_STATE) ? parseGcat(read(ORGS_STATE).toString('utf8')) : none
      const groups = have('groups.json') ? JSON.parse(read('groups.json').toString('utf8')) : null
      // The gps list as familyOf asks it (src/data/families.js): a Set of catalog numbers, or null for the name rule.
      const gps = groups && !groups.derived.includes('gps') ? new Set(groups.gps) : null
      const { catalog, counts } = makeCatalog({ elements, active, satcat, orgs, gps, made: nowIso })
      put(name, json(catalog), { sourceTime: active.updated })
      report.wrote.push(name)
      report.lines.push(`facts for ${catalog.rows.length.toLocaleString('en-US')} (active list ${counts.inActive.toLocaleString('en-US')}, big catalog ${counts.inSatcat.toLocaleString('en-US')}, with a bus ${counts.withBus.toLocaleString('en-US')}, no row ${counts.noRow}); the source's time ${active.updated}`)
    },

    async groups(report) {
      const name = 'groups.json'
      const gap = beat(data.celestrak.groupsEveryDays * DAY)
      if (!due(name, gap)) return report.skip(`not due until ${nextTry(name, gap)}`)
      const elements = elementsInHand()
      if (!elements) { waitFor(name, 'waits: no elements in hand to check the lists against; no source called'); return report.skip('waits: no elements in hand to check the lists against; no source called') }
      const lists = {}
      let status = 200
      let why = null
      for (const [i, group] of data.celestrak.groups.entries()) {
        if (i > 0) await wait(data.celestrak.gapSeconds * 1000)
        const answer = await call(data.celestrak.url.replace(/GROUP=[^&]+/, `GROUP=${group}`), report)
        // Any answer but 200 stops the asking for this run (source 1); the lists not fetched are derived.
        if (answer.status !== 200) { status = answer.status; why = `${whyNot(answer)} at the list ${group}; the lists not fetched are derived`; break }
        const text = answer.bytes.toString('latin1')
        const rows = text.split(/\r?\n/)[0] === ELEMENTS_HEADER ? text.split(/\r?\n/).slice(1).filter((line) => line !== '') : []
        const column = ELEMENTS_HEADER.split(',').indexOf('NORAD_CAT_ID')
        // 'gps-ops' is published as gps.
        lists[group.split('-')[0]] = rows.map((line) => Number(line.split(',')[column])).filter((number) => Number.isInteger(number) && number > 0)
      }
      const catalog = catalogInHand()
      const made = makeGroups({ elements, catalog, stations, lists, made: nowIso })
      put(name, json(made), { sourceTime: entry('elements.csv')?.sourceTime ?? null, status })
      index.files[name].why = why
      report.wrote.push(name)
      report.lines.push(`stations ${made.stations.length}, gps ${made.gps.length}, weather ${made.weather.length}, geo ${made.geo.length}, visual ${made.visual.length}; derived: ${made.derived.join(', ') || 'none'}`)
      // A fetched list far from its derived rule is said, so a short list is seen (families.js, listLines).
      const category = new Map(catalog.rows.map((row) => [row[0], row[5]]))
      for (const line of listLines(made, elements, catalog.rows.length > 0 ? (number) => category.get(number) : null, numberOf(data, 'celestrak.listDifferShare'))) report.lines.push(line)
    },

    async 'iss-path'(report) {
      const name = 'iss-path.json'
      const gap = beat(data.issPath.everyHours * HOUR)
      if (!due(name, gap)) return report.skip(`not due until ${nextTry(name, gap)}`)
      const answer = await call(data.issPath.url, report)
      if (answer.status !== 200) { refuse(name, answer.status, whyNot(answer)); return report.refuse(whyNot(answer)) }
      let path
      try { path = makeIssPath(answer.bytes.toString('utf8'), PATH_MIN_STATES) } catch (error) {
        refuse(name, 200, error.message)
        return report.refuse(error.message)
      }
      put(name, json(path), { sourceTime: path.created })
      report.wrote.push(name)
      report.lines.push(`${path.states.length.toLocaleString('en-US')} states in TEME, ${path.start} to ${path.stop}; made ${path.created}`)
    },

    async onboard(report) {
      const name = 'onboard.json'
      const gap = beat(data.onboard.everyHours * HOUR)
      if (!due(name, gap)) return report.skip(`not due until ${nextTry(name, gap)}`)
      const last = have(name) ? JSON.parse(read(name).toString('utf8')) : { fetched: null, stations: {} }
      const elements = elementsInHand()
      const out = { fetched: last.fetched ?? null, stations: {} }
      const faults = []
      let status = 200
      let calls = 0
      for (const [number, id] of Object.entries(data.onboard.stations)) {
        const station = elements?.find((row) => row.NORAD_CAT_ID === Number(number))
        const prefixes = data.onboard.modules[number] ?? []
        const byElements = station ? foldedInto(elements, station, data.fold, foldsOf(elements)[number]).filter((row) => !prefixes.some((prefix) => row.OBJECT_NAME.startsWith(prefix))).length : null
        const kept = last.stations?.[number] ?? { fetched: null, people: null, ships: null }
        out.stations[number] = { fetched: kept.fetched ?? null, people: kept.people ?? null, ships: kept.ships ?? null, shipsByElements: byElements }
        // The note of a difference (DATA.md, On board: "the job notes the difference in `index.json`") is of the
        // file as it is published: its `since` is the run that first found it and stays while it lasts.
        const note = (notes) => {
          if (notes.length > 0) index.notes.ships[number] = { since: index.notes.ships[number]?.since ?? nowIso, what: notes.join('; ') }
          else delete index.notes.ships[number]
        }
        // With no good answer the count kept from the last one is set against the rows of this run, so a
        // difference that begins or ends between two good answers is noted all the same. What the last good
        // answer said of the source's own ports stands.
        const noAnswer = (fault) => {
          faults.push(`${number}: ${fault}`)
          const ports = (index.notes.ships[number]?.what ?? '').split('; ').filter((part) => part.startsWith(PORTS_NOTE))
          const counts = Number.isInteger(kept.ships) && byElements !== null && byElements !== kept.ships ? [`the source counted ${kept.ships} ships when last fetched (${kept.fetched}), the element rows now ${byElements}`] : []
          note([...ports, ...counts])
          if (counts.length > 0) report.lines.push(`${number}: ${counts[0]}`)
        }
        if (calls >= data.onboard.maxCalls) { noAnswer(`not asked, ${data.onboard.maxCalls} calls a run`); continue }
        calls += 1
        const answer = await call(data.onboard.url.replace('{id}', String(id)), report)
        if (answer.status !== 200) { status = answer.status; noAnswer(whyNot(answer)); continue }
        let body
        try { body = JSON.parse(answer.bytes.toString('utf8')) } catch { body = null }
        const whole = (value) => Number.isInteger(value) && value >= 0
        if (!body || !whole(body.onboard_crew) || !whole(body.docked_vehicles)) { noAnswer('the two numbers are not whole numbers of 0 or more'); continue }
        // Only the two numbers are kept: no name of a person goes into a published file.
        out.stations[number] = { fetched: nowIso, people: body.onboard_crew, ships: body.docked_vehicles, shipsByElements: byElements }
        const docked = Array.isArray(body.docking_location) ? body.docking_location.filter((port) => port && port.currently_docked).length : null
        const notes = []
        if (docked !== null && docked !== body.docked_vehicles) notes.push(`${PORTS_NOTE} ${docked} ships at its ports and counts ${body.docked_vehicles}`)
        if (byElements !== null && byElements !== body.docked_vehicles) notes.push(`the source counts ${body.docked_vehicles} ships, the element rows ${byElements}`)
        note(notes)
        report.lines.push(`${number}: ${body.onboard_crew} people, ${body.docked_vehicles} ships; by the element rows ${byElements ?? 'unknown'}${notes.length > 0 ? `; ${notes.join('; ')}` : ''}`)
      }
      const good = Object.values(out.stations).map((station) => station.fetched).filter(Boolean).sort()
      out.fetched = good.at(-1) ?? null
      const anyNew = good.includes(nowIso)
      const why = faults.length > 0 ? faults.join('; ') : null
      if (!anyNew && !have(name)) { refuse(name, status, why); return report.refuse(why) }
      // A station that fails keeps its last good numbers; the file's own `fetched` stays that of its newest good answer.
      const fetchedBefore = entry(name)?.fetched ?? null
      put(name, json(out), { status })
      if (!anyNew) index.files[name].fetched = fetchedBefore
      index.files[name].why = why
      report.wrote.push(name)
      if (why) report.lines.push(`kept the last good numbers: ${why}`)
    },

    // The time stamps of each GOES satellite's own pictures; no file is published, the browser loads the pictures.
    async goes(report) {
      let anyNew = false
      for (const side of ['west', 'east']) {
        const { folder } = data.itsView[side]
        const size = data.itsView.stillSize
        const address = (name) => data.itsView.url.replace('{folder}', folder).replace('{name}', name)
        const state = { listed: null, ...(index.notes.goes[side] ?? {}) }
        const had = (index.goes?.[side] ?? []).map(stampTime).sort((a, b) => a - b)
        const newest = had.at(-1)
        let found = []
        let status = null
        let why = null
        // How the walk by HEAD ended, in words: its last answer is no failure where it is the next picture's.
        let end = null
        if (newest === undefined || !state.listed || nowMs - Date.parse(state.listed) >= numberOf(data, 'itsView.listEveryMinutes') * MINUTE) {
          const answer = await call(address(''), report)
          status = answer.status
          if (answer.status === 200) { found = momentsIn(answer.bytes.toString('latin1'), folder, size); state.listed = nowIso } else why = `the folder's list: ${whyNot(answer)}`
          if (answer.status === 200 && found.length === 0) why = `the folder's list names no picture of ${size}`
        } else {
          const steps = numberOf(data, 'itsView.maxHeads')
          for (let step = 1; step <= steps; step += 1) {
            const moment = newest + step * numberOf(data, 'itsView.stepMinutes') * MINUTE
            const stamp = stampOf(new Date(moment))
            if (moment > nowMs) {
              if (status !== null) end = `the walk's end: ${stamp} lies after this run's moment`
              break
            }
            const answer = await call(address(datedName(moment, folder, size)), report, 'HEAD')
            status = answer.status
            if (answer.status !== 200) {
              end = answer.status === 404 ? `the walk's end: ${stamp} is not published yet (HTTP 404)` : `the walk stopped at ${stamp}: ${whyNot(answer)}`
              break
            }
            found.push(moment)
            if (step === steps) end = `the walk took every step one run may, to ${stamp}`
          }
        }
        const all = [...new Set([...had, ...found])].sort((a, b) => a - b)
        // New: a time stamp inside the hours kept that the list did not hold (the folder's list names days of
        // older pictures, which are not counted).
        const kept = all.filter((moment) => all.at(-1) - moment <= numberOf(data, 'itsView.keepHours') * HOUR)
        const fresh = kept.filter((moment) => !had.includes(moment)).length
        // At least one new time stamp, else the list stays as it was.
        if (fresh > 0) {
          anyNew = true
          index.goes[side] = kept.map((moment) => stampOf(new Date(moment)))
        }
        if (fresh === 0 && why === null) why = 'no new time stamp; the list stays'
        // A run that asked nothing keeps the note of the last try, its end with it; the folder's list has no walk.
        index.notes.goes[side] = { listed: state.listed, tried: status === null ? state.tried ?? null : nowIso, status: status ?? state.status ?? null, why: fresh > 0 ? null : why, end: status === null ? state.end ?? null : end }
        report.lines.push(`${side} (${folder}): ${fresh} new time stamp${fresh === 1 ? '' : 's'}; ${index.goes[side].length} kept, newest ${index.goes[side].at(-1) ?? 'none'}${fresh > 0 ? '' : `; ${why}`}`)
      }
      if (!anyNew) report.refuse('no new time stamp from either satellite; the lists stay')
    },
    // The world's clouds: the newest hours of NOAA's long-wave mosaic that are not yet published, each as one
    // gray picture, with the clear-sky reference kept in the state file (DATA.md, Clouds and pictures of the Earth).
    async clouds(report) {
      const c = data.clouds
      const days = world.clouds.clearSkyDays
      const fade = numberOf(data, 'clouds.fadeDegrees')
      const kept = index.notes.clouds ?? {}
      const state = { tried: kept.tried ?? null, status: kept.status ?? null, why: kept.why ?? null, blockDay: kept.blockDay ?? null, bandHours: kept.bandHours ?? [], kind: kept.kind ?? null }
      const hourTime = (stamp) => Date.parse(`${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(9, 11)}:00:00Z`)
      const newest = [...index.cloudHours].sort().at(-1)
      // The hour after the newest published one has not begun: nothing new can be in the bucket.
      if (newest && nowMs - hourTime(newest) < HOUR) return report.skip(`not due until ${new Date(hourTime(newest) + HOUR).toISOString()}: the hour after ${newest} has not begun`)
      const end = (status, why) => { index.notes.clouds = { ...state, tried: nowIso, status, why } }
      const found = []
      // An hour that has not begun is not taken (a run made for an older moment sees later hours in the list).
      const usable = ({ stamp }) => hourTime(stamp) <= nowMs && !index.cloudHours.includes(stamp) && (!newest || hourTime(stamp) > hourTime(newest))
      // Today's list, then a day further back while the lists read hold fewer hours than are wanted.
      for (let back = 0; back <= Math.ceil(cloudCount / 24); back += 1) {
        if (back >= 1 && new Set(found.filter(({ stamp }) => hourTime(stamp) <= nowMs).map(({ stamp }) => stamp)).size >= cloudCount) break
        const day = new Date(nowMs - back * DAY).toISOString().slice(0, 10).split('-').join('/')
        const list = await call(`${c.bucket}?list-type=2&prefix=${CLOUD_FOLDER}/${day}/`, report)
        if (list.status !== 200) { end(list.status, `the bucket's list: ${whyNot(list)}`); return report.refuse(`the bucket's list: ${whyNot(list)}`) }
        for (const [, key, y, m, d, h] of list.bytes.toString('utf8').matchAll(/<Key>([^<]*_s(\d{4})(\d{2})(\d{2})(\d{2})\d*_e\d+_c\d+\.nc)<\/Key>/g)) found.push({ key, stamp: `${y}${m}${d}T${h}Z` })
      }
      // Two files of one hour are in the bucket now and then (2026-12-03 06Z held two): the one listed last is taken.
      const one = new Map(found.filter(usable).map((file) => [file.stamp, file]))
      const fresh = [...one.values()].sort((a, b) => hourTime(a.stamp) - hourTime(b.stamp)).slice(-cloudCount)
      if (fresh.length === 0) { end(200, 'no new hour in the bucket'); report.lines.push(`no new hour in the bucket; the newest published is ${newest ?? 'none'}`); return }
      let status = 200
      let why = null
      for (const { key, stamp } of fresh) {
        const answer = await call(`${c.bucket}${key}`, report)
        status = answer.status
        if (answer.status !== 200) { why = `${stamp}: ${whyNot(answer)}`; break }
        const temp = resolve(tmpdir(), `cloud-hour-${stamp}-${process.pid}.nc`)
        let grid = null
        try { writeFileSync(temp, answer.bytes); grid = await reader(temp) } catch (error) { why = `${stamp}: the file cannot be read: ${error.message}` } finally { rmSync(temp, { force: true }) }
        if (grid) { const fault = gridFault(grid); if (fault) why = `${stamp}: ${fault}` }
        if (why) break
        const cw = c.clearSky.width
        const ch = c.clearSky.height
        // invert false: 255 of the source is the coldest cloud top (measured on the first file).
        const warmth = plainWarmth(grid, c.width, c.height, !c.invert)
        const cells = cellsOf(warmth, c.width, c.height, cw, ch)
        // The state: two blocks of data.clouds.clearSky.bands bands (clouds.mjs, nextBands). A file of another size is the
        // state of an older form, and one that is missing or unreadable is no state: the bands start from the hour.
        const count = numberOf(data, 'clouds.clearSky.bands')
        const day = new Date(hourTime(stamp)).toISOString().slice(0, 10)
        let bands = null
        // Why a state file in hand is not used, said in the run's lines; null where it is used or there is none.
        let unread = null
        if (have(c.clearSky.file)) {
          if (!state.blockDay) unread = 'the index names no block day for it'
          else {
            try {
              const held = await grayOf(read(c.clearSky.file))
              if (held.width === cw && held.height === ch * count * 2) bands = held.gray
              else unread = `it is ${held.width} by ${held.height}, and this form's is ${cw} by ${ch * count * 2}`
            } catch (error) { unread = `it cannot be read (${error.message})` }
          }
        }
        const daysOn = bands ? Math.round((Date.parse(day) - Date.parse(state.blockDay)) / DAY) : 0
        if (daysOn < 0) { bands = null; unread = `its block day ${state.blockDay} is after this hour` }
        if (unread) report.lines.push(`${stamp}: the state file ${c.clearSky.file} in hand is not used: ${unread}; the bands start again from this hour`)
        const anew = bands === null
        // A block is world.clouds.clearSkyDays days: at its end the present block becomes the one before.
        const blocksOn = bands ? Math.floor(daysOn / days) : 0
        const before = bands && state.bandHours.length === count * 2 ? state.bandHours : []
        const bandHours = Array.from({ length: count * 2 }, (_, band) => (blocksOn === 0 ? before[band] ?? 0 : blocksOn === 1 && band >= count ? before[band - count] ?? 0 : 0))
        const hourOfDay = new Date(hourTime(stamp)).getUTCHours()
        const band = bandOf(hourOfDay, count)
        bandHours[band] += 1
        bands = nextBands(bands, cells, count, band, blocksOn)
        const hours = bandHours.reduce((sum, value) => sum + value, 0)
        const { reference, own, standing } = referenceOf(bands, cells, cw, ch, { count, hourOfDay, bandHours, minHours: numberOf(data, 'clouds.clearSky.minHours'), rowShare: c.clearSky.rowShare, standingFrom: numberOf(data, 'clouds.clearSky.standingFrom'), standingTo: numberOf(data, 'clouds.clearSky.standingTo'), leadOff: numberOf(data, 'clouds.clearSky.leadOff') })
        const cloud = cloudOf(warmth, c.width, c.height, reference, cw, ch, grid, fade)
        const name = `clouds/${stamp}.webp`
        const picture = await webpOf(cloud, c.width, c.height, c.quality)
        mkdirSync(dirname(at(name)), { recursive: true })
        writeFileSync(at(name), picture)
        put(c.clearSky.file, await pngOf(bands, cw, ch * count * 2), { sourceTime: new Date(hourTime(stamp)).toISOString() })
        state.blockDay = anew ? day : new Date(Date.parse(state.blockDay) + blocksOn * days * DAY).toISOString().slice(0, 10)
        state.bandHours = bandHours
        state.kind = own ? 'own' : 'first-day'
        index.cloudHours = [...index.cloudHours, stamp].sort()
        index.clearSky = { hours }
        report.wrote.push(name)
        if (!report.wrote.includes(c.clearSky.file)) report.wrote.push(c.clearSky.file)
        const sourceGray = (box) => { const value = boxMean(warmth, c.width, c.height, box[0], box[1], true); return value === null ? 'none' : (c.invert ? value : 255 - value).toFixed(1) }
        report.lines.push(`${stamp}: ${name} ${picture.length.toLocaleString('en-US')} bytes, sha256 ${sha256(picture)}; the reference holds ${hours} hour${hours === 1 ? '' : 's'}: ${own ? `each cell's own at this time of day, ${standing.toLocaleString('en-US')} cells of standing cloud moved toward their row's level` : 'the first-day kind'}`)
        report.lines.push(`${stamp}: the source's gray, desert ${sourceGray(DESERT_BOX)}, tropics ${sourceGray(TROPICS_BOX)}; cloud 0 to 255, desert ${(boxMean(cloud, c.width, c.height, DESERT_BOX[0], DESERT_BOX[1]) ?? 0).toFixed(1)}, tropics ${(boxMean(cloud, c.width, c.height, TROPICS_BOX[0], TROPICS_BOX[1]) ?? 0).toFixed(1)}`)
      }
      // Kept data.keepHours back from the newest; older pictures are dropped.
      const last = index.cloudHours.at(-1)
      for (const stamp of index.cloudHours.filter((old) => hourTime(last) - hourTime(old) > data.keepHours * HOUR)) rmSync(at(`clouds/${stamp}.webp`), { force: true })
      if (last) index.cloudHours = index.cloudHours.filter((old) => hourTime(last) - hourTime(old) <= data.keepHours * HOUR)
      end(status, why)
      if (why) report.refuse(why)
    },
  }

  const reports = []
  for (const task of TASKS) {
    if (only && !only.includes(task)) continue
    const report = { task, ran: true, lines: [], wrote: [], refused: null }
    report.skip = (line) => { report.ran = false; report.lines.push(line) }
    report.refuse = (why) => { report.refused = why }
    try { await tasks[task](report) } catch (error) {
      // A task that breaks publishes nothing of its own and does not stop the others.
      report.refused = `the task broke: ${error.message}`
      // A task that broke after a source answered it has tried that source: the try is written like any refusal's,
      // so the task waits its gap and the source is not asked again by every run until the task is mended.
      const name = FILE_OF[task]
      if (name && answered.has(task) && entry(name)?.tried !== nowIso) refuse(name, answered.get(task), report.refused)
    }
    delete report.skip
    delete report.refuse
    for (const line of report.lines) log(`${task}: ${line}`)
    if (report.wrote.length > 0) log(`${task}: wrote ${report.wrote.join(', ')}`)
    if (report.refused) log(`${task}: refused, the last good file stays: ${report.refused}`)
    reports.push(report)
  }
  for (const task of NOT_BUILT) if (!only || only.includes(task)) { log(`${task}: not built yet; nothing fetched, nothing written`); reports.push({ task, ran: false, lines: ['not built yet'], wrote: [], refused: null }) }

  // The fold list is of the rows published with it, whichever tasks ran.
  try { const rows = elementsInHand(); if (rows) foldsOf(rows) } catch { /* a file that does not load folds nothing new: the last list stands */ }

  // The day's reading (days.mjs; DATA.md, The scheduled job, Proof it works): the first run of a UTC day writes
  // the ages, every run adds the CelesTrak statuses it saw.
  const newestCloud = [...index.cloudHours].sort().at(-1)
  index.days = noteDay(index.days, {
    nowMs,
    elementsFetched: entry('elements.csv')?.fetched ?? null,
    cloudsNewestMs: newestCloud ? Date.parse(`${newestCloud.slice(0, 4)}-${newestCloud.slice(4, 6)}-${newestCloud.slice(6, 8)}T${newestCloud.slice(9, 11)}:00:00Z`) : null,
    statuses: celestrakTries.map((answer) => statusWord(answer.status, notUpdated.has(answer))),
    daysKept: numberOf(data, 'job.daysKept'),
  })
  log(`day: ${dayWords(index.days.at(-1))}; ${index.days.length} day${index.days.length === 1 ? '' : 's'} kept`)

  // What is in the folder and not in the index is not published.
  index.made = nowIso
  writeFileSync(at('index.json'), Buffer.from(`${JSON.stringify(index, null, 1)}\n`))
  return { index, tasks: reports }
}

/** Every file under a folder, as names with forward slashes. */
export function namesUnder(folder, prefix = '') {
  const names = []
  for (const item of readdirSync(folder, { withFileTypes: true })) {
    if (item.isDirectory()) names.push(...namesUnder(resolve(folder, item.name), `${prefix}${item.name}/`))
    else names.push(`${prefix}${item.name}`)
  }
  return names
}
