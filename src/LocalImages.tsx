import { useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import { Cloud, Cpu, Image, Check, ChevronDown, RefreshCw, LoaderCircle } from 'lucide-react'
import type { ImageTake } from '../localImages'
import { imageLimit } from '../localImages'
import type { LocalJob } from '../localMedia'
import { api } from './context'
import { useStatus, type LocalChatJob } from './LocalComposer'
import './localImages.css'

export type ImageRequest = ImageTake & { id: string }
import { imageApprovalId } from '../mediaPlan'
export { imageApprovalId } from '../mediaPlan'
export function matchingImage(jobs: LocalChatJob[], item: ImageTake) {
  return jobs.findLast(
    (j) =>
      j.kind === 'image' &&
      j.provider !== 'codex' &&
      j.prompt === item.prompt &&
      !['cancelled', 'failed'].includes(j.status),
  )
}
export function ImageReview({
  approvalId,
  batch,
  jobs,
  pending,
  submit,
  library,
}: {
  approvalId?: string
  batch: ImageTake[]
  jobs: LocalChatJob[]
  pending: boolean
  submit: (items: ImageRequest[]) => void
  library: () => void
}) {
  const { status, error, refresh } = useStatus()
  const approved = new Map(approvalId ? jobs.map((job) => [job.id, job]) : [])
  const [items, change] = useState(() =>
    batch.map((x, index) => {
      const id = approvalId ? imageApprovalId(approvalId, index) : crypto.randomUUID()
      return { ...x, id, selected: approvalId ? !approved.has(id) : !matchingImage(jobs, x) }
    }),
  )
  const [open, show] = useState('')
  const available = items.filter((x) => !approved.has(x.id))
  const selected = available.filter((x) => x.selected)
  const invalid = selected.some((x) => !x.prompt.trim() || x.prompt.trim().length > 4000)
  const ready = status?.image && !pending && !invalid && selected.length > 0
  const all = selected.length === available.length
  return (
    <section className="lcReview liReview" aria-label="Local image batch">
      <div className="lcTitle">
        <Image /> H3 Image{' '}
        <small>
          <Cpu /> Local GPU
        </small>
      </div>
      <div className="liHeading">
        <strong>
          {selected.length} of {items.length} selected
        </strong>
        <button
          className="quiet"
          disabled={pending || !available.length}
          onClick={() => change(items.map((x) => ({ ...x, selected: !all && !approved.has(x.id) })))}
        >
          {all ? 'Clear selection' : 'Select all'}
        </button>
      </div>
      <div className="liChoices">
        {items.map((x, i) => {
          const active = x.id === open
          const sent = approved.get(x.id)
          const previous = approvalId ? sent : matchingImage(jobs, x)
          const text = sent?.prompt ?? x.prompt
          return (
            <div key={x.id} className="liRow" data-active={active}>
              <div className="liChoice">
                <label>
                  <input
                    type="checkbox"
                    checked={x.selected && !sent}
                    aria-label={'Include ' + x.title}
                    disabled={pending || !!sent}
                    onChange={() => change(items.map((y) => (x === y ? { ...y, selected: !x.selected } : y)))}
                  />
                </label>
                <button
                  className="quiet"
                  aria-expanded={active}
                  aria-controls={x.id}
                  onClick={() => show(active ? '' : x.id)}
                >
                  <span>{String(i + 1).padStart(2, '0')}</span>
                  <span>
                    {x.title}
                    {previous && (
                      <small>
                        {previous.status === 'complete'
                          ? 'Already rendered'
                          : previous.status === 'cancelled' || previous.status === 'failed'
                            ? 'Stopped · Reuse in library'
                            : 'Already in queue'}
                        {x.selected && !sent ? ' · Render again' : ''}
                      </small>
                    )}
                  </span>
                  <ChevronDown />
                </button>
              </div>
              <div id={x.id} className="lcScript" hidden={!active}>
                {active && (
                  <>
                    <textarea
                      rows={7}
                      value={text}
                      readOnly={!!sent}
                      aria-label={'Prompt ' + (i + 1)}
                      disabled={pending}
                      onChange={(e) =>
                        change(items.map((y) => (x === y ? { ...y, prompt: e.target.value } : y)))
                      }
                    />
                    <small>{text.trim().length.toLocaleString()} / 4,000</small>
                  </>
                )}
              </div>
            </div>
          )
        })}
      </div>
      <small>
        Tap a title to edit. Your PC renders each selection in order and saves it to Local library. No cloud
        credits.
      </small>
      {invalid && (
        <small className="amber" role="alert">
          Each selected prompt needs 1 to 4,000 characters.
        </small>
      )}
      {(error || (status && !status.image)) && (
        <>
          <small className="amber" role="alert">
            {error || status?.h3Reason || 'Set up H3 Image on the host PC.'}
          </small>
          <button onClick={refresh} className="quiet">
            <RefreshCw />
            Check again
          </button>
        </>
      )}
      {!available.length ||
      (!approvalId && !selected.length && items.every((x) => matchingImage(jobs, x))) ? (
        <button className="lcStart" onClick={library}>
          Open local library
        </button>
      ) : (
        <button
          className="lcStart"
          disabled={!ready}
          onClick={() => {
            if (ready) submit(selected.map(({ id, title, prompt }) => ({ id, title, prompt: prompt.trim() })))
          }}
        >
          {pending ? <LoaderCircle /> : <Cpu />}
          {pending
            ? 'Queuing…'
            : !status && !error
              ? 'Checking your PC…'
              : 'Generate ' + selected.length + ' image' + (selected.length === 1 ? '' : 's') + ' locally'}
        </button>
      )}
    </section>
  )
}

// One poll per group rather than one timer per thumbnail. A removed item must
// never reappear, even if a response races a library deletion or chat switch.
export function ImageGrid({
  jobs,
  library,
  update,
}: {
  jobs: LocalChatJob[]
  library: (id: string) => void
  update: Dispatch<SetStateAction<LocalChatJob[]>>
}) {
  const [retry, setRetry] = useState(false)
  const live = jobs
    .filter((j) => j.status === 'running' || j.status === 'queued')
    .map((j) => j.id)
    .join(',')
  useEffect(() => {
    if (!live) return
    const controller = new AbortController()
    const ids = live.split(',')
    let timer: number
    async function poll() {
      try {
        const fresh: LocalJob[] = []
        for (let i = 0; i < ids.length; i += imageLimit) {
          fresh.push(
            ...(await api<LocalJob[]>(
              'local-media/progress',
              { ids: ids.slice(i, i + imageLimit) },
              controller.signal,
            )),
          )
        }
        if (controller.signal.aborted) return
        setRetry(false)
        const latest = new Map(fresh.map((x) => [x.id, x]))
        update((prev) =>
          prev.filter((j) => !ids.includes(j.id) || latest.has(j.id)).map((j) => latest.get(j.id) ?? j),
        )
      } catch {
        if (controller.signal.aborted) return
        setRetry(true)
      }
      timer = window.setTimeout(poll, document.hidden ? 8000 : 2500)
    }
    void poll()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [live, update])
  const done = jobs.filter((j) => j.status === 'complete').length
  const active = jobs.find((j) => j.status === 'running')
  const hosted = jobs.some((j) => j.provider === 'codex')
  const mixed = hosted && jobs.some((j) => j.provider !== 'codex')
  return (
    <section
      className="turn lcTurn liGrid"
      aria-label={mixed ? 'Local and ChatGPT images' : hosted ? 'ChatGPT images' : 'Local images'}
    >
      <div className="lcCard">
        <div className="lcTitle">
          <Image />
          {mixed ? 'Images' : hosted ? 'ChatGPT Image' : 'H3 Image'}
          <small>
            {hosted ? <Cloud /> : <Cpu />}
            {mixed ? 'Mixed' : hosted ? 'Hosted' : 'Local'} · {done}/{jobs.length}
          </small>
        </div>
        <div className="liTiles">
          {jobs.map((job, i) => {
            const path = '/api/local-media/download/' + encodeURIComponent(job.id)
            const ok =
              job.status === 'complete' &&
              job.result?.id === job.id &&
              job.result.kind === 'image' &&
              job.result.url === path
            const title =
              (job.provider === 'codex' ? 'ChatGPT · ' : '') +
              (job.imageTitle || job.prompt.match(/^Scene:\s*(.+)/im)?.[1] || job.prompt.split('\n')[0])
            return (
              <button
                className="liTile"
                key={job.id}
                title={title}
                aria-label={'Image ' + (i + 1) + ' · ' + title.slice(0, 65) + ' · ' + job.status}
                onClick={() => library(job.id)}
              >
                {ok ? (
                  <img src={path} alt={title} loading="lazy" />
                ) : (
                  <span className="liWait">
                    {job.status === 'running' ? <LoaderCircle /> : <Image />}
                    {job.status === 'running' ? 'Rendering' : job.status}
                  </span>
                )}
                <span className="liCaption">
                  <b>
                    {mixed ? (job.provider === 'codex' ? 'ChatGPT' : 'H3') : String(i + 1).padStart(2, '0')}
                  </b>
                  {ok && <Check />}
                </span>
              </button>
            )
          })}
        </div>
        <small role="status">
          {retry
            ? 'Reconnecting to your PC…'
            : active
              ? active.progress
              : 'Tap an image for the full preview, prompt and download.'}
        </small>
      </div>
    </section>
  )
}
