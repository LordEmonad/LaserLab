import assert from 'node:assert/strict'
import test from 'node:test'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { ChatTurn, Conversation } from '../chat'

process.env.LASERLAB_TEST = '1'
process.env.FORTYTWO_API_KEY = 'test-only-never-send'

const { createFolderTool, movePathTool, deletePathTool } = await import('../server/fileTools')
const { openProjectTool, openProjectToolDef } = await import('../server/projectTools')
const store = await import('../server/store')
const { createApp, pass } = await import('../server/app')

const fixtures = resolve('tests/fixtures')

type Failure = { error: string }
function parse<T>(value: string): T {
  return JSON.parse(value) as T
}
function errorOf(value: string): string {
  const parsed = parse<Failure>(value)
  assert.equal(typeof parsed.error, 'string', 'expected error JSON, got: ' + value)
  return parsed.error
}

test('confined file tools create, move and delete inside the project only', async () => {
  await mkdir(fixtures, { recursive: true })
  const base = await mkdtemp(join(fixtures, 'ops-'))
  const root = join(base, 'project')
  await mkdir(join(root, 'docs'), { recursive: true })
  await mkdir(join(root, 'keep'), { recursive: true })
  await writeFile(join(root, 'index.html'), '<h1>Hi</h1>\n')
  await writeFile(join(root, 'notes.txt'), 'notes\n')
  await writeFile(join(root, '.env'), 'hidden\n')
  await writeFile(join(root, 'docs', 'guide.md'), '# Guide\n')
  await writeFile(join(root, 'keep', 'data.txt'), 'keep\n')
  await writeFile(join(base, 'outside.txt'), 'outside\n')
  try {
    // create_folder
    assert.deepEqual(parse(await createFolderTool(root, { path: 'src/lib' })), {
      ok: true,
      path: 'src/lib',
      created: true,
    })
    assert.deepEqual(parse(await createFolderTool(root, { path: 'src/lib' })), {
      ok: true,
      path: 'src/lib',
      created: false,
    })
    assert.equal(
      parse<{ created: boolean }>(await createFolderTool(root, { path: 'src\\win' })).created,
      true,
    )
    assert((await lstat(join(root, 'src', 'win'))).isDirectory())
    for (const bad of ['', '../outside', '/abs', 'C:/temp', 'src/../..', 'index.html', 'docs/guide.md/sub'])
      assert.match(
        errorOf(await createFolderTool(root, { path: bad })),
        /relative|inside|exists|not a folder|root/i,
      )
    assert.match(errorOf(await createFolderTool(root, { path: 5 })), /Invalid arguments/)

    // move_path
    assert.deepEqual(parse(await movePathTool(root, { from: 'notes.txt', to: 'moved/notes.txt' })), {
      ok: true,
      from: 'notes.txt',
      to: 'moved/notes.txt',
    })
    assert.equal(await readFile(join(root, 'moved', 'notes.txt'), 'utf8'), 'notes\n')
    assert.deepEqual(parse(await movePathTool(root, { from: 'docs', to: 'archive/docs' })), {
      ok: true,
      from: 'docs',
      to: 'archive/docs',
    })
    assert.equal(await readFile(join(root, 'archive', 'docs', 'guide.md'), 'utf8'), '# Guide\n')
    assert.match(errorOf(await movePathTool(root, { from: 'missing.txt', to: 'x.txt' })), /not found/i)
    assert.match(errorOf(await movePathTool(root, { from: 'index.html', to: 'archive/docs' })), /exists/i)
    assert.match(errorOf(await movePathTool(root, { from: '.', to: 'x' })), /root cannot be moved/i)
    assert.match(errorOf(await movePathTool(root, { from: 'index.html', to: '../escape.html' })), /inside/i)
    assert.equal(existsSync(join(base, 'escape.html')), false)

    // Reject crossing a symlinked parent when the platform allows symlinks.
    try {
      await symlink(base, join(root, 'link'), process.platform === 'win32' ? 'junction' : 'dir')
      assert.match(errorOf(await createFolderTool(root, { path: 'link/newdir' })), /symbolic link/i)
      assert.match(errorOf(await deletePathTool(root, { paths: ['link/outside.txt'] })), /symbolic link/i)
      assert.equal(existsSync(join(base, 'outside.txt')), true)
      await rm(join(root, 'link'), { recursive: true, force: true })
    } catch (e) {
      if (!/privilege|EPERM|permission|EISDIR/i.test(String(e))) throw e
    }

    // delete_path: files/folders, missing entries, traversal, protected paths, root clear.
    const first = parse<{ ok: boolean; deleted: string[]; missing: string[] }>(
      await deletePathTool(root, { paths: ['index.html', 'moved', 'absent.txt'] }),
    )
    assert.equal(first.ok, true)
    assert.deepEqual(first.deleted.sort(), ['index.html', 'moved'])
    assert.deepEqual(first.missing, ['absent.txt'])
    assert.equal(existsSync(join(root, 'index.html')), false)
    assert.equal(existsSync(join(root, 'moved')), false)
    assert.match(errorOf(await deletePathTool(root, { paths: ['../outside.txt'] })), /inside/i)
    assert.equal(existsSync(join(base, 'outside.txt')), true)
    assert.match(errorOf(await deletePathTool(root, { paths: [] })), /Invalid arguments/)
    const guarded = parse<{
      ok: boolean
      deleted: string[]
      skippedProtected?: string[]
    }>(await deletePathTool(root, { paths: ['.'] }, { protected: [join(root, 'keep')] }))
    assert.equal(guarded.ok, true)
    assert.deepEqual(guarded.skippedProtected, ['keep'])
    assert.equal(existsSync(join(root, 'keep', 'data.txt')), true)
    assert.equal(existsSync(join(root, '.env')), false)
    assert.equal(existsSync(join(root, 'src')), false)
    assert.equal(existsSync(join(root, 'archive')), false)
    assert((await lstat(root)).isDirectory())
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('open_project tool creates, reuses and validates folders with home context', async () => {
  await mkdir(fixtures, { recursive: true })
  const base = await mkdtemp(join(fixtures, 'ops-'))
  const def = openProjectToolDef()
  assert.equal(def.function.name, 'open_project')
  assert.match(def.function.description, /absolute path or a path starting with ~\//i)
  assert.ok(!def.function.description.includes(base), 'tool description must not leak absolute paths')
  assert.equal(def.function.parameters.required[0], 'path')
  try {
    const missing = join(base, 'new project')
    assert.match(errorOf(await openProjectTool({ path: missing }, { home: base })), /does not exist/i)
    assert.match(
      errorOf(await openProjectTool({ path: 'relative/folder', create: true }, { home: base })),
      /absolute/i,
    )
    assert.equal(existsSync(missing), false)
    const created = parse<{
      ok: boolean
      created: boolean
      reused: boolean
      project: { id: string; name: string; target: string }
    }>(await openProjectTool({ path: missing, create: true, name: 'Laser Ops' }, { home: base }))
    assert.equal(created.ok, true)
    assert.equal(created.created, true)
    assert.equal(created.reused, false)
    assert.equal(created.project.name, 'Laser Ops')
    assert.equal(created.project.target, resolve(missing))
    assert((await lstat(missing)).isDirectory())
    const again = parse<{ created: boolean; reused: boolean; project: { id: string } }>(
      await openProjectTool({ path: missing }, { home: base }),
    )
    assert.equal(again.reused, true)
    assert.equal(again.created, false)
    assert.equal(again.project.id, created.project.id)

    const tilde = parse<{ ok: boolean; project: { target: string } }>(
      await openProjectTool({ path: '~/tilde-proj', create: true }, { home: base }),
    )
    assert.equal(tilde.ok, true)
    assert.equal(tilde.project.target, resolve(join(base, 'tilde-proj')))

    const blocked = join(resolve('.'), 'ops-blocked-' + randomUUID().slice(0, 8))
    const rejected = await openProjectTool({ path: blocked, create: true }, { home: base })
    assert.match(errorOf(rejected), /individual project|system|personal-data|LaserLab/i)
    assert.equal(existsSync(blocked), false, 'rejected folder creation is cleaned up')
    const filePath = join(base, 'plain.txt')
    await writeFile(filePath, 'x')
    assert.match(
      errorOf(await openProjectTool({ path: filePath }, { home: base })),
      /not an ordinary folder/i,
    )
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test(
  'agent opens a new project from chat, works in it, manages files and respects Plan mode',
  { timeout: 90000 },
  async () => {
    await mkdir(fixtures, { recursive: true })
    const base = await mkdtemp(join(fixtures, 'ops-'))
    const folder = join(base, 'laser ops project')
    store.configure({ ...store.settings(), budget: 5 })
    const server = createApp().listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    assert(address && typeof address !== 'string')
    const origin = 'http://127.0.0.1:' + address.port
    const real = global.fetch
    const headers = { origin, 'Content-Type': 'application/json' }
    const login = await real(origin + '/session', {
      method: 'POST',
      headers,
      body: JSON.stringify({ key: pass() }),
    })
    const cookie = login.headers.get('set-cookie')!.split(';')[0]
    const api = async (path: string, body?: object) => {
      const r = await real(origin + '/api/' + path, {
        headers: { ...headers, cookie },
        method: body ? 'POST' : 'GET',
        body: body && JSON.stringify(body),
      })
      const data = await r.json()
      assert.equal(r.status, 200, data.error)
      return data
    }
    type Call = {
      body: { messages: Array<{ role: string; content: unknown; tool_call_id?: string }>; tools?: any[] }
      send: (delta: object, finish_reason?: string | null) => void
      end: () => void
    }
    const calls: Call[] = []
    global.fetch = async (url, init) => {
      assert.equal(String(url), 'https://api.fortytwo.network/v1/chat/completions')
      const body = JSON.parse(String(init?.body))
      const stream = new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder()
          const pack = (value: unknown) =>
            controller.enqueue(
              encoder.encode('data: ' + (typeof value === 'string' ? value : JSON.stringify(value)) + '\n\n'),
            )
          calls.push({
            body,
            send: (delta, finish_reason = null) => pack({ choices: [{ delta, finish_reason }] }),
            end: () => {
              pack({ choices: [], usage: { prompt_tokens: 80, completion_tokens: 20 } })
              pack('[DONE]')
              controller.close()
            },
          })
        },
      })
      return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
    }
    const next = async () => {
      for (let i = 0; i < 1200 && !calls.length; i++) await wait(10)
      const call = calls.shift()
      assert(call, 'Expected another provider request')
      return call
    }
    const toolNames = (call: Call) =>
      (call.body.tools ?? []).map((tool: any) => tool.function?.name).filter(Boolean) as string[]
    const toolCall = (call: Call, name: string, args: object, id = name + '-' + randomUUID().slice(0, 6)) => {
      call.send(
        {
          tool_calls: [
            {
              index: 0,
              id,
              type: 'function',
              function: { name, arguments: JSON.stringify(args) },
            },
          ],
        },
        'tool_calls',
      )
      call.end()
      return id
    }
    const finish = (call: Call, content: string) => {
      call.send({ content }, 'stop')
      call.end()
    }
    const ended = async (id: string): Promise<ChatTurn> => {
      for (let i = 0; i < 600; i++) {
        const live: ChatTurn = await api('chat/' + id + '/live')
        if (live.end) return live
        await wait(10)
      }
      assert.fail('Turn did not finish')
    }
    const toolResult = (call: Call, id: string) =>
      call.body.messages.find((m) => m.role === 'tool' && m.tool_call_id === id)?.content
    try {
      // Turn 1 (plain chat): open/create the folder, then work inside it in the same turn.
      const first: Conversation = await api('chat/send', {
        prompt: 'Make a folder at ' + folder + ' and work in it. Create src and a starter page.',
        model: 'fortytwo/laser-blue',
        effort: 'medium',
        web: false,
        attachments: [],
        allowWorkspace: true,
      })
      const call1 = await next()
      const names1 = toolNames(call1)
      assert(names1.includes('open_project'), 'plain chat should offer open_project: ' + names1.join(','))
      assert(!names1.includes('create_folder'), 'file tools wait until a project is open')
      const openId = toolCall(call1, 'open_project', { path: folder, create: true })

      const call2 = await next()
      const openResult = String(toolResult(call2, openId) ?? '')
      assert.match(openResult, /"ok":true/)
      assert.match(openResult, /active project/i)
      const names2 = toolNames(call2)
      for (const name of ['create_folder', 'move_path', 'delete_path', 'propose_edits'])
        assert(names2.includes(name), 'expected ' + name + ' after opening project: ' + names2.join(','))
      assert((await lstat(folder)).isDirectory())
      const folderId = toolCall(call2, 'create_folder', { path: 'src' })

      const call3 = await next()
      assert.match(String(toolResult(call3, folderId) ?? ''), /"created":true/)
      assert((await lstat(join(folder, 'src'))).isDirectory())
      const draftId = toolCall(call3, 'propose_edits', {
        edits: [{ file: 'src/index.html', before: '', after: '<h1>Laser Ops</h1>\n' }],
      })

      const call4 = await next()
      assert.match(String(toolResult(call4, draftId) ?? ''), /Pending review/)
      assert(!toolNames(call4).includes('propose_edits'), 'summary step stays tool-free')
      finish(call4, 'Created the project and prepared src/index.html as a draft.')

      const turn1 = await ended(first.id)
      assert.equal(turn1.projectSwitch?.project, turn1.project)
      assert.equal(turn1.projectSwitch?.name, 'laser ops project')
      const project = store.projects().find((p) => p.id === turn1.project && p.kind === 'repository')
      assert(project)
      assert.equal(project.target, resolve(folder))
      const stored1 = store.readChat(first.id)!
      const { chatScope } = await import('../chat')
      assert.equal(chatScope(stored1), turn1.project)
      assert(stored1.turns[0].patch?.paths.includes('src/index.html'))

      // Applying the draft uses the new project scope created mid-turn.
      const applied: Conversation = await api('chat/' + first.id + '/review', {
        turn: turn1.id,
        action: 'apply',
      })
      assert.equal(applied.turns[0].patch?.state, 'applied')
      assert.equal(await readFile(join(folder, 'src', 'index.html'), 'utf8'), '<h1>Laser Ops</h1>\n')

      // Turn 2: clear everything, create an empty folder, move it.
      const second: Conversation = await api('chat/send', {
        id: first.id,
        parent: turn1.id,
        prompt:
          'Delete everything in this folder, then create an empty assets folder and move it to media/assets.',
        model: 'fortytwo/laser-blue',
        effort: 'medium',
        web: false,
        attachments: [],
        project: project.id,
        allowWorkspace: true,
      })
      assert.equal(second.turns.length, 2)
      const call5 = await next()
      const names5 = toolNames(call5)
      for (const name of ['delete_path', 'create_folder', 'move_path', 'open_project'])
        assert(names5.includes(name), 'expected ' + name + ': ' + names5.join(','))
      const deleteId = toolCall(call5, 'delete_path', { paths: ['.'] })

      const call6 = await next()
      const deleted = parse<{ ok: boolean; deleted: string[] }>(String(toolResult(call6, deleteId) ?? '{}'))
      assert.equal(deleted.ok, true)
      assert(deleted.deleted.includes('src'))
      assert.equal(existsSync(join(folder, 'src')), false)
      assert.equal(existsSync(join(folder, 'index.html')), false)
      assert((await lstat(folder)).isDirectory())
      const madeId = toolCall(call6, 'create_folder', { path: 'assets' })

      const call7 = await next()
      assert.match(String(toolResult(call7, madeId) ?? ''), /"created":true/)
      assert((await lstat(join(folder, 'assets'))).isDirectory())
      const movedId = toolCall(call7, 'move_path', { from: 'assets', to: 'media/assets' })

      const call8 = await next()
      assert.match(String(toolResult(call8, movedId) ?? ''), /"to":"media\/assets"/)
      assert.equal(existsSync(join(folder, 'assets')), false)
      assert((await lstat(join(folder, 'media', 'assets'))).isDirectory())
      finish(call8, 'Deleted the contents and moved assets to media/assets.')

      const turn2 = await ended(first.id)
      assert(turn2.actions.some((a) => a.startsWith('Deleted · ')))
      assert(turn2.actions.some((a) => a.startsWith('Folder · assets')))
      assert(turn2.actions.some((a) => a.startsWith('Moved · assets')))
      assert(turn2.activity?.some((row) => row.label === 'Deleted paths'))
      assert(turn2.activity?.some((row) => row.label === 'Folder created'))
      assert(turn2.activity?.some((row) => row.label === 'Moved path'))

      // Turn 3: Plan mode withholds switching and mutating tools.
      const third: Conversation = await api('chat/send', {
        id: first.id,
        parent: turn2.id,
        prompt: 'Review what remains in the project without changing anything.',
        model: 'fortytwo/laser-blue',
        effort: 'medium',
        web: false,
        attachments: [],
        project: project.id,
        allowWorkspace: true,
        planMode: true,
      })
      assert.equal(third.turns.length, 3)
      let call9: Call | undefined
      for (let i = 0; i < 600 && !call9; i++) {
        if (calls.length) {
          call9 = calls.shift()
          break
        }
        const live: ChatTurn = await api('chat/' + first.id + '/live')
        if (live.id === third.turns.at(-1)!.id && live.end)
          assert.fail('Turn ended before a provider request: ' + (live.error ?? live.status))
        await wait(10)
      }
      assert(call9, 'Expected a provider request for the Plan turn')
      const names9 = toolNames(call9)
      for (const name of ['open_project', 'create_folder', 'move_path', 'delete_path', 'propose_edits'])
        assert(!names9.includes(name), 'Plan mode should withhold ' + name + ': ' + names9.join(','))
      finish(call9, 'Read-only review only.')
      await ended(first.id)
    } finally {
      global.fetch = real
      await new Promise<void>((done) => {
        server.closeAllConnections()
        server.close(() => done())
      })
      await rm(base, { recursive: true, force: true })
    }
  },
)
