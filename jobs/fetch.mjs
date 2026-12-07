// One polite try at an address: no retry, a time limit, the answer's bytes unpacked
// (kit/spec/DATA.md, The scheduled job, Polite fetching).
import { numberOf, readSettings } from './settings.mjs'

let limit = null
/** The time limit of one try, milliseconds: the settings' `data.job.fetchLimitSeconds`, else the job's own number. */
function limitMs() {
  if (limit === null) limit = numberOf(readSettings().data, 'job.fetchLimitSeconds') * 1000
  return limit
}

/** { status, bytes, encoding, error }: status 0 and the reason when there was no answer. Never throws. */
export async function fetchOnce(url, headers = {}, method = 'GET') {
  try {
    const answer = await fetch(url, { method, headers, redirect: 'follow', signal: AbortSignal.timeout(limitMs()) })
    const bytes = method === 'HEAD' ? Buffer.alloc(0) : Buffer.from(await answer.arrayBuffer())
    return { status: answer.status, bytes, encoding: answer.headers.get('content-encoding'), error: null }
  } catch (error) {
    return { status: 0, bytes: Buffer.alloc(0), encoding: null, error: error?.cause?.code ?? error?.name ?? 'no answer' }
  }
}

/** A pause between two calls of one source. */
export const pause = (ms) => new Promise((done) => { setTimeout(done, ms) })
