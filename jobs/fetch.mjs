// One polite try at an address: no retry, a time limit, the answer's bytes unpacked
// (kit/spec/DATA.md, The scheduled job, Polite fetching).
//
// Asked through Node's own http and https, not through its fetch. MEASURED Dec 10, 2026: fetch gives a connect up
// after a time of its own, whatever limit it is asked with: a try of the elements source ended "no answer
// (UND_ERR_CONNECT_TIMEOUT)" 10.2 s after it began, under the far longer limit of `data.job.fetchLimitSeconds`. Ruling of
// that day: the settings' limit bounds the connect as it bounds the whole try. Here one clock runs from the first
// byte asked to the last byte read, through every redirect, and nothing else of the job's ends a try.
import { request as plain } from 'node:http'
import { request as secure } from 'node:https'
import { promisify } from 'node:util'
import { brotliDecompress, gunzip, inflate } from 'node:zlib'
import { numberOf, readSettings } from './settings.mjs'

let limit = null
/** The time limit of one try, milliseconds: the settings' `data.job.fetchLimitSeconds`, else the job's own number. */
function limitMs() {
  if (limit === null) limit = numberOf(readSettings().data, 'job.fetchLimitSeconds') * 1000
  return limit
}

/** What a try that ran out of its time is called, as before: the name fetch's own time limit gave. */
export const OUT_OF_TIME = 'TimeoutError'
const TOO_MANY = 'too many redirects'
/** The statuses that send the asker on, and how many such steps one try follows: fetch's own number. */
const MOVED = new Set([301, 302, 303, 307, 308])
const MOST_STEPS = 20
/** What is asked for when the caller names none: what fetch asked for, so a source sees the caller it saw. */
const ASKED_FOR = { Accept: '*/*', 'Accept-Language': '*', 'Accept-Encoding': 'gzip, deflate, br' }
const unpack = { gzip: promisify(gunzip), 'x-gzip': promisify(gunzip), deflate: promisify(inflate), br: promisify(brotliDecompress) }

/**
 * One request and its whole answer: { status, headers, bytes }, the bytes as sent. `hold(request)`: the caller's
 * hand on it. Each request has a connection of its own, closed after it: none is kept to be used again, so no try
 * meets a connection the other side has already let go.
 */
const ask = (address, headers, method, hold, connect) => new Promise((done, fail) => {
  const request = (address.protocol === 'https:' ? secure : plain)(address, { method, headers, ...(connect === null ? { agent: false } : { createConnection: connect }) }, (answer) => {
    const parts = []
    answer.on('data', (part) => { parts.push(part) })
    answer.on('error', fail)
    answer.on('end', () => (answer.complete ? done({ status: answer.statusCode, headers: answer.headers, bytes: Buffer.concat(parts) }) : fail(Object.assign(new Error('the answer broke off'), { code: 'ECONNRESET' }))))
  })
  request.on('error', fail)
  hold(request)
  request.end()
})

/** The reason of a try with no answer, in the system's own short word where it gives one. */
const wordOf = (error) => error?.code ?? error?.errors?.find((one) => one?.code)?.code ?? error?.name ?? 'no answer'

/**
 * { status, bytes, encoding, error }: status 0 and the reason when there was no answer. Never throws.
 * `limit`: the time of the whole try, milliseconds, the connect in it (the settings' by default). `connect`: a
 * function that gives the socket to ask through, for a test; null: Node's own.
 */
export async function fetchOnce(url, headers = {}, method = 'GET', { limit: within = null, connect = null } = {}) {
  const none = (error) => ({ status: 0, bytes: Buffer.alloc(0), encoding: null, error })
  let late = false
  let inHand = null
  let timer = null
  try {
    let address = new URL(url)
    const named = new Set(Object.keys(headers).map((name) => name.toLowerCase()))
    const sent = { ...Object.fromEntries(Object.entries(ASKED_FOR).filter(([name]) => !named.has(name.toLowerCase()))), ...headers }
    timer = setTimeout(() => { late = true; inHand?.destroy(new Error(OUT_OF_TIME)) }, within ?? limitMs())
    for (let step = 0; step <= MOST_STEPS; step += 1) {
      if (address.protocol !== 'http:' && address.protocol !== 'https:') return none(`not an http address (${address.protocol})`)
      const answer = await ask(address, sent, method, (request) => { inHand = request; if (late) request.destroy(new Error(OUT_OF_TIME)) }, connect)
      const onward = answer.headers.location
      if (MOVED.has(answer.status) && typeof onward === 'string') { address = new URL(onward, address); continue }
      const encoding = answer.headers['content-encoding'] ?? null
      const unpacker = encoding === null ? undefined : unpack[encoding.trim().toLowerCase()]
      const bytes = method === 'HEAD' ? Buffer.alloc(0) : unpacker && answer.bytes.length > 0 ? await unpacker(answer.bytes) : answer.bytes
      return { status: answer.status, bytes, encoding, error: null }
    }
    return none(TOO_MANY)
  } catch (error) {
    return none(late ? OUT_OF_TIME : wordOf(error))
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}

/** A pause between two calls of one source. */
export const pause = (ms) => new Promise((done) => { setTimeout(done, ms) })
