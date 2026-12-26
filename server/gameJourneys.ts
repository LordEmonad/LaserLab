import type { Page } from 'playwright'
import type { Device } from './engine.ts'

type JourneyStep = { name: string; code: string; advice: string; run: () => Promise<boolean> }
export function gameJourney(
  page: Page,
  device: Device,
  replay: string[],
  title: string,
): JourneyStep[] | null {
  const touch = device !== 'desktop'
  const steps: JourneyStep[] = []
  const add = (name: string, code: string, advice: string, run: () => Promise<void>) => {
    steps.push({
      name,
      code,
      advice,
      run: async () => {
        await run()
        replay.push(name + ' · observed')
        return true
      },
    })
  }
  // All selectors, expressions and keys are literal, trusted probes. Read
  // existing game observations without calling debug or simulation methods.
  async function observe(expression: string, timeout = 4500) {
    const state = await page.waitForFunction(expression, null, { timeout })
    await state.dispose()
  }
  async function key(button: string) {
    replay.push('Press ' + button)
    await page.keyboard.press(button, { delay: 45 })
  }
  async function activate(selector: string) {
    const control = page.locator(selector).first()
    replay.push((touch ? 'Tap ' : 'Click ') + selector)
    if (touch) await control.tap({ timeout: 5000 })
    else await control.click({ timeout: 5000 })
  }
  async function point(x: number, y: number) {
    const vp = page.viewportSize()!
    if (!(Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x < vp.width && y >= 0 && y < vp.height))
      throw Error('Control outside viewport')
    if (touch) await page.touchscreen.tap(x, y)
    else await page.mouse.click(x, y)
  }
  async function steer(g: 'night' | 'fall') {
    const x: number = await page.evaluate(
      g === 'night' ? 'window.__en.run.hero.x' : 'window.__gs.game.hero.x',
    )
    if (!Number.isFinite(x)) throw Error('No hero position')
    replay.push('Hold ArrowRight until the hero moves')
    await page.keyboard.down('ArrowRight')
    try {
      const state = await page.waitForFunction(
        ({ x, g }) => {
          const w = window as unknown as {
            __en: { run: { hero: { x: number } } }
            __gs: { game: { hero: { x: number } } }
          }
          return (g === 'night' ? w.__en.run.hero.x : w.__gs.game.hero.x) > x + 2
        },
        { x, g },
        { timeout: 2500 },
      )
      await state.dispose()
    } finally {
      await page.keyboard.up('ArrowRight')
    }
  }
  if (/^Demo (Snake|Fall)$/i.test(title)) {
    const snake = /snake/i.test(title)
    add(
      snake ? 'Start Night in Snake' : 'Start a Fall run',
      'arcade-start',
      'Check the first menu action and game initialization.',
      async () => {
        await observe(
          'window.__gs?.game?.state === "title" && window.__gs.game.stateT > .3 && window.__gs.game.hitRects?.length > 0',
        )
        if (touch) {
          const p = await page.evaluate<{ x: number; y: number }>(
            '(()=>{const b=window.__gs.game.hitRects[0],r=document.querySelector("#game").getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+(b.y+b.h/2)*r.width/360}})()',
          )
          replay.push('Tap first menu row')
          await point(p.x, p.y)
        } else await key('Space')
        await observe('window.__gs.game.state === "play"')
      },
    )
    if (snake)
      add(
        'Turn the snake and advance',
        'snake-turn',
        'Check keyboard turning and the simulation step.',
        async () => {
          const before = await page.evaluate<{ c: number; r: number; x: number }>(
            '({...window.__gs.run.snake.segs[0],x:window.__gs.run.snake.dir.x})',
          )
          const vertical = before.x !== 0
          await key(vertical ? 'ArrowUp' : 'ArrowRight')
          await page.waitForFunction(
            ({ vertical, c, r }) => {
              const snake = (
                window as unknown as {
                  __gs: {
                    run: { snake: { dir: { x: number; y: number }; segs: { c: number; r: number }[] } }
                  }
                }
              ).__gs.run.snake
              return vertical
                ? snake.dir.y === -1 && snake.segs[0].r !== r
                : snake.dir.x === 1 && snake.segs[0].c !== c
            },
            { vertical, c: before.c, r: before.r },
          )
        },
      )
    else
      add('Steer the falling character', 'fall-steer', 'Check horizontal movement after ArrowRight.', () =>
        steer('fall'),
      )
  } else if (/^Demo Night$/i.test(title)) {
    add(
      'Enter the graveyard',
      'night-start',
      'Check the title input and new-player start path.',
      async () => {
        await observe('window.__en?.game.state === "title" && window.__en.game.t > .45')
        if (touch) await activate('#game')
        else await key('Enter')
        await observe('window.__en.game.state === "play" && window.__en.run.active')
      },
    )
    add('Move the survivor right', 'night-steer', 'Check movement input and player coordinates.', () =>
      steer('night'),
    )
  } else if (/^Demo Skate$/i.test(title)) {
    const menu = async (level: boolean) => {
      const p = await page.evaluate((level: boolean) => {
        const w = window as unknown as {
          __ui: { buttons: { id: string; x: number; y: number; w: number; h: number }[] }
          __view: { left: number; top: number; scale: number }
        }
        const b = w.__ui.buttons.find((b) => (level ? b.id.startsWith('level:') : b.id === 'play'))!,
          v = w.__view
        return { x: v.left + (b.x + b.w / 2) * v.scale, y: v.top + (b.y + b.h / 2) * v.scale }
      }, level)
      replay.push(level ? 'Select the first available street' : 'Press Skate')
      await point(p.x, p.y)
    }
    add('Open the street selector', 'skate-select', 'Check the title button and level menu.', async () => {
      const viewport = page.viewportSize()
      if (touch && viewport && viewport.height > viewport.width) {
        await page.locator('#turn').waitFor({ state: 'visible' })
        replay.push('Observed rotation prompt · rotate to landscape for skating')
        await page.setViewportSize({ width: viewport.height, height: viewport.width })
        await page.locator('#turn').waitFor({ state: 'hidden' })
      }
      await observe('window.__ready && window.__ui?.buttons?.some(b=>b.id==="play")', 8000)
      await menu(false)
      await observe(
        'window.__game.G.state==="levels" && window.__ui.buttons.some(b=>b.id.startsWith("level:"))',
      )
    })
    add(
      'Start a street and pause',
      'skate-play',
      'Check song preparation, transition into play and pause handling.',
      async () => {
        await menu(true)
        await observe('window.__game.G.state==="play"', 16000)
        await key('p')
        await observe('window.__game.G.state==="pause"')
      },
    )
  } else if (/^Number Go Up$/i.test(title)) {
    add(
      'Begin a Diamond Hands climb',
      'climb-start',
      'Check the model loader and Diamond Hands button.',
      async () => {
        await observe('window.__game?.emo && !document.getElementById("loading")', 14000)
        if (await page.locator('#rotate-ok').isVisible()) await activate('#rotate-ok')
        await activate('#title-menu button.primary')
        await activate('button[data-mode="diamond"]')
        await observe('window.__game.state === "play" && window.__game.run?.mode === "diamond"')
      },
    )
    add(
      'Jump from the starting platform',
      'climb-jump',
      'Check jump bindings and the player jump counter.',
      async () => {
        if (touch) await activate('#t-jump')
        else await key('Space')
        await observe('window.__game.player.jumps > 0')
      },
    )
  } else if (/^Number Go Down$/i.test(title)) {
    add('Enter slingshot aiming mode', 'sling-aim', 'Check 3D startup and Play action.', async () => {
      await observe('window.__game?.state==="title"', 14000)
      await key('Space')
      await observe('window.__game.state==="aim"')
    })
    add(
      'Release the sling and gain speed',
      'sling-launch',
      'Check pointer capture, release and physics integration.',
      async () => {
        const { width, height } = page.viewportSize()!
        const x = width * 0.5
        replay.push('Drag the slingshot from 36% to 78% screen height')
        await page.mouse.move(x, height * 0.36)
        await page.mouse.down()
        try {
          await page.mouse.move(x, height * 0.78, { steps: 4 })
        } finally {
          await page.mouse.up()
        }
        await observe('window.__game.state==="run" && window.__game.runT>0 && window.__game.speed>0')
      },
    )
  } else if (/^DEMO CRUSH(?: |$)/i.test(title)) {
    add(
      'Open the puzzle board',
      'crush-board',
      'Check Play, initial moves and board rendering.',
      async () => {
        await activate('#ssPlay')
        await observe('document.body.classList.contains("in-game") && active && moves > 0 && grid.length > 0')
      },
    )
    add(
      'Select a gem and return home',
      'crush-select',
      'Check gem selection and home navigation.',
      async () => {
        await activate('#gc')
        await observe('sel !== null')
        await activate('#homeBtn')
        await observe('!document.body.classList.contains("in-game") && !active')
      },
    )
  } else if (/^Flap Demo$/i.test(title)) {
    const flap = () => (touch ? activate('#gameCanvas') : key('Space'))
    add('Start a flight', 'flap-start', 'Check the loading screen and the first flight input.', async () => {
      await observe('document.querySelector("#play-btn.show")')
      if (await page.locator('#loading-screen:not(.hidden)').count()) await activate('#loading-screen')
      await observe('gameState==="ready"')
      await flap()
      await observe('gameState==="playing"')
    })
    add('Flap to rise', 'flap-rise', 'Check the jump impulse and vertical velocity.', async () => {
      await flap()
      await observe('gameState==="playing" && player.velocity<0', 1200)
    })
  } else return null
  return steps
}
