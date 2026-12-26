import assert from 'node:assert/strict'
import test from 'node:test'
import { ecosystemLinks } from '../server/ecosystemLinks.ts'

const pin = 'https://demopinball.example.invalid/'
const town = pin + '?table=nighttown'
const play = (to: string, name: string) =>
  '<a class="btn-primary btn-sm" href="' + to + '">Play ' + name + ' ↗</a>'
const card = (slug: string, to: string) => '<a class="game ' + slug + '" href="' + to + '">Example</a>'
const main = card('pinball', pin) + '<a class="tableLink" href="' + town + '">Table</a>'
const arcade = play(pin, 'Demo Pinball') + play(town, 'NIGHTTOWN') + '<a href="' + town + '"><img></a>'
const observation = (pages: Parameters<typeof ecosystemLinks>[0], name: string) =>
  ecosystemLinks(pages).observations.find((o) => o.title.startsWith(name))!

test('catalog coverage reports editorial differences without declaring destinations broken', () => {
  const pages = {
    foundation: main + card('demo-crush', 'https://example.invalid/demo-crush/'),
    hub: '<a class="game-card" data-game="democrush" href="demo-crush/index.html">Crush</a>',
    arcade,
  }
  const result = ecosystemLinks(pages)
  assert.deepEqual([result.sources, result.destinations, result.hosts], [3, 3, 2])
  assert.equal(observation(pages, 'Game coverage').state, 'review')
  assert.match(observation(pages, 'Game coverage').detail, /hub also links to Demo Crush/)
  assert.equal(observation(pages, 'NIGHTTOWN').state, 'pass')
  assert.equal(
    observation({ ...pages, arcade: arcade.replace('table=nighttown', 'table=other') }, 'NIGHTTOWN').state,
    'review',
  )
})

test('duplicate, mislabeled and missing primary links are distinct from repeated navigation', () => {
  const foundation = main + card('skate', pin) + '<a href="' + pin + '">Footer</a>'
  const row = observation({ foundation }, 'Foundation')
  assert.equal(row.state, 'review')
  assert.match(row.detail, /Repeated primary links for Demo Pinball/)
  assert.match(row.detail, /Check the destination of Demo Skate/)
  assert.match(row.detail, /Missing primary links/)
  assert.equal(observation({ foundation }, 'Hub').state, 'unavailable')
  assert.equal(ecosystemLinks({ foundation }).observations.length, 3)
})

test('only normalized first-party anchors count, with no untrusted fields in output', () => {
  const hub = [
    '<a href="https://user:private@example.invalid/">ignored</a>',
    '<a href="/private-place?private=hidden">private</a>',
    '<a href="/private-place#hidden">private</a>',
    '<a href="https://example.invalid.example.org/">ignored</a>',
    '<script><a href="/fake"></a></script><!-- <a href="/dummy"> -->',
    '<a href="file:///D:/private">secret</a>',
    '<a href="https://demopinball.example.invalid/?table=nighttown&amp;table=hidden">ignored</a>',
  ].join('')
  const result = ecosystemLinks({ hub })
  assert.deepEqual([result.sources, result.destinations, result.hosts], [1, 1, 1])
  assert.doesNotMatch(JSON.stringify(result), /private|hidden|secret|file:|D:|https:|\.lol/)
})
