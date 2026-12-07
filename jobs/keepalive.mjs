// Keeping the schedule alive: when the newest commit on the default branch is older than data.job.keepAliveDays,
// one line is committed to keepalive.txt. That commit holds no data (kit/spec/DATA.md, The scheduled job).
// Started by the workflow after the publication: node jobs/keepalive.mjs
import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { keepAliveLine } from './job.mjs'
import { home, readSettings } from './settings.mjs'

if (process.argv.length > 2) { console.log('usage: node jobs/keepalive.mjs'); process.exit(2) }
const git = (args) => execFileSync('git', args, { cwd: home, encoding: 'utf8' }).trim()
const days = readSettings().data.job.keepAliveDays
const newest = Number(git(['log', '-1', '--format=%ct'])) * 1000
const line = keepAliveLine(newest, Date.now(), days)
console.log(`keepalive: the newest commit is of ${new Date(newest).toISOString()}; a line is added after ${days} days`)
if (line === null) { console.log('keepalive: nothing to do'); process.exit(0) }
appendFileSync(resolve(home, 'keepalive.txt'), `${line}\n`)
git(['add', 'keepalive.txt'])
git(['-c', 'user.name=github-actions[bot]', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com', 'commit', '-m', 'Keep the schedule alive'])
git(['push'])
console.log('keepalive: one line committed to keepalive.txt')
