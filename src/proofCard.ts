import { charges, labelRule, targetCounts, type Run } from '../shared'

// Export counts and fixed labels only. Never copy project strings, screenshots,
// diffs, filenames, model text or raw accessibility names into the artifact.
export async function downloadProof(run: Run, index: number) {
  const p = run.proposals[index]
  const before = targetCounts(run.baseline)
  const after = targetCounts(p.samples)
  if (
    !run.plan.prove ||
    run.status !== 'completed' ||
    run.proof?.type !== 'browser' ||
    !p.verdict?.verified ||
    !before.total ||
    before.passed === before.total ||
    before.total !== after.total ||
    after.passed !== after.total ||
    !run.plan.devices.every((d) => p.samples.some((s) => s.device === d && s.targets?.length))
  )
    throw Error('Incomplete verification')
  const gallery =
    run.project.adapter === 'foundation' &&
    run.proof.targets.includes('#scenePlay') &&
    run.proof.code === labelRule
  const heading = gallery
    ? 'Trailer labels fixed'
    : run.proof.code === labelRule
      ? 'Control labels fixed'
      : 'Browser fix verified'
  const logo = new Image()
  logo.src = '/mark.svg'
  await Promise.all([logo.decode(), document.fonts.load('600 48px Inter'), document.fonts.load('24px Plex')])
  const canvas = document.createElement('canvas')
  canvas.width = 1600
  canvas.height = 940
  const c = canvas.getContext('2d')!
  const white = '#f3f8ff',
    muted = '#a5b8ce',
    blue = '#70caff',
    mint = '#5fe3b5'
  const glow = c.createRadialGradient(1340, 0, 0, 1340, 0, 1120)
  glow.addColorStop(0, '#133d7d')
  glow.addColorStop(0.52, '#0a1b34')
  glow.addColorStop(1, '#080d16')
  c.fillStyle = glow
  c.fillRect(0, 0, 1600, 940)
  function text(
    value: string,
    x: number,
    y: number,
    size: number,
    color = white,
    weight = 550,
    mono = false,
    align: CanvasTextAlign = 'left',
  ) {
    c.textAlign = align
    c.fillStyle = color
    c.font = mono ? size + 'px Plex' : weight + ' ' + size + 'px Inter'
    c.fillText(value, x, y)
  }
  c.drawImage(logo, 86, 60, 64, 64)
  text('LaserLab', 165, 108, 44, white, 650)
  text('Fortytwo Laser Blue', 1510, 105, 35, white, 550, false, 'right')
  text(heading, 88, 257, 85, white, 650)
  text(
    gallery
      ? 'Foundation gallery   /   8 projects + Roblox   /   3 viewport sizes'
      : 'Measured in isolated Edge sessions across three viewport sizes',
    93,
    320,
    32,
    muted,
    450,
  )
  ;[run.baseline, p.samples].forEach((samples, i) => {
    const x = 90 + 730 * i
    const counts = targetCounts(samples)
    c.beginPath()
    c.roundRect(x, 390, 690, 380, 30)
    c.fillStyle = i ? '#0d2428' : '#101927'
    c.fill()
    c.lineWidth = 2
    c.strokeStyle = i ? '#255451' : '#22354d'
    c.stroke()
    text(i ? 'VERIFIED PATCH' : 'ORIGINAL', x + 44, 452, 25, i ? mint : blue, 400, true)
    text(counts.passed + ' / ' + counts.total, x + 42, 560, 90, i ? mint : white, 600)
    text('checks passed', x + 640, 554, 29, muted, 470, false, 'right')
    run.plan.devices.forEach((d, j) => {
      const targets = samples.filter((s) => s.device === d).flatMap((s) => s.targets ?? [])
      const y = 630 + j * 48
      text(d[0].toUpperCase() + d.slice(1), x + 44, y, 27, white, 500)
      const w = Math.min(34, 320 / targets.length)
      targets.forEach((t, k) => {
        c.fillStyle = t.passed ? mint : '#637690'
        c.beginPath()
        c.roundRect(x + 222 + k * w, y - 22, w * 0.79, 22, 4)
        c.fill()
      })
      text(
        targets.filter((t) => t.passed).length + '/' + targets.length,
        x + 640,
        y,
        25,
        i ? mint : muted,
        400,
        true,
        'right',
      )
    })
  })
  const { cost, reserved } = charges(run.results)
  const usage = run.results.reduce((n, r) => n + r.usage.input + r.usage.output, 0)
  const meta = [
    index + 1 + (index ? ' attempts' : ' attempt'),
    usage && usage.toLocaleString('en-US') + ' tokens',
    !reserved && cost > 0 && 'est. $' + cost.toFixed(4),
  ]
  text(meta.filter(Boolean).join('   /   '), 91, 866, 25, muted, 400, true)
  text('Isolated replay   /   No deployment', 1510, 866, 25, muted, 400, true, 'right')
  const link = document.createElement('a')
  link.href = canvas.toDataURL('image/png')
  link.download = 'LaserLab-verified.png'
  link.click()
}
