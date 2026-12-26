import { createContext, useContext, type ReactNode } from 'react'
import type { Run, State, Device, Project, Sample } from '../shared'
import {
  Monitor,
  Tablet,
  Smartphone,
  CheckCircle2,
  CircleDashed,
  AlertCircle,
  LoaderCircle,
} from 'lucide-react'
export const context = createContext<{
  state: State
  run?: Run
  project?: Project
  selection: string
  pick: (s: string) => void
  device: Device
  setDevice: (d: Device) => void
  view: string
  go: (v: string) => void
  select: (p: string, id?: string, v?: string) => void
  modal: (v: string) => void
  refresh: () => void
  error: (s: string) => void
}>(null!)
export const useLab = () => useContext(context)
export const uid = (id: string) => id.slice(0, 8).toUpperCase()
export const date = (t: number) =>
  new Date(t).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
export const money = (n: number) => '$' + n.toFixed(n > 0 && n < 0.01 ? 6 : 2)
export function workspaceFunds({ settings, spent, reserved }: State) {
  return settings.budget === null
    ? 'No workspace spending limit'
    : money(Math.max(0, settings.budget - spent - reserved)) + ' left in workspace'
}
export async function api<T = any>(path: string, data?: unknown, signal?: AbortSignal): Promise<T> {
  const r = await fetch(
    path.startsWith('/') ? path : '/api/' + path,
    data === undefined
      ? { signal }
      : {
          method: 'POST',
          signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data),
        },
  )
  if (!r.ok)
    throw Error(r.status === 401 ? 'locked' : (await r.json().catch(() => null))?.error || 'Request failed.')
  return r.json()
}
export const base = (r: Run) => '/api/runs/' + r.id
export const img = (r: Run, s: Pick<Sample, 'screenshot'>) => base(r) + '/evidence/' + s.screenshot
export function Panel({
  title,
  tools,
  children,
  extra = '',
}: {
  title: string
  tools?: ReactNode
  children: ReactNode
  extra?: string
}) {
  return (
    <section className={'panel ' + extra}>
      <div className="panelhead spread">
        <h2>{title}</h2>
        {tools}
      </div>
      {children}
    </section>
  )
}
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <CircleDashed />
      <h3>{title}</h3>
      {children}
    </div>
  )
}
export function Status({ status }: { status: string }) {
  const color = ['completed', 'verified', 'accepted'].includes(status)
    ? 'green'
    : ['running', 'queued', 'cancelling'].includes(status)
      ? 'blue'
      : status === 'partial'
        ? 'amber'
        : ['failed', 'rejected'].includes(status)
          ? 'red'
          : 'muted'
  const Icon = color === 'green' ? CheckCircle2 : color === 'blue' ? LoaderCircle : AlertCircle
  return (
    <span className={'status ' + color}>
      <Icon />
      {status}
    </span>
  )
}
export const devIcons = { desktop: Monitor, tablet: Tablet, mobile: Smartphone }
export function Devices() {
  const { run, device, setDevice } = useLab()
  return (
    <div className="switch">
      {run?.plan.devices.map((d) => {
        const Icon = devIcons[d]
        return (
          <button title={d} aria-label={d} aria-pressed={d === device} key={d} onClick={() => setDevice(d)}>
            <Icon />
          </button>
        )
      })}
    </div>
  )
}
export function Select({
  values,
  onChange,
  value,
  label,
}: {
  values: string[]
  onChange: (s: string) => void
  value: string
  label: string
}) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      {values.map((v) => (
        <option key={v}>{v}</option>
      ))}
    </select>
  )
}
