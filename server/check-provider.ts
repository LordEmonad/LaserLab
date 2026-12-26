import { loadWindowsKey, providerKey } from './credential'
import { MODELS } from './model'
import { isLocalOnly } from './providers'

const localOnly = isLocalOnly()
if (!localOnly) loadWindowsKey()
const key = providerKey()
if (localOnly) {
  console.error('Local-only mode is on. Fortytwo connection checks are paused.')
  process.exitCode = 1
} else if (!key) {
  console.error('No LaserLab credential configured.')
  process.exitCode = 1
} else {
  try {
    const response = await fetch('https://api.fortytwo.network/v1/models', {
      headers: { Authorization: 'Bearer ' + key },
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    })
    if (!response.ok) {
      console.error('Fortytwo model list returned HTTP ' + response.status)
      process.exitCode = 1
    } else {
      const models = await response.json()
      const ok = Array.isArray(models?.data) && models.data.some((m: { id?: string }) => m.id === MODELS[0])
      console.log(
        'Fortytwo model list HTTP ' + response.status + ' · Laser Blue ' + (ok ? 'listed' : 'missing'),
      )
      if (!ok) process.exitCode = 1
    }
  } catch {
    console.error('Could not reach the Fortytwo model list or validate its response.')
    process.exitCode = 1
  }
}
