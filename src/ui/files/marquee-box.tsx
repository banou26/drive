import type { Rect } from './marquee'

import { marqueeBoxStyle } from './list-style'

/** Translucent drag-selection overlay rendered inside the scrollable files container. */
const MarqueeBox = ({ rect }: { rect: Rect | null }) => {
  if (!rect) return null
  return (
    <div
      data-marquee
      aria-hidden
      css={marqueeBoxStyle}
      style={{
        left: rect.left,
        top: rect.top,
        width: rect.right - rect.left,
        height: rect.bottom - rect.top,
      }}
    />
  )
}

export default MarqueeBox
