import { useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { privateBrief } from '../mediaPlan'
import { Panel } from './context'
import './tabDrafts.css'

// Opt-in applies to a single tab and workspace. Only the editable draft text
// and the identifiers needed for safe restoration belong in this store.
const key = (workspace: string) => 'laserlab.tabDrafts.' + workspace
const lifetime = 8 * 60 * 60 * 1000
const limit = 8
const restored = 'Unsent draft restored from this tab. Review it before sending.'
type Saved = { id: string; turn: string; model: string; text: string; expires: number }
let timer: number | undefined
function save(workspace: string, rows: Saved[]) {
  sessionStorage.setItem(key(workspace), JSON.stringify(rows))
  clearTimeout(timer)
  if (rows.length)
    timer = window.setTimeout(
      () => {
        try {
          read(workspace)
        } catch {
          /* Storage may have been disabled after opt-in. */
        }
      },
      Math.max(1, Math.min(...rows.map((d) => d.expires)) - Date.now() + 1),
    )
}
function eligible(text: string) {
  return (
    text.length <= 8000 &&
    !!text.trim() &&
    !privateBrief(text) &&
    !/\b(?:api[ _-]?key|private[ _-]?key|password|passwd|secret|bearer|access[ _-]?token|authorization|cookie|sk-[\w-]{8,}|gh[pousr]_[\w-]{8,}|github_pat_[\w-]+)\b|data:[^\s]+;base64,|https?:\/\/\S+\?\S+/i.test(
      text,
    )
  )
}
function read(workspace: string): Saved[] | undefined {
  const raw = sessionStorage.getItem(key(workspace))
  if (!raw) return
  const rows = JSON.parse(raw)
  if (!Array.isArray(rows)) return
  const now = Date.now()
  const valid = rows
    .filter(
      (d) =>
        d &&
        [d.id, d.turn, d.model, d.text].every((v) => typeof v === 'string') &&
        Number.isFinite(d.expires) &&
        d.expires > now &&
        d.expires <= now + lifetime &&
        eligible(d.text),
    )
    .slice(0, limit)
  if (valid.length !== rows.length || (!timer && valid.length)) save(workspace, valid)
  return valid
}
type Draft = {
  workspace?: string
  id: string
  turn: string
  model: string
  prompt: string
  write: (text: string) => void
  warn: Dispatch<SetStateAction<string>>
  loading: boolean
  blocked: boolean
  memory: { current: Map<string, unknown> }
}
export function useTabDraft({
  workspace,
  id,
  turn,
  model,
  prompt,
  write,
  warn,
  loading,
  blocked,
  memory,
}: Draft) {
  const previous = useRef<string | undefined>(undefined)
  const scope = useRef(workspace)
  const restoredText = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    if (!workspace || workspace !== scope.current || loading) return
    const old = previous.current
    previous.current = id
    if (restoredText.current && (restoredText.current !== prompt || old !== id)) {
      restoredText.current = undefined
      warn((current) => (current === restored ? '' : current))
    }
    try {
      const rows = read(workspace)
      if (!rows) return
      const entry = rows.find((d) => d.id === id)
      // A conversation switch puts the old draft in memory. Send, delete and
      // discard remove it, including when a first message just created a chat.
      const keep = rows.filter((d) => d.id !== id && (d.id !== old || memory.current.has(old)))
      const canResume = old !== id && (id !== '' || old === undefined) && !memory.current.has(id)
      if (!blocked && !prompt && canResume && entry && entry.model === model && entry.turn === turn) {
        write(entry.text)
        restoredText.current = entry.text
        warn((current) => current || restored)
        if (keep.length + 1 !== rows.length) save(workspace, [entry, ...keep])
        return
      }
      if (!blocked && eligible(prompt)) {
        if (
          entry?.text === prompt &&
          entry.turn === turn &&
          entry.model === model &&
          keep.length + 1 === rows.length
        )
          return
        save(
          workspace,
          [{ id, turn, model, text: prompt, expires: Date.now() + lifetime }, ...keep].slice(0, limit),
        )
      } else if (keep.length !== rows.length) save(workspace, keep)
    } catch {
      warn((current) => current || 'Draft recovery is unavailable. Keep this tab open while editing.')
    }
  }, [workspace, id, turn, model, prompt, write, warn, loading, blocked, memory])
}

export function TabDraftSettings({ workspace }: { workspace?: string }) {
  const [enabled, setEnabled] = useState(() => {
    try {
      return !!workspace && !!read(workspace)
    } catch {
      return false
    }
  })
  const [problem, report] = useState('')
  if (!workspace) return null
  return (
    <Panel title="This browser tab">
      <div className="pad stack draftSettings">
        <button
          type="button"
          className="studioSwitch"
          role="switch"
          aria-label="Recover chat drafts"
          aria-checked={enabled}
          onClick={() => {
            try {
              if (enabled) {
                sessionStorage.removeItem(key(workspace))
                clearTimeout(timer)
              } else save(workspace, [])
              setEnabled(!enabled)
              report('')
            } catch {
              report('This browser could not update draft storage. Check your privacy settings.')
            }
          }}
        >
          <span>
            Recover chat drafts<small>Restore unsent text after reloading this tab.</small>
          </span>
          <i aria-hidden="true" />
        </button>
        <small>
          This tab keeps up to eight drafts in plain text for eight hours, up to 8,000 characters each. Avoid
          sensitive text on shared devices. Turning this off clears saved copies.
        </small>
        <small>Drafts with files, projects, Web, private requests or media tools stay in memory only.</small>
        {problem && (
          <span role="alert" className="amber">
            {problem}
          </span>
        )}
      </div>
    </Panel>
  )
}
