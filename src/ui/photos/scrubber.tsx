import type { KeyboardEvent, PointerEvent } from 'react'
import type { Row } from './layout'

import { css } from '@emotion/react'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'

import { monthLabel } from './labels'
import { monthAt, stops } from './layout'

export const SCRUBBER = 40

const style = css`
  position: relative;
  flex: none;
  width: ${SCRUBBER}px;
  cursor: pointer;
  touch-action: none;
  user-select: none;

  &:focus-visible {
    outline-offset: -2px;
  }
`

const yearStyle = css`
  position: absolute;
  right: 6px;
  color: var(--muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  line-height: 1;
  pointer-events: none;
`

const markStyle = css`
  position: absolute;
  right: 4px;
  width: 16px;
  height: 2px;
  background: var(--accent);
  pointer-events: none;
`

const bubbleStyle = css`
  position: absolute;
  right: ${SCRUBBER + 4}px;
  z-index: 2;
  padding: 4px 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--elevated);
  font-size: 13px;
  white-space: nowrap;
  transform: translateY(-50%);
  pointer-events: none;
`

const LABEL_GAP = 14
// The track sits this far inside the scrubber, and a year label this far below its own place, clear of the 2px mark.
const INSET = 8
const BELOW_MARK = 4
const LABEL_HEIGHT = 11

type Props = { rows: readonly Row[], at: number, onSeek: (fraction: number) => void }

/** The years down the right edge; pointing shows the month there, and a click or release scrolls to it. */
const Scrubber = ({ rows, at, onSeek }: Props) => {
  const ref = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState(0)
  const [pointer, setPointer] = useState<number | null>(null)
  const dragging = useRef(false)
  const marks = useMemo(() => stops(rows), [rows])
  const track = Math.max(0, height - 2 * INSET)
  const years = useMemo(() => {
    const shown: Array<{ year: string, at: number }> = []
    for (const stop of marks) {
      const year = stop.month.slice(0, 4)
      const last = shown.at(-1)
      if (last?.year !== year && (!last || (stop.at - last.at) * track >= LABEL_GAP)) shown.push({ year, at: stop.at })
    }
    return shown
  }, [marks, track])
  const topOf = (fraction: number) => INSET + fraction * track

  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const observer = new ResizeObserver(() => setHeight(element.clientHeight))
    observer.observe(element)
    setHeight(element.clientHeight)
    return () => observer.disconnect()
  }, [])

  const fractionOf = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    const inner = box.height - 2 * INSET
    return inner > 0 ? Math.min(1, Math.max(0, (event.clientY - box.top - INSET) / inner)) : 0
  }

  const current = monthAt(rows, at)
  const step = (by: number) => {
    const index = marks.findIndex(stop => stop.month === current)
    const target = marks[Math.min(marks.length - 1, Math.max(0, index + by))]
    if (target) onSeek(target.at)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') step(1)
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') step(-1)
    else if (event.key === 'Home') onSeek(0)
    else if (event.key === 'End') onSeek(1)
    else return
    event.preventDefault()
  }

  return (
    <div
      ref={ref}
      role="slider"
      aria-label="Timeline"
      aria-orientation="vertical"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(at * 100)}
      aria-valuetext={monthLabel(current)}
      tabIndex={0}
      css={style}
      onPointerDown={event => {
        dragging.current = true
        event.currentTarget.setPointerCapture(event.pointerId)
        setPointer(fractionOf(event))
      }}
      onPointerMove={event => setPointer(fractionOf(event))}
      onPointerUp={event => {
        if (!dragging.current) return
        dragging.current = false
        onSeek(fractionOf(event))
      }}
      onPointerLeave={() => {
        if (!dragging.current) setPointer(null)
      }}
      onKeyDown={onKeyDown}
    >
      {years.map(year => (
        <span key={year.year} css={yearStyle} style={{ top: Math.min(height - INSET - LABEL_HEIGHT, topOf(year.at) + BELOW_MARK) }}>{year.year}</span>
      ))}
      <span css={markStyle} style={{ top: topOf(at) }} />
      {pointer === null ? null : <span role="status" css={bubbleStyle} style={{ top: topOf(pointer) }}>{monthLabel(monthAt(rows, pointer))}</span>}
    </div>
  )
}

export default Scrubber
