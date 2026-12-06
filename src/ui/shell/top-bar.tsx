import { css } from '@emotion/react'
import { ArrowUpFromLine, FolderPlus, Menu as MenuIcon } from 'lucide-react'
import { useLocation } from 'wouter'

import { inPhotos } from '../photos/in-photos'
import Button from '../shared/button'
import IconButton from '../shared/icon-button'
import { COVER } from '../theme'
import AccountMenu from './account-menu'
import SearchField from './search-field'
import { hideNarrow, NARROW, showNarrow } from './top-bar-style'
import UploadMenu from './upload-menu'

const style = css`
  display: flex;
  flex: none;
  align-items: center;
  gap: 8px;
  height: calc(56px + ${COVER});
  padding: ${COVER} 16px 0;
  border-bottom: 1px solid var(--border);

  ${NARROW} {
    gap: 4px;
    padding-inline: 8px;
  }
`

const actionsStyle = css`
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;

  ${NARROW} {
    gap: 4px;
  }
`

const countStyle = css`
  font-variant-numeric: tabular-nums;
`

type Props = {
  onMenu: () => void
  onNewFolder: () => void
  onUploads: () => void
  /** `null` while this tab has no uploads to list. */
  unfinished: number | null
}

const TopBar = ({ onMenu, onNewFolder, onUploads, unfinished }: Props) => {
  const [location] = useLocation()
  return (
  <header css={style}>
    <span css={showNarrow}>
      <IconButton icon={MenuIcon} label="Menu" onClick={onMenu} />
    </span>
    <SearchField />
    <div css={actionsStyle}>
      <UploadMenu />
      {inPhotos(location) ? null : (
        <Button aria-label="New folder" onClick={onNewFolder}>
          <FolderPlus size={16} aria-hidden />
          <span css={hideNarrow}>New folder</span>
        </Button>
      )}
      {unfinished === null ? null : (
        <Button kind="quiet" aria-label={unfinished > 0 ? `Uploads, ${unfinished} unfinished` : 'Uploads'} onClick={onUploads}>
          <ArrowUpFromLine size={16} aria-hidden />
          {unfinished > 0 ? <span css={countStyle}>{unfinished}</span> : null}
        </Button>
      )}
      <AccountMenu />
    </div>
  </header>
  )
}

export default TopBar
