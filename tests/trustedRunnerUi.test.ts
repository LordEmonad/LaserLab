import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { writeFile, readFile, mkdtemp, rm } from 'node:fs/promises'
import { resolve, relative, join } from 'node:path'
import { fileURLToPath } from 'node:url'

test(
  'Task studio runs only the approved root package script, shows live output and stops its tree',
  {
    timeout: 90000,
    skip: !existsSync('dist/index.html'),
  },
  async () => {
    process.env.LASERLAB_TEST = '1'
    delete process.env.FORTYTWO_API_KEY
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    const { rows } = await import('../server/desk')
    const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url))
    const target = await mkdtemp(join(fixtures, 'localqa-trusted-'))
    const id = randomUUID()
    const server = createApp().listen(0, '127.0.0.1')
    await once(server, 'listening')
    const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined })
    try {
      await writeFile(
        join(target, 'package.json'),
        JSON.stringify({
          scripts: {
            test: 'node --test clock.test.cjs',
            build: 'node build.cjs',
            lint: 'node --check build.cjs',
            typecheck: 'node watch.cjs',
            prebuild: 'node never.cjs',
            publish: 'node never.cjs',
          },
        }),
      )
      await writeFile(
        join(target, 'clock.test.cjs'),
        "require('node:test')('ferry',()=>require('assert').strictEqual(2+4,6))",
      )
      await writeFile(
        join(target, 'build.cjs'),
        [
          "const fs=require('fs')",
          "console.log('Compiling ferry UI')",
          'const deadline=setTimeout(()=>process.exit(1),25000)',
          "const timer=setInterval(()=>{if(fs.existsSync('finish.txt')){",
          'clearTimeout(deadline);clearInterval(timer)',
          "fs.writeFileSync('output.txt','Ferry built');console.log('Bundle ready')",
          '}},100)',
        ].join('\n'),
      )
      await writeFile(
        join(target, 'watch.cjs'),
        "const child=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},500)'],{stdio:'ignore'});console.log('Watching child '+child.pid);setInterval(()=>{},500)",
      )
      store.saveProject({
        id,
        name: 'Night Ferry',
        kind: 'repository',
        adapter: 'web',
        environment: 'QA',
        goals: '',
        target,
      })
      const addr = server.address()
      assert(addr && typeof addr !== 'string')
      const p = await browser.newPage({ viewport: { width: 1360, height: 940 } })
      p.setDefaultTimeout(12000)
      const button = (name: string) => p.getByRole('button', { name, exact: true })
      const select = (name: string) => p.getByRole('combobox', { name, exact: true })
      const output = p.getByLabel('Project script output')
      const shot = async (name: string) => {
        if (process.env.LASERLAB_RUNNER_CAPTURE === '1') {
          await p.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
          await p.screenshot({ path: resolve(name + '.png'), fullPage: true })
        }
      }
      await p.goto('http://127.0.0.1:' + addr.port + '/lab#access=' + pass())
      await button('Task studio').click()
      await button('Checks').click()
      await select('Source folder').selectOption(id)
      assert.equal(await button('Isolated checks').getAttribute('aria-pressed'), 'true')
      await button('Find available checks').click()
      await select('Approved command').waitFor()
      assert.equal(await select('Approved command').inputValue(), '0')
      await button('Trusted project scripts').click()
      await button('Review project scripts').click()
      const scripts = select('Package script')
      await scripts.waitFor()
      assert.deepEqual(await scripts.locator('option').allTextContents(), [
        'test',
        'build',
        'lint',
        'typecheck',
      ])
      const trust = p.getByRole('checkbox', { name: /I trust this script/ })
      await trust.check()
      await scripts.selectOption({ label: 'build' })
      assert(!(await trust.isChecked()))
      assert(await button('Run build once · 120 s').isDisabled())
      assert.equal(rows('job').length, 0)
      await trust.check()
      await shot('approval')
      await button('Run build once · 120 s').click()
      await output.filter({ hasText: 'Compiling ferry UI' }).waitFor()
      await button('Stop').waitFor()
      await shot('live')
      await writeFile(join(target, 'finish.txt'), 'ready')
      await output.filter({ hasText: 'Bundle ready' }).waitFor()
      await button('Save record').waitFor()
      assert.equal(rows('job')[0].status, 'passed')
      assert.equal(await readFile(join(target, 'output.txt'), 'utf8'), 'Ferry built')
      await shot('built')
      await button('Checks').click()
      assert.equal(await button('Isolated checks').getAttribute('aria-pressed'), 'true')
      await p.setViewportSize({ width: 390, height: 844 })
      await button('Trusted project scripts').click()
      await button('Review project scripts').click()
      await scripts.selectOption({ label: 'typecheck' })
      await trust.check()
      await shot('narrow')
      assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      await button('Run typecheck once · 120 s').click()
      await output.filter({ hasText: 'Watching child' }).waitFor()
      const pid = Number((await output.innerText()).match(/Watching child (\d+)/)![1])
      await button('Stop').click()
      await output.filter({ hasText: 'Stopped by user' }).waitFor()
      await p.waitForTimeout(250)
      assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
      assert.equal(rows('job')[0].status, 'stopped')
      assert.equal(await button('Retry with these inputs').count(), 0)
      await shot('stopped')
      await p.setViewportSize({ width: 1360, height: 940 })
      await p.reload()
      await button('Task studio').or(button('History')).first().waitFor()
      if (await button('Task studio').isVisible()) await button('Task studio').click()
      await button('History').click()
      await output.filter({ hasText: 'Stopped by user' }).waitFor()
      assert.equal(rows('job').length, 2)
    } finally {
      await browser.close()
      server.close()
      server.closeAllConnections()
      store.close()
      assert.match(relative(fixtures, target), /^localqa-trusted-[a-zA-Z0-9]+$/)
      await rm(target, { recursive: true, force: true })
    }
  },
)
