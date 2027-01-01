import assert from 'node:assert/strict'
import { test } from 'node:test'
import { testWorkspace } from './testWorkspace'

process.env.LASERLAB_TEST = '1'

const store = await import('../server/store')
const { listMediaTool, mediaToolDef } = await import('../server/mediaTools')

testWorkspace(store.data)
const db = store.db

const LOCAL_TABLE =
  'CREATE TABLE IF NOT EXISTS local_media_jobs(id TEXT PRIMARY KEY, status TEXT NOT NULL, body TEXT)'
const IMGN_TABLE =
  'CREATE TABLE IF NOT EXISTS imgn_gallery(id TEXT PRIMARY KEY, kind TEXT, prompt TEXT, model TEXT, created INTEGER, urls TEXT, answer TEXT, credits REAL,chatId TEXT,favorite INTEGER NOT NULL DEFAULT 0)'

db.exec(LOCAL_TABLE + ';' + IMGN_TABLE)

type MediaItem = {
  source: 'local' | 'imgn'
  id: string
  kind: string
  status?: string
  prompt: string
  created: number
  model?: string
  favorite?: true
  urls?: string[]
}
type ListOk = { items: MediaItem[]; total: number; truncated: boolean }
type ListError = { error: string }

function parse<T>(raw: string): T {
  return JSON.parse(raw) as T
}

function clear() {
  db.exec('DELETE FROM local_media_jobs; DELETE FROM imgn_gallery;')
}

function insertLocal(row: { id: string; status?: string; body: unknown }) {
  const body = typeof row.body === 'string' ? row.body : JSON.stringify(row.body)
  db.prepare('INSERT INTO local_media_jobs(id,status,body) VALUES(?,?,?)').run(
    row.id,
    row.status ?? 'complete',
    body,
  )
}

function insertImgn(row: {
  id: string
  kind: string
  prompt: string
  model: string
  created: number
  urls: unknown
  favorite?: number
}) {
  const urls = typeof row.urls === 'string' ? row.urls : JSON.stringify(row.urls)
  db.prepare(
    'INSERT INTO imgn_gallery(id,kind,prompt,model,created,urls,favorite) VALUES(?,?,?,?,?,?,?)',
  ).run(row.id, row.kind, row.prompt, row.model, row.created, urls, row.favorite ?? 0)
}

function localBody(overrides: Record<string, unknown>) {
  return { progress: '', updated: 0, status: 'complete', ...overrides }
}

test('mediaToolDef describes the read-only list_media function tool', () => {
  assert.equal(mediaToolDef.type, 'function')
  assert.equal(mediaToolDef.function.name, 'list_media')
  assert.ok(mediaToolDef.function.description.length > 60)
  assert.match(mediaToolDef.function.description, /read-only/i)
  const params = mediaToolDef.function.parameters as {
    type: string
    additionalProperties: boolean
    properties: Record<string, Record<string, unknown>>
    required?: unknown
  }
  assert.equal(params.type, 'object')
  assert.equal(params.additionalProperties, false)
  assert.deepEqual(Object.keys(params.properties).sort(), ['kind', 'limit', 'query'])
  assert.deepEqual(params.properties.kind.enum, ['any', 'image', 'video', 'music', 'text'])
  assert.equal(params.properties.kind.type, 'string')
  assert.equal(params.properties.query.type, 'string')
  assert.equal(params.properties.query.maxLength, 200)
  assert.equal(params.properties.limit.type, 'integer')
  assert.equal(params.properties.limit.minimum, 1)
  assert.equal(params.properties.limit.maximum, 30)
  assert.equal(params.required, undefined)
})

test('empty library and missing gallery table return an empty JSON result', async () => {
  clear()
  assert.deepEqual(parse<ListOk>(await listMediaTool({})), { items: [], total: 0, truncated: false })
  assert.deepEqual(parse<ListOk>(await listMediaTool({ kind: 'image', query: 'anything' })), {
    items: [],
    total: 0,
    truncated: false,
  })

  db.exec('DROP TABLE imgn_gallery')
  try {
    db.exec('DELETE FROM local_media_jobs')
    assert.deepEqual(parse<ListOk>(await listMediaTool({})), { items: [], total: 0, truncated: false })
  } finally {
    db.exec(IMGN_TABLE)
  }
})

test('local and imgn rows merge, sort newest first and cap prompt excerpts', async () => {
  clear()
  insertLocal({
    id: 'local-old',
    body: localBody({
      id: 'local-old',
      kind: 'image',
      prompt: '  Old   local\nrender  ',
      created: 1000,
      result: {
        id: 'local-old',
        kind: 'image',
        url: '/api/local-media/download/local-old',
        download: '/api/local-media/download/local-old?download=1',
        mime: 'image/png',
        bytes: 123,
      },
    }),
  })
  insertLocal({ id: 'local-bad', body: '{not json' })
  insertLocal({
    id: 'local-new',
    status: 'running',
    body: localBody({
      id: 'local-new',
      kind: 'VIDEO',
      prompt: '  Alpha \n beta '.repeat(40),
      status: 'running',
      created: 3000,
      favorite: true,
      codexModel: 'gpt-5-codex',
    }),
  })
  insertLocal({
    id: 'local-odd-kind',
    body: localBody({
      id: 'local-odd-kind',
      kind: 'Audio.Experiment.SuperLong',
      prompt: 'Odd kind',
      created: 500,
    }),
  })
  insertImgn({
    id: 'imgn-mid',
    kind: 'image',
    prompt: 'Middle imgn image',
    model: 'gpt-image-2-6-sunburst',
    created: 2000,
    urls: JSON.stringify(['https://cdn.imgnai.com/a.png']),
    favorite: 1,
  })
  insertImgn({
    id: 'imgn-zero',
    kind: 'text',
    prompt: 'Zero created text',
    model: 'minimax-m4',
    created: 0,
    urls: '[]',
  })

  const result = parse<ListOk>(await listMediaTool({}))
  assert.equal(result.total, 5)
  assert.equal(result.truncated, false)
  assert.deepEqual(
    result.items.map((item) => item.id),
    ['local-new', 'imgn-mid', 'local-old', 'local-odd-kind', 'imgn-zero'],
  )

  const [newest, imgnMid, old, odd, zero] = result.items
  assert.equal(newest.source, 'local')
  assert.equal(newest.kind, 'video')
  assert.equal(newest.status, 'running')
  assert.equal(newest.created, 3000)
  assert.equal(newest.model, 'gpt-5-codex')
  assert.equal(newest.favorite, true)
  assert.equal('urls' in newest, false)
  assert.equal(newest.prompt.length, 160)
  assert.ok(newest.prompt.endsWith('…'))
  assert.ok(newest.prompt.startsWith('Alpha beta Alpha beta'))
  assert.ok(!newest.prompt.includes('\n') && !newest.prompt.includes('  '))

  assert.deepEqual(imgnMid, {
    source: 'imgn',
    id: 'imgn-mid',
    kind: 'image',
    prompt: 'Middle imgn image',
    created: 2000,
    model: 'gpt-image-2-6-sunburst',
    favorite: true,
    urls: ['https://cdn.imgnai.com/a.png'],
  })
  assert.equal('status' in imgnMid, false)

  assert.deepEqual(old, {
    source: 'local',
    id: 'local-old',
    kind: 'image',
    status: 'complete',
    prompt: 'Old local render',
    created: 1000,
    urls: ['/api/local-media/download/local-old', '/api/local-media/download/local-old?download=1'],
  })
  assert.equal(odd.kind, 'audio.experiment.sup')
  assert.equal(odd.kind.length, 20)
  assert.equal(zero.kind, 'text')
  assert.equal(zero.created, 0)
  assert.equal('favorite' in zero, false)
  assert.equal('urls' in zero, false)
})

test('kind filter separates image, music, video and text across both sources', async () => {
  clear()
  insertLocal({
    id: 'local-image',
    body: localBody({ id: 'local-image', kind: 'image', prompt: 'Local still', created: 400 }),
  })
  insertLocal({
    id: 'local-music',
    body: localBody({ id: 'local-music', kind: 'music', prompt: 'Local track', created: 300 }),
  })
  insertLocal({
    id: 'local-video',
    body: localBody({ id: 'local-video', kind: 'video', prompt: 'Local clip', created: 200 }),
  })
  insertImgn({
    id: 'imgn-image',
    kind: 'image',
    prompt: 'Gallery still',
    model: 'gpt-image-2-6-sunburst',
    created: 500,
    urls: '[]',
  })
  insertImgn({
    id: 'imgn-video',
    kind: 'video',
    prompt: 'Gallery clip',
    model: 'imgn-h3',
    created: 100,
    urls: '[]',
  })
  insertImgn({
    id: 'imgn-text',
    kind: 'text',
    prompt: 'Gallery text',
    model: 'minimax-m4',
    created: 600,
    urls: '[]',
  })

  const all = parse<ListOk>(await listMediaTool({ kind: 'any' }))
  assert.equal(all.total, 6)
  assert.equal(all.items.length, 6)

  const images = parse<ListOk>(await listMediaTool({ kind: 'image' }))
  assert.equal(images.total, 2)
  assert.equal(images.truncated, false)
  assert.deepEqual(
    images.items.map((item) => item.id),
    ['imgn-image', 'local-image'],
  )
  assert.ok(images.items.every((item) => item.kind === 'image'))

  const music = parse<ListOk>(await listMediaTool({ kind: 'music' }))
  assert.equal(music.total, 1)
  assert.deepEqual(
    music.items.map((item) => [item.source, item.id]),
    [['local', 'local-music']],
  )

  const text = parse<ListOk>(await listMediaTool({ kind: 'text' }))
  assert.equal(text.total, 1)
  assert.deepEqual(
    text.items.map((item) => [item.source, item.id]),
    [['imgn', 'imgn-text']],
  )

  const videos = parse<ListOk>(await listMediaTool({ kind: 'video' }))
  assert.equal(videos.total, 2)
  assert.deepEqual(
    videos.items.map((item) => item.id),
    ['local-video', 'imgn-video'],
  )

  const limitedImages = parse<ListOk>(await listMediaTool({ kind: 'image', limit: 1 }))
  assert.equal(limitedImages.total, 2)
  assert.equal(limitedImages.items.length, 1)
  assert.equal(limitedImages.truncated, true)
  assert.equal(limitedImages.items[0].id, 'imgn-image')
})

test('query filter trims and matches prompts and model names case-insensitively', async () => {
  clear()
  insertLocal({
    id: 'local-forest',
    body: localBody({
      id: 'local-forest',
      kind: 'image',
      prompt: 'A Quiet FOREST at dawn',
      created: 100,
    }),
  })
  insertLocal({
    id: 'local-hosted',
    body: localBody({
      id: 'local-hosted',
      kind: 'image',
      prompt: 'Hosted still life',
      codexModel: 'gpt-5-codex',
      created: 200,
    }),
  })
  insertImgn({
    id: 'imgn-city',
    kind: 'image',
    prompt: 'City skyline',
    model: 'gpt-image-2-6-sunburst',
    created: 300,
    urls: '[]',
  })
  insertImgn({
    id: 'imgn-poem',
    kind: 'text',
    prompt: 'Write a poem',
    model: 'minimax-m4',
    created: 400,
    urls: '[]',
  })

  const forest = parse<ListOk>(await listMediaTool({ query: '  fOrEsT  ' }))
  assert.equal(forest.total, 1)
  assert.deepEqual(
    forest.items.map((item) => item.id),
    ['local-forest'],
  )
  assert.equal(forest.truncated, false)

  const model = parse<ListOk>(await listMediaTool({ query: 'SUNBURST' }))
  assert.equal(model.total, 1)
  assert.deepEqual(
    model.items.map((item) => item.id),
    ['imgn-city'],
  )

  const localModel = parse<ListOk>(await listMediaTool({ query: 'CODEX' }))
  assert.equal(localModel.total, 1)
  assert.equal(localModel.items[0].id, 'local-hosted')
  assert.equal(localModel.items[0].model, 'gpt-5-codex')

  const combined = parse<ListOk>(await listMediaTool({ kind: 'image', query: 'GPT' }))
  assert.equal(combined.total, 2)
  assert.deepEqual(
    combined.items.map((item) => item.id),
    ['imgn-city', 'local-hosted'],
  )

  const combinedLimit = parse<ListOk>(await listMediaTool({ kind: 'image', query: 'gpt', limit: 1 }))
  assert.equal(combinedLimit.total, 2)
  assert.equal(combinedLimit.items.length, 1)
  assert.equal(combinedLimit.truncated, true)

  const excludedKind = parse<ListOk>(await listMediaTool({ kind: 'image', query: 'poem' }))
  assert.deepEqual(excludedKind, { items: [], total: 0, truncated: false })

  const blank = parse<ListOk>(await listMediaTool({ query: '   ' }))
  assert.equal(blank.total, 4)
  assert.equal(blank.items.length, 4)

  const missing = parse<ListOk>(await listMediaTool({ query: 'no-such-media' }))
  assert.deepEqual(missing, { items: [], total: 0, truncated: false })
})

test('limit defaults to 10 and clamps to 1..30 with truncated flag', async () => {
  clear()
  db.exec('BEGIN')
  try {
    for (let i = 0; i < 35; i++) {
      insertImgn({
        id: `bulk-${i}`,
        kind: 'image',
        prompt: `Bulk item ${i}`,
        model: 'gpt-image-2-6-sunburst',
        created: 1000 + i,
        urls: '[]',
      })
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }

  const defaults = parse<ListOk>(await listMediaTool({}))
  assert.equal(defaults.items.length, 10)
  assert.equal(defaults.total, 35)
  assert.equal(defaults.truncated, true)
  assert.equal(defaults.items[0].id, 'bulk-34')
  assert.equal(defaults.items[9].id, 'bulk-25')

  const two = parse<ListOk>(await listMediaTool({ limit: 2 }))
  assert.equal(two.items.length, 2)
  assert.equal(two.total, 35)
  assert.equal(two.truncated, true)
  assert.deepEqual(
    two.items.map((item) => item.id),
    ['bulk-34', 'bulk-33'],
  )

  for (const limit of [0, -7]) {
    const clampedLow = parse<ListOk>(await listMediaTool({ limit }))
    assert.equal(clampedLow.items.length, 1, 'limit ' + limit + ' should clamp to 1')
    assert.equal(clampedLow.items[0].id, 'bulk-34')
    assert.equal(clampedLow.total, 35)
    assert.equal(clampedLow.truncated, true)
  }

  for (const limit of [31, 100]) {
    const clampedHigh = parse<ListOk>(await listMediaTool({ limit }))
    assert.equal(clampedHigh.items.length, 30, 'limit ' + limit + ' should clamp to 30')
    assert.equal(clampedHigh.total, 35)
    assert.equal(clampedHigh.truncated, true)
    assert.equal(clampedHigh.items[0].id, 'bulk-34')
    assert.equal(clampedHigh.items[29].id, 'bulk-5')
  }

  const narrow = parse<ListOk>(await listMediaTool({ query: 'Bulk item 3', limit: 30 }))
  assert.equal(narrow.total, 6)
  assert.equal(narrow.items.length, 6)
  assert.equal(narrow.truncated, false)
  assert.deepEqual(
    narrow.items.map((item) => item.id),
    ['bulk-34', 'bulk-33', 'bulk-32', 'bulk-31', 'bulk-30', 'bulk-3'],
  )

  for (const limit of [1.5, '5', null, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.deepEqual(parse<ListError>(await listMediaTool({ limit })), {
      error: 'Invalid arguments.',
    })
  }
})

test('urls keep only safe relative or http(s) links and cap count and length', async () => {
  clear()
  insertImgn({
    id: 'imgn-urls',
    kind: 'image',
    prompt: 'Mixed urls',
    model: 'gpt-image-2-6-sunburst',
    created: 2000,
    urls: JSON.stringify([
      'https://cdn.imgnai.com/one.png',
      'C:\\x.png',
      'http://cdn.imgnai.com/two.png',
      'C:/x.png',
      '/api/imgn/gallery/imgn-urls/media/0',
      'file:///C:/x.png',
      '\\\\server\\share\\x.png',
      '//server/share/x.png',
      'relative/path.png',
      'ftp://cdn.imgnai.com/three.png',
      42,
      null,
      'https://cdn.imgnai.com/' + 'a'.repeat(300),
      'https://cdn.imgnai.com/three.png',
      'https://cdn.imgnai.com/four.png',
      'https://cdn.imgnai.com/five.png',
    ]),
  })
  insertLocal({
    id: 'local-urls',
    body: localBody({
      id: 'local-urls',
      kind: 'video',
      prompt: 'Local mixed urls',
      created: 1500,
      urls: ['C:\\local\\x.mp4', 'https://cdn.example.com/clip.mp4', '/api/local-media/download/local-urls'],
      result: {
        id: 'local-urls',
        kind: 'video',
        url: '/api/local-media/download/local-urls?view=phone',
        download: '/api/local-media/download/local-urls?download=1',
        mime: 'video/mp4',
        bytes: 5,
      },
    }),
  })
  insertLocal({
    id: 'local-unsafe',
    body: localBody({
      id: 'local-unsafe',
      kind: 'image',
      prompt: 'Only unsafe urls',
      created: 1200,
      urls: ['C:\\x.png', '\\\\server\\share\\x.png', 'relative.png'],
      result: {
        id: 'local-unsafe',
        kind: 'image',
        url: 'C:\\x.png',
        download: 'D:/y.png',
        mime: 'image/png',
        bytes: 1,
      },
    }),
  })
  insertImgn({
    id: 'imgn-bad-urls',
    kind: 'image',
    prompt: 'Broken urls',
    model: 'gpt-image-2-6-sunburst',
    created: 1100,
    urls: '{not json',
  })
  insertImgn({
    id: 'imgn-obj-urls',
    kind: 'text',
    prompt: 'Object urls',
    model: 'minimax-m4',
    created: 1050,
    urls: '{"url":"https://cdn.imgnai.com/x.png"}',
  })

  const result = parse<ListOk>(await listMediaTool({}))
  assert.equal(result.total, 5)
  assert.equal(result.truncated, false)
  const byId = new Map(result.items.map((item) => [item.id, item]))

  assert.deepEqual(byId.get('imgn-urls')?.urls, [
    'https://cdn.imgnai.com/one.png',
    'http://cdn.imgnai.com/two.png',
    '/api/imgn/gallery/imgn-urls/media/0',
    'https://cdn.imgnai.com/three.png',
  ])
  assert.deepEqual(byId.get('local-urls')?.urls, [
    'https://cdn.example.com/clip.mp4',
    '/api/local-media/download/local-urls',
    '/api/local-media/download/local-urls?view=phone',
    '/api/local-media/download/local-urls?download=1',
  ])

  const unsafe = byId.get('local-unsafe')
  assert.ok(unsafe)
  assert.equal('urls' in unsafe, false)
  const badUrls = byId.get('imgn-bad-urls')
  assert.ok(badUrls)
  assert.equal('urls' in badUrls, false)
  const objUrls = byId.get('imgn-obj-urls')
  assert.ok(objUrls)
  assert.equal('urls' in objUrls, false)
  const allUrls = result.items.flatMap((item) => item.urls ?? [])
  assert.ok(allUrls.every((url) => !url.includes('\\') && !/^[A-Za-z]:/.test(url)))
  for (const item of result.items) {
    if (item.urls) {
      assert.ok(item.urls.length <= 4)
      assert.ok(item.urls.every((url) => url.length <= 300))
    }
  }
})

test('malformed local bodies are skipped and status falls back from row to body', async () => {
  clear()
  for (const body of ['{broken', 'null', '[]', '"text"', '42']) {
    insertLocal({ id: 'bad-' + body, body })
  }
  db.prepare('INSERT INTO local_media_jobs(id,status,body) VALUES(?,?,?)').run(
    'local-null-body',
    'deleted',
    null,
  )
  insertLocal({
    id: 'local-row-status',
    status: 'failed',
    body: localBody({
      id: 'local-row-status',
      kind: 'image',
      prompt: 'Row status wins',
      created: 200,
      status: 'running',
    }),
  })
  insertLocal({
    id: 'local-body-status',
    status: '',
    body: localBody({
      id: 'local-body-status',
      kind: 'music',
      prompt: 'Body status fallback',
      created: 100,
      status: 'complete',
    }),
  })

  const result = parse<ListOk>(await listMediaTool({}))
  assert.equal(result.total, 2)
  assert.equal(result.truncated, false)
  assert.deepEqual(
    result.items.map((item) => [item.id, item.status]),
    [
      ['local-row-status', 'failed'],
      ['local-body-status', 'complete'],
    ],
  )
  assert.equal('error' in result, false)
})

test('invalid arguments return the Invalid arguments error without throwing', async () => {
  clear()
  const invalid: unknown[] = [
    undefined,
    null,
    'image',
    42,
    [],
    { kind: 'audio' },
    { kind: 'IMAGE' },
    { kind: 1 },
    { kind: null },
    { query: 5 },
    { query: null },
    { query: 'x'.repeat(201) },
    { limit: '5' },
    { limit: null },
    { kind: 'image', extra: 'nope' },
    { extra: true },
  ]
  for (const args of invalid) {
    const raw = await listMediaTool(args)
    assert.deepEqual(
      parse<ListError>(raw),
      { error: 'Invalid arguments.' },
      String(JSON.stringify(args) ?? args),
    )
  }
  assert.equal(await listMediaTool(null), '{"error":"Invalid arguments."}')
  assert.deepEqual(parse<ListOk>(await listMediaTool({ query: 'x'.repeat(200) })), {
    items: [],
    total: 0,
    truncated: false,
  })
  assert.deepEqual(parse<ListOk>(await listMediaTool({ limit: 0 })), {
    items: [],
    total: 0,
    truncated: false,
  })
})

test('unexpected storage errors return a sanitized error message', async () => {
  clear()
  db.exec('DROP TABLE local_media_jobs')
  db.exec('CREATE TABLE local_media_jobs(x TEXT)')
  try {
    const raw = await listMediaTool({})
    assert.deepEqual(parse<ListError>(raw), { error: 'The media library could not be read.' })
  } finally {
    db.exec('DROP TABLE local_media_jobs')
    db.exec(LOCAL_TABLE)
  }
})
