import type { RepoScan } from '../repository'
import type { Routine } from '../work'
import { CHAT_MODELS } from './model'
import { exemptChat } from '../chatRouting'
import { ModelError } from './modelStream'

const codes = new Map([
  ['package-shape', 'invalid package manifest'],
  ['json-syntax', 'JSON syntax'],
  ['import-case', 'relative import casing'],
  ['import-missing', 'unresolved relative import'],
  ['unit-failed', 'failed QuickJS unit test'],
])

// The worker, run log and project are never prompt text. Even test names and
// check labels can contain private paths or instructions from the repository.
export function routineReview(r: Routine, ...scans: RepoScan[]): Routine | undefined {
  if (!r.failureReview || !scans.some((s) => s.checks.some((c) => c.status === 'failed'))) return
  if (
    r.failureReview !== true ||
    r.mode !== 'verify' ||
    !r.project ||
    !r.target ||
    r.prompt ||
    r.scenario ||
    r.allowGpu ||
    r.mediaKind ||
    !CHAT_MODELS.some((id) => id === r.model) ||
    r.budget === undefined ||
    (exemptChat(r.model) ? r.budget !== 0 : !(r.budget >= 0.01 && r.budget <= 10))
  )
    throw new ModelError('Review the failure summary model, per-run limit and permissions.')
  const counts = new Map<string, number>()
  for (const scan of scans) {
    for (const finding of scan.findings) {
      const code = finding.code
      const label =
        code === 'unit-failed' && /^Unit test \d+ failed an assertion$/.test(finding.title)
          ? 'failed assertion'
          : code === 'unit-failed' && /^Unit test \d+ raised an exception$/.test(finding.title)
            ? 'unit test exception'
            : (codes.get(code) ?? (/^TS[1-9][0-9]{3,4}$/.test(code) ? code : 'other diagnostic'))
      counts.set(label, (counts.get(label) ?? 0) + 1)
    }
  }
  const summary = [...counts]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 16)
    .map(([name, n]) => name + ' × ' + n)
  const prompt = [
    'A scheduled local code check failed. Write a concise triage note in under 150 words.',
    'Explain likely causes for the reported diagnostic categories and which issue to investigate first. Suggest a concrete fix and a way to verify it.',
    counts.has('failed assertion')
      ? 'Assertion failures mean executed tests disagreed with expected results. Start with the behavior under test, shared logic and boundary cases. Unsupported suites are skipped. Do not blame the test engine or suggest weakening assertions.'
      : '',
    'The schedule pauses after a failure. Suggest rerunning local checks before rescheduling.',
    'Only aggregate results are available. Do not invent files or claim to have inspected source. Mention History for file names and line numbers of up to 100 findings. It does not show assertion values or diffs.',
    summary.length ? summary.join(', ') : 'No diagnostic codes were reported.',
    counts.size > 16 || scans.some((s) => s.truncated) ? 'This is a partial report.' : '',
  ]
    .filter(Boolean)
    .join('\n')

  // Rebuild instead of spreading the routine. scheduledPrompt treats either
  // project or target as folder access. Keep the original title private too.
  return {
    id: r.id,
    mode: 'prompt',
    title:
      'Checks · ' +
      new Date().toLocaleString('en-US', {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        second: '2-digit',
      }),
    model: r.model,
    budget: r.budget,
    prompt,
    enabled: false,
    remaining: 0,
    next: r.next,
    rate: 'once',
    missed: 0,
    tz: r.tz,
  }
}
