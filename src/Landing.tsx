import {
  ArrowUpRight,
  ArrowRight,
  ChevronDown,
  ShieldCheck,
  ScanLine,
  ChartNoAxesCombined,
  GitCompareArrows,
  CodeXml,
  MonitorSmartphone,
  Menu,
  X,
} from 'lucide-react'
import { useState } from 'react'
export function Brand() {
  return (
    <a href="/" className="brand">
      <img width="165" height="30" src="/laserlab.svg" alt="LaserLab" />
    </a>
  )
}
export function Publisher() {
  return (
    <a
      className="publisher"
      href="https://x.com/emonadmeme"
      target="_blank"
      rel="noopener noreferrer"
      aria-label="The Emonad Foundation on X, @emonadmeme"
    >
      <img src="/foundation.webp" alt="" width="29" height="34" />
      <span>
        The Emonad Foundation<small>@emonadmeme</small>
      </span>
      <ArrowUpRight />
    </a>
  )
}
const tools = [
  [ScanLine, 'Browser testing', 'Replay user flows and catch broken interactions across devices.'],
  [ChartNoAxesCombined, 'Performance lab', 'Measure Web Vitals, frame times and loading costs across runs.'],
  [CodeXml, 'Repository review', 'Trace failures to source lines and rerun supported tests in isolation.'],
  [GitCompareArrows, 'Verified fixes', 'Test patches in isolation and review the evidence before you merge.'],
] as const
const process = [
  [
    MonitorSmartphone,
    'Find it.',
    'Connect a repository, game build or authorized site. Describe a problem or ask for an audit. Watch the checks run and inspect the evidence.',
  ],
  [
    CodeXml,
    'Fix it.',
    'Choose a finding for Laser Blue to investigate, or use Autopilot to try eligible changes in disposable copies.',
  ],
  [
    ShieldCheck,
    'Prove it.',
    'LaserLab applies an eligible change to a second copy and repeats the checks. Review the results and export a verified patch.',
  ],
] as const
const FAQ = [
  [
    'What can I test?',
    'Inspect a local repository, run supported JavaScript and TypeScript tests, or check a static build or public HTTPS page. Game adapters can replay inputs. Some project commands require a local container runtime.',
  ],
  [
    'What stays on my machine?',
    'Your workspace and reports stay local. Model analysis sends the goal and selected evidence to Fortytwo. Review the source, screenshot and project access settings before starting.',
  ],
  [
    'Does an audit require an API key?',
    'Browser testing and local rules work without a key. For model analysis, set a dedicated FORTYTWO_API_KEY on the server, then configure spending limits in Settings.',
  ],
  [
    'Can LaserLab change my code?',
    'Audits use disposable copies and export approved patches. In Chat, connect a repository and review the diff and checks. Only Apply changes writes the draft to your files.',
  ],
]
export default function Landing() {
  const [menu, setMenu] = useState(false)
  return (
    <div className="landing">
      <header className="mast">
        <div className="bound flex">
          <Brand />
          <nav className={menu ? 'open' : ''} onClick={() => setMenu(false)}>
            <a href="#platform">Platform</a>
            <a href="#workflow">How it works</a>
            <a href="#faq">FAQ</a>
          </nav>
          <a href="/lab" className="btn mastBtn">
            Open lab <ArrowUpRight />
          </a>
          <button className="hamb" aria-label="Navigation" onClick={() => setMenu(!menu)}>
            {menu ? <X /> : <Menu />}
          </button>
        </div>
      </header>
      <main>
        <div className="bound hero">
          <div className="instrument">
            <div className="axis" />
            <img
              src="/optics.png"
              fetchPriority="high"
              alt="A blue laser refracts through four engraved glass plates"
            />
            <div className="ruler"></div>
            <span className="reticle r1">+</span>
            <span className="reticle r2">+</span>
            <span className="reticle r3">+</span>
            <span className="reticle r4">+</span>
          </div>
          <section className="intro">
            <div className="powered">
              <i />
              Powered by Fortytwo Laser Blue
            </div>
            <h1>
              Find it. Fix it.
              <br />
              <span>Prove it.</span>
            </h1>
            <p>
              Chat with Laser Blue, work in a repository, or test a game across devices. Review changes with
              the evidence beside them.
            </p>
            <div className="heroBtns flex">
              <a className="btn primary" href="/lab">
                Launch LaserLab <ArrowRight />
              </a>
              <a className="btn" href="#workflow">
                How it works <ChevronDown />
              </a>
            </div>
          </section>
        </div>
        <section className="features" id="platform">
          <div className="bound">
            {tools.map(([Icon, title, text]) => (
              <article key={title}>
                <Icon />
                <h2>{title}</h2>
                <p>{text}</p>
              </article>
            ))}
          </div>
        </section>
        <section className="bound explain" id="workflow">
          <div>
            <span className="kicker">How it works</span>
            <h2>
              From failing test
              <br />
              to verified change.
            </h2>
            <a href="/lab" className="link">
              Start an audit <ArrowRight />
            </a>
          </div>
          <div>
            {process.map(([Icon, name, body]) => (
              <article key={name}>
                <span className="step">
                  <Icon />
                </span>
                <div>
                  <h3>{name}</h3>
                  <p>{body}</p>
                </div>
              </article>
            ))}
          </div>
        </section>
        <section className="bound explain" id="faq">
          <div>
            <span className="kicker">FAQ</span>
            <h2>Inside the lab.</h2>
          </div>
          <div>
            {FAQ.map(([q, a]) => (
              <details key={q}>
                <summary>
                  {q}
                  <ChevronDown />
                </summary>
                <p>{a}</p>
              </details>
            ))}
          </div>
        </section>
      </main>
      <footer className="bound flex">
        <Brand />
        <Publisher />
        <a href="/lab">Open lab ↗</a>
      </footer>
    </div>
  )
}
