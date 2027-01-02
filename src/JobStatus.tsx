import { useEffect, useState } from 'react'
import {
  CircleAlert,
  CircleCheck,
  CircleStop,
  Clock3,
  LoaderCircle,
  Repeat2,
  ScanSearch,
  Zap,
} from 'lucide-react'
import type { ChatTurn } from '../chat'
import './jobStatus.css'

type Job = NonNullable<ChatTurn['job']>

const states = {
  working: [LoaderCircle, 'Working'],
  reviewing: [ScanSearch, 'Reviewing'],
  resting: [Clock3, 'Resting'],
  complete: [CircleCheck, 'Complete'],
  blocked: [CircleAlert, 'Blocked'],
  limited: [CircleStop, 'Stopped'],
  stopped: [CircleStop, 'Stopped'],
  failed: [CircleAlert, 'Failed'],
  interrupted: [CircleAlert, 'Interrupted'],
} as const

// A recovered chat can carry the last live job snapshot after the worker is gone.
function displayState(turn: ChatTurn, job: Job) {
  if (turn.status === 'Interrupted') return 'interrupted'
  if (turn.status === 'Stopped') return 'stopped'
  if (turn.end && ['working', 'reviewing', 'resting'].includes(job.state)) {
    if (turn.error || turn.status === 'Failed') return 'failed'
    return turn.status === 'Complete' ? 'complete' : 'interrupted'
  }
  return job.state
}

function duration(seconds: number) {
  const h = Math.floor(seconds / 3600)
  const m = Math.floor(seconds / 60) % 60
  return (h ? h + 'h ' : '') + (m || h ? m + 'm ' : '') + (seconds % 60) + 's'
}

export function JobStatus({ turn, job }: { turn: ChatTurn; job: Job }) {
  const state = displayState(turn, job)
  const [Icon, label] = states[state]
  const [now, tick] = useState(Date.now)
  const running = state === 'working' || state === 'reviewing' || state === 'resting'
  useEffect(() => {
    if (!running) return
    tick(Date.now())
    const timer = window.setInterval(() => tick(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [running])
  const elapsed = Math.max(0, Math.floor(((turn.end ?? now) - turn.start) / 1000))
  const wake = job.wakeAt && Math.ceil((job.wakeAt - now) / 1000)
  const { calls, cost, hold } = turn.usage
  return (
    <section aria-label="Job status" className="jobStatus" data-state={state}>
      <div className="jobModes">
        {job.yolo && (
          <strong className="jobYolo">
            <Zap aria-hidden="true" />
            YOLO
          </strong>
        )}
        {job.persistent && (
          <strong className="jobPersistent">
            <Repeat2 aria-hidden="true" />
            Persistent
          </strong>
        )}
        {job.swarm && <strong className="jobPersistent">Swarm</strong>}
        <span role="status">
          <Icon aria-hidden="true" />
          {label}
        </span>
      </div>
      <div className="jobUsage">
        <div>
          <span>Round {job.round}</span>
          <span>
            {calls} model {calls === 1 ? 'request' : 'requests'}
          </span>
        </div>
        <div>
          <span>
            {hold && !cost ? 'Cost unknown' : '$' + cost.toFixed(6) + (hold ? ' est. so far' : ' est.')}
          </span>
          <time>
            {state === 'interrupted' && !elapsed ? 'Elapsed unknown' : duration(elapsed) + ' elapsed'}
          </time>
        </div>
      </div>
      {state === 'resting' && (
        <div className="jobRest">
          <span role="timer">
            {wake === undefined
              ? 'Waiting for next check'
              : wake > 0
                ? 'Next check in ' + duration(wake)
                : 'Next check due'}
          </span>
          <span>No tokens used while waiting. Steer to wake now.</span>
        </div>
      )}
    </section>
  )
}
