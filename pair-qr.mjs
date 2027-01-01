// Small pure-JS QR Code encoder (byte mode, ECC level M, versions 1-9) and
// terminal renderer. No dependencies: pairing links are ~90 bytes, which fits
// comfortably in versions 5-6.
const ECC_M = {
  1: [[1, 26, 16]],
  2: [[1, 44, 28]],
  3: [[1, 70, 44]],
  4: [[2, 50, 32]],
  5: [[2, 67, 43]],
  6: [[4, 43, 27]],
  7: [[4, 49, 31]],
  8: [
    [2, 60, 38],
    [2, 61, 39],
  ],
  9: [
    [3, 58, 36],
    [2, 59, 37],
  ],
}
const ALIGN = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
}

const EXP = new Array(512)
const LOG = new Array(256)
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x
  LOG[x] = i
  x <<= 1
  if (x & 0x100) x ^= 0x11d
}
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]
const gfMul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0)

function rsGenerator(degree) {
  let poly = [1]
  for (let i = 0; i < degree; i++) {
    const root = EXP[i]
    const next = new Array(poly.length + 1).fill(0)
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMul(poly[j], root)
    }
    poly = next
  }
  return poly
}

function rsRemainder(data, generator) {
  const degree = generator.length - 1
  const buf = new Uint8Array(data.length + degree)
  buf.set(data)
  for (let i = 0; i < data.length; i++) {
    const factor = buf[i]
    if (!factor) continue
    for (let j = 0; j < generator.length; j++) buf[i + j] ^= gfMul(generator[j], factor)
  }
  return Array.from(buf.subarray(data.length))
}

function getBit(value, index) {
  return ((value >>> index) & 1) !== 0
}

function formatBits(mask) {
  const data = mask // ECC level M format bits are 00
  let rem = data
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537)
  return ((data << 10) | rem) ^ 0x5412
}

function chooseVersion(byteLength) {
  for (let version = 1; version <= 9; version++) {
    const dataCodewords = ECC_M[version].reduce((sum, [count, , data]) => sum + count * data, 0)
    if (4 + 8 + byteLength * 8 <= dataCodewords * 8) return version
  }
  throw Error('QR text is too long.')
}

function addDataAndEcc(text, version) {
  const bytes = Array.from(new TextEncoder().encode(text))
  const groups = ECC_M[version]
  const dataCodewords = groups.reduce((sum, [count, , data]) => sum + count * data, 0)
  const bits = []
  const push = (value, width) => {
    for (let i = width - 1; i >= 0; i--) bits.push((value >>> i) & 1)
  }
  push(0b0100, 4)
  push(bytes.length, 8)
  for (const byte of bytes) push(byte, 8)
  const capacity = dataCodewords * 8
  for (let i = 0; i < 4 && bits.length < capacity; i++) bits.push(0)
  while (bits.length % 8) bits.push(0)
  const data = []
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j]
    data.push(byte)
  }
  for (let pad = 0; data.length < dataCodewords; pad++) data.push(pad % 2 === 0 ? 0xec : 0x11)
  const blocks = []
  let offset = 0
  for (const [count, total, dataCount] of groups) {
    const ecLen = total - dataCount
    const generator = rsGenerator(ecLen)
    for (let i = 0; i < count; i++) {
      const block = data.slice(offset, offset + dataCount)
      offset += dataCount
      blocks.push({ data: block, ecc: rsRemainder(block, generator) })
    }
  }
  const result = []
  const maxData = Math.max(...blocks.map((block) => block.data.length))
  for (let i = 0; i < maxData; i++) {
    for (const block of blocks) if (i < block.data.length) result.push(block.data[i])
  }
  const ecLen = blocks[0].ecc.length
  for (let i = 0; i < ecLen; i++) for (const block of blocks) result.push(block.ecc[i])
  return result
}

function baseMatrix(version) {
  const size = 17 + 4 * version
  const modules = Array.from({ length: size }, () => new Array(size).fill(false))
  const isFunction = Array.from({ length: size }, () => new Array(size).fill(false))
  const setFunction = (x, y, dark) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return
    modules[y][x] = !!dark
    isFunction[y][x] = true
  }
  for (let i = 0; i < size; i++) {
    setFunction(6, i, i % 2 === 0)
    setFunction(i, 6, i % 2 === 0)
  }
  const finder = (cx, cy) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const dist = Math.max(Math.abs(dx), Math.abs(dy))
        setFunction(cx + dx, cy + dy, dist !== 2 && dist !== 4)
      }
    }
  }
  finder(3, 3)
  finder(size - 4, 3)
  finder(3, size - 4)
  const positions = ALIGN[version]
  for (let i = 0; i < positions.length; i++) {
    for (let j = 0; j < positions.length; j++) {
      if (
        (i === 0 && j === 0) ||
        (i === 0 && j === positions.length - 1) ||
        (i === positions.length - 1 && j === 0)
      )
        continue
      const cx = positions[i]
      const cy = positions[j]
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          setFunction(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
        }
      }
    }
  }
  const drawFormat = (mask) => {
    const bits = formatBits(mask)
    for (let i = 0; i <= 5; i++) setFunction(8, i, getBit(bits, i))
    setFunction(8, 7, getBit(bits, 6))
    setFunction(8, 8, getBit(bits, 7))
    setFunction(7, 8, getBit(bits, 8))
    for (let i = 9; i < 15; i++) setFunction(14 - i, 8, getBit(bits, i))
    for (let i = 0; i < 8; i++) setFunction(size - 1 - i, 8, getBit(bits, i))
    for (let i = 8; i < 15; i++) setFunction(8, size - 15 + i, getBit(bits, i))
    setFunction(8, size - 8, true)
  }
  drawFormat(0)
  if (version >= 7) {
    let rem = version
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25)
    const bits = (version << 12) | rem
    for (let i = 0; i < 18; i++) {
      const bit = getBit(bits, i)
      const a = size - 11 + (i % 3)
      const b = Math.floor(i / 3)
      setFunction(a, b, bit)
      setFunction(b, a, bit)
    }
  }
  return { size, modules, isFunction, setFunction, drawFormat }
}

// Place unmasked codeword bits into the zigzag data modules.
function placeData(base, codewords) {
  const { size, modules, isFunction } = base
  let bit = 0
  const total = codewords.length * 8
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j
        const upward = ((right + 1) & 2) === 0
        const y = upward ? size - 1 - vert : vert
        if (!isFunction[y][x] && bit < total) {
          modules[y][x] = getBit(codewords[bit >>> 3], 7 - (bit & 7))
          bit++
        }
      }
    }
  }
}

const MASK = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x, y) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
]

function penalty(modules) {
  const size = modules.length
  let score = 0
  const lines = []
  for (let y = 0; y < size; y++) lines.push(modules[y].map((v) => (v ? 1 : 0)))
  for (let x = 0; x < size; x++) lines.push(modules.map((row) => (row[x] ? 1 : 0)))
  for (const line of lines) {
    let run = 1
    for (let i = 1; i <= line.length; i++) {
      if (i < line.length && line[i] === line[i - 1]) run++
      else {
        if (run >= 5) score += 3 + (run - 5)
        run = 1
      }
    }
    const text = line.join('')
    for (const pattern of ['10111010000', '00001011101']) {
      let at = text.indexOf(pattern)
      while (at >= 0) {
        score += 40
        at = text.indexOf(pattern, at + 1)
      }
    }
  }
  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const c = modules[y][x]
      if (c === modules[y][x + 1] && c === modules[y + 1][x] && c === modules[y + 1][x + 1]) score += 3
    }
  }
  let dark = 0
  for (const row of modules) for (const cell of row) if (cell) dark++
  const percent = (dark * 100) / (size * size)
  score += Math.floor(Math.abs(percent - 50) / 5) * 10
  return score
}

export function qrMatrix(text) {
  if (typeof text !== 'string' || !text) throw Error('QR text is required.')
  const bytes = new TextEncoder().encode(text).length
  const version = chooseVersion(bytes)
  const codewords = addDataAndEcc(text, version)
  const base = baseMatrix(version)
  placeData(base, codewords)
  let best
  for (let mask = 0; mask < 8; mask++) {
    const candidate = baseMatrix(version)
    placeData(candidate, codewords)
    candidate.drawFormat(mask)
    const { modules, isFunction, size } = candidate
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (!isFunction[y][x] && MASK[mask](x, y)) modules[y][x] = !modules[y][x]
      }
    }
    const score = penalty(modules)
    if (!best || score < best.score) best = { score, version, size, mask, modules }
  }
  return best
}

// Renders the matrix with ANSI half-block characters: dark modules as black
// foreground on a bright white background (plus a 2-module quiet zone), so
// both phone cameras and terminal QR scanners read it correctly.
export function renderTerminalQr(text, { margin = 2, color = true } = {}) {
  const { modules, size } = qrMatrix(text)
  const total = size + margin * 2
  const dark = (x, y) => {
    if (x < margin || y < margin || x >= margin + size || y >= margin + size) return false
    return modules[y - margin][x - margin]
  }
  const lines = []
  for (let y = 0; y < total; y += 2) {
    let line = ''
    for (let x = 0; x < total; x++) {
      const top = dark(x, y)
      const bottom = y + 1 < total ? dark(x, y + 1) : false
      line += top && bottom ? '█' : top ? '▀' : bottom ? '▄' : ' '
    }
    lines.push(color ? '\x1b[30;107m' + line + '\x1b[0m' : line)
  }
  return lines.join('\n')
}
