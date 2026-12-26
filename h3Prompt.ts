import { signatureScene } from './h3Scenes'
import { directScene } from './h3Story'
export type H3Options = { consistency: boolean; montage: boolean; raw?: boolean }
export const defaults: H3Options = { consistency: true, montage: false }
export type H3Context = {
  local: boolean
  seconds?: number
  reference?: boolean
  aspect?: string
  silent?: boolean
  references?: { name: string; role: string }[]
  continuation?: boolean
}
export const isH3Video = (id: string) => /^(?:imgn-?h3|minimax-h3)$/i.test(id)
export const isH3Script = (s: string) =>
  (/subject_definitions:/i.test(s) && /detailed_description:/i.test(s) && /overall_soundscape:/i.test(s)) ||
  (/^DIRECTION\b/im.test(s) && /^TIMED (?:SHOTS|CLIPS)\b/im.test(s) && /^SOUND\b/im.test(s)) ||
  (s.length > 280 &&
    /(?:\d(?:\.\d+)?\s*[–—-]\s*\d+|\[shot \d+\])/i.test(s) &&
    /(?:audio|sound design|continuity|camera|shot 2|character references)/i.test(s))

export function localCast(s: string) {
  return {
    sol: /\bsol\b/i.test(s) && !/\b(?:without|no|exclude)\s+sol\b|\b(?:only|solo)\s+pip\b/i.test(s),
    pip: /\bpip\b/i.test(s) && !/\b(?:without|no|exclude)\s+pip\b|\b(?:only|solo)\s+sol\b/i.test(s),
  }
}
export const identities = {
  sol: 'Sol wears a saffron flight jacket and carries a brass compass. Keep the stitched cloud patch on the same sleeve.',
  pip: 'Pip keeps both folded paper wings and the same blue enamel beak. Let the paper flex when the air changes.',
}
function castLines(brief: string, ctx: H3Context, lock: boolean) {
  const refs = ctx.references || []
  const cast = localCast([brief, ...refs.map((r) => r.name)].join('\n'))
  const lines: string[] = []
  if (ctx.local) {
    if (cast.sol)
      lines.push(
        '<Picture 1> full body, <Picture 2> face and hair, <Picture 3> stance, <Picture 4> rear view and <Picture 5> walk all show the same Sol.',
      )
    if (cast.pip)
      lines.push(
        '<Picture ' +
          (cast.sol ? 6 : 1) +
          '> shows Pip. <Picture ' +
          (cast.sol ? 7 : 2) +
          '> three-quarter view, <Picture ' +
          (cast.sol ? 8 : 3) +
          '> side and <Picture ' +
          (cast.sol ? 9 : 4) +
          '> back are the same individual.',
      )
  } else {
    const groups = new Map<string, number[]>()
    refs.forEach(({ name, role }, i) => {
      const key = name.trim().toLowerCase()
      groups.set(key, [...(groups.get(key) || []), i + 1])
      lines.push('@Image' + (i + 1) + ' — ' + name.trim() + ', ' + role.trim() + '.')
    })
    for (const indices of groups.values())
      if (indices.length > 1)
        lines.push(
          indices.map((n) => '@Image' + n).join(' and ') +
            ' are views of one ' +
            refs[indices[0] - 1].name.trim() +
            '. Combine the facial details and body design into a single identity.',
        )
    if (ctx.reference && !refs.length)
      lines.push(
        'Begin from the supplied first frame. Maintain its perspective, silhouettes and scale as motion starts.',
      )
  }
  if (lock) {
    if (cast.sol) lines.push(identities.sol)
    if (cast.pip) lines.push(identities.pip)
    if (cast.sol && cast.pip)
      lines.push('Hold their relative heights and screen positions. Each appears once.')
    if (refs.length || (ctx.local && (cast.pip || cast.sol)))
      lines.push('Use the artwork for identity. Omit sheet backgrounds, labels, extra views and diagrams.')
    if (!lines.length)
      lines.push(
        'Keep only the requested subjects. Preserve their silhouettes, markings, materials and proportions throughout.',
      )
  }
  return { cast, lines }
}
const stamp = (seconds: number) => seconds.toFixed(1)
export function formatH3(
  prompt: string,
  options: H3Options = defaults,
  ctx: H3Context = { local: false },
): string {
  const brief = prompt.trim()
  if (!brief || options.raw || isH3Script(brief)) return prompt
  const seconds = ctx.local
    ? ctx.seconds === 10
      ? 10
      : 5
    : [5, 10, 15].includes(ctx.seconds || 0)
      ? ctx.seconds!
      : 15
  const aspect = ctx.local ? '9:16' : ctx.aspect || '9:16'
  const { cast, lines } = castLines(brief, ctx, options.consistency)
  const single =
    /\b(?:one take|single (?:shot|take)|(?:one |a )?continuous (?:take|shot)|no cuts?|uninterrupted)\b/i.test(
      brief,
    )
  const montage =
    !single &&
    (options.montage || (/\bmontage\b/i.test(brief) && !/\b(?:no|without) (?:a )?montage\b/i.test(brief)))
  const continuation =
    !!ctx.continuation || /\b(?:continue|extend|pick up (?:from|where)|carry on)\b/i.test(brief)
  const mode = continuation
    ? 'Continue from the last established action. Carry forward framing, screen direction, wardrobe, prop ownership, light and momentum. Advance the action without a second introduction.'
    : montage
      ? 'Distinct recordings with a clear break between beats. Each clip plays uninterrupted.'
      : 'One coherent scene. Keep the original geography.'
  const scene =
    (!single && !continuation && signatureScene(brief, seconds, montage, cast.sol, cast.pip)) ||
    directScene(brief, seconds, montage, cast, single, continuation)
  const continuity = [
    scene.continuity,
    options.consistency
      ? 'Preserve scale, eyelines and object ownership. Show contact and keep each visible consequence.'
      : '',
    /\b(?:text overlay|captions?|title card|subtitles?|watermark|on.screen text|typography|sign reads|text saying)\b/i.test(
      brief,
    )
      ? ''
      : 'Keep the image free of overlays, added lettering and watermarks.',
    /\b(?:loop|seamless)\b/i.test(brief)
      ? 'Match the last frame to the opening geometry, velocity and light for a seamless loop.'
      : '',
  ]
    .filter(Boolean)
    .join(' ')
  const quiet =
    ctx.silent ||
    /\b(?:no (?:sound|audio)|soundless|muted? (?:audio|output|sound|video)|silent (?:clip|film|video|output)|without audio)\b/i.test(
      brief,
    )
  const voice =
    /\b(?:says?|shouts?|whispers?|speaks?|narrated by|voiceover by|include (?:dialogue|narration))\b/i.test(
      brief,
    )
  const music =
    /\b(?:add|include|with|play)\s+(?:an? )?(?:[^.]{0,23} )?(?:score|soundtrack|music)\b/i.test(brief) &&
    !/\b(?:no|without) (?:generated )?(?:music|soundtrack|score)\b/i.test(brief)
  const sound = quiet
    ? 'Silent output.'
    : scene.sound +
      ' ' +
      (voice
        ? 'Only the requested speech.'
        : 'Environmental sound and synchronous physical Foley only. No dialogue, narration, singing, voices or laughter track.') +
      (music ? '' : ' No music or score.')
  let prev = 0
  const shots = scene.beats
    .map(({ end, action }, i) => {
      const from = prev
      prev = Math.round(end * seconds * 10) / 10
      return (ctx.local ? '[Shot ' + (i + 1) + '] ' : '') + stamp(from) + '–' + stamp(prev) + 's  ' + action
    })
    .join('\n')
  const head = seconds + ' seconds, ' + aspect + '. ' + mode + ' ' + scene.look
  const requirements = ctx.local
    ? brief.replace(
        /\b(?:5|10|five|ten)[ -]?(?:s|secs?|seconds?)\b(?=\s+(?:video|clip|animation|long)\b)/gi,
        seconds + '-second',
      )
    : brief
  return ctx.local
    ? [
        'subject_definitions:',
        lines.join('\n') || 'Use the subjects specified in the brief.',
        'summary:',
        (lines.some((x) => x.includes('<Picture ')) ? '[reference generation] ' : '') + requirements,
        head,
        'retention_analysis:',
        continuity,
        'detailed_description:',
        scene.space,
        shots,
        'overall_soundscape:',
        sound,
        'non_diegetic_music:',
        music ? 'As requested in the brief.' : 'None.',
      ].join('\n')
    : [
        'DIRECTION',
        requirements,
        head,
        ...(lines.length ? ['SUBJECTS & REFERENCES', ...lines] : []),
        'SETTING',
        scene.space,
        montage ? 'TIMED CLIPS' : 'TIMED SHOTS',
        shots,
        'CONTINUITY',
        continuity,
        'SOUND',
        sound,
      ].join('\n')
}
