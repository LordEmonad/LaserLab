import { sol as solFiles, pip as pipFiles } from '../server/ecosystemMap.ts'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { PNG } from 'pngjs'
import { formatH3 } from '../h3Prompt'
import { createH3 } from '../server/localH3'

type Job = {
  prompt_id: string
  prompt: Record<string, { class_type: string; inputs: Record<string, unknown> }>
}
const key = 'unit-fixture-only'
const noop = () => {}
const signal = new AbortController().signal
const imageSignature = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const videoSignature = Buffer.from('000000186674797069736f6d00000200', 'hex')

async function fixture(t: TestContext, validating?: () => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'laserlab-h3-test-'))
  const output = join(root, 'ComfyUI', 'output', 'laserlab')
  const install = async (name: string) => {
    const path = join(root, name)
    await mkdir(dirname(path), { recursive: true })
    // The adapter must never interpret installed scripts or execute arbitrary saved nodes.
    await writeFile(path, 'raise RuntimeError("never run")')
  }
  await install('ComfyUI/main.py')
  await install('still.py')
  const addVideo = async (refs: string[] = [...solFiles, ...pipFiles]) => {
    await install('queue_workflow.py')
    await install('ComfyUI/comfy_extras/nodes_minimax_h3.py')
    for (const file of refs) await install('ComfyUI/input/' + file)
  }
  const jobs: Job[] = []
  const requests: string[] = []
  let history: (id: string) => Promise<unknown> = async () => ({})
  let count = 0
  const server = createServer(async (req, res) => {
    try {
      requests.push(req.method + ' ' + req.url)
      if (req.headers['x-laserlab'] !== key) {
        res.writeHead(403).end()
        return
      }
      if (req.url === '/prompt') {
        let body = ''
        for await (const chunk of req) body += chunk
        const job: Job = JSON.parse(body)
        jobs.push(job)
        await validating?.()
        res.end(JSON.stringify({ prompt_id: job.prompt_id }))
      } else if (req.url?.startsWith('/history/')) {
        const id = req.url.slice('/history/'.length)
        res.end(JSON.stringify(await history(id)))
      } else if (req.url?.endsWith('/cancel')) res.end('{"cancelled":true}')
      else res.writeHead(404).end()
    } catch {
      res.writeHead(500).end()
    }
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.close()
    server.closeAllConnections()
    await rm(root, { recursive: true, force: true })
  })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const rig = {
    comfyHome: () => root,
    comfyKey: () => key,
    ensureComfy: async () => {
      count++
      return 'http://127.0.0.1:' + address.port
    },
  }
  return {
    ...createH3(rig),
    root,
    rig,
    addVideo,
    output,
    requests,
    jobs,
    boots: () => count,
    setHistory(fn: typeof history) {
      history = fn
    },
  }
}
const result = (id: string, filename: string, node = '16', subfolder = 'laserlab') => ({
  [id]: {
    status: { status_str: 'success', completed: true },
    outputs: { [node]: { images: [{ filename, type: 'output', subfolder }] } },
  },
})

test('local H3 · status is passive, honors partial installs, rejects invalid configuration before submitting', async (t) => {
  const rig = await fixture(t)
  assert.equal(createH3({ ...rig.rig, comfyHome: () => undefined }).h3Status().image, false)
  assert.equal(rig.h3Status().video, false)
  assert.equal(rig.h3Status().image, true)
  await assert.rejects(rig.runH3('video', 'Hi', signal, noop), /video workflow/)
  await assert.rejects(rig.runH3('image', ' ', signal, noop), /prompt/)
  await assert.rejects(rig.runH3('image', 'a'.repeat(4001), signal, noop), /prompt/)
  await assert.rejects(rig.runH3('image', 'cancel', AbortSignal.abort(), noop))
  assert.equal(rig.boots(), 0)
  const remote = createH3({ ...rig.rig, ensureComfy: async () => 'https://example.invalid' })
  await assert.rejects(remote.runH3('image', 'example', signal, noop), /local H3/i)
  assert.deepEqual(rig.requests, [])
})
for (const kind of ['image', 'video'] as const)
  test('local H3 · authenticated single submission and exact ' + kind + ' output', async (t) => {
    const rig = await fixture(t)
    if (kind === 'video') await rig.addVideo()
    assert.equal(rig.h3Status()[kind], true)
    const image = kind === 'image',
      node = image ? '16' : '92',
      ext = image ? 'png' : 'mp4'
    const prompt = 'Neon test "}, "class_type": "FakeLoader", "file":"../outside"'
    const progress: string[] = []
    rig.setHistory(async (id) => {
      const filename = id + '_00001_.' + ext
      await writeFile(join(rig.output, filename), image ? imageSignature : videoSignature)
      return result(id, filename, node)
    })
    const media = await rig.runH3(kind, prompt, signal, (message) => progress.push(message))
    assert.equal(rig.jobs.length, 1)
    const { prompt_id: id, prompt: graph } = rig.jobs[0]
    assert.match(id, /^[0-9a-f-]{36}$/)
    assert.deepEqual(rig.requests, ['POST /prompt', 'GET /history/' + id])
    assert.deepEqual(media, { file: join(rig.output, id + '_00001_.' + ext), mime: kind + '/' + ext })
    assert.equal(graph[node].inputs.filename_prefix, 'laserlab/' + id)
    assert.ok(String(graph[image ? '9' : '136'].inputs.prompt).includes(prompt))
    assert.equal(Object.values(graph).filter((n) => n.class_type === 'LoadImage').length, 0)
    assert.ok(!Object.values(graph).some((n) => n.class_type === 'FakeLoader'))
    assert.ok(!progress.join('').includes(prompt))
    if (image) assert.ok(!Object.values(graph).some((n) => n.class_type === 'VAEDecodeAudio'))
    else {
      assert.equal(graph[136].inputs.prompt, prompt)
      assert.ok(!Object.keys(graph[136].inputs).some((k) => k.startsWith('ref_images.')))
      assert.equal(graph[136].inputs.vae, undefined)
      assert.equal(graph[120].inputs.vae_name, 'minimax_h3_audio_vae_fp32.safetensors')
      assert.equal(graph[121].class_type, 'VAEDecodeAudio')
      assert.deepEqual(graph[121].inputs, { samples: ['125', 0], vae: ['120', 0] })
      assert.deepEqual(graph[122].inputs.samples, graph[121].inputs.samples)
      assert.deepEqual(graph[130].inputs.audio, ['168', 0])
      assert.deepEqual(graph[130].inputs.images, ['167', 0])
    }
  })

async function videoRig(t: TestContext, refs?: string[]) {
  const rig = await fixture(t)
  await rig.addVideo(refs)
  rig.setHistory(async (id) => {
    const filename = id + '_00001_.mp4'
    await writeFile(join(rig.output, filename), videoSignature)
    return result(id, filename, '92')
  })
  return rig
}
test('local H3 · video follows approved cast, ordinal order and exact prompt in compiled and raw modes', async (t) => {
  const rig = await videoRig(t)
  const cases: [string, string[]][] = [
    ['A kite lifts off at the beach.', []],
    ['Sol jumps into a puddle.', solFiles],
    ['Pip opens a cardboard box.', pipFiles],
    ['Sol meets Pip outside.', [...solFiles, ...pipFiles]],
    ['Sol and Pip launch a paper glider.', [...solFiles, ...pipFiles]],
    ['Sol waves, without Pip.', solFiles],
  ]
  for (const [brief, expected] of cases) {
    const compiled = formatH3(brief, { consistency: true, montage: false }, { local: true, seconds: 5 })
    assert.match(compiled, /overall_soundscape:/)
    assert.match(compiled, /Foley/i)
    assert.match(compiled, /No dialogue/i)
    assert.match(compiled, /No music/i)
    assert.deepEqual(
      [...new Set(Array.from(compiled.matchAll(/<Picture (\d+)>/g), (m) => Number(m[1])))],
      expected.map((_, i) => i + 1),
    )
    for (const text of [compiled, '  ' + brief + '\n']) {
      await rig.runH3('video', text, signal, noop)
      const graph = rig.jobs.at(-1)!.prompt
      const conditioning = graph[136].inputs
      assert.equal(conditioning.prompt, text)
      const linked = Object.keys(conditioning).filter((name) => name.startsWith('ref_images.'))
      assert.equal(linked.length, expected.length)
      assert.equal(Object.values(graph).filter((n) => n.class_type === 'LoadImage').length, expected.length)
      for (const [i, name] of expected.entries()) {
        const ref = conditioning['ref_images.ref_image_' + i] as [string, number]
        assert.equal(ref[1], 0)
        assert.deepEqual(graph[ref[0]], { class_type: 'LoadImage', inputs: { image: name } })
      }
      assert.deepEqual(graph[130].inputs.audio, ['168', 0])
    }
  }
})
test('local H3 · native text-only video does not need character files and silence omits the audio decoder', async (t) => {
  const rig = await videoRig(t, [])
  assert.equal(rig.h3Status().video, true)
  for (const raw of [
    'A silent clip of a kite.',
    formatH3('A kite lifts off.', { consistency: false, montage: false }, { local: true, silent: true }),
  ]) {
    await rig.runH3('video', raw, signal, noop)
    const graph = rig.jobs.at(-1)!.prompt
    assert.equal(graph[136].inputs.prompt, raw)
    assert.equal(graph[120], undefined)
    assert.equal(graph[121], undefined)
    assert.equal(graph[130].inputs.audio, undefined)
    assert.doesNotMatch(JSON.stringify(graph), /LoadImage|<Picture|\bSol\b|\bPip\b/i)
  }
})
test('local H3 · reject missing or unassigned references before boot, explicit picture assignment wins', async (t) => {
  const rig = await videoRig(t, pipFiles)
  await assert.rejects(rig.runH3('video', 'Sol runs', signal, noop), /Sol reference images/)
  for (const bad of ['See <Picture 1>', 'Pip <Picture 5>', 'See <Video 1>', '<Audio 1>']) {
    await assert.rejects(rig.runH3('video', bad, signal, noop), /numbered references/)
  }
  assert.equal(rig.boots(), 0)
  const script = 'subject_definitions:\n<Picture 1> shows Pip.\nsummary:\nRead the Sol sign.'
  await rig.runH3('video', script, signal, noop)
  assert.equal(rig.jobs.length, 1)
  assert.deepEqual(
    Object.values(rig.jobs[0].prompt)
      .filter((n) => n.class_type === 'LoadImage')
      .map((n) => n.inputs.image),
    pipFiles,
  )
})
test('local H3 · reference pack cannot escape input through a linked parent', async (t) => {
  const rig = await videoRig(t, [])
  const outside = join(rig.root, 'other-refs')
  await mkdir(outside)
  for (const file of ['front', '34', 'side', 'back'])
    await writeFile(join(outside, file + '.png'), imageSignature)
  const parent = join(rig.root, 'ComfyUI', 'input', dirname(dirname(pipFiles[0])))
  await mkdir(parent, { recursive: true })
  await symlink(outside, join(parent, 'refs'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(rig.runH3('video', 'Pip runs', signal, noop), /Pip reference images/)
  assert.equal(rig.boots(), 0)
  await rig.runH3('video', 'A landscape in muted colors with light rain.', signal, noop)
  assert.deepEqual(rig.jobs[0].prompt[130].inputs.audio, ['168', 0])
  assert.ok(!Object.values(rig.jobs[0].prompt).some((n) => n.class_type === 'LoadImage'))
})
test('local H3 · a cancelled render cannot clear unrelated jobs, retry or submit twice', async (t) => {
  const rig = await fixture(t)
  const stop = new AbortController()
  rig.setHistory(async () => {
    stop.abort(new Error('cancel test'))
    return {}
  })
  const pending = rig.runH3('image', 'cancel', stop.signal, noop)
  await assert.rejects(rig.runH3('image', 'busy', signal, noop), /already running/)
  await assert.rejects(pending, /cancel test/)
  const id = rig.jobs[0].prompt_id
  assert.deepEqual(rig.requests, ['POST /prompt', 'GET /history/' + id, 'POST /api/jobs/' + id + '/cancel'])
})
test('local H3 · refuses foreign job output, path injection, wrong file types and escaped output directories', async (t) => {
  const rig = await fixture(t)
  for (const bad of ['other', 'folder', 'malformed', 'badContent', 'node']) {
    rig.setHistory(async (id) => {
      const filename = id + '_00001_.png'
      await writeFile(join(rig.output, filename), bad === 'badContent' ? videoSignature : imageSignature)
      return result(
        id,
        bad === 'other' ? 'other_00001_.png' : bad === 'malformed' ? id + '/../outside.png' : filename,
        bad === 'node' ? '92' : '16',
        bad === 'folder' ? '../output' : 'laserlab',
      )
    })
    await assert.rejects(rig.runH3('image', 'test', signal, noop), /valid output/)
  }
  await rm(rig.output, { recursive: true, force: true })
  const other = join(rig.root, 'other-output')
  await mkdir(other)
  await symlink(other, rig.output, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(rig.runH3('image', 'test', signal, noop), /valid output/)
  assert.equal(rig.jobs.length, 5)
})
test('local H3 · cancellation during submission waits for queue acknowledgement', async (t) => {
  const stop = new AbortController()
  const rig = await fixture(t, async () => {
    stop.abort(new Error('stopped mid-submit'))
    await new Promise((resolve) => setTimeout(resolve, 35))
    rig.requests.push('accepted')
  })
  await assert.rejects(rig.runH3('image', 'native acknowledgement', stop.signal, noop), /stopped mid-submit/)
  assert.deepEqual(rig.requests, [
    'POST /prompt',
    'accepted',
    'POST /api/jobs/' + rig.jobs[0].prompt_id + '/cancel',
  ])
})

test('local H3 · a terminal error stays private and cannot trigger re-submission', async (t) => {
  const rig = await fixture(t)
  rig.setHistory(async (id) => ({
    [id]: {
      status: {
        status_str: 'error',
        completed: false,
        messages: [['execution_error', { exception_message: 'sensitive fixture detail' }]],
      },
    },
  }))
  await assert.rejects(rig.runH3('image', 'one attempt', signal, noop), (error) => {
    assert.ok(error instanceof Error)
    assert.match(error.message, /render failed/)
    assert.doesNotMatch(error.message, /sensitive fixture/)
    return true
  })
  assert.deepEqual(rig.requests, ['POST /prompt', 'GET /history/' + rig.jobs[0].prompt_id])
})

test('local H3 snaps model frames upward, then trims picture and audio together to 5 or 10 seconds', async (t) => {
  const rig = await videoRig(t)
  for (const seconds of [5, 10] as const) {
    await rig.runH3('video', 'A lighthouse in the mist.', signal, noop, seconds)
    const g = rig.jobs.at(-1)!.prompt
    assert.equal(g[136].inputs.length, seconds === 5 ? 124 : 243)
    assert.equal(g[167].class_type, 'ImageFromBatch')
    assert.deepEqual(g[167].inputs, { image: ['122', 0], batch_index: 0, length: seconds * 24 })
    assert.equal(g[168].class_type, 'TrimAudioDuration')
    assert.deepEqual(g[168].inputs, { audio: ['121', 0], start_index: 0, duration: seconds })
    assert.equal(g[130].inputs.fps, 24)
    assert.deepEqual(g[130].inputs.images, ['167', 0])
    assert.deepEqual(g[130].inputs.audio, ['168', 0])
  }
})

test('local H3 still edit uses the selected source alone and removes only the temporary copy', async (t) => {
  const rig = await fixture(t)
  await rig.addVideo()
  const input = join(rig.root, 'ComfyUI', 'input')
  const before = await readdir(input)
  const bytes = PNG.sync.write(new PNG({ width: 32, height: 48 }))
  const stop = new AbortController()
  const request = 'Keep Sol beside the ferry, move the camera lower.'
  for (const mode of ['success', 'error', 'cancel', 'replacement']) {
    let staged: Buffer | undefined
    rig.setHistory(async (id) => {
      const graph = rig.jobs.at(-1)!.prompt
      const file = join(input, String(graph[40].inputs.image))
      staged = await readFile(file)
      if (mode === 'cancel') stop.abort(new Error('test cancellation'))
      if (mode === 'error') return { [id]: { status: { status_str: 'error' } } }
      if (mode === 'replacement') {
        await rename(file, join(input, 'relocated.png'))
        await writeFile(file, 'replacement')
      }
      const name = id + '_00001_.png'
      await writeFile(join(rig.output, name), imageSignature)
      return result(id, name)
    })
    const pending = rig.runH3(
      'image',
      request,
      mode === 'cancel' ? stop.signal : signal,
      noop,
      undefined,
      bytes,
    )
    if (mode === 'cancel') await assert.rejects(pending, /test cancellation/)
    else if (mode === 'error') await assert.rejects(pending, /render failed/)
    else await pending
    assert.deepEqual(staged, bytes)
    const graph = rig.jobs.at(-1)!.prompt
    const file = String(graph[40].inputs.image)
    assert.match(file, /^laserlab-edit-[a-f0-9-]{36}\.png$/)
    assert.equal(Object.values(graph).filter((node) => node.class_type === 'LoadImage').length, 1)
    assert.deepEqual(graph[9].inputs['images.image_1'], ['40', 0])
    assert.match(String(graph[9].inputs.prompt), /^Edit <Picture 1>\. Preserve the identity/)
    assert.ok(String(graph[9].inputs.prompt).endsWith(request))
    if (mode === 'replacement') assert.equal(await readFile(join(input, file), 'utf8'), 'replacement')
    else assert.deepEqual(await readdir(input), before)
  }
})

test('local H3 still edits reject linked inputs and conflicting picture slots', async (t) => {
  const rig = await fixture(t)
  const outside = join(rig.root, 'outside')
  await mkdir(outside)
  await symlink(
    outside,
    join(rig.root, 'ComfyUI', 'input'),
    process.platform === 'win32' ? 'junction' : 'dir',
  )
  const bytes = PNG.sync.write(new PNG({ width: 32, height: 48 }))
  await assert.rejects(rig.runH3('image', 'Use <Picture 2>', signal, noop, undefined, bytes), /one source/)
  await assert.rejects(rig.runH3('image', 'Closer', signal, noop, undefined, bytes), /input folder/)
  assert.deepEqual(rig.jobs, [])
  assert.deepEqual(await readdir(outside), [])
})

test('local H3 stills use only installed character images in numbered order', async (t) => {
  const rig = await fixture(t)
  await rig.addVideo()
  rig.setHistory(async (id) => {
    const name = id + '_00001_.png'
    await writeFile(join(rig.output, name), imageSignature)
    return result(id, name, '16')
  })
  for (const [text, files] of [
    ['Pip and Sol', [solFiles[0], pipFiles[0]]],
    ['Pip only', [pipFiles[0]]],
    ['Sol only', [solFiles[0]]],
    ['An unrelated tree', []],
  ] as const) {
    await rig.runH3('image', text, signal, noop)
    const graph = rig.jobs.at(-1)!.prompt
    assert.deepEqual(
      Object.values(graph)
        .filter((n) => n.class_type === 'LoadImage')
        .map((n) => n.inputs.image),
      [...files],
    )
    assert.equal(Object.keys(graph[9].inputs).filter((k) => k.startsWith('images.')).length, files.length)
    files.forEach((name, i) => {
      const ref = graph[9].inputs['images.image_' + (i + 1)] as [string, number]
      const node = graph[ref[0]]
      const src =
        node.class_type === 'ImageScaleBy' ? graph[(node.inputs.image as [string, number])[0]] : node
      assert.equal(src.inputs.image, name)
      assert.ok(String(graph[9].inputs.prompt).includes('<Picture ' + (i + 1) + '>'))
    })
  }
})
