import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import express from 'express'
import { mountWork } from './work'
import { mountChat } from './chat'
import { mountActivity } from './activity'
import { mountTeam } from './team'
import { mountImgn } from './imgn'
import { mountControl } from './control'
import { mountSpeech } from './localSpeech'
import { mountLocalMedia } from './localMedia'
import { z } from 'zod'
import { devices, active, availableBudget, issues, canReplay, type ModelPulse } from '../shared'
import { ecosystem, validateSource } from './isolation'
import { isLocalOnly, mountProviders } from './providers'
import { mountFortytwo } from './fortytwoSettings'
import { modelReady, chatCatalog, CATALOG, EFFORTS, MODELS } from './model'
import { pinOrigin } from './engineNet'
import { enqueue, cancel, evidenceDir, liveRun } from './jobs'
import { report } from './report'
import * as db from './store'
import { validateRepository } from './repoSource'
import { previewRepo } from './repoAudit'
import { mountPortfolio, activePortfolio } from './portfolio'
import { configuredSearchProvider } from './webSearch'

const path = join(db.data, 'access.txt')
if (!existsSync(path)) writeFileSync(path, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 })
const password = readFileSync(path, 'utf8').trim()
const session = randomBytes(32).toString('hex')
export const pass = db.issueTicket
export const project = z.object({
  id: z.string().uuid().optional(),
  allowEmpty: z.boolean().optional(),
  kind: z.enum(['browser', 'repository']).optional(),
  browserBuild: z.string().trim().max(2048).optional(),
  name: z.string().trim().min(1).max(80),
  target: z.string().trim().min(1).max(2048),
  adapter: z.enum(['foundation', 'web', 'game']),
  goals: z.string().max(500),
  environment: z.string().trim().min(1).max(70),
  authorized: z.literal(true),
})
const plan = z.object({
  prove: z.boolean().optional(),
  project: z.uuid(),
  goal: z.string().trim().optional(),
  comprehensive: z.boolean().optional(),
  focus: z
    .object({ run: z.uuid(), type: z.enum(['source', 'browser']), index: z.number().int().nonnegative() })
    .optional(),
  repoHash: z.string().max(128).optional(),
  repoTasks: z
    .array(z.enum(['npm:test', 'npm:build', 'npm:lint', 'npm:typecheck', 'python:unittest', 'go:test']))
    .max(6)
    .optional(),
  runUnits: z.boolean().optional(),
  browserChecks: z.boolean().optional(),
  scope: z.array(z.string().min(1).max(512)).max(16).optional(),
  devices: z.array(z.enum(devices)).min(1).max(3),
  repeats: z.number().int().min(1).max(5),
  models: z.array(z.enum(MODELS)).max(MODELS.length),
  effort: z.enum(EFFORTS),
  source: z.boolean(),
  vision: z.boolean(),
  optimize: z.boolean(),
})
const settings = z.object({
  budget: z.number().min(0).max(1000).nullable(),
  perRun: z.number().min(0).max(100).nullable(),
  timeout: z.number().int().min(10).max(180),
  maxRequests: z.number().int().min(25).max(1000),
  maxMB: z.number().int().min(10).max(2048),
})
export function createApp() {
  const app = express()
  const workspaceId = db.workspaceId()
  app.disable('x-powered-by')
  app.use((req, res, next) => {
    const origin = 'http://127.0.0.1:' + req.socket.localPort
    res.set({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Content-Security-Policy':
        "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; frame-src http://127.0.0.1:*; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://imgnai.com https://*.imgnai.com; media-src 'self' blob: https://imgnai.com https://*.imgnai.com; form-action 'self'",
    })
    if (
      'http://' + req.headers.host !== origin ||
      (req.headers.origin && req.headers.origin !== origin) ||
      (req.method !== 'GET' &&
        !(
          req.method === 'HEAD' &&
          (/^\/api\/local-media\/download\/[a-f0-9-]+$/.test(req.path) ||
            /^\/assets\/(?:af_heart|am_michael|bf_emma)-[a-zA-Z0-9_-]{8}\.mp3$/.test(req.path))
        ) &&
        (!req.is('application/json') || req.headers.origin !== origin))
    )
      return res.sendStatus(403)
    next()
  })
  const json = express.json({ limit: '2mb' })
  app.use((req, res, next) => (/^\/api\/(chat|imgn)\//.test(req.path) ? next() : json(req, res, next)))
  app.get('/health', (_, res) => res.json({ service: 'LaserLab' }))
  app.post('/session', (req, res) => {
    const key = Buffer.from(typeof req.body?.key === 'string' ? req.body.key : '')
    if (key.length !== 64) return res.sendStatus(401)
    if (!timingSafeEqual(key, Buffer.from(password)) && !db.useTicket(key.toString()))
      return res.sendStatus(401)
    res.cookie('llNext', session, { httpOnly: true, sameSite: 'strict', path: '/api' }).json({ ok: true })
  })
  app.get('/share/:token', async (req, res) => {
    const r = db.linked(req.params.token)
    if (!r) return res.status(404).send('This private summary has expired or was revoked.')
    res.set(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; sandbox",
    )
    res.send(await report(r, evidenceDir(r.id), true))
  })
  app.use('/api', (req, res, next) => {
    if (!req.headers.cookie?.split(/; */).includes('llNext=' + session))
      return res.status(401).json({ error: 'Unlock your local workspace.' })
    next()
  })
  mountFortytwo(app)
  app.get('/api/state', (_, res) =>
    res.json({
      workspaceId,
      projects: db.projects(),
      history: db.history(),
      settings: db.settings(),
      studio: db.studioConfig(),
      webSearch: configuredSearchProvider()?.provider ?? null,
      ready: modelReady(),
      voicePrompts: true,
      codexModels: true,
      codexImages: true,
      withdrawSteering: true,
      liveSteering: true,
      playtesting: true,
      batch: activePortfolio(),
      ...db.spending(),
      catalog: CATALOG,
      chatCatalog: chatCatalog(),
      localOnly: isLocalOnly(),
      efforts: EFFORTS,
      ecosystem:
        process.env.LASERLAB_TEST === '1' || ecosystem.some((p) => existsSync(p.path)) ? ecosystem : [],
    }),
  )
  app.post('/api/sample', async (_, res) => {
    const target = await validateSource(resolve('tests/fixtures/signal'))
    const p = db.projects().find((p) => p.target === target && p.kind !== 'repository') ?? {
      id: randomUUID(),
      name: 'Signal',
      adapter: 'web' as const,
      target,
      goals: 'Check the sample player for accessibility issues.',
      environment: 'Local example',
    }
    db.saveProject(p)
    const id = enqueue(p, {
      devices: ['desktop'],
      repeats: 1,
      models: [],
      effort: 'medium',
      source: false,
      vision: false,
      optimize: false,
    })
    res.json({ project: p.id, id })
  })
  mountProviders(app, db)
  mountChat(app)
  mountActivity(app)
  mountTeam(app)
  mountImgn(app)
  mountControl(app)
  mountLocalMedia(app)
  mountSpeech(app)
  mountWork(app)
  mountPortfolio(app)
  app.get('/api/events', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', Connection: 'keep-alive' })
    res.flushHeaders()
    const update = () => {
      res.write('data: update\n\n')
    }
    db.stream.on('update', update)
    const pulse = (data: ModelPulse) => {
      if (!res.writableNeedDrain) res.write('event: pulse\ndata: ' + JSON.stringify(data) + '\n\n')
    }
    db.stream.on('pulse', pulse)
    update()
    const timer = setInterval(() => res.write(': online\n\n'), 20000)
    req.on('close', () => {
      db.stream.off('update', update)
      db.stream.off('pulse', pulse)
      clearInterval(timer)
    })
  })
  app.post('/api/project', async (req, res) => {
    const { authorized, allowEmpty, ...p } = project.parse(req.body)
    try {
      if (p.kind === 'repository') {
        p.target = await validateRepository(p.target, allowEmpty)
        if (p.browserBuild) p.browserBuild = await validateSource(p.browserBuild)
      } else {
        delete p.browserBuild
        if (/^https:\/\//i.test(p.target)) p.target = (await pinOrigin(p.target, false)).url.href
        else p.target = await validateSource(p.target)
      }
    } catch (e) {
      return res.status(400).json({
        error: e instanceof Error && !('code' in e) ? e.message : 'Choose a valid, reachable project.',
      })
    }
    const id = p.id ?? randomUUID()
    db.saveProject({ ...p, id })
    res.json({ id })
  })
  app.get('/api/repository/:id', async (req, res) => {
    const p = db.projects().find((row) => row.id === req.params.id)
    if (p?.kind !== 'repository') return res.sendStatus(404)
    const controller = new AbortController()
    res.once('close', () => controller.abort())
    try {
      res.json(await previewRepo(p.target, controller.signal, db.settings().maxMB))
    } catch {
      res.status(400).json({
        error: 'Could not inspect this folder. Check the project root, file permissions and size limit.',
      })
    }
  })
  app.post('/api/settings', (req, res) => {
    const limits = settings.parse(req.body)
    if (req.body.revision !== db.settings().revision)
      return res.status(409).json({ error: 'Limits changed on another device. Reload limits before saving.' })
    res.json({ ok: true, settings: db.configure(limits) })
  })
  app.post('/api/run', (req, res) => {
    const { project, ...config } = plan.parse(req.body)
    const p = db.projects().find((row) => row.id === project)
    if (!p) return res.sendStatus(404)
    if (config.focus) {
      const prior = db.read(config.focus.run)
      if (
        !prior ||
        active(prior) ||
        prior.project.id !== p.id ||
        prior.project.target !== p.target ||
        !(config.focus.type === 'source' ? prior.repository?.findings : issues(prior.baseline))?.[
          config.focus.index
        ]
      )
        return res.status(400).json({ error: 'Select an existing finding for this project.' })
      if (config.prove) {
        const browser = config.focus.type === 'browser'
        if (
          prior.status !== 'completed' ||
          prior.hash !== config.repoHash ||
          (browser &&
            (p.browserBuild !== prior.project.browserBuild ||
              p.adapter !== prior.project.adapter ||
              !canReplay(p, issues(prior.baseline)[config.focus.index])))
        )
          return res
            .status(400)
            .json({ error: 'Review the current source and browser build in a new audit first.' })
      }
    }
    if (
      config.prove &&
      (p.kind !== 'repository' ||
        !config.focus ||
        !config.optimize ||
        !config.source ||
        config.models.length !== 1 ||
        config.models[0] !== MODELS[0] ||
        config.comprehensive ||
        config.vision ||
        (config.focus.type === 'browser' &&
          (!config.browserChecks ||
            config.repeats !== 1 ||
            config.devices.length !== devices.length ||
            !devices.every((d) => config.devices.includes(d)))) ||
        (config.focus.type === 'source' && config.browserChecks))
    )
      return res.status(400).json({
        error: 'Choose a measured finding and enable Laser Blue, source inspection and isolated testing.',
      })
    if (p.kind === 'repository') {
      if (!config.repoHash || !config.goal || (config.browserChecks && !p.browserBuild))
        return res.status(400).json({ error: 'Review the repository and the goal before starting.' })
      config.comprehensive = !!config.comprehensive && config.models.length > 0
      config.vision = config.vision && !!config.browserChecks && config.comprehensive
      config.repoTasks = [...new Set(config.repoTasks ?? [])]
    } else if (
      config.comprehensive ||
      config.repoHash ||
      config.repoTasks ||
      config.scope ||
      config.browserChecks ||
      config.runUnits
    ) {
      return res.status(400).json({ error: 'Select a repository project first.' })
    }
    config.devices = [...new Set(config.devices)]
    config.models = [...new Set(config.models)]
    if (config.models.length) {
      const { spent, reserved } = db.spending()
      if (
        !config.models.includes(MODELS[0]) ||
        !modelReady() ||
        availableBudget(db.settings(), spent, reserved) <= 0
      )
        return res
          .status(400)
          .json({ error: 'Check the server key and available budget, then include Laser Blue.' })
    }
    if (!config.models.length) {
      config.source = false
      config.vision = false
    }
    if (p.target.startsWith('https://')) {
      config.source = false
      config.optimize = false
    }
    try {
      res.json({ id: enqueue(p, config) })
    } catch {
      res.status(429).json({ error: 'The queue is full.' })
    }
  })
  app.use('/api/runs/:id', (req, res, next) => {
    const run = db.read(req.params.id)
    if (!run) return res.sendStatus(404)
    res.locals.run = run
    next()
  })
  app.get('/api/runs/:id', (req, res) => res.json(liveRun(req.params.id) ?? res.locals.run))
  app.post('/api/runs/:id/verify', (req, res) => {
    const prior = db.read(req.params.id)!
    const project = db.projects().find((p) => p.id === prior.project.id)
    const proposal = prior.results.find((m) => m.model === req.body?.model)
    if (
      !project ||
      project.kind !== 'repository' ||
      project.target !== prior.project.target ||
      prior.status !== 'completed' ||
      prior.plan.optimize ||
      !prior.repository ||
      !proposal?.repoEdits?.length
    )
      return res.status(400).json({ error: 'Select a proposed edit from a completed repository audit.' })
    try {
      // Pin the original source fingerprint and the exact coordinated edits. No new inference.
      res.json({
        id: enqueue(project, {
          ...prior.plan,
          models: [],
          source: false,
          vision: false,
          browserChecks: false,
          optimize: true,
          verifyFrom: { run: prior.id, model: proposal.model },
        }),
      })
    } catch {
      res.status(429).json({ error: 'The queue is full.' })
    }
  })
  app.post('/api/runs/:id/cancel', (req, res) => {
    const status = cancel(req.params.id)
    const ok = status === 'cancelling' || status === 'cancelled'
    res
      .status(status === 'cancelling' ? 202 : ok ? 200 : 409)
      .json({ ok, status, ...(!ok && { error: 'Audit is already ' + status + '.' }) })
  })
  app.get('/api/runs/:id/evidence/:name', (req, res) => {
    const run = db.read(req.params.id)!
    const file = req.params.name
    if (
      !/^[a-z0-9_-]+\.(png|zip)$/.test(file) ||
      (file !== run.preview?.screenshot &&
        ![...run.baseline, ...run.proposals.flatMap((p) => p.samples)].some(
          (s) => s.trace === file || s.screenshot === file,
        ))
    )
      return res.sendStatus(404)
    if (file.endsWith('.zip')) res.attachment(file)
    res.sendFile(file, { root: evidenceDir(run.id) })
  })
  app.get('/api/runs/:id/report', async (req, res) => {
    const run = db.read(req.params.id)!
    res.set(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'; sandbox",
    )
    if (req.query.download) res.attachment('LaserLab-' + run.id.slice(0, 8) + '.html')
    res.type('html').send(await report(run, evidenceDir(run.id)))
  })
  app.post('/api/runs/:id/share', (req, res) => {
    const id = req.params.id
    if (req.body.revoke) {
      db.unlink(id)
      return res.json({})
    }
    res.json({ path: '/share/' + db.link(id) })
  })
  app.post('/api/runs/:id/review', (req, res) => {
    const run = db.read(req.params.id)!
    const { index, decision } = z
      .object({ index: z.number().int().nonnegative(), decision: z.enum(['accepted', 'rejected']) })
      .parse(req.body)
    const p = run.proposals[index]
    if (
      active(run) ||
      !p ||
      (decision === 'accepted' && (!p.verdict?.verified || (run.plan.prove && run.status !== 'completed')))
    )
      return res.status(409).json({ error: 'Only verified changes can be accepted after a run.' })
    p.decision = decision
    db.save(run)
    res.json({ ok: true })
  })
  app.get('/api/runs/:id/patch/:index', (req, res) => {
    const run = db.read(req.params.id)!
    const p = run.proposals[Number(req.params.index)]
    if (p?.decision !== 'accepted' || !p.diff) return res.sendStatus(404)
    res.attachment('LaserLab-' + run.id.slice(0, 8) + '.patch').send(p.diff)
  })
  app.use('/api', (_, res) => res.sendStatus(404))
  app.use(express.static(resolve('dist')))
  app.get('/lab', (_, res) => res.sendFile('index.html', { root: resolve('dist') }))
  app.use(((e, _req, res, next) => {
    if (res.headersSent) return next(e)
    const input = e instanceof z.ZodError
    res.status(input ? 400 : 500).json({
      error: input ? 'Check the form fields and limits.' : 'Request failed. Check local files and try again.',
    })
  }) as express.ErrorRequestHandler)
  return app
}
