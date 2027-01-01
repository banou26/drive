import { css } from '@emotion/react'
import { useEffect, useRef, useState } from 'react'

import { useApp, useLibrary, useSession, useUploads } from '../context'
import NewFolderDialog from '../files/new-folder-dialog'
import { useOpenFolder } from '../files/use-open-folder'
import Routes from '../routes'
import Button from '../shared/button'
import Feedback from '../shared/feedback'
import TransfersPanel from '../transfers/transfers-panel'
import Drawer from './drawer'
import { LaunchConsumer } from './use-launch'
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

type Line = { text: string, full?: true, action?: { label: string, run: () => Promise<unknown> } }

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
  const { jobs } = useUploads()
  const folderId = useOpenFolder()
  const [drawer, setDrawer] = useState(false)
  const [newFolder, setNewFolder] = useState(false)
  const [panel, setPanel] = useState(jobs.length > 0)
  const seen = useRef(jobs.length)

  useEffect(() => {
    if (jobs.length > seen.current) setPanel(true)
    seen.current = jobs.length
  }, [jobs.length])

  return (
    <Feedback transfers={panel && jobs.length > 0 ? <TransfersPanel onHide={() => setPanel(false)} /> : null}>
      <LaunchConsumer />
      <div css={style}>
        <aside css={railStyle}>
          <Rail onNewFolder={() => setNewFolder(true)} />
        </aside>
        <div css={mainStyle}>
          <TopBar
            onMenu={() => setDrawer(true)}
            onNewFolder={() => setNewFolder(true)}
            onUploads={() => setPanel(!panel)}
            unfinished={jobs.length === 0 ? null : jobs.filter(job => !FINISHED.has(job.phase)).length}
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
        {newFolder ? <NewFolderDialog parentId={folderId} onClose={() => setNewFolder(false)} /> : null}
      </div>
    </Feedback>
  )
}

export default Shell
