import assert from 'node:assert/strict'
import { test } from 'node:test'
import { listWindows, openWindowsUse } from '../server/windowsUse'

process.env.LASERLAB_TEST = '1'

test('Windows · refuse all external window selection under test, including raw handles', async () => {
  assert.deepEqual(await listWindows(), [])
  for (const value of ['', '1:900:001', 'powershell.exe', '238ce231-5748-4ab7-9014-224c6d8f4d5f']) {
    await assert.rejects(
      openWindowsUse({ kind: 'windows', value }),
      /Select the Windows app|Windows UI Automation/,
    )
  }
  await assert.rejects(openWindowsUse({ kind: 'web', value: 'desk' }))
})

for (const sample of [false, true]) {
  test(
    'Windows · isolated UI Automation ' + (sample ? 'development app' : 'practice desk'),
    { skip: process.platform !== 'win32', timeout: 30000 },
    async () => {
      process.env.LASERLAB_TEST_WINDOWS_APP = sample ? '1' : '0'
      const desk = await openWindowsUse({ kind: 'desk', value: '' })
      try {
        const first = await desk.observe()
        assert.equal(first.title, sample ? 'Desktop test fixture' : 'LaserLab practice desk')
        assert.equal(first.text, 'Ready')
        assert.equal(first.image, undefined)
        assert.doesNotMatch(
          JSON.stringify(first),
          /private fixture|delete|password|API key|Open file|Invisible|Filled/i,
        )
        assert.deepEqual(
          first.controls.map((c) => c.label),
          ['Message', 'Show message'],
        )
        const field = first.controls.find((c) => c.canType)!,
          button = first.controls.find((c) => c.role === 'button')!
        assert.ok(field.id && button.id)
        await assert.rejects(desk.act({ type: 'point', x: 0, y: 0 }))
        await assert.rejects(desk.act({ type: 'key', key: 'Enter' }))
        await assert.rejects(desk.act({ type: 'click', id: field.id }))
        await assert.rejects(desk.act({ type: 'type', id: button.id, text: 'No' }))
        await assert.rejects(desk.act({ type: 'click', id: 'a'.repeat(32) }))
        for (const text of [
          'https://example.test',
          'hello\nworld',
          'hello@example.test',
          'C:\\path',
          'abc'.repeat(90),
          'secret=example',
        ]) {
          await assert.rejects(desk.act({ type: 'type', id: field.id, text }))
        }
        const typed = 'Hello Café!'
        await desk.act({ type: 'type', id: field.id, text: typed })
        await assert.rejects(desk.act({ type: 'click', id: button.id }))
        const second = await desk.observe()
        const fresh = second.controls.find((c) => c.role === 'button')!
        assert.notEqual(fresh.id, button.id)
        await assert.rejects(desk.act({ type: 'click', id: button.id }))
        await desk.act({ type: 'click', id: fresh.id })
        const result = await desk.observe()
        assert.equal(result.text, 'Result: ' + typed)
        assert.deepEqual(
          result.controls.map((c) => c.label),
          ['Message', 'Show message'],
        )
      } finally {
        await desk.close()
        await desk.close()
      }
      await assert.rejects(desk.observe())
    },
  )
}
