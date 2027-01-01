import { useEffect, useState } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import type { LocalJob } from '../../localMedia'
import { api } from '../context'

export function CodexImageReview({
  brief,
  model,
  prior,
  pending,
  send,
}: {
  brief: string
  model?: string
  prior: LocalJob[]
  pending: boolean
  send: (prompt: string, referenceId?: string) => void
}) {
  const [value, edit] = useState(brief)
  const [share, select] = useState('')
  return (
    <div className="codexReview">
      <label htmlFor="chatgpt-brief">Image brief</label>
      <textarea
        id="chatgpt-brief"
        value={value}
        disabled={pending}
        maxLength={4000}
        onChange={(e) => edit(e.target.value)}
      />
      {prior.length > 0 && (
        <>
          <span>
            Share a reference with ChatGPT <small>Optional</small>
          </span>
          <div className="codexStills" role="group" aria-label="Share one image with ChatGPT">
            <button type="button" disabled={pending} aria-pressed={!share} onClick={() => select('')}>
              No image
            </button>
            {prior.map((j, i) => (
              <button
                key={j.id}
                type="button"
                disabled={pending}
                aria-pressed={share === j.id}
                aria-label={'Share ' + (j.provider === 'codex' ? 'ChatGPT' : 'local') + ' image ' + (i + 1)}
                onClick={() => select(share === j.id ? '' : j.id)}
              >
                <img alt="" src={'/api/local-media/download/' + encodeURIComponent(j.id)} loading="lazy" />
                <small>{j.provider === 'codex' ? 'ChatGPT' : 'Local'}</small>
              </button>
            ))}
          </div>
        </>
      )}
      <small>
        {model || 'Codex default'} will use ChatGPT Images. Your ChatGPT plan limits apply.
        {share ? ' Sends the brief and selected image to OpenAI.' : ' Sends only the brief to OpenAI.'}
      </small>
      <button
        type="button"
        className="primary"
        disabled={pending || !value.trim() || value.length > 4000}
        onClick={() => send(value.trim(), share || undefined)}
      >
        {pending ? 'Starting…' : 'Generate with ChatGPT'}
      </button>
    </div>
  )
}

export function CodexChoices({ choice, pick }: { choice: string; pick: (id: string) => void }) {
  const [open, expand] = useState(false)
  const [models, setModels] = useState<{ id: string; isDefault: boolean }[]>()
  const [problem, warn] = useState('')
  useEffect(() => {
    if (!open) return
    let current = true
    warn('')
    setModels(undefined)
    api<{ models: { id: string; isDefault: boolean }[] }>('providers/codex/models')
      .then((data) => {
        if (current) setModels(data.models)
      })
      .catch(() => {
        if (current) warn('Could not list models. Test your Codex connection in Providers.')
      })
    return () => {
      current = false
    }
  }, [open])
  return (
    <div className="codexChoices">
      <button
        type="button"
        aria-expanded={open}
        aria-label="Choose ChatGPT model"
        onClick={() => expand(!open)}
      >
        <span>ChatGPT model</span>
        <strong>{choice || 'CLI default'}</strong>
        <ChevronDown />
      </button>
      {open && (
        <div className="codexOptions" role="group" aria-label="ChatGPT models">
          <button type="button" onClick={() => pick('')} aria-pressed={!choice}>
            <span>CLI default</span>
            {!choice && <Check />}
          </button>
          {!models && !problem && <small role="status">Checking available models…</small>}
          {problem && <small role="alert">{problem}</small>}
          {models?.length === 0 && <small>No other models available.</small>}
          {models?.map((m) => (
            <button type="button" key={m.id} aria-pressed={choice === m.id} onClick={() => pick(m.id)}>
              <span>{m.id}</span>
              {m.isDefault && <small>Default</small>}
              {choice === m.id && <Check />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
