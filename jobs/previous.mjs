// What the last run made, brought into the folder before the tasks run. The published index.json is the
// authority, and a file is fetched from the public address only when the folder does not already hold it with the
// same sha256. One case stands over it: the folder holds the index of a run later than what is public (the
// workflow keeps the folder from run to run in the Actions cache, saved before the deploy, so a run whose deploy
// failed is still here). That run's tries and files then stand, file by file, so no source is called again
// inside its gap only because a deploy failed, and no file it fetched is fetched again. With no such folder the
// public index alone is the start. Nothing is committed (kit/spec/DATA.md, The scheduled job, "It publishes
// without adding data to git history").
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { namesUnder } from './job.mjs'

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

/** The index a run before this one left in the folder, if it holds the time of at least one try; else null. */
function lastRunIn(folder) {
  const file = resolve(folder, 'index.json')
  if (!existsSync(file)) return null
  let index
  try { index = JSON.parse(readFileSync(file, 'utf8')) } catch { return null }
  if (index === null || typeof index !== 'object' || index.files === null || typeof index.files !== 'object') return null
  const tried = Object.values(index.files).some((entry) => entry && typeof entry.tried === 'string' && !Number.isNaN(Date.parse(entry.tried)))
  return tried ? index : null
}

const timeOf = (text) => (typeof text === 'string' ? Date.parse(text) : Number.NaN)

/**
 * Returns { first, unpublished, ahead, fetched: [names], kept: [names], dropped: [names] }, or throws when the
 * last publication cannot be had whole: the run then publishes nothing, and what is public stays. `unpublished`:
 * the public address answers 404 and the folder's own last run is taken in its place. `ahead`: the folder's own
 * last run is later than what is public and is taken as the start ({ made, publicMade }); else null.
 */
export async function bringPrevious({ base, folder, fetcher, headers }) {
  const at = (name) => resolve(folder, ...name.split('/'))
  mkdirSync(folder, { recursive: true })
  const answer = await fetcher(`${base}index.json`, headers)
  // Nothing is public. If this folder holds the index of a run before this one (the workflow keeps the folder
  // from run to run, whatever became of the deploy), the times of its last tries stand: a run inside a source's
  // gap must not call that source again only because the last deploy never went public. Its files stay where
  // they are the ones that index names; an entry whose file is not here keeps its last try and names no file.
  // With no try on record this is the first run, and what the folder holds is not trusted.
  if (answer.status === 404) {
    const last = lastRunIn(folder)
    if (last === null) {
      const dropped = namesUnder(folder)
      for (const name of dropped) rmSync(at(name), { force: true })
      return { first: true, unpublished: false, ahead: null, fetched: [], kept: [], dropped }
    }
    const kept = []
    const names = new Set()
    for (const [name, entry] of Object.entries(last.files)) {
      if (!entry.sha256) continue
      if (existsSync(at(name)) && sha256(readFileSync(at(name))) === entry.sha256) { kept.push(name); names.add(name); continue }
      last.files[name] = { ...entry, bytes: null, sha256: null, fetched: null, sourceTime: null, why: 'the file of the last run is not in this folder, and nothing is public to take it from' }
    }
    const here = (list, name) => (list ?? []).filter((stamp) => { const found = existsSync(at(name(stamp))); if (found) { kept.push(name(stamp)); names.add(name(stamp)) } return found })
    last.elementsCopies = here(last.elementsCopies, (stamp) => `elements/${stamp}.csv`)
    last.cloudHours = here(last.cloudHours, (stamp) => `clouds/${stamp}.webp`)
    const dropped = namesUnder(folder).filter((name) => !names.has(name) && name !== 'index.json')
    for (const name of dropped) rmSync(at(name), { force: true })
    writeFileSync(at('index.json'), `${JSON.stringify(last, null, 1)}\n`)
    return { first: false, unpublished: true, ahead: null, made: last.made ?? null, fetched: [], kept, dropped }
  }
  if (answer.status !== 200) throw new Error(`the published index.json answers ${answer.status === 0 ? `nothing (${answer.error})` : `HTTP ${answer.status}`}`)
  const index = JSON.parse(answer.bytes.toString('utf8'))
  const fetched = []
  const kept = []
  // One file of the publication: kept where the folder holds it (with that sha256, where one is named), else fetched.
  const bring = async (name, hash) => {
    if (existsSync(at(name)) && (hash === null || sha256(readFileSync(at(name))) === hash)) { kept.push(name); return }
    const file = await fetcher(`${base}${name}`, headers)
    if (file.status !== 200) throw new Error(`the published ${name} answers ${file.status === 0 ? `nothing (${file.error})` : `HTTP ${file.status}`}`)
    if (hash !== null && sha256(file.bytes) !== hash) throw new Error(`the published ${name} is not the file its index.json names`)
    mkdirSync(dirname(at(name)), { recursive: true })
    writeFileSync(at(name), file.bytes)
    fetched.push(name)
  }

  // The folder's own last run is later than what is public: its deploy never went public. It is the start.
  const last = lastRunIn(folder)
  if (last !== null && timeOf(last.made) > timeOf(index.made)) {
    const names = new Set()
    for (const [name, entry] of Object.entries(last.files)) {
      if (!entry.sha256) continue
      names.add(name)
      if (existsSync(at(name)) && sha256(readFileSync(at(name))) === entry.sha256) { kept.push(name); continue }
      // Its file is not here: the published file stands, and the try keeps its own time.
      const open = index.files?.[name]
      if (open?.sha256) {
        await bring(name, open.sha256)
        last.files[name] = { ...open, tried: entry.tried, status: entry.status, why: 'the file of the last run is not in this folder; the published one stands' }
      } else {
        names.delete(name)
        last.files[name] = { ...entry, bytes: null, sha256: null, fetched: null, sourceTime: null, why: 'the file of the last run is not in this folder, and nothing is public to take it from' }
      }
    }
    const listOf = async (list, publicList, name) => {
      const here = []
      for (const stamp of list ?? []) {
        if (!existsSync(at(name(stamp))) && !(publicList ?? []).includes(stamp)) continue
        await bring(name(stamp), null)
        names.add(name(stamp))
        here.push(stamp)
      }
      return here
    }
    last.elementsCopies = await listOf(last.elementsCopies, index.elementsCopies, (stamp) => `elements/${stamp}.csv`)
    last.cloudHours = await listOf(last.cloudHours, index.cloudHours, (stamp) => `clouds/${stamp}.webp`)
    const dropped = namesUnder(folder).filter((name) => !names.has(name) && name !== 'index.json')
    for (const name of dropped) rmSync(at(name), { force: true })
    writeFileSync(at('index.json'), `${JSON.stringify(last, null, 1)}\n`)
    return { first: false, unpublished: false, ahead: { made: last.made, publicMade: index.made ?? null }, fetched, kept, dropped }
  }

  const wanted = new Map()
  for (const [name, entry] of Object.entries(index.files ?? {})) if (entry.sha256) wanted.set(name, entry.sha256)
  for (const stamp of index.elementsCopies ?? []) wanted.set(`elements/${stamp}.csv`, null)
  // A cloud hour never changes once published: it is known by its name.
  for (const stamp of index.cloudHours ?? []) wanted.set(`clouds/${stamp}.webp`, null)
  for (const [name, hash] of wanted) await bring(name, hash)
  const dropped = namesUnder(folder).filter((name) => !wanted.has(name) && name !== 'index.json')
  for (const name of dropped) rmSync(at(name), { force: true })
  writeFileSync(at('index.json'), answer.bytes)
  return { first: false, unpublished: false, ahead: null, fetched, kept, dropped }
}
