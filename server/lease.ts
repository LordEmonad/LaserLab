import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { data } from './store'

// The application and optional audit command share the workspace. Only one
// queue can own it. SQLite releases the independent lock on process exit.
const lease = new DatabaseSync(join(data, 'worker.sqlite'))
export function claim() {
  try {
    lease.exec('BEGIN EXCLUSIVE')
    return true
  } catch {
    return false
  }
}
