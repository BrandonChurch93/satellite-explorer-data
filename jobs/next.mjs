// The chain that keeps the job going: the workflow's last job waits for the next slot of data.job.cron and then
// starts the workflow again, once, unless a younger run of it is queued or in progress (that run keeps the chain).
// It does nothing else: no file is read but the settings, nothing is published.
// Started by the workflow after the publication: node jobs/next.mjs
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readSettings } from './settings.mjs'

const MINUTE = 60_000

/** The minutes of the hour a schedule line of the form `17,37,57 * * * *` names, in order; any other form throws. */
export function slotMinutes(cron) {
  const parts = String(cron).trim().split(/\s+/)
  const plain = parts.length === 5 && /^\d+(,\d+)*$/.test(parts[0]) && parts.slice(1).every((part) => part === '*')
  const minutes = plain ? [...new Set(parts[0].split(',').map(Number))].sort((a, b) => a - b) : []
  if (!plain || minutes.some((minute) => minute >= 60)) throw new Error(`the schedule line "${cron}" is not minutes of every hour`)
  return minutes
}

/** The start, in ms, of the first slot minute after the minute `nowMs` is in. */
export function nextSlot(nowMs, minutes) {
  let at = (Math.floor(nowMs / MINUTE) + 1) * MINUTE
  while (!minutes.includes(new Date(at).getUTCMinutes())) at += MINUTE
  return at
}

/** The longest a run can wait for its slot, in ms: the widest gap between two slots. */
export function longestWait(minutes) {
  const gaps = minutes.map((minute, at) => (minutes[(at + 1) % minutes.length] - minute + 60 - 1) % 60 + 1)
  return Math.max(...gaps) * MINUTE
}

/**
 * Half the shortest gap between two slots, in ms. A task whose rule is "every N hours" is tried a few seconds into
 * its slot, never at the same second twice, so it is due once its gap less this has gone by: the slot N hours on,
 * never the one before it and never the one after.
 */
export function halfSlot(minutes) {
  const gaps = minutes.map((minute, at) => (minutes[(at + 1) % minutes.length] - minute + 60 - 1) % 60 + 1)
  return (Math.min(...gaps) * MINUTE) / 2
}

/** The runs of a list that are younger than run `number` and have not ended: one of them keeps the chain. */
export const youngerRuns = (runs, number) => runs.filter((run) => run.number > number && run.status !== 'completed')

/** The workflow's file name out of GITHUB_WORKFLOW_REF (`owner/repo/.github/workflows/data.yml@refs/heads/main`). */
export function workflowFile(workflowRef) {
  const found = /\/([^/@]+\.ya?ml)@/.exec(String(workflowRef))
  if (found === null) throw new Error(`no workflow file in "${workflowRef}"`)
  return found[1]
}

async function main() {
  if (process.argv.length > 2) { console.log('usage: node jobs/next.mjs'); process.exit(2) }
  const { GITHUB_REPOSITORY: repo, GITHUB_RUN_NUMBER: runNumber, GITHUB_WORKFLOW_REF: workflowRef } = process.env
  if (!repo || !runNumber || !workflowRef) { console.log('next: not inside a workflow run (GITHUB_REPOSITORY, GITHUB_RUN_NUMBER, GITHUB_WORKFLOW_REF): nothing done'); process.exit(1) }
  const file = workflowFile(workflowRef)
  const number = Number(runNumber)
  const minutes = slotMinutes(readSettings().data.job.cron)
  const slot = nextSlot(Date.now(), minutes)
  console.log(`next: run ${number} of ${file} in ${repo}; the slots are the minutes ${minutes.join(', ')} of every hour (data.job.cron)`)
  console.log(`next: waiting for ${new Date(slot).toISOString()}, ${Math.ceil((slot - Date.now()) / 1000)} seconds from now`)
  while (Date.now() < slot) await new Promise((done) => setTimeout(done, Math.min(slot - Date.now(), MINUTE)))
  const gh = (args) => execFileSync('gh', [...args, '--repo', repo], { encoding: 'utf8' })
  const runs = JSON.parse(gh(['run', 'list', '--workflow', file, '--limit', '30', '--json', 'number,status,event']))
  const younger = youngerRuns(runs, number)
  if (younger.length > 0) {
    console.log(`next: at ${new Date().toISOString()} ${younger.map((run) => `run ${run.number} (${run.status}, ${run.event})`).join(', ')} is younger and has not ended: it keeps the chain, nothing started here`)
    return
  }
  gh(['workflow', 'run', file])
  console.log(`next: at ${new Date().toISOString()} no younger run of ${file} is queued or in progress: started it on the default branch`)
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
