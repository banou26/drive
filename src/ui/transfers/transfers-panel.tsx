import { css } from '@emotion/react'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { useState } from 'react'
import { useLocation } from 'wouter'

import { useLibrary, useSession, useUploads } from '../context'
import Button from '../shared/button'
import GooglePhotosSignIn from '../shared/google-photos-sign-in'
import IconButton from '../shared/icon-button'
import { useVirtual } from '../shared/use-virtual'
import TransferRow, { JOB_HEIGHT } from './transfer-row'

const style = css`
  margin-left: auto;
  display: flex;
  flex-direction: column;
  width: min(360px, calc(100vw - 32px));
  max-height: 50dvh;
  border: 1px solid var(--border);
  border-radius: 16px;
  background: var(--elevated);
  box-shadow: var(--shadow);
`

const headStyle = css`
  display: flex;
  flex: none;
  align-items: center;
  gap: 4px;
  height: 44px;
  padding: 0 8px 0 16px;
`

/** One line for the title and the count. Where both do not fit, the title wraps out of it and leaves the count its room. */
const titleStyle = css`
  display: flex;
  flex: 1;
  flex-wrap: wrap-reverse;
  align-content: flex-end;
  column-gap: 8px;
  min-width: 0;
  height: 20px;
  overflow: hidden;
  line-height: 20px;

  h2 {
    margin: 0;
    font-size: 14px;
    font-weight: 600;
    line-height: inherit;
  }

  span {
    overflow: hidden;
    color: var(--muted);
    font-size: 13px;
    font-variant-numeric: tabular-nums;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
`

const lineStyle = css`
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 8px 8px 8px 16px;
  border-top: 1px solid var(--border);
  color: var(--warn);
  font-size: 13px;

  p {
    flex: 1;
    margin: 0;
  }

  /* How a sign-in ended, under its button. */
  button + p {
    flex-basis: 100%;
  }
`

const failedStyle = css`
  color: var(--danger);
`

const scrollStyle = css`
  min-height: 0;
  overflow-y: auto;
`

const listStyle = css`
  position: relative;
  margin: 0;
  padding: 0;
  list-style: none;
`

const PAUSED = {
  'quota': 'Storage is full.',
  'rate': 'Upload limit reached for this hour. Uploads resume on their own.',
  'object-cap': 'This account holds the maximum number of files.',
  'away': 'Storage cannot be reached. Uploads resume on their own.',
  'busy': 'Import paused for a few minutes.',
  'signed-out': 'Signed out of Google Photos.',
}

// These hold back only imports.
const IMPORTS: ReadonlySet<string> = new Set(['busy', 'signed-out', 'storage'])

/** That the default storage waits for the person, and the way to where they can see to it. */
const StorageWaits = () => {
  const { view } = useLibrary()
  const [, navigate] = useLocation()
  return (
    <>
      <p role="status">{`${view.backends.get(view.storage.primary)?.name ?? 'Storage'} is not ready.`}</p>
      <Button kind="quiet" onClick={() => navigate('/storage')}>Storage</Button>
    </>
  )
}

const ACTIVE: ReadonlySet<string> = new Set(['queued', 'uploading', 'stored'])
// Cancel all leaves one being saved, which ends by itself.
const CANCELLABLE: ReadonlySet<string> = new Set(['queued', 'uploading', 'failed', 'needs-file'])

/** This tab's uploads. */
const TransfersPanel = ({ onHide }: { onHide: () => void }) => {
  const session = useSession()
  const { jobs, pause } = useUploads()
  const [collapsed, setCollapsed] = useState(false)
  const { ref, start, end } = useVirtual(jobs.length, JOB_HEIGHT, 0)
  const done = jobs.filter(job => job.phase === 'done').length
  const total = jobs.filter(job => job.phase !== 'cancelled').length
  const failed = jobs.filter(job => job.phase === 'failed').length
  const active = jobs.some(job => ACTIVE.has(job.phase))
  // A pause goes on after the last upload it held back is gone.
  const paused = pause && jobs.some(job => job.phase === 'queued' && (job.origin || !IMPORTS.has(pause)))

  const resume = () => void session.quota.refresh().catch(() => {}).then(() => session.uploads.resume())

  return (
    <section css={style} aria-label="Uploads">
      <div css={headStyle}>
        <div css={titleStyle}>
          <h2>Uploads</h2>
          {total > 0 ? <span>{`${done} of ${total}`}</span> : null}
        </div>
        {jobs.some(job => CANCELLABLE.has(job.phase)) ? (
          <Button kind="quiet" onClick={session.uploads.cancelAll}>Cancel all</Button>
        ) : null}
        <IconButton
          icon={collapsed ? ChevronUp : ChevronDown}
          label={collapsed ? 'Expand' : 'Collapse'}
          aria-expanded={!collapsed}
          onClick={() => setCollapsed(!collapsed)}
        />
        {active ? null : (
          <IconButton
            icon={X}
            label="Close"
            onClick={() => {
              session.uploads.clearFinished()
              onHide()
            }}
          />
        )}
      </div>
      {paused ? (
        <div css={lineStyle}>
          {pause === 'storage' ? <StorageWaits /> : (
            <>
              <p role="status">{PAUSED[pause]}</p>
              {pause === 'signed-out' ? <GooglePhotosSignIn /> : <Button kind="quiet" onClick={resume}>Resume</Button>}
            </>
          )}
        </div>
      ) : null}
      {failed > 0 ? (
        <div css={[lineStyle, failedStyle]}>
          <p role="status">{`${failed} failed`}</p>
          <Button kind="quiet" onClick={session.uploads.retryAll}>Retry all</Button>
        </div>
      ) : null}
      <div ref={ref} css={scrollStyle} hidden={collapsed}>
        <ul css={listStyle} style={{ height: jobs.length * JOB_HEIGHT }}>
          {jobs.slice(start, end).map((job, offset) => <TransferRow key={job.id} job={job} index={start + offset} />)}
        </ul>
      </div>
    </section>
  )
}

export default TransfersPanel
