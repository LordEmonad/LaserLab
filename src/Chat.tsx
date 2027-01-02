import { Providers } from './Providers'
import { readAgentDefaults, useAgentDefaults } from './agentDefaults'
import { casualMessage } from '../agentIntent'
import { FortytwoKey } from './FortytwoKey'
import {
  AgentAccessButton,
  AgentAccessSheet,
  AgentJobNotice,
  AgentRequestHint,
  BackgroundNotice,
  isAgentJob,
  readAgentLimits,
  useProjectEngine,
  useLimits,
  type AgentAccess,
} from './AgentLimits'
import { isLocalChat, exemptChat, chatProvider } from '../chatRouting'
import {
  Fragment,
  lazy,
  useMemo,
  useCallback,
  Suspense,
  useEffect,
  useState,
  useRef,
  useLayoutEffect,
  type SetStateAction,
} from 'react'
import {
  RefreshCw,
  ArrowUp,
  ArrowUpRight,
  Paperclip,
  X,
  Plus,
  PanelLeft,
  SquarePen,
  Search,
  FolderOpen,
  FlaskConical,
  Settings2,
  Orbit,
  FileText,
  Square,
  Globe2,
  Check,
  ChevronDown,
  FolderGit2,
  GitBranch,
  CalendarClock,
  ScanLine,
  ImagePlus,
  LoaderCircle,
  MoreHorizontal,
  Download,
  Trash2,
  Pencil,
  ArrowDown,
  SlidersHorizontal,
  LayoutGrid,
  KeyRound,
  Activity,
  Code2,
  MonitorPlay,
  Library,
  Cpu,
} from 'lucide-react'
import type { ControlView } from '../control'
import { previewIntent } from './previewIntent'
import { Preview, type PreviewData } from './Preview'
import { CornerDownLeft, Clock3 } from 'lucide-react'
import { ProjectFiles } from './ProjectFiles'
import { MemoryBadge, useProjectMemory } from './ProjectMemory'
import {
  ProjectAction,
  projectIntent,
  projectDraft,
  projectLabels,
  type ProjectIntent,
} from './projectActions'
import type { Note } from '../work'
import { CompareChat } from './CompareChat'
import { Scale } from 'lucide-react'
import { Brand, Publisher } from './Landing'
import { api, useLab, uid, date, workspaceFunds } from './context'
import { onLiveUpdate } from './liveEvents'
import {
  animateReference,
  creativeHint,
  chatGPTImageRequested,
  reviewDestination,
  needsReview,
  cloudApprovalId,
  directorMessage,
  privateBrief,
  privateDelegation,
  delegationPrivacyReason,
  suggestPriorStill,
  type MediaTarget,
} from '../mediaPlan'
import { recentSong } from '../musicBrief'
import { mediaDefaults, chatMedia } from './mediaDefaults'
import { mediaIntent } from './imgnIntent'
import { availableBudget, studioDefaults, searchCost } from '../shared'
import {
  latestProjectChange,
  agentCommandCounts,
  statusQuestion,
  runSummary,
  useOpenCode as supportsOpenCode,
  chatScope,
  maxUpload,
  type Conversation,
  type ChatList,
  type ChatTurn,
  type Attachment,
  type AgentLimits,
} from '../chat'
import { Turn, download, finishedJobChildren, childLabel, canPrepareResume } from './Turn'
import Optics from './Optics'
import { readAttachment } from './attachments'
import './chat.css'
import './slashMenu.css'
import { ImgnEntry, ImgnDialog } from './ImgnEntry'
import './chatLayout.css'
import { useDrawer } from './useDrawer'
import { useTabDraft } from './tabDrafts'
import { Usage, ToolMenu } from './ToolMenu'
import { ImgnModels, ImgnReview } from './ImgnChat'
import { imgnChoice, imgnHistory, useImgnChat } from './useImgnChat'
import type { Generate, ImgnJob, Model as ImgnModel } from '../imgn'
import './imgnComposer.css'
import './chatPicker.css'
import { Sheet, ControlDialog } from './chat/sheets'
import { CodexChoices, CodexImageReview } from './chat/codex'
import { modes, sessionKey, type ChatDraft, type ChatReturnDraft } from './chat/helpers'
import { EffortPicker, PickerPopover } from './chat/pickers'
import { ChatHistory } from './chat/history'
import { Mic } from 'lucide-react'
import { Team, TeamProgress } from './Team'
import { playIntent } from '../playtest'
import { ModelDiagnostics } from './ModelDiagnostics'
import { ActivityButton } from './Activity'
import { PermissionButton, PermissionSheet, TaskReceipt, usePermissions } from './Permissions'
import { wantsEdit, reviewOnly, agentReviewReason, agentEditsWithoutShell, requestedPreview } from '../pilot'
import { VoicePanel } from './VoicePanel'
import { insertTranscript } from './voice'
import { durationInText } from '../localMedia'
import type { LocalJob, LocalKind } from '../localMedia'
import {
  LocalModels,
  LocalReview,
  LocalTurn,
  DraftTurn,
  localModels,
  type LocalChatJob,
  type LocalRequest,
} from './LocalComposer'
import { ImageGrid, ImageReview, matchingImage, type ImageRequest } from './LocalImages'
import { recentImages } from '../localImages'
import { localRoute, type LocalRoute } from '../localHandoff'
import { readDirection } from './H3Direction'
import { primeRoutine } from './routineDraft'
import { routineIntent, primeNaturalRoutine } from './routineIntent'
import {
  controlIntent,
  browserMission,
  browserSteps,
  browserStepCap,
  type ControlLaunch,
} from './controlIntent'
import {
  commandWords,
  comparisonQuestion,
  delegationIntent,
  navigationIntent,
  teamRequest,
  tools,
  type WorkspaceTool,
} from '../workspaceTools'

const LocalLibrary = lazy(() =>
  import('./LocalLibrary').then(({ LocalLibrary }) => ({ default: LocalLibrary })),
)

let returnDraft: ChatReturnDraft | undefined
export default function Chat({ updateReady }: { updateReady: boolean }) {
  const { state, view, run, go, error, select, modal, refresh } = useLab()
  const discussing = view === 'Discuss audit'
  const [handoff] = useState(
    () =>
      JSON.parse(sessionStorage.getItem('llHandoff') || 'null') as {
        project: string
        prompt?: string
      } | null,
  )
  const [resume] = useState(
    () =>
      (!discussing &&
        !handoff &&
        returnDraft?.workspaceId === state.workspaceId &&
        returnDraft?.id === (sessionStorage.getItem(sessionKey) || '') &&
        returnDraft) ||
      undefined,
  )
  const [notes, pickNotes] = useState<Note[]>(resume?.notes ?? [])
  const [preview, setPreview] = useState<
    PreviewData & { project?: string; pinpoint?: boolean; pendingDraft?: { turn: string; diff: string } }
  >()
  const [cardRev, advanceCard] = useState(0)
  const [projectCard, setProjectCard] = useState<ProjectIntent>()
  const [control, setControl] = useState<ControlLaunch>()
  const [library, showLibrary] = useState<{ jobId?: string }>()
  const [local, pickLocal] = useState<LocalKind | undefined>(resume?.local)
  // Separate client-only cards keep local media out of both online histories.
  const [jobs, setJobs] = useState<LocalChatJob[]>(resume?.jobs ?? [])
  const [startingPreview, starting] = useState(false)
  const previewRequest = useRef(0)
  const [steering, sendingSteer] = useState(false)
  const [queued, setQueued] = useState<{ chat: string; after: string; text: string } | null>(null)
  const [statusTurn, showStatus] = useState('')
  function closePreview() {
    previewRequest.current++
    setPreview(undefined)
    starting(false)
  }
  async function launchPreview(turn?: string, pinpoint = false) {
    if (startingPreview) return
    const seq = ++previewRequest.current
    starting(true)
    warn('')
    try {
      const result = await api<PreviewData>(
        turn ? 'chat/' + id + '/preview' : 'chat/project/' + project + '/preview',
        turn ? { turn } : { embedded: true },
      )
      if (seq === previewRequest.current) {
        const source = turn ? chat?.turns.find((t) => t.id === turn) : undefined
        setPreview({
          ...result,
          pinpoint,
          pendingDraft:
            source?.previewDuringReply && source.patch
              ? { turn: source.id, diff: source.patch.diff }
              : undefined,
          project: turn ? source?.project : project,
        })
        if (window.innerWidth <= 1350 && window.innerWidth > 960) toggle(true)
      } else void api('chat/preview/close', { id: result.id }).catch(() => {})
    } catch (e) {
      if (seq === previewRequest.current) warn((e as Error).message)
    } finally {
      if (seq === previewRequest.current) starting(false)
    }
  }
  function saveDraft() {
    returnDraft = {
      workspaceId: state.workspaceId,
      resumeDraft,
      id,
      prompt,
      files,
      audit,
      project,
      web,
      notes,
      effort,
      model: model.id,
      imgn: imgn.choice,
      local,
      jobs,
      otherDrafts: drafts.current,
    }
  }
  function navigate(destination: string) {
    saveDraft()
    go(destination)
  }
  function studio(checks = false, routines = false) {
    saveDraft()
    if (project) sessionStorage.setItem('llProject', project)
    sessionStorage.setItem('llView', routines ? 'Routines' : checks ? 'Checks' : 'Branches')
    go('Tasks')
  }
  const [id, setID] = useState(discussing || handoff ? '' : sessionStorage.getItem(sessionKey) || '')
  const [chat, setChat] = useState<Conversation>()
  useEffect(() => {
    const pending = preview?.pendingDraft
    if (pending && chat?.turns.find((t) => t.id === pending.turn)?.patch?.diff !== pending.diff)
      closePreview()
  }, [chat, preview])
  const [list, setList] = useState<ChatList>([])
  const [panel, popup] = useState('')
  const { mode: storedGrants, save: grant } = usePermissions(state.workspaceId)
  // A failed send or cancelled resume leaves editable text in the composer.
  // Never silently switch that text to hands-free or a trusted project's YOLO.
  const [resumeDraft, setResumeDraft] = useState(!!resume?.resumeDraft)
  const grants = resumeDraft ? undefined : storedGrants
  const [teamPrompt, setTeamPrompt] = useState('')
  const [teamSize, setTeamSize] = useState<2 | 3>(2)
  const [runChecks, setRunChecks] = useState(false)
  const spokenHandoff = useRef(false)
  const paidRender = useRef<{ turn: string; credits: number; revision: number } | undefined>(undefined)
  const [creditGrant, setCreditGrant] = useState<number>()
  const [studioView, setStudioView] = useState<'studio' | 'gallery'>()
  const [webRequest, setWebRequest] = useState('')
  const [comparePrompt, setComparePrompt] = useState('')
  const [balanceRequest, setBalanceRequest] = useState(false)
  const incoming = useRef<string | undefined>(undefined)
  const [query, filter] = useState('')
  const [searchHits, setSearchHits] = useState<
    { id: string; title: string; updated: number; matches: number; snippet: string }[]
  >([])
  useEffect(() => {
    const term = query.trim()
    if (term.length < 2) {
      setSearchHits([])
      return
    }
    let live = true
    const timer = window.setTimeout(() => {
      api<{ id: string; title: string; updated: number; matches: number; snippet: string }[]>(
        'chat/search?q=' + encodeURIComponent(term),
      )
        .then((hits) => {
          if (live) setSearchHits(Array.isArray(hits) ? hits : [])
        })
        .catch(() => {
          if (live) setSearchHits([])
        })
    }, 180)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [query])
  const { sidebar, toggle, rootRef, drawerProps, triggerProps } = useDrawer('chat')
  const prefs = state.studio?.values ?? studioDefaults
  const resumeTurn = !!(
    resume?.id ||
    resume?.prompt ||
    resume?.files.length ||
    resume?.notes.length ||
    resume?.jobs?.length ||
    resume?.audit
  )
  const [providers, manageProviders] = useState(false)
  const choices = state.chatCatalog ?? state.catalog
  const missing = (id: string) => ({
    ...state.catalog[0],
    id,
    name: id ? chatProvider(id) + ' unavailable' : 'Choose a local model',
  })
  const selected = (id?: string | null) =>
    id
      ? (choices.find((c) => c.id === id) ?? (chatProvider(id) !== 'Fortytwo' ? missing(id) : undefined))
      : undefined
  const preferredModel = () =>
    selected(prefs.chat) ?? selected(localStorage.getItem('laserlab.model')) ?? choices[0] ?? missing('')
  const [chosen, choose] = useState(() => (resumeTurn && selected(resume?.model)) || preferredModel())
  const model =
    choices.find((c) => c.id === chosen.id) ??
    (state.localOnly && !isLocalChat(chosen.id) ? preferredModel() : missing(chosen.id))
  const [codexChoice, setCodexChoice] = useState(() => localStorage.getItem('laserlab.codexModel') || '')
  const [preferGPTImages, preferImages] = useState(
    () => localStorage.getItem('laserlab.codexImages') !== 'no',
  )
  const codexImagesReady =
    !!state.codexImages && !state.localOnly && choices.some((m) => m.id === 'codex/chatgpt')
  const codexModel =
    state.codexModels && model.id === 'codex/chatgpt' && codexChoice ? codexChoice : undefined
  const isFortytwo = chatProvider(model.id) === 'Fortytwo' && !state.localOnly
  const connected = choices.some((c) => c.id === model.id) && (!isFortytwo || state.ready)
  const providerName = chatProvider(model.id)
  const showProviders = () => {
    popup('')
    manageProviders(true)
  }
  const [effort, reason] = useState<string>((resumeTurn && resume?.effort) || prefs.effort)
  const [project, folder] = useState(handoff?.project ?? resume?.project ?? '')
  const [audit, attachRun] = useState(discussing ? run?.id : resume?.audit)
  const [web, online] = useState(resume?.web ?? false)
  const [planMode, setPlanMode] = useState(false)
  const [compacting, setCompacting] = useState(false)
  const [projectCommands, setProjectCommands] = useState<
    { name: string; description: string; template: string }[]
  >([])
  const [commandsFor, setCommandsFor] = useState<string | null>('')
  const [projectAgents, setProjectAgents] = useState<{ name: string; description: string }[]>([])
  const [agent, setAgent] = useState('')
  useEffect(() => setPlanMode(false), [id])
  useEffect(() => {
    setAgent('')
    setCommandsFor('')
    if (!project) {
      setProjectCommands([])
      setProjectAgents([])
      return
    }
    let live = true
    api<{
      commands: { name: string; description: string; template: string }[]
      agents?: { name: string; description: string }[]
    }>('chat/project-rules/' + project)
      .then((r) => {
        if (!live) return
        setProjectCommands(r.commands ?? [])
        setCommandsFor(project)
        setProjectAgents(r.agents ?? [])
      })
      .catch(() => {
        if (!live) return
        setProjectCommands([])
        setCommandsFor(null)
        setProjectAgents([])
      })
    return () => {
      live = false
    }
  }, [project])
  const [skipWeb, setSkipWeb] = useState(false)
  // An open workspace can receive a new UI before its server restarts.
  const supportsWebDefaults = typeof state.studio?.values.webLimit === 'number'
  const webLimit = supportsWebDefaults ? prefs.webLimit : 4
  const handsFreeLimit = Math.min(grants?.webLimit ?? 4, webLimit)
  useEffect(() => setSkipWeb(false), [id, prefs.webDefault])
  function turnOffWeb() {
    online(false)
    setSkipWeb(true)
  }
  const [limits] = useLimits(state.workspaceId)
  const [agentSelection, setAgentSelection] = useState<{ scope: string; value: AgentAccess }>()
  const [goalShortcut, setGoalShortcut] = useState<{ scope: string; name: string; goal: string }>()
  const [backgroundChat, setBackgroundChat] = useState<{ id: string; title: string }>()
  const [prompt, setPrompt] = useState(
    discussing
      ? 'Prioritize the measured failures in this audit. Separate confirmed issues from hypotheses and give me a test plan.'
      : (handoff?.prompt ?? resume?.prompt ?? ''),
  )
  // Programmatic replacements (replay, voice, restored drafts, commands, etc.)
  // must never inherit permissions granted to a previous message.
  const write = useCallback((next: SetStateAction<string>) => {
    setResumeDraft(false)
    setAgentSelection(undefined)
    setGoalShortcut(undefined)
    setPrompt(next)
  }, [])
  const [files, setFiles] = useState<Attachment[]>(resume?.files ?? [])
  const [drag, dragging] = useState(false)
  const [pending, setPending] = useState(false)
  const [loading, opening] = useState(!!id)
  const [toLatest, showArrow] = useState(false)
  const [notice, warn] = useState('')
  const [formError, setError] = useState('')
  const textarea = useRef<HTMLTextAreaElement>(null),
    feed = useRef<HTMLDivElement>(null),
    picker = useRef<HTMLInputElement>(null)
  const follow = useRef(true),
    feedTop = useRef(0),
    feedViewport = useRef({ width: 0, height: 0 }),
    switching = useRef(0)
  const drafts = useRef(resume?.otherDrafts ?? new Map<string, ChatDraft>())
  const last = chat?.turns.at(-1)
  const busy = !!last && !last.end
  const openCodeBusy = busy && last.engine === 'opencode' && !last.job
  const checkingStatus = busy && statusQuestion(prompt)
  const progress = busy && last?.id === statusTurn ? runSummary(last) : undefined
  useEffect(() => showStatus(''), [id, last?.id, busy])
  const [reviewing, setReviewing] = useState<ChatTurn>()
  const [cloudModel, setCloudModel] = useState<ImgnModel>()
  const [writingPlan, setWritingPlan] = useState<MediaTarget>()
  const [bypass, setBypass] = useState('')
  useEffect(() => setBypass(''), [id, prompt])
  const [reviewItem, selectReview] = useState<LocalRoute>()
  const [once, chooseOnce] = useState<'local' | 'imgn'>()
  useEffect(() => chooseOnce(undefined), [id, prompt])
  const supportsDelegation = isFortytwo && !!model.tools && !audit
  const repos = state.projects.filter((p) => p.kind === 'repository')
  const current = repos.find((p) => p.id === project)
  const defaults = useAgentDefaults(state.workspaceId, current)
  const savedModes = defaults.yolo || defaults.persistent || defaults.background
  const casual = casualMessage(prompt)
  const privacyReason = delegationPrivacyReason(prompt)
  const reviewReason = agentReviewReason(prompt)
  const editsWithoutShell = agentEditsWithoutShell(prompt)
  const scopeFor = (modelId: string, role: string) =>
    JSON.stringify([
      state.workspaceId,
      id,
      last?.id,
      modelId,
      project,
      current?.target,
      planMode,
      role,
      audit,
      local,
      defaults,
    ])
  const accessScope = scopeFor(model.id, agent)
  const selectionForMessage = agentSelection?.scope === accessScope ? agentSelection.value : undefined
  // Keep a separately selected edit grant. Never infer it from an earlier YOLO choice.
  const override =
    editsWithoutShell && selectionForMessage
      ? { ...selectionForMessage, yolo: undefined, allowAgentShell: undefined }
      : selectionForMessage
  const continueAgent = override?.continueAgent
  const resumeId = override?.resumeJob
  const recoverySource = useMemo(
    () =>
      resumeId && chat?.id === id
        ? chat.turns.find(
            (turn) =>
              turn.id === resumeId &&
              canPrepareResume(turn) &&
              turn.model === model.id &&
              (turn.project ?? '') === project &&
              (!turn.project || current?.id === turn.project),
          )
        : undefined,
    [resumeId, chat, id, model.id, project, current?.id],
  )
  const hasJobResults = useMemo(
    () =>
      !!recoverySource &&
      (finishedJobChildren(recoverySource).some(
        (worker) => worker.status === 'done' && worker.answer.trim(),
      ) ||
        recoverySource.agents?.some((worker) =>
          worker.changes?.some((patch) => patch.state === 'applied' && patch.paths.length),
        ) ||
        agentCommandCounts(recoverySource).total > 0),
    [recoverySource],
  )
  const priorWorker = useMemo(
    () =>
      continueAgent
        ? chat?.turns.flatMap(finishedJobChildren).find((worker) => worker.id === continueAgent)
        : undefined,
    [chat, continueAgent],
  )
  const recipient = priorWorker ? childLabel(priorWorker) : undefined
  const explicitJob =
    !!continueAgent ||
    !!resumeId ||
    (!casual && !!(override?.yolo || override?.persistent || override?.swarm))
  // An explicit job handles the text as its assignment. Do not infer a media
  // handoff, scheduled action, preview or workspace command from that text.
  const delegate = explicitJob || (supportsDelegation && !local && !privacyReason && delegationIntent(prompt))
  const direct = useMemo(
    () => (delegate ? undefined : localRoute(prompt, chat?.turns, local === 'image')),
    [prompt, chat, local, delegate],
  )
  const songDraft = useMemo(() => (chat && !busy ? recentSong(chat.turns) : undefined), [chat, busy])
  const recentBatch = useMemo(
    () => (chat && !busy && !last?.localDraft ? recentImages(chat.turns) : undefined),
    [chat, busy, last],
  )
  const remaining = recentBatch?.filter((item) => !matchingImage(jobs, item)).length
  const transcript = useMemo(() => {
    const rows: (LocalChatJob | ChatTurn | LocalChatJob[])[] = []
    const ordered = [...(chat?.turns ?? []), ...jobs].sort(
      (a, b) => ('created' in a ? a.created : a.start) - ('created' in b ? b.created : b.start),
    )
    for (const entry of ordered) {
      if ('localOnly' in entry && entry.localOnly) continue
      const prior = rows.at(-1)
      if ('created' in entry && entry.kind === 'image' && prior) {
        if (Array.isArray(prior)) {
          prior.push(entry)
          continue
        }
        if ('created' in prior && prior.kind === 'image') {
          rows[rows.length - 1] = [prior, entry]
          continue
        }
      }
      rows.push(entry)
    }
    return rows
  }, [chat, jobs])
  const explicitLocal = direct?.kind
  const imgn = useImgnChat(
    chat,
    direct || local || delegate ? '' : prompt,
    files,
    resumeTurn ? resume?.imgn : undefined,
    prefs,
    state.studio?.revision,
    prefs.chat === 'imgn' &&
      !project &&
      !audit &&
      !discussing &&
      !web &&
      !local &&
      (!id || last?.imgn?.kind === 'text'),
    once,
  )
  const manualMedia = !!(local || imgn.manual)
  const plannerId = imgn.textChoice
  const delegating = delegate && !manualMedia && !plannerId
  const planner = imgn.models.find((m) => m.kind === 'text' && m.id === plannerId && !m.disabledReason)
  const wantsGPTImages =
    codexImagesReady &&
    model.id === 'codex/chatgpt' &&
    !plannerId &&
    !manualMedia &&
    !once &&
    !direct &&
    chatGPTImageRequested(
      prompt,
      preferGPTImages || (last?.mediaPlan?.via === 'codex' && suggestPriorStill(prompt)),
    )
  const {
    kind,
    target,
    ask: asking,
    route,
  } = delegating
    ? {}
    : chatMedia(prompt, prefs, {
        turns: chat?.turns,
        codexImages: wantsGPTImages,
        local: direct,
        decision: imgn.decision,
        manual: manualMedia,
        online: imgn.enabled,
        plannerReady:
          (!!plannerId && !state.localOnly) ||
          (connected && (model.id !== 'codex/chatgpt' || !!state.codexModels)),
        once,
        keepPrivate: prompt === bypass,
        detected: imgn.kind === 'text' ? undefined : imgn.kind,
      })
  const guided = !!target
  const localKind = route?.kind ?? local
  const plan = reviewing?.mediaPlan
  const retryImage =
    reviewing &&
    jobs.find(
      (j) =>
        j.id === reviewing.id &&
        j.provider === 'codex' &&
        (j.status === 'failed' || j.status === 'cancelled'),
    )
  const priorStills =
    reviewing && plan?.kind === 'image' && !plan.batch
      ? jobs
          .filter(
            (j) => j.kind === 'image' && j.status === 'complete' && !!j.result && j.created < reviewing.start,
          )
          .reverse()
      : []
  const planReference =
    reviewing?.attachments[0]?.image ??
    (plan?.kind === 'video' &&
    reviewing &&
    (animateReference(reviewing.prompt) ||
      /\b(?:this|that|previous|last) (?:image|photo|picture)\b/i.test(reviewing.prompt))
      ? chat?.turns
          .slice(0, chat.turns.indexOf(reviewing))
          .findLast((t) => t.imgn?.kind === 'image' && t.imgn.urls?.length)?.imgn?.urls?.[0]
      : undefined)
  const reviewModel =
    cloudModel ??
    (writingPlan
      ? planner
      : plan
        ? imgn.models.find(
            (m) => m.kind === plan.kind && m.id === imgn.settings?.defaults[m.kind] && !m.disabledReason,
          )
        : imgn.model)
  const reviewWarning =
    plan || writingPlan
      ? !reviewModel
        ? 'Your selected imgnAI model is unavailable. Check the catalog and defaults in Settings.'
        : ''
      : imgn.warning
  const recovered =
    !busy && chat && !last?.localDraft && !jobs.length ? localRoute('Make it', chat.turns) : undefined
  const reviewRoute = reviewItem ?? route
  const reviewKind = reviewRoute?.kind ?? localKind
  const reviewPrompt = reviewRoute?.brief ?? prompt
  const submitting = useRef(false)
  const imgnBusy = busy && !!last?.imgn
  const usingImgn = !localKind && (guided ? !!plannerId : !!imgn.kind) && (!busy || imgnBusy)
  const generating = guided || usingImgn || !!localKind || !!asking
  const disabled = pending || loading || busy
  useEffect(() => setProjectCard(undefined), [id, project])
  // A queued message runs after the current reply finishes, like OpenCode's queue.
  useEffect(() => {
    if (!queued) return
    if (queued.chat !== id) {
      setQueued(null)
      return
    }
    if (busy || pending || loading || steering || !last?.end || last.id !== queued.after) return
    if (prompt === '') {
      write(queued.text)
      return
    }
    if (prompt !== queued.text) {
      // The user typed something else instead; drop the queued message rather than overwrite it.
      setQueued(null)
      return
    }
    setQueued(null)
    void send()
  }, [queued, id, busy, pending, loading, steering, last?.id, last?.end, prompt])
  const [skipTool, setSkipTool] = useState('')
  useEffect(() => setSkipTool(''), [id, prompt])
  const command = commandWords(prompt)
  const nextReview = last?.mediaPlan && needsReview(last, chat?.turns ?? [], jobs) ? last : undefined
  const navigation = navigationIntent(prompt)
  const requestedKind = /\bimage\b/i.test(command)
    ? 'image'
    : /\bvideo\b/i.test(command)
      ? 'video'
      : /\b(?:song|track)\b/i.test(command)
        ? 'music'
        : undefined
  const matchedTool: WorkspaceTool | undefined = delegating
    ? undefined
    : routineIntent(prompt) || (command && routineIntent(command))
      ? 'routines'
      : (projectIntent(command) ??
        controlIntent(prompt) ??
        controlIntent(command) ??
        (navigation === 'review' &&
        (!nextReview || (requestedKind && requestedKind !== nextReview.mediaPlan?.kind))
          ? undefined
          : navigation))
  const [testChoice, chooseTest] = useState<boolean>()
  const [shareProof, setProof] = useState(false)
  useEffect(() => {
    chooseTest(undefined)
    setProof(false)
  }, [model.id, codexModel, project, id, last?.id])
  const mayTest = !!(
    state.playtesting &&
    !delegating &&
    project &&
    !web &&
    !audit &&
    !generating &&
    !manualMedia &&
    !usingImgn &&
    !busy &&
    !disabled &&
    prompt.trim() &&
    choices.find((m) => m.id === model.id)?.tools
  )
  // An explicit preview command has its own local shortcut. Never turn that
  // command into a paid model request just because a folder is attached.
  const requestedTest = mayTest && !previewIntent(prompt) && playIntent(prompt)
  const playRequested = mayTest && (testChoice ?? requestedTest)
  const shareAllowed =
    playRequested && choices.find((m) => m.id === model.id)?.vision && !privateBrief(prompt) && !files.length
  const webBlocked = false
  // The saved default is not a one-off grant. Keep it out of drafts and
  // let local commands, uploads and private work keep their usual routes.
  const defaultWeb =
    !!prefs.webDefault &&
    !resumeDraft &&
    !casual &&
    !skipWeb &&
    !webBlocked &&
    isFortytwo &&
    !manualMedia &&
    !generating &&
    !plannerId &&
    !privateBrief(prompt) &&
    !playRequested &&
    (!matchedTool || matchedTool === 'web') &&
    !previewIntent(prompt)
  const shortcut =
    goalShortcut?.scope === accessScope &&
    !(commandsFor === project && projectCommands.some((c) => c.name.toLowerCase() === goalShortcut.name))
      ? goalShortcut
      : undefined
  const slashQuery = !shortcut && prompt.startsWith('/') && !prompt.includes('\n') ? prompt.slice(1) : null
  const slashCommands =
    slashQuery !== null
      ? projectCommands
          .filter((c) => c.name.toLowerCase().startsWith((slashQuery.split(/\s+/)[0] ?? '').toLowerCase()))
          .slice(0, 8)
      : []
  const action =
    !disabled &&
    !manualMedia &&
    prompt !== skipTool &&
    !web &&
    !defaultWeb &&
    !(playRequested && matchedTool !== 'routines')
      ? matchedTool
      : undefined
  const memory = useProjectMemory(
    state.workspaceId,
    project,
    id,
    notes,
    pickNotes,
    !!current && !generating && !web && !audit && !privateBrief(prompt),
    panel === 'files',
    model.id,
  )
  const [skipPreview, setSkipPreview] = useState('')
  const previewAction =
    !disabled &&
    !delegating &&
    !generating &&
    (!action || action === 'preview') &&
    !web &&
    !files.length &&
    !notes.length &&
    !audit &&
    prompt !== skipPreview &&
    !playRequested
      ? previewIntent(prompt)
      : undefined
  const previewLabel = !current
    ? 'Choose a project to preview'
    : previewAction === 'inspect'
      ? 'Inspect with Browser & computer'
      : startingPreview
        ? 'Opening preview…'
        : 'Open project preview'
  function runPreviewAction() {
    if (!current) return code()
    textarea.current?.blur()
    if (previewAction === 'inspect') return openControl({ project, request: prompt, targetKind: 'browser' })
    write('')
    void launchPreview(projectDraft(chat?.turns, project)?.id)
  }
  const previous = chatScope(chat)
  const evidence = state.history.find((r) => r.id === audit)
  const paidReady = availableBudget(state.settings, state.spent, state.reserved) > 0
  const unlimited = state.settings.budget === null && state.settings.perRun === null
  const ready = connected && (exemptChat(model.id) || paidReady)
  // Only direct typing/pasting can arm a shortcut. Replays, templates, restored
  // drafts and voice use write() and cannot start an ongoing job.
  function typeMessage(text: string) {
    const prefix =
      !busy && !continueAgent && !resumeId && /^\/(persistent|goal)(?=\s|$)\s*([\s\S]*)/i.exec(text)
    if (!text.trim()) setResumeDraft(false)
    if (!text.trim() || prefix) setAgentSelection(undefined)
    setGoalShortcut(
      prefix ? { scope: accessScope, name: prefix[1].toLowerCase(), goal: prefix[2] } : undefined,
    )
    setPrompt(text)
  }
  const shortcutIssue = !shortcut
    ? ''
    : !shortcut.goal
      ? 'Type your goal after /' + shortcut.name + '.'
      : commandsFor === null
        ? 'Could not verify project commands. Choose Persistent in Agent access instead.'
        : commandsFor !== project
          ? 'Checking project commands…'
          : !supportsDelegation || !ready || manualMedia || plannerId || agent
            ? 'Choose a ready Fortytwo chat with the default agent for Persistent.'
            : web
              ? 'Turn off Web to use Persistent.'
              : /^(?:\/|--\S|-[a-z](?:\s|$))/i.test(shortcut.goal)
                ? 'Enter a goal without flags or another slash command.'
                : ''
  useEffect(() => {
    if (!goalShortcut) return
    if (!shortcut) return setGoalShortcut(undefined)
    if (shortcutIssue || disabled || steering || queued) return
    setGoalShortcut(undefined)
    setAgentSelection({ scope: accessScope, value: { persistent: true } })
    setPrompt(shortcut.goal)
    paidRender.current = undefined
    incoming.current = undefined
    chooseOnce(undefined)
    chooseTest(undefined)
    setProof(false)
  }, [goalShortcut, shortcut, shortcutIssue, accessScope, disabled, steering, queued])
  const showAgentAccess =
    supportsDelegation &&
    ready &&
    !disabled &&
    !generating &&
    !manualMedia &&
    !plannerId &&
    !steering &&
    !queued &&
    !action &&
    !previewAction &&
    !playRequested
  const accessBlock = !showAgentAccess
    ? 'Use a regular Fortytwo chat for agent access.'
    : casual
      ? 'Greetings use regular chat.'
      : !limits.depth
        ? 'Enable subagents in Settings to use these options.'
        : privacyReason
          ? privacyReason
          : agent
            ? 'Choose the default agent first.'
            : files.length || notes.length || memory.included.length
              ? 'Remove attachments and project notes first.'
              : ''
  const editBlock =
    accessBlock ||
    (!current
      ? 'Attach a project to allow edits or commands.'
      : planMode
        ? 'Turn off Plan mode to allow changes.'
        : editsWithoutShell
          ? ''
          : reviewReason || '')
  const commandBlock =
    editBlock ||
    (editsWithoutShell ? 'This request forbids shell commands. Run commands and YOLO are off.' : '')
  const backgroundBlock =
    accessBlock ||
    (web
      ? 'Turn off Web for jobs and background chats.'
      : prompt.length > 20000 || prompt.includes('\0')
        ? 'Use up to 20,000 characters of plain text for jobs and background chats.'
        : /^\s*(?:\/\w|--\S|-[a-z](?:\s|$))/i.test(prompt)
          ? 'Enter a goal without flags or another slash command.'
          : '')
  const swarmBlock =
    (continueAgent && 'Follow-ups use the selected agent. Cancel this follow-up to start a new swarm.') ||
    backgroundBlock ||
    (limits.depth < 2 || limits.total < 3 || limits.parallel < 2
      ? 'Swarm needs depth 2 or higher, at least 3 agents including the lead and 2 concurrent calls. Adjust Subagents in Settings.'
      : '')
  // Resolve saved choices *after* routing. They must never take over media,
  // slash commands, Web, project tools, voice handoffs or a queued request.
  const ambient: AgentAccess =
    backgroundBlock || shortcut || spokenHandoff.current || resumeDraft
      ? {}
      : {
          yolo: (defaults.yolo && !commandBlock) || undefined,
          persistent: defaults.persistent || undefined,
          background: defaults.background || undefined,
        }
  const choice = casual && !continueAgent && !resumeId ? {} : (override ?? ambient)
  const resumeIssue =
    resumeId &&
    (!recoverySource || continueAgent || choice.background || (choice.includeJobResults && !hasJobResults))
      ? 'Check the original job, model, project and saved results before resuming in this chat.'
      : ''
  const continuationIssue =
    continueAgent &&
    (!priorWorker
      ? 'This agent is no longer available in this chat.'
      : limits.depth < 2 || limits.total < 2
        ? 'Follow-ups need 2 levels and at least 2 agents. Adjust Subagents in Settings.'
        : choice.background || choice.swarm
          ? 'Follow-ups use one selected agent in this chat.'
          : '')
  const accessIssue =
    resumeIssue ||
    continuationIssue ||
    ((explicitJob || choice.background) && backgroundBlock) ||
    (choice.swarm && swarmBlock) ||
    ((choice.yolo || choice.allowAgentShell) && commandBlock) ||
    (choice.allowAgentEdits && editBlock) ||
    ''
  const jobIssue = explicitJob ? accessIssue : ''
  const access: AgentAccess = !explicitJob && accessIssue ? {} : choice
  const agentJob = isAgentJob(access)
  const suppression =
    showAgentAccess &&
    !shortcut &&
    !jobIssue &&
    (casual && (savedModes || override)
      ? accessBlock
      : editsWithoutShell && !editBlock
        ? commandBlock
        : !override && !resumeDraft && savedModes
          ? backgroundBlock || (defaults.yolo ? commandBlock : '')
          : '')
  const accessDisclosure = jobIssue
    ? 'Resolve the job settings before sending.'
    : access.yolo || access.allowAgentShell
      ? 'Commands can change files outside the project.'
      : access.allowAgentEdits
        ? 'Agents can edit files without review.'
        : agentJob
          ? 'This job is read-only.'
          : access.background
            ? 'This background chat is read-only.'
            : ''
  const webActive = !casual && !agentJob && !access.background && (web || defaultWeb)
  const projectCoding = !!(
    current &&
    model.id === 'fortytwo/laser-blue' &&
    state.ready &&
    ready &&
    !state.localOnly
  )
  const engine = useProjectEngine(state.workspaceId, projectCoding ? project : undefined, id)
  function codingInput(choice: AgentAccess, web: boolean, agentLimits?: AgentLimits) {
    return {
      model: model.id,
      project: project || undefined,
      prompt,
      web,
      agentLimits,
      allowAgentEdits: choice.yolo || choice.allowAgentEdits,
      allowAgentShell: choice.yolo || choice.allowAgentShell,
      yolo: choice.yolo,
      persistent: choice.persistent,
      swarm: choice.swarm,
      allowShell:
        !casual &&
        !privacyReason &&
        !reviewReason &&
        !editsWithoutShell &&
        !planMode &&
        !isAgentJob(choice) &&
        !choice.background &&
        !!grants?.shell,
    }
  }
  // Show the same decision that Send uses. Test Web separately so a saved
  // Web default has a visible route back to OpenCode.
  const coding = codingInput(access, false, limits)
  const projectMessage =
    projectCoding &&
    !accessBlock &&
    !planMode &&
    !access.background &&
    !continueAgent &&
    !resumeDraft &&
    !shortcut &&
    !manualMedia &&
    !target &&
    !usingImgn &&
    !wantsGPTImages &&
    !jobIssue &&
    !/^\s*\//.test(prompt) &&
    supportsOpenCode(coding)
  const preferOpenCode = projectMessage && engine.preferred === 'opencode' && !webActive
  const enginePending = preferOpenCode && engine.status === 'checking'
  const openCodeTurn = preferOpenCode && engine.status === 'available'
  const engineLabel = openCodeTurn ? 'OpenCode' : enginePending ? 'Checking for OpenCode…' : 'LaserLab'
  const engineNote = enginePending
    ? ''
    : engine.preferred === 'laserlab'
      ? 'Selected for this chat'
      : engine.status === 'missing'
        ? 'OpenCode 2.4.3 not installed'
        : engine.status === 'unknown'
          ? 'Could not check for OpenCode'
          : webActive
            ? 'Turn off Web to use OpenCode.'
            : coding.allowAgentShell || coding.allowShell
              ? coding.allowAgentEdits
                ? 'Edits and commands allowed'
                : 'Commands allowed'
              : coding.allowAgentEdits
                ? 'Edits allowed'
                : agentJob
                  ? 'Read-only job'
                  : 'Draft for review'
  function setAccess(value: AgentAccess) {
    if (isAgentJob(value)) {
      paidRender.current = undefined
      incoming.current = undefined
      chooseOnce(undefined)
      chooseTest(undefined)
      setProof(false)
    }
    setAgentSelection({ scope: accessScope, value })
  }
  useEffect(() => {
    if (agentSelection && (agentSelection.scope !== accessScope || manualMedia || plannerId))
      setAgentSelection(undefined)
  }, [agentSelection, accessScope, manualMedia, plannerId])
  const autoSteps =
    action === 'browser' &&
    grants?.browser &&
    isFortytwo &&
    ready &&
    !privateBrief(prompt) &&
    !reviewOnly(prompt) &&
    browserMission(prompt, current?.id)
      ? browserSteps(availableBudget(state.settings, state.spent, state.reserved))
      : 0
  const active = state.history.find((r) => r.status === 'running' || r.status === 'queued')
  const mode = modes.find((m) => m[0] === effort) ?? modes[2]
  const link = (v: string) => {
    setError('')
    if (v !== 'web') setWebRequest('')
    if (v !== 'compare') setComparePrompt('')
    if (v !== 'local' && v !== 'imgn') chooseOnce(undefined)
    if (v !== 'local') selectReview(undefined)
    if (v !== 'local' && v !== 'imgn' && v !== 'provider' && v !== 'codexImage') setReviewing(undefined)
    if (v !== 'imgn') {
      setCreditGrant(undefined)
      setWritingPlan(undefined)
      setCloudModel(undefined)
    }
    popup(v)
  }
  const close = () => link('')
  function openLibrary(jobId?: string) {
    close()
    if (window.matchMedia('(max-width:960px)').matches) toggle(false)
    showLibrary({ jobId })
  }
  function routineFromJob(job: LocalJob) {
    if (job.status !== 'complete' || job.provider) return
    primeRoutine({ mode: 'local-media', mediaKind: job.kind, prompt: job.prompt, seconds: job.seconds })
    studio(false, true)
  }
  function routineFromChat(t: ChatTurn) {
    if (!t.end || t.error || t.imgn || !t.answer.trim()) return
    primeRoutine({ mode: 'prompt', prompt: t.prompt, model: t.model })
    studio(false, true)
  }
  const focus = () => requestAnimationFrame(() => textarea.current?.focus())
  const loadList = () =>
    api<ChatList>('chat')
      .then((items) => {
        setList(items)
        warn((msg) => (msg === 'Could not refresh history.' ? '' : msg))
      })
      .catch((e) => {
        if (e.message === 'locked') refresh()
        else warn((msg) => msg || 'Could not refresh history.')
      })
  useLayoutEffect(() => {
    // Navigation and session recovery use memory, including unsent files.
    window.addEventListener('laserlab-lock', saveDraft)
    return () => window.removeEventListener('laserlab-lock', saveDraft)
  })
  useEffect(() => {
    void loadList()
    const timer = setInterval(loadList, 5000)
    let burst: number | undefined
    const off = onLiveUpdate(() => {
      if (burst) return
      burst = window.setTimeout(() => {
        burst = undefined
        void loadList()
      }, 200)
    })
    window.addEventListener('online', loadList)
    return () => {
      clearInterval(timer)
      clearTimeout(burst)
      off()
      window.removeEventListener('online', loadList)
    }
  }, [refresh])
  useEffect(() => {
    returnDraft = undefined
    if (resume && resume.id === id) {
      const { prompt, files, audit, project, web } = resume
      drafts.current.set(id, {
        prompt,
        resumeDraft: resume.resumeDraft,
        files,
        audit,
        project,
        web,
        imgn: resume.imgn,
        local: resume.local,
        jobs: resume.jobs,
      })
    }
    if (handoff) sessionStorage.removeItem('llHandoff')
    if (discussing || handoff) sessionStorage.removeItem(sessionKey)
    if (id) void openChat(id, false)
  }, [])
  useEffect(() => {
    const remove = (e: Event) => {
      const key = (e as CustomEvent<string>).detail
      setJobs((prev) => prev.filter((j) => j.id !== key))
      for (const draft of drafts.current.values()) draft.jobs = draft.jobs?.filter((j) => j.id !== key)
    }
    window.addEventListener('local-media-deleted', remove)
    return () => window.removeEventListener('local-media-deleted', remove)
  }, [])
  function remember(key: string) {
    if (key) sessionStorage.setItem(sessionKey, key)
    else sessionStorage.removeItem(sessionKey)
    setID(key)
  }
  function accept(c: Conversation) {
    remember(c.id)
    setChat(c)
  }
  async function openChat(key: string, keep = true) {
    if (pending || steering) return
    setAgentSelection(undefined)
    setBackgroundChat(undefined)
    closePreview()
    incoming.current = undefined
    setProjectCard(undefined)
    const seq = ++switching.current
    pickNotes(!keep && resume?.id === key ? resume.notes : [])
    if (keep)
      drafts.current.set(id, {
        prompt,
        resumeDraft,
        files,
        audit,
        project,
        web,
        imgn: imgn.choice,
        local,
        jobs,
      })
    if (window.matchMedia('(max-width:960px)').matches) toggle(false)
    close()
    warn('')
    opening(!!key)
    try {
      const { localJobs = [], ...thread } = key
        ? await api<Conversation & { localJobs?: LocalChatJob[] }>('chat/' + key)
        : { localJobs: [] }
      const c = key ? (thread as Conversation) : undefined
      if (seq !== switching.current) return
      const draft = drafts.current.get(key)
      pickLocal(draft?.local)
      const saved = new Map((draft?.jobs ?? []).map((job) => [job.id, job]))
      for (const job of localJobs) saved.set(job.id, job)
      setJobs([...saved.values()])
      const prev = c?.turns.findLast((t) => !t.imgn && !t.localDraft && !t.localOnly)
      const tail = c?.turns.at(-1)
      const before =
        tail?.imgn && tail.imgn.kind !== 'text'
          ? c?.turns.find((t) => t.mediaPlan && cloudApprovalId(t.id) === tail.id)
          : undefined
      imgn.select(
        draft
          ? draft.imgn
          : imgnChoice(tail?.imgn && tail.imgn.kind !== 'text' && before?.mediaPlan ? before : tail, true),
      )
      remember(key)
      setChat(c)
      follow.current = true
      showArrow(false)
      write(draft?.prompt ?? '')
      setFiles(draft?.files ?? [])
      attachRun(draft?.audit)
      folder(
        draft?.project === ''
          ? ''
          : (latestProjectChange(c)?.project ?? draft?.project ?? prev?.project ?? ''),
      )
      online(draft?.web ?? false)
      if (draft?.resumeDraft) {
        // Keep only the opt-out across navigation. Never restore a source ID,
        // permission or request to include worker reports.
        setResumeDraft(true)
        turnOffWeb()
        warn('Restored as a regular draft. Resume choices and permissions were cleared.')
      }
      if (prev && (!draft?.prompt || keep || resume?.id !== key)) {
        choose(selected(prev.model) ?? model)
        reason(prev.effort)
      }
      if (!key) {
        if (!draft?.prompt) {
          choose(preferredModel())
          reason(prefs.effort)
        }
        focus()
      }
    } catch (e) {
      warn((e as Error).message)
      if (!chat) remember('')
    } finally {
      if (seq === switching.current) opening(false)
    }
  }
  function fresh() {
    setSkipWeb(false)
    drafts.current.delete('')
    void openChat('', !!id)
  }
  useEffect(() => {
    if (!id || !busy) return
    let cancelled = false,
      timer: number,
      polling = false,
      sseSeq = 0,
      lastSse = 0
    const source =
      typeof EventSource === 'undefined' ? undefined : new EventSource('/api/chat/' + id + '/stream')
    const finish = (localJobs?: LocalChatJob[]) => {
      if (localJobs) setJobs(localJobs)
      void loadList()
      refresh()
    }
    const replaceTurn = (update: ChatTurn) =>
      setChat((prev) =>
        prev?.id === id
          ? { ...prev, turns: [...prev.turns.slice(0, -1), { ...update, attachments: last.attachments }] }
          : prev,
      )
    const poll = async () => {
      try {
        const { localJobs, ...update } = await api<ChatTurn & { localJobs?: LocalChatJob[] }>(
          'chat/' + id + '/live',
        )
        if (cancelled) return
        warn((msg) => (msg === 'Reconnecting to the local server…' ? '' : msg))
        if (update.id !== last?.id) {
          const latest = await api<Conversation>('chat/' + id)
          if (!cancelled) setChat(latest)
          return
        }
        replaceTurn({ ...update, attachments: last.attachments })
        if (update.end) {
          cancelled = true
          finish(localJobs)
          return
        }
      } catch {
        if (!cancelled) warn('Reconnecting to the local server…')
      }
      if (!cancelled) timer = window.setTimeout(poll, document.hidden ? 1800 : 320)
    }
    const fallback = () => {
      if (polling || cancelled) return
      polling = true
      source?.close()
      void poll()
    }
    const receive = (update: ChatTurn & { localJobs?: LocalChatJob[] }) => {
      if (cancelled) return
      warn((msg) => (msg === 'Reconnecting to the local server…' ? '' : msg))
      if (update.id !== last?.id) {
        void api<Conversation>('chat/' + id).then((latest) => {
          if (!cancelled) setChat(latest)
        })
        return
      }
      const { localJobs, ...turn } = update
      replaceTurn({ ...turn, attachments: last.attachments })
      if (turn.end) {
        finish(localJobs)
        cancelled = true
        source?.close()
      }
    }
    let reconcile = 0,
      connectTimer = 0
    if (source) {
      let opened = false
      // SSE is the fast path. A slow snapshot poll repairs missed frames and
      // covers streams whose worker never emits (or never opens). Skip it while
      // SSE is live and drop any snapshot that raced with an SSE frame so slow
      // HTTP responses can never roll streamed text backwards.
      reconcile = window.setInterval(() => {
        if (cancelled || polling || document.hidden) return
        if (opened && Date.now() - lastSse < 2500) return
        const seen = sseSeq
        void api<ChatTurn & { localJobs?: LocalChatJob[] }>('chat/' + id + '/live')
          .then((update) => {
            if (!cancelled && !polling && sseSeq === seen) receive(update)
          })
          .catch(() => {})
      }, 1500)
      connectTimer = window.setTimeout(() => {
        if (!opened) fallback()
      }, 4000)
      source.addEventListener('open', () => {
        opened = true
        lastSse = Date.now()
      })
      source.addEventListener('delta', (event) => {
        if (cancelled) return
        sseSeq++
        lastSse = Date.now()
        let part: { turn: string; text: string }
        try {
          part = JSON.parse((event as MessageEvent<string>).data)
        } catch {
          return
        }
        setChat((prev) => {
          if (prev?.id !== id) return prev
          const turns = prev.turns.slice()
          const turn = turns.at(-1)
          if (!turn || turn.id !== part.turn) return prev
          turns[turns.length - 1] = { ...turn, answer: turn.answer + part.text }
          return { ...prev, turns }
        })
      })
      source.addEventListener('update', (event) => {
        sseSeq++
        lastSse = Date.now()
        try {
          receive(JSON.parse((event as MessageEvent<string>).data))
        } catch {
          /* Ignore a malformed frame; the next snapshot replaces it. */
        }
      })
      source.addEventListener('error', () => {
        if (!opened || source.readyState === EventSource.CLOSED) fallback()
      })
    } else fallback()
    return () => {
      cancelled = true
      clearTimeout(timer)
      clearTimeout(connectTimer)
      clearInterval(reconcile)
      source?.close()
    }
  }, [id, last?.id, busy])
  useLayoutEffect(() => {
    const el = textarea.current
    if (el) {
      el.style.height = '0px'
      el.style.height = Math.min(el.scrollHeight, 186) + 'px'
    }
  }, [prompt, chat?.id])
  const anchorFeed = useCallback((el: HTMLDivElement) => {
    if (!follow.current) return
    el.scrollTop = el.scrollHeight
    feedTop.current = el.scrollTop
    feedViewport.current = { width: el.clientWidth, height: el.clientHeight }
  }, [])
  useLayoutEffect(() => {
    if (feed.current) anchorFeed(feed.current)
  }, [chat, last?.answer, loading, jobs, projectCard])
  useLayoutEffect(() => {
    const el = feed.current
    if (!el?.firstElementChild) return
    // Rotation, narrow windows and the keyboard reflow ordinary chats too.
    // Keep the bottom anchored only while the reader is following new turns.
    const observer = new ResizeObserver(() => anchorFeed(el))
    observer.observe(el.firstElementChild)
    observer.observe(el)
    return () => observer.disconnect()
  }, [last?.id, last?.imgn?.urls?.length, loading, jobs.length, projectCard])
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (panel || document.querySelector('dialog[open]')) return
      if (e.altKey && e.code === 'KeyV' && !pending && !loading && !steering) {
        e.preventDefault()
        openVoice()
        return
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        filter('')
        link('search')
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'o') {
        e.preventDefault()
        fresh()
      }
    }
    window.addEventListener('keydown', keys)
    return () => window.removeEventListener('keydown', keys)
  })
  async function attach(items: File[]) {
    dragging(false)
    if (!items.length || pending) return
    setPending(true)
    warn('')
    try {
      if (items.length + files.length > 8 || items.reduce((s, f) => s + f.size, 0) > maxUpload)
        throw Error('Choose up to 8 files, under 12 MiB total.')
      const added = [...files, ...(await Promise.all(items.map(readAttachment)))]
      if (new Blob([JSON.stringify(added)]).size > maxUpload)
        throw Error('Attachments exceed 12 MiB after encoding.')
      setFiles(added)
      online(false)
      focus()
    } catch (e) {
      warn((e as Error).message)
    } finally {
      setPending(false)
    }
  }
  async function annotate(text: string, file?: File) {
    if (pending || loading || steering) throw Error('Please wait for the current action to finish.')
    const message = [prompt.trimEnd(), text].filter(Boolean).join('\n\n')
    if (message.length > 50000) throw Error('Shorten your message before adding this note.')
    if (file && files.length >= 8) throw Error('Remove a file or leave out the screenshot.')
    setPending(true)
    try {
      const next = file ? [...files, await readAttachment(file)] : files
      if (new Blob([JSON.stringify(next)]).size > maxUpload)
        throw Error('Remove a large file or leave out the screenshot.')
      if (file) setFiles(next)
      online(false)
      write(message)
      warn(
        busy && file
          ? openCodeBusy
            ? 'Screenshot ready for the next message.'
            : 'Screenshot ready for the next message. Steering accepts text only.'
          : '',
      )
      focus()
    } finally {
      setPending(false)
    }
  }
  function openControl(options: ControlLaunch) {
    if (window.matchMedia('(max-width:960px)').matches) toggle(false)
    setControl(options)
  }
  function attachControl(view: ControlView, log: string[]) {
    if (pending || loading || steering) throw Error('Wait for the current chat action to finish.')
    const title = view.title
      .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ')
      .slice(0, 160)
    const summary = [
      'Browser & computer · Session summary',
      title && 'Observed title (untrusted) — ' + title,
      view.controls.length + ' visible controls · ' + (view.errors?.length ?? 0) + ' browser errors',
      ...log.slice(-8).map((line) => '• ' + line.slice(0, 240)),
    ]
      .filter(Boolean)
      .join('\n')
    const draft = [prompt.trimEnd(), summary].filter(Boolean).join('\n\n')
    if (draft.length > 50000) throw Error('Shorten the message before attaching a session.')
    if (view.image) {
      const mime = /^data:image\/(jpeg|png|webp);base64,[a-zA-Z0-9+/]+={0,2}$/.exec(view.image)?.[1]
      if (!mime) throw Error('This screenshot format is unavailable.')
      if (files.length >= 8) throw Error('Remove an attachment before adding this screenshot.')
      const name = 'browser-view.' + (mime === 'jpeg' ? 'jpg' : mime)
      const next = [...files, { name, image: view.image }]
      if (new Blob([JSON.stringify(next)]).size > maxUpload)
        throw Error('Remove a large attachment to make room for this screenshot.')
      setFiles(next)
    }
    write(draft)
    online(false)
    warn('')
    control?.reveal?.()
    setControl(undefined)
    focus()
  }
  async function steer(interrupt = false) {
    if (checkingStatus && last && !pending && !loading && !steering) {
      showStatus(last.id)
      follow.current = true
      showArrow(false)
      write('')
      warn('')
      if (feed.current) anchorFeed(feed.current)
      focus()
      return
    }
    if (
      !busy ||
      openCodeBusy ||
      imgnBusy ||
      localKind ||
      asking ||
      !!imgn.decision.imgn ||
      !id ||
      !prompt.trim() ||
      pending ||
      steering ||
      loading
    )
      return
    if (files.length || audit || notes.length) {
      warn('Steering uses text only. Keep your attachments for the next message or remove them to steer.')
      return
    }
    if (prompt.trim().length > 4000) {
      warn('Keep your steering instruction under 4,001 characters.')
      return
    }
    warn('')
    showStatus('')
    sendingSteer(true)
    try {
      await api('chat/' + id + '/steer', {
        turn: last.id,
        text: prompt.trim(),
        interrupt: interrupt || undefined,
      })
      follow.current = true
      write((s) => (s === prompt ? '' : s))
      showArrow(false)
    } catch (e) {
      warn((e as Error).message)
    } finally {
      sendingSteer(false)
      focus()
    }
  }
  const selection = useRef([0, 0])
  function openVoice() {
    setAgentSelection(undefined)
    const el = textarea.current
    selection.current = [el?.selectionStart ?? prompt.length, el?.selectionEnd ?? prompt.length]
    link('voice')
  }
  function useTranscript(text: string) {
    const { value, cursor } = insertTranscript(prompt, selection.current, text)
    if (value.length > 50_000) return false
    write(value)
    close()
    requestAnimationFrame(() => {
      textarea.current?.focus()
      textarea.current?.setSelectionRange(cursor, cursor)
    })
    return true
  }
  const liveBlocked =
    generating || imgnBusy
      ? 'Dictation is available. Choose a chat model for live voice.'
      : !ready
        ? 'Connect a chat provider and check your budget to talk live.'
        : openCodeBusy
          ? 'Live voice is available after the OpenCode draft finishes.'
          : busy || pending || loading || steering
            ? 'Dictate to steer this run. Live voice is available after the reply.'
            : prompt.trim() || files.length || notes.length || audit || web
              ? 'Send or clear this draft, its attachments and Web before starting live voice.'
              : ''
  // Use the exact typed-command path after the composer has recomputed its
  // destination. This one-shot handoff belongs to this foreground chat only.
  const spokenCommand = useRef<{ chat: string; parent?: string; text: string } | undefined>(undefined)
  useEffect(() => {
    const pendingVoice = spokenCommand.current
    if (!pendingVoice || panel === 'voice') return
    spokenCommand.current = undefined
    if (
      document.hidden ||
      panel ||
      disabled ||
      pendingVoice.chat !== id ||
      last?.id !== pendingVoice.parent ||
      pendingVoice.text !== prompt ||
      files.length ||
      notes.length ||
      audit ||
      web
    )
      return
    if (action || target || localKind || asking || usingImgn || previewAction) {
      spokenHandoff.current = true
      try {
        void send()
      } finally {
        spokenHandoff.current = false
      }
    } else warn('Check the transcript before sending this tool request.')
  }, [prompt, panel, id, last?.id])
  async function liveSend(text: string) {
    if (liveBlocked) throw Error(liveBlocked)
    const request = commandWords(text)
    const media = mediaDefaults(text, prefs, false, undefined, chat?.turns)
    if (
      routineIntent(text) ||
      (request && routineIntent(request)) ||
      controlIntent(text) ||
      controlIntent(request) ||
      navigationIntent(text) ||
      projectIntent(request) ||
      creativeHint(text, chat?.turns) ||
      localRoute(text, chat?.turns) ||
      media.local ||
      media.ask ||
      media.imgn ||
      (imgn.enabled && mediaIntent(text, false))
    ) {
      spokenCommand.current = { chat: id, parent: last?.id, text }
      close()
      write(text)
      return ''
    }
    setPending(true)
    try {
      const result = await api<Conversation>('chat/send', {
        id: id || undefined,
        parent: last?.id,
        prompt: text,
        model: model.id,
        agentLimits:
          supportsDelegation && !casualMessage(text) && !privateDelegation(text)
            ? readAgentLimits(state.workspaceId)
            : undefined,
        codexModel,
        effort: 'none',
        project: project || undefined,
        web: false,
        // A hot UI update may reach a desktop worker still finishing a previous run.
        ...(state.voicePrompts ? { voice: true } : {}),
        attachments: [],
      })
      drafts.current.delete(id)
      follow.current = true
      accept(result)
      showArrow(false)
      void loadList()
      return result.turns.at(-1)!.id
    } finally {
      setPending(false)
    }
  }
  function useFortytwo() {
    pickLocal(undefined)
    imgn.select('fortytwo')
    warn('')
    close()
    focus()
  }
  function chooseImgn(m: ImgnModel) {
    if (explicitLocal) {
      setError(
        'This draft requests local generation. Remove that instruction before selecting an online model.',
      )
      return
    }
    pickLocal(undefined)
    imgn.choose(m)
    online(false)
    warn('')
    close()
    focus()
  }
  function animate(url: string, video: boolean) {
    if (disabled || localKind) return
    if (!imgn.animate(url, video)) {
      warn('No available imgnAI video model accepts this ' + (video ? 'video.' : 'image.'))
      return
    }
    if (!prompt.trim()) write(video ? 'Remix this video.' : 'Animate this image.')
    warn('')
    online(false)
    focus()
  }
  async function sendImgn(task: Generate) {
    if (submitting.current || disabled || panel !== 'imgn' || !imgn.enabled || reviewWarning) return
    submitting.current = true
    setPending(true)
    warn('')
    setError('')
    let accepted = false
    try {
      const job = await api<ImgnJob>('imgn/generate', {
        ...task,
        chat: {
          id: id || undefined,
          parent: last?.id,
          ...(writingPlan ? { direction: { request: prompt.trim(), target: writingPlan } } : {}),
        },
      })
      accepted = true
      close()
      drafts.current.delete(id)
      follow.current = true
      showArrow(false)
      if (plan && reviewing) imgn.select(imgnChoice(reviewing, true) ?? 'fortytwo')
      if (!plan) {
        write('')
        setFiles([])
        online(false)
        if (writingPlan) imgn.select({ kind: 'text', id: task.model })
        else imgn.finish()
      }
      void loadList()
      if (!job.chatId) throw Error('Missing conversation.')
      const result = await api<Conversation>('chat/' + job.chatId)
      accept(result)
    } catch (e) {
      if (accepted) warn('imgnAI accepted the request. Reopen it from Conversations before trying again.')
      else setError((e as Error).message)
    } finally {
      submitting.current = false
      setPending(false)
      if (accepted) focus()
    }
  }
  function chooseLocal(kind: LocalKind) {
    if (explicitLocal && explicitLocal !== kind) {
      setError(
        'Your prompt requests ' +
          localModels[explicitLocal].name +
          '. Change the prompt before switching formats.',
      )
      return
    }
    pickLocal(kind)
    imgn.select(undefined)
    online(false)
    warn('')
    close()
    focus()
  }
  async function saveLocalDraft() {
    if (submitting.current || disabled) return
    if (files.length || notes.length || audit || web) {
      warn(
        'Local drafts only use the text you type. Remove attachments, notes, audit context and Web before saving.',
      )
      return
    }
    submitting.current = true
    setPending(true)
    warn('')
    try {
      const { consistency, montage } = readDirection()
      const result = await api<Conversation>('chat/local-draft', {
        id: id || undefined,
        parent: last?.id,
        prompt,
        ...(route?.batch ? { imageBatch: true } : {}),
        consistency,
        montage,
      })
      drafts.current.delete(id)
      follow.current = true
      accept(result)
      showArrow(false)
      write('')
      pickLocal(undefined)
      imgn.select(undefined)
      void loadList()
      const batch = result.turns.at(-1)?.localDraft?.batch
      if (
        batch &&
        (!route?.draft || /\b(?:then|also|and) (?:make|render|generate|create|draw)\b/i.test(prompt))
      ) {
        selectReview({ kind: 'image', batch, source: 'draft' })
        link('local')
      }
    } catch (e) {
      warn((e as Error).message)
    } finally {
      submitting.current = false
      setPending(false)
      focus()
    }
  }
  async function sendImages(items: ImageRequest[]) {
    if (submitting.current || disabled || panel !== 'local' || !reviewRoute?.batch || !items.length) return
    submitting.current = true
    setPending(true)
    setError('')
    try {
      const results = await api<LocalJob[]>('local-media/images', {
        items,
        ...(id ? { chatId: id } : { newChat: true }),
      })
      await adoptLocal(results[0])
      const keys = new Set(results.map((job) => job.id))
      follow.current = true
      showArrow(false)
      setJobs((prev) => [...prev.filter((j) => !keys.has(j.id)), ...results])
      if (!reviewItem) {
        drafts.current.delete(id)
        write('')
        online(false)
        imgn.select(undefined)
      }
      close()
      focus()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      submitting.current = false
      setPending(false)
    }
  }
  async function adoptLocal(job: LocalJob) {
    if (id || !job.chatId) return
    remember(job.chatId)
    accept(await api<Conversation>('chat/' + job.chatId))
    void loadList()
  }
  async function sendLocal(task: LocalRequest) {
    if (submitting.current || disabled || panel !== 'local' || task.kind !== reviewKind) return
    submitting.current = true
    setPending(true)
    setError('')
    try {
      const job = await api<LocalJob>(
        'local-media/start',
        id ? { ...task, chatId: id } : { ...task, newChat: true },
      )
      await adoptLocal(job)
      follow.current = true
      showArrow(false)
      const card = {
        ...job,
        sourcePrompt: reviewRoute?.saved?.brief ?? (reviewPrompt.trim() || task.prompt),
      }
      setJobs((prev) => [...prev.filter((j) => j.id !== job.id), card])
      if (!reviewItem) {
        if (!route) pickLocal(job.kind)
        drafts.current.delete(id)
        write('')
        online(false)
        imgn.select(undefined)
      }
      close()
      focus()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      submitting.current = false
      setPending(false)
    }
  }
  async function sendGPTImage(brief: string, referenceId?: string) {
    if (!reviewing || !id || disabled || submitting.current || !codexImagesReady || panel !== 'codexImage')
      return
    submitting.current = true
    setPending(true)
    setError('')
    try {
      const job = await api<LocalJob>('local-media/start', {
        kind: 'image',
        provider: 'codex',
        chatId: id,
        id: reviewing.id,
        retryAt: retryImage?.updated,
        prompt: brief,
        codexModel: reviewing.reportedModel ?? reviewing.codexModel,
        ...(referenceId ? { referenceId, shareReference: true } : {}),
      })
      setJobs((prev) => [...prev.filter((j) => j.id !== job.id), { ...job, sourcePrompt: reviewing.prompt }])
      follow.current = true
      showArrow(false)
      close()
      focus()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      submitting.current = false
      setPending(false)
    }
  }
  const reviewVia = (t: ChatTurn) => reviewDestination(t, codexImagesReady)
  function reviewBrief(t: ChatTurn, destination = reviewVia(t)) {
    const p = t.mediaPlan
    if (!p || !t.end || t.error || disabled) return
    if (destination === 'codex' && !codexImagesReady) return showProviders()
    setReviewing(t)
    if (destination === 'codex') return link('codexImage')
    if (destination === 'local') {
      selectReview({ kind: p.kind, brief: p.brief, batch: p.batch })
      link('local')
    } else link(destination === 'ask' ? 'provider' : 'imgn')
  }
  const scopedChange = useRef('')
  function projectNotice(change: ReturnType<typeof latestProjectChange>, scope: string) {
    if (change?.kind === 'copy')
      return 'Now working in ' + (change.name ?? 'the test copy') + '. The original folder is unchanged.'
    const name = change?.name ?? state.projects.find((p) => p.id === scope)?.name ?? 'the project'
    return 'Now working in ' + name + '.'
  }
  function changedProject(c: Conversation) {
    if (sessionStorage.getItem(sessionKey) !== c.id) return
    setChat(c)
    const change = latestProjectChange(c)
    const scope = change?.project ?? chatScope(c)
    if (scope) scopedChange.current = c.id + ':' + scope
    if (scope && scope !== project) {
      folder(scope)
      pickNotes([])
      warn(projectNotice(change, scope))
    }
    closePreview()
  }
  useEffect(() => {
    if (!chat || sessionStorage.getItem(sessionKey) !== chat.id) return
    const change = latestProjectChange(chat)
    const scope = change?.project ?? chatScope(chat)
    if (!scope) return
    const marker = chat.id + ':' + scope
    if (scopedChange.current === marker) return
    scopedChange.current = marker
    if (scope !== project) {
      folder(scope)
      pickNotes([])
      closePreview()
      warn(projectNotice(change, scope))
    }
  }, [chat, project])
  function openProjectAction(which: ProjectIntent, turn?: ChatTurn) {
    if (disabled) return
    if (which === 'branches' || which === 'replay' || which === 'history') {
      saveDraft()
      if (project) sessionStorage.setItem('llProject', project)
      sessionStorage.setItem(
        'llView',
        which === 'branches' ? 'Branches' : which === 'replay' ? 'Replay' : 'History',
      )
      go('Tasks')
      return
    }
    if (which === 'audit') {
      saveDraft()
      if (project) {
        select(project, '', 'New task')
      } else go('New task')
      return
    }
    if (!current) return code()
    if (which === 'files') return link('files')
    if (which === 'preview' || which === 'pinpoint') {
      textarea.current?.blur()
      return void launchPreview((turn ?? projectDraft(chat?.turns, project))?.id, which === 'pinpoint')
    }
    advanceCard((n) => n + 1)
    setProjectCard(which)
    follow.current = true
  }
  function dispatchAction(tool: WorkspaceTool, raw: string, fromComposer = false) {
    if (disabled) return
    warn('')
    if (
      (files.length || notes.length || audit) &&
      ![
        'tools',
        'web',
        'attach',
        'usage',
        'models',
        'settings',
        'voice',
        'library',
        'compare',
        'search',
        'recent',
        'evidence',
        'files',
        'folder',
        'export',
        'options',
      ].includes(tool)
    )
      return warn(
        'Keep this draft in chat or remove files, notes and audit evidence before opening a separate tool.',
      )
    const entered = !!raw && raw === prompt
    const consume = () => {
      if (entered) write('')
    }
    const automatic = fromComposer && !privateBrief(raw) && !reviewOnly(raw) && !spokenHandoff.current
    if (tool === 'permissions') {
      consume()
      return link('permissions')
    }
    if (tool === 'team') {
      if (project || web || notes.length || files.length || audit || plannerId || privateBrief(raw || prompt))
        return warn('Use a plain text chat without private data for parallel agents.')
      const team = teamRequest(raw || prompt)
      setTeamSize(team.size)
      setTeamPrompt(team.goal)
      return link(ready ? 'team' : 'setup')
    }
    if (Object.hasOwn(projectLabels, tool)) {
      setRunChecks(!!(automatic && grants?.checks && tool === 'checks'))
      if (current && ['preview', 'pinpoint', 'files', 'checks', 'apply', 'diff', 'undo'].includes(tool))
        consume()
      return openProjectAction(tool as ProjectIntent)
    }
    if (tool === 'routines') {
      if (!raw.trim()) return studio(false, true)
      const prior = chat?.turns.findLast(
        (t) =>
          !t.localOnly &&
          (!isLocalChat(t.model) || isLocalChat(model.id)) &&
          !t.localDraft &&
          !t.imgn &&
          t.end &&
          !t.error &&
          !t.mediaPlan &&
          !t.workspaceTool,
      )
      const source = /\b(?:image|poster|picture|photo)\b/i.test(raw)
        ? 'image'
        : /\b(?:video|clip)\b/i.test(raw)
          ? 'video'
          : /\b(?:music|song|track|instrumental)\b/i.test(raw)
            ? 'music'
            : undefined
      const job = jobs.findLast(
        (j) => j.status === 'complete' && (source ? j.kind === source : j.created >= (prior?.start ?? 0)),
      )
      primeNaturalRoutine(commandWords(raw) || raw, {
        model: plannerId || model.id,
        project: project || undefined,
        prompt: prior?.prompt,
        job: job?.provider ? undefined : job,
      })
      studio(false, true)
      return
    }
    if (tool === 'browser' || tool === 'computer') {
      openControl({
        project,
        request: raw,
        targetKind: tool,
        handsFree: !!(automatic && grants?.browser && tool === 'browser'),
      })
      return
    }
    if (tool === 'compare') {
      if (!isFortytwo)
        return warn('Compare sends the question to three Fortytwo models. Choose a Fortytwo chat first.')
      if (project || web || notes.length)
        return warn('Choose a text chat without a project, notes or Web for comparison.')
      const question = raw ? comparisonQuestion(raw) : prompt.trim()
      if (!question) {
        consume()
        focus()
        return warn('Write a question after “Ask all three models” to compare answers.')
      }
      setComparePrompt(question)
      return link(ready ? 'compare' : 'setup')
    }
    if (tool === 'web') {
      if (plannerId || !isFortytwo)
        return warn('Hosted search uses Fortytwo. Choose a Fortytwo chat model before sending this request.')
      if (privateBrief(raw))
        return warn('This request includes private instructions. Search queries leave your device.')
      if (automatic && entered && grants?.web) return void askModel(undefined, true, handsFreeLimit)
      setWebRequest(entered ? raw : '')
      return link('web')
    }
    if (tool === 'review') {
      if (!nextReview) return warn('No creative brief is waiting at the end of this chat.')
      consume()
      return reviewBrief(nextReview)
    }
    if (tool === 'studio' || tool === 'gallery') {
      consume()
      setStudioView(tool)
      return
    }
    if (tool === 'library') {
      consume()
      return openLibrary()
    }
    if (tool === 'recent') {
      const type = /\b(?:image|photo|poster)\b/i.test(raw)
        ? 'image'
        : /\b(?:video|clip)\b/i.test(raw)
          ? 'video'
          : /\b(?:song|track|audio)\b/i.test(raw)
            ? 'music'
            : undefined
      const job = jobs.findLast((j) => j.status === 'complete' && (!type || type === j.kind))
      if (!job) {
        consume()
        return openLibrary()
      }
      consume()
      return openLibrary(job.id)
    }
    if (tool === 'usage') {
      setBalanceRequest(!privateBrief(raw))
      consume()
      return link('usage')
    }
    if (tool === 'settings' || tool === 'projects' || tool === 'ecosystem') return navigate(tools[tool])
    if (
      [
        'live',
        'overview',
        'findings',
        'performance',
        'visual',
        'experiments',
        'benchmarks',
        'reports',
      ].includes(tool)
    ) {
      const item =
        tool === 'live'
          ? active
          : state.history.find((r) => (!project || r.project.id === project) && !!r.end && !r.plan.rollup)
      if (!item)
        return warn(
          tool === 'live' ? 'There is no active audit.' : 'No finished audit available for this selection.',
        )
      saveDraft()
      return select(item.project.id, item.id, tools[tool])
    }
    if (tool === 'search') {
      const term = commandWords(raw).match(
        /\b(?:chats?|conversations?|threads?) (?:for |about |called |named |titled |with )?(.+)/i,
      )?.[1]
      filter(term && !/^(?:history|search)$/i.test(term) ? term.replace(/^["“]|["”]$/g, '') : '')
      consume()
      return link('search')
    }
    if (tool === 'export' || tool === 'options') {
      if (!chat) return warn('Open a conversation first.')
      consume()
      return tool === 'export' ? exportChat() : link('options')
    }
    if (tool === 'folder') {
      consume()
      return code()
    }
    if (tool === 'evidence') {
      consume()
      return newAudit()
    }
    if (tool === 'voice') {
      consume()
      return openVoice()
    }
    if (tool === 'attach') {
      consume()
      picker.current?.click()
      return
    }
    if (tool === 'models' || tool === 'tools') {
      consume()
      return link(tool)
    }
  }
  // A tool proposal may open its review once in the originating tab only.
  // Loading history, background tabs and stale polling results cannot replay it.
  useEffect(() => {
    if (!last?.end || incoming.current !== last.id || disabled) return
    incoming.current = undefined
    const paid = paidRender.current
    paidRender.current = undefined
    if (
      !last.error &&
      !document.hidden &&
      !prompt.trim() &&
      !panel &&
      !control &&
      !library &&
      !studioView &&
      !preview &&
      !files.length &&
      !notes.length &&
      !audit &&
      !web &&
      !document.querySelector('dialog[open]')
    ) {
      if (
        last.auto?.stage === 'applied' &&
        last.project === project &&
        last.patch?.previewable &&
        requestedPreview(last.prompt)
      ) {
        void launchPreview()
        return
      }
      if (
        paid &&
        paid.turn === last.id &&
        last.mediaPlan?.via === 'imgn' &&
        last.mediaTarget?.via === 'imgn' &&
        !last.steering?.length &&
        paid.revision === imgn.settings?.revision &&
        paid.credits === grants?.credits &&
        !project
      ) {
        setCreditGrant(paid.credits)
        reviewBrief(last)
        return
      }
    }
    if (
      !last.workspaceTool ||
      last.error ||
      document.hidden ||
      prompt.trim() ||
      panel ||
      control ||
      library ||
      studioView ||
      preview ||
      files.length ||
      notes.length ||
      audit ||
      (project && project !== last.project) ||
      web ||
      document.querySelector('dialog[open]')
    )
      return
    dispatchAction(last.workspaceTool, last.prompt)
  }, [last?.id, last?.end, disabled])
  async function send(manual = false) {
    if (shortcut) return
    if (manual && enginePending) return warn('Checking for OpenCode. Please wait before sending.')
    if (openCodeBusy)
      return checkingStatus
        ? steer()
        : warn('Wait for the OpenCode draft or stop it before sending another message.')
    if (
      (savedModes || override) &&
      privacyReason &&
      isFortytwo &&
      !action &&
      !localKind &&
      !target &&
      !generating &&
      !previewAction &&
      !busy
    )
      return warn(privacyReason + ' Choose an on-computer model for this message.')
    if (agentJob) {
      if (!manual || spokenHandoff.current) return
      if (jobIssue) return warn(jobIssue)
      return askModel(undefined, false, webLimit, access, openCodeTurn)
    }
    if (action) return dispatchAction(action, prompt, true)
    if (asking && disabled) return
    if (
      privateBrief(prompt) &&
      !(isLocalChat(model.id) && !usingImgn && !kind && !plannerId) &&
      !localKind &&
      (kind || /\b(?:no cloud|local[- ]only|do not send|don['’]?t send|keep (?:it|this) on)\b/i.test(prompt))
    )
      return warn('This request is private. Choose an on-computer model to proceed.')
    if (plannerId && !planner && !localKind && !manualMedia) {
      warn(
        'Your imgnAI chat model is unavailable. Check Settings or explicitly choose a different chat model.',
      )
      return
    }
    if (asking) {
      warn('')
      link('provider')
      return
    }
    if (
      !imgn.choice &&
      prefs.chat === 'imgn' &&
      !project &&
      !web &&
      !audit &&
      !id &&
      !localKind &&
      !plannerId
    ) {
      warn('Waiting for your imgnAI settings. Try again or choose a chat model.')
      return
    }
    if (target && !disabled) {
      if (web || notes.length || audit)
        return warn('Turn off Web and remove notes or audit evidence before preparing a media brief.')
      if (files.length && (target.via !== 'imgn' || files.length !== 1 || !files[0].image || plannerId))
        return warn(
          'Use one image with a compatible imgnAI generator. Local renders support text and installed references. Remove other attachments to continue.',
        )
      if (
        target.kind === 'video' &&
        animateReference(prompt) &&
        !files.length &&
        target.via === 'imgn' &&
        !chat?.turns.some((t) => t.imgn?.kind === 'image' && t.imgn.urls?.length)
      )
        return warn('Attach the image to animate or choose Use for video in the imgnAI gallery.')
      if (
        (imgn.decision.needsReference || (target.kind === 'video' && animateReference(prompt))) &&
        target.via === 'local'
      )
        return warn(
          'Local H3 cannot use that image as a first frame. Choose imgnAI or describe a text-only scene.',
        )
      if (plannerId) {
        setWritingPlan(target)
        link('imgn')
        return
      }
      return askModel(target)
    }

    if (localKind && (files.length || imgn.decision.needsReference)) {
      warn(
        'Local models use text and installed character references. Remove attachments or choose an imgnAI model to use an uploaded image.',
      )
      return
    }
    if (route?.problem) {
      warn(route.problem)
      return
    }
    if (route?.draft || (route?.batch && !route.source)) return saveLocalDraft()
    if (localKind) {
      if (!disabled && !steering && prompt.trim()) {
        warn('')
        link('local')
      }
      return
    }
    if (imgnBusy) return
    if (busy && checkingStatus) return steer()
    if (busy) return last?.team ? warn('Wait for the team or stop this run first.') : steer()
    if (steering) return
    if (disabled || !prompt.trim()) return
    if (previewAction) return runPreviewAction()
    if (imgn.checking) {
      if (imgn.loading) warn('Checking imgnAI settings. Please try again in a moment.')
      else link('imgn')
      return
    }
    if (usingImgn) {
      warn('')
      link('imgn')
      return
    }
    const typed = manual && !spokenHandoff.current
    return askModel(undefined, webActive, webLimit, typed ? access : {}, typed && openCodeTurn)
  }
  async function askModel(
    target?: MediaTarget,
    search = !target && webActive,
    searchLimit = webLimit,
    access: AgentAccess = {},
    openCode = false,
  ) {
    const cloud =
      !spokenHandoff.current &&
      !reviewOnly(prompt) &&
      !privateBrief(prompt) &&
      target?.via === 'imgn' &&
      !files.length &&
      !project &&
      grants?.credits &&
      imgn.settings
        ? { credits: grants.credits, revision: imgn.settings.revision }
        : undefined
    if (submitting.current || disabled || !prompt.trim()) return
    if (!ready) {
      if (!connected && !isFortytwo) return showProviders()
      link('setup')
      return
    }
    const job = isAgentJob(access)
    const explicit = !!(job || access.allowAgentEdits || access.allowAgentShell || access.background)
    const independent = !!access.background
    const agentLimits =
      supportsDelegation && !casual && !target && !playRequested && !privacyReason
        ? readAgentLimits(state.workspaceId)
        : undefined
    if (explicit) {
      const latest = readAgentDefaults(state.workspaceId, current)
      if (
        latest.yolo !== defaults.yolo ||
        latest.persistent !== defaults.persistent ||
        latest.background !== defaults.background
      )
        return warn('Agent defaults changed. Review the active choices before sending.')
    }
    // Failed requests consume one-message grants too. Preserve an explicit
    // opt-out for the existing draft until it goes through or is replaced.
    if (override) setAccess({})
    if (explicit && !agentLimits?.depth) return warn('Subagents are off. Check Settings before sending.')
    if (
      access.resumeJob &&
      (resumeIssue || !id || recoverySource?.id !== access.resumeJob || independent || access.continueAgent)
    )
      return warn(resumeIssue || 'Check the original job before resuming.')
    if (
      access.continueAgent &&
      (!id ||
        chat?.id !== id ||
        priorWorker?.id !== access.continueAgent ||
        independent ||
        access.swarm ||
        !agentLimits ||
        agentLimits.depth < 2 ||
        agentLimits.total < 2)
    )
      return warn('Check the selected agent, chat and subagent limits before sending a follow-up.')
    if (
      explicit &&
      (casual ||
        privacyReason ||
        (access.allowAgentEdits && editBlock) ||
        ((access.allowAgentShell || access.yolo) && commandBlock))
    )
      return warn(commandBlock || 'Check agent access before sending.')
    if (job && (jobIssue || target || search || spokenHandoff.current || !agentJob))
      return warn(jobIssue || 'Check the job options before sending.')
    submitting.current = true
    setPending(true)
    warn('')
    try {
      const noteIds = target ? [] : memory.noteIds()
      if (explicit && noteIds.length) return warn('Remove project notes before starting a job.')
      const common = {
        id: independent ? undefined : id || undefined,
        parent: independent ? undefined : last?.id,
        ...codingInput(access, search, agentLimits),
        attachments: files,
        effort,
      }
      if (openCode && (noteIds.length || !openCodeTurn || !supportsOpenCode(common)))
        return warn('Project or agent options changed. Review the coding engine before sending.')
      const result = await api<Conversation>(
        'chat/send',
        openCode
          ? { ...common, engine: 'opencode' }
          : {
              ...common,
              background: access.background,
              continueAgent: access.continueAgent,
              resumeJob: access.resumeJob,
              includeJobResults: access.resumeJob ? access.includeJobResults : undefined,
              codexModel,
              codexImages: (!target && wantsGPTImages) || undefined,
              playMode:
                !target && !search && playRequested && !spokenHandoff.current
                  ? shareAllowed && shareProof
                    ? 'visual'
                    : 'measure'
                  : undefined,
              mediaTarget: target,
              auto:
                !casual &&
                !explicit &&
                !delegating &&
                !planMode &&
                !editsWithoutShell &&
                !agent &&
                !spokenHandoff.current &&
                !reviewOnly(prompt) &&
                !audit &&
                !privateBrief(prompt) &&
                prompt !== skipTool &&
                prompt !== skipPreview
                  ? target?.via === 'local' && grants?.renders
                    ? 'render'
                    : !target && current && grants?.edits === current.id && wantsEdit(prompt)
                      ? 'edit'
                      : undefined
                  : undefined,
              planMode: planMode || undefined,
              agent: agent || undefined,
              allowWorkspace:
                !casual &&
                !explicit &&
                !delegating &&
                !target &&
                (!project || !wantsEdit(prompt)) &&
                !audit &&
                !files.length &&
                prompt !== skipTool &&
                prompt !== skipPreview,
              allowBrief:
                !casual &&
                !explicit &&
                !delegating &&
                !target &&
                prompt !== skipTool &&
                prompt !== skipPreview &&
                !!(
                  wantsGPTImages ||
                  prefs.music ||
                  prefs.image !== 'auto' ||
                  prefs.video !== 'auto' ||
                  imgn.enabled
                ),
              project: target ? undefined : project || undefined,
              notes: noteIds,
              noteModel: !target && !independent && !job ? model.id : undefined,
              audit: audit || undefined,
              webLimit: search && supportsWebDefaults ? searchLimit : undefined,
            },
      )
      drafts.current.delete(id)
      if (independent) {
        setBackgroundChat({ id: result.id, title: result.title || prompt })
      } else {
        engine.created(result.id)
        follow.current = true
        incoming.current = result.turns.at(-1)?.id
        paidRender.current = cloud && incoming.current ? { ...cloud, turn: incoming.current } : undefined
        accept(result)
      }
      setProjectCard(undefined)
      if (target || search) close()
      imgn.select('fortytwo')
      if (!target && !independent) memory.sent()
      pickNotes([])
      setFiles([])
      write('')
      attachRun(undefined)
      online(false)
      setSkipWeb(false)
      showArrow(false)
      void loadList()
    } catch (e) {
      warn((e as Error).message)
    } finally {
      submitting.current = false
      setPending(false)
      focus()
    }
  }
  async function writeSong(idea: string) {
    if (submitting.current || disabled || !ready || !idea.trim() || panel !== 'local') return
    submitting.current = true
    setPending(true)
    try {
      const result = await api<Conversation>('chat/send', {
        id: id || undefined,
        parent: last?.id,
        prompt:
          'Write an original song for local Music 3. Return only a plain text block with Caption: and Lyrics: including verse and chorus sections. Text draft only. Brief follows.\n' +
          idea.trim(),
        model: model.id,
        codexModel,
        effort,
        web: false,
        attachments: [],
      })
      drafts.current.delete(id)
      follow.current = true
      accept(result)
      pickLocal(undefined)
      imgn.select(undefined)
      write('')
      online(false)
      close()
      void loadList()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      submitting.current = false
      setPending(false)
    }
  }
  async function rewind(t: ChatTurn) {
    if (!id || busy || pending) return
    try {
      const result = await api<{ chat: Conversation; prompt: string }>('chat/' + id + '/rewind', {
        turn: t.id,
      })
      drafts.current.delete(id)
      incoming.current = undefined
      setChat(result.chat)
      write(result.prompt ?? '')
      focus()
      void loadList()
    } catch (e) {
      warn((e as Error).message)
    }
  }
  async function compactChat() {
    if (!id || compacting || busy) return
    setCompacting(true)
    try {
      const result = await api<{ chat: Conversation; summarized: number }>('chat/' + id + '/compact', {})
      setChat(result.chat)
      close()
      warn('Compacted ' + result.summarized + ' earlier replies into a summary.')
      focus()
    } catch (e) {
      warn((e as Error).message)
    } finally {
      setCompacting(false)
    }
  }
  async function forkChat(t: ChatTurn) {
    if (!id || busy || pending) return
    try {
      const created = await api<Conversation>('chat/' + id + '/fork', { turn: t.id })
      void loadList()
      await openChat(created.id)
    } catch (e) {
      warn((e as Error).message)
    }
  }
  async function manage(title?: string) {
    try {
      await api('chat/' + id + '/manage', title ? { title } : { remove: true })
      if (title && chat) setChat({ ...chat, title })
      else {
        drafts.current.delete(id)
        void openChat('', false)
      }
      close()
      void loadList()
    } catch (e) {
      setError((e as Error).message)
    }
  }
  function reuse(t: ChatTurn, light = false) {
    if ((light || t.error) && selected(t.model)) {
      choose(selected(t.model)!)
      reason(light ? 'low' : t.effort)
    }
    pickLocal(undefined)
    if (imgn.enabled) imgn.select(imgnChoice(t) ?? 'fortytwo')
    write(t.team ? '/team ' + (t.team.steps.length - 1) + ' ' + t.prompt : t.prompt)
    setFiles(t.attachments)
    attachRun(t.audit)
    folder(chatScope(chat) ?? t.project ?? '')
    online(false)
    focus()
  }
  function resumeJob(t: ChatTurn, continuation: string, workerId?: string) {
    const source = chat?.turns.find((turn) => turn.id === t.id)
    if (disabled || !source || chat?.id !== id) return
    if (workerId && !finishedJobChildren(source).some((agent) => agent.id === workerId))
      return warn('Choose a completed or failed direct agent from this chat.')
    if (!workerId && source.job && !canPrepareResume(source))
      return warn('Choose an unfinished job from this chat.')
    if (
      prompt.trim() ||
      files.length ||
      audit ||
      notes.length ||
      memory.included.length ||
      local ||
      manualMedia ||
      plannerId
    )
      return warn(
        workerId
          ? 'Clear the current draft and attachments before starting a follow-up.'
          : 'Clear the current draft and attachments before resuming a job.',
      )
    const repository = chatScope(chat)
    if (project !== (t.project ?? '') || (repository && repository !== t.project) || (t.project && !current))
      return warn('Attach the original project before resuming this job.')
    const original = selected(t.model)
    if (
      !original?.tools ||
      state.localOnly ||
      chatProvider(t.model) !== 'Fortytwo' ||
      !state.ready ||
      !paidReady
    )
      return warn('Check the original Fortytwo model and spending limits before resuming.')
    choose(original)
    reason(t.effort)
    setAgent('')
    turnOffWeb()
    write(continuation)
    setResumeDraft(!workerId)
    setAgentSelection({
      scope: scopeFor(original.id, ''),
      value: workerId ? { continueAgent: workerId } : source.job ? { resumeJob: source.id } : {},
    })
    warn('')
    link('agentAccess')
  }
  function selectFolder(p: string) {
    setAgentSelection(undefined)
    closePreview()
    pickNotes([])
    folder(p)
    if (p) online(false)
    if (window.matchMedia('(max-width:960px)').matches) toggle(false)
    close()
    focus()
  }
  const exportChat = () => {
    if (!chat) return
    download(
      'LaserLab-' + uid(id) + '.md',
      '# ' +
        chat.title +
        '\n\n' +
        chat.turns
          .map(
            (t) =>
              '## You\n\n' +
              t.prompt +
              (t.steering || [])
                .map(
                  (u) =>
                    '\n\n**' + (u.picked ? 'Picked up' : t.end ? 'Undelivered' : 'Queued') + '** · ' + u.text,
                )
                .join('') +
              '\n\n' +
              t.attachments.map((f) => f.name).join(' · ') +
              '\n\n## ' +
              t.model +
              ' · ' +
              t.effort +
              '\n\n' +
              t.answer +
              (t.patch ? '\n\n~~~diff\n' + t.patch.diff + '\n~~~\n' + t.patch.state : '') +
              '\n\n' +
              t.sources.map((s) => s.url).join('\n'),
          )
          .join('\n\n'),
    )
    close()
  }
  const defaultTitle = guided
    ? plannerId
      ? (planner?.name ?? 'imgnAI')
      : model.name
    : asking
      ? 'Choose provider'
      : localKind
        ? localModels[localKind].name
        : usingImgn
          ? (imgn.model?.name ?? 'imgnAI')
          : codexModel
            ? codexModel
            : model.name
  const empty = !chat && !jobs.length && !loading && !projectCard
  const updateSafe =
    updateReady &&
    !disabled &&
    !prompt &&
    !files.length &&
    !notes.length &&
    !audit &&
    !web &&
    !panel &&
    !control &&
    !library &&
    !studioView &&
    !projectCard &&
    !preview &&
    !startingPreview &&
    !drag &&
    !imgn.source &&
    !steering &&
    !discussing &&
    !Array.from(drafts.current.entries()).some(
      ([key, d]) => key !== id && (d.prompt || d.files.length || d.audit || d.web || d.project),
    )
  const idleReload =
    updateSafe &&
    empty &&
    !id &&
    !project &&
    !drawerProps['aria-modal'] &&
    !active &&
    !state.batch &&
    !notice &&
    !formError &&
    effort === 'medium' &&
    !list.some((item) => item.running)
  const newAudit = () => {
    filter('')
    link('audit')
  }
  const code = () => {
    filter('')
    link('folder')
  }
  const searchWeb = () => {
    if (webActive) turnOffWeb()
    else link('web')
  }
  useTabDraft({
    workspace: state.workspaceId,
    id,
    turn: last?.id ?? '',
    model: model.id,
    prompt,
    write,
    warn,
    memory: drafts,
    loading: loading || (!!id && id !== chat?.id),
    blocked: !!(
      pending ||
      busy ||
      steering ||
      continueAgent ||
      resumeDraft ||
      web ||
      project ||
      files.length ||
      notes.length ||
      audit ||
      discussing ||
      handoff ||
      local ||
      usingImgn ||
      plannerId ||
      prefs.chat === 'imgn' ||
      imgn.source ||
      imgn.manual ||
      bypass ||
      route ||
      target ||
      previewAction ||
      action
    ),
  })
  return (
    <div
      ref={rootRef}
      data-idle-reload={idleReload ? '' : undefined}
      className={'studio ' + (sidebar ? 'flipSide ' : '') + (empty ? 'emptyStudio' : '')}
      onDragOver={(e) => {
        e.preventDefault()
        if (e.dataTransfer.types.includes('Files')) dragging(true)
      }}
      onDrop={(e) => {
        e.preventDefault()
        void attach([...e.dataTransfer.files])
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) dragging(false)
      }}
    >
      {sidebar && (
        <button
          tabIndex={-1}
          className="shadeSide"
          aria-label="Close sidebar"
          onClick={() => toggle(false)}
        />
      )}
      <aside {...drawerProps} className="chatSide">
        <div className="chatBrand spread">
          <Brand />
          <button className="quiet" aria-label="Hide sidebar" onClick={() => toggle(!sidebar)}>
            <PanelLeft />
          </button>
        </div>
        <div className="chatShortcuts">
          <button className="composeNew" onClick={fresh}>
            <SquarePen />
            New chat<kbd>Ctrl ⇧ O</kbd>
          </button>
          <button
            className="llFindChat"
            aria-label="Search chats"
            title="Search chats (Ctrl K)"
            onClick={() => {
              filter('')
              link('search')
            }}
          >
            <Search />
            <span>Search chats</span>
            <kbd>Ctrl K</kbd>
          </button>
          <div className="llAppLinks">
            <button onClick={code}>
              <FolderOpen />
              Open folder
            </button>
            <ImgnEntry />
            <button aria-haspopup="dialog" onClick={() => openLibrary()}>
              <Library /> Local library
            </button>
            <button
              aria-label="Browser & computer"
              aria-haspopup="dialog"
              onClick={() => openControl({ project })}
            >
              <MonitorPlay />
              <span className="ctlName">Browser &amp; computer</span>
              <span className="ctlShort" aria-hidden="true">
                Control
              </span>
            </button>
            <button onClick={() => studio()}>
              <GitBranch />
              Task studio
            </button>
            <button onClick={() => studio(false, true)}>
              <CalendarClock />
              Routines
            </button>
            <button onClick={() => navigate('New task')}>
              <FlaskConical />
              Audit lab{active && <i className="runningDot" />}
            </button>
            {state.ecosystem.length > 0 && (
              <button onClick={() => navigate('Ecosystem')}>
                <Orbit />
                Ecosystem
              </button>
            )}
          </div>
        </div>
        <div className="sideLabel">
          Conversations<span>{list.length || ''}</span>
        </div>
        <div className="threads">
          <ChatHistory items={list} grouped currentId={id} onOpen={(key) => void openChat(key)} />
          {!list.length && <small>Chats you start on this computer will appear here.</small>}
        </div>
        <div className="chatFoot">
          {updateReady && (
            <button className="uiUpdate" disabled={!updateSafe} onClick={() => location.reload()}>
              <RefreshCw />
              <span>
                Update ready<small>{updateSafe ? 'Refresh this tab' : 'Waiting for a safe refresh'}</small>
              </span>
            </button>
          )}
          {active && (
            <button
              onClick={() => {
                saveDraft()
                select(active.project.id, active.id, 'Live lab')
              }}
            >
              <Activity />
              Live audit
            </button>
          )}
          <button onClick={() => navigate('Settings')}>
            <Settings2 />
            <span>
              Settings
              <small>
                {state.localOnly
                  ? 'Local chat only'
                  : !isFortytwo
                    ? providerName
                    : state.ready
                      ? 'Fortytwo key set'
                      : 'Set up Fortytwo'}
              </small>
            </span>
          </button>
          <Publisher />
        </div>
      </aside>
      <div className="studioMain">
        <div className="chatHead">
          <button
            {...triggerProps}
            aria-label="Open navigation"
            className="showSide quiet"
            onClick={() => toggle(!sidebar)}
          >
            <PanelLeft />
          </button>
          <button className="modelButton" onClick={() => link('models')} aria-label="Choose model">
            {localKind ? <Cpu /> : <img src={usingImgn ? '/imgnai-mark.png' : '/mark.svg'} alt="" />}
            <span>{defaultTitle}</span>
            <ChevronDown />
          </button>
          <span className="headTitle">{chat?.title}</span>
          <div className="chatHeadActions">
            <ActivityButton
              chatId={id}
              hasNewDraft={!!id && !!(drafts.current.get('')?.prompt || drafts.current.get('')?.files.length)}
              list={list}
              saveDraft={saveDraft}
              openChat={openChat}
              openLibrary={openLibrary}
              navigate={navigate}
              pending={pending || steering || loading}
            />
            <PermissionButton active={!!grants} open={() => link('permissions')} />
            {!state.projects.length && (
              <div className="titlebar">
                <button className="quiet" onClick={() => modal('new')}>
                  <Plus />
                  Add project
                </button>
              </div>
            )}
            <button
              className="quiet toolIndex"
              aria-label="Tools"
              title="Tools"
              disabled={disabled}
              onClick={() => link('tools')}
            >
              <LayoutGrid />
              <span>Tools</span>
            </button>
            {chat && (
              <button className="quiet" aria-label="Conversation options" onClick={() => link('options')}>
                <MoreHorizontal />
              </button>
            )}
            <button className="quiet" aria-label="New conversation" title="New conversation" onClick={fresh}>
              <SquarePen />
            </button>
          </div>
        </div>
        {loading ? (
          <div className="opening">
            <LoaderCircle />
            Opening chat
          </div>
        ) : (
          <>
            {(chat || jobs.length > 0 || projectCard) && (
              <div
                className="transcript"
                ref={feed}
                onScroll={(e) => {
                  const el = e.currentTarget
                  // A scroll event may arrive after an earlier photo has decoded and
                  // grown the feed. Only stop following if the reader moved up.
                  const gap = el.scrollHeight - el.clientHeight - el.scrollTop
                  // A collapsed attachment can clamp scrollTop just before the
                  // keyboard or rotation resizes the viewport. Let the resize
                  // observer finish that reflow before inferring a scroll up.
                  const { width, height } = feedViewport.current
                  const resized = width !== el.clientWidth || height !== el.clientHeight
                  if (gap < 68) follow.current = true
                  else if (!resized && el.scrollTop < feedTop.current) follow.current = false
                  if (resized) feedViewport.current = { width: el.clientWidth, height: el.clientHeight }
                  feedTop.current = el.scrollTop
                  showArrow(!follow.current)
                }}
              >
                <div className="threadInner">
                  {transcript.map((t) =>
                    Array.isArray(t) ? (
                      <ImageGrid key={t[0].id + '-images'} jobs={t} library={openLibrary} update={setJobs} />
                    ) : 'created' in t ? (
                      <LocalTurn
                        key={'job-' + t.id + '-' + t.created}
                        retryImage={
                          !disabled &&
                          t.provider === 'codex' &&
                          chat?.turns.some((x) => x.id === t.id && x.mediaPlan)
                            ? () =>
                                reviewBrief(
                                  chat!.turns.find((x) => x.id === t.id)!,
                                  'codex',
                                )
                            : undefined
                        }
                        initial={t}
                        onStatus={(latest) =>
                          setJobs((prev) => prev.map((j) => (j.id === latest.id ? { ...j, ...latest } : j)))
                        }
                        prepared={chat?.turns.some((turn) => turn.id === t.id && !!turn.mediaPlan)}
                        library={openLibrary}
                        routine={routineFromJob}
                      />
                    ) : t.localDraft ? (
                      <DraftTurn
                        key={t.id}
                        turn={t}
                        disabled={disabled}
                        review={() => {
                          selectReview({
                            kind: t.localDraft!.kind,
                            source: 'draft',
                            saved: t.localDraft,
                            batch: t.localDraft!.batch,
                            brief: t.answer,
                          })
                          link('local')
                        }}
                      />
                    ) : (
                      <Fragment key={t.id}>
                        <Turn
                          t={t}
                          id={id}
                          onOpenChat={(key) => void openChat(key)}
                          busy={disabled}
                          onPreview={
                            t.project && t.project === previous && !startingPreview
                              ? launchPreview
                              : undefined
                          }
                          onChange={changedProject}
                          onReuse={reuse}
                          onResumeJob={resumeJob}
                          onFollowAgent={(turn, workerId) => resumeJob(turn, '', workerId)}
                          onRewind={t.end && t.id === last?.id && !disabled ? rewind : undefined}
                          onRoutine={
                            !t.mediaPlan && choices.some((m) => m.id === t.model)
                              ? routineFromChat
                              : undefined
                          }
                          onFork={t.end && !busy && !pending ? forkChat : undefined}
                          onAnimate={imgn.enabled && !localKind ? animate : undefined}
                        />
                        {t.team && <TeamProgress turn={t} />}
                        {t.auto && <TaskReceipt turn={t} jobs={jobs} />}
                        {t.workspaceTool && t.end && !t.error && (
                          <section className="lcRecover" aria-label="Selected tool">
                            <div>
                              <strong>{tools[t.workspaceTool]}</strong>
                              <span>Open for review</span>
                            </div>
                            <button
                              disabled={disabled}
                              onClick={() => dispatchAction(t.workspaceTool!, t.prompt)}
                            >
                              <ArrowUpRight />
                              Open {tools[t.workspaceTool]}
                            </button>
                          </section>
                        )}
                        {t.mediaPlan && needsReview(t, chat?.turns ?? [], jobs) && (
                          <section className="lcRecover" aria-label="Creative brief">
                            <div>
                              <strong>
                                {t.mediaPlan.count > 1
                                  ? t.mediaPlan.count + ' images'
                                  : reviewVia(t) === 'codex'
                                    ? 'ChatGPT Images'
                                    : reviewVia(t) === 'local'
                                      ? localModels[t.mediaPlan.kind].name
                                      : t.mediaPlan.kind === 'video'
                                        ? 'Video'
                                        : 'Image'}{' '}
                                · Brief ready
                              </strong>
                              <span>
                                {reviewVia(t) === 'ask'
                                  ? 'Choose a provider'
                                  : reviewVia(t) === 'local'
                                    ? 'On this computer'
                                    : reviewVia(t) === 'codex'
                                      ? 'Uses your signed-in ChatGPT plan'
                                      : 'imgnAI · Review credits'}
                                {t.mediaPlan.seconds
                                  ? ' · ' +
                                    t.mediaPlan.seconds +
                                    's · ' +
                                    (t.mediaPlan.montage ? 'Montage' : 'One take')
                                  : ''}
                              </span>
                            </div>
                            {codexImagesReady &&
                              t.model === 'codex/chatgpt' &&
                              reviewVia(t) !== 'codex' &&
                              t.mediaPlan.kind === 'image' &&
                              t.mediaPlan.count === 1 &&
                              !privateBrief(t.prompt) && (
                                <button
                                  className="altRenderer"
                                  disabled={disabled}
                                  onClick={() => reviewBrief(t, 'codex')}
                                >
                                  Use ChatGPT Images
                                </button>
                              )}
                            <button disabled={disabled} onClick={() => reviewBrief(t)}>
                              <ArrowUpRight />
                              Review {t.mediaPlan.kind}
                            </button>
                          </section>
                        )}
                      </Fragment>
                    ),
                  )}
                  {recentBatch && !!remaining && (
                    <section className="lcRecover" aria-label="Local image prompts">
                      <div>
                        <strong>{recentBatch.length} image prompts</strong>
                        <span>H3 Image on your PC · {remaining} left to queue</span>
                      </div>
                      <button
                        disabled={disabled}
                        onClick={() => {
                          selectReview({ kind: 'image', batch: recentBatch, source: 'draft' })
                          link('local')
                        }}
                      >
                        <Cpu />
                        Review images
                      </button>
                    </section>
                  )}
                  {!last?.mediaPlan &&
                    songDraft &&
                    !jobs.some(
                      (j) =>
                        j.kind === 'music' &&
                        j.created >= (last?.start ?? 0) &&
                        !['failed', 'cancelled'].includes(j.status),
                    ) && (
                      <section className="lcRecover lcSongDraft" aria-label="Song ready for Music 3">
                        <div>
                          <strong>Song ready for review</strong>
                          <span>Music 3 · Vocals and lyrics on your PC</span>
                        </div>
                        <button
                          disabled={disabled}
                          onClick={() => {
                            selectReview({ kind: 'music', source: 'script', brief: songDraft })
                            link('local')
                          }}
                        >
                          <Cpu />
                          Review song
                        </button>
                      </section>
                    )}
                  {recovered?.source === 'original' && (
                    <section className="lcRecover" aria-label="Recover local brief">
                      <div>
                        <strong>Original brief available</strong>
                        <span>{recovered.brief}</span>
                      </div>
                      <button
                        disabled={disabled}
                        onClick={() => {
                          selectReview(recovered)
                          link('local')
                        }}
                      >
                        <Cpu />
                        Review with H3
                      </button>
                    </section>
                  )}
                  {projectCard && (
                    <ProjectAction
                      key={id + project + projectCard + cardRev}
                      action={projectCard}
                      automatic={runChecks && !!grants?.checks}
                      project={current}
                      chatId={id}
                      disabled={disabled}
                      turns={chat?.turns}
                      onChange={changedProject}
                      onClose={() => setProjectCard(undefined)}
                      onOpen={openProjectAction}
                      onPrompt={(text) => {
                        write((prev) => (prev.trim() ? prev + '\n' + text : text))
                        focus()
                      }}
                    />
                  )}
                </div>
              </div>
            )}
            <div className="composeArea">
              {empty && (
                <div className="introChat">
                  <Optics />
                  <h1>
                    {localKind
                      ? 'What should we create?'
                      : usingImgn
                        ? imgn.kind === 'text'
                          ? 'What’s on your mind?'
                          : 'What should we create?'
                        : current
                          ? 'What should we build?'
                          : evidence
                            ? 'Let’s look at the findings.'
                            : 'What’s on your mind?'}
                  </h1>
                  <p>
                    {localKind ? (
                      <>
                        Run <b>{defaultTitle}</b> on this computer. No cloud credits needed.
                      </>
                    ) : usingImgn ? (
                      <>
                        Review your prompt and imgnAI credits before using <b>{defaultTitle}</b>.
                      </>
                    ) : current ? (
                      current.name +
                      (accessDisclosure
                        ? ' · ' + accessDisclosure
                        : grants?.edits === current.id
                          ? ' · Checked edits apply automatically.'
                          : ' · Review every change before it lands.')
                    ) : evidence ? (
                      evidence.project.name + ' · ' + evidence.issues + ' measured findings'
                    ) : (
                      <>
                        Ask <b>{defaultTitle}</b> to build, research, create or schedule.
                      </>
                    )}
                  </p>
                </div>
              )}
              <div className="composeWidth">
                {backgroundChat && (
                  <BackgroundNotice
                    title={backgroundChat.title}
                    open={() => void openChat(backgroundChat.id)}
                    fresh={id ? fresh : undefined}
                    dismiss={() => setBackgroundChat(undefined)}
                  />
                )}
                {(chat || jobs.length > 0) && toLatest && (
                  <button
                    className="jumpDown"
                    aria-label="Scroll to latest"
                    onClick={() => {
                      follow.current = true
                      showArrow(false)
                      if (feed.current) anchorFeed(feed.current)
                    }}
                  >
                    <ArrowDown />
                  </button>
                )}
                {progress && !notice && (
                  <div className="chatNotice runNotice" role="status">
                    <span>
                      <b>Live status · {progress.stage}</b>
                      {progress.metric ? ' · ' + progress.metric : ''}
                      {progress.detail && <small>{progress.detail}</small>}
                    </span>
                    <button className="quiet" aria-label="Dismiss status" onClick={() => showStatus('')}>
                      <X />
                    </button>
                  </div>
                )}
                {notice && (
                  <div className="chatNotice" role="alert">
                    {notice}
                    <button className="quiet" aria-label="Dismiss" onClick={() => warn('')}>
                      <X />
                    </button>
                  </div>
                )}
                {previewAction && (
                  <div className="previewShortcut">
                    <button type="button" disabled={startingPreview} onClick={runPreviewAction}>
                      {startingPreview ? <LoaderCircle /> : <MonitorPlay />}
                      {previewLabel}
                    </button>
                    <button
                      type="button"
                      className="quiet"
                      onClick={() => {
                        setSkipPreview(prompt)
                        setSkipTool(prompt)
                        focus()
                      }}
                    >
                      Use chat
                    </button>
                  </div>
                )}
                {action && !previewAction && (
                  <div className="previewShortcut">
                    <button type="button" onClick={() => dispatchAction(action, prompt, true)}>
                      <ArrowUpRight /> {tools[action]}
                      {autoSteps
                        ? ' · up to $' + (autoSteps * browserStepCap).toFixed(2)
                        : action === 'web' && grants?.web && !privateBrief(prompt) && !reviewOnly(prompt)
                          ? ' · up to ' + searchCost(handsFreeLimit) + ' extra'
                          : action === 'checks' && grants?.checks && current
                            ? ' · Run now'
                            : ''}
                    </button>
                    <button
                      type="button"
                      className="quiet"
                      onClick={() => {
                        setSkipTool(prompt)
                        focus()
                      }}
                    >
                      Use chat
                    </button>
                  </div>
                )}
                {usingImgn && !busy && !imgn.settings?.configured && (
                  <button className="setupHint" onClick={() => navigate('Settings')}>
                    <KeyRound /> Connect imgnAI in Settings <ArrowUpRight />
                  </button>
                )}
                {shortcutIssue && (
                  <div className="agentRequestHint" role="status">
                    {shortcutIssue}
                  </div>
                )}
                {suppression && (
                  <div className="agentSuppression" role="status">
                    {suppression}
                  </div>
                )}
                {projectMessage && (
                  <button
                    type="button"
                    className="composerEngine"
                    onClick={() => link('agentAccess')}
                    aria-label="Coding engine settings"
                  >
                    <strong>{engineLabel}</strong> {engineNote}
                  </button>
                )}
                {agentJob && (
                  <AgentJobNotice
                    value={access}
                    recipient={recipient}
                    unlimited={unlimited}
                    blocked={jobIssue}
                    saved={!override}
                    clear={() => setAccess({})}
                  />
                )}
                {!agentJob && delegating && ready && !busy && !generating && (
                  <AgentRequestHint
                    limits={limits}
                    blocked={
                      files.length || notes.length || memory.included.length
                        ? 'Remove attachments and notes to use subagents.'
                        : ''
                    }
                    settings={() => navigate('Settings')}
                  />
                )}
                {!previewAction && !generating && !ready && !busy && (!!chat || !jobs.length || !!prompt) && (
                  <button
                    className="setupHint"
                    onClick={() => (!connected && !isFortytwo ? showProviders() : link('setup'))}
                  >
                    <KeyRound />
                    {!connected
                      ? isFortytwo
                        ? 'Connect Fortytwo'
                        : 'Connect a provider'
                      : state.settings.perRun === 0
                        ? 'Raise your per-turn limit'
                        : 'Set a spending limit'}{' '}
                    {imgn.enabled && imgn.settings?.configured ? 'for ' + model.name : 'to start chatting'}{' '}
                    <ArrowUpRight />
                  </button>
                )}
                {mayTest && current && !action && !previewAction && (
                  <div className="playOptions">
                    <label title="Test in an isolated desktop and phone preview before review. Allows one bounded continuation for a truncated manual draft.">
                      <input
                        type="checkbox"
                        checked={playRequested}
                        onChange={(e) => {
                          chooseTest(e.target.checked)
                          setProof(false)
                        }}
                      />
                      Test draft
                    </label>
                    {shareAllowed && (
                      <label title="Allow this model to inspect the automatically captured desktop and phone images for this turn only.">
                        <input
                          type="checkbox"
                          checked={shareProof}
                          onChange={(e) => setProof(e.target.checked)}
                        />
                        Share frames with {providerName}
                      </label>
                    )}
                    {playRequested && (
                      <small>
                        {shareProof && shareAllowed
                          ? 'Screenshots included for this turn'
                          : 'Screenshots stay here'}{' '}
                        · Up to 4 passes
                      </small>
                    )}
                  </div>
                )}
                <div className={'composer ' + (busy && !imgnBusy ? 'responding' : '')}>
                  {(files.length > 0 ||
                    current ||
                    evidence ||
                    (webActive && !generating) ||
                    (!localKind && imgn.source)) && (
                    <div className="attached">
                      {!localKind && imgn.source && imgn.model && (
                        <span>
                          <ImagePlus /> Reference {imgn.source.video ? 'video' : 'image'}
                          <button aria-label="Remove reference" onClick={imgn.removeSource}>
                            <X />
                          </button>
                        </span>
                      )}
                      {current && (
                        <span title={current.target}>
                          <button
                            type="button"
                            onClick={() => link('files')}
                            title="Project files and notes"
                            className="folderName"
                          >
                            <FolderGit2 />
                            {current.name} <ChevronDown />
                          </button>
                          <button aria-label="Detach folder" onClick={() => selectFolder('')}>
                            <X />
                          </button>
                        </span>
                      )}
                      {current && !busy && !action && !previewAction && (
                        <MemoryBadge memory={memory} open={() => link('files')} />
                      )}
                      {evidence && (
                        <span>
                          <Activity />
                          {evidence.project.name} · {uid(evidence.id)}
                          <button aria-label="Detach audit" onClick={() => attachRun(undefined)}>
                            <X />
                          </button>
                        </span>
                      )}
                      {webActive && !generating && (
                        <span>
                          <Globe2 />
                          Web · up to {webLimit} {webLimit === 1 ? 'search' : 'searches'}
                          <button
                            aria-label="Turn off Web"
                            title="Turn off Web for this reply"
                            onClick={turnOffWeb}
                          >
                            <X />
                          </button>
                        </span>
                      )}
                      {files.map((a, i) => (
                        <span key={i}>
                          {a.image ? <img src={a.image} alt="" /> : <FileText />}
                          <b className="attachmentName" style={{ fontWeight: 'inherit' }}>
                            {a.name}
                          </b>
                          <button
                            aria-label={'Remove ' + a.name}
                            onClick={() => setFiles(files.filter((_, n) => i !== n))}
                          >
                            <X />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                  {queued && queued.chat === id && (
                    <div className="queuedChip" role="status">
                      <span>
                        Queued · {queued.text.length > 60 ? queued.text.slice(0, 60) + '…' : queued.text}
                      </span>
                      <button
                        aria-label="Cancel queued message"
                        title="Cancel queued message"
                        onClick={() => setQueued(null)}
                      >
                        <X />
                      </button>
                    </div>
                  )}
                  {slashCommands.length > 0 && !busy && (
                    <div className="slashMenu" role="listbox" aria-label="Project commands">
                      {slashCommands.map((c) => (
                        <button
                          key={c.name}
                          type="button"
                          className="slashItem"
                          role="option"
                          aria-selected={false}
                          onClick={() => {
                            const args = (slashQuery ?? '').slice(c.name.length).trim()
                            write(c.template.replaceAll('$ARGUMENTS', args).trim())
                            focus()
                          }}
                        >
                          <b>/{c.name}</b>
                          <small>{c.description}</small>
                        </button>
                      ))}
                    </div>
                  )}
                  <textarea
                    aria-label="Message"
                    ref={textarea}
                    value={prompt}
                    maxLength={50000}
                    rows={1}
                    placeholder={
                      continueAgent
                        ? 'What should this agent do next?'
                        : imgnBusy
                          ? 'Waiting for imgnAI…'
                          : busy
                            ? openCodeBusy
                              ? 'Draft your next message while OpenCode works…'
                              : last.team
                                ? 'Draft a follow-up while the team works…'
                                : last.liveSteer
                                  ? 'Steer this turn now…'
                                  : 'Ask for status or steer this run…'
                            : localKind
                              ? 'Describe your ' + localKind + '…'
                              : usingImgn
                                ? imgn.kind === 'text'
                                  ? 'Ask imgnAI…'
                                  : 'Describe your ' + imgn.kind + '…'
                                : current
                                  ? 'Ask about the code or describe a change…'
                                  : 'Ask anything…'
                    }
                    onChange={(e) => {
                      setSkipPreview('')
                      typeMessage(e.target.value)
                    }}
                    onPaste={(e) => {
                      if (e.clipboardData.files.length) {
                        e.preventDefault()
                        void attach([...e.clipboardData.files])
                      }
                    }}
                    onKeyDown={(e) => {
                      if (
                        e.key === 'Enter' &&
                        !e.shiftKey &&
                        !e.nativeEvent.isComposing &&
                        !matchMedia('(pointer:coarse)').matches
                      ) {
                        e.preventDefault()
                        void send(true)
                      }
                    }}
                  />
                  {!imgnBusy &&
                    (showAgentAccess ||
                      (current && !generating && !busy) ||
                      (busy && !openCodeBusy && !checkingStatus && last.auto?.stage !== 'checking')) && (
                      <div className="composerModes">
                        {current && !generating && !busy && (
                          <>
                            {projectAgents.length > 0 && (
                              <select
                                className="quiet agentPick"
                                aria-label="Agent"
                                title="Project agent (built-in or custom)"
                                value={projectAgents.some((a) => a.name === agent) ? agent : ''}
                                onChange={(e) => setAgent(e.target.value)}
                              >
                                <option value="">Agent · default</option>
                                {projectAgents.map((a) => (
                                  <option key={a.name} value={a.name} title={a.description}>
                                    Agent · {a.name}
                                  </option>
                                ))}
                              </select>
                            )}
                            <button
                              type="button"
                              className="quiet"
                              aria-label="Plan mode"
                              title={
                                planMode
                                  ? 'Plan mode is on · read-only investigation, no edits'
                                  : 'Plan first: investigate with read-only tools'
                              }
                              aria-pressed={planMode}
                              onClick={() => {
                                setPlanMode(!planMode)
                                focus()
                              }}
                            >
                              <ScanLine />
                              <span>Plan</span>
                            </button>
                          </>
                        )}
                        {showAgentAccess && (
                          <AgentAccessButton
                            value={access}
                            commandBlock={commandBlock}
                            backgroundBlock={backgroundBlock}
                            swarmBlock={swarmBlock}
                            toggle={(key) => setAccess({ ...access, [key]: access[key] ? undefined : true })}
                            open={() => link('agentAccess')}
                          />
                        )}
                        {busy &&
                          last.engine !== 'opencode' &&
                          last.job &&
                          !checkingStatus &&
                          last.agents?.[0]?.status === 'running' && (
                            <button
                              type="button"
                              className="quiet queueButton"
                              aria-label="Interrupt and steer"
                              title="Discard the lead’s current model reply and send this now. Usage may still be billed. If a tool is running, the instruction queues instead."
                              disabled={!prompt.trim() || steering || pending}
                              onClick={() => steer(true)}
                            >
                              Interrupt &amp; steer
                            </button>
                          )}
                        {busy && !checkingStatus && last.auto?.stage !== 'checking' && (
                          <button
                            type="button"
                            className="quiet queueButton"
                            aria-label="Queue message"
                            title="Send this after the current reply finishes"
                            disabled={!prompt.trim() || steering || pending}
                            onClick={() => {
                              setQueued({ chat: id, after: last.id, text: prompt.trim() })
                              write('')
                              focus()
                            }}
                          >
                            Queue
                          </button>
                        )}
                      </div>
                    )}
                  <div className="composerTools">
                    <input
                      type="file"
                      ref={picker}
                      hidden
                      accept={usingImgn ? 'image/png,image/jpeg,image/webp' : undefined}
                      multiple={!usingImgn}
                      onChange={(e) => {
                        void attach([...(e.target.files ?? [])])
                        e.target.value = ''
                      }}
                    />
                    <button
                      className="quiet"
                      aria-label="Attach files"
                      title={
                        localKind
                          ? 'Local generation uses text only'
                          : usingImgn
                            ? 'Attach one reference image'
                            : 'Attach images, PDF, text or code'
                      }
                      disabled={!!localKind}
                      onClick={() => picker.current?.click()}
                    >
                      <Paperclip />
                    </button>
                    {!generating && (
                      <>
                        <button
                          className="quiet"
                          aria-label="Choose project folder"
                          title="Choose project folder"
                          aria-pressed={!!current}
                          onClick={code}
                        >
                          <FolderOpen />
                        </button>
                        <button
                          className="quiet"
                          aria-label="Attach audit"
                          title="Attach audit"
                          onClick={newAudit}
                        >
                          <FlaskConical />
                        </button>
                      </>
                    )}
                    <button
                      className="quiet"
                      aria-label="Web search"
                      title={
                        casual
                          ? 'Greetings use regular chat.'
                          : agentJob || access.background
                            ? 'Web is off for jobs and background chats'
                            : generating || !isFortytwo
                              ? 'Choose a Fortytwo model for Web search'
                              : privateBrief(prompt)
                                ? 'Private requests stay off Web search'
                                : 'Web search'
                      }
                      aria-pressed={webActive && !generating}
                      disabled={
                        casual || agentJob || access.background || generating || imgnBusy || !isFortytwo
                      }
                      onClick={searchWeb}
                    >
                      <Globe2 />
                      <span>Web</span>
                    </button>
                    {asking ? (
                      <button type="button" className="quiet lcPicker" onClick={() => link('provider')}>
                        Choose <ChevronDown />
                      </button>
                    ) : localKind ? (
                      <button type="button" className="quiet lcPicker" onClick={() => link('models')}>
                        <Cpu /> Local <ChevronDown />
                      </button>
                    ) : usingImgn ? (
                      <button type="button" className="quiet imcRoute" onClick={() => link('models')}>
                        <img src="/imgnai-mark.png" width="19" height="19" alt="" />
                        {imgn.kind === 'image' ? 'Image' : imgn.kind === 'video' ? 'Video' : 'Chat'}{' '}
                        <ChevronDown />
                      </button>
                    ) : isFortytwo ? (
                      <button
                        className="quiet effort"
                        title="Reasoning effort"
                        aria-label="Reasoning effort"
                        onClick={() => link('effort')}
                      >
                        <SlidersHorizontal />
                        <span>{mode[1]}</span>
                        <ChevronDown />
                      </button>
                    ) : null}
                    {busy && !imgnBusy && !checkingStatus && (
                      <button
                        type="button"
                        className="checkRun"
                        aria-label="Status"
                        aria-pressed={!!progress}
                        title="Show live progress without sending a message"
                        onClick={() => showStatus(progress ? '' : last.id)}
                      >
                        <Clock3 /> <span>Status</span>
                      </button>
                    )}
                    <button
                      className="voiceLaunch quiet"
                      title="Dictation and live voice (Alt+V)"
                      aria-label="Voice"
                      onClick={openVoice}
                      disabled={pending || steering || loading}
                    >
                      <Mic />
                    </button>
                    {imgnBusy ? (
                      <button className="sendChat" disabled aria-label="Waiting for imgnAI">
                        <LoaderCircle />
                      </button>
                    ) : busy ? (
                      <>
                        {(checkingStatus ||
                          (!openCodeBusy && !last.team && last.auto?.stage !== 'checking')) && (
                          <button
                            className="steerButton"
                            title={
                              checkingStatus
                                ? 'Show live progress without changing the request'
                                : last.liveSteer
                                  ? 'Send a change to this active Codex turn'
                                  : 'Queue a change for the next model request'
                            }
                            aria-label={checkingStatus ? 'Status' : 'Steer'}
                            disabled={
                              steering ||
                              pending ||
                              (!checkingStatus && (!!localKind || !!asking || !!imgn.decision.imgn)) ||
                              !prompt.trim()
                            }
                            onClick={() => steer()}
                          >
                            {steering ? <LoaderCircle /> : checkingStatus ? <Clock3 /> : <CornerDownLeft />}
                            {checkingStatus ? 'Status' : 'Steer'}
                          </button>
                        )}
                        <button
                          className="sendChat stopping"
                          aria-label="Stop reply"
                          onClick={() =>
                            api('chat/' + id + '/stop', { turn: last.id }).catch((e) => error(e.message))
                          }
                        >
                          <Square fill="currentColor" />
                        </button>
                      </>
                    ) : (
                      <button
                        className="sendChat"
                        aria-label={previewAction ? previewLabel + ' from message' : 'Send message'}
                        title={
                          previewAction
                            ? previewLabel
                            : asking
                              ? 'Choose provider'
                              : guided
                                ? 'Prepare a brief with ' + defaultTitle
                                : localKind
                                  ? route?.draft
                                    ? 'Prepare a local prompt'
                                    : 'Review local generation'
                                  : usingImgn
                                    ? 'Review imgnAI request'
                                    : access.background
                                      ? 'Start a background chat'
                                      : agentJob
                                        ? 'Start job in this chat'
                                        : 'Send message'
                        }
                        disabled={
                          !!shortcut ||
                          enginePending ||
                          !!jobIssue ||
                          !prompt.trim() ||
                          pending ||
                          (!!previewAction && startingPreview)
                        }
                        onClick={() => void send(true)}
                      >
                        {pending || (previewAction && startingPreview) ? (
                          <LoaderCircle />
                        ) : previewAction ? (
                          <MonitorPlay />
                        ) : (
                          <ArrowUp />
                        )}
                      </button>
                    )}
                  </div>
                  {panel === 'models' && (
                    <PickerPopover title="Choose a model" kind="models" close={close}>
                      <div className="imcFortytwo">
                        <button
                          type="button"
                          className="pickLine"
                          aria-label="Manage providers"
                          onClick={showProviders}
                        >
                          <Settings2 />
                          <span>
                            Manage providers
                            <small>
                              {state.localOnly
                                ? 'Local-only mode'
                                : 'Connect a model or change privacy settings'}
                            </small>
                          </span>
                        </button>
                        <ModelDiagnostics
                          model={model.id}
                          chat={chat}
                          project={!!project}
                          web={webActive}
                          webBlocked={!!webBlocked}
                          openProviders={showProviders}
                          openSettings={() => navigate('Settings')}
                          openSetup={() => link('setup')}
                        />
                        {choices.length > 0 && <p>Chat models · prices per million tokens</p>}
                        {choices.map((c) => (
                          <Fragment key={c.id}>
                            <button
                              className="pickLine"
                              onClick={() => {
                                if (explicitLocal && !isLocalChat(c.id)) {
                                  setError(
                                    'This draft requests local generation. Remove that instruction before selecting an online model.',
                                  )
                                  return
                                }
                                choose(c)
                                if (chatProvider(c.id) !== 'Fortytwo') online(false)
                                localStorage.setItem('laserlab.model', c.id)
                                useFortytwo()
                              }}
                            >
                              <span>
                                {c.name}
                                <small>
                                  {isLocalChat(c.id)
                                    ? c.vision
                                      ? 'On this PC · text and images'
                                      : 'On this PC · text only'
                                    : c.id === 'codex/chatgpt'
                                      ? state.codexModels
                                        ? 'Signed-in plan · Images and tools'
                                        : 'Signed-in plan'
                                      : chatProvider(c.id) +
                                        ' · $' +
                                        c.input +
                                        ' input · $' +
                                        c.output +
                                        ' output'}
                                </small>
                              </span>
                              {!generating && model.id === c.id && <Check />}
                            </button>
                            {c.id === 'codex/chatgpt' &&
                              state.codexModels &&
                              !state.localOnly &&
                              !explicitLocal && (
                                <>
                                  <CodexChoices
                                    choice={codexChoice}
                                    pick={(id) => {
                                      if (id) localStorage.setItem('laserlab.codexModel', id)
                                      else localStorage.removeItem('laserlab.codexModel')
                                      setCodexChoice(id)
                                      choose(c)
                                      online(false)
                                      localStorage.setItem('laserlab.model', c.id)
                                      useFortytwo()
                                    }}
                                  />
                                  {codexImagesReady && (
                                    <label className="chatPermission codexPref">
                                      <input
                                        type="checkbox"
                                        checked={preferGPTImages}
                                        onChange={(e) => {
                                          preferImages(e.target.checked)
                                          localStorage.setItem(
                                            'laserlab.codexImages',
                                            e.target.checked ? 'yes' : 'no',
                                          )
                                        }}
                                      />
                                      <span>
                                        Prefer ChatGPT Images
                                        <small>
                                          Single images in ChatGPT chats on this device. Review before
                                          generating.
                                        </small>
                                      </span>
                                    </label>
                                  )}
                                </>
                              )}
                          </Fragment>
                        ))}
                        <small>
                          The selected provider receives eligible chat context and attachments. Local chat
                          turns stay off hosted models.
                        </small>
                        <LocalModels active={localKind} choose={chooseLocal} />
                        {imgn.enabled && imgn.problem && (
                          <>
                            <small className="amber" role="alert">
                              {imgn.problem}
                            </small>
                            <button onClick={imgn.retry}>Retry imgnAI catalog</button>
                          </>
                        )}
                      </div>
                      {imgn.enabled && (
                        <ImgnModels
                          models={imgn.models}
                          chosen={localKind ? undefined : imgn.model}
                          choose={chooseImgn}
                        />
                      )}
                      {formError && (
                        <small role="alert" className="red">
                          {formError}
                        </small>
                      )}
                    </PickerPopover>
                  )}
                  {panel === 'effort' && (
                    <EffortPicker effort={effort} choose={reason} close={close} focus={focus} />
                  )}
                </div>
                {!action && target && (
                  <div className="lcNote">
                    <span>
                      {defaultTitle} prepares the brief ·{' '}
                      {plannerId ? 'Review imgnAI credits' : providerName + ' chat usage'}
                      {files.length ? ' · Includes your image' : ''} ·{' '}
                      {target.via === 'local'
                        ? localModels[target.kind].name +
                          ' on PC' +
                          (grants?.renders && !reviewOnly(prompt) && !plannerId ? ' · Auto-render' : '')
                        : target.via === 'codex'
                          ? 'ChatGPT Images · Review first'
                          : target.via === 'ask'
                            ? 'Choose provider'
                            : grants?.credits && !files.length && !plannerId && !reviewOnly(prompt)
                              ? 'imgnAI · Auto up to ' + grants.credits + ' credits'
                              : 'imgnAI review'}
                    </span>
                    {target.via === 'local' && (
                      <button className="quiet" onClick={() => setBypass(prompt)}>
                        Keep private <Cpu />
                      </button>
                    )}
                  </div>
                )}
                {!action && localKind && (
                  <div className="lcNote">
                    <span>
                      {route?.batch
                        ? route.batch.length + ' images · Local review'
                        : route?.draft
                          ? 'Draft only · No GPU or cloud'
                          : route?.source === 'draft'
                            ? 'Saved draft · Review locally'
                            : 'Text prompt only · Runs locally'}
                    </span>
                    <button className="quiet" onClick={() => openLibrary()}>
                      Open library <ArrowUpRight />
                    </button>
                  </div>
                )}
                {!action && !guided && usingImgn && !imgnBusy && (
                  <div className="imcChatNote">
                    <small>
                      imgnAI ·{' '}
                      {project || audit || notes.length
                        ? 'Project context excluded'
                        : 'Review before spending credits'}
                    </small>
                    <button type="button" className="quiet" onClick={useFortytwo}>
                      Use Fortytwo instead
                    </button>
                  </div>
                )}
                {empty && !generating && (
                  <div className="starterRow">
                    <button
                      onClick={() => {
                        write('Review this for usability and visual design. What should I change first?')
                        picker.current?.click()
                      }}
                    >
                      <ImagePlus />
                      Review a file
                    </button>
                    <button onClick={code}>
                      <Code2 />
                      Work in code
                    </button>
                    {!project && !web && isFortytwo && (
                      <button
                        onClick={() => {
                          if (!prompt.trim()) {
                            warn('Write a prompt first, then choose Compare models.')
                            focus()
                          } else {
                            warn('')
                            link(ready ? 'compare' : 'setup')
                          }
                        }}
                      >
                        <Scale />
                        Compare models
                      </button>
                    )}
                    <button onClick={newAudit}>
                      <ScanLine />
                      Explore an audit
                    </button>
                  </div>
                )}
                {current && !generating && (
                  <small className="sendNote">
                    <button
                      className="quiet"
                      onClick={() => link('files')}
                      title="Browse project files, images and notes"
                      aria-label="Project files & notes"
                    >
                      Project map & notes{notes.length ? ' · ' + notes.length + ' selected' : ''}
                    </button>
                    <span> · </span>
                    <button className="quiet" onClick={() => studio(true)}>
                      Run checks
                    </button>
                    <span> · </span>
                    <button
                      className="quiet"
                      disabled={startingPreview}
                      title="Preview local static files in a split pane"
                      onClick={() => launchPreview()}
                    >
                      {startingPreview ? 'Preparing…' : preview ? 'Refresh from disk' : 'Start preview'}
                    </button>
                    <span className="disclosure">
                      {' '}
                      · Eligible source goes to {providerName}.{' '}
                      {accessDisclosure ||
                        (grants?.edits === project
                          ? 'Checked edits apply automatically.'
                          : 'Apply after review.')}
                    </span>
                  </small>
                )}
                {files.length > 0 && !generating && (
                  <small className="sendNote">
                    Files go to {providerName} with this chat. PDFs send extracted text only.
                  </small>
                )}
              </div>
            </div>
          </>
        )}
      </div>
      {preview && (
        <Preview
          key={preview.id}
          pinpoint={preview.pinpoint}
          data={preview}
          onClose={closePreview}
          onAnnotate={annotate}
          onControl={
            preview.project ? (reveal) => openControl({ project: preview.project, reveal }) : undefined
          }
        />
      )}
      {library && (
        <Suspense
          fallback={
            <div className="dropPanel">
              <LoaderCircle /> Opening local library…
            </div>
          }
        >
          <LocalLibrary
            jobId={library.jobId}
            onClose={() => showLibrary(undefined)}
            onChat={pending || steering || busy ? undefined : (key) => void openChat(key)}
            onRoutine={routineFromJob}
          />
        </Suspense>
      )}
      {studioView && (
        <ImgnDialog
          settings={false}
          initialGallery={studioView === 'gallery'}
          close={() => setStudioView(undefined)}
        />
      )}
      {control && (
        <ControlDialog
          request={control.request}
          handsFree={control.handsFree}
          targetKind={control.targetKind}
          project={control.project}
          prompt={localKind ? '' : prompt}
          close={() => setControl(undefined)}
          onAttach={attachControl}
        />
      )}
      {drag && (
        <div className="dropPanel">
          <Paperclip />
          Drop images, PDFs, code or text
        </div>
      )}

      {panel && panel !== 'models' && panel !== 'effort' && (
        <Sheet
          key={panel}
          close={close}
          locked={(panel === 'imgn' || panel === 'local' || panel === 'codexImage') && pending}
          title={
            (
              {
                tools: 'Tools',
                permissions: 'Permissions',
                agentAccess: 'Agent access',
                team: 'Agent team',
                usage: 'Usage and limits',
                voice: 'Voice',
                files: 'Project files & notes',
                compare: 'Compare models',
                models: 'Choose a model',
                provider: 'Choose a provider',
                local: 'Review local generation',
                codexImage: 'ChatGPT Images',
                imgn: 'Review imgnAI request',
                search: 'Search chats',
                folder: 'Work in a folder',
                audit: 'Attach audit findings',
                options: 'Conversation',
                web: 'Search the web',
                rename: 'Rename conversation',
                remove: 'Delete conversation?',
                effort: 'Reasoning effort',
                setup: 'Welcome to LaserLab',
                add: 'Connect a folder',
              } as Record<string, string>
            )[panel]
          }
        >
          {panel === 'usage' && (
            <Usage
              imgn={imgn.settings}
              includeBalance={balanceRequest}
              settings={() => navigate('Settings')}
            />
          )}
          {panel === 'agentAccess' && (
            <AgentAccessSheet
              key={accessScope + (resumeId ?? continueAgent ?? '')}
              value={access}
              recipient={recipient}
              hasJobResults={hasJobResults}
              unlimited={unlimited}
              project={current?.name}
              editBlock={editBlock}
              commandBlock={commandBlock}
              engine={projectCoding ? engine : undefined}
              backgroundBlock={backgroundBlock}
              swarmBlock={swarmBlock}
              apply={(value) => {
                setAccess(value)
                close()
                focus()
              }}
            />
          )}
          {panel === 'permissions' && (
            <PermissionSheet
              webLimit={webLimit}
              mode={storedGrants}
              project={current}
              cloud={!!imgn.enabled}
              save={(next) => {
                grant(next)
                paidRender.current = undefined
                close()
              }}
            />
          )}
          {panel === 'team' && (
            <Team
              prompt={teamPrompt}
              initialSize={teamSize}
              chat={chat}
              model={model.id}
              effort={effort}
              open={(key) => {
                drafts.current.delete(id)
                write('')
                close()
                void openChat(key, false)
                void loadList()
              }}
            />
          )}
          {panel === 'tools' && (
            <ToolMenu
              choose={(key) => {
                close()
                dispatchAction(key, '')
              }}
              insert={(s) => {
                write((prev) => (prev.trim() ? prev + '\n' + s : s))
                close()
                focus()
              }}
            />
          )}
          {panel === 'voice' && (
            <VoicePanel
              onInsert={useTranscript}
              blocked={liveBlocked}
              model={defaultTitle}
              project={current?.name}
              send={liveSend}
              last={last}
              close={close}
              stop={async (turn) => {
                if (id && last?.id === turn && !last.end) await api('chat/' + id + '/stop', { turn })
              }}
            />
          )}
          {panel === 'compare' && (
            <CompareChat
              prompt={comparePrompt || prompt}
              attachments={files}
              effort={effort}
              audit={audit}
              open={(key) => {
                drafts.current.delete('')
                void openChat(key, false)
              }}
              started={loadList}
            />
          )}
          {panel === 'codexImage' &&
            plan &&
            reviewing &&
            (codexImagesReady ? (
              <CodexImageReview
                key={reviewing.id}
                brief={retryImage?.prompt ?? plan.brief}
                model={reviewing.reportedModel ?? reviewing.codexModel}
                prior={priorStills}
                pending={pending}
                send={sendGPTImage}
              />
            ) : (
              <small role="alert">
                ChatGPT Images is unavailable. Check your connection and privacy settings.
              </small>
            ))}
          {panel === 'provider' && plan && reviewing && (
            <>
              <button className="pickLine" onClick={() => reviewBrief(reviewing, 'local')}>
                Review on this computer
              </button>
              <button className="pickLine" onClick={() => reviewBrief(reviewing, 'imgn')}>
                Review imgnAI credits
              </button>
            </>
          )}
          {panel === 'provider' && asking && !plan && (
            <>
              <p>Choose where to make this {asking}. Review the prompt before starting.</p>
              <button
                className="pickLine"
                disabled={!!files.length || !!imgn.reference}
                onClick={() => {
                  chooseOnce('local')
                  if (guided) {
                    popup('')
                    warn('Local selected. Send to prepare the brief, or choose Keep private.')
                  } else link('local')
                }}
              >
                <Cpu />
                <span>
                  {localModels[asking].name}
                  <small>
                    {files.length || imgn.reference
                      ? 'Remove the reference to use local generation.'
                      : 'On your PC · No API credits'}
                  </small>
                </span>
              </button>
              <button
                className="pickLine"
                onClick={() => {
                  chooseOnce('imgn')
                  if (guided) {
                    popup('')
                    warn('imgnAI selected. Send to prepare the brief before reviewing credits.')
                  } else link('imgn')
                }}
              >
                <img width="22" height="22" src="/imgnai-mark.png" alt="" />
                <span>
                  imgnAI
                  <small>
                    {imgn.models.find((m) => m.kind === asking && m.id === imgn.settings?.defaults[asking])
                      ?.name ?? 'Configure in Settings'}{' '}
                    · API credits
                  </small>
                </span>
              </button>
            </>
          )}
          {panel === 'local' && reviewRoute?.batch && (
            <ImageReview
              key={reviewing?.id}
              approvalId={reviewing?.id}
              batch={reviewRoute.batch}
              jobs={jobs}
              pending={pending}
              submit={sendImages}
              library={() => openLibrary()}
            />
          )}
          {panel === 'local' && reviewKind && !reviewRoute?.batch && (
            <LocalReview
              key={reviewing?.id ?? reviewKind}
              approvalId={reviewing?.id}
              planned={plan}
              priorStills={priorStills.filter((j) => !j.provider)}
              suggestStill={!!reviewing && suggestPriorStill(reviewing.prompt)}
              kind={reviewKind}
              draftSong={
                ready && !project && !audit && !notes.length && !files.length && !reviewItem
                  ? writeSong
                  : undefined
              }
              writer={model.name}
              origin={reviewRoute?.source}
              saved={reviewRoute?.saved}
              requested={
                (plan?.seconds === 15 ? undefined : plan?.seconds) ??
                (reviewItem ? undefined : durationInText(prompt)) ??
                reviewRoute?.saved?.seconds ??
                durationInText(reviewPrompt) ??
                prefs.seconds
              }
              prompt={reviewPrompt}
              pending={pending}
              submit={sendLocal}
              library={() => openLibrary()}
            />
          )}
          {panel === 'imgn' &&
            (imgn.enabled && reviewModel && imgn.settings && !reviewWarning ? (
              <ImgnReview
                autoCredits={creditGrant}
                consumeGrant={() => setCreditGrant(undefined)}
                settings={imgn.settings}
                models={imgn.models}
                model={reviewModel}
                plan={plan}
                approvalId={reviewing && cloudApprovalId(reviewing.id)}
                prompt={
                  plan?.brief ?? (writingPlan ? directorMessage(prompt.trim(), writingPlan) : imgn.prompt)
                }
                reference={plan ? planReference : writingPlan ? undefined : imgn.reference}
                history={imgnHistory(chat)}
                submit={sendImgn}
                busy={pending}
                change={(next) => {
                  setError('')
                  if (plan || writingPlan) setCloudModel(next)
                  else imgn.choose(next)
                }}
              />
            ) : (
              <>
                <p role="alert">
                  {imgn.problem || reviewWarning || 'imgnAI is disabled. Check Settings to enable it.'}
                </p>
                {(!imgn.enabled || !imgn.settings?.configured) && (
                  <button onClick={() => navigate('Settings')}>Open settings</button>
                )}
                {imgn.problem && <button onClick={imgn.retry}>Retry catalog</button>}
                <button onClick={useFortytwo}>Use Fortytwo instead</button>
              </>
            ))}
          {panel === 'search' && (
            <>
              <input
                autoFocus
                placeholder="Find a conversation by title or message"
                aria-label="Search titles"
                value={query}
                onChange={(e) => filter(e.target.value)}
              />
              {query.trim().length >= 2 && searchHits.length > 0 && (
                <>
                  <small>Messages · {searchHits.length} matching conversations</small>
                  <div className="choiceList searchHits">
                    {searchHits.map((hit) => (
                      <button
                        key={'hit-' + hit.id}
                        className="pickLine"
                        onClick={() => {
                          filter('')
                          close()
                          void openChat(hit.id)
                        }}
                      >
                        <span>
                          {hit.title}
                          <small>{hit.snippet}</small>
                        </span>
                        <small>{hit.matches}</small>
                      </button>
                    ))}
                  </div>
                </>
              )}
              <div className="choiceList">
                <ChatHistory
                  items={list.filter((t) => t.title.toLowerCase().includes(query.toLowerCase()))}
                  currentId={id}
                  onOpen={(key) => void openChat(key)}
                />
              </div>
            </>
          )}
          {panel === 'options' && chat && (
            <>
              <small>
                {chat.turns.length} turns · ${chat.turns.reduce((acc, t) => acc + t.usage.cost, 0).toFixed(6)}{' '}
                estimated · Saved on this computer
              </small>
              {chat.summarized ? (
                <small>
                  {chat.summarized} earlier {chat.summarized === 1 ? 'reply is' : 'replies are'} kept as a
                  summary · {chat.summary?.length ?? 0} characters
                </small>
              ) : null}
              {chat.turns.length > 3 && (
                <button disabled={busy || compacting} onClick={() => void compactChat()}>
                  <SlidersHorizontal />
                  {compacting
                    ? 'Compacting…'
                    : chat.summarized
                      ? 'Compact newer replies'
                      : 'Compact older replies'}
                </button>
              )}
              <button disabled={busy} onClick={() => link('rename')}>
                <Pencil />
                Rename
              </button>
              <button onClick={exportChat}>
                <Download />
                Export Markdown
              </button>
              <button disabled={busy} className="red" onClick={() => link('remove')}>
                <Trash2 />
                Delete chat
              </button>
            </>
          )}
          {panel === 'rename' && (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                const title = String(new FormData(e.currentTarget).get('title')).trim()
                if (title) void manage(title)
              }}
            >
              <input
                autoFocus
                aria-label="Title"
                name="title"
                required
                maxLength={100}
                defaultValue={chat?.title}
              />
              <button className="primary">Save</button>
            </form>
          )}
          {panel === 'remove' && (
            <>
              <p>
                This removes your local transcript, attachments and undo history. Applied edits and usage
                totals stay in place.
              </p>
              <button className="red" onClick={() => manage()}>
                Delete permanently
              </button>
            </>
          )}
          {panel === 'web' && (
            <>
              <p>
                For this reply, the model can send up to {webLimit} {webLimit === 1 ? 'query' : 'queries'} to
                an external provider. Leave out private information. Search requires a supported Fortytwo
                model and key.
              </p>
              <small>
                Up to {searchCost(webLimit)} extra at list rates. Queries leave Fortytwo’s zero-retention
                scope and can include project or upload content. Change the limit or default in Settings →
                Model defaults.
              </small>
              {webRequest && webRequest === prompt ? (
                <>
                  <div className="comparePrompt">{webRequest}</div>
                  <button className="primary" disabled={disabled} onClick={() => askModel(undefined, true)}>
                    Search with {model.name}
                  </button>
                </>
              ) : (
                <button
                  className="primary"
                  onClick={() => {
                    online(true)
                    close()
                    focus()
                  }}
                >
                  Enable for this reply
                </button>
              )}
            </>
          )}
          {panel === 'folder' && (
            <>
              {previewAction ? (
                <p>
                  Choose a folder with an index.html file. Your message stays here while you choose. No model
                  request has been sent.
                </p>
              ) : (
                <p>
                  Let the model read eligible source and propose a diff. In-memory checks run before you
                  decide what to apply.
                </p>
              )}
              {previous ? (
                <button onClick={fresh}>Start a new chat to change folders</button>
              ) : (
                <button onClick={() => link('add')}>
                  <Plus />
                  Connect a folder
                </button>
              )}
              {repos.length > 4 && (
                <input
                  placeholder="Filter projects"
                  aria-label="Filter projects"
                  value={query}
                  onChange={(e) => filter(e.target.value)}
                />
              )}
              <div className="choiceList">
                {repos
                  .filter(
                    (p) =>
                      (!previous || previous === p.id) && p.name.toLowerCase().includes(query.toLowerCase()),
                  )
                  .map((p) => (
                    <button className="pickLine" key={p.id} onClick={() => selectFolder(p.id)}>
                      <FolderOpen />
                      <span>
                        {p.name}
                        <small>{p.target}</small>
                      </span>
                      {p.id === project && <Check />}
                    </button>
                  ))}
              </div>
              {project && <button onClick={() => selectFolder('')}>Detach folder</button>}
            </>
          )}
          {panel === 'files' && current && (
            <ProjectFiles
              key={project}
              project={current.id}
              memory={memory}
              switchTo={async (copy) => {
                await openChat('')
                refresh()
                selectFolder(copy)
              }}
              image={(a) => {
                if (files.length >= 8) {
                  warn('Eight files per message.')
                  close()
                  return
                }
                setFiles([...files, a])
                close()
              }}
              prompt={(s) => {
                write((text) => (text.trim() ? text.trimEnd() + '\n' + s : s))
                close()
                focus()
              }}
            />
          )}
          {panel === 'add' && (
            <form
              onSubmit={async (e) => {
                e.preventDefault()
                const form = new FormData(e.currentTarget),
                  target = String(form.get('target')).trim().replace(/^"|"$/g, '')
                try {
                  const id =
                    repos.find((p) => p.target === target)?.id ??
                    (
                      await api('project', {
                        name: target.split(/[\\/]/).filter(Boolean).at(-1)?.slice(0, 80),
                        kind: 'repository',
                        environment: 'Repository',
                        adapter: 'web',
                        target,
                        goals: '',
                        authorized: true,
                        allowEmpty: true,
                      })
                    ).id
                  refresh()
                  selectFolder(id)
                } catch (e) {
                  setError((e as Error).message)
                }
              }}
            >
              <label>
                Local repository path
                <input name="target" required autoFocus placeholder="D:\projects\my-app" />
              </label>
              <small>
                Copy the full path from your file manager. Choose a source folder or an empty directory for a
                new project.
              </small>
              <label className="chatPermission">
                <input type="checkbox" required />I have permission to share selected source with{' '}
                {providerName}.
              </label>
              <button className="primary">Connect folder</button>
            </form>
          )}
          {panel === 'audit' && (
            <>
              <p>
                Include measured findings and checks from a finished audit. Screenshots and source files stay
                out of the summary.
              </p>
              <button onClick={() => navigate('New task')}>
                <Plus />
                New audit
              </button>
              <input
                placeholder="Filter audits"
                aria-label="Filter audits"
                value={query}
                onChange={(e) => filter(e.target.value)}
              />
              <div className="choiceList">
                {state.history
                  .filter(
                    (r) =>
                      r.end &&
                      !r.plan.rollup &&
                      (r.project.name + uid(r.id)).toLowerCase().includes(query.toLowerCase()),
                  )
                  .map((r) => (
                    <button
                      key={r.id}
                      className="pickLine"
                      onClick={() => {
                        attachRun(r.id)
                        online(false)
                        if (!prompt)
                          write(
                            'What are the most important findings in this audit and how should I verify them?',
                          )
                        close()
                        focus()
                      }}
                    >
                      <ScanLine />
                      <span>
                        {r.project.name}
                        <small>
                          {date(r.start)} · {r.issues} findings · {uid(r.id)}
                        </small>
                      </span>
                    </button>
                  ))}
              </div>
            </>
          )}
          {panel === 'setup' && (
            <>
              <FortytwoKey refresh={refresh} locked={state.localOnly} />
              <button onClick={showProviders}>Manage providers</button>
              <small>
                {workspaceFunds(state)} ·{' '}
                {state.settings.perRun === 0
                  ? 'Your per-turn limit is $0. Raise it in Settings to allow a model request.'
                  : 'Start with a $1 limit for model calls.'}{' '}
                Local checks are free.
              </small>
              {state.ready && state.settings.budget === 0 && (
                <button
                  className="primary"
                  onClick={async () => {
                    try {
                      await api('settings', { ...state.settings, budget: 1 })
                      refresh()
                      close()
                      focus()
                    } catch (e) {
                      setError((e as Error).message)
                    }
                  }}
                >
                  Set $1 workspace limit
                </button>
              )}
              <button onClick={() => navigate('Settings')}>Open spending settings</button>
              <button
                onClick={async () => {
                  try {
                    const demo = await api('sample', {})
                    saveDraft()
                    select(demo.project, demo.id, 'Live lab')
                  } catch (e) {
                    setError((e as Error).message)
                  }
                }}
              >
                <FlaskConical />
                Try a local sample audit
              </button>
            </>
          )}
          {formError && (
            <small role="alert" className="red">
              {formError}
            </small>
          )}
        </Sheet>
      )}
      {providers && <Providers close={() => manageProviders(false)} refresh={refresh} />}
    </div>
  )
}
