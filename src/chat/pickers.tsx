import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { Check, X } from 'lucide-react'
import { useSheetSwipe } from '../useSheetSwipe'
import { modes } from './helpers'

// Non-modal dialog anchored above the composer. It keeps the dialog role and
// sheet dismiss gestures while staying outside the centered modal Sheet.
export function PickerPopover({
  title,
  kind,
  close,
  children,
}: {
  title: string
  kind: 'models' | 'effort'
  close: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const shut = useRef(close)
  shut.current = close
  useSheetSwipe(ref)
  useLayoutEffect(() => {
    const dialog = ref.current!
    const fit = () => {
      const host = dialog.closest('.composer')
      if (!host) return
      const top = host.getBoundingClientRect().top
      const room = Math.max(160, Math.min(window.innerHeight * 0.7, top - 28))
      dialog.style.setProperty('--picker-space', room + 'px')
    }
    fit()
    window.addEventListener('resize', fit)
    window.visualViewport?.addEventListener('resize', fit)
    return () => {
      window.removeEventListener('resize', fit)
      window.visualViewport?.removeEventListener('resize', fit)
    }
  }, [])
  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    // Capture clicks outside the popover so a control behind it still receives
    // its click. Swipes and scroll drags never emit click, so they stay open.
    const outside = (e: MouseEvent) => {
      if (!(e.target instanceof Node) || dialog.contains(e.target)) return
      shut.current()
    }
    const keys = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      shut.current()
    }
    document.addEventListener('click', outside, true)
    document.addEventListener('keydown', keys, true)
    return () => {
      document.removeEventListener('click', outside, true)
      document.removeEventListener('keydown', keys, true)
    }
  }, [])
  return (
    <dialog ref={ref} open className={'pickerPop pickerPop-' + kind} aria-label={title} onCancel={close}>
      <div className="pickerPopHead" data-sheet-handle="">
        <h2>{title}</h2>
        <button type="button" className="quiet" aria-label="Close" onClick={close}>
          <X />
        </button>
      </div>
      <div className="chatSheet pickerPopBody">{children}</div>
    </dialog>
  )
}

export function EffortPicker({
  effort,
  choose,
  close,
  focus,
}: {
  effort: string
  choose: (id: string) => void
  close: () => void
  focus: () => void
}) {
  return (
    <PickerPopover title="Reasoning effort" kind="effort" close={close}>
      {modes.map(([id, name, why]) => (
        <button
          key={id}
          className="pickLine"
          onClick={() => {
            choose(id)
            close()
            focus()
          }}
        >
          <span>
            {name}
            <small>{why}</small>
          </span>
          {effort === id && <Check />}
        </button>
      ))}
      <small>Reasoning counts toward output cost. Maximum uses xhigh.</small>
    </PickerPopover>
  )
}
