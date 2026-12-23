import type { GooglePhoto, GooglePhotos } from '../../../app/google-photos'
import type { SelectionAction } from '../../files/selection'
import type { Unready } from './import'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation } from 'wouter'

import { photoInDrive } from '../../../domain/photos'
import { useLibrary, useSession } from '../../context'
import { useSelection } from '../../files/use-selection'
import Button from '../../shared/button'
import { useFeedback } from '../../shared/feedback'
import { itemsText } from '../../shared/format'
import { SignInButton } from '../../shared/google-photos-sign-in'
import { messageOf } from '../../shared/message'
import { dayAt, deviceZone } from '../labels'
import PhotoGrid from '../photo-grid'
import { arrange } from './arrange'
import Header from './header'
import { importPhotos, sortOut, unready } from './import'
import ImportBar from './import-bar'
import { Line, Nothing, Stopped } from './listing-state'
import { useComing } from './use-coming'
import { usePages } from './use-pages'

/** The name of the Drive album that album `key` of Google Photos is imported into. */
const albumName = async (source: GooglePhotos, key: string): Promise<string> => {
  const album = (await source.albums()).find(each => each.key === key)
  if (!album) throw new Error('That album is gone.')
  return album.name
}

type Props = { source: GooglePhotos, album?: string, onSwitch: () => void }

/** The library of Google Photos day by day, or one of its albums, to pick from and import. */
const PhotosView = ({ source, album, onSwitch }: Props) => {
  const session = useSession()
  const notify = useFeedback()
  const { view } = useLibrary()
  const load = useCallback((cursor: string | null) =>
    source.page(cursor, album).then(({ photos, next }) => ({ items: photos, next })), [source, album])
  const listing = usePages<GooglePhoto>(source, load)
  const [today] = useState(() => dayAt(Date.now(), deviceZone()))
  const { photos, items, groups } = useMemo(() => arrange(listing.items, album === undefined ? today : undefined), [listing.items, album, today])
  const [selection, dispatch] = useSelection(album ?? '')
  const { selected } = selection
  const chosen = useMemo(() => (selected.size > 0 ? photos.filter(photo => selected.has(photo.key)) : []), [photos, selected])
  const coming = useComing()
  const missing = useMemo(() => sortOut(view, chosen, coming).missing, [view, chosen, coming])
  const [name, setName] = useState('Google Photos')
  const [busy, setBusy] = useState(false)
  const [blocked, setBlocked] = useState<Unready | null>(null)
  const mounted = useRef(true)
  const [, navigate] = useLocation()
  const { state } = listing

  useEffect(() => () => {
    mounted.current = false
  }, [])

  useEffect(() => {
    if (album !== undefined && state !== 'signed-out') albumName(source, album).then(setName, () => {})
  }, [source, album, state])

  // A sign-in, an import and Clear selection each take their own button away, and the focus with it.
  const signedOut = state === 'signed-out'
  const picking = chosen.length > 0
  useEffect(() => {
    if (!signedOut && !picking) return
    return () => {
      if (document.activeElement === document.body) document.querySelector<HTMLElement>('main [role="grid"]')?.focus({ preventScroll: true })
    }
  }, [signedOut, picking])

  // Signed in from anywhere, the storage needs nothing more of the person.
  useEffect(() => {
    if (!blocked) return
    const { storage } = session
    return storage.watch(blocked.id, () => void storage.status(blocked.id).then(status => status === 'ready' && setBlocked(null), () => {}))
  }, [session, blocked])

  const start = async () => {
    setBusy(true)
    try {
      const refusal = missing.length > 0 ? await unready(session) : null
      setBlocked(refusal)
      if (refusal) {
        // Left meanwhile, the page has no line to say it on.
        if (!mounted.current) notify({ text: `${refusal.name}: ${refusal.state ?? refusal.action}`, error: true })
        return
      }
      await importPhotos(session, chosen, album && await albumName(source, album))
      dispatch({ type: 'mark', ids: chosen.map(photo => photo.key), on: false })
    } catch (error) {
      notify({ text: messageOf(error), error: true })
    } finally {
      setBusy(false)
    }
  }

  const pick = (action: SelectionAction) => {
    // Part of a library must not pass for all of it.
    if (action.type !== 'all' || state !== 'loading') dispatch(action)
  }

  const noteOf = (index: number) => {
    const photo = photos[index]
    if (!photo) return undefined
    if (photoInDrive(view, photo.name, photo.size) !== null) return 'Imported'
    return coming.has(photo.key) ? 'Importing' : undefined
  }

  const signInStorage = async (id: string) => {
    const outcome = await session.storage.signIn(id)
    if (outcome === 'authed') setBlocked(null)
    return outcome
  }

  const allowFolder = (id: string) => void session.storage.allow(id).then(
    allowed => allowed && setBlocked(null),
    (error: unknown) => notify({ text: messageOf(error), error: true }),
  )

  return (
    <>
      <Header
        source={source}
        onSwitch={onSwitch}
        title={name}
        back={album === undefined ? { label: 'Back to Photos', href: '/photos' } : { label: 'Back to Albums', href: '/photos/import?view=albums' }}
        view={album === undefined ? 'photos' : 'albums'}
        bar={chosen.length > 0 ? (
          <ImportBar
            count={chosen.length}
            size={missing.reduce((sum, photo) => sum + photo.size, 0)}
            disabled={busy || (album === undefined && missing.length === 0)}
            onClear={() => dispatch({ type: 'clear' })}
            onImport={() => void start()}
          />
        ) : null}
      >
        {photos.length > 0 ? (
          <>
            <span>{state === 'loading' ? `${photos.length}+ items` : itemsText(photos.length)}</span>
            <Button
              kind="quiet"
              css={{ marginLeft: 'auto' }}
              disabled={state === 'loading'}
              onClick={() => pick({ type: 'all', ids: photos.map(photo => photo.key) })}
            >
              Select all
            </Button>
          </>
        ) : null}
      </Header>
      {photos.length > 0 ? <Stopped state={state} onAgain={listing.again} /> : null}
      {blocked ? (
        <Line>
          <span>{blocked.state ? `${blocked.name}: ${blocked.state}` : blocked.name}</span>
          {blocked.action?.startsWith('Sign in')
            ? <SignInButton label={blocked.action} signIn={() => signInStorage(blocked.id)} />
            : blocked.action === 'Allow access'
              ? <Button onClick={() => allowFolder(blocked.id)}>{blocked.action}</Button>
              : <Button onClick={() => navigate('/storage')}>Storage</Button>}
        </Line>
      ) : null}
      <PhotoGrid
        label={name}
        items={items}
        groups={groups}
        thumbs={listing.picture}
        noteOf={noteOf}
        selection={selection}
        dispatch={pick}
        scrubber={album === undefined}
        onOpen={index => {
          const item = items[index]
          if (item) dispatch({ type: 'toggle', id: item.id })
        }}
        empty={<Nothing state={state} onAgain={listing.again} none="No photos" />}
      />
    </>
  )
}

export default PhotosView
