export type Scene = 'alpine' | 'lake' | 'forest' | 'meadow' | 'flower'

/**
 * Paints a landscape that reads as a photograph and answers it as a base64 JPEG. It runs in a page through
 * `page.evaluate`, so it closes over nothing. The same arguments always paint the same picture.
 */
export const paintPhoto = async ([scene, W, H, seed]: [Scene, number, number, number]): Promise<string> => {
  const canvas = new OffscreenCanvas(W, H)
  const g = canvas.getContext('2d', { alpha: false }) as OffscreenCanvasRenderingContext2D
  const S = Math.min(W, H) / 1000

  let state = (seed * 2_654_435_761) % 2_147_483_647
  const rand = () => (state = (state * 16_807) % 2_147_483_647) / 2_147_483_647
  const between = (low: number, high: number) => low + rand() * (high - low)
  const pick = <T>(list: readonly T[]) => list[Math.floor(rand() * list.length)] as T
  const mix = (a: string, b: string, t: number) =>
    `#${[1, 3, 5].map(at => Math.round(parseInt(a.slice(at, at + 2), 16) * (1 - t) + parseInt(b.slice(at, at + 2), 16) * t).toString(16).padStart(2, '0')).join('')}`
  const stops = (gradient: CanvasGradient, colors: readonly string[]) => {
    colors.forEach((color, index) => gradient.addColorStop(index / (colors.length - 1), color))
    return gradient
  }
  const linear = (top: number, bottom: number, ...colors: string[]) => stops(g.createLinearGradient(0, top, 0, bottom), colors)
  const fill = (style: string | CanvasGradient, top = 0) => {
    g.fillStyle = style
    g.fillRect(0, top, W, H - top)
  }
  const disc = (x: number, y: number, radius: number, ...colors: string[]) => {
    g.fillStyle = stops(g.createRadialGradient(x, y, 0, x, y, radius), colors)
    g.beginPath()
    g.arc(x, y, radius, 0, Math.PI * 2)
    g.fill()
  }
  const ridge = (base: number, height: number, color: string, peaky = 1) => {
    const n = 512
    const line = [rand(), ...new Array<number>(n - 1).fill(0), rand()]
    for (let size = n, scale = 1; size > 1; size /= 2, scale *= 0.55) {
      for (let at = size / 2; at < n; at += size) line[at] = ((line[at - size / 2] ?? 0) + (line[at + size / 2] ?? 0)) / 2 + (rand() - 0.5) * scale
    }
    const [low, high] = [Math.min(...line), Math.max(...line)]
    const y = (x: number) => base - (((line[Math.round((x / W) * n)] ?? low) - low) / (high - low)) ** peaky * height
    g.beginPath()
    g.moveTo(0, H)
    for (let at = 0; at <= n; at++) g.lineTo((at / n) * W, y((at / n) * W))
    g.lineTo(W, H)
    g.fillStyle = color
    g.fill()
    return y
  }
  const trees = (ground: (x: number) => number, tallest: number, color: string, gap: number) => {
    g.beginPath()
    for (let x = 0; x <= W; x += between(0.4, 1.1) * gap) {
      const tall = tallest * between(0.55, 1)
      const foot = ground(x) + tallest * 0.15
      for (let tier = 0; tier < 6; tier++) {
        const top = foot - tall * (1 - tier * 0.15)
        g.moveTo(x, top)
        g.lineTo(x + tall * (0.05 + tier * 0.035), top + tall * 0.25)
        g.lineTo(x - tall * (0.05 + tier * 0.035), top + tall * 0.25)
      }
    }
    g.fillStyle = color
    g.fill()
  }
  const blobs = (count: number, colors: readonly string[], [small, big]: [number, number], [left, top, right, bottom]: [number, number, number, number], blur: number, alpha: number) => {
    g.save()
    g.filter = `blur(${blur}px)`
    for (let index = 0; index < count; index++) {
      g.globalAlpha = alpha * between(0.5, 1)
      g.fillStyle = pick(colors)
      g.beginPath()
      g.arc(between(left, right), between(top, bottom), between(small, big), 0, Math.PI * 2)
      g.fill()
    }
    g.restore()
  }

  const scenes: Record<Scene, () => void> = {
    alpine: () => {
      const [top, mid, low, far, near] = pick([
        ['#1f2d4f', '#7d6b8f', '#f2a66f', '#8a7fa0', '#1a1d2b'],
        ['#2b4f7a', '#8fb3cf', '#f4dcb8', '#7f98b3', '#1d2a33'],
        ['#16243d', '#4f6f93', '#e8b48a', '#6b7f9f', '#141a24'],
      ] as const)
      const horizon = H * between(0.5, 0.6)
      fill(linear(0, horizon + H * 0.1, top, mid, low))
      disc(W * between(0.3, 0.7), horizon - H * 0.05, W * 0.35, `${low}99`, `${low}00`)
      for (let layer = 0; layer < 5; layer++) {
        ridge(horizon + H * 0.085 * layer, H * (0.24 - layer * 0.03), mix(far, near, layer / 4), layer < 2 ? 1.6 : 1)
        if (layer < 4) fill(linear(horizon - H * 0.05, horizon + H * 0.085 * (layer + 1), `${low}00`, `${low}38`))
      }
    },
    lake: () => {
      const [top, low, far, near] = pick([
        ['#3f6f9c', '#d9e6ef', '#6f8aa3', '#28382f'],
        ['#26385e', '#f0b98c', '#5f6683', '#1b2226'],
        ['#5b86a8', '#e8eef0', '#8796a6', '#2f3b2c'],
      ] as const)
      const horizon = H * between(0.48, 0.56)
      fill(linear(0, horizon, top, low))
      blobs(18, ['#ffffff'], [60 * S, 180 * S], [0, 0, W, horizon * 0.6], 30 * S, 0.18)
      ridge(horizon, H * 0.28, far, 1.6)
      trees(ridge(horizon, H * 0.1, near), H * 0.07, near, 14 * S)
      g.save()
      g.filter = `blur(${3 * S}px)`
      g.setTransform(1, 0, 0, -1, 0, horizon * 2)
      g.drawImage(canvas, 0, 0, W, horizon, 0, 0, W, horizon)
      g.restore()
      fill('#0a141e47', horizon)
      g.fillStyle = '#ffffff0d'
      for (let line = 0; line < 160; line++) g.fillRect(between(-W * 0.2, W), horizon + (H - horizon) * rand() ** 1.6, between(40, 260) * S, Math.max(1, 1.4 * S))
    },
    forest: () => {
      const [fog, deep] = pick([['#c9d3cc', '#1c2b24'], ['#d7d2c4', '#2a2a22'], ['#b8c6cf', '#18242a']] as const)
      fill(linear(0, H, fog, '#eef0ea'))
      disc(W * between(0.2, 0.8), H * 0.25, W * 0.45, '#fff6dc80', '#fff6dc00')
      for (let layer = 0; layer < 5; layer++) {
        trees(x => H * (0.42 + layer * 0.13) + Math.sin((x / W) * 4 + layer) * H * 0.02, H * (0.22 + layer * 0.08), mix(fog, deep, 0.25 + layer * 0.18), (26 - layer * 3) * S)
        fill(linear(H * (0.25 + layer * 0.13), H * (0.55 + layer * 0.13), `${fog}00`, `${fog}73`))
      }
    },
    meadow: () => {
      const horizon = H * between(0.52, 0.62)
      const sun = W * between(0.2, 0.8)
      fill(linear(0, horizon, ...pick([['#7fa8c9', '#e9d3a7', '#f6c27f'], ['#4f86c6', '#a9cbe6', '#eef2e4'], ['#6d6f9e', '#d9a0a0', '#f4c58e']])))
      disc(sun, horizon - H * 0.06, W * 0.5, '#fff0c8d9', '#fff0c800')
      ridge(horizon + H * 0.02, H * 0.06, '#5b6a4a')
      blobs(40, ['#4b5a3d', '#56664a'], [18 * S, 60 * S], [0, horizon - H * 0.06, W, horizon], 2 * S, 0.9)
      fill(linear(horizon, H, '#a6a25c', '#7e8a3f', '#3f4f24'), horizon + H * 0.01)
      disc(sun, horizon + H * 0.04, W * 0.4, '#ffe2a059', '#ffe2a000')
      g.lineWidth = Math.max(1, 1.6 * S)
      g.globalAlpha = 0.7
      for (let blade = 0; blade < 1800; blade++) {
        const [depth, x] = [rand(), rand() * W]
        const [y, tall] = [horizon + H * 0.05 + depth * (H - horizon), (6 + depth * 70) * S]
        g.strokeStyle = pick(['#c9c27a', '#8d9a4a', '#5f6e33', '#e0cf8c'])
        g.beginPath()
        g.moveTo(x, y)
        g.quadraticCurveTo(x + between(-6, 6) * S, y - tall * 0.6, x + between(-14, 14) * S, y - tall)
        g.stroke()
      }
      g.globalAlpha = 1
      blobs(40, ['#ffe8a8', '#fff4d6'], [6 * S, 22 * S], [0, horizon, W, H], 6 * S, 0.35)
    },
    flower: () => {
      fill(linear(0, H, '#4f6b3a', '#1f2e1a'))
      blobs(70, ['#7f9e55', '#a7be6a', '#36502a', '#d8d88a'], [30 * S, 120 * S], [0, 0, W, H], 40 * S, 0.6)
      const [x, y, petal, petals] = [W * between(0.35, 0.65), H * between(0.38, 0.55), between(180, 260) * S, 12 + Math.floor(rand() * 9)]
      g.strokeStyle = '#3d5a2a'
      g.lineWidth = 14 * S
      g.beginPath()
      g.moveTo(x, y)
      g.quadraticCurveTo(x + 40 * S, y + H * 0.3, x - 20 * S, H)
      g.stroke()
      const shade = stops(g.createLinearGradient(0, 0, petal, 0), pick([['#f7d7e3', '#f4f1ea'], ['#e06a8e', '#f6b8c9'], ['#f7e08a', '#f3c24a'], ['#7a5cc4', '#c9b6f2']]))
      g.lineWidth = 2 * S
      g.strokeStyle = '#00000014'
      for (let index = 0; index < petals; index++) {
        g.setTransform(new DOMMatrix().translate(x, y).rotate((index / petals) * 360 + between(-3, 3)))
        g.fillStyle = shade
        g.beginPath()
        g.ellipse(petal * 0.55, 0, petal * 0.5, petal * 0.13, 0, 0, Math.PI * 2)
        g.fill()
        g.stroke()
      }
      g.resetTransform()
      disc(x, y, 70 * S, '#f6c64a', '#b8781e')
    },
  }
  scenes[scene]()

  disc(W / 2, H / 2, Math.hypot(W, H) * 0.6, '#0000', '#0000', '#00000052')
  const pixels = g.getImageData(0, 0, W, H)
  for (let at = 0; at < pixels.data.length; at += 4) {
    const noise = (rand() - 0.5) * 14
    for (const channel of [at, at + 1, at + 2]) pixels.data[channel] = (pixels.data[channel] ?? 0) + noise
  }
  g.putImageData(pixels, 0, 0)
  return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 })).arrayBuffer()).toBase64()
}
