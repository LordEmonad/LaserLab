import type { Page } from 'playwright'
import { pinballReplay } from './pinballReplay.ts'
import { gameJourney } from './gameJourneys.ts'
import type { Adapter, Device, Finding } from './engine.ts'

export type Check = { name: string; passed: boolean }
type Result = { checks: Check[]; replay: string[]; findings: Finding[] }
type Step = (
  label: string,
  code: string,
  recommendation: string,
  run: () => Promise<boolean>,
) => Promise<void>

// Adapters are trusted code, selected by the project owner. Page content and
// generated text cannot supply selectors, executable scripts or extra actions.
export async function runAdapter(
  page: Page,
  adapter: Adapter,
  device: Device,
  emit: (message: string) => void,
): Promise<Result> {
  const checks: Check[] = [],
    findings: Finding[] = [],
    replay: string[] = []
  const step: Step = async (name, code, recommendation, run) => {
    emit(name)
    let passed = false
    try {
      passed = !!(await run())
    } catch {
      if (page.isClosed()) throw new Error('Page closed during interaction.')
    }
    checks.push({ name, passed })
    if (!passed)
      findings.push({
        code: 'flow-' + code,
        severity: 'high',
        title: name + ' failed',
        detail: 'The scripted interaction failed or its expected state did not appear before the timeout.',
        recommendation,
      })
  }

  if (adapter === 'foundation') {
    await foundation(page, step, device)
  } else if (adapter === 'game') {
    await game(page, step, device, replay)
  } else {
    // Exercise browser focus traversal without activating any controls.
    await step(
      'Keyboard navigation',
      'keyboard',
      'Check keyboard focus order and inert containers.',
      async () => {
        const candidates = await page
          .locator('a[href]:visible, button:visible:enabled, input:visible:enabled, [tabindex="0"]:visible')
          .count()
        await page.keyboard.press('Tab')
        return candidates === 0 || (await page.evaluate(() => document.activeElement !== document.body))
      },
    )
    const closedSummary = page.locator('details:not([open]) > summary:visible').first()
    if (await closedSummary.count())
      await step(
        'Expand and collapse details',
        'disclosure',
        'Inspect summary click handlers and the open attribute.',
        async () => {
          // The closed-only selector no longer matches after the first click.
          // Retain the exact control so a sibling cannot satisfy the check.
          const summary = await closedSummary.elementHandle()
          try {
            for (const open of [true, false]) {
              await summary.click()
              const state = await page.waitForFunction(
                ({ control, open }) =>
                  control.isConnected &&
                  control.parentElement instanceof HTMLDetailsElement &&
                  control.parentElement.open === open,
                { control: summary, open },
                { timeout: 1500 },
              )
              await state.dispose()
            }
            return true
          } finally {
            await summary.dispose()
          }
        },
      )
  }
  return { checks, findings, replay }
}

async function foundation(page: Page, step: Step, device: Device) {
  if (device === 'mobile') {
    await step(
      'Mobile menu and Escape',
      'nav',
      'Check menu focus, nav visibility and hash links.',
      async () => {
        await page.tap('#menu')
        await page.tap('nav a[href="#live"]')
        await page.waitForURL('**/#live')
        await page.tap('#menu')
        await page.keyboard.press('Escape')
        return !(await page.isVisible('nav'))
      },
    )
  }
  await step(
    'Switch studio scene',
    'studio',
    'Check arrow-key handlers and gallery image visibility.',
    async () => {
      await page.click('.switches button:nth-child(2)')
      await page.keyboard.press('ArrowRight')
      await page.waitForSelector('.monitor img[alt*="stage"]:visible')
      return true
    },
  )
  await step('Motion preference', 'motion', 'Check the quiet mode toggle and motion listener.', async () => {
    const previous = await page.evaluate(() => document.documentElement.classList.contains('quiet'))
    await page.click('#motionPreference')
    return previous !== (await page.evaluate(() => document.documentElement.classList.contains('quiet')))
  })
  await step(
    'Trailer playback and seek',
    'watch',
    'Serve a decodable trailer with correct media type and byte ranges.',
    async () => {
      try {
        await page.click('#watchRoblox')
        await page.waitForFunction(
          () => {
            const v = document.querySelector<HTMLVideoElement>('#trailer[open] video')
            return !!v && v.videoWidth > 0 && v.currentTime > 0.1 && v.duration > 31
          },
          null,
          { timeout: 6000 },
        )
        await page.locator('#trailer video').evaluate((v: HTMLVideoElement) => {
          v.currentTime = 29.6
        })
        await page.waitForFunction(
          () => (document.querySelector<HTMLVideoElement>('#trailer video')?.currentTime ?? 0) > 30.06,
          null,
          { timeout: 6000 },
        )
        return true
      } finally {
        await page.keyboard.press('Escape')
      }
    },
  )
  await step(
    'Contact navigation and deck dialog',
    'deck',
    'Check the contact anchor and dialog open and close handlers.',
    async () => {
      await page.click('header .outline')
      await page.waitForURL(/#contact$/)
      await page.click('#requestDeck')
      await page.waitForSelector('#deck[open] #address')
      await page.keyboard.press('Escape')
      await page.waitForSelector('#deck[open]', { state: 'detached' })
      return true
    },
  )
}

type Action = [key: string, holdMs: number, restMs: number]
const plans: Record<string, Action[]> = {
  snake: [
    ['Enter', 40, 300],
    ['ArrowUp', 40, 180],
    ['ArrowRight', 40, 180],
    ['ArrowDown', 40, 180],
  ],
  pinball: [
    ['Enter', 60, 250],
    ['Space', 800, 400],
    ['a', 80, 150],
    ['l', 80, 150],
  ],
  rover: [
    ['w', 240, 120],
    ['Space', 60, 120],
    ['a', 100, 120],
    ['d', 100, 120],
  ],
  canvas: [
    ['Enter', 40, 100],
    ['ArrowRight', 120, 60],
    ['ArrowUp', 120, 60],
    ['Space', 80, 100],
  ],
}

async function game(page: Page, step: Step, device: Device, replay: string[]) {
  const title = await page.title()
  const journey = gameJourney(page, device, replay, title)
  if (journey) {
    const initial = page.viewportSize()
    try {
      for (const check of journey) await step(check.name, check.code, check.advice, check.run)
    } finally {
      if (initial && initial.width !== page.viewportSize()?.width && !page.isClosed()) {
        await page.setViewportSize(initial)
        replay.push('Restore the original viewport')
      }
    }
    return
  }
  const key = /Demo Snake/i.test(title)
    ? 'snake'
    : /Pinball/i.test(title)
      ? 'pinball'
      : /Rover Ops/i.test(title)
        ? 'rover'
        : 'canvas'
  const canvas = page.locator('canvas:visible').first()
  if (key === 'pinball' && /^Demo (?:Rover )?Pinball$/i.test(title)) {
    const controls = await pinballReplay(page, device, replay)
    if (controls) {
      for (const check of controls) await step(check.name, check.code, check.advice, check.run)
      return
    }
  }
  await step(
    'Canvas input replay',
    'replay',
    'Check game initialization and whether a playable canvas remains mounted.',
    async () => {
      await canvas.waitFor({ state: 'visible' })
      replay.push('Adapter: ' + key)
      if (device !== 'desktop') {
        await canvas.tap()
        replay.push('Tap canvas center')
      }
      for (const [button, hold, rest] of plans[key]) {
        await page.keyboard.press(button, { delay: hold })
        replay.push(button + ' · hold ' + hold + ' ms · wait ' + rest + ' ms')
        await page.waitForTimeout(rest)
      }
      return canvas.evaluate((c: HTMLCanvasElement) => c.width > 0 && c.height > 0 && c.isConnected)
    },
  )

  // Opt-in deterministic games can expose a checkpoint after these inputs.
  // A checkpoint is pure data, not a script, shell instruction or model prompt.
  const checkpoint = await page.evaluate(() => {
    const sentinel = document.querySelector('[data-laserlab-checkpoint]')
    return sentinel ? sentinel.getAttribute('data-laserlab-checkpoint') === 'pass' : null
  })
  if (checkpoint !== null)
    await step(
      'Game checkpoint',
      'checkpoint',
      'Inspect the expected post-input physics or collision state for this adapter.',
      async () => checkpoint,
    )
  else replay.push('Skipped game-state verification · no matching journey or checkpoint')
}
