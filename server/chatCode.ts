import { randomUUID } from 'node:crypto'
import {
  mkdirSync,
  rmdirSync,
  lstatSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative, parse, sep } from 'node:path'
import { z } from 'zod'
import { applyPatch, createTwoFilesPatch, parsePatch } from 'diff'
import { chatSource, generated, sensitiveText, validSegment } from './repoSource'
import { runUnitTests } from './repoUnit'
import { pathIndex, scanRepository } from './repoScan'
import { formatPatchedFiles } from './formatter'
import { ModelError } from './modelStream'
import type { CodePatch } from '../chat'
import type { RepoFinding } from '../repository'

// Keep the exact wire format visible on the first call and on validation errors.
export const editFormat =
  'Each edit requires exactly three strings named file, before and after. ' +
  'Repeat file inside every edit, even when several edits target the same file. ' +
  'New file example {"edits":[{"file":"src/ready.ts","before":"","after":"export const ready = true"}]}. ' +
  'For existing files, before must match unique exact text and after is its replacement.'

const edit = z.strictObject({
  file: z.string().min(1).max(512),
  before: z.string().max(100000),
  after: z.string().max(100000),
})
const specs = {
  read_source: [
    'Read a range in one listed file, starting at a 1-based line.',
    z.strictObject({ file: z.string(), line: z.number().int().positive() }),
  ],
  search_source: [
    'Find a literal phrase across the eligible files.',
    z.strictObject({ query: z.string().trim().min(2).max(160) }),
  ],
  propose_visual_upgrade: [
    'For a visual upgrade to a static site or browser game, provide finished CSS and/or JavaScript. LaserLab writes them into new files linked at the ends of the head and body of index.html. JavaScript runs after the original script tags. Supply name for a separate test copy. Leave name empty to change the current folder. No markdown, examples, placeholders, duplicated source or external requests.',
    z.strictObject({
      name: z.string().trim().max(80),
      css: z.string().max(90000),
      javascript: z.string().max(90000),
    }),
  ],
  repair_edit: [
    'Repair one edit by 1-based index in the last draft. Provide only the corrected file path, before snippet, or after text. Omitted fields and the other edits are kept. The entire draft is checked again.',
    z.strictObject({
      index: z.number().int().min(1).max(32),
      file: edit.shape.file.optional(),
      before: edit.shape.before.optional(),
      after: edit.shape.after.optional(),
    }),
  ],
  propose_test_copy: [
    'Propose a separate playable static test folder inside this project. Use when asked for a new version or copy. Automatically copies all eligible browser source, fonts, images and audio. Use original relative paths for edits. For just a copy, pass edits: []. No change to original files.',
    z.strictObject({ name: z.string().trim().min(1).max(80), edits: z.array(edit).max(32) }),
  ],
  propose_edits: [
    'Submit one coordinated patch for in-memory checks. Each before must match a unique exact string. Use an empty before for new files including files in new subdirectories. Never write or run shell commands.',
    z.strictObject({ edits: z.array(edit).min(1).max(32) }),
  ],
} as const
export type EditPlan = { name?: string; edits: z.infer<typeof edit>[] }
export function visualPlan(files: Map<string, string>, args: unknown): EditPlan {
  const { name, css, javascript } = specs.propose_visual_upgrade[1].parse(args)
  const html = files.get('index.html')
  if (!html || (!css.trim() && !javascript.trim()))
    refuse('Provide actual CSS or JavaScript for a project with an index.html.')
  const edits: EditPlan['edits'] = []
  for (const [ext, body, tag] of [
    ['css', css, 'head'],
    ['js', javascript, 'body'],
  ] as const) {
    if (!body.trim()) continue
    if (
      /^```|^\s*(?:\/\/|\/\*)?\s*(?:TODO|PLACEHOLDER|\.\.\.)(?:\s|$)/i.test(body) ||
      !body.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').trim()
    )
      refuse('Send working code without placeholder markers or Markdown.')
    const marker = tag === 'head' ? /<\/head\s*>/i : /<\/body\s*>/i
    const before = html.match(marker)?.[0]
    if (!before)
      refuse('The page needs an explicit closing ' + tag + ' tag. Use regular edits for this HTML structure.')
    let i = 1,
      file = 'laserlab-visual.' + ext
    while (files.has(file)) {
      file = 'laserlab-visual-' + ++i + '.' + ext
    }
    edits.push({ file, before: '', after: body.trim() + '\n' })
    const markup =
      ext === 'css' ? '<link rel="stylesheet" href="' + file + '">' : '<script src="' + file + '"></script>'
    edits.push({ file: 'index.html', before, after: markup + '\n' + before })
  }
  return { edits, ...(name ? { name } : {}) }
}
export function editPlan(tool: string, input: unknown, previous?: EditPlan): EditPlan {
  if (tool === 'propose_test_copy') return specs.propose_test_copy[1].parse(input)
  if (tool === 'propose_edits') return specs.propose_edits[1].parse(input)
  const fix = specs.repair_edit[1].parse(input)
  if (!previous || fix.index > previous.edits.length)
    refuse('There is no draft at this index. Submit a complete proposal first.')
  if (fix.file === undefined && fix.before === undefined && fix.after === undefined)
    refuse('Specify at least one corrected field from file, before or after.')
  return {
    ...previous,
    edits: previous.edits.map((e, i) =>
      i === fix.index - 1
        ? { file: fix.file ?? e.file, before: fix.before ?? e.before, after: fix.after ?? e.after }
        : e,
    ),
  }
}
export const codeTools = Object.entries(specs).map(([name, [description, shape]]) => {
  const parameters = z.toJSONSchema(shape, { target: 'draft-7' })
  delete parameters.$schema
  return { type: 'function', function: { name, description, parameters } }
})

// An empty source map may still represent a folder with assets or excluded files.
export function codeToolsFor(files: ReadonlyMap<string, string>, hasDraft: boolean) {
  return codeTools.filter(({ function: { name } }) =>
    name === 'repair_edit' ? hasDraft : files.size > 0 || name === 'propose_edits',
  )
}

function refuse(message: string): never {
  throw new ModelError(message)
}

// Only these failures can be corrected against a previously staged version.
// The worker needs the failed position and a safe hint, never candidate text.
export class EditMatchError extends ModelError {
  readonly index: number
  readonly hint: string
  constructor(index: number, hint: string, message: string) {
    super(message + hint)
    this.index = index
    this.hint = hint
  }
}

function position(text: string, offset: number) {
  let line = 1
  let start = 0
  for (let end = text.indexOf('\n'); end >= 0 && end < offset; end = text.indexOf('\n', start)) {
    start = end + 1
    line++
  }
  return 'line ' + line + ', column ' + (offset - start + 1)
}

// No approximate replacement. Even overlapping occurrences are ambiguous.
function matchProblem(text: string, before: string, after: string) {
  if (!before) return 'This file already exists. Supply unique before text for the section to change.'
  const first = text.indexOf(before)
  if (first >= 0) {
    const second = text.indexOf(before, first + 1)
    if (second < 0) return
    return (
      'Multiple matches for before. The first two start at ' +
      position(text, first) +
      ' and ' +
      position(text, second) +
      '. Include surrounding text to identify just one occurrence.'
    )
  }
  if (after.trim().length >= 20 && text.includes(after))
    return 'No exact match for before. The replacement is already present. Check whether this edit is still needed.'
  const prefix = before
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find((s) => s.length > 4)
    ?.slice(0, 36)
  const near = prefix ? text.indexOf(prefix) : -1
  return (
    'No exact match for before. ' +
    (near >= 0 ? 'Check near ' + position(text, near) + '. ' : '') +
    'Use a short unique substring. Preserve quotes, indentation and whitespace.'
  )
}

// Paths can contain private names. Report the rule that failed without echoing the input.
function fileProblem(file: string) {
  // Permit a root ignore file in a new project. Hidden files remain excluded
  // from discovery and checkPath still refuses to replace an unseen file.
  if (file === '.gitignore') return
  const parts = file.split('/')
  const bad = parts.find((p) => !validSegment(p) || generated.test(p))
  if (bad !== undefined) {
    if (bad === '.' || bad === '..' || !bad || /^[a-z]:/i.test(file) || file.includes('\\'))
      return 'Use a project-relative path with forward slashes. Omit drive letters, leading slashes, ./, .. and duplicate separators.'
    if (generated.test(bad))
      return 'This path points to an excluded build, dependency or generated folder. Edit the source instead.'
    if (bad.startsWith('.')) return 'Hidden paths are excluded. Choose a listed source file.'
    if (bad.length > 200) return 'Each file or directory name must fit within 200 characters.'
    return 'This path has a protected or invalid name. Use an eligible source path and leave protected files alone.'
  }
  if (!chatSource(parts.at(-1)!))
    return 'This file type cannot be edited. Choose a supported text source file and reference binary assets by path.'
  if (/\.(?:min|bundle|generated|g|designer|pb)\.[^.]+$/i.test(file))
    return 'Generated and minified files are excluded. Edit the original source.'
}
function checkPath(root: string, file: string, expected: string | null, missing?: Set<string>) {
  const problem = fileProblem(file)
  if (problem) refuse(problem)
  const path = join(root, file)
  const changed = 'The folder or file changed. Review a fresh draft.'
  for (let folder = dirname(path); folder !== parse(folder).root; folder = dirname(folder)) {
    const st = lstatSync(folder, { throwIfNoEntry: false })
    if (!st && missing && expected === null && folder !== root && folder.startsWith(root + sep)) {
      missing.add(relative(root, folder))
      continue
    }
    if (!st) refuse(changed)
    if (st.isSymbolicLink() || !st.isDirectory() || relative(realpathSync.native(folder), folder) !== '')
      refuse(changed)
  }
  const st = lstatSync(path, { throwIfNoEntry: false })
  if (expected === null) {
    if (st) refuse('A file already exists at this path.')
  } else if (
    !st ||
    !st.isFile() ||
    st.isSymbolicLink() ||
    st.nlink !== 1 ||
    st.size !== Buffer.byteLength(expected) ||
    relative(realpathSync.native(path), path) !== '' ||
    !readFileSync(path).equals(Buffer.from(expected))
  )
    refuse(changed)
  return { path, mode: st?.mode ?? 0o600 }
}
function writeChecked(root: string, file: string, before: string | null, after: string | null) {
  const { path, mode } = checkPath(root, file, before)
  if (after === null) {
    unlinkSync(path)
    return
  }
  if (before === null) {
    writeFileSync(path, after, { flag: 'wx', mode })
    return
  }
  const temp = join(dirname(path), '.laserlab-' + randomUUID() + '.tmp')
  writeFileSync(temp, after, { flag: 'wx', mode })
  try {
    checkPath(root, file, before)
    renameSync(temp, path)
  } catch (e) {
    unlinkSync(temp)
    throw e
  }
}
// Synchronous commit keeps two local review requests from interleaving. Revalidate
// every byte and parent before replacement, including on undo and rollback.
export function commitPatch(root: string, patch: CodePatch, action: 'apply' | 'undo') {
  const apply = action === 'apply'
  if (
    !patch.files?.length ||
    patch.root !== root ||
    patch.blocked ||
    patch.state !== (apply ? 'pending' : 'applied')
  )
    refuse('This draft is no longer available.')
  const files = patch.files.map((f) => (apply ? f : { file: f.file, before: f.after, after: f.before }))
  const missing = new Set<string>()
  for (const f of files) checkPath(root, f.file, f.before, apply ? missing : undefined)
  if (apply && JSON.stringify([...missing].sort()) !== JSON.stringify([...(patch.directories ?? [])].sort()))
    refuse('The folder changed. Review a fresh draft.')
  const made: string[] = []
  const changed: typeof files = []
  try {
    for (const dir of [...missing].sort((a, b) => a.length - b.length)) {
      const path = join(root, dir)
      if (relative(realpathSync.native(dirname(path)), dirname(path)) !== '') refuse('Folder changed.')
      mkdirSync(path)
      made.push(path)
    }
    for (const f of files) {
      writeChecked(root, f.file, f.before, f.after)
      changed.push(f)
    }
  } catch (error) {
    let failed = false
    for (const f of changed.reverse())
      try {
        writeChecked(root, f.file, f.after, f.before)
      } catch {
        failed = true
      }
    for (const path of made.reverse())
      try {
        rmdirSync(path)
      } catch {
        failed = true
      }
    if (failed)
      refuse('The write was interrupted. Review the files against the saved diff before continuing.')
    throw error
  }
  if (!apply)
    for (const dir of [...(patch.directories ?? [])].sort((a, b) => b.length - a.length)) {
      const path = join(root, dir)
      try {
        if (!relative(realpathSync.native(path), path)) rmdirSync(path)
      } catch {
        /* Keep nonempty directories. */
      }
    }
  patch.state = apply ? 'applied' : 'undone'
}
export async function checks(files: Map<string, string>, signal: AbortSignal, compare = false) {
  const scan = await scanRepository(files, signal, compare)
  const units = await runUnitTests(files, signal)
  return {
    checks: [...scan.checks, ...units.checks],
    findings: [...scan.findings, ...units.findings],
    partial: scan.truncated || units.truncated,
    scanTruncated: scan.truncated,
  }
}
export async function preparePatch(
  root: string,
  files: Map<string, string>,
  args: unknown,
  signal: AbortSignal,
  copy = false,
  skipFormat = false,
  compareBaseline = false,
  onFindings?: (added: readonly RepoFinding[]) => void,
): Promise<CodePatch> {
  const { edits } = specs.propose_edits[1].parse(args)
  const missing = new Set<string>()
  const next = new Map(files)
  const paths = [...new Set(edits.map((e) => e.file))]
  if (new Set(paths.map((p) => p.toLowerCase())).size !== paths.length) refuse('Conflicting paths.')
  for (const [index, e] of edits.entries()) {
    const label = 'Edit ' + (index + 1) + ' of ' + edits.length + ' was rejected. '
    const repair = ' Use repair_edit with index ' + (index + 1)
    const problem = fileProblem(e.file)
    if (problem)
      refuse(label + problem + repair + ' and only the corrected file field to retain the proposed text.')
    const control = /[\u0000\u202a-\u202e\u2066-\u2069]/.exec(e.after)
    if (control) {
      const code = control[0].charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')
      const line = e.after.slice(0, control.index).split(/\r\n?|\n/).length
      refuse(
        label +
          'Remove the invisible control U+' +
          code +
          ' on line ' +
          line +
          ' of the replacement.' +
          repair +
          ' and the corrected after text.',
      )
    }
    let original = next.get(e.file)
    if (original === undefined) {
      if (e.before)
        throw new EditMatchError(
          index,
          'No eligible source matches this file field. Check the relative path. Leave before empty only for new files.',
          label + repair.trimStart() + ' and the exact relative file from the list. ',
        )
      if (!e.after.trim())
        refuse(label + 'A new file needs content.' + repair + ' and a nonempty after field.')
      // A provider can return valid tool JSON with just the doctype left in
      // the HTML field. The JavaScript checks skip that file entirely.
      if (
        /\.html?$/i.test(e.file) &&
        !e.after.replace(/<!--[\s\S]*?-->|<!doctype\s+html\s*>|<\/?(?:html|head|body)\s*>/gi, '').trim()
      )
        refuse(
          label +
            'The new HTML file contains only an empty shell. No page content was received.' +
            repair +
            ' and supply the complete HTML in after, including the body. If needed, use JSON Unicode escapes for angle brackets.',
        )
      checkPath(root, e.file, null, missing)
      next.set(e.file, e.after)
      continue
    }
    const ending = original.includes('\r\n') ? '\r\n' : '\n'
    const before = e.before.replace(/\r?\n/g, ending),
      after = e.after.replace(/\r?\n/g, ending)
    if (before === '[[APPEND_TO_END]]' && !original.includes(before)) {
      next.set(e.file, original + ending + after)
      continue
    }
    const mismatch = matchProblem(original, before, after)
    if (mismatch)
      throw new EditMatchError(
        index,
        mismatch,
        label +
          'Draft retained for this turn.' +
          repair +
          ' and an exact unique before. Omit after to reuse it, or replace both fields. ',
      )
    next.set(
      e.file,
      original.replace(before, () => after),
    )
  }
  // Automatic workers must not execute project-supplied Prettier configs or plugins.
  if (!skipFormat) await formatPatchedFiles(root, next, paths, signal)
  const changes = paths.map((file) => ({ file, before: files.get(file) ?? null, after: next.get(file)! }))
  for (const f of changes) {
    if (
      f.before === f.after ||
      !f.after.trim() ||
      sensitiveText(f.after) ||
      Buffer.byteLength(f.after) > 2 * 1024 * 1024
    )
      refuse('Empty, sensitive, oversized or unchanged file.')
    if (!copy) checkPath(root, f.file, f.before, missing)
  }
  const diffs = changes.map((f) =>
    createTwoFilesPatch(
      f.before === null ? '/dev/null' : 'a/' + f.file,
      'b/' + f.file,
      f.before ?? '',
      f.after,
      undefined,
      undefined,
      { context: 4, timeout: 1500 },
    ),
  )
  if (diffs.some((part) => !part)) refuse('Unable to display the entire diff. Use a smaller change.')
  const diff = diffs.join('\n')
  if (!diff.trim() || diff.length > 200000) refuse('Use a smaller change.')
  const a = await checks(files, signal, compareBaseline),
    b = await checks(next, signal, compareBaseline)
  // During YOLO integration, compare the diagnostic site as well as its type.
  // Allow unchanged lines to move but never exchange an old failure for a new one.
  const sites = new Map<string, number>()
  const keys = (sources: Map<string, string>) => {
    const lines = new Map<string, string[]>()
    return (f: (typeof a.findings)[number]) => {
      if (!compareBaseline) return JSON.stringify([f.code, f.file, f.title])
      if (!lines.has(f.file)) lines.set(f.file, sources.get(f.file)?.split(/\r\n?|\n/) ?? [])
      const line = lines.get(f.file)?.[f.line - 1] ?? ''
      if (!sites.has(line)) sites.set(line, sites.size)
      return JSON.stringify([f.code, f.file, f.title, f.column, sites.get(line)])
    }
  }
  const beforeKey = keys(files),
    afterKey = keys(next)
  const previous = new Map<string, number>()
  for (const f of a.findings) {
    const key = beforeKey(f)
    previous.set(key, (previous.get(key) ?? 0) + 1)
  }
  const added = b.findings.filter((f) => {
    const key = afterKey(f)
    const left = previous.get(key) ?? 0
    if (!left) return true
    previous.set(key, left - 1)
    return false
  })
  const rows = b.checks.map((c) => ({
    name: c.name,
    before: a.checks.find((i) => i.name === c.name)?.status ?? 'absent',
    after: c.status,
    detail: c.detail,
  }))
  const incomplete =
    compareBaseline && (a.scanTruncated || b.scanTruncated) && b.checks.some((c) => c.status === 'failed')
  const worse =
    incomplete ||
    added.length > 0 ||
    rows.some((r) => r.after === 'failed' && r.before !== 'failed') ||
    a.checks.some(
      (c) => c.status === 'passed' && !b.checks.some((r) => r.name === c.name && r.status === 'passed'),
    )
  // Let the proposing worker diagnose the candidate in memory. Keep the
  // additional details out of saved patches and never stage a partial comparison.
  if (!incomplete && added.length) onFindings?.(added)
  const notes = [
    ...new Set([
      ...(a.partial || b.partial ? ['Check coverage was partial.'] : []),
      ...(incomplete ? ['The source scan was incomplete. Existing failures could not be compared.'] : []),
      ...added.slice(0, 6).map((f) => f.file + ' · ' + f.line + ' · ' + f.title),
    ]),
  ]
  return {
    root,
    directories: [...missing],
    files: changes,
    diff,
    paths,
    baseline: a.findings.length,
    candidate: b.findings.length,
    notes,
    checks: rows,
    blocked: worse ? 'New diagnostics or lost coverage. Ask for a revised draft.' : undefined,
    state: 'pending',
  }
}
// Legacy steering archived the displayed diff but discarded the write payload.
// Only a complete creation diff has a known, verifiable baseline (no file).
export async function recoverNewDraft(
  root: string,
  files: Map<string, string>,
  prior: Pick<CodePatch, 'paths' | 'diff'>,
  signal: AbortSignal,
): Promise<CodePatch> {
  signal.throwIfAborted()
  const invalid = 'This archived draft cannot be safely restored. Ask for a fresh draft.'
  try {
    const { paths, diff } = z
      .object({
        paths: z.array(edit.shape.file).min(1).max(32),
        diff: z.string().min(1).max(200000),
        copy: z.undefined().optional(),
      })
      .parse(prior)
    if (Buffer.from(diff).toString('utf8') !== diff) refuse(invalid)
    const current = pathIndex(files)
    const targets = new Set(paths.map((file) => file.toLowerCase()))
    if (targets.size !== paths.length) refuse(invalid)
    const parts = parsePatch(diff)
    if (parts.length !== paths.length) refuse(invalid)
    const edits = parts.map((part, i) => {
      const file = paths[i]
      const key = file.toLowerCase()
      const hunk = part.hunks[0]
      if (
        fileProblem(file) ||
        current.has(key) ||
        [...targets].some((target) => key.startsWith(target + '/')) ||
        part.oldFileName !== '/dev/null' ||
        part.newFileName !== 'b/' + file ||
        part.hunks.length !== 1 ||
        hunk.oldStart !== 1 ||
        hunk.oldLines !== 0 ||
        hunk.newStart !== 1 ||
        hunk.newLines < 1
      )
        refuse(invalid)
      // The parser keeps CRs on source lines. Never rewrite them to match
      // this host's line endings or add a trailing newline to the payload.
      const after = applyPatch('', part, { autoConvertLineEndings: false })
      if (after === false) refuse(invalid)
      return { file, before: '', after }
    })
    const patch = await preparePatch(root, files, { edits }, signal)
    signal.throwIfAborted()
    // parsePatch accepts arbitrary metadata and trailing prose. Accept only
    // the exact canonical diff produced by the checked proposal.
    if (patch.blocked || patch.diff !== diff) refuse(invalid)
    // Checks run asynchronously. A destination can appear in the meantime.
    const missing = new Set<string>()
    for (const file of paths) checkPath(root, file, null, missing)
    if (JSON.stringify([...missing]) !== JSON.stringify(patch.directories)) refuse(invalid)
    patch.previewable = files.has('index.html') || paths.includes('index.html')
    return patch
  } catch {
    signal.throwIfAborted()
    // Diff parser errors may contain an entire source line or a private path.
    refuse(invalid)
  }
}
export function lookup(files: Map<string, string>, name: string, args: unknown) {
  if (name === 'read_source') {
    const { file, line } = specs.read_source[1].parse(args)
    const contents = files.get(file)
    if (contents === undefined)
      refuse(
        'This file is outside the eligible source list. Read a listed relative path or propose a new file with an empty before field.',
      )
    const lines = contents.split('\n')
    if (line > lines.length) refuse(file + ' ends at line ' + lines.length + '.')
    let end = Math.min(lines.length, line + 999)
    let data = lines.slice(line - 1, end).join('\n')
    if (data.length > 65000) {
      const offset = data.lastIndexOf('\n', 65000)
      if (offset < 1) refuse('Single line is too long. Use search_source for a shorter excerpt.')
      data = data.slice(0, offset)
      end = line - 1 + data.split('\n').length
    }
    const label = 'Read ' + file + ' · lines ' + line + '–' + end + ' of ' + lines.length
    return {
      label,
      text: label + (end < lines.length ? ' · continue at ' + (end + 1) : ' · end of file') + '\n' + data,
    }
  }
  const { query } = specs.search_source[1].parse(args)
  const hits: string[] = []
  for (const [file, source] of files) {
    let n = 0
    for (const line of source.split('\n')) {
      n++
      const index = line.indexOf(query)
      if (index !== -1) {
        const start = Math.max(0, index - 110)
        hits.push(file + ':' + n + ' ' + line.slice(start, start + Math.max(350, query.length + 150)))
      }
      if (hits.length === 40) break
    }
    if (hits.length === 40) break
  }
  return { label: 'Searched source · ' + hits.length + ' matches', text: hits.join('\n') || 'No matches' }
}
