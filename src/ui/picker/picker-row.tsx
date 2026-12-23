import type { Picking } from '../../app/picking'
import type { PackSlice } from '../../domain/types'
import type { Entry } from './entries'

import { css } from '@emotion/react'
import { ChevronRight } from 'lucide-react'
import { useEffect, useState } from 'react'

import { sniffInline } from '../../domain/sniff'
import FileIcon from '../files/file-icon'

export const PICKER_ROW = 56

const style = css`
  position: absolute;
  right: 0;
  left: 0;
  display: flex;
  align-items: center;
  height: ${PICKER_ROW}px;
  padding-right: 8px;
  font-size: 14px;

  &:hover {
    background: var(--hover-wash);
  }

  &[aria-selected='true'] {
    background: var(--selected);
  }

  > :first-of-type {
    flex: 1;
    align-self: stretch;
    min-width: 0;
  }

  label {
    display: flex;
    align-items: center;
    gap: 12px;
    height: 100%;
    padding: 0 8px 0 16px;
  }

  input {
    flex: none;
    width: 18px;
    height: 18px;
    margin: 0;
  }
`

const pictureStyle = css`
  display: grid;
  flex: none;
  place-items: center;
  width: 36px;
  height: 36px;
  overflow: hidden;
  border-radius: 6px;
  color: var(--muted);

  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
`

const textStyle = css`
  display: grid;
  min-width: 0;

  span {
    overflow: hidden;
    text-align: left;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  span + span {
    max-height: 32px;
    color: var(--muted);
    font-size: 13px;
    line-height: 16px;
    white-space: normal;
  }
`

const openStyle = css`
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border: 0;
  border-radius: 20px;
  background: transparent;
  cursor: pointer;

  &:hover {
    background: var(--hover-wash);
  }
`

/** A small picture as an address of its own bytes: Drive's route for these needs its service worker, which a package has not. */
const usePicture = (thumb: Picking['thumb'], slice: PackSlice | undefined): string | null => {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!slice) return
    const abort = new AbortController()
    void thumb(slice, abort.signal).then(bytes => {
      const type = sniffInline(bytes.subarray(0, 64))
      if (abort.signal.aborted || !type?.startsWith('image/')) return
      setUrl(`data:${type};base64,${btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''))}`)
    }).catch(() => {})
    return () => {
      abort.abort()
      setUrl(null)
    }
  }, [thumb, slice])
  return url
}

type Props = {
  id: string
  index: number
  entry: Entry
  facts: readonly string[]
  ticked: boolean
  /** Whether it can be ticked or unticked now. */
  free: boolean
  /** Whether the keyboard is on it. */
  active: boolean
  thumb: Picking['thumb']
  onTick: () => void
  /** Goes into it, for a folder. */
  onOpen?: () => void
}

/** A row of the picker's list, which alone takes the focus. */
const PickerRow = ({ id, index, entry: { name, kind, slice }, facts, ticked, free, active, thumb, onTick, onOpen }: Props) => {
  const url = usePicture(thumb, slice)
  return (
    <div
      role="row"
      id={id}
      css={style}
      style={{ top: index * PICKER_ROW }}
      aria-rowindex={index + 1}
      aria-selected={ticked}
      // It would hold for the button in the row too.
      aria-disabled={(!free && !onOpen) || undefined}
      data-active={active || undefined}
    >
      <div role="gridcell">
        <label>
          <input type="checkbox" tabIndex={-1} checked={ticked} disabled={!free} onChange={onTick} />
          <span css={pictureStyle}>{url ? <img src={url} alt="" /> : <FileIcon kind={kind} size={26} />}</span>
          <span css={textStyle}>
            <span dir="auto" title={name}>{name}</span>
            <span>{facts.join(' · ')}</span>
          </span>
        </label>
      </div>
      {onOpen ? (
        <div role="gridcell">
          <button type="button" tabIndex={-1} css={openStyle} aria-label={`Open ${name}`} onClick={onOpen}><ChevronRight size={20} aria-hidden /></button>
        </div>
      ) : null}
    </div>
  )
}

export default PickerRow
