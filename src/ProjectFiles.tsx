import { useEffect, useRef, useState } from 'react'
import type { Attachment, CodePatch } from '../chat'
import { ProjectNotes } from './ProjectNotes'
import type { ProjectMemory } from './ProjectMemory'
import { api } from './context'
import { ChevronRight, FileCode2, Map as MapIcon, Plus, Search } from 'lucide-react'
import type { MapEntry } from '../server/projectMap'
import './map.css'

type Files = {
  files: string[]
  notice?: string
  masked: string[]
  omitted: string[]
  images: string[]
  map: MapEntry[]
}

function MapRow({
  entry,
  masked,
  open,
  prompt,
}: {
  entry: MapEntry
  masked: boolean
  open: boolean
  prompt: (text: string) => void
}) {
  const { file, language, symbols, lines, partial } = entry
  const [expanded, expand] = useState(open)
  const [limit, show] = useState(40)
  return (
    <details open={expanded} onToggle={(e) => expand(e.currentTarget.open)}>
      <summary>
        <ChevronRight aria-hidden="true" />
        <span>
          <b>{file}</b>
          <small>
            {language} · {lines} {lines === 1 ? 'line' : 'lines'}
            {masked && <em> · credentials masked</em>}
            {partial && <em> · partial index</em>}
          </small>
        </span>
        {!!symbols.length && <span className="mapCount">{symbols.length}</span>}
      </summary>
      {expanded && (
        <div className="mapSymbols">
          <button
            type="button"
            aria-label={'Add file ' + file + ' to message'}
            onClick={() => prompt('Focus on ' + file + ' ')}
          >
            <FileCode2 aria-hidden="true" /> Add file path <Plus aria-hidden="true" />
          </button>
          {symbols.slice(0, limit).map((s, i) => (
            <button
              type="button"
              key={i}
              aria-label={'Add ' + s.name + ' from ' + file + ' line ' + s.line}
              title={'Add ' + file + ':' + s.line + ' to message'}
              onClick={() => prompt('Focus on ' + file + ':' + s.line + ' (' + s.name + ') ')}
            >
              <span className="mapLine">{s.line}</span>
              <b>{s.name}</b>
              <small>{s.role ?? s.kind}</small>
              <Plus aria-hidden="true" />
            </button>
          ))}
          {symbols.length > limit && (
            <button type="button" onClick={() => show(limit + 40)}>
              Show more symbols
            </button>
          )}
        </div>
      )}
    </details>
  )
}

function ProjectMap({ files, prompt }: { files: Files; prompt: (text: string) => void }) {
  const [query, search] = useState('')
  const [limit, show] = useState(40)
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
  const rows = files.map.flatMap((entry) => {
    const path = (entry.file + ' ' + entry.language).toLowerCase()
    const other = words.filter((word) => !path.includes(word))
    if (!other.length) return [entry]
    const symbols = entry.symbols.filter((s) => {
      const hint = (s.name + ' ' + s.kind + ' ' + (s.role ?? '') + ' :' + s.line).toLowerCase()
      return other.every((word) => hint.includes(word))
    })
    return symbols.length ? [{ ...entry, symbols }] : []
  })
  const total = rows.reduce((count, entry) => count + entry.symbols.length, 0)
  return (
    <section className="projectMap" aria-label="Project map">
      <header>
        <MapIcon aria-hidden="true" />
        <strong>Project map</strong>
        <small aria-live="polite">
          {rows.length} {rows.length === 1 ? 'file' : 'files'} · {total} {total === 1 ? 'symbol' : 'symbols'}
        </small>
      </header>
      {files.notice && <small role="status">{files.notice}</small>}
      {!!files.files.length ? (
        <>
          <div className="mapSearch">
            <Search aria-hidden="true" />
            <input
              type="search"
              maxLength={160}
              aria-label="Search project map"
              placeholder="Find a file, symbol or role…"
              value={query}
              onChange={(e) => {
                search(e.target.value)
                show(e.target.value.trim() ? 12 : 40)
              }}
            />
          </div>
          <div className="mapList" key={query}>
            {!rows.length && <small>No matching paths or symbols.</small>}
            {rows.slice(0, limit).map((entry) => (
              <MapRow
                key={entry.file}
                entry={entry}
                masked={files.masked.includes(entry.file)}
                open={!!words.length}
                prompt={prompt}
              />
            ))}{' '}
            {rows.length > limit && (
              <button type="button" onClick={() => show(limit + 40)}>
                Show more files
              </button>
            )}
          </div>
          <small>
            Choose a symbol to add its path and line to your message. Roles are inferred from names.
          </small>
        </>
      ) : (
        <small>No eligible sources yet. You can ask for new files in chat.</small>
      )}
      {(files.images.length > 0 || files.masked.length > 0 || files.omitted.length > 0) && (
        <details className="mapCoverage">
          <summary>
            <ChevronRight aria-hidden="true" /> {files.images.length}{' '}
            {files.images.length === 1 ? 'image' : 'images'} · {files.masked.length} masked ·{' '}
            {files.omitted.length} excluded
          </summary>
          {files.masked.map((f) => (
            <small key={f}>{f} · credentials masked</small>
          ))}
          {files.omitted.map((f) => (
            <small key={f}>{f} · excluded for sensitive content</small>
          ))}
          {files.images.map((f) => (
            <small key={f}>{f} · image</small>
          ))}
        </details>
      )}
    </section>
  )
}

export function ProjectFiles({
  project,
  memory,
  image,
  prompt,
  switchTo,
}: {
  switchTo: (project: string) => void
  project: string
  memory: ProjectMemory
  image: (a: Attachment) => void
  prompt: (s: string) => void
}) {
  const selection = useRef(0)
  const [files, list] = useState<Files>()
  const [err, warn] = useState(''),
    [asset, set] = useState<Attachment>()
  const [copy, proposal] = useState<CodePatch['copy']>(),
    [pending, busy] = useState(false)
  const [url, view] = useState('')
  async function duplicate() {
    busy(true)
    warn('')
    try {
      const data = await api('chat/project/' + project + '/copy', { name, approve: copy?.hash })
      proposal(data)
    } catch (e) {
      proposal(undefined)
      warn((e as Error).message)
    } finally {
      busy(false)
    }
  }
  const [name, rename] = useState('')
  const route = 'chat/project/' + project + '/images'
  useEffect(() => {
    api(route)
      .then(list)
      .catch((e) => warn(e.message))
  }, [project])
  return (
    <div className="fileInspector">
      {err && <p className="amber">{err}</p>}
      {!files && !err && <small role="status">Mapping local sources…</small>}
      {files && <ProjectMap files={files} prompt={prompt} />}
      <ProjectNotes project={project} memory={memory} />
      {files && (
        <>
          {!files.notice && files.files.includes('index.html') && (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                if (!pending && !copy?.project) void duplicate()
              }}
            >
              <label>
                New test folder
                <input
                  value={name}
                  required
                  maxLength={80}
                  placeholder="My test build"
                  disabled={pending || !!copy?.project}
                  onChange={(e) => {
                    proposal(undefined)
                    rename(e.target.value)
                  }}
                />
              </label>
              {copy && (
                <small>
                  {copy.count} files · {copy.assets} assets · {(copy.bytes / 1048576).toFixed(2)} MiB. New
                  folder inside the selected project. Original files stay unchanged.{' '}
                  {copy.masked.length ? 'Credentials removed from ' + copy.masked.join(', ') + '. ' : ''}
                  {copy.omitted.length ? 'Excluded source includes ' + copy.omitted.join(', ') : ''}
                </small>
              )}
              {copy?.project ? (
                <>
                  <strong>Created {name}</strong>
                  {url ? (
                    <a href={url} target="_blank" rel="noreferrer">
                      Open preview ↗
                    </a>
                  ) : (
                    <button
                      type="button"
                      onClick={() =>
                        api('chat/project/' + copy.project + '/preview', {})
                          .then((d) => view(d.url))
                          .catch((e) => warn(e.message))
                      }
                    >
                      Start 15 min preview
                    </button>
                  )}
                  <button type="button" className="primary" onClick={() => switchTo(copy.project!)}>
                    Chat in copy
                  </button>
                </>
              ) : (
                <>
                  <button className="primary" disabled={!name.trim() || pending}>
                    {pending ? 'Checking files…' : copy ? 'Confirm test copy' : 'Create test copy'}
                  </button>
                  <button
                    type="button"
                    disabled={!name.trim() || pending}
                    onClick={() =>
                      prompt(
                        'Create a separate playable test copy named “' +
                          name +
                          '” with propose_test_copy. Preserve the mechanics and existing assets. ',
                      )
                    }
                  >
                    Draft a request with edits
                  </button>
                </>
              )}
            </form>
          )}
          {!!files.images.length && (
            <details>
              <summary>Preview or attach a project image</summary>
              <select
                aria-label="Project image"
                defaultValue=""
                onChange={(e) => {
                  const file = e.target.value
                  const request = ++selection.current
                  warn('')
                  set(undefined)
                  api(route + '?file=' + encodeURIComponent(file))
                    .then((data) => {
                      if (request === selection.current)
                        set({ name: file.split('/').at(-1)!, image: data.image })
                    })
                    .catch((e) => {
                      if (request === selection.current) warn(e.message)
                    })
                }}
              >
                <option value="" disabled>
                  Choose an image
                </option>
                {files.images.map((f) => (
                  <option key={f}>{f}</option>
                ))}
              </select>
              {asset && (
                <>
                  <img src={asset.image} alt={asset.name} />
                  <button onClick={() => image(asset)}>Attach for next message</button>
                </>
              )}
            </details>
          )}
        </>
      )}
    </div>
  )
}
