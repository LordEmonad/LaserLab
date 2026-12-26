import { useState, useEffect } from 'react'
import { ArrowRight, LoaderCircle, Square } from 'lucide-react'
import { Answer, estimatedCharge } from './Turn'
import { api, useLab } from './context'
import type { ChatTurn, Conversation, Attachment } from '../chat'
type Entry = { id?: string; t?: ChatTurn; problem?: string }
export function CompareChat({
  prompt,
  attachments,
  effort,
  audit,
  open,
  started,
}: {
  prompt: string
  attachments: Attachment[]
  effort: string
  audit?: string
  open: (key: string) => void
  started: () => void
}) {
  const { state } = useLab()
  const [entries, setEntries] = useState<Record<string, Entry>>({})
  const [running, start] = useState(false)
  const [alive] = useState(() => ({ current: true }))
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [alive])
  function update(model: string, entry: Entry) {
    if (alive.current) setEntries((prev) => ({ ...prev, [model]: entry }))
  }
  async function ask(model: string) {
    let id: string | undefined
    try {
      const c = await api<Conversation>('chat/send', {
        comparison: true,
        prompt,
        attachments,
        effort,
        audit: audit || undefined,
        web: false,
        model,
      })
      id = c.id
      let t = c.turns[0]
      update(model, { id, t })
      started()
      let delay = 500
      while (!t.end && alive.current) {
        await new Promise((resolve) => setTimeout(resolve, delay))
        if (!alive.current) return
        // Retry reads only. A lost POST response may still mean a billed request.
        try {
          const next = await api<ChatTurn>('chat/' + id + '/live')
          // Another tab may have continued the conversation during the outage.
          t = next.id === t.id ? next : (await api<Conversation>('chat/' + id)).turns[0]
          delay = 500
        } catch (e) {
          if (!(e instanceof TypeError)) throw e
          delay = Math.min(5000, delay * 2)
          update(model, { id, t: { ...t, status: 'Reconnecting…' } })
          continue
        }
        update(model, { id, t })
      }
    } catch (e) {
      const problem =
        !id && e instanceof TypeError
          ? 'Could not confirm submission. Check Conversations before sending again.'
          : (e as Error).message
      update(model, { id, problem })
    }
  }
  return (
    <>
      {!running ? (
        <>
          <p>
            The same prompt and selected attachments will go to all three Fortytwo models in separate chats.
            Each reply counts toward your budget. Reasoning is set to {effort}.
          </p>
          <div className="comparePrompt">{prompt}</div>
          {state.catalog.map((m) => (
            <div className="spread" key={m.id}>
              <strong>{m.name}</strong>
              <small>${m.output} / 1M output</small>
            </div>
          ))}
          <button
            className="primary"
            onClick={() => {
              start(true)
              for (const m of state.catalog) void ask(m.id)
            }}
          >
            Ask all three models
          </button>
        </>
      ) : (
        <>
          <small>
            Three separate chats · Replies keep running if you close this view. Choose a chat to continue.
          </small>
          <div className="answerGrid">
            {state.catalog.map((m) => {
              const { id, t, problem } = entries[m.id] || {}
              return (
                <section key={m.id}>
                  <h3>{m.name}</h3>
                  <small>
                    {!problem && !t?.end ? (
                      <span className="pulseLabel">
                        <LoaderCircle />
                        {t?.status ?? 'Connecting'}
                      </span>
                    ) : t?.end ? (
                      <>
                        {((t.end - t.start) / 1000).toFixed(1)}s · {estimatedCharge(t.usage)}
                        {(!t.usage.hold || t.usage.output > 0) && ' · ' + t.usage.output + ' output'}
                      </>
                    ) : null}
                  </small>
                  <div className="answerScroll">
                    {(problem || t?.error) && <p className="amber">{problem || t?.error}</p>}
                    {t?.end && t.usage.hold > 0 && (
                      <p className="amber">
                        Usage unknown · ${t.usage.hold.toFixed(6)} reserved. Check the provider log.
                      </p>
                    )}
                    {t?.answer && <Answer text={t.answer} />}
                  </div>
                  {id && (
                    <div className="spread">
                      <button onClick={() => open(id)}>
                        Continue <ArrowRight />
                      </button>
                      {t && !t.end && (
                        <button
                          aria-label={'Stop ' + m.name}
                          onClick={() =>
                            api('chat/' + id + '/stop', { turn: t.id }).catch((e) =>
                              update(m.id, { id, problem: e.message }),
                            )
                          }
                        >
                          <Square />
                        </button>
                      )}
                    </div>
                  )}
                </section>
              )
            })}
          </div>
        </>
      )}
    </>
  )
}
