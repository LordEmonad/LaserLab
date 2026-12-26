import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { relative, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import type { Command, Job, TrustedReview } from '../work'

test(
  'host scripts demand exact approval, constrain requests and recheck source at dispatch',
  { timeout: 90000 },
  async () => {
    process.env.LASERLAB_TEST = '1'
    process.env.FORTYTWO_API_KEY = 'synthetic-runner-check'
    process.env.LASERLAB_TEST_SECRET = 'should-never-be-inherited'
    const { createApp, pass } = await import('../server/app')
    const store = await import('../server/store')
    const { rows } = await import('../server/desk')
    const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url))
    const target = await mkdtemp(join(fixtures, 'localqa-trusted-'))
    const project = randomUUID()
    const server = createApp().listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const addr = server.address()
      assert(addr && typeof addr !== 'string')
      const origin = 'http://127.0.0.1:' + addr.port
      const headers = { Origin: origin, 'Content-Type': 'application/json' }
      const session = await fetch(origin + '/session', {
        method: 'POST',
        headers,
        body: JSON.stringify({ key: pass() }),
      })
      const cookie = session.headers.get('set-cookie')!.split(';')[0]
      async function request(path: string, input?: object, status = 200) {
        const res = await fetch(origin + '/api/work/' + path, {
          method: input ? 'POST' : 'GET',
          headers: { ...headers, cookie },
          body: input ? JSON.stringify(input) : undefined,
        })
        const data = await res.json()
        assert.equal(res.status, status, JSON.stringify(data))
        return data
      }
      const manifest = join(target, 'package.json')
      await writeFile(
        manifest,
        JSON.stringify({
          scripts: {
            test: 'node --test demo.test.cjs',
            pretest: 'node absent.cjs',
            posttest: 'node absent.cjs',
            build: 'node watch.cjs',
            lint: 'node fail.cjs',
            typecheck: 'node --check demo.test.cjs',
            publish: 'node absent.cjs',
          },
        }),
      )
      await writeFile(
        join(target, 'demo.test.cjs'),
        "require('node:test')('ferry',()=>{if(process.env.FORTYTWO_API_KEY||process.env.LASERLAB_TEST_SECRET) throw Error('environment leak')})",
      )
      await writeFile(
        join(target, 'watch.cjs'),
        "const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});console.log('worker '+c.pid);setInterval(()=>{},500)",
      )
      await writeFile(
        join(target, 'fail.cjs'),
        "console.error('Failure example');process.stdout.write('synthetic-');setTimeout(()=>{console.log('runner-check');process.exitCode=7},400)",
      )
      store.saveProject({
        id: project,
        name: 'Project QA',
        kind: 'repository',
        adapter: 'web',
        environment: 'QA',
        goals: '',
        target,
      })
      const safe: Command[] = await request('commands/' + project)
      assert(safe.every((c) => !c.trusted && !c.task.startsWith('trusted:')))
      const review = async () => (await request('trusted-review', { project, seconds: 5 })) as TrustedReview
      const input = async (task: string) => {
        const r = await review()
        const selected = r.commands.find((c) => c.task === task)!
        return { project, task, hash: selected.hash, ticket: r.ticket, trust: true, approve: true }
      }
      const wait = async (id: string): Promise<Job> => {
        for (let i = 0; i < 300; i++) {
          const result = rows('job').find((j) => j.id === id)
          if (result?.end) return result
          await delay(100)
        }
        throw Error('Job did not finish')
      }
      await request('trusted-review', { project, seconds: 601 }, 400)
      const first = await input('trusted:test')
      await request('run', { project, task: first.task, hash: first.hash, approve: true }, 400)
      await request('trusted-run', { ...first, trust: false }, 400)
      await request('trusted-run', { ...first, argv: ['invalid'] }, 400)
      await request('trusted-run', { ...first, task: 'trusted:publish' }, 400)
      await request('trusted-run', { ...first, task: 'trusted:lint' }, 400)
      await request('trusted-run', first, 400)
      const stale = await input('trusted:test')
      await writeFile(join(target, 'new.cjs'), '// stale')
      await request('trusted-run', stale, 400)
      assert.equal(rows('job').length, 0)
      const valid = await input('trusted:test')
      const queued = await request('trusted-run', valid)
      await request('trusted-run', valid, 400)
      const tests = await wait(queued.id)
      assert.equal(tests.status, 'passed', tests.log)
      assert.match(tests.log, /ferry/)
      const fail = await wait((await request('trusted-run', await input('trusted:lint'))).id)
      assert.equal(fail.status, 'failed', fail.log)
      // Node --run maps non-zero script codes to a failed runner exit.
      assert(typeof fail.exit === 'number' && fail.exit !== 0)
      assert.match(fail.log, /Failure example/)
      assert(!fail.log.includes('synthetic-runner-check'))
      assert.match(fail.log, /redacted/)
      await request('retry', { id: fail.id }, 400)
      const long = await request('trusted-run', await input('trusted:build'))
      const behind = await request('trusted-run', await input('trusted:typecheck'))
      await writeFile(join(target, 'new.cjs'), '// changed in queue')
      const timeout = await wait(long.id)
      assert.match(timeout.log, /Timed out after 5 s/)
      const pid = Number(timeout.log.match(/worker (\d+)/)?.[1])
      assert(Number.isSafeInteger(pid), timeout.log)
      assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
      assert.match((await wait(behind.id)).log, /changed since approval/)
      const check = await wait((await request('trusted-run', await input('trusted:typecheck'))).id)
      assert.equal(check.status, 'passed', check.log)
      await writeFile(
        join(target, 'fail.cjs'),
        "process.stdout.write('x'.repeat(1200000));setInterval(()=>{},1000)",
      )
      const capped = await wait((await request('trusted-run', await input('trusted:lint'))).id)
      assert.equal(capped.status, 'failed')
      assert.match(capped.log, /Exceeded 1 MiB/)
      assert(capped.log.length <= 32000)
    } finally {
      server.close()
      server.closeAllConnections()
      store.close()
      assert.match(relative(fixtures, target), /^localqa-trusted-[a-zA-Z0-9]+$/)
      await rm(target, { recursive: true, force: true })
    }
  },
)
