import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { resolve, join, relative } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { ControlView } from '../control'

process.env.LASERLAB_TEST = '1'
const { openBrowserUse } = await import('../server/browserUse')
const { saveProject } = await import('../server/store')

function control(view: ControlView, label: string) {
  const c = view.controls.find((item) => item.label === label)
  assert(c, 'Missing ' + label + ' in ' + JSON.stringify(view.controls))
  return c.id
}

test(
  'offline mission demo drives real text, buttons, game canvas and arrow keys',
  { timeout: 30000 },
  async () => {
    const session = await openBrowserUse({ kind: 'demo', value: '' })
    try {
      const first = await session.observe()
      assert.match(first.image ?? '', /^data:image\/jpeg;base64,\/9j\//)
      assert.equal(first.url, undefined)
      assert.deepEqual(first.errors, [])
      const id = control(first, 'Pilot name')
      await assert.rejects(
        session.act({ type: 'type', id, text: 'sk-syntheticcredential1234567890' }),
        /Credentials/,
      )
      await assert.rejects(session.act({ type: 'key', key: 'Control+L' }), /Unsupported/)
      await assert.rejects(session.act({ type: 'point', x: 0.1, y: 0.2 }), /canvas/)
      await assert.rejects(session.act({ type: 'point', x: 1.1, y: 0.2 }), /inside/)
      await session.act({ type: 'type', id, text: 'Nova' })
      const view = await session.observe()
      await assert.rejects(session.act({ type: 'click', id: control(first, 'Luna') }), /changed/)
      await session.act({ type: 'click', id: control(view, 'Europa') })
      const selected = await session.observe()
      assert.match(selected.text, /Europa selected/)
      await session.act({ type: 'click', id: control(selected, 'Launch mission') })
      assert.match((await session.observe()).text, /In orbit · Nova reached Europa/)
      await session.act({ type: 'point', x: 0.7, y: 0.5 })
      const point = await session.observe()
      assert.match(point.text, /Probe position/)
      await session.act({ type: 'key', key: 'ArrowDown' })
      const moved = await session.observe()
      assert.notEqual(moved.text, point.text)
      assert.notEqual(moved.image, point.image)
    } finally {
      await session.close()
    }
    await assert.rejects(session.observe())
  },
)

test('public targets reject loopback, app ports, credentials, file URLs and arbitrary project paths', async () => {
  for (const value of [
    'file:///test.html',
    'http://127.0.0.1:5173/',
    'https://127.0.0.1/',
    'https://localhost/',
    'https://example.com:8443/',
    'https://example.com/?q=x',
    'https://test:password@example.com/',
  ]) {
    await assert.rejects(openBrowserUse({ kind: 'web', value }), /HTTPS/)
  }
  await assert.rejects(openBrowserUse({ kind: 'project', value: resolve('tests/fixtures') }), /repository/)
})

test(
  'read-only project isolates requests, redacts fields, follows local links and supports back and scroll',
  { timeout: 30000 },
  async () => {
    const fixtures = resolve('tests/fixtures')
    const target = await mkdtemp(join(fixtures, 'localqa-'))
    const id = randomUUID()
    let hits = 0
    const trap = createServer((_req, res) => {
      hits++
      res.end('unexpected')
    })
    trap.listen(0, '127.0.0.1')
    await once(trap, 'listening')
    try {
      const addr = trap.address()
      assert(addr && typeof addr === 'object')
      const external = 'http://127.0.0.1:' + addr.port
      const html =
        '<!doctype html><title>First</title><h1>Visible</h1><p>hidden@example.org</p><p hidden>hidden line</p><textarea>hidden content</textarea>' +
        '<input value="private value" type="password"><input aria-label="Verification code">' +
        '<button>Buy now</button><a href="' +
        external +
        '">External</a><a href="next.html">Explore</a>' +
        '<img src="' +
        external +
        '/image"><script>fetch("' +
        external +
        '/post",{method:"POST"}).catch(()=>{});</script>' +
        '<p style="margin-top:1200px">End of list</p>'
      await writeFile(join(target, 'index.html'), html)
      await writeFile(join(target, 'next.html'), '<!doctype html><title>Next</title><p>New page</p>')
      saveProject({
        id,
        name: 'Offline',
        target,
        adapter: 'web',
        kind: 'repository',
        goals: '',
        environment: 'Test',
      })
      const session = await openBrowserUse({ kind: 'project', value: id })
      try {
        const view = await session.observe()
        assert.equal(view.title, 'First')
        assert.match(view.text, /Visible/)
        assert.doesNotMatch(view.text, /hidden|private value|End of list|127\.0\.0\.1/)
        assert.deepEqual(
          view.controls.map((c) => c.label),
          ['textbox', 'Explore'],
        )
        await writeFile(join(target, 'next.html'), 'changed')
        await session.act({ type: 'click', id: control(view, 'Explore') })
        assert.match((await session.observe()).text, /New page/)
        await session.act({ type: 'back' })
        assert.equal((await session.observe()).title, 'First')
        await session.act({ type: 'scroll', delta: 900 })
        assert.match((await session.observe()).text, /End of list/)
        assert.equal(hits, 0)
        assert.equal(await readFile(join(target, 'index.html'), 'utf8'), html)
      } finally {
        await session.close()
      }
    } finally {
      trap.close()
      trap.closeAllConnections()
      assert.match(relative(fixtures, target), /^localqa-[a-z0-9]+$/i)
      await rm(target, { recursive: true, force: true })
    }
  },
)
