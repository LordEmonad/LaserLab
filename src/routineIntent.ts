import { durationInText, type LocalJob, type LocalKind } from '../localMedia'
import type { Routine } from '../work'
import { exemptChat, isLocalChat } from '../chatRouting'
import { primeRoutineRequest, type RoutineRequest } from './routineDraft'

type Source = { model: string; project?: string; prompt?: string; job?: LocalJob }
const recurring =
  /\b(?:every (?:day|morning|afternoon|evening|night|hour|week(?:day)?|monday|tuesday|wednesday|thursday|friday|saturday|sunday)s?|each (?:day|morning|afternoon|evening|night|hour|week(?:day)?)|daily|nightly|hourly|weekly|(?:on )?weekdays)\b/i
const relative =
  /\bin\s+(\d+|an?|one|two|three|four|five|ten|twenty|thirty)\s+(minutes?|mins?|hours?|hrs?|days?|weeks?)\b/i
const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const weekday =
  /\b(?:(?:every|each|next|on)\s+)?(monday|tuesday|wednesday|thursday|friday|saturday|sunday)s?\b/i
const clock =
  /\b(?:(?:at|starting(?: at)?|from|by)\s+|(?=\d{1,2}(?::\d\d|\s*[ap]\.?m\b)))(noon|midnight|\d{1,2})(?::(\d{2}))?\s*([ap]\.?m\.?)?(?=\b|$)/i
const date = /\b(?:on\s+)?(\d{4})-(\d{1,2})-(\d{1,2})\b/
const quantity =
  /\b(?:for\s+(?:the\s+next\s+)?|repeat\s+|x\s*)(\d+|one|two|three|four|five|six|seven|eight|nine|ten|twenty|thirty)\s*(runs?|times?|days?|weeks?|occurrences?)\b/i
const budget =
  /(?:(?:with\s+)?(?:a\s+)?(?:budget|limit|cap|maximum|max|up to|under)(?:\s+(?:of|at|is))?[: ]+)?\$\s*(\d*\.?\d+)(?:\s*(?:usd|dollars?))?(?:\s*(?:per|each|a|\/)\s*run)?/i
const named =
  /\b(?:called|named|titled)\s+(?:"([^"]+)"|'([^']+)'|(.+?)(?=\s+(?:that|to|at|on|every|for|with|daily|weekly|hourly|starting)\b|[,.:]|$))/i
const object = /\b(?:routines?|automations?|workflows?|scheduled (?:jobs?|tasks?|prompts?)|schedules?)\b/i
const words: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  twenty: 20,
  thirty: 30,
}
const amount = (s: string) => words[s.toLowerCase()] ?? Number(s)
const normalize = (raw: string) =>
  raw
    .trim()
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, ' ')
    .replace(
      /^(?:(?:hey|please)[ ,]+)*(?:(?:can|could|would|will) (?:you|u|ya)(?: please)?|i (?:want|need) you to|i'd like you to)\s+/i,
      '',
    )
    .replace(/^please[ ,]+/i, '')
    .replace(/(?:[, ]+please)?[.!?]*$/i, '')

const commands = {
  pause: 'pause',
  disable: 'pause',
  stop: 'pause',
  suspend: 'pause',
  resume: 'resume',
  enable: 'resume',
  restart: 'resume',
  run: 'run',
  trigger: 'run',
  execute: 'run',
  remove: 'remove',
  delete: 'remove',
  cancel: 'remove',
  edit: 'edit',
  change: 'edit',
  update: 'edit',
  reschedule: 'edit',
} as const
function management(text: string): RoutineRequest | undefined {
  const visible = text.replace(/"[^"]*"|'[^']*'/g, '…')
  if (!object.test(visible)) return
  if (
    /^(?:show(?: me)?|pull up|bring up|list|view|open|manage|display|check|what(?:'s| (?:are|scheduled|routines|automations))|which (?:routines|automations))\b/i.test(
      text,
    ) &&
    !/\b(?:how|example|template|code|means?|work|syntax|tutorial)\b/i.test(visible)
  ) {
    return { action: 'list', target: '' }
  }
  const verb = text.split(' ')[0].toLowerCase()
  if (
    !Object.hasOwn(commands, verb) ||
    (/^(?:run|execute)\b/i.test(text) && recurring.test(visible) && !/\broutine\b/i.test(visible))
  )
    return
  const target = text
    .slice(verb.length)
    .trim()
    .replace(/^(?:(?:the|my|our)\s+)+/i, '')
    .replace(/\s+(?:right )?now$/i, '')
    .replace(object, '')
    .replace(/^\s*(?:called|named|titled)\s+/i, '')
    .trim()
    .replace(/^["']|["']$/g, '')
    .trim()
  return { action: commands[verb as keyof typeof commands], target }
}

// Only route explicit requests in the user's own words. Quoted instructions cannot select a tool.
export function routineIntent(raw: string): boolean {
  if (!raw.trim() || /[\x00-\x08]|^\s*(?:["'“‘>\x60]|[-*]\s)|\x60\x60\x60/.test(raw)) return false
  const text = normalize(raw)
  const visible = text.replace(/"[^"]*"|\B'[^']*'/g, '…')
  if (
    /\b(?:don'?t|do not|not yet|never|without|no need to|avoid|instead of|should i|how (?:do|can|would|to)|example of|pretend|mention|no routines?)\b/i.test(
      visible,
    )
  )
    return false
  if (
    /^(?:explain|how|why|when|where|if|could i|can i|does|is|are|did|will|should|what if|write (?:code|a (?:script|function|tutorial|story|guide)))\b/i.test(
      visible,
    )
  )
    return false
  if (
    /\b(?:workout|skincare|dance routine|exercise routine|cron job|github actions|ci workflow|schedule a meeting|routine maintenance|class schedule|school schedule)\b/i.test(
      visible,
    )
  )
    return false
  if (management(text)) return true
  if (/^(?:what|which|who|tell me about|describe|translate|discuss)\b/i.test(visible)) return false
  if (
    /^(?:schedule|automate|remind me|set (?:up )?(?:a |an |my )?(?:recurring |repeating )?(?:reminder|timer)|\/routine)\b/i.test(
      visible,
    )
  ) {
    return !/^schedule (?:a |an )?(?:meeting|appointment|call|flight|trip|post|email|interview)\b/i.test(
      visible,
    )
  }
  if (
    /^(?:make|create|add|build|set(?: up)?|setup|save|turn|convert|start|i (?:want|need)|i'd like)\b/i.test(
      visible,
    ) &&
    object.test(visible) &&
    !/\b(?:fitness|workout|exercise|dance|skincare|morning routine for|training|code|python|javascript|cron|class|function|algorithm|story)\b/i.test(
      visible,
    )
  )
    return true
  const timed =
    relative.test(visible) ||
    /\b(?:tomorrow|tonight|later today)\b/i.test(visible) ||
    weekday.test(visible) ||
    clock.test(visible) ||
    date.test(visible)
  if (!recurring.test(visible) && !timed) return false
  if (
    /^(?:at |every |each |daily\b|weekly\b|hourly\b|on weekdays\b|tomorrow\b|tonight\b|in \w+ (?:minutes?|hours?)\b)/i.test(
      visible,
    )
  )
    return /\b(?:run|do|check|test|verify|send me|review|repeat|remind|give me|summarize|write|make|generate|create|render|draw|compose|ask)\b/i.test(
      visible,
    )
  if (
    !recurring.test(visible) &&
    !relative.test(visible) &&
    !/\btomorrow\b/i.test(visible) &&
    /^(?:render|generate|write|make|create|draw|compose)\b/i.test(visible)
  )
    return false
  return (
    /^(?:do (?:it|this|that|(?:(?:the|my|our|these|some) )?(?:(?:local|project|repo|unit|code|source) ){0,2}(?:checks?|tests?))|set (?:this|it|that) up|run|check|test|verify|review|repeat|rerun|remind|render|generate|summarize|send me|give me|make|create|draw|compose|ask|write)\b/i.test(
      visible,
    ) &&
    !/\b(?:a|the|my) (?:daily|weekly|nightly|hourly) (?:routine|schedule|plan|report|summary|workout|journal|checklist)\b/i.test(
      visible,
    )
  )
}

function schedule(text: string, notes: string[], now: Date) {
  const recur = recurring.exec(text)?.[0] || ''
  const day = weekday.exec(text)?.[1].toLowerCase()
  const rate: Routine['rate'] = /weekday/i.test(recur)
    ? 'weekdays'
    : /hour/i.test(recur)
      ? 'hourly'
      : /week/i.test(recur) || (day && recur)
        ? 'weekly'
        : recur
          ? 'daily'
          : 'once'
  const interval = relative.exec(text)
  const time = clock.exec(text)
  const iso = date.exec(text)
  const tomorrow = /\btomorrow\b/i.test(text)
  const moment = new Date(now)
  let invalid = false
  if (
    /\b(?:utc|gmt|est|edt|cst|cdt|mst|mdt|pst|pdt|eastern|pacific|central|mountain|monthly|biweekly|every other|every \d+)\b/i.test(
      text,
    )
  ) {
    notes.push('Choose a supported repeat interval and first run in the displayed time zone.')
    invalid = true
  } else if (interval && !time && !iso && !day && !tomorrow) {
    const n = amount(interval[1])
    if (/^week|^day/i.test(interval[2]))
      moment.setDate(moment.getDate() + n * (/^week/i.test(interval[2]) ? 7 : 1))
    else moment.setTime(moment.getTime() + n * (/^h/i.test(interval[2]) ? 60 : 1) * 60000)
    moment.setTime(Math.ceil(moment.getTime() / 60000) * 60000)
  } else {
    if (iso) {
      const [year, month, d] = iso.slice(1).map(Number)
      moment.setFullYear(year, month - 1, d)
      if (moment.getFullYear() !== year || moment.getMonth() !== month - 1 || moment.getDate() !== d)
        invalid = true
    } else if (tomorrow) moment.setDate(moment.getDate() + 1)
    else if (day) moment.setDate(moment.getDate() + ((days.indexOf(day) - moment.getDay() + 7) % 7))
    const period = /\b(morning|afternoon|evening|night|nightly|tonight|noon|midnight)\b/i
      .exec(text)?.[1]
      .toLowerCase()
    const hours: Record<string, number> = {
      morning: 9,
      afternoon: 14,
      evening: 18,
      night: 21,
      nightly: 21,
      tonight: 21,
      noon: 12,
      midnight: 0,
    }
    let hour = time ? (hours[time[1].toLowerCase()] ?? Number(time[1])) : period ? hours[period] : undefined
    const minute = Number(time?.[2] || 0)
    if (hour === undefined && rate === 'hourly' && !day && !iso && !tomorrow) {
      moment.setHours(moment.getHours() + 1, 0, 0, 0)
      notes.push('Hourly runs start at the next full hour.')
    } else if (hour === undefined) invalid = true
    else {
      const meridian = time?.[3]?.toLowerCase()
      if (meridian) {
        if (hour < 1 || hour > 12) invalid = true
        hour = (hour % 12) + (meridian.startsWith('p') ? 12 : 0)
      } else if (!time && period && !['noon', 'midnight'].includes(period))
        notes.push('I suggested a time for ' + period + '. Check the first run.')
      else if (
        time &&
        !meridian &&
        hour < 12 &&
        period &&
        ['evening', 'night', 'tonight', 'afternoon'].includes(period)
      )
        hour += 12
      else if (time && !time[2] && hour > 0 && hour < 12)
        notes.push('I read the time as AM. Check the first run.')
      moment.setHours(hour, minute, 0, 0)
      if (moment.getHours() !== hour || moment.getMinutes() !== minute) invalid = true
      if (moment <= now && !iso && !tomorrow && !/\b(?:today|tonight)\b/i.test(text))
        moment.setDate(moment.getDate() + (day ? 7 : 1))
    }
  }
  if (rate === 'weekdays') while ([6, 0].includes(moment.getDay())) moment.setDate(moment.getDate() + 1)
  if (
    invalid ||
    !Number.isFinite(moment.getTime()) ||
    moment <= now ||
    moment.getTime() - now.getTime() > 366 * 86400000
  ) {
    notes.push('Choose a valid future date and time for the first run.')
    return { rate }
  }
  return { rate, next: moment.getTime() }
}

export function primeNaturalRoutine(raw: string, source: Source): void {
  const text = normalize(raw)
  const action = management(text)
  if (action) return primeRoutineRequest(action)
  const notes: string[] = []
  const title = named.exec(text)?.slice(1).find(Boolean)
  const content: string[] = []
  const input = text
    .replace(named, ' ')
    .replace(/"([^"]+)"|\B'([^']+)'/g, (_, a, b) => '\x01' + (content.push(a || b) - 1) + '\x02')
  const { rate, next } = schedule(input, notes, new Date())
  const count = quantity.exec(input)
  let remaining = count ? amount(count[1]) : 1
  if (!count && rate !== 'once') notes.push('No end count was specified. Review the proposed number of runs.')
  if (count && rate === 'once' && remaining > 1) notes.push('Choose a repeat interval to run more than once.')
  const price = budget.exec(input)?.[1]
  let task = input
    .replace(relative, ' ')
    .replace(quantity, ' ')
    .replace(budget, ' ')
    .replace(clock, ' ')
    .replace(date, ' ')
    .replace(recurring, ' ')
    .replace(weekday, ' ')
    .replace(/\b(?:tomorrow|today|tonight|noon|midnight|once|morning|evening|afternoon)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(
      /^(?:(?:schedule|automate|remind me|\/routine|(?:set(?: up)?|setup|make|create|add|start|build|save) (?:an? )?(?:new )?(?:recurring )?(?:routine|workflow|automation|scheduled task))\b)/i,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .replace(/^[\s,:-]+|[\s,:-]+$/g, '')
    .replace(/^(?:an? )?(?:new )?(?:routine|workflow|automation)\b/i, '')
    .trim()
    .replace(/^(?:to|that|for)\s+/i, '')
    .replace(/\s+(?:for|starting|on)$/i, '')
    .trim()
  task = task.replace(/\x01(\d+)\x02/g, (_, index) => content[Number(index)])
  const reuseJob =
    /\b(?:this|that|same|last|previous) (?:local )?(?:render|image|video|clip|song|music|track|picture|generation|job)\b/i.test(
      input,
    )
  const reusePrompt = /\b(?:this|that|same|last|previous) (?:chat )?(?:prompt|request|message)\b/i.test(input)
  const reuse =
    /^(?:(?:please )?(?:set|do|run|repeat|rerun|reuse|schedule|make|use|turn|convert|save|automate) )?(?:this|it|that)(?: up| again| (?:(?:into|as) )?a routine)?$/i.test(
      task,
    )
  const requested: LocalKind | undefined = /\b(?:image|poster|photo|picture|illustration|still)\b/i.test(task)
    ? 'image'
    : /\b(?:video|clip|movie|animation)\b/i.test(task)
      ? 'video'
      : /\b(?:song|music|instrumental|track)\b/i.test(task)
        ? 'music'
        : undefined
  const job =
    (reuseJob || (reuse && !reusePrompt)) &&
    source.job?.status === 'complete' &&
    (!requested || requested === source.job.kind)
      ? source.job
      : undefined
  const kind = job?.kind ?? requested
  const media =
    !!job || reuseJob || (kind && !/\b(?:write|summarize|review|analyze|prompt|ideas?|explain)\b/i.test(task))
  const replay = /\breplay\b/i.test(task)
  const verify =
    /\b(?:(?:do|run|rerun|repeat|perform) (?:(?:the|my|our|these|some) )?(?:(?:local|unit|source|project|repo|code) ){0,2}(?:checks?|tests?|verification)|(?:test|verify|check) (?:the |this |my |our |current )*(?:source|code|repository|repo|project|folder)|(?:local|project|source|repo) checks|unit tests)\b/i.test(
      task,
    )
  const mode: Routine['mode'] = media ? 'local-media' : replay ? 'replay' : verify ? 'verify' : 'prompt'
  const reviewRequested =
    mode === 'verify' &&
    /\b(?:fail(?:ed|s|ures?)?|errors?|breaks?)\b/i.test(input) &&
    /\b(?:summari[sz]e|summary|explain|analy[sz]e|analysis|diagnose|triage|review|suggest (?:a )?fix(?:es)?)\b/i.test(
      input,
    )
  const review =
    reviewRequested &&
    !/\bno (?:ai|summary|review)\b/i.test(input) &&
    (isLocalChat(source.model) ||
      !/\b(?:private|offline|local[ -]only|no (?:cloud|fortytwo|paid))\b/i.test(input))
  if (reviewRequested)
    notes.push(
      review
        ? 'Check the model, data and usage below before approving a failure review.'
        : 'Only local checks were selected. Reviews are off.',
    )
  if (job) task = job.prompt
  else if (reuseJob) {
    task = ''
    notes.push('No completed local result was supplied. Enter the prompt to render.')
  } else if (reuse || reusePrompt) {
    task = source.prompt || ''
    notes.push(
      task
        ? 'Using the previous prompt only. Review it before scheduling.'
        : 'No previous prompt was supplied. Enter a task.',
    )
  }
  if (job?.referenceId) notes.push('Reference images cannot be scheduled. Review the text-only prompt.')
  if (
    mode === 'prompt' &&
    !isLocalChat(source.model) &&
    /\b(?:private|offline|local(?:ly|[ -]only)?|no cloud|on (?:this|my) (?:pc|computer))\b/i.test(text)
  ) {
    task = ''
    notes.push('For a private prompt, choose Ollama or LM Studio and enter the prompt below.')
  }
  if (/\b(?:remind me|reminder|notify|notification)\b/i.test(text))
    notes.push('Results appear in History. This app does not send reminder notifications.')
  if (/\bimgn(?:ai)?\b/i.test(text))
    notes.push('imgnAI cannot run on a schedule. Choose a supported action before saving.')
  if (mode === 'verify')
    notes.push(
      source.project ? 'Review the connected project before saving.' : 'Choose the repository to check.',
    )
  if (price && /\b(?:total|overall|combined|in all)\b/i.test(text))
    notes.push('Only per-run caps are supported. Set a per-run amount that respects your total.')
  if (rate !== 'once' && !count) remaining = mode === 'local-media' ? 3 : 7
  if (remaining > (mode === 'local-media' ? 30 : 100) || !remaining)
    notes.push(
      'Review the run count. Schedules allow up to ' + (mode === 'local-media' ? 30 : 100) + ' runs.',
    )
  const fields: Extract<RoutineRequest, { action: 'create' }>['fields'] = {
    mode,
    rate,
    next,
    remaining,
    title: (
      title || (mode === 'verify' ? 'Project checks' : replay ? 'Replay' : job ? 'Local ' + job.kind : task)
    ).slice(0, 80),
    ...(mode === 'verify' ? { project: source.project || '' } : {}),
    ...(mode === 'prompt' || review
      ? {
          ...(review ? { failureReview: true as const } : { prompt: task }),
          model: source.model,
          budget: exemptChat(source.model)
            ? 0
            : price
              ? /\b(?:total|overall|combined|in all)\b/i.test(text)
                ? 0
                : Number(price)
              : undefined,
        }
      : {}),
    ...(mode === 'local-media'
      ? {
          prompt: task,
          mediaKind: kind,
          seconds: kind === 'video' ? (durationInText(text) ?? job?.seconds) : undefined,
        }
      : {}),
  }
  primeRoutineRequest({
    action: 'create',
    fields,
    notes,
    latestReplay: replay && /\b(?:last|latest|this|previous)\b/i.test(task),
    reuseScript: job?.kind === 'video',
  })
}
