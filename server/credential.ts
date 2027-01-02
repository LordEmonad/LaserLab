import { Dpapi, isPlatformSupported } from '@primno/dpapi'
import { randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'

const windows = process.platform === 'win32' && isPlatformSupported
const mac =
  process.platform === 'darwin' &&
  process.env.LASERLAB_KEYCHAIN_PIPE === '1' &&
  process.env.LASERLAB_DESKTOP_WINDOW === '1' &&
  !process.stdin.isTTY &&
  !process.stdout.isTTY
const path = resolve('.data', 'fortytwo.dpapi')
const environment = () => process.env.FORTYTWO_API_KEY?.trim()
export const validFortytwoKey = (value: string) => /^[!-~]{20,1024}$/.test(value)
let saved = ''
let persistent = false
let unavailable = false
let workspace = ''
export function providerKey() {
  return environment() || saved
}
export function keyInfo() {
  const platform =
    process.env.LASERLAB_TEST === '1' ? null : windows ? 'windows' : mac && workspace ? 'mac' : null
  return {
    platform,
    storage: environment() ? 'environment' : saved ? (persistent ? platform : 'session') : 'none',
    unavailable: !environment() && unavailable,
  }
}

// The Windows file is compatible with Set LaserLab Key.cmd (SecureString).
function fileExists() {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat && (!stat.isFile() || stat.nlink !== 1 || stat.size > 32768)) throw Error()
  return !!stat
}
function windowsKey(action: 'read' | 'save' | 'remove', value = '') {
  const exists = fileExists()
  if (action === 'remove') {
    if (exists) unlinkSync(path)
    return ''
  }
  if (action === 'read' && !exists) return ''
  const cipher = action === 'read' ? readFileSync(path, 'ascii').trim() : ''
  if (action === 'read' && !/^(?:[0-9a-f]{2}){20,16384}$/i.test(cipher)) throw Error()
  const bytes = action === 'read' ? Buffer.from(cipher, 'hex') : Buffer.from(value, 'utf16le')
  let result: Uint8Array | undefined
  try {
    result =
      action === 'read'
        ? Dpapi.unprotectData(bytes, null, 'CurrentUser')
        : Dpapi.protectData(bytes, null, 'CurrentUser')
    const output = Buffer.from(result.buffer, result.byteOffset, result.byteLength)
    if (action === 'read') return output.toString('utf16le')
    const tmp = path + '.' + randomUUID()
    writeFileSync(tmp, output.toString('hex'), { mode: 0o600, flag: 'wx' })
    try {
      renameSync(tmp, path)
    } catch {
      try {
        unlinkSync(tmp)
      } catch {}
      throw Error()
    }
    return ''
  } finally {
    bytes.fill(0)
    result?.fill(0)
  }
}

// The signed app owns the Keychain item. Never put a key in argv, a log,
// an environment variable, or an HTTP response.
let reply: ((line: string) => void) | undefined
let reading = false
function macKey(action: 'read' | 'save' | 'remove', key?: string) {
  if (!workspace || !mac || reply) throw Error()
  if (!reading) {
    reading = true
    createInterface({ input: process.stdin, terminal: false }).on('line', (line) => reply?.(line))
  }
  return new Promise<string>((resolve, reject) => {
    const id = randomUUID()
    const timer = setTimeout(() => {
      reply = undefined
      reject(Error())
    }, 90000)
    reply = (line) => {
      try {
        const msg = JSON.parse(line)
        if (msg.id !== id) return
        if (msg.status === 'empty' && action === 'read') resolve('')
        else if (msg.status === 'ok' && (action !== 'read' || typeof msg.key === 'string'))
          resolve(msg.key || '')
        else reject(Error())
      } catch {
        reject(Error())
      }
      clearTimeout(timer)
      reply = undefined
    }
    process.stdout.write('LL_VAULT ' + JSON.stringify({ action, workspace, id, key }) + '\n')
  })
}

function loaded(value: string) {
  if (value && !validFortytwoKey(value)) throw Error()
  saved = value
  persistent = !!value
}
export function loadWindowsKey() {
  if (!windows || process.env.LASERLAB_TEST === '1' || providerKey()) return
  try {
    loaded(windowsKey('read'))
  } catch {
    unavailable = true
  }
}
export async function loadDesktopKey(id: string) {
  if (process.env.LASERLAB_TEST === '1' || environment()) return
  if (!mac) {
    loadWindowsKey()
    return
  }
  workspace = id
  try {
    loaded(await macKey('read'))
  } catch {
    unavailable = true
  }
}
export async function changeKey(value: string, remember: boolean) {
  if (environment() || (value && !validFortytwoKey(value))) throw Error()
  const platform = keyInfo().platform
  if (remember && !platform) throw Error()
  if (remember || persistent || (!value && unavailable)) {
    const action = remember ? 'save' : 'remove'
    if (platform === 'mac') await macKey(action, remember ? value : undefined)
    else if (platform === 'windows') windowsKey(action, value)
    else throw Error()
    unavailable = false
  }
  saved = value
  persistent = remember
}
