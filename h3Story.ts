type Scene = {
  look: string
  space: string
  beats: { end: number; action: string }[]
  sound: string
  continuity: string
}
export function directScene(
  brief: string,
  seconds: number,
  montage: boolean,
  cast: { sol: boolean; pip: boolean },
  single: boolean,
  continuation: boolean,
): Scene {
  const has = (r: RegExp) => r.test(brief)
  const who = cast.sol ? 'Sol' : cast.pip ? 'Pip' : 'the subject'
  const short = seconds === 5
  const build = (
    look: string,
    space: string,
    steps: [number, string][],
    sound: string,
    continuity: string,
  ): Scene => {
    let beats = steps.map(([end, action]) => ({ end, action }))
    if (short && beats.length > 2)
      beats = [
        { end: 0.4, action: beats[0].action },
        { end: 1, action: beats.at(-1)!.action },
      ]
    if (single)
      beats = [
        {
          end: 1,
          action:
            'Stay on the same side of the action in a single unbroken take. ' +
            space +
            ' Let the requested movement resolve before settling the last frame.',
        },
      ]
    return { look, space, beats, sound, continuity }
  }
  if (continuation)
    return build(
      'Continue with the lens and exposure already in use.',
      'Start on the exact final arrangement. Use the last visible motion to motivate the next view.',
      [
        [0.24, 'Match the outgoing frame. Complete the ongoing movement at its current speed.'],
        [
          0.71,
          'Follow the consequence into the next action in the brief. Keep the same axis and light source.',
        ],
        [1, 'Settle on the changed state in a stable composition that can start the next clip.'],
      ],
      'Bridge the room tone. Synchronize contact, then return to the same ambience.',
      'No opening recap. Carry damage, ownership and direction forward.',
    )

  if (has(/cctv|security cam|doorbell/i))
    return build(
      'Wide fixed surveillance view in available light.',
      'Frame the entire path of the subject inside the field of view.',
      [[1, 'Keep the lens locked as ' + who + ' completes the action. Retain a still frame at the end.']],
      'Distant ambient sound with a gentle microphone hiss.',
      'Preserve the fixed perspective and do not add a timestamp.',
    )
  if (has(/road trip|nostalgi|friendship|childhood|summer memor/i))
    return build(
      'Travel diary in late afternoon light.',
      'Use the same direction of travel across every cut.',
      [
        [0.3, 'Begin beside the subject in a moving close view.'],
        [0.7, 'Widen slowly as the landscape takes shape.'],
        [1, 'Hold the horizon still while the subject completes the requested motion.'],
      ],
      'Quiet wind, a little road noise and the sounds of the requested activity.',
      'Keep companions and luggage in their original positions.',
    )
  if (has(/military|archiv|war documentary|snowball/i))
    return build(
      'Period field documentary. Monochrome film with clipped skies, fine gate weave and imperfect handheld framing.',
      'A single low vantage behind cover. Keep the horizon and line of advance consistent.',
      [
        [0.28, 'Start low on shoes pressing into uneven ground. A shadow crosses the operator.'],
        [0.65, 'Follow the movement a fraction late. Refocus on the gesture that sets the action in motion.'],
        [
          1,
          'The camera rises just above cover to show the actual scale of the event. Stay there as the last movement stops.',
        ],
      ],
      'Cloth against the recorder, footfalls, air against the microphone.',
      'Keep the operator behind the same cover. Preserve period details and the direction of movement.',
    )
  if (has(/\b(commercial|brand|product|advert|luxury|campaign|perfume|sneaker)\b/i))
    return build(
      'Controlled product photography. One grazing strip of light separates the silhouette from a matte background.',
      'Keep the product anchored to the same surface. Let the supplied brand materials determine color.',
      [
        [0.22, 'Macro at surface height. A traveling reflection traces a single distinctive material edge.'],
        [
          0.57,
          'Slide parallel to the surface. Reveal the point of contact and one functional detail in sharp focus.',
        ],
        [
          1,
          'Ease into a clean three-quarter hero angle. Hold the entire product and any requested mascot in a legible silhouette.',
        ],
      ],
      'A small material click in sync with contact, soft room air.',
      'Keep the proportions, finish and existing marks legible at phone size. Never redraw the brand.',
    )
  const phone = has(/smartphone|hood|phone footage|camera roll/i)
  const car = has(/car\b|truck|motorcycle|racing|drift|automotive|driving/i)
  const western = has(/western|saloon|cowboy|showdown/i)
  const horror = has(/horror|haunt|paranormal|eerie/i)
  const look = phone
    ? 'A friend films on a phone, slightly late to reframe. Ordinary daylight, mild exposure recovery.'
    : car
      ? 'Road-level tracking parallel to the vehicle. Let wheel speed and suspension carry the motion.'
      : western
        ? 'Italian western. Warm raking sun, long lenses and wood grain in deep shadow.'
        : horror
          ? 'Found footage. Let the narrow practical light and the edge of frame determine what can be seen.'
          : has(/clay|stop.motion/i)
            ? 'Handmade stop motion. Keep thumbprints and material seams on the same surfaces.'
            : 'Use the medium in the brief. Favor a clean silhouette, directional light and restrained movement.'
  const space = car
    ? 'Preserve lane, driver placement, paint, rims, tire contact and direction.'
    : western
      ? 'Stage both sides on a single sunlit axis. Hold back the object of attention until the payoff.'
      : horror
        ? 'Keep one dark threshold in the distance and foreground texture in focus.'
        : 'Let the key action fill the central third. Use the ground plane to show weight and distance.'
  const sound = phone
    ? 'Raw phone microphone, nearby handling and one crisp contact.'
    : car
      ? 'Road noise rises with speed, tires load under the turn, suspension settles.'
      : western
        ? 'Dry wind, a single board creak and close fabric movement. Drop the wind for the reveal.'
        : horror
          ? 'Let a quiet electrical hum drop away before one offscreen scrape.'
          : 'Close physical sounds matched to movement, with room tone from this setting. Leave space after the final contact.'
  const clauses = brief
    .split(/\s+(?:then|followed by|finally)\s+|[.;\n]+/i)
    .map((s) => s.trim())
    .filter(Boolean)
  const beats: [number, string][] = montage
    ? [
        [
          0.28,
          'First recording. Establish the subject at eye level in the middle of the first action. End as the movement completes.',
        ],
        [
          0.62,
          'New recording from beside the action. Show a different interaction in profile, keeping contact visible.',
        ],
        [
          1,
          'Last recording. Hold a wider angle through the payoff and the smallest reaction. End on the reaction.',
        ],
      ]
    : western
      ? [
          [0.25, 'Track beside the trail, keeping the ridgeline in view.'],
          [0.6, 'Pull back as the action crosses a sunlit patch of dust.'],
          [1, 'Rest on a quiet landscape as the dust settles.'],
        ]
      : car
        ? [
            [0.25, 'Track the near tire as the tread touches asphalt and the sidewall flexes.'],
            [0.7, 'From a fixed point inside, hold on the driver as the exterior moves past the glass.'],
            [1, 'A low curbside wide lets the vehicle cross the frame and settle on its suspension.'],
          ]
        : [
            [
              0.26,
              'At subject height, open tight on the first visible sign of intent. Leave room in the direction of travel.',
            ],
            [
              0.72,
              'Follow from the side as the main action completes. Keep its origin, contact and follow-through in one frame.',
            ],
            [
              1,
              'Settle into a clean view of the consequence. ' +
                (cast.sol
                  ? 'Keep Sol in view as the wind settles.'
                  : cast.pip
                    ? 'Let Pip fold both wings against the body.'
                    : 'Hold the final pose before cutting.'),
            ],
          ]
  if (clauses.length > 1 && clauses.length <= beats.length)
    for (let i = 0; i < clauses.length; i++)
      beats[Math.round((i * (beats.length - 1)) / (clauses.length - 1))][1] += ' ' + clauses[i] + '.'
  return build(
    look,
    space,
    beats,
    sound,
    'Keep the camera on the established side of the action. Let the requested ending stand.',
  )
}
