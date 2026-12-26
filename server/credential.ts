import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

let saved = ''
export function providerKey() {
  return process.env.FORTYTWO_API_KEY?.trim() || saved
}

// Load only in the application or explicit connection check, never on import.
// Plaintext passes through a private pipe and is not placed in the child environment.
export function loadWindowsKey() {
  if (process.platform !== 'win32' || process.env.LASERLAB_TEST === '1' || providerKey()) return
  const file = resolve('.data', 'fortytwo.dpapi')
  if (!existsSync(file)) return
  const root = process.env.SystemRoot || 'C:\\Windows'
  try {
    const buffer = execFileSync(
      join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "$ErrorActionPreference='Stop'; $s=ConvertTo-SecureString -String ([IO.File]::ReadAllText($env:LASERLAB_CREDENTIAL)); try { [Console]::Out.Write([System.Net.NetworkCredential]::new('', $s).Password) } finally { $s.Dispose() }",
      ],
      {
        env: {
          SystemRoot: root,
          USERPROFILE: process.env.USERPROFILE,
          APPDATA: process.env.APPDATA,
          LOCALAPPDATA: process.env.LOCALAPPDATA,
          LASERLAB_CREDENTIAL: file,
        },
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
        timeout: 10000,
        maxBuffer: 4096,
      },
    )
    try {
      const value = buffer.toString('utf8').trim()
      if (!/^[!-~]{20,1024}$/.test(value)) throw Error()
      saved = value
    } finally {
      buffer.fill(0)
    }
  } catch {
    console.warn(
      'Windows could not load the saved LaserLab credential. Reconfigure it under your Windows account.',
    )
  }
}
