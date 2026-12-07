// The cloud task's own work: NOAA's hourly long-wave mosaic read from its NetCDF-4 file, mapped from its Mercator
// grid to plain latitude and longitude, measured against a clear-sky reference and written as one gray picture
// (kit/spec/DATA.md, source 5 and Clouds and pictures of the Earth; kit/spec/WORLD.md, Clouds).
// Nothing here calls a source or reads a clock.

// kit/spec/DATA.md, source 5: the grid 4999 by 3000; the names inside its file, which that section leaves open,
// were settled on the file of 2026-12-07 17:00 UTC.
export const GRID = { width: 4999, height: 3000 }
export const NAMES = { gray: 'data', quality: 'dqf', latitude: 'lat', longitude: 'lon' }
// kit/spec/DATA.md, source 5 ("one gray band 0 to 255 and a quality band"): the quality band's value of a good
// point, and the gray band's mark of no value. Measured on that file: 0 on
// 14,941,832 points; -128 on the first row; 20 on 50,067 points, every one gray 255 and all beyond latitude 65
// (a hard-edged patch off the edge of a satellite's view, not cloud); 10 on 102 points, every one gray 0, the
// count the file's own notes give as its bad points. Only a point of quality 0 is a picture.
const GOOD_QUALITY = 0
const NO_GRAY = -9999

const mercator = (degrees) => Math.log(Math.tan(Math.PI / 4 + (degrees * Math.PI) / 360))

/**
 * Reads the file to { width, height, gray, seen, north, south, west, step, names }: gray 0 to 255 row by row from
 * the north, seen 1 where the source has a picture, north and south the latitudes of the first and last row, west
 * the longitude of column 0 and step the degrees from one column to the next. Throws on a file it cannot read.
 */
export async function readGrid(file) {
  const { default: h5 } = await import('h5wasm/node')
  await h5.ready
  const source = new h5.File(file, 'r')
  try {
    const names = source.keys()
    for (const name of Object.values(NAMES)) if (!names.includes(name)) throw new Error(`the file holds no ${name} (it holds ${names.join(', ')})`)
    const band = source.get(NAMES.gray)
    const [height, width] = band.shape.slice(-2)
    const values = band.value
    const quality = source.get(NAMES.quality).value
    const latitude = source.get(NAMES.latitude).value
    const longitude = source.get(NAMES.longitude).value
    const gray = new Uint8Array(width * height)
    const seen = new Uint8Array(width * height)
    for (let i = 0; i < gray.length; i += 1) {
      const value = values[i]
      if (value === NO_GRAY || quality[i] !== GOOD_QUALITY || !(value >= 0 && value <= 255)) continue
      gray[i] = Math.round(value)
      seen[i] = 1
    }
    // Column 0 sits on the date line and is written as +180: the step is taken from the columns after it.
    const step = (longitude[width - 1] - longitude[1]) / (width - 2)
    return { width, height, gray, seen, north: latitude[0], south: latitude[(height - 1) * width], west: longitude[1] - step, step, names }
  } finally { source.close() }
}

/** Why a grid is refused, or null: the size of source 5, and a picture that is not one flat value. */
export function gridFault(grid) {
  if (grid.width !== GRID.width || grid.height !== GRID.height) return `the grid is ${grid.width} by ${grid.height}, not ${GRID.width} by ${GRID.height}`
  if (!(grid.north > 0 && grid.south < 0 && grid.step > 0)) return 'the grid does not run from north to south and from west to east'
  let low = 256
  let high = -1
  for (let i = 0; i < grid.gray.length; i += 1) if (grid.seen[i]) { if (grid.gray[i] < low) low = grid.gray[i]; if (grid.gray[i] > high) high = grid.gray[i] }
  if (high < 0) return 'the picture holds no point'
  if (low === high) return `the picture is one flat value (${low})`
  return null
}

/** The row of the Mercator grid, as a fraction, on which a latitude lies; null outside the grid. */
export function sourceRow(latitude, grid) {
  if (latitude > grid.north || latitude < grid.south) return null
  return ((mercator(grid.north) - mercator(latitude)) / (mercator(grid.north) - mercator(grid.south))) * (grid.height - 1)
}
/** The latitude at the middle of a row of a plain picture of the height given. */
export const rowLatitude = (row, height) => 90 - ((row + 0.5) * 180) / height
/** The row of a plain picture of the height given on which a latitude lies. */
export const plainRow = (latitude, height) => Math.min(height - 1, Math.max(0, Math.floor(((90 - latitude) / 180) * height)))

/**
 * The grid as plain latitude and longitude, width by height from 90 north and 180 west: each point's warmth,
 * 1 coldest to 255 warmest, 0 where the source has no picture. coldIsBright says which end of the gray band is
 * cold: true when 255 is the coldest cloud top.
 */
export function plainWarmth(grid, width, height, coldIsBright) {
  const out = new Uint8Array(width * height)
  const around = 360 / grid.step
  for (let y = 0; y < height; y += 1) {
    const at = sourceRow(rowLatitude(y, height), grid)
    if (at === null) continue
    const r0 = Math.min(grid.height - 2, Math.floor(at))
    const fy = at - r0
    for (let x = 0; x < width; x += 1) {
      const longitude = -180 + ((x + 0.5) * 360) / width
      const across = ((((longitude - grid.west) / grid.step) % around) + around) % around
      const c0 = Math.floor(across) % grid.width
      const c1 = (c0 + 1) % grid.width
      const fx = across - Math.floor(across)
      const a = r0 * grid.width + c0
      const b = r0 * grid.width + c1
      const c = (r0 + 1) * grid.width + c0
      const d = (r0 + 1) * grid.width + c1
      let gray
      if (grid.seen[a] && grid.seen[b] && grid.seen[c] && grid.seen[d]) gray = (grid.gray[a] * (1 - fx) + grid.gray[b] * fx) * (1 - fy) + (grid.gray[c] * (1 - fx) + grid.gray[d] * fx) * fy
      else {
        const near = (fy < 0.5 ? r0 : r0 + 1) * grid.width + (fx < 0.5 ? c0 : c1)
        if (!grid.seen[near]) continue
        gray = grid.gray[near]
      }
      out[y * width + x] = Math.max(1, Math.round(coldIsBright ? 255 - gray : gray))
    }
  }
  return out
}

/** The warmest value of the hour in each cell of a smaller picture; 0 where the cell saw nothing. */
export function cellsOf(warmth, width, height, cellsWide, cellsHigh) {
  const out = new Uint8Array(cellsWide * cellsHigh)
  for (let y = 0; y < height; y += 1) {
    const row = Math.floor((y * cellsHigh) / height) * cellsWide
    for (let x = 0; x < width; x += 1) {
      const cell = row + Math.floor((x * cellsWide) / width)
      const value = warmth[y * width + x]
      if (value > out[cell]) out[cell] = value
    }
  }
  return out
}

/** Which band an hour of the day feeds: the one whose hour of the day is nearest; halfway goes to the later. */
export const bandOf = (hourOfDay, count) => Math.floor((hourOfDay * count) / 24 + 0.5) % count

/**
 * The state file after one more hour. It holds two blocks of `count` bands, the present block of days first and
 * the block before it after; band k is the hour 24 * k / count of the day and holds each cell's warmest value
 * in the hours nearest to it. state: as it was, or null to start. band: the band this hour feeds.
 * blocksOn: 0 in the present block; 1 when a new block begins (the present one becomes the one before and the
 * oldest drops); 2 or more when both are too old and all starts from the hour in hand.
 */
export function nextBands(state, cells, count, band, blocksOn) {
  const size = cells.length
  const block = size * count
  const out = new Uint8Array(block * 2)
  if (state && state.length === out.length) {
    if (blocksOn === 0) out.set(state)
    else if (blocksOn === 1) out.set(state.subarray(0, block), block)
  }
  const from = band * size
  for (let i = 0; i < size; i += 1) if (cells[i] > out[from + i]) out[from + i] = cells[i]
  return out
}

/**
 * Each cell's clear-sky level at an hour of the day: the warmest it was at this time of day over the days held.
 * A band's value is the warmer of its two blocks; between two bands' hours the level lies on the straight line
 * between them (a cell one band has not seen takes the other's).
 * A band holds the warmest of the hours nearest its own, so on ground that is warming or cooling the line lies
 * too warm by about the change of the hours a band reaches either side of its own: (24 / count - 1) / 2 hours of
 * the slope between the two bands. leadOff, 0 to 1, is the share of that lead taken off the level.
 * bandHours: the hours each band of the state has taken, both blocks. A band is trusted once it holds its share
 * of minHours hours (minHours / count); until both bands either side of the hour are, the level is the first-day
 * kind: the warmer of the cell's and the level that rowShare of its row of latitude is colder than in this hour.
 * Cloud that stood in a cell at this time of day on every day held is in the level itself. Where a trusted level
 * is more than standingFrom gray steps below its row's level it is taken as such cloud and moved toward the row's
 * level, wholly at standingTo.
 * Gives { reference, own, standing }: the levels, whether they are the cells' own, how many cells were moved.
 */
export function referenceOf(state, cells, cellsWide, cellsHigh, { count, hourOfDay, bandHours, minHours, rowShare, standingFrom, standingTo, leadOff }) {
  const size = cellsWide * cellsHigh
  const block = size * count
  const at = (hourOfDay * count) / 24
  const low = Math.floor(at) % count
  const high = (low + 1) % count
  const share = at - Math.floor(at)
  const held = (band) => (bandHours[band] ?? 0) + (bandHours[count + band] ?? 0)
  const own = held(low) >= minHours / count && held(high) >= minHours / count
  // The share of the difference of the two bands that is the bands' lead.
  const lead = (leadOff * (24 / count - 1)) / 2 / (24 / count)
  const warmest = (band, i) => Math.max(state[band * size + i], state[block + band * size + i])
  const reference = new Uint8Array(size)
  let standing = 0
  for (let y = 0; y < cellsHigh; y += 1) {
    const row = [...cells.subarray(y * cellsWide, (y + 1) * cellsWide)].filter((value) => value > 0).sort((a, b) => a - b)
    const rowLevel = row.length === 0 ? 0 : row[Math.min(row.length - 1, Math.floor(rowShare * row.length))]
    for (let x = 0; x < cellsWide; x += 1) {
      const i = y * cellsWide + x
      const a = warmest(low, i)
      const b = warmest(high, i)
      let level = a === 0 ? b : b === 0 ? a : a * (1 - share) + b * share
      if (level === 0) continue
      if (!own) level = Math.max(level, rowLevel)
      else {
        if (a > 0 && b > 0) level = Math.max(1, level - Math.abs(b - a) * lead)
        if (rowLevel - level > standingFrom) {
          const t = Math.min(1, (rowLevel - level - standingFrom) / (standingTo - standingFrom))
          level += (rowLevel - level) * t * t * (3 - 2 * t)
          standing += 1
        }
      }
      reference[i] = Math.round(level)
    }
  }
  return { reference, own, standing }
}

/** How much of a row's cloud is kept: 1 inside, falling to 0 over the last fadeDegrees before the grid's edge. */
export function edgeShare(latitude, grid, fadeDegrees) {
  const inside = latitude >= 0 ? grid.north - latitude : latitude - grid.south
  return Math.min(1, Math.max(0, inside / fadeDegrees))
}

/**
 * How far each point of a plain picture is from the nearest point with no picture, in points, held to `reach`:
 * 0 on a point with no picture. Two sweeps with the weights 3 (a side) and 4 (a corner), then divided by 3.
 */
export function insideBy(warmth, width, height, reach) {
  const far = Math.ceil(reach) * 3 + 4
  const d = new Uint16Array(width * height)
  for (let i = 0; i < d.length; i += 1) d[i] = warmth[i] === 0 ? 0 : far
  const take = (i, j, w) => { if (d[j] + w < d[i]) d[i] = d[j] + w }
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x
      if (d[i] === 0) continue
      if (x > 0) take(i, i - 1, 3)
      if (y > 0) { take(i, i - width, 3); if (x > 0) take(i, i - width - 1, 4); if (x < width - 1) take(i, i - width + 1, 4) }
    }
  }
  for (let y = height - 1; y >= 0; y -= 1) {
    for (let x = width - 1; x >= 0; x -= 1) {
      const i = y * width + x
      if (d[i] === 0) continue
      if (x < width - 1) take(i, i + 1, 3)
      if (y < height - 1) { take(i, i + width, 3); if (x < width - 1) take(i, i + width + 1, 4); if (x > 0) take(i, i + width - 1, 4) }
    }
  }
  return d
}

/**
 * The cloud picture, 0 clear to 255 full cloud: the gray steps by which a point is colder than its clear-sky
 * level, the level enlarged smoothly from its cells. The cloud fades to nothing over the last fadeDegrees
 * before the grid's edge and before any patch the source gives no picture of, so no edge is a bright line.
 */
export function cloudOf(warmth, width, height, reference, cellsWide, cellsHigh, grid, fadeDegrees) {
  const out = new Uint8Array(width * height)
  const reach = (fadeDegrees * height) / 180
  const inside = insideBy(warmth, width, height, reach)
  for (let y = 0; y < height; y += 1) {
    const edge = edgeShare(rowLatitude(y, height), grid, fadeDegrees)
    if (edge === 0) continue
    const v = Math.min(cellsHigh - 1, Math.max(0, ((y + 0.5) * cellsHigh) / height - 0.5))
    const v0 = Math.min(cellsHigh - 2, Math.floor(v))
    const fv = v - v0
    for (let x = 0; x < width; x += 1) {
      const warm = warmth[y * width + x]
      if (warm === 0) continue
      const share = Math.min(edge, Math.max(0, (inside[y * width + x] / 3 - 1) / reach))
      if (share === 0) continue
      const u = ((x + 0.5) * cellsWide) / width - 0.5
      const u0 = Math.floor(u)
      const fu = u - u0
      const left = ((u0 % cellsWide) + cellsWide) % cellsWide
      const right = (left + 1) % cellsWide
      const level = (reference[v0 * cellsWide + left] * (1 - fu) + reference[v0 * cellsWide + right] * fu) * (1 - fv) + (reference[(v0 + 1) * cellsWide + left] * (1 - fu) + reference[(v0 + 1) * cellsWide + right] * fu) * fv
      out[y * width + x] = Math.min(255, Math.max(0, Math.round((level - warm) * share)))
    }
  }
  return out
}

/** The mean of a picture's values in a box of latitude and longitude, leaving out the value 0 when skipZero. */
export function boxMean(picture, width, height, [south, north], [west, east], skipZero = false) {
  let sum = 0
  let count = 0
  for (let y = plainRow(north, height); y <= plainRow(south, height); y += 1) {
    for (let x = Math.floor(((west + 180) / 360) * width); x < Math.floor(((east + 180) / 360) * width); x += 1) {
      const value = picture[y * width + x]
      if (skipZero && value === 0) continue
      sum += value
      count += 1
    }
  }
  return count === 0 ? null : sum / count
}

const sharp = async () => (await import('sharp')).default
/** A gray picture as WebP bytes at the quality given. */
export const webpOf = async (gray, width, height, quality) => (await sharp())(Buffer.from(gray.buffer, gray.byteOffset, gray.length), { raw: { width, height, channels: 1 } }).webp({ quality }).toBuffer()
/** A gray picture as lossless 8-bit gray PNG bytes. */
export const pngOf = async (gray, width, height) => (await sharp())(Buffer.from(gray.buffer, gray.byteOffset, gray.length), { raw: { width, height, channels: 1 } }).toColourspace('b-w').png({ compressionLevel: 9 }).toBuffer()
/** PNG or WebP bytes as { width, height, gray }; throws on bytes that are no picture. */
export async function grayOf(bytes) {
  const { data, info } = await (await sharp())(bytes).toColourspace('b-w').raw().toBuffer({ resolveWithObject: true })
  const gray = new Uint8Array(info.width * info.height)
  for (let i = 0; i < gray.length; i += 1) gray[i] = data[i * info.channels]
  return { width: info.width, height: info.height, gray }
}
