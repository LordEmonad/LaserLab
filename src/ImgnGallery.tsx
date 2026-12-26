import { useEffect, useRef, useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Cloud,
  Clapperboard,
  Copy,
  Download,
  Expand,
  Minimize2,
  Eye,
  EyeOff,
  Film,
  HardDrive,
  Heart,
  Image as ImageIcon,
  Images,
  LoaderCircle,
  MessageCircle,
  PencilLine,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react'
import type { GalleryItem, GalleryPage } from '../imgnGallery'
import type { Kind } from '../imgn'
import { api } from './context'
import { useViewerSwipe } from './useViewerSwipe'
import './imgnGallery.css'

type Actions = {
  connected: boolean
  busy: boolean
  reuse: (kind: Kind, prompt: string) => void
  useImage?: (url: string) => void
  useMovie?: (url: string) => void
}
const icons = { image: ImageIcon, video: Film, text: MessageCircle }
const names = { image: 'image', video: 'video', text: 'chat' }
const filters = [
  ['', 'All'],
  ['image', 'Images'],
  ['video', 'Videos'],
  ['text', 'Replies'],
]
const limit = 12
const root = 'imgn/gallery'
const detail = (e: unknown) => (e instanceof Error ? e.message : 'Gallery unavailable.')
const mb = (n: number) => Number((n / 1048576).toFixed(1)) + ' MiB'
function asset(item: GalleryItem, index: number, connected: boolean) {
  const stored = item.saved[index]
  const local =
    stored && /^[\w-]+$/.test(item.id) && stored === '/api/imgn/gallery/' + item.id + '/media/' + index
      ? stored
      : undefined
  const url = item.urls[index]
  const remote =
    connected && url && /^https:\/\/(?:[a-z0-9-]+\.)*imgnai\.com(?::443)?\/[^\s\\]*$/i.test(url)
      ? url
      : undefined
  return { local, remote }
}
function Preview({ item, src, full = false }: { item: GalleryItem; src?: string; full?: boolean }) {
  const [failed, fail] = useState(false)
  const Icon = icons[item.kind]
  if (item.kind === 'text')
    return (
      <div className="iggText">
        {!full && <MessageCircle />}
        {item.text}
      </div>
    )
  if (!src || failed)
    return (
      <div className="iggPlaceholder">
        <Icon />
        {failed ? 'Preview unavailable' : full ? 'Preview hidden' : item.kind === 'video' ? 'Video' : 'Image'}
        {failed && full && (
          <button type="button" onClick={() => fail(false)}>
            <RefreshCw />
            Retry preview
          </button>
        )}
      </div>
    )
  const props = { src, referrerPolicy: 'no-referrer' as const, onError: () => fail(true) }
  return item.kind === 'video' ? (
    <video
      {...props}
      aria-label="Gallery video"
      controls={full}
      muted={!full}
      playsInline
      preload="metadata"
    />
  ) : (
    <img {...props} alt={full ? 'Gallery image' : ''} loading={full ? 'eager' : 'lazy'} />
  )
}
function Favorite({
  item,
  locked,
  toggle,
}: {
  item: GalleryItem
  locked: boolean
  toggle: (item: GalleryItem) => void
}) {
  const label = item.favorite ? 'Unfavorite' : 'Favorite'
  return (
    <button
      type="button"
      className="iggHeart"
      aria-label={label}
      title={label}
      aria-pressed={item.favorite}
      disabled={locked}
      onClick={() => toggle(item)}
    >
      <Heart fill={item.favorite ? 'currentColor' : 'none'} />
    </button>
  )
}

type Update = (item: GalleryItem, action: 'favorite' | 'delete' | 'save', index?: number) => void
function Viewer({
  item,
  index,
  outputs,
  move,
  close,
  previews,
  update,
  locked,
  problem,
  connected,
  busy,
  reuse,
  useImage,
  useMovie,
}: Actions & {
  item: GalleryItem
  index: number
  outputs: { id: string; index: number }[]
  move: (id: string, index: number) => void
  close: () => void
  previews: boolean
  update: Update
  locked: boolean
  problem: string
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [allowed, load] = useState('')
  const [expanded, expand] = useState(false)
  const confirmBox = useRef<HTMLDivElement>(null)
  const [remove, confirm] = useState(false)
  const [copy, copied] = useState('')
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  const position = outputs.findIndex((o) => o.id === item.id && index === o.index)
  const paging = position >= 0 && outputs.length > 1
  const disabled = locked || remove
  function step(delta: number) {
    const next = outputs[position + delta]
    if (!paging || !next || disabled) return
    copied('')
    load('')
    move(next.id, next.index)
  }
  const swipe = useViewerSwipe(paging && !disabled ? item.id + ':' + index : undefined, step)
  useEffect(() => {
    if (remove) confirmBox.current?.scrollIntoView({ block: 'nearest' })
  }, [remove])
  const { local, remote } = asset(item, index, connected)
  const media = item.kind !== 'text'
  const useVideo = item.kind === 'image' ? useImage : useMovie
  const source = local || (previews || allowed === remote ? remote : undefined)
  const title = item.kind === 'text' ? 'Chat' : item.kind === 'image' ? 'Image' : 'Video'
  return (
    <dialog
      ref={dialog}
      className={'iggViewer' + (expanded ? ' iggExpanded' : '')}
      aria-label="Gallery viewer"
      onCancel={(e) => {
        e.stopPropagation()
        e.preventDefault()
        if (remove) confirm(false)
        else if (expanded) expand(false)
        else close()
      }}
      onKeyDown={(e) => {
        if (
          !paging ||
          disabled ||
          e.defaultPrevented ||
          e.altKey ||
          e.ctrlKey ||
          e.metaKey ||
          e.shiftKey ||
          e.target instanceof HTMLMediaElement
        )
          return
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault()
          step(e.key === 'ArrowRight' ? 1 : -1)
        }
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <header>
        <img width="80" src="/imgnai-wordmark.png" alt="imgnAI" />
        <strong>{title}</strong>
        {paging && (
          <div className="iggPages">
            <button
              type="button"
              aria-label="Previous output"
              onClick={() => step(-1)}
              disabled={disabled || position === 0}
            >
              <ChevronLeft />
            </button>
            <span role="status" aria-label="Outputs on this page">
              {position + 1} / {outputs.length}
            </span>
            <button
              type="button"
              aria-label="Next output"
              onClick={() => step(1)}
              disabled={disabled || position >= outputs.length - 1}
            >
              <ChevronRight />
            </button>
          </div>
        )}
        <Favorite item={item} locked={locked} toggle={() => update(item, 'favorite')} />
        {media && (
          <button
            type="button"
            disabled={remove}
            aria-label={expanded ? 'Exit expanded view' : 'Expand output'}
            onClick={() => expand(!expanded)}
          >
            {expanded ? <Minimize2 /> : <Expand />}
          </button>
        )}
        <button type="button" aria-label="Close viewer" onClick={close}>
          <X />
        </button>
      </header>
      <div className="iggStage" ref={swipe}>
        {media && !source ? (
          <div className="iggPlaceholder">
            <Cloud />
            {remote ? (
              <>
                <button type="button" onClick={() => load(remote)}>
                  <Eye /> Load preview
                </button>
                <small>Loads from imgnAI. The link may expire.</small>
              </>
            ) : (
              <small>
                {connected ? 'No supported preview link.' : 'Connect imgnAI to load this unsaved preview.'}
              </small>
            )}
          </div>
        ) : (
          <Preview key={source} item={item} src={source} full />
        )}
      </div>
      <div className="iggDetails" key={item.id + ':' + index}>
        <small>
          {item.chatId ? 'Main chat' : 'Studio'} · {new Date(item.created).toLocaleString()}
        </small>
        <strong>{item.model}</strong>
        <small>
          {item.urls.length > 1 && (
            <>
              {title} {index + 1} of {item.urls.length} in this entry ·{' '}
            </>
          )}
          {item.credits == null
            ? 'Credits unknown'
            : item.credits + (item.credits === 1 ? ' credit' : ' credits')}
        </small>
        {media && (
          <div className="iggActions">
            {!local && remote && (
              <button type="button" disabled={locked} onClick={() => update(item, 'save', index)}>
                <HardDrive /> Save locally
              </button>
            )}
            {(local || remote) && (
              <a
                className="btn"
                href={local ? local + '?download=1' : remote}
                target={local ? undefined : '_blank'}
                rel="noopener noreferrer"
                title={
                  local
                    ? 'Download the local copy'
                    : 'Download from imgnAI. If it opens in a tab, use Save As.'
                }
                download
                referrerPolicy="no-referrer"
              >
                <Download /> Download
              </a>
            )}
            {remote && useVideo && (
              <button
                type="button"
                className="iggAccent"
                disabled={locked || busy}
                onClick={() => useVideo(remote)}
              >
                <Clapperboard />
                {item.kind === 'image' ? 'Use for video' : 'Reuse video'}
              </button>
            )}
          </div>
        )}
        {media && (
          <small>
            {local
              ? 'Saved in this workspace.'
              : remote
                ? 'Save a copy in this workspace before the imgnAI link expires.'
                : 'No local copy.'}
            {local && remote && useVideo ? ' Video generation uses the original link, which can expire.' : ''}
          </small>
        )}
        {locked && (
          <small role="status">
            <LoaderCircle className="igSpin" /> Updating gallery…
          </small>
        )}
        {problem && (
          <small role="alert" className="amber">
            {problem}
          </small>
        )}
        <div className="iggPrompt">
          <div className="igTop">
            <strong>Prompt</strong>
            <button
              type="button"
              className="quiet"
              aria-label="Copy prompt"
              title="Copy prompt"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(item.prompt)
                  copied('Copied')
                } catch {
                  copied('Select text to copy')
                }
              }}
            >
              {copy || <Copy />}
            </button>
          </div>
          <p>{item.prompt}</p>
        </div>
        <div className="iggActions">
          {connected && (
            <button type="button" disabled={busy || locked} onClick={() => reuse(item.kind, item.prompt)}>
              <PencilLine />
              Reuse prompt
            </button>
          )}
          {!remove && (
            <button
              type="button"
              disabled={locked}
              className="quiet"
              aria-label="Remove from gallery"
              title="Remove from gallery"
              onClick={() => confirm(true)}
            >
              <Trash2 />
            </button>
          )}
        </div>
        {remove && (
          <div className="igConfirm" ref={confirmBox}>
            <small>
              Remove this entry and all its saved files? This cannot be undone. Chat messages will stay in
              place.
            </small>
            <div className="iggActions">
              <button type="button" onClick={() => confirm(false)}>
                Cancel
              </button>
              <button type="button" className="red" disabled={locked} onClick={() => update(item, 'delete')}>
                Remove entry
              </button>
            </div>
          </div>
        )}
      </div>
    </dialog>
  )
}

export function ImgnGallery({ latest, ...props }: Actions & { latest: string }) {
  const [page, setPage] = useState<GalleryPage>()
  const [offset, position] = useState(0)
  const [query, search] = useState('')
  const [kind, filter] = useState('')
  const [favorites, star] = useState(false)
  const [previews, load] = useState(false)
  const [selected, select] = useState('')
  const [index, move] = useState(0)
  const [fetching, fetchingPage] = useState(true)
  const [locked, lock] = useState(false)
  const [error, warn] = useState('')
  const [problem, report] = useState('')
  const [revision, refresh] = useState(0)
  const { connected } = props
  const viewer = page?.items.find((item) => item.id === selected)
  const anchor = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const controller = new AbortController()
    fetchingPage(true)
    warn('')
    const timer = window.setTimeout(
      async () => {
        const q = new URLSearchParams({ offset: String(offset), limit: String(limit) })
        if (query.trim()) q.set('q', query.trim())
        if (kind) q.set('kind', kind)
        if (favorites) q.set('favorite', 'true')
        try {
          const result = await api<GalleryPage>(root + '?' + q, undefined, controller.signal)
          if (controller.signal.aborted) return
          if (!result.items.length && offset > 0) {
            position(Math.max(0, offset - limit))
            return
          }
          setPage(result)
        } catch (e) {
          if (!controller.signal.aborted) warn(detail(e))
        } finally {
          if (!controller.signal.aborted) fetchingPage(false)
        }
      },
      query ? 180 : 0,
    )
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [offset, query, kind, favorites, latest, revision, connected])
  const reload = () => refresh((n) => n + 1)
  const changePage = (n: number) => {
    position(n)
    anchor.current?.scrollIntoView({ block: 'start' })
  }
  async function update(item: GalleryItem, action: 'favorite' | 'delete' | 'save', index = 0) {
    if (locked) return
    lock(true)
    report('')
    try {
      const path = root + '/' + encodeURIComponent(item.id) + '/' + action
      if (action === 'delete') {
        await api(path, {})
        select('')
      } else {
        const updated = await api<GalleryItem>(
          path,
          action === 'favorite' ? { favorite: !item.favorite } : { index },
        )
        setPage((p) => p && { ...p, items: p.items.map((i) => (i.id === item.id ? updated : i)) })
        if (action === 'favorite' && favorites && !updated.favorite) select('')
      }
      reload()
    } catch (e) {
      report(detail(e))
    } finally {
      lock(false)
    }
  }
  return (
    <section className="igg" aria-label="Gallery" ref={anchor}>
      <div className="iggFilters">
        <label>
          <Search />
          <input
            type="search"
            aria-label="Search gallery"
            maxLength={200}
            value={query}
            placeholder="Search gallery"
            onChange={(e) => {
              search(e.target.value)
              position(0)
            }}
          />
        </label>
        <div role="group" aria-label="Gallery type">
          {filters.map(([key, label]) => (
            <button
              type="button"
              key={key}
              aria-pressed={kind === key}
              onClick={() => {
                filter(key)
                position(0)
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <button
          type="button"
          aria-pressed={favorites}
          aria-label="Favorites"
          title="Favorites"
          onClick={() => {
            star(!favorites)
            position(0)
          }}
        >
          <Heart fill={favorites ? 'currentColor' : 'none'} />
          <span>Favorites</span>
        </button>
        <button
          type="button"
          aria-label="Refresh gallery"
          title="Refresh gallery"
          disabled={fetching || locked}
          onClick={() => {
            report('')
            reload()
          }}
        >
          <RefreshCw className={fetching ? 'igSpin' : ''} />
        </button>
      </div>
      {error && (
        <div className="igAlert" role="alert">
          {error}
          <button type="button" onClick={reload}>
            Retry
          </button>
        </div>
      )}
      {!viewer && problem && (
        <div className="igAlert" role="alert">
          {problem}
        </div>
      )}
      {page ? (
        <>
          <div className="iggInfo">
            <div>
              <strong>
                {page.total} {page.total === 1 ? 'entry' : 'entries'}
              </strong>
              <small>
                {mb(page.savedBytes)} / {mb(page.capacityBytes)} saved locally
              </small>
            </div>
            {!connected ? (
              <small>Local history only. Connect imgnAI to load remote media.</small>
            ) : (
              page.items.some((item) => item.urls.some((_, i) => !item.saved[i])) && (
                <div className="iggPreviews">
                  <small>Unsaved media loads from imgnAI. Links can expire.</small>
                  <button type="button" aria-pressed={previews} onClick={() => load(!previews)}>
                    {previews ? (
                      <>
                        <EyeOff />
                        Hide previews
                      </>
                    ) : (
                      <>
                        <Eye />
                        Load previews
                      </>
                    )}
                  </button>
                </div>
              )
            )}
          </div>
          {page.items.length ? (
            <div className="iggGrid" aria-busy={fetching}>
              {page.items.map((item, n) => {
                const Icon = icons[item.kind]
                const i = Math.max(0, item.saved.findIndex(Boolean))
                const { local, remote } = asset(item, i, connected)
                const count = item.saved.filter(Boolean).length
                const src = local || (previews ? remote : undefined)
                return (
                  <article className="iggTile" key={item.id}>
                    <button
                      type="button"
                      aria-label={'Open ' + names[item.kind] + ' ' + (n + 1)}
                      aria-haspopup="dialog"
                      aria-description={item.prompt.slice(0, 180)}
                      onClick={() => {
                        select(item.id)
                        move(i)
                        report('')
                      }}
                    >
                      <div className="iggThumb">
                        <Preview item={item} src={src} key={src} />
                        <span>
                          <Icon />
                          {item.urls.length > 1 && item.urls.length}
                        </span>
                      </div>
                      <div className="iggMeta">
                        <strong>{item.prompt}</strong>
                        <small>{item.model}</small>
                        <small>
                          {item.chatId ? 'Main chat' : 'Studio'} ·{' '}
                          {new Date(item.created).toLocaleDateString(undefined, {
                            month: 'short',
                            day: 'numeric',
                          })}
                        </small>
                        {item.kind !== 'text' && (
                          <small>
                            {local ? (
                              <>
                                <HardDrive />
                                {count === item.urls.length
                                  ? 'Saved locally'
                                  : count + ' of ' + item.urls.length + ' saved'}
                              </>
                            ) : (
                              <>
                                <Cloud />
                                {remote ? 'Link can expire' : 'No local copy'}
                              </>
                            )}
                          </small>
                        )}
                      </div>
                    </button>
                    <Favorite item={item} locked={locked} toggle={() => update(item, 'favorite')} />
                  </article>
                )
              })}
            </div>
          ) : (
            !fetching &&
            !error && (
              <div className="iggEmpty" role="status">
                <Images />
                {query || favorites || kind ? (
                  <>
                    <strong>No matching entries</strong>
                    <button
                      type="button"
                      onClick={() => {
                        filter('')
                        search('')
                        star(false)
                        position(0)
                      }}
                    >
                      Clear filters
                    </button>
                  </>
                ) : (
                  <>
                    <strong>Your imgnAI gallery is empty</strong>
                    <small>
                      Images, videos and replies from Studio and main chat appear here after generation.
                    </small>
                  </>
                )}
              </div>
            )
          )}
          {page.total > limit && (
            <div className="iggPages">
              <button
                type="button"
                aria-label="Previous page"
                disabled={!offset || fetching}
                onClick={() => changePage(offset - limit)}
              >
                <ChevronLeft />
              </button>
              {Math.floor(offset / limit) + 1} / {Math.ceil(page.total / limit)}
              <button
                type="button"
                aria-label="Next page"
                disabled={offset + limit >= page.total || fetching}
                onClick={() => changePage(offset + limit)}
              >
                <ChevronRight />
              </button>
            </div>
          )}
        </>
      ) : (
        !error && <small role="status">Opening gallery…</small>
      )}
      {viewer && (
        <Viewer
          {...props}
          item={viewer}
          index={index}
          outputs={page!.items.flatMap((entry) =>
            entry.kind === 'text' ? [] : entry.urls.map((_, index) => ({ id: entry.id, index })),
          )}
          move={(id, n) => {
            select(id)
            move(n)
            report('')
          }}
          close={() => select('')}
          previews={previews}
          update={update}
          locked={locked}
          problem={problem}
        />
      )}
    </section>
  )
}
