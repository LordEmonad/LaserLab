import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'

function disposable(t: TestContext) {
  // The project may be on removable media without hard-link support.
  const base = resolve(tmpdir())
  mkdirSync(base, { recursive: true })
  const root = mkdtempSync(join(base, 'export-check-'))
  t.after(() => {
    assert.equal(dirname(root), base)
    assert.match(basename(root), /^export-check-[a-z0-9]{6}$/i)
    rmSync(root, { recursive: true, force: true })
  })
  return root
}

test('launcher detects a missing direct dependency, incomplete bundle or stale cache file', async (t) => {
  const moduleName = '../tools/build-inputs.mjs'
  const { bundlePresent, dependenciesPresent } = await import(moduleName)
  const root = disposable(t)
  const deps = { tsx: '1', zod: '1' }
  mkdirSync(join(root, 'tsx/dist'), { recursive: true })
  writeFileSync(join(root, 'tsx/package.json'), '{}')
  writeFileSync(join(root, 'tsx/dist/cli.mjs'), '')
  assert.equal(dependenciesPresent(deps, root), false)
  mkdirSync(join(root, 'zod'))
  writeFileSync(join(root, 'zod/package.json'), '{}')
  assert.equal(dependenciesPresent(deps, root), true)

  const manifest = JSON.stringify({ 'index.html': 2, 'assets/chat.js': 3 })
  writeFileSync(join(root, 'index.html'), 'OK')
  assert.equal(bundlePresent(manifest, root), false)
  mkdirSync(join(root, 'assets'))
  writeFileSync(join(root, 'assets/chat.js'), 'OK')
  assert.equal(bundlePresent(manifest, root), false)
  writeFileSync(join(root, 'assets/chat.js'), 'OK!')
  writeFileSync(join(root, 'assets/previous.js'), 'Older tab')
  assert.equal(bundlePresent(manifest, root), true)
  for (const invalid of ['', '{', '{}', '{"index.html":2,"../old.js":3}'])
    assert.equal(bundlePresent(invalid, root), false)
})

test('source exports are self-contained, private and never overwrite existing work', (t) => {
  const root = disposable(t)
  function stage(cwd: string, destination: string) {
    execFileSync(process.execPath, ['release.mjs', destination], { cwd, stdio: 'pipe', windowsHide: true })
  }
  const first = join(root, 'first')
  const second = join(root, 'second')
  stage(process.cwd(), first)
  const files = (directory: string) =>
    readdirSync(directory, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => relative(directory, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
      .sort()
  const shipped = files(first)
  // A checkout without a workspace must be able to re-export. A concurrent
  // test's checkout or extra files beside a demo must never be included.
  mkdirSync(join(first, 'tests/fixtures/localqa-demo/.git'), { recursive: true })
  writeFileSync(join(first, 'tests/fixtures/localqa-demo/.git/config'), 'private')
  writeFileSync(join(first, 'tests/fixtures/localqa-demo/index.html'), 'private')
  writeFileSync(join(first, 'tests/fixtures/game/temporary.js'), 'private')
  for (const name of [
    'server/localNotes.ts',
    'src/scratch.tsx',
    'tests/private.test.ts',
    'public/private.png',
    '.env',
  ]) {
    writeFileSync(join(first, name), 'private')
  }
  stage(first, second)
  assert.deepEqual(files(second), shipped)
  for (const name of [
    ...readdirSync('.').filter((file) => file.endsWith('.ts') || file.endsWith('.cmd')),
    ...readdirSync('public').map((file) => 'public/' + file),
    'README.md',
    '1 - Start Here.txt',
    'CONTRIBUTING.md',
    'docs/phone.png',
    'docs/signal.jpg',
    'docs/signal.mp4',
    'docs/Providers.md',
    'src/Providers.tsx',
    'chatRouting.ts',
    '.github/workflows/ci.yml',
    '.github/workflows/mac-launcher.yml',
    '.github/workflows/desktop-installers.yml',
    'tools/desktop/Windows.cs',
    'tools/macos/Workspace.swift',
    'tools/macos/Fortytwo.swift',
    'tools/desktop/test-key.mjs',
    'src/FortytwoKey.tsx',
    'src/fortytwoKey.css',
    'tests/fortytwo-ui.test.ts',
    'server/fortytwoSettings.ts',
    'server/agentRuns.ts',
    'server/readChatReply.ts',
    'src/AgentTree.tsx',
    'src/TurnActivity.tsx',
    'src/AgentLimits.tsx',
    'tools/desktop/dmg.sh',
    'tools/desktop/download.html',
    'tools/desktop/windows.ps1',
    'tools/desktop/windows.iss',
    'tools/desktop/test-dmg.sh',
    'tools/desktop/test-windows.ps1',
    'tools/macos/build.sh',
    'tools/macos/Launcher.swift',
    'tools/macos/smoke.sh',
    'LaserLab.app/Contents/_CodeSignature/CodeResources',
    'LaserLab.app/Contents/Resources/LaserLab.icns',
    'server/ecosystemMap.ts',
    'phone.mjs',
    'phone-preview.mjs',
    'tools/build-ui.mjs',
    'server/previewCapture.js',
    'server/transcribe.py',
    'server/neuralVoice.py',
    'docs/NeuralVoice.md',
    'server/localh3/musicComfy.py',
    'server/windowsUse.ps1',
    'tests/testWorkspace.ts',
    'tests/fixtures/inline-player.mp4',
    'tests/fixtures/orbit-before/index.html',
    'tests/fixtures/orbit-after/index.html',
  ]) {
    assert.ok(shipped.includes(name), 'Missing ' + name)
  }
  const manifest = JSON.parse(readFileSync(join(first, 'tools/release-files.json'), 'utf8'))
  assert.equal(manifest.layout, 'public')
  assert.deepEqual(shipped, manifest.files)
  const app = 'LaserLab.app/Contents/'
  for (const path of [first, second]) {
    const binary = join(path, app, 'MacOS/LaserLab')
    const bytes = readFileSync(binary)
    assert.equal(bytes.readUInt32BE(0), 0xcafebabe, 'Expected a universal Mach-O executable')
    assert.equal(bytes.readUInt32BE(4), 2)
    assert.deepEqual(
      [bytes.readUInt32BE(8), bytes.readUInt32BE(28)].sort((a, b) => a - b),
      [0x01000007, 0x0100000c],
      'Intel and Apple silicon slices',
    )
    if (process.platform !== 'win32')
      assert.ok(statSync(binary).mode & 0o100, 'Mac launcher must be executable')
    for (const [source, target] of [
      ['Info.plist', 'Info.plist'],
      ['setup.sh', 'Resources/setup.sh'],
    ]) {
      assert.deepEqual(readFileSync(join(path, app, target)), readFileSync(join(path, 'tools/macos', source)))
    }
  }
  // An export can reproduce itself perfectly while omitting entire imported modules.
  // Compare with the source tree, without ever adding files to the allowlist here.
  for (const dir of ['server', 'src', 'tests']) {
    for (const item of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (!item.isFile()) continue
      const file = join(item.parentPath, item.name).replaceAll('\\', '/')
      if (dir === 'tests' ? !/^tests\/[^/]+\.test\.ts$/.test(file) : !/\.(?:tsx?|js|css)$/.test(file))
        continue
      assert.ok(shipped.includes(file), 'Review missing source in tools/release-files.json: ' + file)
    }
  }
  for (const file of ['public/foundation.webp', 'public/laserlab.svg', 'public/mark.svg']) {
    assert.deepEqual(readFileSync(join(first, file)), readFileSync(file), 'Unexpected branding in ' + file)
  }
  assert.match(readFileSync(join(first, 'server/ecosystemMap.ts'), 'utf8'), /Bundled examples/)
  assert.match(readFileSync(join(first, 'README.md'), 'utf8'), /Try a replay/)
  assert.match(readFileSync(join(first, 'h3Prompt.ts'), 'utf8'), /Sol wears a saffron flight jacket/)
  assert.match(readFileSync(join(first, 'server/ecosystemLinks.ts'), 'utf8'), /example\.invalid/)
  assert.ok(!shipped.some((name) => name.startsWith('tools/public-files/')))
  for (const name of shipped) {
    assert.ok(readFileSync(join(second, name)).equals(readFileSync(join(first, name))), 'Changed ' + name)
    assert.doesNotMatch(name, /voiceSamples|public-files|Trailer|\.mp3$|\.wav$/)
    assert.doesNotMatch(name, /(^|\/)(?:\.data|\.env|dist|node_modules|access\.txt)|\.(?:dpapi|sqlite|log)/)
    if (!name.endsWith('.md')) continue
    const text = readFileSync(join(second, name), 'utf8')
    for (const [, link] of text.matchAll(/(?:\]\(|(?:src|href)=")([^)"\n]+)/g)) {
      if (/^(?:https?:|#|mailto:)/.test(link)) continue
      const target = join(dirname(name), decodeURIComponent(link.split('#')[0])).replaceAll('\\', '/')
      assert.ok(shipped.includes(target), 'Missing link from ' + name + ' to ' + target)
    }
  }

  const blocked = join(root, 'blocked')
  function rejected(reason: RegExp) {
    assert.throws(() => stage(second, blocked), reason)
    assert.equal(existsSync(blocked), false)
  }
  const readme = join(second, 'README.md')
  const original = readFileSync(readme)
  const canary = 'private' + 'x'.repeat(36)
  writeFileSync(readme, 'FORTYTWO_API_KEY=' + canary)
  rejected(/private content in README.md/)
  assert.throws(
    () => stage(second, blocked),
    (err: Error) => !err.message.includes(canary),
  )
  writeFileSync(readme, original)
  const icon = join(second, 'public/icon-192.png')
  const bytes = readFileSync(icon)
  writeFileSync(icon, 'changed')
  rejected(/Review changed asset/)
  writeFileSync(icon, bytes)
  const launcher = join(second, app, 'MacOS/LaserLab')
  const originalBinary = readFileSync(launcher)
  writeFileSync(launcher, 'changed')
  rejected(/Review changed asset/)
  writeFileSync(launcher, originalBinary)
  linkSync(readme, join(root, 'link'))
  rejected(/Linked or invalid source/)
  writeFileSync(join(first, 'README.md'), 'Keep this edit')
  assert.throws(() => stage(process.cwd(), first), /Choose a new destination/)
  assert.equal(readFileSync(join(first, 'README.md'), 'utf8'), 'Keep this edit')
})
