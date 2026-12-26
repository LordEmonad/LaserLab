import type { Page } from 'playwright'
import type { Device } from './engine.ts'

type Table = {
  state(): { phase: string; pull: number; flippers: { side: string; pressed: boolean }[] }
  balls(): { id: number; x: number; y: number }[]
}
type PinballWindow = Window & { __pb: Table }

// Use the game's existing public test interface only for observations. Inputs
// go through the browser, including real touch presses on the mobile controls.
export async function pinballReplay(page: Page, device: Device, replay: string[]) {
  const play = page.locator('button[data-a="play"]:visible')
  if (
    !(await play.count()) ||
    !(await page.evaluate(() => {
      const pb = (window as unknown as PinballWindow).__pb
      return typeof pb?.state === 'function' && typeof pb?.balls === 'function'
    }))
  )
    return null
  const touch = device !== 'desktop'
  replay.push(touch ? 'Pinball touch' : 'Pinball keyboard')
  const pressed = async (key: string, selector: string, hold: () => Promise<void>) => {
    if (!touch) {
      await page.keyboard.down(key)
      try {
        await hold()
      } finally {
        await page.keyboard.up(key)
      }
      return
    }
    const area = await page.locator(selector).boundingBox()
    if (!area) throw Error('Missing control')
    const cdp = await page.context().newCDPSession(page)
    try {
      const x = area.x + area.width / 2,
        y = area.y + area.height / 2
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
      try {
        await hold()
      } finally {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      }
    } finally {
      await cdp.detach()
    }
  }
  const options = { timeout: 5000 }
  const flip = (side: 'L' | 'R', key: string) => ({
    name: (side === 'L' ? 'Left' : 'Right') + ' flipper press and release',
    code: 'pinball-flipper-' + side.toLowerCase(),
    advice: 'Check that the matching flipper responds to both press and release.',
    run: async () => {
      const expectState = async (down: boolean) => {
        await page.waitForFunction(
          ({ side, down }) =>
            (window as unknown as PinballWindow).__pb
              .state()
              .flippers.some((f) => f.side === side && f.pressed === down),
          { side, down },
          options,
        )
      }
      await expectState(false)
      await pressed(key, '.ctl .half.' + side.toLowerCase(), async () => {
        await expectState(true)
        await page.waitForTimeout(130)
      })
      await expectState(false)
      replay.push((touch ? 'Touch ' + side : key.toUpperCase()) + ' · flipper responded')
      return true
    },
  })
  return [
    {
      name: 'Start a game',
      code: 'pinball-start',
      advice: 'Check the Play menu and the transition to the table.',
      run: async () => {
        if (touch) await play.tap()
        else await page.keyboard.press('Enter')
        replay.push(touch ? 'Tap Play' : 'Enter')
        await page.waitForFunction(
          () => {
            const pb = (window as unknown as PinballWindow).__pb
            return pb.state().phase === 'play' && pb.balls().length > 0
          },
          undefined,
          options,
        )
        return true
      },
    },
    {
      name: 'Plunger launches the ball',
      code: 'pinball-launch',
      advice: 'Check pull strength, release and ball movement along the shooter lane.',
      run: async () => {
        const ball = await page.evaluate(() => (window as unknown as PinballWindow).__pb.balls()[0])
        if (!ball) return false
        await pressed('Space', '.ctl .pull', async () => {
          await page.waitForFunction(
            () => (window as unknown as PinballWindow).__pb.state().pull > 0.6,
            undefined,
            options,
          )
        })
        await page.waitForFunction(
          ({ id, y }) =>
            (window as unknown as PinballWindow).__pb.balls().some((b) => b.id === id && b.y > y + 100),
          { id: ball.id, y: ball.y },
          options,
        )
        replay.push((touch ? 'Hold the plunger' : 'Hold Space') + ' · released and ball moved up the lane')
        return true
      },
    },
    flip('L', 'a'),
    flip('R', 'l'),
  ]
}
