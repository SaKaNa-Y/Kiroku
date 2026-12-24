import { useEffect, useRef } from 'react'

// Draw in a fixed design space so a large window doesn't increase the dot count.
function paint(ctx: CanvasRenderingContext2D, seconds: number) {
  ctx.clearRect(0, 0, 520, 336)
  const phase = (seconds * Math.PI) / 10
  const drift = Math.sin(phase)
  const ripple = Math.sin(phase * 2)
  ctx.fillStyle = '#fff'
  for (let row = 0; row < 41; row++) {
    const strength = Math.sin((row / 41) * Math.PI) ** 1.1
    for (let column = 0; column < 58; column++) {
      const x = 210 + column * 5.4
      const y =
        210 +
        Math.sin(x * 0.017 + row * 0.041 + 0.48 * ripple) * 56 +
        Math.cos(x * 0.011 - row * 0.04 + 0.53 * drift) * 53 +
        (row - 20) * (2.25 + 1.85 * Math.sin(x * 0.029 + 0.36 * ripple))
      const alpha = strength * Math.min(1, (x - 210) / 172)
      ctx.globalAlpha = 0.06 + 0.38 * alpha
      ctx.beginPath()
      ctx.arc(x, y, 0.46 + 0.59 * alpha, 0, 2 * Math.PI)
      ctx.fill()
    }
  }
}

export function Wave() {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx) return
    ctx.setTransform(2, 0, 0, 2, 0, 0)
    const motion = matchMedia('(prefers-reduced-motion: reduce)')
    let timer: number | undefined
    let step = 0
    function sync() {
      window.clearInterval(timer)
      if (document.hidden) return
      paint(ctx!, step / 20)
      if (!motion.matches) timer = window.setInterval(() => paint(ctx!, ++step / 20), 50)
    }
    sync()
    motion.addEventListener('change', sync)
    document.addEventListener('visibilitychange', sync)
    return () => {
      window.clearInterval(timer)
      motion.removeEventListener('change', sync)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [])
  return <canvas aria-hidden="true" className="wave" ref={canvas} width={1040} height={672} />
}
