import type { Session } from '../../app/session'
import type { ByteSource, CrawledObject } from '../../backends/port'
import type { ProviderInfo } from '../../domain/providers'
import type { Content, FileNode, Id, LibraryView } from '../../domain/types'
import type { InfoRow } from './info'
import type { useViewer } from './use-viewer'

import { css } from '@emotion/react'
import { Download, ImagePlus, Link2, Star, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useLocation } from 'wouter'

import { parseCrawledFileId } from '../../domain/crawl'
import { providerInfoOf } from '../../domain/providers'
import { isFile } from '../../domain/types'
import AddToAlbumDialog from '../albums/add-to-album-dialog'
import { useCrawl, useLibrary, useSession } from '../context'
import { liveIds } from '../files/listing'
import { inPhotos } from '../photos/in-photos'
import IconButton from '../shared/icon-button'
import { messageOf } from '../shared/message'
import { useLatest } from '../shared/use-latest'
import ShareDialog from '../sharing/share-dialog'
import FileBody from './file-body'
import { factRows, infoRows } from './info'
import { afterRemoval, sequenceOf } from './sequence'
import ViewerFrame from './viewer-frame'

const starredStyle = css`
  color: var(--accent);
`

/** Runs what a button does, and tells what went wrong with it for as long as the same file is shown. */
const useRun = (id: Id) => {
  const [error, setError] = useState<{ id: Id, text: string } | null>(null)
  const run = (work: Promise<unknown>) => {
    setError(null)
    work.catch((failure: unknown) => setError({ id, text: messageOf(failure) }))
  }
  return { run, error: error?.id === id ? error.text : undefined }
}

/** What the viewer needs of a file. Only one that Drive stores has a `node`: one it has found on added storage can only be downloaded. */
type Opened = {
  id: Id
  name: string
  size: number
  node?: FileNode
  content?: Content
  load?: () => Promise<ByteSource>
  save: () => Promise<void>
  info: () => readonly InfoRow[]
}

const storedFile = (session: Session, view: LibraryView, node: FileNode, content: Content): Opened => ({
  id: node.id,
  name: node.name,
  size: content.size,
  node,
  content,
  save: () => session.download.file(node.id),
  info: () => infoRows(node, content, view),
})

const foundFile = (session: Session, id: Id, backendId: Id, provider: ProviderInfo, { path, size, modified }: CrawledObject): Opened => {
  const cut = path.lastIndexOf('/')
  const name = path.slice(cut + 1)
  const folder = cut < 0 ? '/files' : `/files?path=${encodeURIComponent(path.slice(0, cut))}`
  return {
    id,
    name,
    size,
    load: () => session.crawl.open(backendId, path),
    save: () => session.crawl.download(backendId, path),
    info: () => [
      ...factRows({ name, size, modifiedAt: modified }),
      { key: 'providers', text: `Stored in ${provider.name} (${provider.tag})` },
      { key: 'folder', links: [{ text: 'Show in folder', href: folder }] },
    ],
  }
}

type Props = { viewer: ReturnType<typeof useViewer>, sequence: () => readonly Id[] }

const Open = ({ id, name, size, node, content, load, save, info, viewer, sequence }: Opened & Props) => {
  const { actions } = useSession()
  const { view } = useLibrary()
  const [location] = useLocation()
  const [sharing, setSharing] = useState(false)
  const [adding, setAdding] = useState(false)
  const { run, error } = useRun(id)
  // A click and a direct link both start in the displayed list. Keep its order while stepping through it.
  const [opened] = useState(sequence)
  const ids = sequenceOf(view, id, opened, useCrawl())

  const download = () => run(save())

  const trash = () => {
    const after = afterRemoval(ids, id)
    if (after) viewer.show(after)
    else viewer.close()
    run(actions.trash([id]))
  }

  return (
    <>
      <ViewerFrame
        name={name}
        keys={ids}
        shown={id}
        isDark={inPhotos(location)}
        info={info}
        actions={
          <>
            {content?.media ? <IconButton icon={ImagePlus} label="Add to album" onClick={() => setAdding(true)} /> : null}
            <IconButton icon={Download} label="Download" onClick={download} />
            {node ? (
              <>
                <IconButton icon={Link2} label="Share" onClick={() => setSharing(true)} />
                <span css={node.starred && starredStyle}>
                  <IconButton
                    icon={Star}
                    fill={node.starred}
                    label={node.starred ? 'Unstar' : 'Star'}
                    aria-pressed={node.starred}
                    onClick={() => run(actions.star([id], !node.starred))}
                  />
                </span>
                <IconButton icon={Trash2} label="Move to trash" onClick={trash} />
              </>
            ) : null}
          </>
        }
        error={error}
        onShow={viewer.show}
        onClose={viewer.close}
      >
        <FileBody key={id} id={id} name={name} size={size} seek={content?.thumbs?.seek} load={load} onDownload={download} />
      </ViewerFrame>
      {sharing ? <ShareDialog id={id} onClose={() => setSharing(false)} /> : null}
      {adding ? <AddToAlbumDialog ids={[id]} onClose={() => setAdding(false)} /> : null}
    </>
  )
}

/** Every file opens here, over the list it was opened from, named by `?item=`. */
const Viewer = (props: Props) => {
  const { item } = props.viewer
  const session = useSession()
  const { view } = useLibrary()
  const crawl = useCrawl()
  const latest = useLatest(props.viewer)
  const crawledSpec = item === null ? null : parseCrawledFileId(item)
  const crawledProvider = crawledSpec ? providerInfoOf(view, crawledSpec.backendId) : null
  const crawledEntry = crawledSpec && crawledProvider
    ? crawl.byBackend.get(crawledSpec.backendId)?.entries.find(each => each.path === crawledSpec.path)
    : undefined
  const node = item === null || crawledSpec ? undefined : view.nodes.get(item)
  const file = node && isFile(node) && liveIds(view).has(node.id) ? node : null
  const content = file ? view.contents.get(file.contentId) : undefined
  const isOpen = item !== null
  const gone = isOpen && (crawledSpec
    ? !crawledProvider || (crawl.byBackend.has(crawledSpec.backendId) && !crawledEntry)
    : (!file || !content))

  useEffect(() => {
    if (gone) latest.current.close()
  }, [gone, latest])

  // One component for both, so a step from one to the other stays in the same viewer.
  if (item !== null && crawledSpec && crawledProvider && crawledEntry) {
    return <Open {...props} {...foundFile(session, item, crawledSpec.backendId, crawledProvider, crawledEntry)} />
  }
  return file && content ? <Open {...props} {...storedFile(session, view, file, content)} /> : null
}

export default Viewer
