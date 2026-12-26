import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, truncate, writeFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMusic, musicStatus } from '../server/localMusic'
import { comfyHome, comfyKey, ensureComfy } from '../server/localComfy'

const names = [
  'diffusion_models/minimax_music3_dit_int8_convrot.safetensors',
  'text_encoders/minimax_music3_text_encoder_pruned_int8_convrot.safetensors',
  'vae/minimax_music3_dav.safetensors',
]
const profile =
  'buildMusic3Workflow UNETLoader CLIPLoader VAELoader MiniMaxMusic3TextEncode ConditioningZeroOut EmptyMiniMaxMusic3LatentAudio KSampler VAEDecodeAudioTiled SaveAudio ' +
  names.join(' ')
async function put(path: string, body: string | Buffer) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, body)
}

test('local music integration never launches hardware during discovery or offline tests', async (suite) => {
  const env = { ...process.env }
  const real = global.fetch
  const home = await realpath(await mkdtemp(join(tmpdir(), 'laserlab-test-music-')))
  suite.after(async () => {
    global.fetch = real
    for (const name of ['LASERLAB_TEST', 'LASERLAB_H3_HOME', 'LASERLAB_MUSIC_HOME']) {
      if (env[name] === undefined) delete process.env[name]
      else process.env[name] = env[name]
    }
    await rm(home, { recursive: true, force: true })
  })
  process.env.LASERLAB_TEST = '1'
  delete process.env.LASERLAB_MUSIC_HOME
  delete process.env.LASERLAB_H3_HOME
  const root = join(home, 'ComfyUI')
  const studio = join(home, 'music maker')
  const script = join(studio, 'ace-step-ui/server/src/services/music3/workflow.ts')
  const output = join(root, 'output/laserlab')
  const signal = new AbortController().signal
  const progress: string[] = []
  const log = (message: string) => progress.push(message)
  let boots = 0
  const rig = {
    comfyHome,
    comfyKey: () => 'fake-session',
    ensureComfy: async () => {
      boots++
      return 'http://127.0.0.1:48101'
    },
  }
  const { runMusic } = createMusic(rig)
  let reply: (path: string, body: Record<string, unknown>) => Promise<Response>
  const paths: string[] = []
  global.fetch = async (url, init) => {
    const request = new URL(String(url))
    assert.equal(request.origin, 'http://127.0.0.1:48101')
    assert.equal(new Headers(init?.headers).get('X-LaserLab'), 'fake-session')
    assert.equal(init?.redirect, 'error')
    paths.push(request.pathname)
    return reply(request.pathname, JSON.parse(String(init?.body ?? '{}')))
  }
  await suite.test('local roots, workflow and all three models must be explicitly available', async () => {
    assert.equal(musicStatus().music, false)
    process.env.LASERLAB_H3_HOME = home
    process.env.LASERLAB_MUSIC_HOME = studio
    await put(
      join(home, process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python'),
      'fixture',
    )
    await put(join(root, 'main.py'), 'fixture')
    assert.equal(comfyHome(), home)
    assert.equal(musicStatus().music, false)
    await put(script, profile)
    await put(join(root, 'comfy_extras/nodes_minimax_music.py'), 'MiniMaxMusic3TextEncode')
    await put(join(root, 'extra_model_paths.yaml'), 'test:\n  base_path: ../cache\n')
    assert.equal(musicStatus().music, false)
    for (const name of names) {
      const file = join(home, 'cache', name)
      await put(file, 'fixture')
      await truncate(file, 1048577)
    }
    assert.deepEqual(musicStatus(), { music: true })
    assert.throws(() => comfyKey(), /stopped/)
    await assert.rejects(ensureComfy(signal, log), /disabled during tests/)
    await assert.rejects(runMusic('Caption: synthetic\nLyrics:', signal, log), /caption/)
    await assert.rejects(runMusic('x'.repeat(4001), signal, log), /4,000/)
    await assert.rejects(runMusic('synthetic', AbortSignal.abort(), log), /abort/)
    assert.equal(boots, 0)
    assert.deepEqual(paths, [])
  })
  await suite.test('text goes only to fixed model inputs and the output is tied to the job', async () => {
    let id = ''
    const caption = 'Synthetic caption / {"filename_prefix":"ignored"}'
    const lines = 'TEST_INPUT_A\nTEST_INPUT_B'
    reply = async (path, body) => {
      if (path === '/prompt') {
        id = String(body.prompt_id)
        assert.match(id, /^[0-9a-f-]{36}$/)
        const graph = body.prompt as Record<string, { class_type: string; inputs: Record<string, unknown> }>
        assert.equal(Object.keys(graph).length, 9)
        assert.equal(graph[4].class_type, 'MiniMaxMusic3TextEncode')
        assert.equal(graph[4].inputs.caption, caption)
        assert.equal(graph[4].inputs.lyrics, lines)
        assert.equal(graph[4].inputs.max_duration, 180)
        assert.equal(graph[7].inputs.seed, graph[4].inputs.seed)
        assert.equal(graph[8].class_type, 'VAEDecodeAudioTiled')
        assert.equal(graph[9].inputs.filename_prefix, 'laserlab/' + id)
        return Response.json({ prompt_id: id })
      }
      assert.equal(path, '/history/' + id)
      const filename = id + '_00001.flac'
      // A marker-only fixture, no audio frames or model invocation.
      const marker = Buffer.alloc(43)
      marker.write('fLaC')
      marker[7] = 34
      await writeFile(join(output, filename), marker)
      return Response.json({
        [id]: {
          status: { status_str: 'success', completed: true },
          outputs: { 9: { audio: [{ type: 'output', subfolder: 'laserlab', filename }] } },
        },
      })
    }
    const media = await runMusic('Caption: ' + caption + '\r\nLyrics:\n' + lines, signal, log)
    assert.deepEqual(media, { file: join(output, id + '_00001.flac'), mime: 'audio/flac' })
    assert.deepEqual(paths, ['/prompt', '/history/' + id])
    assert.doesNotMatch(progress.join(' '), /TEST_INPUT|Synthetic|fake-session/)
  })
  await suite.test(
    'caption-only jobs are instrumental, file escapes and engine traces never surface',
    async () => {
      let id = ''
      for (const fail of ['path', 'signature', 'memory']) {
        reply = async (path, body) => {
          if (path === '/prompt') {
            id = String(body.prompt_id)
            const graph = body.prompt as Record<string, { inputs: Record<string, unknown> }>
            assert.equal(graph[4].inputs.lyrics, '[instrumental]')
            return Response.json({ prompt_id: id })
          }
          if (fail === 'memory')
            return Response.json({
              [id]: { status: { status_str: 'error', messages: ['CUDA out of memory: PRIVATE_TRACE'] } },
            })
          const filename = id + '_00001.flac'
          await writeFile(join(output, filename), Buffer.alloc(64))
          return Response.json({
            [id]: {
              status: { status_str: 'success', completed: true },
              outputs: {
                9: {
                  audio: [
                    { type: 'output', subfolder: fail === 'path' ? '../elsewhere' : 'laserlab', filename },
                  ],
                },
              },
            },
          })
        }
        await assert.rejects(runMusic('Synthetic', signal, log), (error) => {
          assert.ok(error instanceof Error)
          assert.match(error.message, fail === 'memory' ? /ran out of memory/ : /verified/)
          assert.doesNotMatch(error.message, /PRIVATE_TRACE|elsewhere/)
          return true
        })
      }
    },
  )
  await suite.test('cancellation is UUID-scoped and an uncertain POST is never retried', async () => {
    const controller = new AbortController()
    let id = ''
    paths.length = 0
    reply = async (path, body) => {
      if (path === '/prompt') {
        id = String(body.prompt_id)
        controller.abort()
        throw Error('synthetic transport loss')
      }
      return Response.json({ cancelled: true })
    }
    await assert.rejects(runMusic('Synthetic', controller.signal, log), /abort/)
    assert.deepEqual(paths, ['/prompt', '/api/jobs/' + id + '/cancel'])
  })
})

// Optional smoke test of the private HTTP bootstrap. This deliberately runs a
// miniature aiohttp fixture, never the installed Comfy main.py, nodes or models.
const python = process.env.LASERLAB_TEST_AIOHTTP_PYTHON
test(
  'private Comfy bootstrap requires its pipe key and exits on pipe closure',
  { skip: !python, timeout: 15000 },
  async (t) => {
    const cwd = await mkdtemp(join(tmpdir(), 'laserlab-test-aiohttp-'))
    await put(
      join(cwd, 'main.py'),
      [
        'import asyncio, importlib.util',
        // Regression guard for Windows native modules loaded after the
        // parent-pipe watcher starts, without importing any model runtime.
        'if importlib.util.find_spec("numpy"): import numpy',
        'from aiohttp import web',
        'async def welcome(req): return web.json_response({"ready": True})',
        'async def run():',
        '    app = web.Application()',
        '    app.router.add_post("/probe", welcome)',
        '    runner = web.AppRunner(app)',
        '    await runner.setup()',
        '    await web.TCPSite(runner,"127.0.0.1",0).start()',
        '    await asyncio.Event().wait()',
        'asyncio.run(run())',
      ].join('\n'),
    )
    const file = fileURLToPath(new URL('../server/localh3/musicComfy.py', import.meta.url))
    const child = spawn(python!, ['-B', '-I', '-u', file], {
      cwd,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const stopped = once(child, 'exit')
    t.signal.addEventListener('abort', () => child.stdin.end(), { once: true })
    t.after(async () => {
      child.stdin.end()
      if (child.exitCode === null) await stopped
      await rm(cwd, { recursive: true, force: true })
    })
    const key = 'f'.repeat(64)
    child.stdin.write(key + '\n')
    let port = ''
    for await (const line of child.stdout) {
      port += line.toString()
      if (port.includes('\n')) break
    }
    assert.match(port, /^\d+\r?\n$/)
    const url = 'http://127.0.0.1:' + port.trim() + '/probe'
    async function post(headers: Record<string, string>) {
      const res = await fetch(url, { method: 'POST', headers, redirect: 'error', body: '{}' })
      await res.text()
      return res.status
    }
    assert.equal(await post({}), 403)
    assert.equal(await post({ 'X-LaserLab': 'wrong' }), 403)
    assert.equal(await post({ 'X-LaserLab': key, Origin: 'https://example.invalid' }), 403)
    assert.equal(await post({ 'X-LaserLab': key }), 200)
    child.stdin.end()
    assert.deepEqual(await stopped, [0, null])
  },
)
