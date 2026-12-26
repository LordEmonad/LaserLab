import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { api, Panel, useLab } from './context'
import type { ImgnSettings } from '../imgn'
import './imgnEntry.css'
import { useSheetSwipe } from './useSheetSwipe'

const Studio = lazy(async () => ({ default: (await import('./Imgn')).Imgn }))

function Mark() {
  return <img className="katanaMark" src="/imgnai-mark.png" width="22" height="22" alt="" />
}

export function ImgnDialog({
  settings,
  close,
  initialGallery,
}: {
  settings: boolean
  close: () => void
  initialGallery?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useSheetSwipe(ref)
  const title = settings ? 'imgnAI settings' : 'imgnAI'
  useEffect(() => {
    const node = ref.current!
    node.showModal()
    return () => node.close()
  }, [])
  return createPortal(
    <dialog ref={ref} aria-label={title} className="katanaSheet" onCancel={close}>
      <header data-sheet-handle="">
        <h2>
          <Mark />
          <img className="katanaWordmark" src="/imgnai-wordmark.png" alt="imgnAI" />
          <span>{settings ? 'Settings' : 'Studio'}</span>
        </h2>
        <span className="katanaProvider">Katana API</span>
        <button className="quiet" aria-label="Close imgnAI" onClick={close}>
          <X />
        </button>
      </header>
      <div className="katanaBody">
        <Suspense fallback={<p role="status">Opening studio…</p>}>
          <Studio settings={settings} initialGallery={initialGallery} />
        </Suspense>
      </div>
    </dialog>,
    document.body,
  )
}

export function ImgnEntry({ settings = false }: { settings?: boolean }) {
  const revision = useLab().state.studio?.revision
  const [opened, setOpen] = useState(false)
  const [config, show] = useState<ImgnSettings>()
  useEffect(() => {
    if (!settings) return
    const controller = new AbortController()
    void api<ImgnSettings>('imgn/settings', undefined, controller.signal)
      .then(show)
      .catch(() => {})
    const update = (e: Event) => show((e as CustomEvent<ImgnSettings>).detail)
    window.addEventListener('imgn-settings', update)
    return () => {
      controller.abort()
      window.removeEventListener('imgn-settings', update)
    }
  }, [settings, revision])
  const launch = () => setOpen(true)
  return (
    <>
      {settings ? (
        <Panel
          title="imgnAI"
          tools={
            <span className="tag">
              {config?.enabled ? (config.configured ? 'Enabled' : 'Catalog only') : 'Off'}
            </span>
          }
        >
          <div className="pad stack">
            <p>
              Optional image, video and chat models from Katana. Requests use a separate imgnAI credit
              balance. Only the prompts, references and chat history you choose in this studio are sent.
            </p>
            <button
              type="button"
              className="katanaConfigure"
              aria-haspopup="dialog"
              aria-expanded={opened}
              onClick={launch}
            >
              <Mark />
              Configure imgnAI
            </button>
          </div>
        </Panel>
      ) : (
        <button
          type="button"
          aria-label="imgnAI studio"
          aria-haspopup="dialog"
          aria-expanded={opened}
          className="katanaLaunch"
          onClick={launch}
        >
          <Mark />
          imgnAI studio
        </button>
      )}
      {opened && <ImgnDialog settings={settings} close={() => setOpen(false)} />}
    </>
  )
}
