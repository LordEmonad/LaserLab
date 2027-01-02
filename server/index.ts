import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { loadDesktopKey } from './credential'
import { claim } from './lease'
import { spawn } from 'node:child_process'
import { createApp, pass } from './app'
import { startRoutines } from './work'
import { recoverJobs } from './desk'
import { recover, data, workspaceId } from './store'
const port = Number(process.env.LASERLAB_PORT || 4288)
const url = 'http://127.0.0.1:' + port
const launch = process.argv.includes('--launch')
function open() {
  // Installed desktops receive a one-use ticket over the launcher's private
  // output pipe. Never start a system browser or put this ticket in argv.
  if (launch && process.env.LASERLAB_DESKTOP_WINDOW === '1') {
    if (!process.stdout.isTTY) process.stdout.write('LL_WINDOW ' + pass() + '\n')
    return
  }
  if (!launch || process.env.LASERLAB_HEADLESS === '1') return
  const project = process.argv.find((arg) => arg.startsWith('--project='))?.slice(10)
  const audit = process.argv.find((arg) => arg.startsWith('--audit='))?.slice(8)
  const draft = process.argv.includes('--ecosystem')
    ? '?audit=ecosystem'
    : project && audit && ['quick', 'deep', 'benchmark', 'task', 'review', 'prove'].includes(audit)
      ? '?' + new URLSearchParams({ project, audit }).toString()
      : ''
  // The one-use fragment is exchanged locally and immediately removed from history.
  const env = {
    SystemRoot: process.env.SystemRoot,
    Path: process.env.Path,
    USERPROFILE: process.env.USERPROFILE,
    LOCALAPPDATA: process.env.LOCALAPPDATA,
    APPDATA: process.env.APPDATA,
    TEMP: process.env.TEMP,
    LASERLAB_URL: url + '/lab' + draft + '#access=' + pass(),
  }
  if (process.platform !== 'win32') {
    const browser = spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [env.LASERLAB_URL], {
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        DISPLAY: process.env.DISPLAY,
        WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY,
        XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
        DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
      },
      stdio: 'ignore',
    })
    const fallback = () =>
      console.log('Open ' + url + '/lab and unlock with the local code in .data/workspace/access.txt')
    browser.once('error', fallback)
    browser.once('exit', (code) => {
      if (code !== 0) fallback()
    })
    return
  }
  const command = process.argv.includes('--edge')
    ? 'Start-Process -FilePath msedge.exe -ArgumentList $env:LASERLAB_URL -ErrorAction Stop'
    : 'Start-Process -FilePath $env:LASERLAB_URL -ErrorAction Stop'
  // A second launch must stay alive until Windows hands the link to the browser.
  const launcher = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
    windowsHide: true,
    env,
    stdio: 'ignore',
  })
  function failed() {
    console.error('Windows could not open LaserLab in the browser.')
    process.exitCode = 1
  }
  launcher.once('error', failed)
  launcher.once('exit', (code) => {
    if (code !== 0) failed()
  })
}
if (!claim()) {
  // Check ownership before listening. Windows may allow another bind to a busy port.
  try {
    const existing = await fetch(url + '/health', { redirect: 'error', signal: AbortSignal.timeout(2500) })
    if (!existing.ok || (await existing.json()).service !== 'LaserLab') throw Error()
    console.log('LaserLab is already running.')
    open()
  } catch {
    console.error('Another job owns this workspace. The local server is not ready yet.')
    process.exitCode = 1
  }
} else {
  // Local workstation opt-in only. No executable paths from browsers.
  const rigFile = join(data, 'local-rig.json')
  if (process.env.LASERLAB_TEST !== '1' && existsSync(rigFile)) {
    try {
      const config = JSON.parse(readFileSync(rigFile, 'utf8'))
      for (const key of ['LASERLAB_H3_HOME', 'LASERLAB_MUSIC_HOME']) {
        const value = config[key]
        if (typeof value === 'string' && isAbsolute(value) && !/^[\\/]{2}/.test(value)) {
          process.env[key] ??= value
        }
      }
    } catch {
      console.warn('Could not load local-rig.json. Check your local media configuration.')
    }
  }
  await loadDesktopKey(workspaceId())
  createApp()
    .listen(port, '127.0.0.1', () => {
      recover()
      recoverJobs()
      startRoutines()
      console.log('LaserLab is available at ' + url + ' · Press Ctrl+C to stop.')
      open()
    })
    .on('error', () => {
      console.error('Could not start LaserLab. Check the local port.')
      process.exitCode = 1
    })
}
