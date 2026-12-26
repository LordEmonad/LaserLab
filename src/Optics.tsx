import { useEffect, useRef } from 'react'

// Orthographic glass sections with a travelling focus. Keep the idle scene
// entirely local, and render a single still when motion is disabled.
export default function Optics() {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const el = ref.current!,
      ctx = el.getContext('2d')!
    const motion = matchMedia('(prefers-reduced-motion: reduce)')
    let frame = 0,
      previous = -100,
      aim = 0,
      angle = 0
    function beam(x: number, y: number, r: number, wide: number, tint: string) {
      ctx.save()
      ctx.translate(x, y)
      ctx.scale(wide, 1)
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, r)
      g.addColorStop(0, tint)
      g.addColorStop(1, 'rgba(0,85,255,0)')
      ctx.fillStyle = g
      ctx.fillRect(-r, -r, 2 * r, 2 * r)
      ctx.restore()
    }
    function paint(ms: number) {
      if (!motion.matches) frame = requestAnimationFrame(paint)
      if (ms - previous < 32 || document.hidden) return
      previous = ms
      const ratio = Math.min(devicePixelRatio, 2)
      if (el.width !== 900 * ratio) {
        el.width = 900 * ratio
        el.height = 240 * ratio
      }
      ctx.setTransform(ratio, 0, 0, ratio, 450 * ratio, 120 * ratio)
      ctx.clearRect(-450, -120, 900, 240)
      const time = ms * 0.001
      angle += (aim - angle) * 0.07
      ctx.globalCompositeOperation = 'lighter'
      beam(0, 6, 105, 2.9, 'rgba(0,80,240,.19)')
      for (let i = 0; i < 115; i++) {
        const x = Math.sin(i * 2.5) * 355,
          y = Math.sin(i * 4.37 + time * 0.16) * 90
        ctx.fillStyle = 'rgba(101,185,255,' + (0.12 + 0.12 * Math.sin(i + time)) + ')'
        ctx.fillRect(x, y, 1.4, 1.4)
      }
      const ray = ctx.createLinearGradient(-436, 0, 436, 0)
      for (const [stop, c] of [
        [0, '#006aff00'],
        [0.32, '#1885ff'],
        [0.56, '#eaffff'],
        [0.76, '#00aaff99'],
        [1, '#117aff00'],
      ] as const)
        ray.addColorStop(stop, c)
      ctx.strokeStyle = ray
      for (let i = -16; i <= 16; i++) {
        const d = i / 16
        ctx.lineWidth = i === 0 ? 1.5 : 0.6
        ctx.globalAlpha = i === 0 ? 1 : 0.22
        ctx.beginPath()
        ctx.moveTo(-436, d * 17)
        ctx.bezierCurveTo(-120, d * 7, -63, 0, 0, 0)
        ctx.bezierCurveTo(118, 0, 210, d * (22 + Math.sin(time) * 9), 436, d * 64)
        ctx.stroke()
      }
      ctx.globalAlpha = 1
      beam(0, 0, 5, 63, '#147dff9c')
      for (let i = 3; i >= -3; i--) {
        const f = Math.pow(Math.max(0, Math.cos(time * 1.5 + i * 0.68)), 6)
        const x = i * (30 + Math.sin(time * 0.85) * 2),
          y = i * (-2.4 + angle * 2) + Math.sin(time * 1.1 + i * 0.67) * 3
        ctx.save()
        ctx.translate(x, y)
        ctx.transform(
          0.49 + 0.07 * Math.sin(time * 0.64 + i * 0.4),
          -0.32 + angle * 0.08,
          -0.11 + 0.07 * Math.cos(time * 0.55),
          0.94,
          0,
          0,
        )
        ctx.beginPath()
        ctx.roundRect(-68, -68, 136, 136, 13)
        const glass = ctx.createLinearGradient(-66, -68, 55, 68)
        glass.addColorStop(0, '#8bdcff75')
        glass.addColorStop(0.18, '#186fff40')
        glass.addColorStop(0.47, '#061d452b')
        glass.addColorStop(0.82, '#1246e234')
        glass.addColorStop(1, '#65b8ff8a')
        ctx.fillStyle = glass
        ctx.fill()
        const edge = ctx.createLinearGradient(-68, 0, 68, 0)
        edge.addColorStop(0, '#206bff')
        edge.addColorStop(0.45, '#4c9bff77')
        edge.addColorStop(1, '#a5f3ff')
        ctx.strokeStyle = edge
        ctx.lineWidth = 1.3
        ctx.stroke()
        ctx.translate(4, 1)
        ctx.globalAlpha = 0.45
        ctx.stroke()
        ctx.lineWidth = 0.7
        for (const r of [48, 51, 57]) {
          ctx.beginPath()
          ctx.arc(0, 0, r, 0, Math.PI * 2)
          ctx.stroke()
        }
        ctx.restore()
        beam(x, 0, 32 + 21 * f, 0.4, 'rgba(32,155,255,' + (0.24 + 0.5 * f) + ')')
        beam(x, 0, 5 + 6 * f, 1.05, '#d4ffff')
      }
      beam(0, 0, 1.8, 125, '#b5ffff')
    }
    const pointer = (ev: PointerEvent) => {
      aim = ev.clientX / window.innerWidth - 0.5
    }
    const run = () => {
      cancelAnimationFrame(frame)
      previous = -100
      paint(0)
    }
    motion.addEventListener('change', run)
    window.addEventListener('pointermove', pointer)
    run()
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('pointermove', pointer)
      motion.removeEventListener('change', run)
    }
  }, [])
  return <canvas ref={ref} className="glassArt" aria-hidden="true" />
}
