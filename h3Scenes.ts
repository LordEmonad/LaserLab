type Scene = {
  look: string
  space: string
  beats: { end: number; action: string }[]
  sound: string
  continuity: string
}

const examples: Record<string, [string, string, string, string, string, string]> = {
  'on a balloon voyage': [
    'A saffron balloon at dawn above terraced hills.',
    'Sol checks the wind with a narrow pennant.',
    'Pip releases the mooring loop.',
    'The basket leaves the grass. Follow its shadow over the ridge.',
    'Woven rope slides over wood. A short rush of flame fades into wind.',
    'Keep the cloud layer level and the mooring line below the basket.',
  ],
  'launch a paper glider': [
    'Bright workshop windows above a long table.',
    'Sol folds the last crease against a ruler.',
    'Pip taps the wingtip to check balance.',
    'The paper glider arcs through the window toward the garden.',
    'A paper crease, a quick flutter and leaves brushing the sill.',
    'Keep the same folded wing and the same open window.',
  ],
  'visit the observatory': [
    'A hillside observatory in cool moonlight.',
    'Sol turns the brass handle beside the telescope.',
    'Pip follows the rotating dome with a slow tilt.',
    'The slit opens onto a comet above the trees.',
    'Gears turn against a steady breeze.',
    'Keep the telescope aligned with the dome opening.',
  ],
  'plant a rooftop garden': [
    'Planters on a sunlit roof after a shower.',
    'Sol presses a shallow channel into the soil.',
    'Pip nudges a seed into the channel.',
    'A drop falls from the railing and darkens the soil.',
    'Light rain on metal, then one close drop.',
    'Keep the seed below the same section of railing.',
  ],
}
export function signatureScene(
  brief: string,
  seconds: number,
  montage: boolean,
  sol: boolean,
  pip: boolean,
): Scene | undefined {
  if (!sol || !pip || montage || !Number.isFinite(seconds) || seconds <= 0) return
  const key = /^sol (?:and|&) pip (.+)$/i.exec(
    brief
      .trim()
      .toLowerCase()
      .replace(/[.!]+$/, ''),
  )?.[1]
  const scene = key && Object.hasOwn(examples, key) ? examples[key] : undefined
  if (!scene) return
  const [space, first, second, final, sound, continuity] = scene
  const beats =
    seconds <= 5
      ? [
          { end: 0.55, action: first + ' ' + second },
          { end: 1, action: final },
        ]
      : [
          { end: 0.33, action: first },
          { end: 0.66, action: second },
          { end: 1, action: final },
        ]
  return { look: 'Illustrated travel journal with textured brushwork.', space, beats, sound, continuity }
}
