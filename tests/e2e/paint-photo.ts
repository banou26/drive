export type Scene = 'alpine' | 'lake' | 'coast' | 'pier' | 'forest' | 'night' | 'city' | 'meadow' | 'snow' | 'autumn' | 'flower' | 'facade'

/**
 * Paints a landscape that reads as a photograph and answers it as a base64 JPEG. It runs in a page through
 * `page.evaluate`, so it closes over nothing. The same arguments always paint the same picture.
 */
export const paintPhoto = async ([scene, width, height, seed]: [Scene, number, number, number]): Promise<string> => {
  const canvas = new OffscreenCanvas(width, height)
  const g = canvas.getContext('2d', { alpha: false }) as OffscreenCanvasRenderingContext2D
  const W = width
  const H = height
  const S = Math.min(W, H) / 1000

  let state = seed * 7919 + 17
  const rand = () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const channels = (hex: string) => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16))
  const mix = (a: string, b: string, t: number, alpha = 1) => {
    const [from, to] = [channels(a), channels(b)]
    return `rgba(${from.map((value, index) => Math.round(value + ((to[index] ?? 0) - value) * t)).join(',')},${alpha})`
  }
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)] as T
  const between = (low: number, high: number) => low + rand() * (high - low)

  const vertical = (stops: Array<[number, string]>, top = 0, bottom = H) => {
    const fill = g.createLinearGradient(0, top, 0, bottom)
    for (const [at, color] of stops) fill.addColorStop(at, color)
    return fill
  }
  const sky = (stops: Array<[number, string]>, bottom = H) => {
    g.fillStyle = vertical(stops, 0, bottom)
    g.fillRect(0, 0, W, bottom)
  }
  const glow = (x: number, y: number, radius: number, color: string, alpha: number) => {
    const fill = g.createRadialGradient(x, y, 0, x, y, radius)
    fill.addColorStop(0, color)
    fill.addColorStop(1, 'rgba(0,0,0,0)')
    g.globalAlpha = alpha
    g.fillStyle = fill
    g.fillRect(x - radius, y - radius, radius * 2, radius * 2)
    g.globalAlpha = 1
  }
  const profile = (steps: number, roughness: number) => {
    const n = 2 ** steps
    const line = new Array<number>(n + 1).fill(0)
    line[0] = rand() - 0.5
    line[n] = rand() - 0.5
    let scale = 1
    for (let size = n; size > 1; size /= 2) {
      for (let at = size / 2; at < n; at += size) line[at] = ((line[at - size / 2] ?? 0) + (line[at + size / 2] ?? 0)) / 2 + (rand() - 0.5) * scale
      scale *= roughness
    }
    return line
  }
  const ridge = (base: number, height: number, color: string | CanvasGradient, roughness = 0.55, peaky = false) => {
    const line = profile(9, roughness)
    const low = Math.min(...line)
    const high = Math.max(...line)
    g.beginPath()
    g.moveTo(0, H)
    line.forEach((value, index) => {
      const lift = (value - low) / (high - low || 1)
      g.lineTo((index / (line.length - 1)) * W, base - (peaky ? lift ** 1.6 : lift) * height)
    })
    g.lineTo(W, H)
    g.closePath()
    g.fillStyle = color
    g.fill()
    return (x: number) => {
      const index = Math.round((x / W) * (line.length - 1))
      const lift = ((line[index] ?? 0) - low) / (high - low || 1)
      return base - (peaky ? lift ** 1.6 : lift) * height
    }
  }
  const pine = (x: number, ground: number, tall: number, color: string) => {
    g.fillStyle = color
    g.beginPath()
    const tiers = 7
    g.moveTo(x, ground - tall)
    for (let tier = 1; tier <= tiers; tier++) {
      const y = ground - tall + (tall * 0.9 * tier) / tiers
      const reach = (tall * 0.2 * tier) / tiers
      g.lineTo(x + reach, y)
      g.lineTo(x + reach * 0.35, y - tall * 0.02)
    }
    g.lineTo(x + tall * 0.02, ground)
    g.lineTo(x - tall * 0.02, ground)
    for (let tier = tiers; tier >= 1; tier--) {
      const y = ground - tall + (tall * 0.9 * tier) / tiers
      const reach = (tall * 0.2 * tier) / tiers
      g.lineTo(x - reach * 0.35, y - tall * 0.02)
      g.lineTo(x - reach, y)
    }
    g.closePath()
    g.fill()
  }
  const treeline = (line: (x: number) => number, tallest: number, color: string, density: number) => {
    for (let x = -20; x < W + 20; x += between(0.4, 1.1) * density) pine(x, line(x) + tallest * 0.15, tallest * between(0.55, 1), color)
  }
  const mirror = (horizon: number, darken: string, blur: number) => {
    const copy = new OffscreenCanvas(W, Math.ceil(horizon))
    ;(copy.getContext('2d') as OffscreenCanvasRenderingContext2D).drawImage(canvas, 0, 0)
    g.save()
    g.filter = `blur(${blur}px)`
    g.translate(0, horizon * 2)
    g.scale(1, -1)
    g.drawImage(copy, 0, 0)
    g.restore()
    g.fillStyle = darken
    g.fillRect(0, horizon, W, H - horizon)
    g.fillStyle = 'rgba(255,255,255,0.05)'
    for (let line = 0; line < 160; line++) {
      const y = horizon + (H - horizon) * rand() ** 1.6
      g.fillRect(between(-W * 0.2, W), y, between(40, 260) * S, Math.max(1, 1.4 * S))
    }
  }
  const blobs = (count: number, colors: readonly string[], size: [number, number], area: [number, number, number, number], blur: number, alpha: number) => {
    g.save()
    g.filter = `blur(${blur}px)`
    for (let index = 0; index < count; index++) {
      g.globalAlpha = alpha * between(0.5, 1)
      g.fillStyle = pick(colors)
      g.beginPath()
      g.arc(between(area[0], area[2]), between(area[1], area[3]), between(size[0], size[1]), 0, Math.PI * 2)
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
      sky([[0, top], [0.6, mid], [1, low]], horizon + H * 0.1)
      glow(W * between(0.3, 0.7), horizon - H * 0.05, W * 0.35, low, 0.6)
      for (let layer = 0; layer < 5; layer++) {
        const color = mix(far, near, layer / 4)
        ridge(horizon + H * 0.085 * layer, H * (0.24 - layer * 0.03), color, 0.56, layer < 2)
        if (layer < 4) {
          g.fillStyle = vertical([[0, 'rgba(255,255,255,0)'], [1, mix(low, low, 0, 0.22)]], horizon - H * 0.05, horizon + H * 0.085 * (layer + 1))
          g.fillRect(0, 0, W, H)
        }
      }
    },
    lake: () => {
      const [top, low, far, near] = pick([
        ['#3f6f9c', '#d9e6ef', '#6f8aa3', '#28382f'],
        ['#26385e', '#f0b98c', '#5f6683', '#1b2226'],
      ] as const)
      const horizon = H * between(0.48, 0.56)
      sky([[0, top], [1, low]], horizon)
      blobs(18, ['#ffffff'], [60 * S, 180 * S], [0, 0, W, horizon * 0.6], 30 * S, 0.18)
      ridge(horizon, H * 0.28, far, 0.55, true)
      const shore = ridge(horizon, H * 0.1, near, 0.5)
      treeline(shore, H * 0.07, near, 14 * S)
      mirror(horizon, 'rgba(10,20,30,0.28)', 3 * S)
    },
    coast: () => {
      const horizon = H * between(0.42, 0.5)
      sky([[0, '#4f86b8'], [0.7, '#a9c8df'], [1, '#e3edf2']], horizon)
      blobs(14, ['#ffffff', '#eef3f7'], [80 * S, 220 * S], [0, horizon * 0.15, W, horizon * 0.7], 40 * S, 0.35)
      g.fillStyle = vertical([[0, '#3d7591'], [1, '#173d55']], horizon, H)
      g.fillRect(0, horizon, W, H - horizon)
      g.fillStyle = 'rgba(255,255,255,0.18)'
      for (let wave = 0; wave < 700; wave++) {
        const depth = rand() ** 1.8
        const y = horizon + depth * (H - horizon)
        g.fillRect(rand() * W, y, (8 + depth * 90) * S, Math.max(1, depth * 3 * S))
      }
      const land = rand() < 0.5
      g.save()
      if (land) {
        g.translate(W, 0)
        g.scale(-1, 1)
      }
      g.fillStyle = '#4b5a3f'
      g.beginPath()
      g.moveTo(0, horizon - H * 0.12)
      g.bezierCurveTo(W * 0.15, horizon - H * 0.13, W * 0.28, horizon - H * 0.04, W * 0.38, horizon + H * 0.01)
      g.lineTo(0, horizon + H * 0.02)
      g.fill()
      g.fillStyle = '#2f3a2a'
      g.beginPath()
      g.moveTo(0, horizon - H * 0.06)
      g.bezierCurveTo(W * 0.12, horizon - H * 0.05, W * 0.2, horizon, W * 0.26, horizon + H * 0.02)
      g.lineTo(0, horizon + H * 0.03)
      g.fill()
      g.restore()
      g.fillStyle = vertical([[0, '#d8c8a8'], [1, '#b49c78']], H * 0.82, H)
      g.beginPath()
      g.moveTo(0, H * 0.86)
      g.bezierCurveTo(W * 0.3, H * 0.82, W * 0.6, H * 0.9, W, H * 0.84)
      g.lineTo(W, H)
      g.lineTo(0, H)
      g.fill()
      g.fillStyle = 'rgba(255,255,255,0.55)'
      g.beginPath()
      g.moveTo(0, H * 0.86)
      g.bezierCurveTo(W * 0.3, H * 0.82, W * 0.6, H * 0.9, W, H * 0.84)
      g.lineTo(W, H * 0.845)
      g.bezierCurveTo(W * 0.6, H * 0.905, W * 0.3, H * 0.835, 0, H * 0.87)
      g.fill()
    },
    pier: () => {
      const horizon = H * 0.5
      sky([[0, '#2c3557'], [0.55, '#b0697a'], [0.85, '#f0a067'], [1, '#f7cf8f']], horizon)
      const sunX = W * between(0.4, 0.6)
      glow(sunX, horizon, W * 0.4, '#ffd59a', 0.7)
      g.fillStyle = '#ffe7b8'
      g.beginPath()
      g.arc(sunX, horizon - 12 * S, 34 * S, 0, Math.PI * 2)
      g.fill()
      g.fillStyle = vertical([[0, '#b98572'], [0.3, '#5a4a5c'], [1, '#1f2234']], horizon, H)
      g.fillRect(0, horizon, W, H - horizon)
      g.fillStyle = 'rgba(255,214,160,0.35)'
      for (let line = 0; line < 220; line++) {
        const depth = rand() ** 1.5
        const spread = (20 + depth * 220) * S
        g.fillRect(sunX + (rand() - 0.5) * spread * 2, horizon + depth * (H - horizon), between(10, 50) * S * (0.3 + depth), Math.max(1, depth * 3 * S))
      }
      const vanish = W * 0.5
      g.fillStyle = '#1a1416'
      g.beginPath()
      g.moveTo(vanish - 6 * S, horizon + 4 * S)
      g.lineTo(vanish + 6 * S, horizon + 4 * S)
      g.lineTo(W * 0.66, H)
      g.lineTo(W * 0.34, H)
      g.fill()
      for (let post = 1; post < 14; post++) {
        const t = (post / 14) ** 2.2
        const y = horizon + 4 * S + t * (H - horizon)
        const half = 6 * S + t * (W * 0.16)
        const tall = 6 * S + t * H * 0.22
        g.fillRect(vanish - half - tall * 0.04, y - tall, tall * 0.06, tall)
        g.fillRect(vanish + half - tall * 0.02, y - tall, tall * 0.06, tall)
      }
    },
    forest: () => {
      const [fog, deep] = pick([['#c9d3cc', '#1c2b24'], ['#d7d2c4', '#2a2a22'], ['#b8c6cf', '#18242a']] as const)
      sky([[0, fog], [1, '#eef0ea']])
      glow(W * between(0.2, 0.8), H * 0.25, W * 0.45, '#fff6dc', 0.5)
      for (let layer = 0; layer < 5; layer++) {
        const color = mix(fog, deep, 0.25 + layer * 0.18)
        const line = (x: number) => H * (0.55 + layer * 0.1) + Math.sin(x / W * 4 + layer) * H * 0.02
        treeline(line, H * (0.28 + layer * 0.12), color, (26 - layer * 3) * S)
        g.fillStyle = vertical([[0, 'rgba(0,0,0,0)'], [1, mix(fog, fog, 0, 0.45)]], H * (0.3 + layer * 0.1), H * (0.62 + layer * 0.1))
        g.fillRect(0, 0, W, H)
      }
    },
    night: () => {
      sky([[0, '#05070f'], [0.7, '#111a33'], [1, '#243553']])
      for (let star = 0; star < 2600; star++) {
        g.globalAlpha = rand() ** 3
        g.fillStyle = pick(['#ffffff', '#dbe6ff', '#fff1d6'])
        const size = rand() < 0.97 ? 1.1 * S : 2.4 * S
        g.fillRect(rand() * W, rand() * H * 0.85, size, size)
      }
      g.globalAlpha = 1
      g.save()
      g.translate(W * 0.5, H * 0.45)
      g.rotate(between(-0.9, -0.5))
      blobs(500, ['#a9b7e0', '#e7d4c4', '#6e7fb5'], [12 * S, 60 * S], [-W, -H * 0.07, W, H * 0.07], 24 * S, 0.08)
      blobs(90, ['#0a0d18'], [6 * S, 22 * S], [-W * 0.8, -H * 0.015, W * 0.8, H * 0.015], 10 * S, 0.22)
      g.restore()
      const ground = ridge(H * 0.92, H * 0.16, '#06080d', 0.5)
      treeline(ground, H * 0.12, '#06080d', 9 * S)
    },
    city: () => {
      const horizon = H * 0.64
      sky([[0, '#1b2440'], [0.6, '#5a4f73'], [1, '#d28a6a']], horizon)
      let x = -10
      while (x < W) {
        const wide = between(40, 120) * S
        const tall = between(0.08, 0.42) * H * (Math.abs(x - W / 2) < W * 0.2 ? 1.3 : 1)
        g.fillStyle = pick(['#141826', '#1a1f30', '#10131d'])
        g.fillRect(x, horizon - tall, wide, tall)
        for (let wy = horizon - tall + 8 * S; wy < horizon - 6 * S; wy += 9 * S) {
          for (let wx = x + 5 * S; wx < x + wide - 6 * S; wx += 8 * S) {
            if (rand() < 0.32) {
              g.fillStyle = pick(['#ffd79a', '#ffe9c4', '#f6c27a', '#cfe3ff'])
              g.globalAlpha = between(0.5, 1)
              g.fillRect(wx, wy, 3.4 * S, 4.2 * S)
              g.globalAlpha = 1
            }
          }
        }
        x += wide + between(0, 8) * S
      }
      mirror(horizon, 'rgba(8,10,20,0.45)', 4 * S)
    },
    meadow: () => {
      const horizon = H * between(0.52, 0.62)
      sky([[0, '#7fa8c9'], [0.65, '#e9d3a7'], [1, '#f6c27f']], horizon)
      const sunX = W * between(0.2, 0.8)
      glow(sunX, horizon - H * 0.06, W * 0.5, '#fff0c8', 0.85)
      ridge(horizon + H * 0.02, H * 0.06, '#5b6a4a', 0.6)
      blobs(40, ['#4b5a3d', '#56664a'], [18 * S, 60 * S], [0, horizon - H * 0.06, W, horizon], 2 * S, 0.9)
      g.fillStyle = vertical([[0, '#a6a25c'], [0.4, '#7e8a3f'], [1, '#3f4f24']], horizon, H)
      g.fillRect(0, horizon + H * 0.01, W, H)
      glow(sunX, horizon + H * 0.04, W * 0.4, '#ffe2a0', 0.35)
      g.lineWidth = Math.max(1, 1.6 * S)
      for (let blade = 0; blade < 1800; blade++) {
        const depth = rand()
        const bx = rand() * W
        const by = horizon + H * 0.05 + depth * (H - horizon)
        const tall = (6 + depth * 70) * S
        g.strokeStyle = pick(['#c9c27a', '#8d9a4a', '#5f6e33', '#e0cf8c'])
        g.globalAlpha = 0.7
        g.beginPath()
        g.moveTo(bx, by)
        g.quadraticCurveTo(bx + between(-6, 6) * S, by - tall * 0.6, bx + between(-14, 14) * S, by - tall)
        g.stroke()
      }
      g.globalAlpha = 1
      blobs(40, ['#ffe8a8', '#fff4d6'], [6 * S, 22 * S], [0, horizon, W, H], 6 * S, 0.35)
    },
    snow: () => {
      sky([[0, '#2c6db3'], [1, '#bcd7ee']], H * 0.6)
      ridge(H * 0.5, H * 0.32, '#c9d6e6', 0.58, true)
      ridge(H * 0.6, H * 0.26, '#f3f6fa', 0.58, true)
      const hill = ridge(H * 0.8, H * 0.14, '#e8eef5', 0.5)
      treeline(hill, H * 0.16, '#1f3a2e', 18 * S)
      g.fillStyle = vertical([[0, '#e9eff6'], [1, '#cdd9e6']], H * 0.85, H)
      g.fillRect(0, H * 0.88, W, H)
    },
    autumn: () => {
      sky([[0, '#d79a4a'], [1, '#6b4426']])
      blobs(160, ['#e2913a', '#c4552b', '#f0c060', '#9c3f25', '#e8b04a'], [30 * S, 110 * S], [0, 0, W, H * 0.8], 26 * S, 0.7)
      for (let trunk = 0; trunk < 7; trunk++) {
        const tx = between(0, W)
        const near = rand()
        g.fillStyle = mix('#8a5a3a', '#2a1d16', 0.5 + near * 0.5)
        const wide = (10 + near * 40) * S
        g.fillRect(tx, 0, wide, H * (0.78 + near * 0.1))
      }
      g.fillStyle = vertical([[0, '#8a4f28'], [1, '#4a2a18']], H * 0.75, H)
      g.fillRect(0, H * 0.78, W, H)
      blobs(500, ['#e5923c', '#c45a2c', '#f2c25e', '#a8452a'], [3 * S, 9 * S], [0, H * 0.79, W, H], 0.6 * S, 0.9)
    },
    flower: () => {
      sky([[0, '#4f6b3a'], [1, '#1f2e1a']])
      blobs(70, ['#7f9e55', '#a7be6a', '#36502a', '#d8d88a'], [30 * S, 120 * S], [0, 0, W, H], 40 * S, 0.6)
      const cx = W * between(0.4, 0.6)
      const cy = H * between(0.4, 0.55)
      const petal = 230 * S
      const [outer, inner] = pick([['#f4f1ea', '#f7d7e3'], ['#f6b8c9', '#e06a8e'], ['#f3c24a', '#f7e08a']] as const)
      g.strokeStyle = '#3d5a2a'
      g.lineWidth = 14 * S
      g.beginPath()
      g.moveTo(cx, cy)
      g.quadraticCurveTo(cx + 40 * S, cy + H * 0.3, cx - 20 * S, H)
      g.stroke()
      const count = 16
      for (let index = 0; index < count; index++) {
        g.save()
        g.translate(cx, cy)
        g.rotate((index / count) * Math.PI * 2 + between(-0.05, 0.05))
        const fill = g.createLinearGradient(0, 0, petal, 0)
        fill.addColorStop(0, inner)
        fill.addColorStop(1, outer)
        g.fillStyle = fill
        g.beginPath()
        g.ellipse(petal * 0.55, 0, petal * 0.5, petal * 0.13, 0, 0, Math.PI * 2)
        g.fill()
        g.strokeStyle = 'rgba(0,0,0,0.08)'
        g.lineWidth = 2 * S
        g.stroke()
        g.restore()
      }
      const core = g.createRadialGradient(cx, cy, 0, cx, cy, 70 * S)
      core.addColorStop(0, '#f6c64a')
      core.addColorStop(1, '#b8781e')
      g.fillStyle = core
      g.beginPath()
      g.arc(cx, cy, 70 * S, 0, Math.PI * 2)
      g.fill()
      g.fillStyle = 'rgba(90,50,10,0.5)'
      for (let dot = 0; dot < 220; dot++) {
        const angle = rand() * Math.PI * 2
        const radius = Math.sqrt(rand()) * 64 * S
        g.fillRect(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius, 3 * S, 3 * S)
      }
    },
    facade: () => {
      sky([[0, '#2f6fb5'], [1, '#9cc4e6']])
      blobs(10, ['#ffffff'], [80 * S, 200 * S], [0, 0, W, H], 50 * S, 0.25)
      const tilt = between(-0.18, 0.18)
      g.save()
      g.translate(W / 2, H)
      g.transform(1, tilt * 0.4, 0, 1, 0, 0)
      g.translate(-W / 2, -H)
      const left = W * 0.12
      const right = W * 0.92
      const top = H * 0.1
      g.fillStyle = '#d9dde2'
      g.fillRect(left, top, right - left, H)
      const cols = 9
      const rows = 14
      const cellW = (right - left) / cols
      const cellH = (H - top) / rows
      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++) {
          const x = left + col * cellW + cellW * 0.12
          const y = top + row * cellH + cellH * 0.14
          const fill = g.createLinearGradient(x, y, x + cellW, y + cellH)
          fill.addColorStop(0, '#5d8fbf')
          fill.addColorStop(1, rand() < 0.2 ? '#c9dcec' : '#27496e')
          g.fillStyle = fill
          g.fillRect(x, y, cellW * 0.76, cellH * 0.72)
        }
      }
      g.fillStyle = 'rgba(0,0,0,0.18)'
      g.fillRect(left + (right - left) * 0.62, top, (right - left) * 0.38, H)
      g.restore()
    },
  }

  scenes[scene]()

  const shade = g.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.hypot(W, H) * 0.6)
  shade.addColorStop(0, 'rgba(0,0,0,0)')
  shade.addColorStop(1, 'rgba(0,0,0,0.32)')
  g.fillStyle = shade
  g.fillRect(0, 0, W, H)

  const pixels = g.getImageData(0, 0, W, H)
  const data = pixels.data
  for (let index = 0; index < data.length; index += 4) {
    const noise = (rand() - 0.5) * 14
    data[index] = (data[index] ?? 0) + noise
    data[index + 1] = (data[index + 1] ?? 0) + noise
    data[index + 2] = (data[index + 2] ?? 0) + noise
  }
  g.putImageData(pixels, 0, 0)

  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 })).arrayBuffer())
  let text = ''
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return btoa(text)
}
