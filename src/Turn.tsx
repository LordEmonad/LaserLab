import './activity.css'
import './finish.css'
import { chatProvider, exemptChat, isLocalChat } from '../chatRouting'
import { ImgnTurn } from './ImgnTurn'
import { Fragment, useEffect, useMemo, useState, useRef, type ReactNode } from 'react'
import {
  Check,
  CircleAlert,
  CircleCheck,
  Clock3,
  CornerDownRight,
  History,
  ListChecks,
  Play,
  ChevronDown,
  Copy,
  FileText,
  FileCode2,
  RotateCcw,
  ArrowUpRight,
  Globe2,
  GitBranch,
  LoaderCircle,
  FolderGit2,
  MessageSquareDiff,
  CalendarClock,
  PencilLine,
  Download,
} from 'lucide-react'
import Markdown from 'react-markdown'
import gfm from 'remark-gfm'
import { PlayResults } from './Playtest'
import { claimsSaved, runSummary, type ChatTurn, type Conversation, type CodePatch } from '../chat'
import { api, useLab } from './context'
import { detectLang, highlight, type Token } from './highlight'
import './todos.css'

export function download(name: string, content: string) {
  const href = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = href
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(href), 3000)
}
function CopyButton({ get, label }: { get: () => string; label: string }) {
  const [done, set] = useState(false)
  const { error } = useLab()
  return (
    <button
      className="quiet"
      title={label}
      aria-label={label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(get())
          set(true)
          setTimeout(() => set(false), 1600)
        } catch {
          error('Clipboard unavailable. Select and copy the text.')
        }
      }}
    >
      {done ? <Check /> : <Copy />}
    </button>
  )
}
function Snippet({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLPreElement>(null)
  return (
    <div className="snippet">
      <CopyButton label="Copy code" get={() => ref.current?.textContent ?? ''} />
      <pre ref={ref}>{children}</pre>
    </div>
  )
}
function Tokens({ tokens }: { tokens: Token[] }) {
  return (
    <>
      {tokens.map((token, i) =>
        token.kind === 'plain' ? (
          token.text
        ) : (
          <span key={i} className={'hl-' + token.kind}>
            {token.text}
          </span>
        ),
      )}
    </>
  )
}
function HighlightedCode({ code, lang }: { code: string; lang?: string }) {
  const lines = useMemo(() => highlight(code, lang), [code, lang])
  return (
    <>
      {lines.map((tokens, i) => (
        <Fragment key={i}>
          {i > 0 && '\n'}
          <Tokens tokens={tokens} />
        </Fragment>
      ))}
    </>
  )
}
function fileCount(count: number) {
  return count + (count === 1 ? ' file' : ' files')
}

// An interrupted stream can lack final usage even after showing real output.
export function estimatedCharge(usage: ChatTurn['usage']) {
  if (usage.hold && !usage.cost) return 'Cost unknown'
  return '$' + usage.cost.toFixed(6) + (usage.hold ? ' est. so far' : ' est.')
}

function Steering({ t, id }: { t: ChatTurn; id: string }) {
  const { state, error } = useLab()
  const [removing, setRemoving] = useState('')
  async function withdraw(instruction: string) {
    setRemoving(instruction)
    try {
      await api('chat/' + id + '/withdraw', { turn: t.id, instruction })
    } catch (e) {
      error((e as Error).message)
    } finally {
      setRemoving('')
    }
  }
  return (
    <div className="steeringHistory" role="log" aria-label="Steering instructions">
      {t.steering?.map((s) => {
        const status = s.uncertain
          ? 'Delivery unconfirmed'
          : s.live && s.picked
            ? 'Picked up live'
            : s.picked
              ? 'Picked up'
              : t.end
                ? 'Undelivered'
                : s.sending
                  ? 'Sending'
                  : 'Queued'
        return (
          <div className="steerUpdate" key={s.id}>
            <CornerDownRight />
            <div>
              <div className="steerText">{s.text}</div>
              <small className={s.picked ? 'green' : t.end ? 'amber' : ''}>
                {s.picked ? <Check /> : t.end ? <CircleAlert /> : <Clock3 />}
                <span>{status}</span>
                {s.uncertain
                  ? ' · Check the result before sending again'
                  : s.picked || (s.sending && !t.end)
                    ? s.call
                      ? ' · Request ' + s.call
                      : ''
                    : t.end
                      ? ' · Reply ended before delivery'
                      : ' · After this response'}
              </small>
              {!s.picked && !s.sending && !s.uncertain && !t.end && state.withdrawSteering && (
                <button
                  type="button"
                  className="withdrawSteer"
                  disabled={!!removing}
                  onClick={() => void withdraw(s.id)}
                >
                  {removing === s.id ? 'Withdrawing…' : 'Withdraw'}
                </button>
              )}
            </div>
            <CopyButton label="Copy steering instruction" get={() => s.text} />
          </div>
        )
      })}
    </div>
  )
}

type Draft = Pick<CodePatch, 'diff' | 'paths'>

type DiffEntry = {
  kind: 'added' | 'removed' | 'context' | 'note'
  prefix: string
  tokens: Token[]
}
type DiffHunk = { header: string; lines: DiffEntry[] }
type DiffFile = { path: string; plus: number; minus: number; hunks: DiffHunk[] }
type PatchLines = {
  plus: number
  minus: number
  groups: { style: string; text: string }[]
  files: DiffFile[] | null
}

function langFromPath(path: string): string | undefined {
  const ext = /\.([A-Za-z0-9]+)$/.exec(path)?.[1].toLowerCase()
  if (ext === 'ts' || ext === 'tsx' || ext === 'mts' || ext === 'cts') return 'ts'
  if (ext === 'js' || ext === 'jsx' || ext === 'mjs' || ext === 'cjs') return 'js'
  if (ext === 'html' || ext === 'htm' || ext === 'xml' || ext === 'svg') return 'html'
  if (ext === 'css' || ext === 'scss') return 'css'
  if (ext === 'json') return 'json'
  if (ext === 'py') return 'python'
  if (ext === 'sh' || ext === 'bash' || ext === 'zsh') return 'shell'
  return undefined
}

function headerPath(line: string): string {
  let path = line.slice(4)
  const tab = path.indexOf('\t')
  if (tab >= 0) path = path.slice(0, tab)
  path = path.trim()
  if (path.length >= 2 && path.startsWith('"') && path.endsWith('"')) path = path.slice(1, -1)
  return path
}

function diffPath(line: string): string {
  const path = headerPath(line)
  return path === '/dev/null' ? '' : path.replace(/^[ab]\//, '')
}

function hunkRemaining(header: string): { old: number; next: number } {
  const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(header)
  if (!match) return { old: Number.POSITIVE_INFINITY, next: Number.POSITIVE_INFINITY }
  return {
    old: match[2] === undefined ? 1 : Number(match[2]),
    next: match[4] === undefined ? 1 : Number(match[4]),
  }
}

function diffEntry(kind: DiffEntry['kind'], raw: string, lang: string | undefined): DiffEntry {
  if (kind === 'note') return { kind, prefix: '', tokens: [{ text: raw, kind: 'plain' }] }
  const prefix = kind === 'added' ? '+' : kind === 'removed' ? '-' : raw.startsWith(' ') ? ' ' : ''
  const content = prefix ? raw.slice(1) : raw
  return { kind, prefix, tokens: highlight(content, lang)[0] ?? [] }
}

function structuredFiles(raw: string[]): DiffFile[] | null {
  const files: DiffFile[] = []
  let gitPath: string | undefined
  let i = 0
  while (i < raw.length) {
    const line = raw[i]
    if (line.startsWith('diff --git ')) {
      const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(line)
      gitPath = match ? match[2] : undefined
      i++
      continue
    }
    if (line.startsWith('--- ') && raw[i + 1]?.startsWith('+++ ')) {
      const path = diffPath(raw[i + 1]) || diffPath(line) || gitPath || 'diff'
      gitPath = undefined
      i += 2
      const file: DiffFile = { path, plus: 0, minus: 0, hunks: [] }
      const lang = langFromPath(path)
      while (i < raw.length) {
        const current = raw[i]
        if (current.startsWith('diff --git ')) break
        if (current.startsWith('--- ') && raw[i + 1]?.startsWith('+++ ')) break
        if (current.startsWith('@@')) {
          const remaining = hunkRemaining(current)
          const hunk: DiffHunk = { header: current, lines: [] }
          i++
          while (i < raw.length) {
            const body = raw[i]
            if (body.startsWith('\\')) {
              hunk.lines.push(diffEntry('note', body, lang))
              i++
              continue
            }
            if (remaining.old <= 0 && remaining.next <= 0) break
            if (body.startsWith('@@') || body.startsWith('diff --git ')) break
            if (
              remaining.old === Number.POSITIVE_INFINITY &&
              body.startsWith('--- ') &&
              raw[i + 1]?.startsWith('+++ ')
            )
              break
            if (body.startsWith('+')) {
              remaining.next--
              file.plus++
              hunk.lines.push(diffEntry('added', body, lang))
              i++
              continue
            }
            if (body.startsWith('-')) {
              remaining.old--
              file.minus++
              hunk.lines.push(diffEntry('removed', body, lang))
              i++
              continue
            }
            if (body.startsWith(' ') || body === '') {
              remaining.old--
              remaining.next--
              hunk.lines.push(diffEntry('context', body, lang))
              i++
              continue
            }
            break
          }
          file.hunks.push(hunk)
          continue
        }
        if (current === '') {
          i++
          continue
        }
        i++
      }
      files.push(file)
      continue
    }
    i++
  }
  return files.length ? files : null
}

function patchLines(diff: string): PatchLines {
  let plus = 0,
    minus = 0
  const groups: { style: string; text: string }[] = []
  const raw = diff.split('\n')
  for (const line of raw) {
    let style = ''
    if (/^(?:--- |\+\+\+ |@@)/.test(line)) style = 'hunk'
    else if (line.startsWith('+')) {
      plus++
      style = 'added'
    } else if (line.startsWith('-')) {
      minus++
      style = 'removed'
    }
    const prev = groups.at(-1)
    if (prev?.style === style) prev.text += '\n' + line
    else groups.push({ style, text: line })
  }
  return { plus, minus, groups, files: structuredFiles(raw) }
}

function DiffView({ label, lines }: { label: string; lines: PatchLines }) {
  return (
    <div className="patchScroll" tabIndex={0} role="region" aria-label={label}>
      {lines.files ? (
        <div className="diffFiles">
          {lines.files.map((file, i) => (
            <section key={i} className="diffFile">
              <div className="diffFileHead">
                <span className="diffFilePath">{file.path}</span>
                <span className="diffFileCount">
                  <span className="green">+{file.plus}</span> <span className="red">−{file.minus}</span>
                </span>
              </div>
              {file.hunks.map((hunk, j) => (
                <div key={j} className="diffHunk">
                  <pre className="hunk">{hunk.header}</pre>
                  {hunk.lines.map((line, k) => (
                    <pre key={k} className={'diffLine ' + line.kind}>
                      {line.prefix}
                      {!line.prefix && !line.tokens.length ? ' ' : <Tokens tokens={line.tokens} />}
                    </pre>
                  ))}
                </div>
              ))}
            </section>
          ))}
        </div>
      ) : (
        lines.groups.map((group, i) => (
          <pre key={i} className={group.style}>
            {group.text || ' '}
          </pre>
        ))
      )}
    </div>
  )
}

function EarlierDraft({ previous, index, current }: { previous: Draft; index: number; current?: Draft }) {
  const [open, setOpen] = useState(false)
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <History />
        <span>
          {current ? 'Compare earlier draft ' : 'Earlier draft '}
          {index + 1} · {previous.paths.length ? fileCount(previous.paths.length) : 'Copy only'}
        </span>
        <ChevronDown />
      </summary>
      {open && (
        <>
          <small>The earlier draft was set aside after steering. It was never applied.</small>
          <div className="revisionGrid">
            {[previous, current].map(
              (d, i) =>
                d && (
                  <div key={i}>
                    <b>{i ? 'Latest draft' : 'Earlier draft'}</b>
                    <div className="mono">{d.paths.join(' · ')}</div>
                    <DiffView lines={patchLines(d.diff)} label={i ? 'Latest diff' : 'Earlier diff'} />
                  </div>
                ),
            )}
          </div>
        </>
      )}
    </details>
  )
}

function NoDraft({ t }: { t: ChatTurn }) {
  const attempted = t.status === 'No draft created' || !!t.priorDrafts?.length
  return (
    <div className="finishReport finishBrief" role="group" aria-label="Finish report">
      <FileText />
      <div>
        <strong>{t.error ? t.status : attempted ? 'No draft created' : 'Read only'}</strong>
        <small>
          No files written · {t.priorDrafts?.length ? 'Earlier drafts set aside' : 'No draft checks run'}
        </small>
      </div>
    </div>
  )
}

function DraftChecks({ patch }: { patch: CodePatch }) {
  if (!patch.checks.length) return <small className="amber">No draft checks run</small>
  const count = (status: string) => patch.checks.filter((r) => r.after === status).length
  const passed = count('passed'),
    failed = count('failed'),
    skipped = count('skipped')
  return (
    <details className="finishChecks">
      <summary>
        <ListChecks />
        <span>
          Local checks
          <span className="finishCounts">
            {passed > 0 && <span className="green">{passed} passed</span>}
            {failed > 0 && <span className="red">{failed} failed</span>}
            {skipped > 0 && <span className="amber">{skipped} skipped</span>}
          </span>
        </span>
        <ChevronDown />
      </summary>
      <small>
        In-memory findings · {patch.baseline} before → {patch.candidate} in the draft
      </small>
      {patch.checks.map((r, i) => (
        <div key={i} className="diagnostic">
          <b>{r.name}</b> · {r.before} → {r.after}
          <small>{r.detail}</small>
        </div>
      ))}
    </details>
  )
}

function outcomeLabel(patch: CodePatch) {
  if (patch.blocked) return 'Draft blocked'
  if (patch.state === 'undone') return 'Undone'
  if (patch.state === 'applied') return patch.copy ? 'Copy created' : 'Applied'
  if (patch.copy && !patch.paths.length) return 'Copy only · no code changes'
  return patch.copy ? 'Proposed changes in a test copy' : 'Proposed changes'
}

export function Review({
  patch,
  apply,
  root,
  disabled,
  onPreview,
  previewDuringReply,
  tested,
  request,
}: {
  patch: CodePatch
  apply: () => void
  root?: string
  disabled: boolean
  onPreview?: () => void
  previewDuringReply?: boolean
  tested?: boolean
  request?: 'apply' | 'undo' | 'diff'
}) {
  const [open, set] = useState(request === 'apply' || request === 'undo')
  const copyOnly = !!patch.copy && !patch.paths.length
  const applied = patch.state === 'applied'
  const undone = patch.state === 'undone'
  const label = applied ? 'Undo changes' : patch.copy ? 'Create test copy' : 'Apply changes'
  const { error, refresh } = useLab()
  const [url, setUrl] = useState('')
  const lines = useMemo(() => patchLines(patch.diff), [patch.diff])
  const previewable =
    !!patch.copy ||
    (patch.previewable !== false &&
      patch.paths.every((p) => /\.(?:html?|css|[mc]?js|svg|json|webmanifest)$/i.test(p)))
  const play = previewable && patch.state === 'pending' && onPreview
  const count = fileCount(patch.paths.length)
  const outcome = outcomeLabel(patch)
  const summary = copyOnly
    ? applied
      ? 'Copy only · No code changes'
      : 'No files written'
    : undone
      ? 'Original state restored for ' + count
      : applied
        ? count + ' changed' + (patch.copy ? ' in the copy' : '')
        : count + ' in draft · No files written'
  return (
    <div className="draftPatch finishReport" role="group" aria-label="Finish report">
      <div className="finishHead">
        <div className={'finishMark ' + (patch.blocked ? 'amber' : applied ? 'green' : 'cyan')}>
          {patch.blocked ? (
            <CircleAlert />
          ) : applied ? (
            <CircleCheck />
          ) : undone ? (
            <RotateCcw />
          ) : copyOnly ? (
            <Copy />
          ) : (
            <FileCode2 />
          )}
        </div>
        <div>
          <strong>{outcome}</strong>
          <small>{summary}</small>
        </div>
        {!copyOnly && (
          <span className="mono">
            <span className="green">+{lines.plus}</span> <span className="red">−{lines.minus}</span>
          </span>
        )}
      </div>
      {patch.copy && (
        <div className="copyInfo">
          <strong>{patch.copy.name}</strong>
          <small>
            {root
              ? root + (root.includes('\\') ? '\\' : '/') + patch.copy.name
              : 'Original project unavailable'}
          </small>
          <small>
            {patch.copy.count} static files · {patch.copy.assets} assets ·{' '}
            {(patch.copy.bytes / 1048576).toFixed(2)} MiB
          </small>
          {!!patch.copy.masked.length && (
            <small>
              Credentials removed from {patch.copy.masked.join(', ')}. Online features may be unavailable.
            </small>
          )}
          {!!patch.copy.omitted.length && (
            <details>
              <summary>
                Excluded files <ChevronDown />
              </summary>
              <small>{patch.copy.omitted.join(', ')}</small>
            </details>
          )}
          <small>Original files stay in place. Delete the independent copy manually when finished.</small>
          {applied && patch.copy.project && (
            <div className="reviewActions">
              {url ? (
                <a href={url} target="_blank" rel="noreferrer">
                  Open preview ↗
                </a>
              ) : (
                <button
                  onClick={() =>
                    api('chat/project/' + patch.copy!.project + '/preview', {})
                      .then(({ url }) => setUrl(url))
                      .catch((e) => error(e.message))
                  }
                >
                  Start 15 min preview
                </button>
              )}
              <button
                className="primary"
                onClick={() => {
                  refresh()
                  sessionStorage.setItem('llHandoff', JSON.stringify({ project: patch.copy!.project }))
                  sessionStorage.removeItem('laserlab.conversation')
                  location.reload()
                }}
              >
                New chat in copy
              </button>
            </div>
          )}
        </div>
      )}
      {!patch.copy && !!patch.directories?.length && (
        <small>New folders · {patch.directories.join(', ')}</small>
      )}
      {!copyOnly && (
        <details
          className="finishChanges"
          open={!!request || (lines.plus + lines.minus <= 10 && patch.diff.length < 1400)}
        >
          <summary>
            <FileCode2 />
            <span className="mono">{patch.paths.join(' · ')}</span>
            <ChevronDown />
          </summary>
          <DiffView lines={lines} label="Proposed diff" />
        </details>
      )}
      <DraftChecks patch={patch} />
      {!undone && !patch.blocked && (
        <small className="finishNext">
          {previewDuringReply && play
            ? 'You can play this draft while the reply finishes. Applying changes unlocks afterward.'
            : copyOnly
              ? 'Check that the copy loads and its assets work.'
              : play
                ? tested
                  ? 'Desktop and phone runs are recorded above. Review the draft before applying.'
                  : 'Play the draft before approving. In-memory checks can’t verify the browser experience.'
                : 'Verify the behavior in the full project. Local checks run in memory.'}
        </small>
      )}
      {patch.notes.map((n) => (
        <small className="amber" key={n}>
          {n}
        </small>
      ))}
      {patch.blocked ? (
        <p className="amber">{patch.blocked}</p>
      ) : (
        patch.state !== 'undone' &&
        !(patch.copy && applied) && (
          <div className="reviewActions">
            {!open ? (
              <>
                {play && (
                  <button
                    className="playDraft"
                    disabled={(disabled && !previewDuringReply) || !root}
                    onClick={play}
                  >
                    <Play />
                    Play draft
                  </button>
                )}
                <button
                  disabled={disabled || !root}
                  onClick={() => set(true)}
                  className={applied ? '' : 'primary'}
                >
                  {applied ? <RotateCcw /> : <Check />}
                  {label}
                </button>
                {!copyOnly && (
                  <button className="quiet" onClick={() => download('laserlab.patch', patch.diff)}>
                    <Download />
                    Diff
                  </button>
                )}
              </>
            ) : (
              <>
                <small>
                  {patch.copy
                    ? 'Create this new test folder under'
                    : applied
                      ? 'Restore the original files in'
                      : 'Write the changes to'}{' '}
                  {root}? {applied ? 'This removes files created by the draft.' : ''}
                </small>
                <button onClick={() => set(false)}>Cancel</button>
                <button
                  disabled={disabled}
                  className="primary"
                  onClick={() => {
                    set(false)
                    apply()
                  }}
                >
                  Confirm {applied ? 'undo' : 'apply'}
                </button>
              </>
            )}
          </div>
        )
      )}
    </div>
  )
}
export function Answer({ text }: { text: string }) {
  return (
    <div className="markdown">
      <Markdown
        remarkPlugins={[gfm]}
        skipHtml
        components={{
          img: ({ alt }) => <em>{alt}</em>,
          pre: ({ children }) => <Snippet>{children}</Snippet>,
          code: ({ className, children }) => {
            const lang = detectLang(className)
            if (!lang || typeof children !== 'string') return <code className={className}>{children}</code>
            return (
              <code className={className}>
                <HighlightedCode code={children} lang={lang} />
              </code>
            )
          },
          a: ({ href, children }) =>
            href && /^https?:\/\//i.test(href) ? (
              <a target="_blank" rel="noreferrer" href={href}>
                {children}
              </a>
            ) : (
              <span>{children}</span>
            ),
        }}
      >
        {text}
      </Markdown>
    </div>
  )
}
function Timeline({ t }: { t: ChatTurn }) {
  const [now, tick] = useState(Date.now)
  const scroll = useRef<HTMLDivElement>(null),
    follow = useRef(true)
  useEffect(() => {
    const el = scroll.current
    if (el && follow.current && !t.end) el.scrollTop = el.scrollHeight
  }, [t])
  useEffect(() => {
    if (t.end) return
    const timer = window.setInterval(() => tick(Date.now()), 500)
    return () => clearInterval(timer)
  }, [t.end])
  const events = t.activity ?? []
  const span = (at: number) => {
    const elapsed = Math.max(0, at - t.start) / 1000
    return elapsed < 60
      ? elapsed.toFixed(1) + 's'
      : Math.floor(elapsed / 60) + 'm ' + Math.floor(elapsed % 60) + 's'
  }
  const latest = events.at(-1)
  const status = t.patch && t.patch.state !== 'pending' ? outcomeLabel(t.patch) : t.status
  const provider = chatProvider(t.model)
  // Keepalives can arrive for minutes before the first model update. Measure
  // silence from this request, even after a tool call earlier in the turn.
  const streaming =
    !t.end &&
    !t.imgn &&
    [
      'Waiting for output',
      'Model processing',
      'Preparing response',
      'Receiving tool call',
      'Writing reply',
    ].includes(t.status)
  const since = streaming
    ? (t.lastOutput ??
      (t.status === 'Waiting for output'
        ? events.findLast((row) => row.label === 'Stream connected')?.at
        : undefined))
    : undefined
  const seconds = since === undefined ? 0 : Math.max(0, Math.floor((now - since) / 1000))
  const quiet = seconds >= 45
  const lastUpdate = Math.max(
    latest?.at ?? t.start,
    streaming ? (t.lastOutput ?? (t.status === 'Waiting for output' ? 0 : (t.lastPacket ?? 0))) : 0,
  )
  const recentPacket = !!t.lastPacket && now - t.lastPacket < 30000
  const duration = (seconds >= 60 ? Math.floor(seconds / 60) + 'm ' : '') + (seconds % 60) + 's'
  const progress = runSummary(t)
  const age = t.lastOutput ? Math.max(0, Math.floor((now - t.lastOutput) / 1000)) : undefined
  const live = !t.end && !t.imgn && !t.team
  return (
    <>
      {live && (
        <section aria-label="Live progress" className={'liveRun' + (quiet ? ' stillRun' : '')}>
          <div className="liveRunTitle">
            <span className="liveDot" />
            <b>{quiet ? 'Waiting for output' : progress.stage}</b>
            <time>{span(now)}</time>
          </div>
          <div className="liveRunFacts">
            <span>Request {Math.max(1, t.usage.calls)}</span>
            {t.liveSteer && <span>Live steering available</span>}
            {progress.metric && <span>{progress.metric}</span>}
            {age !== undefined && streaming && (
              <span>{age < 2 ? 'Updated just now' : 'Last update ' + age + 's ago'}</span>
            )}
          </div>
          {quiet ? (
            <p>
              {recentPacket
                ? 'Connected, but the model has paused sending output.'
                : 'No recent connection activity. You can wait or stop this run.'}
            </p>
          ) : (
            progress.detail && <p>{progress.detail}</p>
          )}
          {!!progress.queued && (
            <p className="runQueue">
              {progress.queued} {progress.queued === 1 ? 'change' : 'changes'} queued for the next request.
              The current response will finish first.
            </p>
          )}
        </section>
      )}
      <details className={quiet ? 'trace traceQuiet' : 'trace'}>
        <summary>
          <span className={t.end || quiet ? '' : 'liveDot'} />
          <b>
            {live && !quiet
              ? 'Activity'
              : quiet
                ? 'No new output for ' + duration
                : t.end
                  ? t.status === 'Complete'
                    ? 'Activity'
                    : 'Activity · ' + status
                  : t.status}
          </b>
          <span>
            {quiet
              ? recentPacket
                ? 'Packets only'
                : 'Stream quiet'
              : events.length + ' events' + (live ? '' : ' · ' + span(t.end ?? now))}
          </span>
          <ChevronDown />
        </summary>
        <div
          className="traceBody"
          ref={scroll}
          onScroll={(e) => {
            const el = e.currentTarget
            follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 36
          }}
        >
          <div className="traceIntro">
            {t.imgn
              ? 'Local activity and imgnAI status updates.'
              : 'Local activity and ' + provider + ' updates. Private model reasoning is unavailable.'}
          </div>
          {events.map((row, i) => (
            <div key={i} className={'traceRow' + (row.problem ? ' problem' : '')}>
              <time title={new Date(row.at).toLocaleString()}>{span(row.at)}</time>
              <div>
                <b>{row.label}</b>
                {row.detail && <small>{row.detail}</small>}
              </div>
            </div>
          ))}
          {quiet && (
            <div className="traceWait">
              {recentPacket
                ? 'Connection data is arriving from ' + provider + ', but there are no new model updates.'
                : 'No recent data from ' + provider + '. The connection may have stalled.'}
              {' You can keep waiting or stop the reply.'}
              {t.usage.hold > 0 && ' If you stop, check provider usage before retrying.'}
            </div>
          )}
          {!quiet && !t.end && latest && now - lastUpdate > 3000 && (
            <small>
              {t.imgn
                ? 'Waiting for imgnAI to report the next update…'
                : t.status === 'Waiting for output'
                  ? provider +
                    ' has not returned text or a tool call yet. ' +
                    (t.lastPacket
                      ? 'Last stream packet ' +
                        Math.max(0, Math.floor((now - t.lastPacket) / 1000)) +
                        's ago.'
                      : '')
                  : t.status === 'Connecting'
                    ? 'Contacting ' + provider + '…'
                    : t.status.includes('Checking')
                      ? 'Running local checks…'
                      : 'Waiting for another update…'}
            </small>
          )}
          {t.end && t.status === 'Interrupted' && <small>Interrupted · Check usage before retrying.</small>}
        </div>
      </details>
    </>
  )
}
export function Turn({
  t,
  id,
  onChange,
  onReuse,
  onRewind,
  onFork,
  onPreview,
  onAnimate,
  onRoutine,
  busy,
}: {
  t: ChatTurn
  id: string
  onChange: (chat: Conversation) => void
  onReuse: (t: ChatTurn, light?: boolean) => void
  onRewind?: (t: ChatTurn) => void
  onFork?: (t: ChatTurn) => void
  onPreview?: (turn: string) => void
  onAnimate?: (url: string, video: boolean) => void
  onRoutine?: (t: ChatTurn) => void
  busy: boolean
}) {
  const { state, error, select, refresh } = useLab()
  const [saving, setSaving] = useState(false)
  const project = state.projects.find((p) => p.id === t.project)
  const audit = state.history.find((h) => h.id === t.audit)
  const u = t.usage
  const restored = !!t.patch && t.activity?.some((e) => e.label === 'Draft recovered')
  async function recoverDraft() {
    setSaving(true)
    try {
      onChange(await api<Conversation>('chat/' + id + '/recover-draft', { turn: t.id }))
    } catch (e) {
      error((e as Error).message)
    } finally {
      setSaving(false)
    }
  }
  async function review() {
    setSaving(true)
    try {
      onChange(
        await api('chat/' + id + '/review', {
          turn: t.id,
          action: t.patch?.state === 'applied' ? 'undo' : 'apply',
        }),
      )
      refresh()
    } catch (e) {
      error((e as Error).message)
    } finally {
      setSaving(false)
    }
  }
  return (
    <article className="turn">
      <div className="userLine">
        {t.attachments.length > 0 && (
          <div className="fileRow">
            {t.attachments.map((f, i) =>
              f.image ? (
                <img key={i} alt={f.name} src={f.image} />
              ) : (
                <span key={i}>
                  <FileText />
                  {f.name}
                </span>
              ),
            )}
          </div>
        )}
        <div className="question">{t.prompt}</div>
        <div className="turnTools">
          {project && (
            <span>
              <FolderGit2 />
              {project.name}
            </span>
          )}
          {audit && (
            <button className="quiet" onClick={() => select(audit.project.id, audit.id, 'Findings')}>
              Audit {audit.id.slice(0, 8)} <ArrowUpRight />
            </button>
          )}
          {t.web && (
            <span>
              <Globe2 />
              Web
            </span>
          )}
          <button
            className="quiet"
            aria-label="Reuse prompt"
            title="Reuse prompt"
            disabled={busy}
            onClick={() => onReuse(t)}
          >
            <PencilLine />
          </button>
          <CopyButton label="Copy prompt" get={() => t.prompt} />
        </div>
      </div>
      <div className="response">
        {t.todos && t.todos.length > 0 && (
          <div className="todoList" aria-label="Task list">
            {t.todos.map((item, i) => (
              <div key={i} className={'todoItem ' + item.status}>
                <span aria-hidden="true">
                  {item.status === 'completed' ? '✓' : item.status === 'in_progress' ? '◐' : '○'}
                </span>
                <span>{item.content}</span>
              </div>
            ))}
          </div>
        )}
        {t.imgn ? (
          <ImgnTurn t={t} busy={busy} onAnimate={onAnimate}>
            {t.answer && <Answer text={t.answer} />}
          </ImgnTurn>
        ) : (
          <div className="responseHead">
            <img src="/mark.svg" alt="" />
            <strong>
              {(state.chatCatalog ?? state.catalog).find((c) => c.id === t.model)?.name ??
                state.catalog.find((c) => c.id === t.model)?.name ??
                t.model}
            </strong>
            {state.catalog.some((c) => c.id === t.model) && <span>{t.effort}</span>}
            {t.reportedModel && <span>{t.reportedModel}</span>}
            {!t.end && !t.activity && (
              <span className="pulseLabel">
                <LoaderCircle />
                {t.status}
              </span>
            )}
          </div>
        )}
        {!!t.omitted && (
          <small>
            {t.omitted} earlier or unfinished {t.omitted === 1 ? 'turn' : 'turns'} excluded from context
          </small>
        )}
        {t.activity ? (
          <Timeline t={t} />
        ) : (
          t.actions.length > 0 && (
            <details className="actions" open={!t.end}>
              <summary>
                {t.actions.length} project steps
                <ChevronDown />
              </summary>
              {t.actions.map((v, i) => (
                <small key={i}>{v}</small>
              ))}
            </details>
          )
        )}
        {!t.imgn &&
          t.answer &&
          (restored ? (
            <>
              <p>Recovered the original draft and rechecked it against this folder.</p>
              <details className="preparedBrief">
                <summary>Original reply before recovery</summary>
                <Answer text={t.answer} />
              </details>
            </>
          ) : t.patch?.state === 'pending' && claimsSaved(t.answer) ? (
            <>
              <p>This draft is still pending. No project files have been written.</p>
              <details className="preparedBrief">
                <summary>Read the model’s original reply</summary>
                <Answer text={t.answer} />
              </details>
            </>
          ) : t.mediaPlan ? (
            <details className="preparedBrief">
              <summary>
                {t.mediaPlan.kind === 'music'
                  ? 'Music direction'
                  : t.mediaPlan.kind === 'video'
                    ? 'Shot direction'
                    : 'Art direction'}{' '}
                · View full brief
              </summary>
              <Answer text={t.answer} />
            </details>
          ) : (
            <Answer text={t.answer} />
          ))}
        {t.sources.length > 0 && (
          <div className="chatSources">
            {t.sources.map((s) => (
              <a key={s.url} href={s.url} target="_blank" rel="noreferrer">
                <Globe2 />
                {s.title}
              </a>
            ))}
          </div>
        )}
        {!!t.playtests?.length && <PlayResults chat={id} turn={t.id} reports={t.playtests} />}
        {!!t.steering?.length && <Steering t={t} id={id} />}
        {t.recoverableDraft && !t.patch && (
          <section className="lcRecover" aria-label="Recover draft">
            <div>
              <strong>Ready to recover</strong>
              <span>A status question set this draft aside. Recheck it without writing files.</span>
            </div>
            <button disabled={busy || saving} onClick={recoverDraft}>
              {saving ? 'Checking…' : 'Recover draft'}
            </button>
          </section>
        )}
        {!restored && !!t.priorDrafts?.length && (
          <div className="priorDrafts">
            {t.priorDrafts.map((d, i) => (
              <EarlierDraft key={i} previous={d} index={i} current={t.patch} />
            ))}
          </div>
        )}
        {(!!t.end || t.previewDuringReply) &&
          !t.imgn &&
          (t.patch ? (
            <Review
              patch={t.patch}
              root={project?.target}
              disabled={busy || saving || !t.end}
              tested={t.playtests?.some(
                (r) => r.draft && !r.superseded && !r.problem && r.views.length === 2,
              )}
              previewDuringReply={!t.end && t.previewDuringReply}
              apply={review}
              onPreview={onPreview && (() => onPreview(t.id))}
            />
          ) : t.project ? (
            <NoDraft t={t} />
          ) : null)}
        {t.error && <p className="amber">{t.error}</p>}
        {t.end && (
          <div className="turnTools">
            {t.answer && <CopyButton label="Copy reply" get={() => t.answer} />}
            <button
              className="quiet"
              disabled={busy}
              onClick={() => onReuse(t)}
              title="Return the prompt to the editor"
            >
              <MessageSquareDiff />
              {t.error ? 'Try again' : 'Reuse'}
            </button>
            {onRewind && (
              <button
                className="quiet"
                disabled={busy}
                onClick={() => onRewind(t)}
                title={
                  t.patch?.state === 'applied'
                    ? 'Remove this reply and undo its applied edits. Later replies are removed too.'
                    : 'Remove this reply and any replies after it'
                }
              >
                <RotateCcw />
                Rewind
              </button>
            )}
            {onFork && (
              <button
                className="quiet"
                disabled={busy}
                onClick={() => onFork(t)}
                title="Branch a new conversation from this reply. Later replies stay in the original."
              >
                <GitBranch />
                Branch
              </button>
            )}
            {t.error?.startsWith('Output limit reached') &&
              t.model.startsWith('fortytwo/') &&
              ['medium', 'high', 'xhigh', 'max'].includes(t.effort) &&
              !t.patch &&
              !state.localOnly && (
                <button
                  className="quiet"
                  disabled={busy}
                  onClick={() => onReuse(t, true)}
                  title="Return the prompt to the editor at Light reasoning. Review before sending."
                >
                  <RotateCcw /> Edit retry on Light
                </button>
              )}
            {onRoutine && t.answer.trim() && !t.error && !t.imgn && (
              <button
                className="quiet"
                disabled={busy}
                onClick={() => onRoutine(t)}
                title="Open an editable routine with this model and prompt. Files and earlier messages stay out."
              >
                <CalendarClock /> Make routine
              </button>
            )}
            {t.imgn ? (
              <span>{((t.end - t.start) / 1000).toFixed(1)}s</span>
            ) : (
              <details>
                <summary>
                  {exemptChat(t.model) && !u.hold && !u.cost
                    ? isLocalChat(t.model)
                      ? 'Local'
                      : 'ChatGPT account'
                    : estimatedCharge(u)}{' '}
                  · {((t.end - t.start) / 1000).toFixed(1)}s <ChevronDown />
                </summary>
                <small>
                  {u.calls} {u.calls === 1 ? 'call' : 'calls'} ·{' '}
                  {u.hold && !u.input ? (
                    'No final usage received'
                  ) : (
                    <>
                      {u.input.toLocaleString()} input · {u.cached.toLocaleString()} cached ·{' '}
                      {u.output.toLocaleString()} output · {u.searches}{' '}
                      {u.searches === 1 ? 'search' : 'searches'}
                    </>
                  )}
                </small>
              </details>
            )}
          </div>
        )}
        {!t.imgn && u.hold > 0 && t.end && (
          <small className="amber">
            Usage unknown · ${u.hold.toFixed(6)} reserved. Check the provider log.
          </small>
        )}
      </div>
    </article>
  )
}
