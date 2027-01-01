import { Suspense, lazy, useEffect, useRef, type ReactNode } from 'react'
import { LoaderCircle, X } from 'lucide-react'
import type { ControlView } from '../../control'
import type { ControlLaunch } from '../controlIntent'
import { useSheetSwipe } from '../useSheetSwipe'

const ControlPanel = lazy(() =>
  import('../ControlPanel').then(({ ControlPanel }) => ({ default: ControlPanel })),
)

export function ControlDialog({
  request,
  handsFree,
  targetKind,
  project,
  prompt,
  close,
  onAttach,
}: {
  request?: string
  handsFree?: boolean
  targetKind?: ControlLaunch['targetKind']
  project?: string
  prompt: string
  close: () => void
  onAttach: (view: ControlView, log: string[]) => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog ref={ref} className="controlModal" aria-label="Browser & computer" onCancel={close}>
      <Suspense
        fallback={
          <div className="opening">
            <LoaderCircle /> Loading controls…
          </div>
        }
      >
        <ControlPanel
          request={request}
          handsFree={handsFree}
          targetKind={targetKind}
          project={project}
          prompt={prompt}
          close={close}
          onAttach={onAttach}
        />
      </Suspense>
    </dialog>
  )
}

export function Sheet({
  title,
  close,
  children,
  locked,
}: {
  title: string
  close: () => void
  children: ReactNode
  locked?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useSheetSwipe(ref, locked)
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      className="chatSheet"
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        if (locked) e.preventDefault()
        else close()
      }}
      onClick={(e) => {
        if (!locked && e.target === ref.current) close()
      }}
    >
      <div>
        <div className="spread" data-sheet-handle={locked ? undefined : ''}>
          <h2>{title}</h2>
          <button className="quiet" aria-label="Close" onClick={close} disabled={locked}>
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}
