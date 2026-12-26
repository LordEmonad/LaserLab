import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import type { Controlled, ControlTarget, ControlView } from '../control'
import { redact } from './modelPrivacy'

// The browser receives single-use selection tokens, never a process ID or HWND.
// Only the authenticated local controller may mint or redeem a selection.
const selections = new Map<string, { ticket: string; until: number }>()
const text = z
  .string()
  .max(256)
  .refine(
    (value) =>
      !/[\p{Cc}\p{Cf}\p{Cs}]|\b(password|passcode|secret|authorization|api[ _-]?key|credentials?|token|otp|cookie|pin|clipboard|bearer)\b|:\/\/|\\\\|[a-z]:[\\/]/iu.test(
        value,
      ) &&
      value === redact(value, '') &&
      !/\d{12}/.test(value),
    'Use a short, single-line message without private details.',
  )
const element = z.string().regex(/^[0-9a-f]{32}$/)
const message = z.discriminatedUnion('type', [
  z.object({ type: z.literal('click'), id: element }).strict(),
  z.object({ type: z.literal('type'), id: element, text }).strict(),
])
const safeLabel = z
  .string()
  .min(1)
  .max(40)
  .refine((value) => text.safeParse(value).success)
const windowList = z
  .array(
    z.object({
      name: safeLabel,
      ticket: z.string().regex(/^[0-9:]{1,150}$/),
    }),
  )
  .max(16)
const view = z.object({
  title: safeLabel,
  text: z
    .string()
    .max(600)
    .transform((value) => redact(value, '')),
  controls: z
    .array(
      z.object({
        id: element,
        label: safeLabel,
        role: z.enum(['button', 'textbox']),
        canType: z.boolean(),
      }),
    )
    .max(48),
})
const reasons = {
  changed: 'The window or its controls changed. Refresh and review the next action.',
  blocked:
    'Choose a visible, standard-permission test window. Close dialogs and keep private content out of the app.',
  unsupported: 'This window has no supported controls. Try Calculator or the practice desk.',
  unavailable:
    'Windows UI Automation is unavailable. Use a local Windows session with Windows PowerShell enabled.',
}
type Problem = keyof typeof reasons
function failure(code: unknown = 'unavailable') {
  return new Error(
    typeof code === 'string' && Object.hasOwn(reasons, code) ? reasons[code as Problem] : reasons.unavailable,
  )
}

// Fixed local script, one private pipe and one bridge per selection. No arguments
// from a model, window, or action ever become command-line or PowerShell code.
function bridge() {
  // Tests may only create the practice form on a separate, non-input desktop.
  const isolated = process.env.LASERLAB_TEST === '1'
  const root = process.env.SystemRoot || 'C:\\Windows'
  const child = spawn(
    join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-STA',
      '-File',
      fileURLToPath(new URL('./windowsUse.ps1', import.meta.url)),
      ...(isolated ? ['-Probe'] : []),
      ...(isolated && process.env.LASERLAB_TEST_WINDOWS_APP === '1' ? ['-Sample'] : []),
    ],
    {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
      env: {
        SystemRoot: root,
        windir: root,
        SystemDrive: process.env.SystemDrive,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
        ProgramFiles: process.env.ProgramFiles,
        USERPROFILE: process.env.USERPROFILE,
      },
    },
  )
  let pending: { ok: (value: unknown) => void; bad: (error: Error) => void } | undefined
  let timer: NodeJS.Timeout | undefined
  let closed = false,
    buffer = ''
  function stop() {
    clearTimeout(timer)
    closed = true
    pending?.bad(failure())
    pending = undefined
    child.stdin.destroy()
    if (child.exitCode === null && !child.killed) child.kill()
  }
  child.on('error', stop).on('exit', stop)
  child.stdin.on('error', stop)
  child.stdout
    .setEncoding('utf8')
    .on('error', stop)
    .on('data', (data: string) => {
      buffer += data
      if (!pending || buffer.length > 32768) return stop()
      if (!buffer.endsWith('\n')) return
      try {
        const reply = JSON.parse(buffer)
        if (reply.ok === true) pending.ok(reply.value)
        else pending.bad(failure(reply.error))
      } catch {
        return stop()
      }
      buffer = ''
      pending = undefined
      clearTimeout(timer)
      timer = setTimeout(stop, 10 * 60 * 1000).unref()
    })
  function request(body: Record<string, unknown>) {
    return new Promise<unknown>((ok, bad) => {
      if (closed || pending) return bad(failure('changed'))
      pending = { ok, bad }
      clearTimeout(timer)
      timer = setTimeout(stop, 12000).unref()
      child.stdin.write(JSON.stringify(body) + '\n', 'utf8')
    })
  }
  return { request, stop }
}

export async function listWindows(): Promise<{ id: string; name: string }[]> {
  if (process.platform !== 'win32' || process.env.LASERLAB_TEST === '1') return []
  const pipe = bridge()
  try {
    const result = windowList.safeParse(await pipe.request({ op: 'list' }))
    if (!result.success) throw failure('blocked')
    const found = result.data
    for (const [key, item] of selections) if (item.until <= Date.now()) selections.delete(key)
    return found.map(({ ticket, name }, i) => {
      if (selections.size >= 128) selections.delete(selections.keys().next().value!)
      const id = randomUUID()
      selections.set(id, { ticket, until: Date.now() + 120_000 })
      return { id, name: name + ' · ' + (i + 1) }
    })
  } finally {
    pipe.stop()
  }
}

export async function openWindowsUse(target: ControlTarget): Promise<Controlled> {
  if (process.platform !== 'win32') throw failure()
  if (target.kind !== 'desk' && target.kind !== 'windows') throw failure('blocked')
  const chosen = target.kind === 'windows' ? selections.get(target.value) : undefined
  if (target.kind === 'windows') {
    selections.delete(target.value)
    if (!chosen || chosen.until <= Date.now()) throw new Error('Select the Windows app again to connect.')
  }
  const pipe = bridge()
  let current: ControlView | undefined
  try {
    await pipe.request(chosen ? { op: 'open', ticket: chosen.ticket } : { op: 'desk' })
  } catch (error) {
    pipe.stop()
    throw error
  }
  return {
    async observe() {
      current = undefined
      const result = view.safeParse(await pipe.request({ op: 'observe' }))
      if (!result.success) throw failure('blocked')
      current = result.data
      return structuredClone(current)
    },
    async act(action) {
      const parsed = message.safeParse(action)
      if (!parsed.success)
        throw new Error(
          'Use an observed button or replace an observed field with up to 256 non-sensitive, single-line characters.',
        )
      const a = parsed.data
      const control = current?.controls.find((item) => item.id === a.id)
      if (!control || (a.type === 'type' ? !control.canType : control.role !== 'button'))
        throw failure('changed')
      current = undefined
      await pipe.request({ op: a.type, id: a.id, ...(a.type === 'type' ? { text: a.text } : {}) })
    },
    async close() {
      current = undefined
      pipe.stop()
    },
  }
}
