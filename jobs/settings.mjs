// The job's settings: the same file the app is built from, read where the job runs. In the data repo it is the
// copy at config/showcase.json (kit/spec/DATA.md, The scheduled job).
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const home = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** { data, world, caller }: the `data` and `world` settings and the User-Agent line, which names the app and the data repo's address. */
export function readSettings(file = resolve(home, 'config', 'showcase.json')) {
  const config = JSON.parse(readFileSync(file, 'utf8'))
  for (const key of ['data', 'repo', 'slug']) if (config[key] === undefined) throw new Error(`the settings hold no ${key}`)
  return { data: config.data, world: config.world, caller: callerLine(config) }
}

/** The User-Agent line: the app's name and the address of the data repo, which is public. */
export const callerLine = (config) => `${config.slug} (+https://github.com/${config.repo.dataRepo})`

/** A number of the job, by its key inside the `data` settings (`itsView.maxHeads`); it throws where the settings hold none. */
export function numberOf(data, key) {
  const found = key.split('.').reduce((at, part) => (at === undefined || at === null ? undefined : at[part]), data)
  if (typeof found !== 'number') throw new Error(`the settings hold no number named data.${key}`)
  return found
}
