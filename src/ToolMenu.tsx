import { useEffect, useState } from 'react'
import { ArrowUpRight, Search, ArrowUpLeft, CreditCard, ListChecks, ArrowRight } from 'lucide-react'
import type { ImgnSettings } from '../imgn'
import { tools, type WorkspaceTool } from '../workspaceTools'
import { api, useLab, workspaceFunds } from './context'
import './toolMenu.css'

export function Usage({
  imgn,
  includeBalance,
  settings,
}: {
  imgn?: ImgnSettings
  includeBalance: boolean
  settings: () => void
}) {
  const { state } = useLab()
  const [balance, read] = useState<number>()
  const [failed, warn] = useState(false)
  const enabled = !!imgn?.enabled && !!imgn.configured
  useEffect(() => {
    if (!enabled || !includeBalance) return
    const abort = new AbortController()
    api<{ credits: number }>('imgn/balance', undefined, abort.signal)
      .then((r) => read(r.credits))
      .catch(() => {
        if (!abort.signal.aborted) warn(true)
      })
    return () => abort.abort()
  }, [enabled, includeBalance, imgn?.revision])
  return (
    <div className="llUsage">
      <section>
        <strong>
          <ListChecks />
          Fortytwo
        </strong>
        <span>
          Estimated usage <b>${state.spent.toFixed(6)}</b>
        </span>
        <span>
          Reserved <b>${state.reserved.toFixed(6)}</b>
        </span>
        <small>
          {workspaceFunds(state)} ·{' '}
          {state.settings.perRun === null ? 'No per-run cap' : '$' + state.settings.perRun + ' per run'}
        </small>
      </section>
      <section>
        <strong>
          <CreditCard />
          imgnAI
        </strong>
        <span>
          Used here <b>{imgn?.spent ?? 0} credits</b>
        </span>
        <span>
          Reserved <b>{imgn?.reserved ?? 0} credits</b>
        </span>
        {enabled && includeBalance && (
          <span role="status">
            Account balance{' '}
            <b>{failed ? 'Unavailable' : balance === undefined ? 'Checking…' : balance + ' credits'}</b>
          </span>
        )}
        <small>
          {!enabled
            ? 'Connection unavailable'
            : imgn?.creditLimit == null
              ? 'No workspace credit cap'
              : imgn.creditLimit + ' credit limit'}
        </small>
      </section>
      <small>Usage includes this workspace’s history. Reservations cover pending or unconfirmed usage.</small>
      <button onClick={settings}>
        Spending settings <ArrowRight />
      </button>
    </div>
  )
}
const examples: [string, string][] = [
  ['Create an image', 'Make a poster for a night ferry in thick fog with one amber light. No text.'],
  ['Direct a video', 'Make a 5-second video of a night ferry in one continuous shot with water sounds.'],
  ['Produce music', 'Make an original instrumental for a night ferry with sparse piano and muted drums.'],
  ['Schedule a routine', 'Run the project checks every weekday at 9am for 5 runs.'],
  ['Research online', 'Search the web for '],
  ['Compare answers', 'Ask all three models: '],
  ['Drive the browser', 'Use the practice browser to type Nova into Pilot name and select Europa.'],
]
const groups: [string, WorkspaceTool[]][] = [
  [
    'Work',
    [
      'folder',
      'files',
      'preview',
      'pinpoint',
      'checks',
      'diff',
      'apply',
      'undo',
      'branches',
      'replay',
      'history',
      'routines',
    ],
  ],
  ['Media', ['library', 'studio', 'gallery', 'recent', 'review']],
  [
    'Chat',
    [
      'search',
      'voice',
      'attach',
      'models',
      'web',
      'compare',
      'team',
      'permissions',
      'usage',
      'settings',
      'export',
      'options',
    ],
  ],
  ['Control', ['browser', 'computer']],
  [
    'Audits',
    [
      'audit',
      'evidence',
      'projects',
      'overview',
      'live',
      'findings',
      'performance',
      'visual',
      'experiments',
      'benchmarks',
      'reports',
      'ecosystem',
    ],
  ],
]
export function ToolMenu({
  choose,
  insert,
}: {
  choose: (name: WorkspaceTool) => void
  insert: (s: string) => void
}) {
  const [query, filter] = useState('')
  const match = (s: string) => s.toLowerCase().includes(query.trim().toLowerCase())
  const rows = groups
    .map(([label, items]) => ({
      label,
      items: items.filter((item) => match(label + ' ' + tools[item] + ' ' + item)),
    }))
    .filter((g) => g.items.length)
  return (
    <>
      <label className="llToolFind">
        <Search />
        <input
          autoFocus={matchMedia('(pointer:fine)').matches}
          type="search"
          aria-label="Filter tools"
          placeholder="Find a tool"
          value={query}
          onChange={(e) => filter(e.target.value)}
        />
      </label>
      <div className="llTools">
        {!query && (
          <>
            <h3>Try a request</h3>
            {examples.map(([label, prompt]) => (
              <button key={label} onClick={() => insert(prompt)}>
                {label}
                <ArrowUpLeft />
              </button>
            ))}
          </>
        )}
        {rows.map(({ label, items }) => (
          <section key={label}>
            <h3>{label}</h3>
            {items.map((item) => (
              <button key={item} onClick={() => choose(item)}>
                {tools[item]}
                <ArrowUpRight />
              </button>
            ))}
          </section>
        ))}
        {!rows.length && <small>No tools matched. Try a different name.</small>}
      </div>
    </>
  )
}
