import { defaultAdapter } from './ecosystemMap'
import { claim } from './lease'
import { randomUUID } from 'node:crypto'
import { ecosystem, validateSource } from './isolation'
import { enqueue, evidenceDir } from './jobs'
import { saveProject, projects, read, stream, data, history } from './store'
import { devices, active, issues } from '../shared'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { once } from 'node:events'

if (!claim())
  throw Error('The workspace is open. Use New audit in the app, or stop the app before running this command.')
if (history().some(active))
  throw Error('Another audit is active. Wait for it to finish or restart the server to recover.')
const target = await validateSource(ecosystem[0].path)
let project = projects().find((p) => p.target === target && p.adapter === defaultAdapter)
if (!project) {
  project = {
    id: randomUUID(),
    name: ecosystem[0].name,
    target,
    environment: 'Staged build',
    goals: 'Check accessible navigation, responsive layouts and media playback across screen sizes.',
    adapter: defaultAdapter,
  }
  saveProject(project)
}
const id = enqueue(project, {
  devices,
  repeats: 3,
  models: [],
  effort: 'medium',
  source: false,
  vision: false,
  optimize: true,
})
console.log('Local audit', id)
let last = 0
for (;;) {
  await once(stream, 'update')
  const run = read(id)!
  for (const event of run.events.slice(last)) console.log(event.message)
  last = run.events.length
  if (!active(run)) {
    console.log(
      run.status,
      run.error ?? '',
      issues(run.baseline).map((i) => i.code),
      run.proposals.map((p) => p.verdict ?? p.error),
    )
    if (run.status !== 'completed') process.exitCode = 1
    else {
      const { report } = await import('./report')
      await writeFile(join(data, 'Foundation.html'), await report(run, evidenceDir(id)))
    }
    break
  }
}
