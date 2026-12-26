import { css } from '@emotion/react'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { useState } from 'react'

import { useSession, useUploads } from '../context'
import Button from '../shared/button'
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
  gap: 8px;
  height: 44px;
  padding: 0 8px 0 16px;

  h2 {
    margin: 0;
    font-size: 14px;
    font-weight: 600;
  }

  span {
    margin-right: auto;
    color: var(--muted);
    font-size: 13px;
    font-variant-numeric: tabular-nums;
  }
`

const pausedStyle = css`
  display: flex;
  flex: none;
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
}

const ACTIVE: ReadonlySet<string> = new Set(['queued', 'uploading', 'stored'])

/** This tab's uploads. */
const TransfersPanel = ({ onHide }: { onHide: () => void }) => {
  const session = useSession()
  const { jobs, pause } = useUploads()
  const [collapsed, setCollapsed] = useState(false)
  const { ref, start, end } = useVirtual(jobs.length, JOB_HEIGHT, 0)
  const done = jobs.filter(job => job.phase === 'done').length
  const active = jobs.some(job => ACTIVE.has(job.phase))

  const resume = () => void session.quota.refresh().catch(() => {}).then(() => session.uploads.resume())

  return (
    <section css={style} aria-label="Uploads">
      <div css={headStyle}>
        <h2>Uploads</h2>
        <span>{`${done} of ${jobs.length}`}</span>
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
      {pause && !collapsed ? (
        <div css={pausedStyle} role="status">
          <p>{PAUSED[pause]}</p>
          <Button kind="quiet" onClick={resume}>Resume</Button>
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
