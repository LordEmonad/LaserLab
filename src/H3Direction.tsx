import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, Copy, PencilLine } from 'lucide-react'
import { defaults, formatH3, isH3Script, type H3Context, type H3Options } from '../h3Prompt'
import './h3Direction.css'

const key = 'laserlab.h3.direction'
const changed = 'laserlab-h3-direction'

// An open review keeps the options the user saw. New reviews start from the
// workspace defaults, including on devices with storage disabled.
let workspace: H3Options | undefined
export function applyDirection(settings?: import('../shared').StudioConfig) {
  workspace = settings?.customized
    ? { consistency: settings.values.consistency, montage: settings.values.montage }
    : undefined
}
export function readDirection(): H3Options {
  if (workspace) return { ...workspace }
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null')
    return {
      consistency: typeof saved?.consistency === 'boolean' ? saved.consistency : defaults.consistency,
      montage: typeof saved?.montage === 'boolean' ? saved.montage : defaults.montage,
    }
  } catch {
    return { ...defaults }
  }
}

export function useH3Direction(initial?: H3Options) {
  const isolated = initial?.raw === true
  const [options, set] = useState<H3Options>(() =>
    initial
      ? { consistency: initial.consistency, montage: initial.montage, raw: initial.raw }
      : readDirection(),
  )
  useEffect(() => {
    if (isolated) return
    const refresh = () => {
      const next = readDirection()
      set((current) => ({ ...next, raw: current.raw }))
    }
    window.addEventListener(changed, refresh)
    return () => window.removeEventListener(changed, refresh)
  }, [isolated])
  const setOptions = useCallback(
    ({ consistency, montage, raw }: H3Options) => {
      // Share only the two preferences across mounted composers, never their prompts.
      const next = { consistency, montage }
      set({ ...next, raw })
      if (workspace || isolated) return
      try {
        localStorage.setItem(key, JSON.stringify(next))
        window.dispatchEvent(new Event(changed))
      } catch {
        // Private browsing can disable storage. The open composer still works.
      }
    },
    [isolated],
  )
  return [options, setOptions] as const
}

type Props = H3Context & {
  options: H3Options
  onChange: (options: H3Options) => void
  prompt: string
  onUse?: (script: string) => void
  onSeconds?: (seconds: 5 | 10) => void
  openPreview?: boolean
  disabled?: boolean
}

export function H3Direction({
  options,
  onChange,
  prompt,
  local,
  seconds,
  reference,
  references,
  aspect,
  silent,
  continuation,
  onUse,
  onSeconds,
  openPreview = false,
  disabled = false,
}: Props) {
  const [open, expand] = useState(openPreview)
  const [feedback, report] = useState<'copied' | 'manual'>()
  const preview = useRef<HTMLPreElement>(null)
  const supplied = isH3Script(prompt)
  const compiled = formatH3(prompt, options, {
    local,
    seconds,
    reference,
    references,
    aspect,
    silent,
    continuation,
  })
  const limit = local ? 4000 : 32000
  useEffect(() => {
    report(undefined)
  }, [compiled])
  useEffect(() => {
    if (feedback === 'copied') {
      const timer = window.setTimeout(() => report(undefined), 1800)
      return () => window.clearTimeout(timer)
    }
    if (feedback === 'manual' && preview.current) {
      preview.current.focus()
      const range = document.createRange()
      range.selectNodeContents(preview.current)
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
    }
  }, [feedback])
  async function copy() {
    report(undefined)
    try {
      await navigator.clipboard.writeText(compiled)
      report('copied')
    } catch {
      expand(true)
      report('manual')
    }
  }
  return (
    <section className="h3Direction" aria-label="H3 direction">
      {local && onSeconds && (
        <>
          <div className="h3Duration" role="group" aria-label="Video duration">
            <strong>Duration</strong>
            {([5, 10] as const).map((n) => (
              <button
                type="button"
                key={n}
                disabled={disabled}
                aria-label={n + ' seconds'}
                aria-pressed={seconds === n}
                onClick={() => onSeconds(n)}
              >
                {n} sec
              </button>
            ))}
          </div>
          {(supplied || options.raw) && (
            <div className="h3Notice">
              Output length is {seconds} seconds. Check any timecodes in your script before submitting.
            </div>
          )}
        </>
      )}
      <div className="h3Modes">
        {(['consistency', 'montage'] as const).map((mode) => {
          const checked = options[mode]
          const title = mode === 'consistency' ? 'Consistency' : 'Montage'
          const detail =
            mode === 'consistency'
              ? checked
                ? 'Keep details steady'
                : 'Allow variation'
              : checked
                ? 'Distinct beats'
                : 'One scene'
          return (
            <button
              key={mode}
              type="button"
              className="h3Mode"
              role="switch"
              aria-label={title}
              aria-checked={checked}
              disabled={disabled || supplied || !!options.raw}
              title={detail}
              onClick={() => onChange({ ...options, [mode]: !checked })}
            >
              {title}
              <span className="h3Track" aria-hidden="true" />
              <span className="h3Detail">{detail}</span>
            </button>
          )
        })}
      </div>
      <div className="h3Actions">
        <button
          className="h3Raw"
          type="button"
          role="switch"
          aria-label="Use as written"
          aria-checked={!!options.raw}
          disabled={disabled}
          title="Keep the exact wording of this draft without applying the formatter"
          onClick={() => onChange({ ...options, raw: !options.raw })}
        >
          <span className="h3Track" aria-hidden="true" />
          Use as written
        </button>
        {onUse && (
          <button
            className="h3Edit"
            type="button"
            disabled={disabled || !compiled.trim()}
            title="Move the compiled prompt into the editor and keep your edits as written"
            onClick={() => {
              onChange({ ...options, raw: true })
              onUse(compiled)
            }}
          >
            <PencilLine /> Edit script
          </button>
        )}
      </div>
      {supplied && (
        <div className="h3Notice" role="status">
          Prepared script detected. It stays unchanged.{' '}
          {onUse ? 'Choose Edit script to revise it.' : 'Edit it in the prompt field.'}
        </div>
      )}
      <div className="h3Preview">
        <details open={open} onToggle={(event) => expand(event.currentTarget.open)}>
          <summary aria-label="Compiled prompt">
            <ChevronDown aria-hidden="true" /> Compiled prompt
            <span>{compiled.length.toLocaleString()} chars</span>
          </summary>
          <pre ref={preview} tabIndex={0} aria-label="Compiled H3 prompt">
            {compiled || 'Add a prompt to preview it here.'}
          </pre>
        </details>
        <button
          type="button"
          className="h3Copy"
          aria-label="Copy compiled prompt"
          title="Copy compiled prompt"
          disabled={!compiled.trim()}
          onClick={copy}
        >
          {feedback === 'copied' ? <Check /> : <Copy />}
          <span role="status">{feedback === 'copied' ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      {feedback === 'manual' && (
        <div className="h3Notice" role="status">
          Use your device’s Copy command on the selected text.
        </div>
      )}
      {compiled.length > limit && (
        <div className="h3Notice h3Limit" role="alert">
          The compiled prompt exceeds {limit.toLocaleString()} characters. Shorten it before generating.
        </div>
      )}
    </section>
  )
}
