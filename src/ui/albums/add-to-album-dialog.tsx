import type { Id } from '../../domain/types'

import { css } from '@emotion/react'
import { useState } from 'react'

import { validName } from '../../app/actions'
import { albumItems } from '../../domain/photos'
import { useLibrary, useSession } from '../context'
import Button from '../shared/button'
import Dialog, { dialogActions, dialogError, dialogField } from '../shared/dialog'
import { itemsText } from '../shared/format'
import { applied, messageOf } from '../shared/message'

const newStyle = css`
  display: flex;
  gap: 8px;
`

const listStyle = css`
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: min(320px, 50vh);
  margin: 12px -8px 0;
  padding: 0;
  overflow-y: auto;
  list-style: none;

  button {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    width: 100%;
    padding: 8px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    font-size: 14px;
    text-align: left;
    cursor: pointer;
  }

  button:hover {
    background: var(--hover-wash);
  }

  span + span {
    flex: none;
    color: var(--muted);
    font-size: 13px;
  }
`

type Props = { ids: readonly Id[], onClose: () => void, onAdded?: () => void }

/** Adds files to an album, or to a new one named here. */
const AddToAlbumDialog = ({ ids, onClose, onAdded }: Props) => {
  const session = useSession()
  const { view } = useLibrary()
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const albums = [...view.albums.values()].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1))

  const finish = async (work: Promise<unknown>) => {
    try {
      await applied(work)
      onAdded?.()
      onClose()
    } catch (failure) {
      setError(messageOf(failure))
    }
  }

  return (
    <Dialog title="Add to album" onClose={onClose}>
      <form
        css={newStyle}
        onSubmit={event => {
          event.preventDefault()
          if (validName(name) === null) return setError('That name cannot be used.')
          void finish(session.albums.create(name).then(id => session.albums.add(id, ids)))
        }}
      >
        <input
          css={dialogField}
          aria-label="New album"
          placeholder="New album"
          value={name}
          onInput={event => {
            setName(event.currentTarget.value)
            setError(null)
          }}
        />
        <Button kind="primary" type="submit">Create</Button>
      </form>
      {error ? <p role="alert" css={dialogError}>{error}</p> : null}
      {albums.length > 0 ? (
        <ul css={listStyle} aria-label="Albums">
          {albums.map(album => (
            <li key={album.id}>
              <button type="button" onClick={() => void finish(session.albums.add(album.id, ids))}>
                <span>{album.name}</span>
                <span>{itemsText(albumItems(view, album.id).length)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div css={dialogActions}>
        <Button onClick={onClose}>Cancel</Button>
      </div>
    </Dialog>
  )
}

export default AddToAlbumDialog
