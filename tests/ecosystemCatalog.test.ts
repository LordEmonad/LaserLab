import assert from 'node:assert/strict'
import { test } from 'node:test'
import path from 'node:path'
import { inventory, workspace } from '../server/ecosystemMap.ts'
import { ecosystemCatalog } from '../server/ecosystemCatalog.ts'
import { hubPages, validateSource } from '../server/isolation.ts'

test('release inventory is deterministic, local and scoped to individual projects', async () => {
  const rows = await ecosystemCatalog()
  assert.deepEqual(await ecosystemCatalog(), rows)
  assert.equal(new Set(rows.map((row) => row.key)).size, rows.length)
  assert.equal(new Set(rows.map((row) => row.project.id)).size, rows.length)
  for (const { project, coverage, unavailable } of rows) {
    assert.match(project.id, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    assert.ok(coverage.length > 25)
    for (const location of [project.target, project.browserBuild].filter((s): s is string => !!s)) {
      assert(path.isAbsolute(location))
      const relative = path.relative(workspace, location).split(path.sep).join('/')
      assert(relative && !relative.startsWith('..') && !path.isAbsolute(relative))
      assert.doesNotMatch(relative, /(backup|private|archive|\.env|\/xp\b|lab-runtime|node_modules)/i)
    }
    if (unavailable) continue
    if (project.kind === 'repository') assert.notEqual(project.target, workspace)
    if (project.kind === 'browser') assert.equal(project.browserBuild, undefined)
  }
})

test('covers current release families and selects only approved standalone hub pages', async () => {
  const rows = await ecosystemCatalog()
  const catalog = new Map(rows.map((row) => [row.key, row]))
  const specs = Object.values(inventory).flat()
  assert.equal(rows.length, specs.length)
  assert(specs.length >= 4)
  for (const [key, name, , , , adapter = 'web'] of specs) {
    assert(catalog.has(key))
    assert.equal(catalog.get(key)?.project.name, name)
    assert.equal(catalog.get(key)?.project.adapter, adapter)
  }
  const hub = specs.find(([key]) => key === 'hub')?.[3]
  if (!hub) {
    assert.equal(hubPages.length, 0)
    assert(rows.every((row) => !row.unavailable))
    return
  }
  for (const name of hubPages)
    assert(rows.some((row) => row.project.target === path.resolve(workspace, hub, name)))
  for (const other of [
    'login-test.html',
    'index.html',
    'README.md',
    'xp/private.html',
    'prompter/src/page.html',
  ]) {
    await assert.rejects(validateSource(path.resolve(workspace, hub, other)))
  }
})
