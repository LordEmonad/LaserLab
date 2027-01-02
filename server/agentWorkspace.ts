import { resolve, sep } from 'node:path'
import { z } from 'zod'
import type { CodePatch } from '../chat'
import type { RepoFinding } from '../repository'
import { commitPatch, editFormat, EditMatchError, editPlan, preparePatch, type EditPlan } from './chatCode'
import { ModelError } from './modelStream'
import { activeSecrets } from './providerPrivacy'
import { sensitiveText, validateRepository } from './repoSource'

export type AgentStaging = {
  plan?: EditPlan
  missingFile?: { before: string; after: string }
}

// Only a single, otherwise complete edit qualifies. Never infer its target
// from nearby reads or reuse text from an ambiguous or partially valid batch.
const pathless = z.strictObject({
  edits: z.tuple([z.strictObject({ before: z.string().max(100000), after: z.string().max(100000) })]),
})
const pathRetry = z.strictObject({ edits: z.tuple([]), retry_file: z.string().min(1).max(512) })
const stagedRetry = z.strictObject({ edits: z.tuple([]), include_staged: z.literal(true) })

type AgentEditOptions = {
  root: string
  input: unknown
  signal: AbortSignal
  guard: () => void
  save: (patch: CodePatch) => void
  files: Map<string, string>
  projectFiles?: ReadonlyMap<string, string>
  masked: ReadonlySet<string>
  yolo?: boolean
  staging?: AgentStaging
}

function refuse(message: string): never {
  throw new ModelError(message)
}

// Only report known schema fields and a numeric index. Validation errors can
// contain private file names, unknown keys and replacement text.
function checkedPlan(input: unknown) {
  try {
    return editPlan('propose_edits', input)
  } catch (error) {
    if (!(error instanceof z.ZodError)) throw error
    const issue = error.issues[0]
    const [, index, field] = issue.path
    const where = typeof index === 'number' ? 'Edit ' + (index + 1) : 'Edit batch'
    if (issue.code === 'too_big' && issue.path.length === 1)
      refuse('Too many edits. Use at most 32 edits per batch, including staged edits. Nothing was written.')
    if (field === 'file' || field === 'before' || field === 'after') {
      const reason =
        field === 'file'
          ? 'a nonempty relative path of at most 512 characters'
          : 'a string of at most 100,000 characters'
      refuse(
        where +
          ' needs ' +
          field +
          ' as ' +
          reason +
          '. Nothing was written. Resubmit the complete batch. ' +
          editFormat,
      )
    }
    refuse(
      where + ' is invalid. Nothing was written. Submit an edits array of 1 to 32 objects. ' + editFormat,
    )
  }
}

function checkText(text: string, secrets: string[]) {
  if (sensitiveText(text) || secrets.some((key) => text.includes(key)))
    refuse('Leave credentials and credential-bearing files untouched.')
  if (/[\0\ud800-\udfff]/u.test(text)) refuse('Use valid UTF-8 source text.')
}

function typeIssue(finding: RepoFinding) {
  return /^TS\d+$/.test(finding.code)
}

// repoCompiler supplies fixed, curated hints. Never relay a compiler message,
// a source line, or literal values. The only code we quote is a short identifier
// at the exact diagnostic column that the worker supplied in its replacement.
function repairHint(f: RepoFinding, plan: EditPlan, changes: NonNullable<CodePatch['files']>) {
  const index = plan.edits.findIndex((e) => e.file === f.file)
  const path = index < 0 ? 'Other source' : f.file.length > 120 ? 'Edit ' + (index + 1) : f.file
  const site = path + ':' + f.line + (f.column ? ':' + f.column : '')
  if (!typeIssue(f)) return site + ' ' + f.title
  const change = changes.find((item) => item.file === f.file)
  const line = change?.after.split(/\r\n?|[\n\u2028\u2029]/, f.line)[f.line - 1]
  const name = f.column && line?.slice(f.column - 1).match(/^[A-Za-z_$][\w$]{0,30}(?![\w$])/)?.[0]
  const label =
    name &&
    !/(?:secret|passw|token|cookie|api_?key|auth|credential)/i.test(name) &&
    plan.edits.some((e) => e.file === f.file && e.after.includes(name))
      ? ' at ' + name
      : ''
  return site + ' ' + f.code + ' ' + f.title + label + '. ' + f.detail
}

export async function applyAgentEdits(opts: AgentEditOptions): Promise<string> {
  const { root, files, masked, signal, guard, save } = opts
  signal.throwIfAborted()
  // Validate against the latest checked changes to dependencies, but keep
  // each edited path pinned to this worker's private version.
  const original = new Map(opts.projectFiles ?? files)
  const secrets = activeSecrets()
  const protectedFiles = new Set([...masked].map((file) => file.toLowerCase()))
  let patch: CodePatch
  let plan: EditPlan
  let stagedBase: EditPlan | undefined
  let findings: readonly RepoFinding[] = []
  try {
    // Only the same worker can opt back in, on its very next edit. Reparse
    // the entire batch, preserving size limits and snapshot conflict checks.
    const previous = opts.staging?.plan
    const missingFile = opts.staging?.missingFile
    if (opts.staging) {
      delete opts.staging.plan
      delete opts.staging.missingFile
    }
    let input = opts.input
    if (input && typeof input === 'object' && 'retry_file' in input) {
      const retry = pathRetry.safeParse(input)
      if (!retry.success || !missingFile) refuse('No matching missing-file repair. Resubmit a complete edit.')
      // Re-enter normal validation, including path, snapshot, privacy and all compiler checks.
      input = { edits: [{ file: retry.data.retry_file, ...missingFile }] }
    } else if (opts.staging) {
      const pending = pathless.safeParse(input)
      if (pending.success) {
        const { before, after } = pending.data.edits[0]
        checkText(before, secrets)
        checkText(after, secrets)
        guard()
        opts.staging.missingFile = { before, after }
        return JSON.stringify({
          error:
            'Edit 1 is missing file. Nothing written. Your next apply_edits can reuse this single edit with {"edits":[],"retry_file":"relative/path.ts"}. Supply the exact intended path. Otherwise resubmit a complete batch.',
        })
      }
    }
    if (input && typeof input === 'object' && 'include_staged' in input) {
      const { include_staged, ...rest } = input
      if (typeof include_staged !== 'boolean') refuse('Use a boolean for include_staged.')
      if (include_staged) {
        // Another worker may have supplied the dependency since the last call.
        // Retry the proposal, never a cached patch or a prior check result.
        const corrections = stagedRetry.safeParse(input).success ? [] : checkedPlan(rest).edits
        if (!previous) refuse('No staged edits remain. Submit a complete batch.')
        stagedBase = previous
        input = { edits: [...previous.edits, ...corrections] }
      } else input = rest
    }
    plan = checkedPlan(input)
    for (const { file, before, after } of plan.edits) {
      if (original.get(file) !== files.get(file))
        refuse('Another agent changed this file. Leave it for the parent to reconcile.')
      if (protectedFiles.has(file.toLowerCase())) refuse('Leave masked files untouched.')
      checkText(file, secrets)
      checkText(original.get(file) ?? '', secrets)
      checkText(before, secrets)
      checkText(after, secrets)
    }
    if ((await validateRepository(root, true)) !== root) refuse('The project folder changed.')
    signal.throwIfAborted()
    patch = await preparePatch(root, original, plan, signal, false, true, opts.yolo, (added) => {
      findings = added
    })
  } catch (error) {
    signal.throwIfAborted()
    // An incorrect follow-up anchor must not consume an otherwise valid
    // staged batch. Never retain the failed attempt or re-stage a base that
    // itself no longer matches. Every retry goes through all checks above.
    if (
      opts.staging &&
      stagedBase &&
      error instanceof EditMatchError &&
      error.index >= stagedBase.edits.length
    ) {
      guard()
      opts.staging.plan = stagedBase
      return JSON.stringify({
        error:
          'Correction ' +
          (error.index - stagedBase.edits.length + 1) +
          ' failed. ' +
          error.hint +
          ' Nothing written. Only the original staged batch remains. Retry all corrections against that version on your next apply_edits with include_staged=true.',
      })
    }
    if (error instanceof ModelError) throw error
    refuse('Could not validate this edit. Check the project and submit exact source changes.')
  }
  signal.throwIfAborted()
  const changes = patch.files
  const failed = patch.checks.filter((c) => c.after === 'failed')
  // An isolated compiler cannot see host dependencies or omitted private files.
  // Only an explicit YOLO job can carry forward pre-existing type/import errors.
  const existing = failed.filter(
    (c) =>
      opts.yolo && c.before === 'failed' && (c.name === 'TypeScript types' || c.name === 'Relative imports'),
  )
  if (!changes?.length || patch.copy || patch.blocked || failed.length !== existing.length) {
    const types = findings.some(typeIssue)
    const details = [
      ...failed.map((c) => c.name + (c.before === 'failed' ? ' (also failed before)' : '')),
      ...(types ? findings.slice(0, 6).map((f) => repairHint(f, plan, changes ?? [])) : patch.notes),
    ]
      .filter((s) => !sensitiveText(s))
      .slice(0, 6)
      .join(' · ')
      .slice(0, 650)
    const stageable =
      findings.length > 0 &&
      findings.every((f) => f.code === 'import-missing' || typeIssue(f)) &&
      failed.every(
        (c) =>
          c.before === 'failed' ||
          c.name === 'Relative imports' ||
          (types && (c.name === 'TypeScript types' || c.name === 'JavaScript and TypeScript syntax')),
      )
    if (opts.staging && stageable && plan.edits.length < 32) {
      // A key can straddle two replacement boundaries. Check the complete
      // candidate before retaining even a private, uncommitted batch.
      for (const { after } of changes ?? []) checkText(after, secrets)
      guard()
      opts.staging.plan = plan
      const imports = findings.some((f) => f.code === 'import-missing')
      return JSON.stringify({
        error:
          (imports ? 'Unresolved local imports. ' : '') +
          (types ? 'TypeScript checks failed. ' : '') +
          'Nothing written. Edits staged until your next apply_edits. ' +
          'After another worker supplies dependencies, recheck and apply with {"edits":[],"include_staged":true} without resending this batch. ' +
          'For changes, use include_staged=true with only missing dependencies or short exact before/after fixes to the staged version. Omit it to replace the batch.',
        paths: patch.paths,
        details,
      })
    }
    refuse('Checks failed or coverage regressed. No files were changed.' + (details ? ' ' + details : ''))
  }
  if (existing.length)
    patch.notes.push(
      'Existing failures remain in the isolated checks. Verify the project with its own tools.',
    )
  // Recheck the complete text. A credential can straddle replacement
  // boundaries, or a configured key can change while the checks run.
  for (const { file, before, after } of changes) {
    if ((files.get(file) ?? null) !== before) refuse('The source changed. Start from a fresh snapshot.')
    checkText(file, secrets)
    checkText(before ?? '', secrets)
    checkText(after, secrets)
  }
  const passed = patch.checks.filter((c) => c.after === 'passed').length
  const skipped = patch.checks.filter((c) => c.after === 'skipped').length
  if (!passed && patch.paths.some((file) => /\.(?:[cm]?[jt]s|[jt]sx|jsonc?)$/i.test(file)))
    refuse('Source checks did not run. No files were changed.')
  // No await between the live permission check, byte-checked write and
  // persistence of the full undo payload. Sibling commits cannot interleave.
  guard()
  signal.throwIfAborted()
  commitPatch(root, patch, 'apply')
  try {
    save(patch)
  } catch {
    try {
      undoAgentEdit(root, patch)
    } catch {
      refuse('Could not save the undo record or safely restore the files. Check the project before retrying.')
    }
    refuse('Could not save the undo record. The original files were restored.')
  }
  for (const { file, after } of changes) files.set(file, after)
  return JSON.stringify({
    status: 'applied',
    paths: patch.paths,
    passed,
    skipped,
    ...(existing.length
      ? {
          existingFailures: existing.map((c) => c.name),
          warning: 'Pre-existing diagnostics remain. Verify with the project’s own checks.',
        }
      : !passed
        ? { checks: 'no applicable checks' }
        : {}),
  })
}

export function undoAgentEdit(root: string, patch: CodePatch) {
  if (patch.copy || !patch.files?.length || root !== resolve(root))
    refuse('This agent edit cannot be undone.')
  // commitPatch checks each file and its parents. Also constrain the stored
  // empty-directory cleanup list to ancestors of files this patch created.
  const allowed = new Set<string>()
  for (const { file, before } of patch.files) {
    if (before !== null) continue
    const parts = file.split('/')
    parts.pop()
    while (parts.length) {
      allowed.add(parts.join(sep))
      parts.pop()
    }
  }
  if (patch.directories?.some((dir) => !allowed.has(dir))) refuse('Invalid undo directory.')
  commitPatch(root, patch, 'undo')
}
