// The job's entry in the data repo: node jobs/run.mjs --out <folder>
// Brings the last publication into the folder, runs the tasks that are due, and leaves the folder ready to be
// uploaded as the Pages bundle. Exit 1 only when the folder must not be published.
import { resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { fetchOnce, pause } from './fetch.mjs'
import { blockedLine, runJob } from './job.mjs'
import { bringPrevious } from './previous.mjs'
import { home, readSettings } from './settings.mjs'

// --settings <file> is for the proof of this entry only: it names another settings file, so the test can point
// every address at its own machine.
const USAGE = 'usage: node jobs/run.mjs --out <folder> [--settings <file>]'
const args = process.argv.slice(2)
const given = {}
for (let i = 0; i < args.length; i += 2) {
  if (!['--out', '--settings'].includes(args[i]) || args[i + 1] === undefined || args[i + 1].startsWith('--') || given[args[i]] !== undefined) { console.log(USAGE); process.exit(2) }
  given[args[i]] = args[i + 1]
}
if (given['--out'] === undefined) { console.log(USAGE); process.exit(2) }
const folder = resolve(home, given['--out'])
const { data, world, caller } = given['--settings'] === undefined ? readSettings() : readSettings(resolve(home, given['--settings']))
console.log(`job: one run, ${data.base} into ${given['--out']}/`)
const headers = { 'User-Agent': caller, 'Accept-Encoding': 'gzip, br' }

let before
try { before = await bringPrevious({ base: data.base, folder, fetcher: fetchOnce, headers }) } catch (error) {
  console.error(`job: ${error.message}; nothing is published by this run, and what is public stays`)
  process.exit(1)
}
console.log(before.first ? 'job: nothing is published yet: the first run' : before.unpublished ? `job: nothing is public, and this folder holds the last run's own files (made ${before.made}): ${before.kept.length} files kept, ${before.dropped.length} dropped; the times of its last tries stand, so no source is called inside its gap` : before.ahead ? `job: this folder holds a run later than what is public (made ${before.ahead.made}; public ${before.ahead.publicMade}): its deploy never went public, so its tries and files stand: ${before.kept.length} files kept, ${before.fetched.length} fetched, ${before.dropped.length} dropped` : `job: the last publication is in hand: ${before.kept.length} files already here, ${before.fetched.length} fetched, ${before.dropped.length} dropped`)

// Pages sends .csv and .json compressed (measured on another site). If this site's answer carries no
// content-encoding, compressed copies are written beside the two large files (DATA.md, The published files).
let packed = true
if (!before.first && !before.unpublished) {
  const head = await fetchOnce(`${data.base}elements.csv`, headers, 'HEAD')
  packed = head.status !== 200 || Boolean(head.encoding)
  console.log(`job: the public elements.csv answers ${head.status === 0 ? `nothing (${head.error})` : `HTTP ${head.status}`}, content-encoding ${head.encoding ?? 'none'}`)
}

const { index, tasks } = await runJob({ data, world, caller, folder, now: new Date(), fetcher: fetchOnce, wait: pause, log: (line) => console.log(`job: ${line}`) })
if (!packed) {
  for (const name of ['elements.csv', 'catalog.json']) {
    const file = resolve(folder, name)
    if (!existsSync(file)) continue
    const bytes = gzipSync(readFileSync(file))
    writeFileSync(`${file}.gz`, bytes)
    index.files[`${name}.gz`] = { ...index.files[name], bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
  }
  writeFileSync(resolve(folder, 'index.json'), `${JSON.stringify(index, null, 1)}\n`)
  console.log('job: compressed copies written beside elements.csv and catalog.json')
}
const ran = tasks.filter((task) => task.ran)
console.log(`job: ${ran.length} tasks ran, ${ran.filter((task) => task.refused).length} refused a file; index.json lists ${Object.keys(index.files).length} files`)
// The last line of a run on a blocked runner says so (kit/spec/DATA.md, A blocked runner).
if (blockedLine(index) !== null) console.log(`job: ${blockedLine(index)}`)
