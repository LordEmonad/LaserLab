import { resolve, sep } from 'node:path'
import type { CodePatch } from '../chat'
import { commitPatch, editPlan, preparePatch } from './chatCode'
import { ModelError } from './modelStream'
import { activeSecrets } from './providerPrivacy'
import { sensitiveText, validateRepository } from './repoSource'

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
}

function refuse(message: string): never {
  throw new ModelError(message)
}

function checkText(text: string, secrets: string[]) {
  if (sensitiveText(text) || secrets.some((key) => text.includes(key)))
    refuse('Leave credentials and credential-bearing files untouched.')
  if (/[\0\ud800-\udfff]/u.test(text)) refuse('Use valid UTF-8 source text.')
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
  try {
    const plan = editPlan('propose_edits', opts.input)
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
    patch = await preparePatch(root, original, plan, signal, false, true, opts.yolo)
  } catch (error) {
    signal.throwIfAborted()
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
    const details = [
      ...failed.map((c) => c.name + (c.before === 'failed' ? ' (also failed before)' : '')),
      ...patch.notes,
    ]
      .filter((s) => !sensitiveText(s))
      .slice(0, 6)
      .join(' · ')
      .slice(0, 650)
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
