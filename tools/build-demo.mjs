import { writeFile } from 'node:fs/promises'
const game = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Relay · flight test</title>
<style>
*{box-sizing:border-box}body{min-height:100vh;background:radial-gradient(ellipse at 90% 0,#354683,#121831 60%,#090f23);font:500 15px system-ui;color:#b5c5fb;margin:0;overflow:hidden}
main{width:84%;margin:7% auto}header,footer{display:flex;justify-content:space-between;align-items:center}
b{color:white;letter-spacing:4px}section{display:grid;grid-template-columns:repeat(5,1fr);gap:8px;margin:10vh 0}
i{display:grid;place-items:center;aspect-ratio:1.15;border:1px solid #738bd74d;border-radius:15px;background:#768ef012}
i:last-child{box-shadow:inset 0 0 35px #63ffce47;border:1px dashed #75fbd1}
svg{width:68%;filter:drop-shadow(0 0 12px #51baff)}
#state{color:#67e3ff;font-weight:bold;font-size:1.3em}
</style><main><header><b>RELAY</b><span>FLIGHT &nbsp; 01 / 05</span></header>
<section><i></i><i></i><i></i><i></i><i></i></section><footer><span>← &nbsp; Steer &nbsp; →</span><span id="state">In flight</span></footer></main>
<svg viewBox="0 0 100 100"><path fill="#c1f0ff" d="M5 10 95 50 5 90 21 50Z"/><path fill="#6d8afb" d="M5 90 95 50 21 50Z"/><path fill="#0e2248" d="M25 39 66 50 25 61Z"/></svg>
<script>
const ship=document.querySelector('svg'),slots=document.querySelectorAll('i')
let x=0
function paint(){slots[x].append(ship);document.querySelector('#state').textContent=x===GOAL?'Docked':'In flight'}
onkeydown=e=>{x=Math.min(4,Math.max(0,x+Number(e.key==='ArrowRight')-Number(e.key==='ArrowLeft')));paint()}
paint()
</script></html>`
for (const side of ['before', 'after'])
  await writeFile(
    new URL('../tests/fixtures/orbit-' + side + '/index.html', import.meta.url),
    game.replace('GOAL', side === 'before' ? '5' : '4'),
  )
