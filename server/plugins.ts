import { createHash } from 'node:crypto'
import { isUtf8 } from 'node:buffer'
import { lstat, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { getQuickJS, type QuickJSHandle } from 'quickjs-emscripten'

export type PluginTool = {
  plugin: string
  tool: string
  defName: string
  description: string
  parameters: Record<string, unknown>
}

export function pluginToolDefs(tools: PluginTool[]): Array<{
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}> {
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.defName,
      description: tool.description + '\n(Plugin: ' + tool.plugin + ')',
      parameters: tool.parameters,
    },
  }))
}

const PLUGIN_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/
const TOOL_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/
const PLUGIN_DIRS = [
  ['.laserlab', 'plugins'],
  ['.opencode', 'plugins'],
] as const
const MAX_FILES = 20
const MAX_TOOLS = 40
const MAX_TOOLS_PER_PLUGIN = 200
const MAX_FILE_BYTES = 64 * 1024
const MAX_SNAPSHOT_CHARS = 1024 * 1024
const MAX_ENVELOPE_CHARS = 256 * 1024
const MAX_DESCRIPTION_CHARS = 300
const MAX_ERROR_CHARS = 200
const MAX_ERRORS = 100
const MAX_DEF_NAME_CHARS = 64
const MEMORY_LIMIT = 16 * 1024 * 1024
const STACK_LIMIT = 384 * 1024
const META_TIMEOUT_MS = 1500
const CALL_TIMEOUT_MS = 3000
const MAX_PENDING_JOBS = 4096

// The prelude closes over pristine intrinsics before any plugin code runs and
// returns only functions. Plugin code never receives a host function, module
// loader, timer or Node global. Results cross the boundary strictly as JSON
// strings stored in QuickJS values.
const SANDBOX_PRELUDE = String.raw`
(function () {
  'use strict'
  var g = globalThis
  var stringify = JSON.stringify
  var parse = JSON.parse
  var isArray = Array.isArray
  var trim = String.prototype.trim
  var slice = String.prototype.slice
  var args = null

  function pluginObject() {
    try {
      var p = g.plugin
      if (!p || (typeof p !== 'object' && typeof p !== 'function')) return null
      return p
    } catch (e) {
      return null
    }
  }
  function errorMessage(e) {
    try {
      if (e && typeof e === 'object') {
        var m = e.message
        if (typeof m === 'string') return m
      }
      if (typeof e === 'string') return e
      return String(e)
    } catch (_) {
      return 'error'
    }
  }
  function clip(text, limit) {
    try {
      return slice.call(text, 0, limit)
    } catch (_) {
      return ''
    }
  }
  function success(value) {
    try {
      if (typeof value === 'string') {
        return stringify({ ok: true, value: clip(trim.call(value), 20000) })
      }
      var serialized = stringify(value)
      if (typeof serialized !== 'string') serialized = 'null'
      return stringify({ ok: true, value: clip(serialized, 20000) })
    } catch (e) {
      return stringify({ error: 'throw', message: clip(errorMessage(e), 500) })
    }
  }
  function failure(e) {
    return stringify({ error: 'throw', message: clip(errorMessage(e), 500) })
  }
  function snapshot() {
    try {
      var p = pluginObject()
      if (!p) return stringify({ missing: true })
      var raw = p.tools
      var out = []
      if (!isArray(raw)) return stringify({ failed: true })
      {
        for (var i = 0; i < raw.length && i < 200; i++) {
          var t = raw[i]
          if (!t || typeof t !== 'object') {
            out.push({ invalid: true })
            continue
          }
          try {
            var hasRun = typeof t.run === 'function'
            var params = null
            try {
              var pj = stringify(t.parameters)
              if (typeof pj === 'string') params = pj
            } catch (pe) {
              params = null
            }
            out.push({ name: t.name, description: t.description, parameters: params, hasRun: hasRun })
          } catch (te) {
            out.push({ invalid: true })
          }
        }
      }
      return stringify({ name: p.name, tools: out })
    } catch (e) {
      return stringify({ failed: true })
    }
  }
  function setArgs(raw) {
    try {
      args = parse(raw)
      return true
    } catch (e) {
      args = null
      return false
    }
  }
  function call(toolName) {
    try {
      var p = pluginObject()
      if (!p) return stringify({ error: 'plugin' })
      var raw = p.tools
      var found = null
      if (isArray(raw)) {
        for (var i = 0; i < raw.length && i < 200; i++) {
          var t = raw[i]
          if (t && typeof t === 'object' && t.name === toolName) {
            found = t
            break
          }
        }
      }
      if (!found || typeof found.run !== 'function') return stringify({ error: 'tool' })
      var out = found.run(args)
      if (out && (typeof out === 'object' || typeof out === 'function') && typeof out.then === 'function') {
        return out.then(success, failure)
      }
      return success(out)
    } catch (e) {
      return failure(e)
    }
  }
  return { snapshot: snapshot, setArgs: setArgs, call: call }
})()
`

type SnapshotTool = {
  invalid: boolean
  name: unknown
  description: unknown
  parameters: string | null
  hasRun: boolean
}

type Snapshot = {
  name: unknown
  tools: SnapshotTool[]
}

type PluginFile = {
  name: string
  source: string
}

type SandboxFailure = 'timeout' | 'aborted' | 'error'

type CallOutcome =
  | { status: 'ok'; value: string }
  | { status: 'tool-missing' }
  | { status: 'tool-error'; message: string }
  | { status: 'timeout' }
  | { status: 'aborted' }
  | { status: 'error' }

type OpenSandboxResult =
  | {
      ok: true
      meta: Snapshot
      extend: (timeoutMs: number) => void
      call: (toolName: string, argsJson: string) => CallOutcome
      dispose: () => void
    }
  | { ok: false; reason: SandboxFailure }

let quickJsPromise: ReturnType<typeof getQuickJS> | undefined

function quickJs(): ReturnType<typeof getQuickJS> {
  if (!quickJsPromise) {
    quickJsPromise = getQuickJS().catch((error: unknown) => {
      quickJsPromise = undefined
      throw error
    })
  }
  return quickJsPromise
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false
  try {
    const proto: unknown = Object.getPrototypeOf(value)
    return proto === Object.prototype || proto === null
  } catch {
    return false
  }
}

function fail(message: string): string {
  return JSON.stringify({ error: message })
}

function defaultParameters(): Record<string, unknown> {
  return { type: 'object', properties: {} }
}

function sanitizeLine(input: string, max: number): string {
  const firstLine = input.split(/\r\n|\r|\n/, 1)[0] ?? ''
  const cleaned = firstLine
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const text = cleaned || 'unknown error'
  return text.length <= max ? text : text.slice(0, max)
}

function fileLabel(name: string): string {
  const cleaned = name.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim() || 'plugin.js'
  return cleaned.length <= 80 ? cleaned : cleaned.slice(0, 80)
}

function addError(errors: string[], message: string): void {
  if (errors.length >= MAX_ERRORS) return
  errors.push(sanitizeLine(message, MAX_ERROR_CHARS))
}

function makeDefName(plugin: string, tool: string): string {
  const base = ('plugin_' + plugin + '_' + tool).replace(/[^A-Za-z0-9_-]/g, '_')
  if (base.length <= MAX_DEF_NAME_CHARS) return base
  const digest = createHash('sha256').update(base).digest('hex').slice(0, 8)
  return base.slice(0, MAX_DEF_NAME_CHARS - 9) + '_' + digest
}

async function discoverPluginFiles(root: string): Promise<PluginFile[]> {
  const files: PluginFile[] = []
  for (const dirParts of PLUGIN_DIRS) {
    if (files.length >= MAX_FILES) break
    const dir = join(root, ...dirParts)
    let dirInfo
    try {
      dirInfo = await lstat(dir)
    } catch {
      continue
    }
    if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) continue
    let names: string[]
    try {
      names = await readdir(dir)
    } catch {
      continue
    }
    names.sort()
    for (const name of names) {
      if (files.length >= MAX_FILES) break
      if (name.startsWith('.') || !name.endsWith('.js')) continue
      const full = join(dir, name)
      let info
      try {
        info = await lstat(full)
      } catch {
        continue
      }
      if (info.isSymbolicLink() || !info.isFile()) continue
      if (info.size > MAX_FILE_BYTES) continue
      let data: Buffer
      try {
        data = await readFile(full)
      } catch {
        continue
      }
      if (data.length > MAX_FILE_BYTES || data.includes(0) || !isUtf8(data)) continue
      files.push({ name, source: data.toString('utf8') })
    }
  }
  return files
}

function parseSnapshot(raw: string): Snapshot | null {
  if (raw.length > MAX_SNAPSHOT_CHARS) return null
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isRecord(data)) return null
  if (data.failed === true || data.missing === true) return null
  if (!Array.isArray(data.tools)) return null
  const rawTools: unknown[] = data.tools
  const tools: SnapshotTool[] = []
  for (const item of rawTools.slice(0, MAX_TOOLS_PER_PLUGIN)) {
    if (!isRecord(item)) {
      tools.push({ invalid: true, name: undefined, description: undefined, parameters: null, hasRun: false })
      continue
    }
    tools.push({
      invalid: item.invalid === true,
      name: item.name,
      description: item.description,
      parameters: typeof item.parameters === 'string' ? item.parameters : null,
      hasRun: item.hasRun === true,
    })
  }
  return { name: data.name, tools }
}

function parseEnvelope(raw: string): CallOutcome {
  if (raw.length > MAX_ENVELOPE_CHARS) return { status: 'error' }
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return { status: 'error' }
  }
  if (!isRecord(data)) return { status: 'error' }
  if (data.ok === true && typeof data.value === 'string') return { status: 'ok', value: data.value }
  if (data.error === 'tool') return { status: 'tool-missing' }
  if (data.error === 'throw' && typeof data.message === 'string')
    return { status: 'tool-error', message: data.message }
  return { status: 'error' }
}

function disposeQuietly(handle: QuickJSHandle | undefined): void {
  if (!handle) return
  try {
    handle.dispose()
  } catch {
    /* already disposed */
  }
}

async function openPluginSandbox(
  source: string,
  filename: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<OpenSandboxResult> {
  if (signal?.aborted) return { ok: false, reason: 'aborted' }
  let qjs
  try {
    qjs = await quickJs()
  } catch {
    return { ok: false, reason: 'error' }
  }
  if (signal?.aborted) return { ok: false, reason: 'aborted' }
  const runtime = qjs.newRuntime()
  runtime.setMemoryLimit(MEMORY_LIMIT)
  runtime.setMaxStackSize(STACK_LIMIT)
  let deadline = performance.now() + timeoutMs
  let timedOut = false
  let aborted = false
  runtime.setInterruptHandler(() => {
    if (signal?.aborted) {
      aborted = true
      return true
    }
    if (performance.now() >= deadline) {
      timedOut = true
      return true
    }
    return false
  })
  const vm = runtime.newContext()
  let snapshotFn: QuickJSHandle | undefined
  let setArgsFn: QuickJSHandle | undefined
  let callFn: QuickJSHandle | undefined
  let disposed = false
  const dispose = () => {
    if (disposed) return
    disposed = true
    disposeQuietly(snapshotFn)
    disposeQuietly(setArgsFn)
    disposeQuietly(callFn)
    snapshotFn = undefined
    setArgsFn = undefined
    callFn = undefined
    try {
      vm.dispose()
    } catch {
      /* already disposed */
    }
    try {
      runtime.dispose()
    } catch {
      /* already disposed */
    }
  }
  const classify = (): CallOutcome => {
    if (aborted) return { status: 'aborted' }
    if (timedOut) return { status: 'timeout' }
    return { status: 'error' }
  }
  const fail = (): OpenSandboxResult => {
    const reason: SandboxFailure = aborted ? 'aborted' : timedOut ? 'timeout' : 'error'
    dispose()
    return { ok: false, reason }
  }
  const readResult = (handle: QuickJSHandle): CallOutcome => {
    const kind = vm.typeof(handle)
    if (kind === 'string') return parseEnvelope(vm.getString(handle))
    if (kind !== 'object') return classify()
    let jobs = 0
    while (runtime.hasPendingJob()) {
      if (aborted || signal?.aborted) return { status: 'aborted' }
      if (timedOut || performance.now() >= deadline) {
        timedOut = true
        return { status: 'timeout' }
      }
      if (jobs >= MAX_PENDING_JOBS) return { status: 'error' }
      const pending = runtime.executePendingJobs(32)
      if (pending.error) {
        pending.error.dispose()
        return classify()
      }
      jobs += pending.value
    }
    if (aborted || signal?.aborted) return { status: 'aborted' }
    if (timedOut) return { status: 'timeout' }
    const state = vm.getPromiseState(handle)
    if (state.type === 'pending') return { status: 'error' }
    if (state.type === 'rejected') {
      state.error.dispose()
      return classify()
    }
    try {
      if (vm.typeof(state.value) === 'string') return parseEnvelope(vm.getString(state.value))
      return classify()
    } finally {
      state.value.dispose()
    }
  }
  try {
    const prelude = vm.evalCode(SANDBOX_PRELUDE, 'laserlab-plugin-sandbox.js', { type: 'global' })
    if (prelude.error) {
      prelude.error.dispose()
      return fail()
    }
    try {
      snapshotFn = vm.getProp(prelude.value, 'snapshot')
      setArgsFn = vm.getProp(prelude.value, 'setArgs')
      callFn = vm.getProp(prelude.value, 'call')
    } finally {
      prelude.value.dispose()
    }
    const snapFn = snapshotFn
    const setterFn = setArgsFn
    const runnerFn = callFn
    if (!snapFn || !setterFn || !runnerFn) return fail()
    const evaluated = vm.evalCode(source, filename, { type: 'global' })
    if (evaluated.error) {
      evaluated.error.dispose()
      return fail()
    }
    evaluated.value.dispose()
    const snap = vm.callFunction(snapFn, vm.undefined)
    if (snap.error) {
      snap.error.dispose()
      return fail()
    }
    let meta: Snapshot | null = null
    try {
      if (vm.typeof(snap.value) === 'string') meta = parseSnapshot(vm.getString(snap.value))
    } finally {
      snap.value.dispose()
    }
    if (!meta) return fail()
    disposeQuietly(snapshotFn)
    snapshotFn = undefined
    const call = (toolName: string, argsJson: string): CallOutcome => {
      if (disposed) return { status: 'error' }
      if (aborted || signal?.aborted) return { status: 'aborted' }
      if (timedOut) return { status: 'timeout' }
      const argsHandle = vm.newString(argsJson)
      try {
        const setResult = vm.callFunction(setterFn, vm.undefined, argsHandle)
        if (setResult.error) {
          setResult.error.dispose()
          return classify()
        }
        setResult.value.dispose()
      } finally {
        argsHandle.dispose()
      }
      const nameHandle = vm.newString(toolName)
      let callResult
      try {
        callResult = vm.callFunction(runnerFn, vm.undefined, nameHandle)
      } finally {
        nameHandle.dispose()
      }
      if (callResult.error) {
        callResult.error.dispose()
        return classify()
      }
      const resultHandle = callResult.value
      try {
        return readResult(resultHandle)
      } finally {
        resultHandle.dispose()
      }
    }
    return {
      ok: true,
      meta,
      extend: (ms: number) => {
        deadline = performance.now() + ms
      },
      call,
      dispose,
    }
  } catch {
    return fail()
  }
}

export async function loadPluginTools(root: string): Promise<{ tools: PluginTool[]; errors: string[] }> {
  const tools: PluginTool[] = []
  const errors: string[] = []
  try {
    const files = await discoverPluginFiles(root)
    if (!files.length) return { tools, errors }
    const usedNames = new Set<string>()
    let full = false
    for (const file of files) {
      if (full || tools.length >= MAX_TOOLS) break
      const label = fileLabel(file.name)
      let opened: OpenSandboxResult
      try {
        opened = await openPluginSandbox(file.source, file.name, META_TIMEOUT_MS)
      } catch {
        opened = { ok: false, reason: 'error' }
      }
      if (!opened.ok) {
        const detail =
          opened.reason === 'timeout'
            ? 'plugin timed out during evaluation'
            : opened.reason === 'aborted'
              ? 'plugin evaluation was cancelled'
              : 'plugin could not be evaluated'
        addError(errors, label + ': ' + detail)
        continue
      }
      try {
        const meta = opened.meta
        if (typeof meta.name !== 'string' || !PLUGIN_NAME_RE.test(meta.name)) {
          addError(errors, label + ': invalid plugin name')
          continue
        }
        const pluginName = meta.name
        for (const rawTool of meta.tools) {
          if (tools.length >= MAX_TOOLS) {
            full = true
            break
          }
          if (rawTool.invalid || typeof rawTool.name !== 'string' || !TOOL_NAME_RE.test(rawTool.name)) {
            addError(errors, label + ': skipped tool with invalid name')
            continue
          }
          const toolName = rawTool.name
          if (!rawTool.hasRun) {
            addError(errors, label + ': tool ' + toolName + ' is missing a run function')
            continue
          }
          const rawDescription = typeof rawTool.description === 'string' ? rawTool.description.trim() : ''
          const description = (rawDescription || 'Tool ' + toolName + ' from plugin ' + pluginName).slice(
            0,
            MAX_DESCRIPTION_CHARS,
          )
          let parameters = defaultParameters()
          if (rawTool.parameters !== null && rawTool.parameters.length <= MAX_SNAPSHOT_CHARS) {
            try {
              const parsed: unknown = JSON.parse(rawTool.parameters)
              if (isPlainObject(parsed)) parameters = parsed
            } catch {
              /* default parameters */
            }
          }
          const defName = makeDefName(pluginName, toolName)
          if (usedNames.has(defName)) continue
          usedNames.add(defName)
          tools.push({ plugin: pluginName, tool: toolName, defName, description, parameters })
        }
      } finally {
        opened.dispose()
      }
    }
  } catch {
    addError(errors, 'plugins: could not be loaded')
  }
  return { tools, errors }
}

export async function runPluginTool(
  root: string,
  tool: PluginTool,
  args: unknown,
  signal?: AbortSignal,
): Promise<string> {
  try {
    if (!isPlainObject(args)) return fail('Invalid arguments.')
    let argsJson: string
    try {
      const serialized = JSON.stringify(args)
      if (typeof serialized !== 'string') return fail('Invalid arguments.')
      argsJson = serialized
    } catch {
      return fail('Invalid arguments.')
    }
    const pluginName = typeof tool?.plugin === 'string' ? tool.plugin : ''
    const toolName = typeof tool?.tool === 'string' ? tool.tool : ''
    if (signal?.aborted) return fail('Plugin tool was aborted.')
    let files: PluginFile[]
    try {
      files = await discoverPluginFiles(root)
    } catch {
      files = []
    }
    let pluginFound = false
    for (const file of files) {
      if (signal?.aborted) return fail('Plugin tool was aborted.')
      let opened: OpenSandboxResult
      try {
        opened = await openPluginSandbox(file.source, file.name, META_TIMEOUT_MS, signal)
      } catch {
        opened = { ok: false, reason: 'error' }
      }
      if (!opened.ok) {
        if (opened.reason === 'aborted') return fail('Plugin tool was aborted.')
        continue
      }
      try {
        if (opened.meta.name !== pluginName) continue
        pluginFound = true
        const hasTool = opened.meta.tools.some(
          (entry) => !entry.invalid && entry.hasRun && entry.name === toolName,
        )
        if (!hasTool) continue
        opened.extend(CALL_TIMEOUT_MS)
        const outcome = opened.call(toolName, argsJson)
        switch (outcome.status) {
          case 'ok':
            return outcome.value
          case 'tool-missing':
            return fail('Plugin tool is not available.')
          case 'tool-error':
            return fail('Plugin tool failed: ' + sanitizeLine(outcome.message, MAX_ERROR_CHARS))
          case 'timeout':
            return fail('Plugin tool timed out.')
          case 'aborted':
            return fail('Plugin tool was aborted.')
          default:
            return fail('Plugin tool failed: execution failed.')
        }
      } finally {
        opened.dispose()
      }
    }
    return fail(pluginFound ? 'Plugin tool is not available.' : 'Plugin is not available.')
  } catch {
    return fail('Plugin tool failed.')
  }
}
