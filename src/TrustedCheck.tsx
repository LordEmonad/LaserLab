import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, FolderCode, Play, ShieldAlert, ShieldCheck } from 'lucide-react'
import type { Command, Job, TrustedReview } from '../work'
import { api } from './context'
import './trustedCheck.css'

const invocation = (command: Command) =>
  command.argv.map((arg) => (arg.includes(' ') ? '"' + arg + '"' : arg)).join(' ')

export function TrustedCheck({
  project,
  pending,
  run,
  children,
}: {
  project?: string
  pending: boolean
  run: (action: string, input: object) => Promise<void>
  children: ReactNode
}) {
  const [host, setHost] = useState(false)
  const [review, setReview] = useState<TrustedReview>()
  const [seconds, setSeconds] = useState(120)
  const [index, choose] = useState(0)
  const [trust, consent] = useState(false)
  const [loading, setLoading] = useState(false)
  const [issue, warn] = useState('')
  const command = review?.commands[index]
  const scope = command?.trusted
  const locked = pending || loading
  function reset() {
    choose(0)
    consent(false)
    setReview(undefined)
    warn('')
  }
  async function scan() {
    if (locked || !project) return
    reset()
    setLoading(true)
    try {
      setReview(await api<TrustedReview>('work/trusted-review', { project, seconds }))
    } catch (e) {
      warn((e as Error).message)
    } finally {
      setLoading(false)
    }
  }
  async function start() {
    if (!review || !command || !trust || locked || !host || !project) return
    reset()
    await run('trusted-run', {
      project,
      ticket: review.ticket,
      task: command.task,
      hash: command.hash,
      trust: true,
      approve: true,
    })
  }
  return (
    <>
      <div className="checkModes" role="group" aria-label="Execution mode">
        <button
          aria-pressed={!host}
          disabled={locked}
          className={!host ? 'on' : ''}
          onClick={() => {
            reset()
            setHost(false)
          }}
        >
          <ShieldCheck />
          Isolated checks
        </button>
        <button
          aria-pressed={host}
          disabled={locked || !project}
          className={host ? 'on' : ''}
          onClick={() => {
            reset()
            setHost(true)
          }}
        >
          <FolderCode />
          Trusted project scripts
        </button>
      </div>
      {!host ? (
        children
      ) : (
        <>
          <div className="hostWarning">
            <strong>
              <ShieldAlert />
              Runs on this computer as your user
            </strong>
            Scripts can access the network, read private files and modify files outside this folder. Changes
            persist. Only run code and dependencies you trust.
          </div>
          <div className="toolRow hostSelect">
            <label>
              Time limit
              <select
                disabled={locked}
                value={seconds}
                onChange={(e) => {
                  reset()
                  setSeconds(+e.target.value)
                }}
              >
                {[5, 30, 60, 120, 300, 600].map((t) => (
                  <option value={t} key={t}>
                    {t < 60 ? t + ' seconds' : t === 60 ? '1 minute' : t / 60 + ' minutes'}
                  </option>
                ))}
              </select>
            </label>
            <button disabled={locked} onClick={scan}>
              {loading ? 'Reading project…' : review ? 'Refresh script review' : 'Review project scripts'}
            </button>
          </div>
          {issue && (
            <small role="alert" className="bad">
              {issue}
            </small>
          )}
          {!command && (
            <small>
              {review ? 'No eligible scripts found. ' : ''}Reads test, build, lint and typecheck from the root
              package.json. Node uses installed tools and skips pre/post hooks. No dependency installation by
              LaserLab.
            </small>
          )}
          {review && command && scope && (
            <>
              <label>
                Package script
                <select
                  value={index}
                  disabled={locked}
                  onChange={(e) => {
                    consent(false)
                    choose(+e.target.value)
                  }}
                >
                  {review.commands.map((c, i) => (
                    <option value={i} key={c.task}>
                      {c.argv[2]}
                    </option>
                  ))}
                </select>
              </label>
              <pre aria-label="Command and package script">
                {invocation(command)}
                {'\n\n'}
                {command.script}
              </pre>
              <details>
                <summary>
                  {command.count} reviewed source files · {command.excluded} excluded ·{' '}
                  {scope.source.slice(0, 12)}
                  <ChevronDown />
                </summary>
                <pre>{scope.source + '\n\n' + review.files.join('\n')}</pre>
              </details>
              <small>
                LaserLab rechecks the listed files before launch. Dependencies and excluded files remain
                accessible and may change. Script output stays in local history with best-effort masking.
                Output limit 1 MiB. Approve within five minutes.
              </small>
              <label className="inlineCheck hostTrust">
                <input
                  type="checkbox"
                  checked={trust}
                  disabled={locked}
                  onChange={(e) => consent(e.target.checked)}
                />
                <span>
                  I trust this script and its dependencies to run in <code>{scope.folder}</code>
                </span>
              </label>
              <button className="primary" disabled={!trust || locked} onClick={start}>
                <Play />
                Run {command.argv[2]} once · {scope.seconds} s
              </button>
            </>
          )}
        </>
      )}
    </>
  )
}

export function ScriptOutput({ job }: { job: Job }) {
  const command = job.command!
  const output = useRef<HTMLPreElement>(null)
  const follow = useRef(true)
  useLayoutEffect(() => {
    const el = output.current
    if (el && follow.current) el.scrollTop = el.scrollHeight
  }, [job.log])
  return (
    <>
      <small>
        {command.trusted!.folder} · {command.trusted!.seconds} s limit
      </small>
      <code>{invocation(command)}</code>
      <pre
        className="hostLog"
        aria-label="Project script output"
        aria-live="polite"
        ref={output}
        onScroll={(e) => {
          const el = e.currentTarget
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 36
        }}
      >
        {job.log || 'Waiting in queue…'}
      </pre>
      <details>
        <summary>
          Reviewed script and source hash <ChevronDown />
        </summary>
        <pre>{command.script + '\n\n' + command.trusted!.source}</pre>
      </details>
    </>
  )
}
