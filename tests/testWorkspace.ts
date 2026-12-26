import assert from 'node:assert/strict'
import { basename, dirname, resolve } from 'node:path'

// Verify the exact disposable directory before accessing test state or cleaning it up.
export function testWorkspace(path: string) {
  assert.equal(process.env.LASERLAB_TEST, '1')
  assert.equal(dirname(path), resolve('.data'))
  assert.match(basename(path), new RegExp('^test-' + process.pid + '-[A-Za-z0-9]{6}$'))
  return path
}
