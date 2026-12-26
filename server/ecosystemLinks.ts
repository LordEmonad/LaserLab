import { closeSync, fstatSync, lstatSync, openSync, readSync } from 'node:fs'
import { sources, workspace as root } from './ecosystemMap.ts'
import { join } from 'node:path'
import { parse, type DefaultTreeAdapterMap } from 'parse5'

type Source = keyof typeof sources
const titles = { foundation: 'Foundation', hub: 'Hub', arcade: 'Arcade' }
type Observation = { title: string; detail: string; state: 'pass' | 'review' | 'unavailable' }
type Element = DefaultTreeAdapterMap['element']
const limit = 1024 * 1024

// Only explicitly configured files. No caller-supplied paths, remote fetches or script execution.
function local(source: Source) {
  if (!sources[source].length) return
  let path = root
  for (const part of sources[source]) {
    path = join(path, part)
    const s = lstatSync(path)
    if (s.isSymbolicLink() || !(s.isDirectory() || s.isFile())) return
  }
  const fd = openSync(path, 'r')
  try {
    const s = fstatSync(fd)
    if (!s.isFile() || s.nlink !== 1 || s.size > limit || !s.size) return
    const buf = Buffer.alloc(s.size)
    if (readSync(fd, buf, 0, s.size, 0) === s.size) return buf.toString('utf8')
  } finally {
    closeSync(fd)
  }
}

const host = 'example.invalid'
const pinball = 'demopinball.example.invalid/'
const town = pinball + '?table=nighttown'
const hub = host + '/',
  arcade = host + '/arcade.html'
const games = [
  ['skate', 'Demo Skate', 'demoskate.example.invalid/'],
  ['fall', 'Demo Fall', 'demofall.example.invalid/'],
  ['night', 'Demo Night', 'demonight.example.invalid/'],
  ['ngu', 'Number Go Up', 'numbergoup.example.invalid/'],
  ['ngd', 'Number Go Down', 'numbergodown.example.invalid/'],
  ['pinball', 'Demo Pinball', pinball],
  ['demo-crush', 'Demo Crush', host + '/demo-crush/'],
  ['flap', 'Flap Demo', host + '/flapdemo/'],
] as const

function destination(raw: string, source: Source) {
  if (!raw.trim() || raw.trim().startsWith('#')) return
  try {
    const u = new URL(
      raw,
      source === 'foundation' ? 'https://foundation.example.invalid/' : 'https://' + host + '/',
    )
    if (
      u.protocol !== 'https:' ||
      u.port ||
      u.username ||
      u.password ||
      !(u.hostname === host || u.hostname.endsWith('.' + host))
    )
      return
    if (/\.(?:svg|png|webp|glb|zip|txt|pdf|jpe?g|mp4)$/i.test(u.pathname)) return
    const route = u.hostname + u.pathname.replace(/\/index\.html$/, '/')
    if (route === host + '/demo.html') return hub
    if (route === pinball && u.searchParams.has('table')) {
      const tables = u.searchParams.getAll('table')
      return tables.length === 1 && tables[0] === 'nighttown' ? town : undefined
    }
    return route
  } catch {
    return
  }
}

function catalog(html: string, source: Source) {
  const routes = new Set<string>(),
    slots: string[] = [],
    mismatched = new Set<string>()
  let links = 0,
    townLinks = 0,
    townButtons = 0
  const stack: DefaultTreeAdapterMap['node'][] = [parse(html)]
  while (stack.length) {
    const node = stack.pop()!
    if ('childNodes' in node) for (const child of node.childNodes) stack.push(child)
    if (!('tagName' in node) || node.tagName !== 'a' || node.namespaceURI !== 'http://www.w3.org/1999/xhtml')
      continue
    const attr = (key: string) => node.attrs.find((a) => a.name === key)?.value ?? ''
    const route = destination(attr('href'), source)
    const cls = attr('class').split(/\s+/)
    if (route) {
      links++
      routes.add(route)
    }
    if (route === town) townLinks++
    if (source === 'foundation' && cls.includes('tableLink')) {
      if (route === town) townButtons++
      else mismatched.add('NIGHTTOWN')
    }
    if (source === 'foundation' && cls.includes('game')) {
      const game = games.find(([slug]) => cls.includes(slug))
      if (!game || route !== game[2]) mismatched.add(game?.[1] ?? 'unrecognized card')
      if (route) slots.push(route)
    }
    if (source === 'arcade' && cls.includes('btn-primary') && cls.includes('btn-sm')) {
      const label = buttonLabel(node)
      if (label === 'nighttown') {
        if (route === town) townButtons++
        else mismatched.add('NIGHTTOWN')
      } else {
        const game = games.find(([, name]) => name.toLowerCase() === label)
        if (!game || game[2] !== route) mismatched.add(game?.[1] ?? 'unrecognized play button')
        if (route) slots.push(route)
      }
    }
    if (source === 'hub' && cls.includes('game-card')) {
      const key = attr('data-game')
      const game = games.find(([slug]) => slug === (key === 'democrush' ? 'demo-crush' : key))
      if (game && route !== game[2]) mismatched.add(game[1])
      if (cls.includes('game-card-arcade') && route !== arcade) mismatched.add('Arcade')
      if (route) slots.push(route)
    }
  }
  const known = games.filter(([, , route]) => slots.includes(route))
  const duplicates = known.filter(([, , route]) => slots.filter((x) => x === route).length > 1)
  const required = source === 'foundation' ? games : source === 'arcade' ? games.slice(0, 6) : games.slice(6)
  const missing = required.filter(([, , route]) => !slots.includes(route))
  const warnings = [
    missing.length ? 'Missing primary links for ' + missing.map((g) => g[1]).join(', ') : '',
    duplicates.length ? 'Repeated primary links for ' + duplicates.map((g) => g[1]).join(', ') : '',
    mismatched.size ? 'Check the destination of ' + [...mismatched].join(', ') : '',
  ].filter(Boolean)
  return { routes, known, warnings, links, townLinks, townButtons }
}

function buttonLabel(node: Element) {
  const stack: DefaultTreeAdapterMap['node'][] = [node]
  let text = ''
  while (stack.length && text.length < 200) {
    const item = stack.pop()!
    if ('value' in item) text += item.value
    if ('childNodes' in item)
      for (let i = item.childNodes.length - 1; i >= 0; i--) stack.push(item.childNodes[i])
  }
  return text
    .replace(/[↗▶]/g, '')
    .trim()
    .toLowerCase()
    .replace(/^play\s+/, '')
    .replace(/\s+/g, ' ')
}

export function ecosystemLinks(pages?: Partial<Record<Source, string>>) {
  const observations: Observation[] = []
  const data: Partial<Record<Source, ReturnType<typeof catalog>>> = {}
  const destinations = new Set<string>()
  const add = (title: string, detail: string, review = false) =>
    observations.push({ title, detail, state: review ? 'review' : 'pass' })
  for (const source of Object.keys(sources) as Source[]) {
    try {
      const text = pages ? pages[source] : local(source)
      if (!text?.trim() || Buffer.byteLength(text) > limit) throw Error()
      const row = catalog(text, source)
      data[source] = row
      for (const route of row.routes) destinations.add(route)
      add(
        titles[source] + ' catalog',
        row.known.length +
          ' distinct game destinations across ' +
          row.links +
          ' first-party page links. ' +
          (row.warnings.length
            ? row.warnings.join('. ') + '.'
            : 'Primary game links match the expected routes.'),
        !!row.warnings.length,
      )
    } catch {
      observations.push({
        title: titles[source] + ' catalog',
        detail:
          'Static HTML unavailable or outside the read limits. Cross-checks using this catalog were omitted.',
        state: 'unavailable',
      })
    }
  }
  const { foundation: f, hub: h, arcade: a } = data
  if (f && a) {
    const shared = f.known.filter((g) => a.known.includes(g))
    const only = f.known.filter((g) => !a.known.includes(g))
    const extra = a.known.filter((g) => !f.known.includes(g))
    const onHub = only.filter((g) => h?.known.includes(g))
    const names = (list: typeof only) => list.map((g) => g[1]).join(', ')
    add(
      'Game coverage',
      [
        shared.length + ' games share a destination across Foundation and Arcade.',
        only.length ? 'Arcade omits ' + names(only) + '.' : '',
        extra.length ? 'Foundation omits ' + names(extra) + '.' : '',
        onHub.length ? 'The hub also links to ' + names(onHub) + '.' : '',
        only.length || extra.length ? 'Confirm the intended catalog scope before adding links.' : '',
      ]
        .filter(Boolean)
        .join(' '),
      !!(only.length || extra.length) || !shared.length,
    )
    const table =
      f.townButtons === 1 &&
      a.townButtons === 1 &&
      f.townLinks === 1 &&
      a.townLinks === 2 &&
      f.known.includes(games[5]) &&
      a.known.includes(games[5])
    add(
      'NIGHTTOWN and default Pinball',
      table
        ? 'Foundation and Arcade each offer default Pinball. The Foundation card, Arcade preview and play action select table=nighttown.'
        : 'Expected one Foundation card and two Arcade links for table=nighttown alongside default Pinball. Found ' +
            f.townLinks +
            ' and ' +
            a.townLinks +
            '. Check the table selector and primary actions.',
      !table,
    )
  }
  if (f && h && a) {
    const navigation = [
      !f.routes.has(hub) && 'Foundation → Hub',
      !f.routes.has(arcade) && 'Foundation → Arcade',
      !h.routes.has(arcade) && 'Hub → Arcade',
      !a.routes.has(hub) && 'Arcade → Hub',
    ].filter(Boolean)
    add(
      'Navigation loop',
      navigation.length
        ? 'Missing expected static links for ' + navigation.join(', ') + '. Verify the entry points.'
        : 'Foundation links to both catalogs. Hub and Arcade link back to each other.',
      !!navigation.length,
    )
    const common = [
      ['AI Studio', 'ai.example.invalid/'],
      ['Adopt a pet', 'demogotchi.example.invalid/adopt/'],
      ['XP leaderboard', host + '/chart.html'],
      ['Meme Maker', host + '/meme-maker.html'],
      ['Demo Tarot', host + '/tarot/'],
      ['The Demo World', 'demoworld.example.invalid/'],
    ]
    const missing = common.filter(([, r]) => !f.routes.has(r) || !h.routes.has(r))
    if (!a.routes.has('ai.example.invalid/')) missing.push(['Arcade AI Studio'])
    if (!f.routes.has(host + '/game-assets.html') || !a.routes.has(host + '/game-assets.html'))
      missing.push(['Pixel Pack'])
    add(
      'Shared destinations',
      missing.length
        ? 'Compare expected shared links for ' + missing.map(([n]) => n).join(', ') + '.'
        : 'AI Studio appears in all three catalogs. Foundation and the hub share adoption, XP, Meme Maker, Tarot and Demo World routes. Foundation and Arcade share Pixel Pack.',
      !!missing.length,
    )
  }
  return {
    sources: Object.keys(data).length,
    destinations: destinations.size,
    hosts: new Set([...destinations].map((route) => route.split('/')[0])).size,
    observations,
  }
}
