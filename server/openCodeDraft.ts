import type { AgentLimits, Conversation } from '../chat'
import { preparePatch } from './chatCode'
import { ModelError } from './modelStream'
import { createOpenCodeActions } from './openCodeActions'
import { startOpenCodeMcp } from './openCodeMcp'
import { openCodeConfig } from './openCodeConfig'
import { openCodeGateway } from './openCodeGateway'
import { startOpenCode } from './openCodeProcess'
import { runOpenCodeSession } from './openCodeSession'
import { createOpenCodeSnapshot } from './openCodeSnapshot'

export type OpenCodeSteer = (text: string) => Promise<void>
type Options = Pick<Parameters<typeof openCodeGateway>[0], 'reserve' | 'onStep' | 'allowEdits'> & {
  chat: Conversation
  root: string
  history: string
  masked: Set<string>
  setSteer: (send?: OpenCodeSteer) => void
  files: Map<string, string>
  signal: AbortSignal
  limits: AgentLimits
  update: () => void
}

// A complete engine run owns one profile, one gateway and one disposable copy.
// Stop and provider errors tear down only this turn, including nested workers.
export async function openCodeTurn(options: Options) {
  const { chat, root, files, signal, limits, reserve, onStep, allowEdits, update } = options
  const t = chat.turns.at(-1)!
  const live =
    t.allowAgentEdits || t.allowAgentShell || t.shell
      ? { prefix: 'laserlab_', allowEdits: !!t.allowAgentEdits, allowShell: !!(t.allowAgentShell || t.shell) }
      : undefined
  t.status = live ? 'Preparing OpenCode' : 'Preparing OpenCode draft'
  const abort = new AbortController()
  const running = AbortSignal.any([abort.signal, signal])
  let failure: Error | undefined
  let snapshot: Awaited<ReturnType<typeof createOpenCodeSnapshot>> | undefined
  let actions: ReturnType<typeof createOpenCodeActions> | undefined
  let bridge: Awaited<ReturnType<typeof startOpenCodeMcp>> | undefined
  try {
    // For direct access OpenCode has an empty workspace. LaserLab owns the
    // only path to the project, including validation, attribution and undo.
    snapshot = await createOpenCodeSnapshot(live ? new Map() : files, signal)
    const { dir, home } = snapshot
    if (live) {
      actions = createOpenCodeActions({
        chat,
        root,
        files,
        masked: options.masked,
        signal: running,
        allowEdits: live.allowEdits,
        allowShell: live.allowShell,
        update,
      })
      bridge = await startOpenCodeMcp({ signal: running, tools: actions.tools, call: actions.call })
      onStep(
        'OpenCode actions',
        [live.allowEdits && 'Direct edits', live.allowShell && 'Shell'].filter(Boolean).join(' \u00b7 '),
      )
    } else
      onStep(
        'OpenCode draft',
        snapshot.files.size +
          ' source files in a temporary copy · ' +
          (allowEdits ? 'Review before applying' : 'Read only'),
      )
    const gateway = await openCodeGateway({
      chat,
      dir,
      root,
      live,
      ...limits,
      signal: running,
      allowEdits,
      reserve,
      onStep,
      onError(e) {
        failure ??= e
        abort.abort()
      },
    })
    try {
      const config = openCodeConfig(gateway.baseURL, gateway.apiKey, limits.depth, allowEdits, bridge)
      const service = await startOpenCode({ dir, home, project: root, config, signal: running }).catch(
        (e) => {
          signal.throwIfAborted()
          throw new ModelError(
            e instanceof Error && e.message.startsWith('OpenCode ')
              ? e.message
              : 'Could not start the private OpenCode service.',
          )
        },
      )
      try {
        t.status = 'Running OpenCode'
        onStep('OpenCode connected', 'Local session · Laser Blue')
        await runOpenCodeSession({
          service,
          config,
          dir,
          home,
          turn: t,
          signal: running,
          update,
          actions,
          history: options.history,
          setSteer: options.setSteer,
          onStep,
        })
      } finally {
        abort.abort()
        await service.close()
      }
    } finally {
      await gateway.close()
    }
    signal.throwIfAborted()
    if (failure) throw failure
    if (t.job?.state === 'blocked' || t.job?.state === 'limited') return
    if (live) {
      t.status = 'Complete'
      return
    }
    const edits = await snapshot.changes()
    if (edits.length && !allowEdits)
      throw new ModelError('The read-only OpenCode copy changed. No draft was imported.')
    if (edits.length) {
      t.status = 'Checking OpenCode draft'
      onStep(t.status, edits.length + ' changed files · original untouched')
      // Run LaserLab checks without loading formatter plugins from the project.
      const patch = await preparePatch(root, files, { edits }, signal, false, true)
      signal.throwIfAborted()
      t.patch = patch
      t.status = patch.blocked ? 'Draft blocked' : 'Draft ready'
    } else t.status = 'Complete'
  } catch (e) {
    signal.throwIfAborted()
    if (failure) throw failure
    if (e instanceof ModelError) throw e
    throw new ModelError(
      live
        ? 'OpenCode could not finish. Check the activity log for completed actions.'
        : 'OpenCode could not finish the disposable session. The original project was not changed.',
    )
  } finally {
    abort.abort()
    options.setSteer()
    await Promise.allSettled([bridge?.close(), actions?.close()])
    await snapshot
      ?.close()
      .catch(() =>
        onStep('OpenCode cleanup incomplete', 'A private temporary folder could not be removed.', true),
      )
    if (signal.aborted) delete t.patch
  }
}
