import { issues, type Run } from '../shared'

export const quantity = (count: number, label: string) =>
  count.toLocaleString() + ' ' + label + (count === 1 ? '' : 's')

export function auditSummary(run: Run) {
  const source = run.repository
  const repository = run.project.kind === 'repository' || !!source
  const details: string[] = []
  if (source) {
    details.push(quantity(source.files, 'mapped file'), quantity(source.findings.length, 'source finding'))
  } else if (repository) details.push('No source scan recorded')
  if (run.baseline.length) {
    details.push(
      quantity(run.baseline.length, 'browser sample'),
      quantity(issues(run.baseline).length, 'browser finding'),
    )
  } else if (!repository || run.plan.browserChecks) details.push('No browser samples recorded')
  details.push(quantity(run.proposals.filter((p) => p.verdict?.verified).length, 'verified change'))
  return details.join(' · ')
}
