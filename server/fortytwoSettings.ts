import type { Express } from 'express'
import { z } from 'zod'
import { changeKey, keyInfo, providerKey, validFortytwoKey } from './credential'
import { isLocalOnly } from './providers'

const action = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('save'),
    key: z.string().trim().refine(validFortytwoKey),
    remember: z.boolean(),
  }),
  z.strictObject({ action: z.literal('remove') }),
  z.strictObject({ action: z.literal('test') }),
])

export function mountFortytwo(app: Express) {
  const status = () => ({ ...keyInfo(), localOnly: isLocalOnly() })
  let busy = false
  app.get('/api/fortytwo', (_, res) => res.json(status()))
  app.post('/api/fortytwo', async (req, res) => {
    const parsed = action.safeParse(req.body)
    if (!parsed.success)
      return res
        .status(400)
        .json({ error: 'Paste just your Fortytwo API key, without spaces or a Bearer prefix.' })
    const data = parsed.data
    if (busy) return res.status(409).json({ error: 'Another Fortytwo change is in progress. Try again.' })
    busy = true
    try {
      if (data.action === 'test') {
        if (isLocalOnly())
          return res.status(403).json({ error: 'Hosted models are paused in local-only mode.' })
        const key = providerKey()
        if (!key) return res.status(400).json({ error: 'Save a Fortytwo API key first.' })
        const r = await fetch('https://api.fortytwo.network/v1/models', {
          headers: { Authorization: 'Bearer ' + key },
          redirect: 'error',
          signal: AbortSignal.timeout(15000),
        })
        if (!r.ok) {
          await r.body?.cancel()
          return res
            .status(502)
            .json({
              error:
                r.status === 401 || r.status === 403
                  ? 'Fortytwo rejected this key. Replace it and try again.'
                  : 'Fortytwo could not complete the check. Try again later.',
            })
        }
        const body = await r.json()
        if (
          !Array.isArray(body?.data) ||
          !body.data.some((m: unknown) => typeof (m as { id?: unknown })?.id === 'string')
        )
          throw Error()
      } else {
        if (keyInfo().storage === 'environment')
          return res.status(409).json({ error: 'The server environment manages this key.' })
        if (data.action === 'save') await changeKey(data.key, data.remember)
        else await changeKey('', false)
      }
      return res.json(status())
    } catch {
      return res
        .status(502)
        .json({
          error:
            data.action === 'test'
              ? 'Could not reach the Fortytwo model list. Check your connection and try again.'
              : 'Could not update the protected key. Check access to your account and try again.',
        })
    } finally {
      busy = false
    }
  })
}
