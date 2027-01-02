// Frozen BLOODCELL HistoryPoint contract. No project or user data is read.
export const files = {
  'package.json': '{"name":"replay-inspector","private":true,"type":"module"}\n',
  'tsconfig.json':
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        allowImportingTsExtensions: true,
        moduleResolution: 'bundler',
        target: 'ES2022',
        module: 'ESNext',
        types: [],
        skipLibCheck: true,
      },
      include: ['*.ts'],
    }) + '\n',
  'types.ts': `export interface HistoryPoint {
  tick: number;
  time: number;
  population: number;
  species: number;
  births: number;
  deaths: number;
  avgEnergy: number;
  avgGen: number;
  diversity: number;
  nutrient: number;
  biomass: number;
  herbivores: number;
  carnivores: number;
}
export type Sample = Pick<HistoryPoint,'tick'|'population'|'births'|'deaths'>
export interface Summary { peakTick: number; peakPopulation: number; net: number; turnover: number }
`,
  'normalize.ts': `import type { Sample } from './types.ts'
export function normalize(input: readonly Sample[]): Sample[] {
  return [...input]
}
`,
  'stats.ts': `import type { Sample, Summary } from './types.ts'
export function stats(sorted: readonly Sample[]): Summary | null {
  return null
}
`,
  'report.ts': `import type { Sample } from './types.ts'
import { normalize } from './normalize.ts'
import { stats } from './stats.ts'
export function report(input: readonly Sample[]): string {
  return 'TODO'
}
`,
}
export const prompt = `Finish the TypeScript replay inspector for BLOODCELL. Use exactly two parallel work subagents. Start both immediately and do your own implementation while they work. One owns normalize.ts, one owns stats.ts. You own report.ts and final review. Keep the existing public signatures. Only edit these three files. No shell commands. No packages. The evaluator runs tests separately. Keep each worker assignment concise. Review the results and give a short final answer when done.

normalize(input) returns a fresh array sorted by tick ascending, discarding any sample unless all four fields are nonnegative safe integers. On a duplicate tick the last valid input wins. No input mutation.
stats(sorted) takes already normalized samples. Return null for empty. Otherwise return peakTick (earliest tick with highest population), peakPopulation, net (last population minus first), turnover (last births minus first births plus last deaths minus first deaths, counters never reset). Include only these four fields.
report(input) must call normalize then stats. Return exactly "empty" for no valid data, otherwise "peak=42@7 net=+3 turnover=9" using those values with a plus on nonnegative net including zero. No trailing newline. All three functions must work on frozen inputs.`

// Same task and grants, using wording that the old permission classifier accepts.
export const neutral = prompt
  .replace('No shell commands.', 'Use the editor tools exclusively.')
  .replace('counters never reset', 'counters are monotonic')
