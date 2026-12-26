import { createRoot } from 'react-dom/client'
import { lazy, Suspense } from 'react'
import Landing from './Landing'
import './style.css'
import './mobileViewport'
import './phone.css'
import './phoneLab.css'
import './mobileViewport.css'
const Watch = lazy(() => import('./Watch'))
const watch = new URLSearchParams(location.search).get('watch')
const Lab = lazy(() => import('./Lab'))
createRoot(document.getElementById('root')!).render(
  location.pathname === '/lab' ? (
    <Suspense fallback={<div className="center">Opening LaserLab…</div>}>
      {watch && /^[a-f0-9-]{36}$/.test(watch) ? <Watch id={watch} /> : <Lab />}
    </Suspense>
  ) : (
    <Landing />
  ),
)
