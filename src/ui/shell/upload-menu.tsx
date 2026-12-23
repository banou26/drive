import type { Picked } from '../../transfer/uploads'

import { css } from '@emotion/react'
import { FileUp, FolderPlus, FolderUp, ImageDown, Plus, Upload } from 'lucide-react'
import { useState } from 'react'
import { useLocation } from 'wouter'

import { useSession } from '../context'
import { pickFiles, pickFolder } from '../files/pick'
import { useOpenFolder } from '../files/use-open-folder'
import { inPhotos } from '../photos/in-photos'
import { intoPhotos } from '../photos/upload-path'
import { useFeedback } from '../shared/feedback'
import Menu from '../shared/menu'
import MenuItem from '../shared/menu-item'
import { messageOf } from '../shared/message'
import { hideNarrow, NARROW } from './top-bar-style'

const style = css`
  display: inline-flex;
  flex: none;
  align-items: center;
  align-self: flex-start;
  justify-content: center;
  gap: 12px;
  height: 52px;
  margin: 0 4px 22px;
  padding: 0 22px 0 17px;
  border: 0;
  border-radius: 16px;
  background: var(--elevated);
  box-shadow: 0 1px 3px rgba(25, 39, 63, 0.2), 0 3px 8px rgba(25, 39, 63, 0.08);
  font-size: 15px;
  font-weight: 500;
  cursor: pointer;
  transition: box-shadow 140ms, background 140ms;

  svg {
    color: var(--accent);
  }

  &:hover, &[aria-expanded='true'] {
    background: var(--accent-wash);
    box-shadow: var(--shadow);
  }

  ${NARROW} {
    width: 40px;
    height: 40px;
    margin: 0;
    padding: 0;
    border-radius: 12px;
    background: var(--selected);
    box-shadow: none;
  }
`

/** Both pickers must run synchronously in the click that chose them. */
const UploadMenu = ({ onNewFolder }: { onNewFolder: () => void }) => {
  const { uploads } = useSession()
  const folderId = useOpenFolder()
  const [location, navigate] = useLocation()
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const notify = useFeedback()
  const photos = inPhotos(location)
  const label = photos ? 'Upload' : 'New'
  const upload = (pick: () => Promise<Picked[]>) =>
    void pick().then(picked => {
      if (picked.length === 0) return
      return photos ? uploads.add(intoPhotos(picked), null) : uploads.add(picked, folderId)
    }).catch((failure: unknown) => notify({ text: messageOf(failure), error: true }))

  return (
    <>
      <button
        type="button"
        css={style}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        onClick={event => setAnchor(anchor ? null : event.currentTarget)}
      >
        {photos ? <Upload size={21} aria-hidden /> : <Plus size={24} aria-hidden />}
        <span css={hideNarrow}>{label}</span>
      </button>
      {anchor ? (
        <Menu anchor={anchor} label={label} onClose={() => setAnchor(null)}>
          {photos ? null : (
            <>
              <MenuItem onSelect={onNewFolder}><FolderPlus size={18} aria-hidden />New folder</MenuItem>
              <hr />
            </>
          )}
          <MenuItem onSelect={() => upload(pickFiles)}><FileUp size={18} aria-hidden />File upload</MenuItem>
          <MenuItem onSelect={() => upload(pickFolder)}><FolderUp size={18} aria-hidden />Folder upload</MenuItem>
          <hr />
          <MenuItem onSelect={() => navigate('/photos/import')}><ImageDown size={18} aria-hidden />Import from Google Photos</MenuItem>
        </Menu>
      ) : null}
    </>
  )
}

export default UploadMenu
