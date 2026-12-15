import { css } from '@emotion/react'
import { ArrowUpFromLine, Menu as MenuIcon } from 'lucide-react'

import Button from '../shared/button'
import IconButton from '../shared/icon-button'
import { COVER } from '../theme'
import AccountMenu from './account-menu'
import SearchField from './search-field'
import Shortcuts from './shortcuts'
import { NARROW, showNarrow } from './top-bar-style'
import UploadMenu from './upload-menu'

const style = css`
  display: flex;
  flex: none;
  align-items: center;
  gap: 12px;
  height: calc(56px + ${COVER});
  margin: 6px 0;
  padding: ${COVER} 8px 0 0;

  ${NARROW} {
    gap: 6px;
    margin: 4px 0;
    padding-inline: 6px 10px;
  }
`

const actionsStyle = css`
  display: flex;
  align-items: center;
  gap: 10px;
  margin-left: auto;
  font-variant-numeric: tabular-nums;

  ${NARROW} {
    gap: 6px;

    button[aria-label^='Uploads'] {
      padding: 0 3px;
    }
  }
`

type Props = {
  onMenu: () => void
  onNewFolder: () => void
  onUploads: () => void
  /** `null` while this tab has no uploads to list. */
  unfinished: number | null
}

const TopBar = ({ onMenu, onNewFolder, onUploads, unfinished }: Props) => (
  <header css={style}>
    <span css={showNarrow}>
      <IconButton icon={MenuIcon} size={21} label="Menu" onClick={onMenu} />
    </span>
    <SearchField />
    <div css={actionsStyle}>
      {unfinished === null ? null : (
        <Button kind="quiet" title="Uploads" aria-label={unfinished > 0 ? `Uploads, ${unfinished} unfinished` : 'Uploads'} onClick={onUploads}>
          <ArrowUpFromLine size={18} aria-hidden />
          {unfinished > 0 ? <span>{unfinished}</span> : null}
        </Button>
      )}
      <span css={showNarrow}><UploadMenu onNewFolder={onNewFolder} /></span>
      <Shortcuts />
      <AccountMenu />
    </div>
  </header>
)

export default TopBar
