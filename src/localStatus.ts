import type { LocalStatus } from '../localMedia'
import { api } from './context'

// Only the readiness probe has this short deadline. GPU renders have their own queue.
export async function checkLocalPC(signal: AbortSignal): Promise<LocalStatus> {
  const check = new AbortController()
  const stop = () => check.abort()
  if (signal.aborted) stop()
  signal.addEventListener('abort', stop, { once: true })
  const timer = setTimeout(stop, 8000)
  try {
    return await api<LocalStatus>('local-media/status', undefined, check.signal)
  } catch (e) {
    if (signal.aborted) throw e
    if (e instanceof Error && e.message === 'locked')
      throw new Error('Reconnect to LaserLab, then check again.')
    throw new Error(
      'Couldn’t reach your PC. Check that LaserLab is running and your phone is connected to Tailscale, then retry.',
    )
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
  }
}
