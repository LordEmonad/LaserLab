import { randomBytes, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { z } from 'zod'

type Options = {
  signal: AbortSignal
  tools: Array<{ name: string; description: string; inputSchema: object }>
  call: (name: string, args: unknown, signal: AbortSignal) => Promise<string>
}

const limit = 2 * 1024 * 1024
const rpc = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string().max(256), z.int()]).optional(),
  method: z.string().max(100),
  params: z.unknown().optional(),
})
const invocation = z.object({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).optional(),
})

export async function startOpenCodeMcp({ signal, tools, call }: Options): Promise<{
  url: string
  headers: Record<string, string>
  close: () => Promise<void>
}> {
  signal.throwIfAborted()
  const names = new Set<string>()
  const catalog = tools.map(({ name, description, inputSchema }) => {
    if (!/^[a-zA-Z0-9_-]+$/.test(name) || names.has(name)) throw new Error('Invalid LaserLab MCP tool name.')
    names.add(name)
    return { name, description, inputSchema }
  })
  const auth = Buffer.from('Bearer ' + randomBytes(32).toString('base64url'))
  const lifetime = new AbortController()
  const pending = new Set<Promise<void>>()
  let host = ''
  let closing: Promise<void> | undefined
  async function serve(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('Cache-Control', 'no-store')
    const reject = (status: number) => {
      res.setHeader('Connection', 'close')
      res.writeHead(status).end()
    }
    const token = Buffer.from(req.headers.authorization ?? '')
    if (
      closing ||
      signal.aborted ||
      req.socket.remoteAddress !== '127.0.0.1' ||
      req.headersDistinct.host?.length !== 1 ||
      req.headers.host !== host ||
      req.headers.origin !== undefined ||
      req.headersDistinct.authorization?.length !== 1 ||
      token.length !== auth.length ||
      !timingSafeEqual(auth, token)
    )
      return reject(403)
    if (req.url !== '/mcp') return reject(404)
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST')
      return reject(405)
    }
    if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')
      return reject(415)
    if (Number(req.headers['content-length']) > limit) return reject(413)
    const chunks: Buffer[] = []
    let bytes = 0
    for await (const chunk of req) {
      bytes += chunk.length
      if (bytes > limit) return reject(413)
      chunks.push(chunk)
    }
    if (closing || signal.aborted || res.destroyed) return
    const send = (value: object) => {
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ jsonrpc: '2.0', ...value }))
    }
    let data: unknown
    try {
      data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      return send({ id: null, error: { code: -32700, message: 'Parse error' } })
    }
    const request = rpc.safeParse(data)
    if (!request.success) return send({ id: null, error: { code: -32600, message: 'Invalid Request' } })
    const { id, method, params } = request.data
    // Notifications may never execute a tool. No shared session or stream.
    if (id === undefined) {
      res.writeHead(202).end()
      return
    }
    const result = (result: object) => send({ id, result })
    if (method === 'initialize') {
      return result({
        protocolVersion: '2025-11-25',
        capabilities: { tools: {} },
        serverInfo: { name: 'laserlab', version: '1.0.0' },
      })
    }
    if (method === 'ping') return result({})
    if (method === 'tools/list') return result({ tools: catalog })
    if (method !== 'tools/call') return send({ id, error: { code: -32601, message: 'Method not found' } })
    const invoke = invocation.safeParse(params)
    if (!invoke.success || !names.has(invoke.data.name))
      return send({ id, error: { code: -32602, message: 'Invalid tool or arguments' } })
    const disconnected = new AbortController()
    const abort = () => disconnected.abort()
    res.once('close', abort)
    const active = AbortSignal.any([signal, lifetime.signal, disconnected.signal])
    try {
      const text = await call(invoke.data.name, invoke.data.arguments ?? {}, active)
      if (active.aborted || res.destroyed) return
      let failed = false
      try {
        failed = typeof JSON.parse(text)?.error === 'string'
      } catch {
        // Successful tools may return plain text instead of JSON.
      }
      result({ content: [{ type: 'text', text }], ...(failed ? { isError: true } : {}) })
    } catch {
      if (!active.aborted && !res.destroyed)
        result({
          isError: true,
          content: [{ type: 'text', text: 'LaserLab could not complete the tool call.' }],
        })
    } finally {
      res.off('close', abort)
    }
  }
  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, (req, res) => {
    const action = serve(req, res).catch(() => {
      res.destroy()
    })
    pending.add(action)
    void action.then(() => pending.delete(action))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  // Disconnecting HTTP must not let a still-running command outlive its job.
  async function shutdown() {
    signal.removeEventListener('abort', stop)
    lifetime.abort()
    const closed = new Promise<void>((resolve) => server.close(() => resolve()))
    server.closeAllConnections()
    await Promise.all([closed, ...pending])
  }
  const close = () => (closing ??= shutdown())
  const stop = () => void close()
  signal.addEventListener('abort', stop, { once: true })
  if (signal.aborted) {
    await close()
    signal.throwIfAborted()
  }
  const address = server.address()
  if (!address || typeof address === 'string') {
    await close()
    throw new Error('Could not bind a private LaserLab server.')
  }
  host = '127.0.0.1:' + address.port
  return { url: 'http://' + host + '/mcp', headers: { Authorization: auth.toString() }, close }
}
