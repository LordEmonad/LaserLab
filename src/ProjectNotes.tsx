import { useEffect, useRef, useState } from 'react'
import { ArrowRight, FileClock, Pencil, Pin, PinOff, StickyNote, Trash2 } from 'lucide-react'
import { noteKinds, type Note } from '../work'
import type { Handoff } from '../server/projectMemory'
import { api, useLab } from './context'
import type { ProjectMemory } from './ProjectMemory'

export function ProjectNotes({ project, memory }: { project: string; memory: ProjectMemory }) {
  const { state } = useLab()
  const target = state.projects.find((p) => p.id === project)?.target
  const [confirm, setConfirm] = useState('')
  const [clearIds, setClearIds] = useState<string[]>([])
  const [error, warn] = useState('')
  const [notice, notify] = useState('')
  const [pending, setPending] = useState(false)
  const [editing, edit] = useState('')
  const [text, write] = useState('')
  const [kind, choose] = useState<Note['kind']>('Instruction')
  const [draft, setDraft] = useState(false)
  const editor = useRef<HTMLTextAreaElement>(null)
  const mounted = useRef(true)
  const count = memory.saved.filter(memory.checked).length
  const issue = error || memory.message
  const full = memory.saved.length >= 20
  const rows = [...memory.saved].sort((a, b) => Number(b.kind === 'Handoff') - Number(a.kind === 'Handoff'))
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  function reset() {
    edit('')
    write('')
    choose('Instruction')
    setDraft(false)
    setConfirm('')
    notify('')
    warn('')
  }
  function focus() {
    requestAnimationFrame(() => {
      editor.current?.focus({ preventScroll: true })
      editor.current?.scrollIntoView({ block: 'center' })
    })
  }
  async function suggest() {
    if (pending || text || editing) return
    setPending(true)
    reset()
    try {
      const source = await api<Handoff>('work/handoff/' + project)
      if (!mounted.current) return
      choose('Handoff')
      write(source.draft)
      setDraft(true)
      focus()
    } catch (e) {
      warn((e as Error).message)
    } finally {
      setPending(false)
    }
  }
  async function change(path: string, input: object, remove: string[], message: string) {
    if (pending || !target) return
    setPending(true)
    warn('')
    notify('')
    try {
      await api('work/' + path, { ...input, project, target })
      if (!mounted.current) return
      if (remove.length) memory.forget(remove)
      reset()
      notify(message)
      memory.reload()
    } catch (e) {
      warn((e as Error).message)
      setConfirm('')
      memory.reload()
    } finally {
      setPending(false)
    }
  }
  const busy = pending || memory.loading
  return (
    <section className="projectNotes" id="projectNotes" aria-label="Project notes">
      <header>
        <StickyNote aria-hidden="true" />
        <strong>Project memory</strong>
        <small aria-live="polite">
          {memory.saved.length} saved · {count} selected · {memory.pinned.length} pinned
        </small>
      </header>
      <div className="memoryDraft">
        <FileClock aria-hidden="true" />
        <div>
          <strong>Pick up where you left off</strong>
          <small>
            Summarize recent edits, file types, checks and audits on this PC. Chat text, file names and logs
            stay out.
          </small>
        </div>
        <button type="button" disabled={busy || !!editing || !!text || full} onClick={suggest}>
          Draft handoff <ArrowRight aria-hidden="true" />
        </button>
      </div>
      <form
        className="memoryEditor"
        onSubmit={(e) => {
          e.preventDefault()
          if (!text.trim() || busy || (full && !editing)) return
          void change(
            'note',
            { text, kind, replace: editing || undefined },
            editing ? [editing] : [],
            editing
              ? 'Updated locally. Select or pin this version to share it.'
              : 'Saved locally. Select or pin it to share.',
          )
        }}
      >
        {editing && (
          <small>Editing a saved note. Saving resets its selections and pins on every device.</small>
        )}
        {draft && (
          <small role="status">
            {text
              ? 'Review this draft and correct outdated details. Saving keeps it local to this project.'
              : 'No recent outcomes for this folder. Write a handoff to start.'}
          </small>
        )}
        <textarea
          ref={editor}
          name="text"
          aria-label="Note"
          value={text}
          required
          maxLength={2000}
          rows={draft || editing ? 7 : 2}
          disabled={busy}
          placeholder={example[kind]}
          onChange={(e) => {
            write(e.target.value)
            notify('')
            setConfirm('')
          }}
        />
        <div className="memorySave">
          <select
            name="kind"
            aria-label="Note type"
            disabled={busy}
            value={kind}
            onChange={(e) => choose(e.target.value as Note['kind'])}
          >
            {noteKinds.map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
          {(editing || draft || text) && (
            <button type="button" className="quiet" disabled={pending} onClick={reset}>
              Cancel
            </button>
          )}
          <button className="primary" disabled={busy || !text.trim() || (!editing && full)}>
            {editing ? 'Save changes' : 'Save locally'}
          </button>
        </div>
        {full && !editing && <small>All 20 note slots are in use. Edit or remove a saved note first.</small>}
      </form>
      {notice && (
        <small className="memorySaved" role="status">
          {notice}
        </small>
      )}
      <div className="memorySharing">
        <strong>{memory.destination ? 'Share with ' + memory.destination : 'Sharing unavailable'}</strong>
        <small>
          Check a note for the next message. Pin it for future chats with this model in this folder on this
          browser. Uncheck a pin to skip it once. Replies can quote shared notes.
        </small>
      </div>
      {!memory.enabled && (
        <small className="pinNotice">
          Notes are off for this request. They resume in regular project chat.
        </small>
      )}
      {!memory.canPin && memory.destination && (
        <small className="pinNotice">
          Browser storage is unavailable. Select notes one message at a time.
        </small>
      )}
      {issue && (
        <small role="alert" className="amber">
          {issue}
        </small>
      )}
      {memory.failed && (
        <button type="button" onClick={memory.reload}>
          Reload notes
        </button>
      )}
      {memory.loading && <small role="status">Loading project notes…</small>}
      {rows.map((n) => {
        const pinned = memory.pinned.some((x) => x.id === n.id)
        const checked = memory.checked(n)
        return (
          <div key={n.id} className={'memoryNote' + (checked ? ' included' : '')}>
            <label>
              <input
                type="checkbox"
                checked={checked}
                disabled={busy || n.protected || (!checked && !memory.enabled)}
                onChange={(e) => memory.toggle(n, e.target.checked)}
              />
              <span>
                <small>
                  {n.kind}
                  {checked && memory.enabled
                    ? ' · Next message'
                    : pinned && memory.enabled
                      ? ' · Skipped once'
                      : ''}
                </small>
                <span id={'note-' + n.id}>{n.text}</span>
              </span>
            </label>
            <div className="memoryActions">
              {confirm === n.id ? (
                <>
                  <small>Delete this note for every device?</small>
                  <button type="button" className="quiet" disabled={pending} onClick={() => setConfirm('')}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="red"
                    disabled={busy}
                    onClick={() =>
                      void change(
                        'remove',
                        { id: n.id },
                        [n.id],
                        'Note deleted. Earlier chat messages remain.',
                      )
                    }
                  >
                    Delete note
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="quiet pinNote"
                    aria-pressed={pinned}
                    disabled={busy || !memory.canPin || n.protected || (!pinned && !memory.enabled)}
                    aria-describedby={'note-' + n.id}
                    onClick={() => memory.pin(n, !pinned)}
                  >
                    {pinned ? <PinOff /> : <Pin />} {pinned ? 'Unpin' : 'Pin'}
                  </button>
                  <button
                    type="button"
                    className="quiet"
                    aria-label="Edit note"
                    aria-describedby={'note-' + n.id}
                    disabled={busy || !!editing || !!text}
                    onClick={() => {
                      reset()
                      edit(n.id)
                      write(n.protected ? '' : n.text)
                      choose(n.kind)
                      focus()
                    }}
                  >
                    <Pencil /> Edit
                  </button>
                  <button
                    type="button"
                    className="quiet"
                    aria-label="Remove note"
                    aria-describedby={'note-' + n.id}
                    disabled={busy || !!editing || !!text}
                    onClick={() => setConfirm(n.id)}
                  >
                    <Trash2 />
                  </button>
                </>
              )}
            </div>
          </div>
        )
      })}
      {!!rows.length && (
        <div className="memoryClear">
          {confirm === 'all' ? (
            <>
              <small>
                Clear all {clearIds.length} saved {clearIds.length === 1 ? 'note' : 'notes'} for this folder
                on every device? Existing chats and files stay intact.
              </small>
              <button type="button" className="quiet" disabled={pending} onClick={() => setConfirm('')}>
                Cancel
              </button>
              <button
                type="button"
                className="red"
                disabled={busy}
                onClick={() => {
                  void change(
                    'notes/clear',
                    { ids: clearIds },
                    clearIds,
                    'Project notes cleared. Earlier chat messages remain.',
                  )
                }}
              >
                Clear all notes
              </button>
            </>
          ) : (
            <button
              type="button"
              className="quiet"
              disabled={busy || !!editing || !!text}
              onClick={() => {
                setClearIds(rows.map((n) => n.id))
                setConfirm('all')
              }}
            >
              Clear project notes
            </button>
          )}
        </div>
      )}
    </section>
  )
}
const example: Record<Note['kind'], string> = {
  Instruction: 'Keep the original physics constants.',
  Decision: 'We chose local storage for offline support.',
  'Test command': 'The project’s test command is npm test.',
  Question: 'Which screens still need mobile coverage?',
  Handoff: 'What changed, what remains and what to verify next…',
  Preference: 'Use short examples and explain tradeoffs.',
  Bug: 'Describe the steps to reproduce and the expected result…',
  'Follow-up': 'Verify the fix in a narrow browser window.',
}
