import type { Pause, UploadsView } from '../../transfer/uploads'

import { css } from '@emotion/react'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'

import { useApp, useLibrary, useSession } from '../context'
import NewFolderDialog from '../files/new-folder-dialog'
import { useOpenFolder } from '../files/use-open-folder'
import Routes from '../routes'
import Button from '../shared/button'
import Feedback from '../shared/feedback'
import TransfersPanel from '../transfers/transfers-panel'
import Viewer from '../viewer/viewer'
import Drawer from './drawer'
import Rail from './rail'
import TopBar from './top-bar'
import { NARROW } from './top-bar-style'

const style = css`
  display: grid;
  grid-template-columns: clamp(212px, 18vw, 264px) minmax(0, 1fr);
  height: 100%;

  ${NARROW} {
    grid-template-columns: minmax(0, 1fr);
  }
`

const railStyle = css`
  min-height: 0;

  ${NARROW} {
    display: none;
  }
`

const mainStyle = css`
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  padding: 0 16px 16px 0;

  ${NARROW} {
    padding: 0;
  }
`

const problemStyle = css`
  display: flex;
  flex: none;
  align-items: center;
  gap: 12px;
  min-height: 40px;
  padding: 4px 16px;
  border-bottom: 1px solid var(--border);
  color: var(--warn);
  font-size: 13px;
`

const fullStyle = css`
  color: var(--danger);
`

const contentStyle = css`
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  overflow: clip;
  border-radius: 18px;
  background: var(--surface);

  ${NARROW} {
    border-radius: 16px 16px 0 0;
  }
`

const FINISHED: ReadonlySet<string> = new Set(['done', 'cancelled'])
// The other pauses end by themselves.
const NEEDS_PERSON: ReadonlySet<Pause> = new Set(['signed-out', 'storage', 'quota', 'object-cap'])

type Line = { text: string, full?: true, action?: { label: string, run: () => Promise<unknown> } }

/** One value of this tab's uploads. Reading all of them here would draw every page again at each step of their progress. */
const useUploadsValue = <T extends number | Pause>(read: (view: UploadsView) => T): T => {
  const { uploads } = useSession()
  return useSyncExternalStore(uploads.subscribe, () => read(uploads.view()))
}

const Shell = () => {
  const app = useApp()
  const { library } = useSession()
  const { problem, status } = useLibrary()
  const line: Line | null = status === 'locked'
    ? { text: 'Your storage is locked.', action: { label: 'Unlock', run: () => library.unlock() } }
    : status === 'unreachable'
      ? { text: 'Storage cannot be reached.', action: { label: 'Try again', run: () => app.sync() } }
      : problem === 'quota'
        ? { text: 'Storage is full. Free up space to save changes.', full: true }
        : problem !== null ? { text: 'Changes are waiting to be saved.' } : null
  const total = useUploadsValue(({ jobs }) => jobs.length)
  // Cancelled ones leave the list as new ones come, which must still count as more.
  const kept = useUploadsValue(({ jobs }) => jobs.filter(job => job.phase !== 'cancelled').length)
  const unfinished = useUploadsValue(({ jobs }) => jobs.filter(job => !FINISHED.has(job.phase)).length)
  const pause = useUploadsValue(view => view.pause)
  const folderId = useOpenFolder()
  const [drawer, setDrawer] = useState(false)
  const [newFolder, setNewFolder] = useState(false)
  const [panel, setPanel] = useState(total > 0)
  const seen = useRef({ kept, pause })

  useEffect(() => {
    if (kept > seen.current.kept || (pause !== seen.current.pause && NEEDS_PERSON.has(pause))) setPanel(true)
    seen.current = { kept, pause }
  }, [kept, pause])

  return (
    <Feedback transfers={panel && total > 0 ? <TransfersPanel onHide={() => setPanel(false)} /> : null}>
      <div css={style}>
        <aside css={railStyle}>
          <Rail onNewFolder={() => setNewFolder(true)} />
        </aside>
        <div css={mainStyle}>
          <TopBar
            onMenu={() => setDrawer(true)}
            onNewFolder={() => setNewFolder(true)}
            onUploads={() => setPanel(!panel)}
            unfinished={total === 0 ? null : unfinished}
          />
          {line === null ? null : (
            <div role="status" css={[problemStyle, line.full && fullStyle]}>
              <span>{line.text}</span>
              {line.action ? <Button kind="quiet" onClick={() => void line.action?.run().catch(() => {})}>{line.action.label}</Button> : null}
            </div>
          )}
          <main css={contentStyle}>
            <Routes />
          </main>
        </div>
        {drawer ? <Drawer onClose={() => setDrawer(false)} /> : null}
        <Viewer />
        {newFolder ? <NewFolderDialog parentId={folderId} onClose={() => setNewFolder(false)} /> : null}
      </div>
    </Feedback>
  )
}

export default Shell
