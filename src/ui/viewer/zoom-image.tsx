import type { MouseEvent, PointerEvent, WheelEvent } from 'react'
import type { Point, Size, Zoom } from './zoom'

import { css } from '@emotion/react'
import { useRef, useState } from 'react'

import { FIT, fitSize, panned, toggled, wheeled } from './zoom'

const boxStyle = css`
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  cursor: zoom-in;
  touch-action: none;

  &[data-zoomed] {
    cursor: grab;
  }

  img {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
    user-select: none;
  }
`

type Props = { src: string, alt: string, onError: () => void }

/** A picture shown whole, zoomed by double click or the wheel about the pointer, and panned by dragging while zoomed. */
const ZoomImage = ({ src, alt, onError }: Props) => {
  const box = useRef<HTMLDivElement>(null)
  const image = useRef<HTMLImageElement>(null)
  const [zoom, setZoom] = useState<Zoom>(FIT)
  const drag = useRef<Point | null>(null)

  const frame = (): { image: Size, view: Size } => {
    const view = { width: box.current?.clientWidth ?? 0, height: box.current?.clientHeight ?? 0 }
    const natural = { width: image.current?.naturalWidth ?? 0, height: image.current?.naturalHeight ?? 0 }
    return { image: fitSize(natural, view), view }
  }

  const pointOf = (event: MouseEvent) => {
    const rect = box.current?.getBoundingClientRect()
    return rect ? { x: event.clientX - rect.left - rect.width / 2, y: event.clientY - rect.top - rect.height / 2 } : { x: 0, y: 0 }
  }

  return (
    <div
      ref={box}
      css={boxStyle}
      data-zoomed={zoom.scale > 1 || undefined}
      onDoubleClick={event => {
        const { image: fitted, view } = frame()
        setZoom(toggled(zoom, pointOf(event), fitted, view))
      }}
      onWheel={(event: WheelEvent) => {
        event.preventDefault()
        const { image: fitted, view } = frame()
        setZoom(wheeled(zoom, event.deltaY, pointOf(event), fitted, view))
      }}
      onPointerDown={(event: PointerEvent<HTMLDivElement>) => {
        if (zoom.scale <= 1) return
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { x: event.clientX, y: event.clientY }
      }}
      onPointerMove={event => {
        const from = drag.current
        if (!from) return
        drag.current = { x: event.clientX, y: event.clientY }
        const { image: fitted, view } = frame()
        setZoom(current => panned(current, { x: event.clientX - from.x, y: event.clientY - from.y }, fitted, view))
      }}
      onPointerUp={() => {
        drag.current = null
      }}
    >
      <img
        ref={image}
        src={src}
        alt={alt}
        draggable={false}
        onError={onError}
        style={{ transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})` }}
      />
    </div>
  )
}

export default ZoomImage
