import { gameBuilds, workspace } from '../server/ecosystemMap.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { join, resolve } from 'node:path'
import { rm } from 'node:fs/promises'
import type { Page } from 'playwright'
import { gameJourney } from '../server/gameJourneys.ts'
import { auditPage } from '../server/engine.ts'
import { serveSnapshot, snapshot } from '../server/isolation.ts'

test('disclosure probe opens and closes one summary and catches a blocked close', async () => {
  const base = resolve('.data', 'disclosure-' + randomUUID())
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html')
    response.end(`<!doctype html><html lang="en"><title>Disclosures</title><body>
      <main><h1>Questions</h1>
        <details id="first"><summary>First</summary>Visible after opening</details>
        <details id="other"><summary>Second</summary>Must remain closed</details>
      </main>
      <script>
        document.querySelector('#other summary').onclick = () => { throw Error('Wrong summary') }
        document.querySelector('#first summary').onclick = event => {
          if (${request.url === '/blocked'} && event.currentTarget.parentElement.open) event.preventDefault()
        }
      </script></body></html>`)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    assert(address && typeof address !== 'string')
    for (const prefix of ['working', 'blocked']) {
      const sample = await auditPage({
        url: 'http://127.0.0.1:' + address.port + '/' + prefix,
        local: true,
        adapter: 'web',
        device: 'desktop',
        dir: base,
        prefix,
      })
      const disclosure = sample.checks.find((check) => check.name === 'Expand and collapse details')
      assert.equal(disclosure?.passed, prefix === 'working')
      assert.deepEqual(sample.console, [])
      const finding = sample.findings.find((f) => f.code === 'flow-disclosure')
      assert.equal(finding?.severity, prefix === 'blocked' ? 'high' : undefined)
    }
  } finally {
    server.close()
    await rm(base, { recursive: true, force: true })
  }
})

const titles = [
  'Demo Snake',
  'Demo Skate',
  'Demo Fall',
  'Demo Night',
  'Number Go Up',
  'Number Go Down',
  'DEMO CRUSH - Sample',
  'Flap Demo',
]

test('only recognized games receive dedicated controls', () => {
  const seen = new Set<string>()
  for (const title of titles) {
    const steps = gameJourney({} as Page, 'desktop', [], title)
    assert.equal(steps?.length, 2)
    assert(steps?.every((c) => c.advice && c.name))
    seen.add(steps[1].code)
  }
  assert.equal(seen.size, 8)
  for (const title of ['Demo Pinball', 'Another title', 'Play Demo Snake today']) {
    assert.equal(gameJourney({} as Page, 'desktop', [], title), null)
  }
})

test('an inert control cannot pass a state check merely by receiving keys', async () => {
  const replay: string[] = []
  const page = {
    keyboard: { press: async () => {} },
    waitForFunction: async () => {
      throw Error('No game state')
    },
  } as unknown as Page
  const step = gameJourney(page, 'desktop', replay, 'Demo Night')![0]
  await assert.rejects(step.run(), /No game state/)
  assert(!replay.some((line) => line.includes('observed')))
})

// Explicit opt-in keeps private builds out of the regular fixture suite.
// Run from LaserLab with LASERLAB_TEST_GAMES=desktop or mobile.
const profile = process.env.LASERLAB_TEST_GAMES
if (profile === 'desktop' || profile === 'mobile') {
  for (const [title, path] of Object.entries(gameBuilds))
    test('Local build · ' + title, async () => {
      const base = resolve('.data', 'journey-' + randomUUID())
      try {
        const { root } = await snapshot(resolve(workspace, path), join(base, 'site'), {
          maxBytes: 512 * 1024 * 1024,
        })
        const site = await serveSnapshot(root)
        try {
          const sample = await auditPage({
            url: site.url,
            local: true,
            adapter: 'game',
            dir: join(base, 'evidence'),
            prefix: 'journey',
            device: profile,
            maxRequests: 650,
            timeoutMs: 70000,
          })
          for (const c of gameJourney({} as Page, profile, [], title)!) {
            assert(
              sample.checks.some((check) => check.name === c.name && check.passed),
              c.name,
            )
          }
        } finally {
          await site.close()
        }
      } finally {
        await rm(base, { recursive: true, force: true })
      }
    })
}
