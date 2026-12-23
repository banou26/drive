import type { ReactNode } from 'react'
import type { GooglePhotos } from '../../../app/google-photos'
import type { FilterLink } from '../../files/filter'

import { css } from '@emotion/react'
import { ArrowLeft, EllipsisVertical } from 'lucide-react'
import { useState, useSyncExternalStore } from 'react'
import { useLocation } from 'wouter'

import FilterLinks from '../../files/filter'
import { toolbarStyle } from '../../files/toolbar'
import { useFeedback } from '../../shared/feedback'
import IconButton from '../../shared/icon-button'
import Menu from '../../shared/menu'
import MenuItem from '../../shared/menu-item'
import { messageOf } from '../../shared/message'
import { barStyle } from '../photo-bar'
import { useComing } from './use-coming'

const titleStyle = css`
  flex: 1;
  min-width: 0;
  margin: 0;
  overflow: hidden;
  font-size: 22px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
`

const viewsStyle = css`
  height: 44px;
  padding: 0 16px 8px;
  font-size: 13px;
  font-variant-numeric: tabular-nums;

  nav {
    margin: 0;
  }

  > span {
    margin-left: 4px;
    color: var(--muted);
  }
`

const VIEWS: FilterLink[] = [
  ['photos', 'Photos', '/photos/import'],
  ['albums', 'Albums', '/photos/import?view=albums'],
]

/** Signs Google out of FKN's jar for another account, while no photo of this one is on its way. */
const More = ({ source, onSwitch }: { source: GooglePhotos, onSwitch: () => void }) => {
  const notify = useFeedback()
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const signedOut = useSyncExternalStore(source.subscribe, source.status) === 'signed-out'
  const importing = useComing().size > 0
  const [, navigate] = useLocation()
  if (signedOut || importing) return null
  const leave = () => {
    // An album open here is this account's own.
    navigate('/photos/import', { replace: true })
    source.useAnother().then(onSwitch, (error: unknown) => notify({ text: messageOf(error), error: true }))
  }
  return (
    <>
      <IconButton icon={EllipsisVertical} label="More" aria-haspopup="menu" onClick={event => setAnchor(event.currentTarget)} />
      {anchor ? (
        <Menu anchor={anchor} label="Google Photos" onClose={() => setAnchor(null)}>
          <MenuItem onSelect={leave}>Use another account</MenuItem>
        </Menu>
      ) : null}
    </>
  )
}

type Props = {
  source: GooglePhotos
  /** Called once Google was signed out for another account. */
  onSwitch: () => void
  title: string
  back: { label: string, href: string }
  view: 'photos' | 'albums'
  /** Takes the place of the first row. */
  bar?: ReactNode
  children?: ReactNode
}

/** The two rows above what is imported from: where it is, then the two views with the controls of the open one. */
const Header = ({ source, onSwitch, title, back, view, bar, children }: Props) => {
  const [, navigate] = useLocation()
  return (
    <>
      {bar ?? (
        <div css={[toolbarStyle, barStyle]}>
          <IconButton icon={ArrowLeft} label={back.label} css={{ marginLeft: -7 }} onClick={() => navigate(back.href)} />
          <h1 css={titleStyle}>{title}</h1>
          <More source={source} onSwitch={onSwitch} />
        </div>
      )}
      <div css={[toolbarStyle, viewsStyle]}>
        <FilterLinks current={view} links={VIEWS} />
        {children}
      </div>
    </>
  )
}

export default Header
