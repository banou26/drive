import type { Album } from '../../domain/types'
import type { Anchor } from '../shared/menu'

import { css } from '@emotion/react'
import { useState } from 'react'

import { useLibrary, useSession } from '../context'
import NameDialog from '../files/name-dialog'
import Button from '../shared/button'
import ConfirmDialog from '../shared/confirm-dialog'
import Menu from '../shared/menu'
import MenuItem from '../shared/menu-item'
import { applied } from '../shared/message'
import LinkDialog from '../sharing/link-dialog'
import AlbumCard from './album-card'

const headStyle = css`
  display: flex;
  flex: none;
  align-items: center;
  gap: 8px;
  height: 60px;
  padding: 0 16px;

  h1 {
    margin: 0 auto 0 0;
    font-size: 22px;
    font-weight: 500;
  }
`

const listStyle = css`
  display: grid;
  flex: 1;
  grid-template-columns: repeat(auto-fill, minmax(168px, 1fr));
  align-content: start;
  gap: 24px 16px;
  min-height: 0;
  margin: 0;
  padding: 8px 16px 24px;
  overflow-y: auto;
  list-style: none;

  @media (max-width: 719px) {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
`

const emptyStyle = css`
  padding: 64px 16px;
  color: var(--muted);
  font-size: 14px;
  text-align: center;
`

type Open = 'new' | { rename: Album } | { remove: Album } | { share: Album }

const AlbumsPage = () => {
  const session = useSession()
  const { view } = useLibrary()
  const [open, setOpen] = useState<Open | null>(null)
  const [menu, setMenu] = useState<{ album: Album, anchor: Anchor } | null>(null)
  const albums = [...view.albums.values()].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1))
  const close = () => setOpen(null)

  return (
    <>
      <div css={headStyle}>
        <h1>Albums</h1>
        <Button onClick={() => setOpen('new')}>New album</Button>
      </div>
      {albums.length === 0 ? <div css={emptyStyle}>No albums yet</div> : (
        <ul css={listStyle} aria-label="Albums">
          {albums.map(album => <AlbumCard key={album.id} album={album} onMenu={(chosen, anchor) => setMenu({ album: chosen, anchor })} />)}
        </ul>
      )}
      {menu ? (
        <Menu anchor={menu.anchor} label={menu.album.name} onClose={() => setMenu(null)}>
          <MenuItem onSelect={() => setOpen({ share: menu.album })}>Share</MenuItem>
          <MenuItem onSelect={() => setOpen({ rename: menu.album })}>Rename</MenuItem>
          <MenuItem onSelect={() => setOpen({ remove: menu.album })}>Delete</MenuItem>
        </Menu>
      ) : null}
      {open === 'new' ? (
        <NameDialog title="New album" submit="Create" initial="" selected={0} onSave={name => session.albums.create(name)} onClose={close} />
      ) : null}
      {open !== null && typeof open === 'object' && 'rename' in open ? (
        <NameDialog
          title="Rename album"
          submit="Rename"
          initial={open.rename.name}
          selected={open.rename.name.length}
          onSave={name => session.albums.rename(open.rename.id, name)}
          onClose={close}
        />
      ) : null}
      {open !== null && typeof open === 'object' && 'share' in open ? <LinkDialog kind="album" target={open.share.id} onClose={close} /> : null}
      {open !== null && typeof open === 'object' && 'remove' in open ? (
        <ConfirmDialog
          title="Delete album"
          sentence="The album will be deleted. Its photos are kept."
          confirm="Delete"
          onConfirm={() => applied(session.albums.remove(open.remove.id))}
          onClose={close}
        />
      ) : null}
    </>
  )
}

export default AlbumsPage
