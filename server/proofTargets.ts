import { createHash } from 'node:crypto'
import { AxeBuilder } from '@axe-core/playwright'
import type { Page } from 'playwright'
import { labelRule, type Proof, type Finding, type Adapter } from '../shared'
import type { Check } from './engineAdapters'
import { redact } from './engineNet'

export type TargetResult = {
  key: string
  passed: boolean
  fingerprint?: string
  problem?: string
  visible?: string
  name?: string
  project?: string
}

// The model cannot choose selectors, assertions or browser actions. Only simple
// control IDs from a prior local finding and the trusted adapter are used.
export async function checkTargets(
  page: Page,
  proof: Proof,
  adapter: Adapter,
  findings: Finding[],
  checks: Check[],
  signal: AbortSignal,
) {
  if (proof.code.startsWith('flow-')) {
    const check = checks.find((c) => c.name + ' failed' === proof.title)
    if (!check) throw Error('The requested browser check is missing.')
    return [{ key: check.name, passed: check.passed && !findings.some((f) => f.code === proof.code) }]
  }
  if (
    ![labelRule, 'axe-button-name'].includes(proof.code) ||
    !proof.targets.length ||
    !proof.targets.every((s) => /^#[a-zA-Z][\w-]*$/.test(s))
  )
    throw Error('Missing stable control identifiers.')
  const gallery = adapter === 'foundation' && proof.targets.includes('#scenePlay')
  const result: TargetResult[] = []
  if (gallery && (await page.locator('.picks button').count()) !== 8)
    throw Error('Expected eight gallery projects.')
  const cdp = await page.context().newCDPSession(page)
  try {
    for (let i = 0; i < (gallery ? 8 : 1); i++) {
      signal.throwIfAborted()
      if (gallery) {
        const pick = page.locator('.picks button').nth(i)
        if (i === 0) await pick.click()
        else
          await page
            .locator('.picks button')
            .nth(i - 1)
            .press('ArrowRight')
        if ((await pick.getAttribute('aria-pressed')) !== 'true')
          throw Error('Gallery keyboard selection failed.')
      }
      const targets = proof.targets.filter((s) => i === 0 || s === '#scenePlay')
      const present = new Set<string>()
      for (const id of targets) if ((await page.locator(id).count()) === 1) present.add(id)
      let axe = new AxeBuilder({ page })
      for (const id of present) axe = axe.include(id)
      const rule = proof.code.slice(4)
      const audit = present.size ? await axe.withRules([rule]).analyze() : { violations: [], incomplete: [] }
      const nodes = (list: typeof audit.violations) =>
        list.flatMap((v) => v.nodes.map((n) => String(n.target.at(-1))))
      const failed = nodes(audit.violations)
      const uncertain = nodes(audit.incomplete)
      for (const id of targets) {
        const key = gallery && id === '#scenePlay' ? id + ' · project ' + (i + 1) : id
        const control = page.locator(id)
        if (!present.has(id) || !(await control.isVisible()) || !(await control.isEnabled())) {
          result.push({ key, passed: false, problem: 'Control missing, hidden or disabled' })
          continue
        }
        const title =
          gallery && id === '#scenePlay' ? (await page.locator('.story h3').innerText()).trim() : ''
        const visible = (await control.innerText()).replace(/\s+/g, ' ').replace(/^▶\s*/, '').trim()
        const role = await control.evaluate((el) => el.getAttribute('role') || el.tagName)
        const fingerprint = createHash('sha256')
          .update(JSON.stringify([title, visible, role]))
          .digest('hex')
        const doc = await cdp.send('DOM.getDocument', { depth: 0 })
        const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: id })
        const { nodes: ax } = await cdp.send('Accessibility.getPartialAXTree', {
          nodeId,
          fetchRelatives: false,
        })
        const name = String(ax[0]?.name?.value ?? '')
          .replace(/\s+/g, ' ')
          .trim()
        const named =
          !!name &&
          !ax[0]?.ignored &&
          /^(button|link|textbox|combobox|checkbox|radio|switch|tab|menuitem)$/i.test(
            String(ax[0]?.role?.value),
          )
        const matches =
          proof.code !== labelRule || (!!visible && name.toLowerCase().includes(visible.toLowerCase()))
        const context = title || (adapter === 'foundation' && id === '#watchRoblox' ? 'Roblox' : '')
        const problem = !named
          ? 'Control has no accessible name or role'
          : !matches || failed.includes(id)
            ? 'Visible label is missing from the accessible name'
            : uncertain.includes(id)
              ? 'Rule needs manual review'
              : context && !name.includes(context)
                ? 'The accessible name lost the project title'
                : undefined
        result.push({
          key,
          fingerprint,
          passed: !problem,
          problem,
          visible: redact(visible).slice(0, 140),
          name: redact(name).slice(0, 180),
          project: redact(context).slice(0, 90),
        })
      }
    }
    return result
  } finally {
    await cdp.detach().catch(() => {})
  }
}
