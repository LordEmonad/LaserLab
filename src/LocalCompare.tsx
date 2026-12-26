import { useMemo, useRef, useState, type CSSProperties } from 'react'
import { diffWordsWithSpace } from 'diff'
import {
  ArrowLeftRight,
  ChevronRight,
  ChevronsLeftRight,
  Columns2,
  ImagePlus,
  LoaderCircle,
  MessageSquare,
  PencilLine,
  RefreshCw,
} from 'lucide-react'
import { canReference, filesize, stamp, type Still } from './stillVersions'
import './localCompare.css'

type Size = { width: number; height: number }
type Props = {
  pair: [Still, Still]
  reuse: (job: Still, reference?: boolean) => void
  openChat?: (id: string) => void
}

function Changes({ pair }: Pick<Props, 'pair'>) {
  const [before, after] = pair
  const diff = useMemo(
    () => diffWordsWithSpace(before.prompt, after.prompt, { timeout: 40, maxEditLength: 1024 }),
    [before.prompt, after.prompt],
  )
  if (before.prompt === after.prompt) return <p>Both versions used the same prompt.</p>
  if (!diff) return <p>These prompts are very different. Open each prompt in Versions to read it in full.</p>
  return (
    <section aria-label="Prompt changes" className="lvChanges">
      <div>
        <del>Removed</del>
        <ins>Added</ins>
      </div>
      <p>
        {diff.map((part, i) =>
          part.added ? (
            <ins key={i}>{part.value}</ins>
          ) : part.removed ? (
            <del key={i}>{part.value}</del>
          ) : (
            part.value
          ),
        )}
      </p>
    </section>
  )
}

export function LocalCompare({ pair, reuse, openChat }: Props) {
  const [split, setSplit] = useState(50)
  const [reversed, reverse] = useState(false)
  const [changes, showChanges] = useState(false)
  const [active, choose] = useState(pair[1].id)
  const info = useRef<HTMLDivElement>(null)
  function details(id?: string) {
    if (id) choose(id)
    showChanges(!id)
    info.current?.scrollTo(0, 0)
  }
  const [sizes, measure] = useState<Record<string, Size>>({})
  const [failed, fail] = useState(false)
  const [attempt, retry] = useState(0)
  const slider = useRef<HTMLInputElement>(null)
  const sides = reversed ? [pair[1], pair[0]] : pair
  const label = (job: Still) => (job.id === pair[0].id ? 'Before' : 'After')
  const ready = !failed && pair.every((job) => sizes[job.id])
  const aspect = ready ? Math.max(...pair.map((j) => sizes[j.id].width / sizes[j.id].height)) : 2 / 3
  const value = split + '% ' + label(sides[0]) + ', ' + (100 - split) + '% ' + label(sides[1])
  return (
    <section className="lmOutput lvCompare" aria-label="Compare images">
      <div className="lvCanvas">
        <div className="lvStage">
          {failed ? (
            <div role="alert" className="lmState">
              <strong>Couldn’t load both images</strong>
              <button
                onClick={() => {
                  measure({})
                  fail(false)
                  retry((n) => n + 1)
                }}
              >
                <RefreshCw />
                Retry comparison
              </button>
            </div>
          ) : (
            <>
              {!ready && (
                <div className="lvLoading" role="status">
                  <LoaderCircle className="lmSpin" />
                  Loading originals…
                </div>
              )}
              <div
                className="lvPair"
                key={attempt}
                style={
                  {
                    '--aspect': aspect,
                    '--split': split + '%',
                    visibility: ready ? 'visible' : 'hidden',
                  } as CSSProperties
                }
              >
                {sides.map((job, i) => (
                  <img
                    key={job.id}
                    src={job.result.url}
                    alt={label(job) + (job.provider === 'codex' ? ' ChatGPT image' : ' image')}
                    draggable={false}
                    className={i === 0 ? 'lvLeft' : 'lvRight'}
                    onLoad={(event) => {
                      const { naturalWidth: width, naturalHeight: height } = event.currentTarget
                      if (!width || !height) return fail(true)
                      measure((v) => ({ ...v, [job.id]: { width, height } }))
                    }}
                    onError={() => fail(true)}
                  />
                ))}
                {sides.map((job, i) => (
                  <span
                    key={'badge-' + job.id}
                    className="lvBadge"
                    data-label={label(job)}
                    hidden={i === 0 ? split < 29 : split > 71}
                  >
                    {label(job)}
                  </span>
                ))}
                <input
                  ref={slider}
                  type="range"
                  min={0}
                  max={100}
                  value={split}
                  aria-label="Image comparison divider"
                  aria-valuetext={value}
                  onChange={(e) => setSplit(e.currentTarget.valueAsNumber)}
                />
                {split > 0 && split < 100 && (
                  <span className="lvDivider" aria-hidden="true">
                    <ChevronsLeftRight />
                  </span>
                )}
              </div>
            </>
          )}
        </div>
        <div className="lvControls">
          <div role="group" aria-label="Comparison view">
            <button
              disabled={!ready}
              aria-pressed={split === 100}
              onClick={() => {
                setSplit(100)
                choose(sides[0].id)
              }}
            >
              {label(sides[0])}
            </button>
            <button
              disabled={!ready}
              aria-pressed={split > 0 && split < 100}
              onClick={() => {
                setSplit(50)
                slider.current?.focus({ preventScroll: true })
              }}
            >
              <Columns2 />
              Split
            </button>
            <button
              disabled={!ready}
              aria-pressed={split === 0}
              onClick={() => {
                setSplit(0)
                choose(sides[1].id)
              }}
            >
              {label(sides[1])}
            </button>
          </div>
          <button
            className="lmIcon"
            aria-label="Swap sides"
            title="Swap sides"
            disabled={!ready}
            onClick={() => {
              reverse((v) => !v)
              setSplit(100 - split)
            }}
          >
            <ArrowLeftRight />
          </button>
        </div>
      </div>
      <div className="lmInfo lvInfo" ref={info}>
        <div role="group" aria-label="Comparison details" className="lvTabs">
          <button className="lvTabWide" aria-pressed={!changes} onClick={() => details(active)}>
            Versions
          </button>
          {sides.map((job) => (
            <button
              key={job.id}
              className="lvTabPhone"
              data-label={label(job)}
              aria-pressed={!changes && active === job.id}
              onClick={() => details(job.id)}
            >
              {label(job)} info
            </button>
          ))}
          <button aria-label="Prompt changes" aria-pressed={changes} onClick={() => details()}>
            <span className="lvTabWide">Prompt changes</span>
            <span className="lvTabPhone">Changes</span>
          </button>
        </div>
        {changes ? (
          <Changes pair={pair} />
        ) : (
          sides.map((job) => {
            const size = sizes[job.id]
            const hosted = job.provider === 'codex'
            const reference =
              !hosted &&
              canReference(job) &&
              ready &&
              size.width <= 4096 &&
              size.height <= 4096 &&
              size.width * size.height <= 8000000
            return (
              <article
                key={job.id}
                data-active={active === job.id}
                aria-label={label(job) + ' version'}
                className="lvVersion"
              >
                <div className="lvSource">
                  <img
                    src={job.result.url + '?view=thumb'}
                    alt=""
                    onError={(e) => {
                      e.currentTarget.hidden = true
                    }}
                  />
                  <div>
                    <strong data-label={label(job)}>{label(job)}</strong>
                    <span>{job.imageTitle || (hosted ? 'ChatGPT Image' : 'H3 Image')}</span>
                    {hosted && <small>Hosted by ChatGPT{job.codexModel ? ' · ' + job.codexModel : ''}</small>}
                    <small>{stamp(job.created)}</small>
                    <small>
                      {size && size.width + ' × ' + size.height + ' · '}
                      {filesize(job.result.bytes)} · PNG
                    </small>
                  </div>
                </div>
                <details
                  onToggle={(e) => {
                    if (e.currentTarget.open) e.currentTarget.scrollIntoView({ block: 'start' })
                  }}
                >
                  <summary>
                    Prompt <ChevronRight />
                  </summary>
                  <p>{job.prompt}</p>
                </details>
                <div className="lvActions">
                  {hosted ? (
                    job.chatId &&
                    openChat && (
                      <button onClick={() => openChat(job.chatId!)}>
                        <MessageSquare />
                        Open original chat
                      </button>
                    )
                  ) : (
                    <button onClick={() => reuse(job)}>
                      <PencilLine />
                      Reuse prompt
                    </button>
                  )}
                  {reference && (
                    <button onClick={() => reuse(job, true)}>
                      <ImagePlus />
                      Use as reference
                    </button>
                  )}
                </div>
                {!hosted && !job.chatId && <small>Only images linked to a chat can guide a revision.</small>}
              </article>
            )
          })
        )}
      </div>
    </section>
  )
}
