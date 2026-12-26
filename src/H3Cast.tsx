import { useEffect, useId, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  FolderOpen,
  ImagePlus,
  LoaderCircle,
  Save,
  Trash2,
  X,
} from 'lucide-react'
import { h3ReferenceIssue, type H3Reference } from '../imgn'
export type { H3Reference } from '../imgn'
import './h3Cast.css'

type Props = {
  value: H3Reference[]
  onChange: (refs: H3Reference[]) => void
  onBusy?: (busy: boolean) => void
  onError?: (message: string) => void
  disabled?: boolean
}
const MiB = 1024 * 1024
const roles = ['Body', 'Face', 'Pose', 'Product', 'Setting']
const separator = ' · '
const profileChanged = 'laserlab-h3-profiles'
const validSource = /^data:image\/(?:png;base64,iVBORw0KGgo|jpeg;base64,\/9j\/)[A-Za-z0-9+/]*={0,2}$/
const bytes = (s: string) =>
  ((s.length - s.indexOf(',') - 1) / 4) * 3 - (s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0)
export function h3Error(value: H3Reference[] = []): string | undefined {
  if (!Array.isArray(value) || value.length > 8) return 'Choose up to eight H3 reference images.'
  let size = 0
  for (const [i, ref] of value.entries()) {
    if (
      !ref ||
      typeof ref.source !== 'string' ||
      typeof ref.name !== 'string' ||
      typeof ref.role !== 'string' ||
      ref.source.length > 11200000 ||
      !validSource.test(ref.source) ||
      !Number.isInteger(bytes(ref.source))
    )
      return 'Select a valid local image for @Image' + (i + 1) + '.'
    size += bytes(ref.source)
    const issue = h3ReferenceIssue(ref.name, ref.role)
    if (issue) return '@Image' + (i + 1) + ' · ' + issue
  }
  if (size > 8 * MiB) return 'The prepared reference images exceed 8 MiB combined. Remove an image.'
}

class InputError extends Error {}
// Decode only a user-selected raster file. Re-encoding drops filenames, EXIF,
// GPS coordinates and embedded metadata before the draft or local profile sees it.
async function prepare(file: File) {
  if (!file.size || file.size > 8 * MiB) throw new InputError('Choose non-empty files up to 8 MiB each.')
  const b = new Uint8Array(await file.slice(0, 12).arrayBuffer())
  const marker = String.fromCharCode(...b)
  if (!(
    (file.type === 'image/png' && marker.startsWith('\x89PNG\r\n\x1a\n')) ||
    (file.type === 'image/jpeg' && marker.startsWith('\xff\xd8\xff')) ||
    (file.type === 'image/webp' && marker.startsWith('RIFF') && marker.endsWith('WEBP'))
  ))
    throw new InputError('Choose a PNG, JPEG or WebP image.')
  const image = await createImageBitmap(file).catch(() => {
    throw new InputError('This image could not be decoded. Try another PNG, JPEG or WebP.')
  })
  try {
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    if (!ctx || !image.width || !image.height)
      throw new InputError('Image resizing is unavailable in this browser.')
    // Reserve the same space for each slot so a later upload always fits.
    for (const limit of [1600, 1200, 900, 640]) {
      const scale = Math.min(1, limit / Math.max(image.width, image.height))
      canvas.width = Math.max(1, Math.round(image.width * scale))
      canvas.height = Math.max(1, Math.round(image.height * scale))
      ctx.imageSmoothingQuality = 'high'
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
      if (file.type === 'image/png' && limit === 1600) {
        const png = canvas.toDataURL('image/png')
        if (bytes(png) <= MiB) return png
      }
      const jpeg = canvas.toDataURL('image/jpeg', 0.91)
      if (bytes(jpeg) <= MiB) return jpeg
    }
    throw new InputError('This image could not fit the reference limit.')
  } finally {
    image.close()
  }
}

// Read only profile names until the user explicitly selects Load. One atomic
// write stores the ordered, re-encoded images and labels, without links or prompts.
async function profiles(operation: 'list' | 'load' | 'save' | 'delete', name = '', refs: H3Reference[] = []) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('laserlab-h3-cast', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('profiles')
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  try {
    return await new Promise<unknown>((resolve, reject) => {
      const tx = db.transaction(
        'profiles',
        operation === 'list' || operation === 'load' ? 'readonly' : 'readwrite',
      )
      const store = tx.objectStore('profiles')
      const req =
        operation === 'list'
          ? store.getAllKeys()
          : operation === 'load'
            ? store.get(name)
            : operation === 'delete'
              ? store.delete(name)
              : store.put(
                  refs.map(({ name, role, source }) => ({ name: name.trim(), role: role.trim(), source })),
                  name,
                )
      tx.oncomplete = () => resolve(req.result)
      tx.onabort = () => reject(tx.error)
    })
  } finally {
    db.close()
  }
}
function suggested(file: File, previous: H3Reference[]) {
  const hint = file.name.toLowerCase().split(/[\s_.-]+/)
  const last = previous.at(-1)
  const role =
    roles.find((r) => hint.includes(r.toLowerCase())) ??
    (last?.role.startsWith('Body') ? 'Face' : last?.role.startsWith('Face') ? 'Pose' : 'Body')
  const subject = previous.findLast((ref) => /^(Body|Face|Pose)\b/.test(ref.role))
  const prefix = role === 'Setting' || role === 'Product' ? role : 'Subject'
  let name = subject && (role === 'Face' || role === 'Pose') ? subject.name : ''
  if (!name) {
    for (const letter of 'ABCDEFGH') {
      const label = prefix + ' ' + letter
      if (!previous.some((r) => r.name === label)) {
        name = label
        break
      }
    }
  }
  return { name, role }
}
function split(role: string) {
  const preset = roles.find((r) => role === r || role.startsWith(r + separator))
  return preset
    ? { preset, notes: role.slice(preset.length + separator.length) }
    : { preset: 'Custom', notes: role }
}
const compose = (preset: string, notes: string) =>
  preset === 'Custom' ? notes : notes ? preset + separator + notes : preset

export function H3Cast({ value = [], onChange, onBusy, onError, disabled }: Props) {
  const [busy, setBusy] = useState(false)
  const [error, warn] = useState('')
  const [notice, report] = useState('')
  const [saved, setSaved] = useState<string[]>([])
  const [selected, select] = useState('')
  const [title, setTitle] = useState('')
  const [deleting, confirm] = useState(false)
  const [expanded, expand] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const id = useId()
  const alive = useRef(false)
  const lock = useRef(false)
  const busyHandler = useRef(onBusy)
  busyHandler.current = onBusy
  const locked = disabled || busy
  const issue = h3Error(value)
  const titleIssue = h3ReferenceIssue(title, 'Body')
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      if (lock.current) busyHandler.current?.(false)
    }
  }, [])
  useEffect(() => {
    if (!expanded) return
    let active = true
    function list() {
      void profiles('list')
        .then((names) => {
          if (!active || !Array.isArray(names)) return
          const labels = names.filter((n) => typeof n === 'string' && !h3ReferenceIssue(n, 'Body'))
          setSaved(labels)
          select((current) => (labels.includes(current) ? current : (labels[0] ?? '')))
          confirm(false)
        })
        .catch(() => {
          if (active) warn('Profile storage is unavailable. You can still add images to this draft.')
        })
    }
    list()
    window.addEventListener(profileChanged, list)
    return () => {
      active = false
      window.removeEventListener(profileChanged, list)
    }
  }, [expanded])
  function change(next: H3Reference[], text = '') {
    if (!alive.current) return
    onChange(next)
    warn('')
    report(text)
    confirm(false)
  }
  function edit(index: number, patch: Partial<H3Reference>) {
    change(value.map((ref, i) => (i === index ? { ...ref, ...patch } : ref)))
  }
  function move(index: number, step: number) {
    const next = [...value]
    const [ref] = next.splice(index, 1)
    next.splice(index + step, 0, ref)
    change(next, ref.name + ' moved to @Image' + (index + step + 1) + '.')
  }
  async function perform(job: () => Promise<void>) {
    if (lock.current || disabled) return
    lock.current = true
    setBusy(true)
    busyHandler.current?.(true)
    warn('')
    report('')
    try {
      await job()
    } catch (err) {
      if (!alive.current) return
      const text =
        err instanceof InputError
          ? err.message
          : 'Could not access local reference storage. Check available space and browser permissions.'
      warn(text)
      onError?.(text)
    } finally {
      lock.current = false
      if (alive.current) {
        setBusy(false)
        busyHandler.current?.(false)
      }
    }
  }
  function add(files: File[]) {
    if (!files.length) return
    void perform(async () => {
      if (value.length + files.length > 8)
        throw new InputError('Choose up to ' + (8 - value.length) + ' more images.')
      const next = [...value]
      for (const file of files) {
        if (!alive.current) return
        const source = await prepare(file)
        next.push({ source, ...suggested(file, next) })
      }
      const reason = h3Error(next)
      if (reason) throw new InputError(reason)
      change(next, 'Images prepared. Check the suggested names and roles.')
    })
  }
  function profile(action: 'load' | 'delete' | 'save') {
    const name = action === 'save' ? title.trim() : selected
    if (!name || h3ReferenceIssue(name, 'Body')) return
    if (action === 'delete' && !deleting) {
      confirm(true)
      return
    }
    void perform(async () => {
      if (action === 'save' && (!value.length || issue))
        throw new InputError(issue ?? 'Add reference images first.')
      const record = await profiles(action, name, value)
      if (action === 'load') {
        if (!Array.isArray(record) || !record.length || h3Error(record))
          throw new InputError('This profile is missing or invalid. Choose another profile.')
        change(
          record.map(({ source, name, role }) => ({ source, name, role })),
          'Loaded ' + name + ' into this draft.',
        )
        return
      }
      window.dispatchEvent(new Event(profileChanged))
      if (!alive.current) return
      if (action === 'save') {
        setTitle('')
        select(name)
      }
      report(
        action === 'save' ? 'Saved ' + name + ' on this device.' : 'Deleted ' + name + ' from this device.',
      )
      confirm(false)
    })
  }
  return (
    <section className="h3Cast" aria-label="H3 reference images" aria-busy={busy}>
      <div className="hcHead">
        <strong>
          Reference images <span>{value.length} / 8</span>
        </strong>
        <input
          hidden
          ref={input}
          disabled={locked}
          type="file"
          aria-label="Select H3 references"
          multiple
          accept="image/png,image/jpeg,image/webp"
          onChange={(e) => {
            const files = Array.from(e.currentTarget.files ?? [])
            e.currentTarget.value = ''
            add(files)
          }}
        />
        <button
          type="button"
          className="hcAdd"
          disabled={locked || value.length >= 8}
          onClick={() => input.current?.click()}
        >
          {busy ? <LoaderCircle aria-hidden="true" className="hcSpin" /> : <ImagePlus aria-hidden="true" />}
          {busy ? 'Preparing…' : 'Add images'}
        </button>
      </div>
      <p>Reuse a name for the same subject. Image order sets the prompt tags (@Image1, @Image2…).</p>
      {!value.length && <p>PNG, JPEG or WebP up to 8 MiB each. Images are resized here before upload.</p>}
      {!!value.length && (
        <>
          <datalist id={id}>
            {[...new Set(value.map((r) => r.name).filter(Boolean))].map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
          <ol className="hcList">
            {value.map((ref, index) => {
              const tag = '@Image' + (index + 1)
              const { preset, notes } = split(ref.role)
              return (
                <li key={index} className="hcCard">
                  <img
                    src={/^data:image\/(png|jpeg);base64,/.test(ref.source) ? ref.source : undefined}
                    alt={tag + ' reference'}
                  />
                  <div className="hcActions">
                    <b>{tag}</b>
                    <button
                      type="button"
                      disabled={locked || index === 0}
                      aria-label={'Move ' + tag + ' up'}
                      onClick={() => move(index, -1)}
                    >
                      <ArrowUp />
                    </button>
                    <button
                      type="button"
                      disabled={locked || index === value.length - 1}
                      aria-label={'Move ' + tag + ' down'}
                      onClick={() => move(index, 1)}
                    >
                      <ArrowDown />
                    </button>
                    <button
                      type="button"
                      disabled={locked}
                      aria-label={'Remove ' + tag}
                      onClick={() =>
                        change(
                          value.filter((_, i) => i !== index),
                          'Removed ' + tag + '.',
                        )
                      }
                    >
                      <X />
                    </button>
                  </div>
                  <div className="hcFields">
                    <label>
                      Name
                      <input
                        type="text"
                        list={id}
                        aria-label={tag + ' name'}
                        autoComplete="off"
                        disabled={locked}
                        value={ref.name}
                        placeholder="Subject A"
                        maxLength={100}
                        onChange={(e) => edit(index, { name: e.target.value })}
                      />
                    </label>
                    <label>
                      Role
                      <select
                        aria-label={tag + ' role'}
                        disabled={locked}
                        value={preset}
                        onChange={(e) => edit(index, { role: compose(e.target.value, notes) })}
                      >
                        {[...roles, 'Custom'].map((r) => (
                          <option value={r} key={r}>
                            {r}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <input
                    className="hcNote"
                    type="text"
                    aria-label={tag + ' identity notes'}
                    autoComplete="off"
                    disabled={locked}
                    value={notes}
                    placeholder={
                      preset === 'Custom'
                        ? 'Describe this reference’s role'
                        : 'Identity notes, e.g. silver boots'
                    }
                    maxLength={160 - (preset === 'Custom' ? 0 : preset.length + separator.length)}
                    onChange={(e) => edit(index, { role: compose(preset, e.target.value) })}
                  />
                </li>
              )
            })}
          </ol>
        </>
      )}
      <details className="hcProfiles" onToggle={(e) => expand(e.currentTarget.open)}>
        <summary>
          <ChevronDown aria-hidden="true" />
          Reference profiles <span>On this device</span>
        </summary>
        <p>
          Save images and labels in this browser for Studio and chat. Loading a profile replaces the current
          references. Nothing is sent until you generate.
        </p>
        {saved.length > 0 ? (
          <div className="hcStorage">
            <select
              disabled={locked}
              aria-label="Saved reference profile"
              value={selected}
              onChange={(e) => {
                select(e.target.value)
                confirm(false)
              }}
            >
              {saved.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
            <button type="button" disabled={locked || !selected} onClick={() => profile('load')}>
              <FolderOpen />
              Load
            </button>
            <button
              type="button"
              disabled={locked || !selected}
              className="hcDelete"
              aria-label={deleting ? 'Confirm delete profile' : 'Delete profile'}
              onClick={() => profile('delete')}
            >
              <Trash2 />
              {deleting ? 'Confirm' : ''}
            </button>
            {deleting && (
              <button type="button" disabled={locked} onClick={() => confirm(false)}>
                Cancel
              </button>
            )}
          </div>
        ) : (
          <p>No profiles saved yet.</p>
        )}
        <div className="hcStorage">
          <input
            aria-label="Profile name"
            type="text"
            placeholder="Profile name"
            maxLength={60}
            autoComplete="off"
            value={title}
            disabled={locked}
            onChange={(e) => setTitle(e.target.value)}
          />
          <button
            type="button"
            disabled={locked || !title.trim() || !!titleIssue || !!issue || !value.length}
            onClick={() => profile('save')}
          >
            <Save />
            {saved.includes(title.trim()) ? 'Replace profile' : 'Save profile'}
          </button>
        </div>
        {title.trim() && titleIssue && <p className="hcWarning">{titleIssue}</p>}
      </details>
      {error || issue ? (
        <p className="hcWarning" role="alert">
          {error || issue}
        </p>
      ) : (
        notice && <p role="status">{notice}</p>
      )}
    </section>
  )
}
