import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join, parse, sep } from 'node:path'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

// Dedicated profile. The provider credential never enters OpenCode or its child processes.
function isolated(home, config) {
  const env = {}
  for (const key of ['PATH', 'PATHEXT', 'WINDIR', 'SystemRoot', 'ComSpec', 'LANG'])
    if (process.env[key]) env[key] = process.env[key]
  for (const key of [
    'APPDATA',
    'LOCALAPPDATA',
    'PROGRAMDATA',
    'TMP',
    'TEMP',
    'XDG_DATA_HOME',
    'XDG_CONFIG_HOME',
    'XDG_STATE_HOME',
    'XDG_CACHE_HOME',
    'OPENCODE_CONFIG_DIR',
  ]) {
    env[key] = join(home, key)
    mkdirSync(env[key], { recursive: true })
  }
  for (const key of [
    'PROJECT_CONFIG',
    'DEFAULT_PLUGINS',
    'EXTERNAL_PLUGINS',
    'MODELS_FETCH',
    'AUTOUPDATE',
    'LSP_DOWNLOAD',
    'CLAUDE_CODE',
    'CLAUDE_CODE_SKILLS',
    'EXTERNAL_SKILLS',
    'AUTO_COMPACT',
    'TERMINAL_TITLE',
  ])
    env['OPENCODE_DISABLE_' + key] = 'true'
  const proxy = 'http://127.0.0.1:1'
  const drive = parse(home).root.slice(0, -1)
  return {
    ...env,
    HOME: home,
    USERPROFILE: home,
    OPENCODE_TEST_HOME: home,
    HOMEDRIVE: drive,
    HOMEPATH: home.slice(drive.length),
    OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
    NO_COLOR: '1',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: sep === '\\' ? 'NUL' : '/dev/null',
    GIT_CEILING_DIRECTORIES: dirname(home),
    HTTP_PROXY: proxy,
    HTTPS_PROXY: proxy,
    ALL_PROXY: proxy,
    NO_PROXY: '127.0.0.1,localhost',
  }
}

export async function opencode({ dir, model, prompt, begin, dispatch, event, record, deadline }) {
  const token = randomUUID()
  const tools = new Set(['read', 'edit', 'write', 'glob', 'grep', 'subagent'])
  const gateway = createServer(async (req, res) => {
    if (
      req.method !== 'POST' ||
      req.url !== '/v1/chat/completions' ||
      req.headers.authorization !== 'Bearer ' + token
    ) {
      res.writeHead(403).end()
      return
    }
    const ctrl = new AbortController()
    res.on('close', () => {
      if (!res.writableFinished) ctrl.abort()
    })
    try {
      let data = ''
      req.setEncoding('utf8')
      for await (const chunk of req) {
        data += chunk
        if (data.length > 8e6) throw Error()
      }
      const input = JSON.parse(data)
      if (!['laser-blue', model].includes(input.model) || !Array.isArray(input.messages) || !input.stream)
        throw Error()
      const body = {
        model,
        messages: input.messages,
        stream: true,
        stream_options: { include_usage: true },
        store: false,
        max_tokens: 8192,
        reasoning_effort: 'none',
      }
      if (input.tools?.length) {
        body.tools = input.tools.filter((t) => tools.has(t.function?.name))
        body.parallel_tool_calls = true
        body.tool_choice = 'auto'
      }
      if (!record.availableTools) record.availableTools = body.tools?.map((t) => t.function.name)
      const reply = await dispatch(body, ctrl.signal)
      if (!reply.ok) {
        await reply.body?.cancel()
        res
          .writeHead(reply.status, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ error: { message: 'provider status ' + reply.status } }))
        return
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
      await pipeline(Readable.fromWeb(reply.body), res)
    } catch {
      if (!res.headersSent) res.writeHead(400)
      res.end()
    }
  })
  gateway.listen(0, '127.0.0.1')
  await once(gateway, 'listening')
  try {
    const config = {
      enabled_providers: ['fortytwo'],
      share: 'disabled',
      snapshot: false,
      model,
      small_model: model,
      provider: {
        fortytwo: {
          npm: '@ai-sdk/openai-compatible',
          name: 'Fortytwo',
          options: { baseURL: 'http://127.0.0.1:' + gateway.address().port + '/v1', apiKey: token },
          models: {
            'laser-blue': { name: 'Laser Blue', tool_call: true, limit: { context: 1048576, output: 8192 } },
          },
        },
      },
      permission: {
        '*': 'deny',
        external_directory: 'deny',
        read: 'allow',
        edit: 'allow',
        grep: 'allow',
        glob: 'allow',
        task: 'allow',
      },
      agent: { title: { disable: true }, summary: { disable: true } },
      experimental: { subagent_depth: 3 },
    }
    const env = isolated(join(dirname(dir), 'profile'), config)
    begin()
    const child = spawn(
      'opencode',
      [
        'run',
        '--standalone',
        '--archived',
        '--format',
        'json',
        '-m',
        model,
        '--title',
        'Replay inspector',
        prompt,
      ],
      { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    )
    const close = once(child, 'close')
    const stop = () => child.kill()
    deadline.signal.addEventListener('abort', stop, { once: true })
    child.stderr.resume()
    for await (const line of createInterface({ input: child.stdout })) {
      let r
      try {
        r = JSON.parse(line)
      } catch {
        continue
      }
      if (r.type === 'tool_use' && tools.has(r.part?.tool)) event(r.part.tool, r.part.state?.status)
      if (r.type === 'step_finish') event(r.type, r.part?.reason)
      if (r.type === 'error') event('error', 'CLI error')
    }
    const [code] = await close
    deadline.signal.removeEventListener('abort', stop)
    record.state =
      code === 0 && record.calls.length && record.events.at(-1)?.detail === 'stop' ? 'complete' : 'failed'
  } finally {
    gateway.closeAllConnections()
    gateway.close()
  }
}
