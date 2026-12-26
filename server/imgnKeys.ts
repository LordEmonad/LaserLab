import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { ImgnSettings, KatanaAuth } from '../imgn'

export const keyField = z
  .string()
  .trim()
  .regex(/^[!-9;-~]{1,1024}$/)
export const secretField = keyField
const pair = z.strictObject({ key: keyField, secret: secretField })

// Windows PowerShell's SecureString cmdlets use current-user DPAPI by default.
// Only the command appears in the process list. Pass values on anonymous pipes.
function dpapi(input: Buffer, save: boolean): Buffer {
  const root = process.env.SystemRoot || 'C:\\Windows'
  const script =
    "$ErrorActionPreference='Stop';$value=[Console]::In.ReadToEnd();" +
    (save
      ? '$s=ConvertTo-SecureString -String $value -AsPlainText -Force;try{[Console]::Out.Write((ConvertFrom-SecureString -SecureString $s))}finally{$s.Dispose()}'
      : "$s=ConvertTo-SecureString -String $value;try{[Console]::Out.Write([System.Net.NetworkCredential]::new('', $s).Password)}finally{$s.Dispose()}")
  try {
    return execFileSync(
      join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', script],
      {
        input,
        windowsHide: true,
        timeout: 10000,
        maxBuffer: 65536,
        env: {
          SystemRoot: root,
          USERPROFILE: process.env.USERPROFILE,
          APPDATA: process.env.APPDATA,
          LOCALAPPDATA: process.env.LOCALAPPDATA,
        },
        stdio: ['pipe', 'pipe', 'ignore'],
      },
    )
  } finally {
    input.fill(0)
  }
}

export class ImgnKeys {
  private readonly file: string
  private credentials?: KatanaAuth
  private source: ImgnSettings['storage'] = 'none'

  constructor(directory: string) {
    this.file = join(directory, 'imgn.dpapi')
    const env = pair.safeParse({ key: process.env.IMGN_API_KEY, secret: process.env.IMGN_API_SECRET })
    if (env.success) {
      this.credentials = env.data
      this.source = 'environment'
    } else if (process.platform === 'win32' && existsSync(this.file)) {
      this.source = 'windows'
      try {
        const stat = lstatSync(this.file)
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > 65536) return
        const plain = dpapi(readFileSync(this.file), false)
        try {
          this.credentials = pair.parse(JSON.parse(plain.toString('utf8')))
        } finally {
          plain.fill(0)
        }
      } catch {
        /* Leave the encrypted record available to replace or forget. */
      }
    }
  }

  status() {
    return {
      storage: this.source,
      configured: !!this.credentials,
      canRemember: process.platform === 'win32' && this.source !== 'environment',
    }
  }
  read() {
    return this.credentials
  }

  replace(value: KatanaAuth | undefined, remember = false) {
    const next = value && pair.parse(value)
    if (this.source === 'environment' && next) throw Error('Environment credentials take precedence.')
    if (next && remember) {
      if (process.platform !== 'win32') throw Error('Protected storage is unavailable.')
      const encrypted = dpapi(Buffer.from(JSON.stringify(next)), true)
      if (!/^[0-9a-f]{64,}$/i.test(encrypted.toString('ascii'))) throw Error('Could not protect credentials.')
      const temporary = this.file + '.' + randomUUID()
      writeFileSync(temporary, encrypted, { flag: 'wx', mode: 0o600 })
      try {
        renameSync(temporary, this.file)
      } catch (e) {
        unlinkSync(temporary)
        throw e
      }
    } else if (existsSync(this.file)) unlinkSync(this.file)
    if (this.source !== 'environment') {
      this.credentials = next
      this.source = next ? (remember ? 'windows' : 'session') : 'none'
    }
  }
}
