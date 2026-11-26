import type { Picked } from '../../transfer/uploads'

import { Upload } from 'lucide-react'
import { useState } from 'react'
import { useLocation } from 'wouter'

import { useSession } from '../context'
import { pickFiles, pickFolder } from '../files/pick'
import { useOpenFolder } from '../files/use-open-folder'
import { inPhotos } from '../photos/in-photos'
import { intoPhotos } from '../photos/upload-path'
import Button from '../shared/button'
import Menu from '../shared/menu'
import MenuItem from '../shared/menu-item'
import { hideNarrow } from './top-bar-style'

const UploadMenu = () => {
  const { uploads } = useSession()
  const folderId = useOpenFolder()
  const [location] = useLocation()
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const photos = inPhotos(location)
  const upload = (pick: () => Promise<Picked[]>) =>
    void pick().then(picked => {
      if (picked.length === 0) return
      return photos ? uploads.add(intoPhotos(picked), null) : uploads.add(picked, folderId)
    }).catch(() => {})

  return (
    <>
      <Button aria-label="Upload" aria-haspopup="menu" aria-expanded={anchor !== null} onClick={event => setAnchor(anchor ? null : event.currentTarget)}>
        <Upload size={16} aria-hidden />
        <span css={hideNarrow}>Upload</span>
      </Button>
      {anchor ? (
        <Menu anchor={anchor} label="Upload" onClose={() => setAnchor(null)}>
          <MenuItem onSelect={() => upload(pickFiles)}>Files</MenuItem>
          <MenuItem onSelect={() => upload(pickFolder)}>Folder</MenuItem>
        </Menu>
      ) : null}
    </>
  )
}

export default UploadMenu
