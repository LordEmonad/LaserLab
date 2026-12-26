import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  Check,
  ChevronDown,
  CircleAlert,
  FileCheck2,
  LoaderCircle,
  Map,
  ScanSearch,
  Users,
} from 'lucide-react'
import type { ChatTurn, Conversation } from '../chat'
import { chatProvider, exemptChat, isLocalChat } from '../chatRouting'
import type { TeamQuote } from '../server/team'
import { Answer } from './Turn'
import { api, useLab } from './context'
import './team.css'

const jobIcons = { Planner: Map, Reviewer: ScanSearch, Tester: FileCheck2, Editor: Users }
const dollars = (n: number) => '$' + n.toFixed(6)

export function Team({
  prompt,
  initialSize,
  chat,
  model,
  effort,
  open,
}: {
  prompt: string
  initialSize: 2 | 3
  chat?: Conversation
  model: string
  effort: string
  open: (chatId: string) => void
}) {
  const { state } = useLab()
  const selected = (state.chatCatalog ?? state.catalog).find((m) => m.id === model)
  const blocked = !selected || (state.localOnly && !isLocalChat(model))
  const provider = chatProvider(model)
  const [goal, write] = useState(prompt)
  const [size, choose] = useState(initialSize)
  const [includeContext, include] = useState(true)
  const [quote, quoted] = useState<TeamQuote>()
  const [error, report] = useState('')
  const [pending, setPending] = useState(false)
  const sending = useRef(false)
  const mounted = useRef(false)
  const [request] = useState(() => crypto.randomUUID())
  const id = chat?.id,
    parent = chat?.turns.at(-1)?.id
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    quoted(undefined)
    report('')
    if (blocked) {
      report('This model is unavailable. Choose another model in Chat or check Providers.')
      return
    }
    api<TeamQuote>('team/quote', { model, id, parent, size }, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) quoted(result)
      })
      .catch((e) => {
        if (!controller.signal.aborted) report(e.message)
      })
    return () => controller.abort()
  }, [model, id, parent, size, blocked])
  async function start() {
    if (sending.current || blocked || !quote || quote.problem || !goal.trim()) return
    sending.current = true
    setPending(true)
    report('')
    try {
      const result = await api<{ id: string }>('team/start', {
        model,
        effort,
        id,
        parent,
        size,
        includeContext,
        request,
        prompt: goal,
      })
      if (mounted.current) open(result.id)
    } catch (e) {
      report(
        e instanceof TypeError
          ? 'Could not confirm submission. Check Conversations before trying again.'
          : (e as Error).message,
      )
      sending.current = false
      setPending(false)
    }
  }
  return (
    <section className="teamSetup">
      <label>
        What should the team review?
        <textarea
          value={goal}
          disabled={pending}
          onChange={(e) => write(e.target.value)}
          rows={3}
          placeholder="Plan the launch and flag the biggest risks…"
          maxLength={12000}
        />
      </label>
      <div className="teamOptions" role="group" aria-label="Team size">
        {([2, 3] as const).map((n) => (
          <button
            type="button"
            key={n}
            aria-pressed={n === size}
            disabled={pending}
            onClick={() => {
              if (n !== size) quoted(undefined)
              choose(n)
            }}
          >
            <strong>{n} specialists</strong>
            <span>{n === 2 ? 'Plan and critique' : 'Add a test plan'}</span>
          </button>
        ))}
      </div>
      <p>
        The {size === 3 ? 'planner, reviewer and tester' : 'planner and reviewer'} work in parallel. An editor
        combines their notes into one answer here.
      </p>
      {quote && quote.context.length > 0 && (
        <>
          <label className="chatPermission">
            <input
              type="checkbox"
              checked={includeContext}
              disabled={pending}
              onChange={(e) => include(e.target.checked)}
            />
            Include {quote.context.length} recent text {quote.context.length === 1 ? 'exchange' : 'exchanges'}
          </label>
          {includeContext && (
            <details>
              <summary>Preview shared context</summary>
              <div className="teamContext">
                {quote.context.map((p, i) => (
                  <div key={i}>
                    <strong>You</strong>
                    <p>{p.user}</p>
                    <strong>Assistant</strong>
                    <p>{p.assistant}</p>
                  </div>
                ))}
              </div>
            </details>
          )}
        </>
      )}
      <div className="teamSummary">
        <strong>
          {selected?.name ?? model}
          {provider === 'Fortytwo' && ' · ' + effort + ' reasoning'}
        </strong>
        <span>
          Up to {size + 1} {provider} calls
          {exemptChat(model)
            ? isLocalChat(model)
              ? ' · Local, no API charge'
              : ' · ChatGPT account limits apply'
            : quote
              ? ' · ' + dollars(quote.total) + ' maximum reservation'
              : ''}
        </span>
        <small>
          Specialists see your goal
          {includeContext && quote?.context.length ? ' and the text selected above' : ''}. The editor also
          sees their notes. No web, attachments, files or actions.
        </small>
      </div>
      {(error || quote?.problem) && (
        <p role="alert" className="amber">
          {error || quote?.problem}
        </p>
      )}
      <button
        type="button"
        className="primary"
        disabled={pending || blocked || !goal.trim() || goal.length > 12000 || !quote || !!quote.problem}
        onClick={start}
      >
        {pending ? (
          <>
            <LoaderCircle /> Starting…
          </>
        ) : (
          <>
            Start team <ArrowRight />
          </>
        )}
      </button>
    </section>
  )
}

export function TeamProgress({ turn }: { turn: ChatTurn }) {
  if (!turn.team) return null
  const { steps } = turn.team
  return (
    <section className="teamRun" aria-label="Team review">
      <header>
        <strong>
          <Users /> Team review
        </strong>
        <small>{steps.length - 1} specialists · 1 editor</small>
      </header>
      {steps.map((step) => {
        const Icon = jobIcons[step.role]
        const status = turn.end && !step.end && step.status !== 'Skipped' ? 'Interrupted' : step.status
        const busy = status === 'Working' || status === 'Writing'
        const summary = (
          <>
            <Icon />
            <strong>{step.role}</strong>
            <span className={step.error ? 'amber' : status === 'Complete' ? 'green' : ''}>
              {busy ? (
                <LoaderCircle className="teamSpinner" />
              ) : step.error ? (
                <CircleAlert />
              ) : status === 'Complete' ? (
                <Check />
              ) : null}
              {status}
            </span>
            <small>
              {step.hold
                ? dollars(step.hold) + ' held'
                : step.start
                  ? exemptChat(turn.model) && !step.cost
                    ? isLocalChat(turn.model)
                      ? 'Local'
                      : 'ChatGPT'
                    : dollars(step.cost) + ' est.'
                  : '—'}
            </small>
          </>
        )
        const body = step.answer || step.error
        return body ? (
          <details key={step.role}>
            <summary>
              {summary}
              <ChevronDown />
            </summary>
            {step.error && <p className="amber">{step.error}</p>}
            {step.answer && <Answer text={step.answer} />}
          </details>
        ) : (
          <div className="teamRow" key={step.role}>
            {summary}
          </div>
        )
      })}
      <footer>
        {!turn.end
          ? 'Stop ends this team’s active requests.'
          : turn.usage.hold
            ? 'Unsettled charges remain reserved. Check provider usage before retrying.'
            : 'Open a specialist to read its notes separately.'}
      </footer>
    </section>
  )
}
