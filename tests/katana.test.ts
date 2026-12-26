import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import type { Generate } from '../imgn'
import { balance, catalog, estimateCredits, generate, KatanaError, poll } from '../server/katana'

const auth = { key: 'fakeKey', secret: 'fakeSecret' }
const png =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aSzsAAAAASUVORK5CYII='
const models = {
  images: [
    {
      model_key: 'backend',
      public_model_name: 'still',
      display_name: 'Studio',
      supported_aspect_ratios: ['1:1', '16:9'],
      supports_reference_images: true,
      cost_credits: '4',
      cost_per_input_image: '2',
      modes: {
        hq: { mode_name: 'High', '2K': { is_default: true, cost_credits: '4' } },
        pro: { '4K': { cost_credits: '12' } },
      },
    },
    { model_key: 'edit', supported_aspect_ratios: ['1:1'], requires_image_input: true },
    {
      model_key: 'flat',
      supported_aspect_ratios: ['1:1'],
      cost_credits: '5',
      supports_uhd: true,
      supports_fast: true,
    },
    {
      model_key: 'split',
      supported_aspect_ratios: ['1:1'],
      cost_credits: '8',
      requires_image_input: true,
      prompt_style: 'layersplit',
      max_output_images: 40,
      cost_per_output_image: '6',
    },
  ],
  videos: [
    {
      public_model_name: 'imgn-h3',
      supported_aspects: ['16:9', '9:16'],
      supports_reference_images: true,
      supports_first_frame: true,
      maximum_reference_images: 8,
      modes: {
        'original/480p': {
          group_name: 'Original',
          mode_name: '480p',
          video_lengths_and_costs: {
            5: { cost_credits: '40' },
            10: { cost_credits: '80' },
            15: { cost_credits: '120' },
          },
        },
        'enhanced/768p': {
          group_name: 'Enhanced',
          mode_name: '768p+',
          extra_custom_rules: ['can_extend_video'],
          cost_per_ref_vid_s: '6',
          video_lengths_and_costs: {
            5: { cost_credits: '40' },
            10: { cost_credits: '80' },
            15: { cost_credits: '120' },
          },
        },
      },
    },
    {
      public_model_name: 'motion',
      supported_aspects: ['16:9'],
      supports_first_frame: true,
      minimum_time_s: 4,
      maximum_time_s: 7,
      modes: { 'hd/720p': { mode_name: 'HD', credit_cost_per_second: '5' } },
    },
    {
      model_key: 'film',
      supported_aspects: ['1:1'],
      supports_reference_images: true,
      video_lengths_and_costs: { 5: { cost_credits: '12' }, 10: { cost_credits: '24' } },
    },
    {
      model_key: 'v2v',
      supported_aspects: ['16:9'],
      custom_rules: ['video_required'],
      cost_per_ref_vid_s: '0',
      video_lengths_and_costs: { 5: { cost_credits: '12' } },
    },
  ],
  text: [
    {
      model_key: 'chat',
      supports_vision: true,
      supported_parameters: ['max_completion_tokens'],
      max_output_tokens: 2048,
      context_length: 128000,
      pricing: {
        prompt_usd_per_million_tokens: '1.000',
        completion_usd_per_million_tokens: '2.000',
        prompt_credits_per_million_tokens: '100',
        completion_credits_per_million_tokens: '200',
        pricing_tiers: [
          {
            prompt_credits_per_million_tokens: '500',
            cache_write_credits_per_million_tokens: '1000',
            completion_credits_per_million_tokens: '4000',
          },
        ],
      },
    },
  ],
}
const task: Generate = { kind: 'image', model: 'still', id: 'test', prompt: 'a lighthouse', paid: true }
const pending = { request_id: 'request-1', status: 'queued', poll_after_seconds: 4.1 }

function mock(t: TestContext, ...results: unknown[]) {
  const calls: { url: string; method: string; body?: Record<string, unknown> }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(init.redirect, 'error')
    const headers = new Headers(init.headers)
    if (url === 'https://kat.imgnai.com/v1/models') {
      assert.equal(headers.get('authorization'), null)
      return Response.json(models)
    }
    assert.equal(headers.get('authorization'), 'Bearer fakeKey:fakeSecret')
    calls.push({ url, method: init.method!, body: init.body ? JSON.parse(String(init.body)) : undefined })
    const v = results.shift()
    if (v instanceof Error) throw v
    if (!v) throw new Error('Unexpected operation')
    return v instanceof Response ? v : Response.json(v)
  })
  return calls
}
test('balance only accepts decimal credit values over an authenticated GET', async (t) => {
  const calls = mock(t, { credits: '5.125' }, { credits: 'some error' })
  assert.equal(await balance(auth), '5.125')
  assert.equal(calls[0].url, 'https://kat.imgnai.com/v1/me/balance')
  assert.equal(calls[0].method, 'GET')
  await assert.rejects(balance(auth), /valid balance/)
})
test('public Katana discovery maps canonical IDs, prices and safe option sets', async (t) => {
  const calls = mock(t)
  const list = await catalog()
  assert.equal(list.length, 9)
  assert.equal(list[0].id, 'still')
  assert.equal(list[0].name, 'Studio')
  assert.equal(list[1].requiresReference, true)
  const motion = list.find((m) => m.id === 'motion')!
  const edit = list.find((m) => m.id === 'v2v')!
  assert.deepEqual(motion.options?.find((x) => x.key === 'duration_seconds')?.choices, ['4', '5', '6', '7'])
  assert.equal(motion.price, 'From 20 credits')
  assert.equal(edit.videoReference, true)
  assert.equal(edit.requiresReference, true)
  assert.match(list.find((m) => m.id === 'chat')!.price!, /1M tokens/)
  assert.equal(calls.length, 0)
})
test('one image POST, wait hint, authenticated polling, original asset and safe preview fallback', async (t) => {
  const original = 'https://k.imgnai.com/a.png?sig=123'
  const fallback = 'https://wasmall.imgnai.com/b.png'
  const calls = mock(t, pending, {
    status: 'completed',
    request_id: 'request-1',
    responses: [
      {
        output_assets: [
          { original_data_url: original, url: fallback },
          { original_data_url: 'https://imgnai.com.example.org/o.png', url: fallback },
          { url: 'http://k.imgnai.com/c.png' },
          { url: 'https://login@k.imgnai.com/c.png' },
          { url: 'https://imgnai.com:8080/c.png' },
          { url: 'file:///etc/hosts' },
        ],
      },
    ],
  })
  const job = await generate(auth, { ...task, reference: png, options: { aspect_ratio: '16:9' } })
  assert.deepEqual(job, { status: 'pending', requestId: 'request-1', pollAfterSeconds: 5 })
  assert.deepEqual(calls[0], {
    url: 'https://kat.imgnai.com/v1/generation-requests?wait=false',
    method: 'POST',
    body: {
      requests: [
        {
          type: 'image',
          model: 'still',
          prompt: 'a lighthouse',
          aspect_ratio: '16:9',
          mode: 'hq',
          quality: '2K',
          output_format: 'png',
          image_urls: [png],
        },
      ],
    },
  })
  assert.deepEqual(await poll(auth, job.requestId!), {
    status: 'complete',
    requestId: 'request-1',
    urls: [original, fallback],
  })
  assert.equal(calls[1].method, 'GET')
  assert.equal(calls[1].url, 'https://kat.imgnai.com/v1/generation-requests/request-1')
})
test('video-to-video requires hosted video and honors session cancellation', async (t) => {
  const calls = mock(t, pending)
  const video = { ...task, kind: 'video' as const, model: 'v2v' }
  for (const reference of [
    'data:video/mp4;base64,AAAA',
    'https://other.invalid/a.mp4',
    'https://k.imgnai.com/a.png',
  ]) {
    await assert.rejects(generate(auth, { ...video, reference }), /HTTPS video/)
  }
  const reference = 'https://k.imgnai.com/source.mp4?sig=123'
  await assert.rejects(
    generate(auth, { ...video, reference }, () => false),
    /session ended/,
  )
  await generate(auth, { ...video, reference })
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].body?.requests, [
    {
      type: 'video',
      model: 'v2v',
      prompt: task.prompt,
      aspect_ratio: '16:9',
      duration_seconds: 5,
      video_image_data: { video_list: [reference] },
    },
  ])
})
test('video chooses a first frame or reference according to the model', async (t) => {
  const calls = mock(t, pending, pending)
  await generate(auth, {
    ...task,
    kind: 'video',
    model: 'motion',
    options: { duration_seconds: '7' },
    reference: png,
  })
  await generate(auth, { ...task, kind: 'video', model: 'film', reference: 'https://k.imgnai.com/a.png' })
  assert.deepEqual(calls[0].body?.requests, [
    {
      type: 'video',
      model: 'motion',
      prompt: task.prompt,
      aspect_ratio: '16:9',
      duration_seconds: 7,
      mode: 'hd/720p',
      video_image_data: { first_frame_image_url: png },
    },
  ])
  assert.deepEqual(calls[1].body?.requests, [
    {
      type: 'video',
      model: 'film',
      prompt: task.prompt,
      aspect_ratio: '1:1',
      duration_seconds: 5,
      video_image_data: { reference_image_urls: ['https://k.imgnai.com/a.png'] },
    },
  ])
})
test('multi-turn non-streaming chat supports both completion and polled text', async (t) => {
  const calls = mock(t, { choices: [{ message: { content: 'direct' } }] }, pending, {
    status: 'completed',
    responses: [
      { output_assets: [{ content: 'result', metadata: { usage: { imgnai: { credits_charged: '0.3' } } } }] },
    ],
  })
  const history: Generate['history'] = [
    { role: 'user', content: 'hello' },
    { role: 'assistant', content: 'hi' },
  ]
  const chat: Generate = { ...task, kind: 'text', model: 'chat', history }
  assert.deepEqual(await generate(auth, chat), { status: 'complete', text: 'direct' })
  assert.deepEqual(calls[0].body, {
    stream: false,
    model: 'chat',
    max_completion_tokens: 2048,
    messages: [...history, { role: 'user', content: task.prompt }],
  })
  assert.equal(calls[0].url, 'https://kat.imgnai.com/v1/chat/completions?wait=false')
  const result = await generate(auth, { ...chat, reference: png })
  assert.deepEqual(await poll(auth, result.requestId!), {
    requestId: 'request-1',
    status: 'complete',
    text: 'result',
    credits: 0.3,
  })
})
test('invalid selections, IDs and media never reach a paid endpoint', async (t) => {
  const calls = mock(t)
  const invalid: Partial<Generate>[] = [
    { model: 'backend' },
    { model: 'edit' },
    { prompt: ' ' },
    { reference: 'file:///image.png' },
    { reference: 'data:image/png;base64,bm90YW5pbWFnZQ==' },
    { reference: 'https://foreign.invalid/image.png' },
    { options: { quality: 'paid' } },
    { options: { prompt: 'other' } },
    { kind: 'video', model: 'motion', options: { duration_seconds: '45' } },
    { kind: 'video', model: 'v2v' },
  ]
  for (const input of invalid) await assert.rejects(generate(auth, { ...task, ...input }), KatanaError)
  await assert.rejects(poll(auth, '../models'), KatanaError)
  assert.equal(calls.length, 0)
})
test('ambiguous paid failures are never replayed and upstream errors stay private', async (t) => {
  const calls = mock(
    t,
    new Error('fakeSecret'),
    new Response('fakeSecret', { status: 401 }),
    { status: 'queued', responses: [{ status: 'rejected', error: { message: 'fakeSecret' } }] },
    { status: 'completed', request_id: 'different' },
  )
  await assert.rejects(
    generate(auth, task),
    (e: unknown) => e instanceof KatanaError && e.mayBeBilled && /may have accepted/.test(e.message),
  )
  assert.equal(calls.length, 1)
  await assert.rejects(
    generate(auth, task),
    (e: unknown) =>
      e instanceof KatanaError && e.status === 401 && !e.mayBeBilled && !e.message.includes(auth.secret),
  )
  const result = await generate(auth, task)
  assert.equal(result.status, 'failed')
  assert.equal(result.credits, 0)
  assert.doesNotMatch(JSON.stringify(result), /fakeSecret/)
  await assert.rejects(poll(auth, 'expected'), /different request/)
  assert.equal(calls.length, 4)
})
test('credit ceiling follows exact quality, reference surcharge and selected video duration', async (t) => {
  const calls = mock(t, pending, pending)
  const list = await catalog()
  const [image, motion, film] = ['still', 'motion', 'film'].map((id) => list.find((m) => m.id === id)!)
  const quality = image.options!.find((o) => o.key === 'quality')!.choices[1]
  const higher = { ...task, reference: png, options: { quality } }
  assert.equal(estimateCredits(image, task), 4)
  assert.equal(estimateCredits(image, higher), 14)
  assert.equal(estimateCredits(image, { ...higher, options: { quality: 'bogus' } }), undefined)
  const video: Generate = { ...task, kind: 'video', model: 'motion', options: { duration_seconds: '7' } }
  assert.equal(estimateCredits(motion, video), 35)
  assert.equal(estimateCredits(film, { ...video, model: 'film', options: { duration_seconds: '10' } }), 24)
  await assert.rejects(generate(auth, higher, undefined, 13.9), /credit limit/)
  await assert.rejects(generate(auth, video, undefined, 34.9), /credit limit/)
  await assert.rejects(generate(auth, higher, undefined, NaN), /credit limit/)
  await generate(auth, higher, undefined, 14)
  await generate(auth, video, undefined, 35)
  assert.equal(calls.length, 2)
})
test('flat image holds include enhanced multipliers and layer splitting reserves every possible output', async (t) => {
  const calls = mock(t, pending)
  const list = await catalog()
  const flat = list.find((m) => m.id === 'flat')!
  for (const [quality, credits] of [
    ['Standard', 5],
    ['Fast', 5],
    ['Enhanced', 10],
  ] as const) {
    assert.equal(estimateCredits(flat, { ...task, model: 'flat', options: { quality } }), credits)
  }
  const split = list.find((m) => m.id === 'split')!
  const edit = { ...task, model: 'split', reference: png }
  assert.equal(estimateCredits(split, edit), 248)
  await assert.rejects(generate(auth, edit, undefined, 247), /credit limit/)
  await generate(auth, edit, undefined, 248)
  assert.equal(calls.length, 1)
})
test('unknown prices block capped generation only', async (t) => {
  const calls = mock(t, pending)
  const edit = { ...task, model: 'edit', reference: png }
  assert.equal(estimateCredits((await catalog())[1], edit), undefined)
  await assert.rejects(generate(auth, edit, undefined, 500), /credit limit/)
  await generate(auth, edit)
  assert.equal(calls.length, 1)
})
test('capped text sends a context bound and accounts for all tiers, cache rates and the minimum hold', async (t) => {
  const calls = mock(t, pending, pending)
  const model = (await catalog()).find((m) => m.id === 'chat')!
  const input: Generate = { ...task, model: 'chat', kind: 'text' }
  assert.equal(estimateCredits(model, input), 12.3)
  assert.equal(
    estimateCredits(
      { ...model, maxTextCharge: { context: 100000, reply: 2048, inputRate: 8, outputRate: 0 } },
      input,
    ),
    10,
  )
  assert.equal(
    estimateCredits(model, { ...input, history: [{ role: 'user', content: 'a'.repeat(8000) }] }),
    20.5,
  )
  await assert.rejects(generate(auth, input, undefined, 12.2), /credit limit/)
  await generate(auth, input, undefined, 12.3)
  await generate(auth, input)
  assert.equal(calls[0].body?.max_context_tokens, 4096)
  assert.equal(calls[0].body?.max_completion_tokens, 2048)
  assert.equal(calls[1].body?.max_context_tokens, undefined)
})
test('polling reports final spend only and does not double-count repeated settlement metadata', async (t) => {
  mock(
    t,
    { ...pending, metadata: { credits_reserved: '14' } },
    {
      status: 'completed',
      metadata: { credits_spent: '4.5' },
      responses: [{ metadata: { credits_spent: '4.5' }, output_assets: [{ content: 'ready' }] }],
    },
  )
  const job = await generate(auth, task)
  assert.equal(job.credits, undefined)
  assert.equal((await poll(auth, job.requestId!)).credits, 4.5)
})

test('H3 defaults, exclusive first frame, ordered cast and conservative continuation pricing', async (t) => {
  const calls = mock(t, pending, pending, pending, pending)
  const model = (await catalog()).find((m) => m.id === 'imgn-h3')!
  const base: Generate = { ...task, kind: 'video', model: model.id }
  const hosted = 'https://cdn.imgnai.com/second.jpg?signature=fixture'
  const h3References = [
    { source: png, name: 'Nova', role: 'Front view' },
    { source: hosted, name: 'Nova', role: 'Side view' },
  ]
  const cast = { ...base, prompt: '@Image2 and @Image1 show Nova', h3References }
  const clip = 'https://cdn.imgnai.com/orbit.mp4?signature=fixture'
  const extension = { ...cast, h3Continuation: clip }
  assert.equal(estimateCredits(model, base), 120)
  assert.equal(estimateCredits(model, cast), 120)
  assert.equal(estimateCredits(model, extension), 132)
  const original = model.options?.find((o) => o.key === 'mode')?.choices[0]!
  assert.equal(estimateCredits(model, { ...extension, options: { mode: original } }), undefined)
  await assert.rejects(generate(auth, extension, undefined, 131), /credit limit/)
  for (const invalid of [
    { ...extension, options: { mode: original } },
    { ...cast, reference: png },
    { ...extension, reference: png },
    { ...cast, prompt: 'missing' },
    { ...cast, prompt: '@Image1 @Image0' },
    { ...cast, prompt: '@Image1 @image2' },
    { ...cast, prompt: '@Image1 @Image2 @Image12' },
    { ...base, prompt: '@Image1' },
    { ...cast, h3References: Array(9).fill(h3References[0]) },
    { ...base, h3Continuation: 'https://example.org/movie.mp4' },
    { ...base, options: { generate_audio: 'false' } },
    { ...base, prompt: 'x'.repeat(32001) },
    {
      ...cast,
      h3References: [h3References[0], { ...h3References[1], source: 'data:image/png;base64,dGVzdA==' }],
    },
    { ...cast, model: 'motion' },
  ])
    await assert.rejects(generate(auth, invalid), KatanaError)
  assert.equal(calls.length, 0)
  await generate(auth, base)
  await generate(auth, { ...base, reference: png })
  await generate(auth, cast)
  await generate(auth, extension, undefined, 132)
  const expected = {
    type: 'video',
    model: model.id,
    mode: 'enhanced/768p',
    duration_seconds: 15,
    aspect_ratio: '9:16',
    prompt: base.prompt,
  }
  assert.deepEqual(calls[0].body?.requests, [expected])
  assert.deepEqual(calls[1].body?.requests, [
    { ...expected, video_image_data: { first_frame_image_url: png } },
  ])
  assert.deepEqual(calls[2].body?.requests, [
    { ...expected, prompt: cast.prompt, video_image_data: { reference_image_urls: [png, hosted] } },
  ])
  assert.deepEqual(calls[3].body?.requests, [
    {
      ...expected,
      prompt: cast.prompt,
      use_video_extension_mode: true,
      video_image_data: { reference_image_urls: [png, hosted], video_list: [clip] },
    },
  ])
})

test('H3 accepts eight ordered cast references and rejects an oversized combined payload', async (t) => {
  const calls = mock(t, pending)
  const h3References = Array.from({ length: 8 }, (_, index) => ({
    source: png,
    name: 'Nova',
    role: 'View ' + (index + 1),
  }))
  const base: Generate = {
    ...task,
    kind: 'video',
    model: 'imgn-h3',
    h3References,
    prompt: h3References.map((_, i) => '@Image' + (i + 1)).join(' '),
  }
  const big = Buffer.alloc(1024 * 1024 + 1)
  Buffer.from(png.split(',')[1], 'base64').copy(big)
  const source = 'data:image/png;base64,' + big.toString('base64')
  await assert.rejects(
    generate(auth, { ...base, h3References: h3References.map((r) => ({ ...r, source })) }),
    /combined/,
  )
  assert.equal(calls.length, 0)
  await generate(auth, base)
  assert.equal(calls.length, 1)
})
