import type { UploadJob } from '../../transfer/job'

import { css } from '@emotion/react'
import { X } from 'lucide-react'

import { useSession } from '../context'
import { pickFiles } from '../files/pick'
import Button from '../shared/button'
import IconButton from '../shared/icon-button'

export const JOB_HEIGHT = 56

const style = css`
  position: absolute;
  right: 0;
  left: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  align-content: center;
  align-items: center;
  column-gap: 8px;
  height: ${JOB_HEIGHT}px;
  padding: 0 8px 0 16px;
  border-top: 1px solid var(--border);
  font-size: 14px;
`

const nameStyle = css`
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
`

const stateStyle = css`
  color: var(--muted);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
`

const failedStyle = css`
  color: var(--danger);
`

const barStyle = css`
  grid-column: 1 / -1;
  height: 2px;
  margin-top: 6px;
  overflow: hidden;
  background: var(--control);

  div {
    height: 100%;
    background: var(--accent);
  }
`

const UNFINISHED: ReadonlySet<UploadJob['phase']> = new Set(['queued', 'uploading', 'stored', 'failed', 'needs-file'])

export const stateOf = (job: UploadJob): string => {
  switch (job.phase) {
    case 'queued':
      return 'Waiting'
    case 'uploading':
      return `${job.size > 0 ? Math.floor((job.loaded / job.size) * 100) : 0}%`
    case 'stored':
      return 'Saving'
    case 'done':
      return job.duplicate ? 'Already uploaded' : 'Done'
    case 'failed':
      return 'Failed'
    case 'cancelled':
      return 'Cancelled'
    case 'needs-file':
      return 'Needs file'
  }
}

const TransferRow = ({ job, index }: { job: UploadJob, index: number }) => {
  const { uploads } = useSession()
  const share = job.phase === 'done' || job.phase === 'stored' ? 1 : job.size > 0 ? job.loaded / job.size : 0
  return (
    <li css={style} style={{ top: index * JOB_HEIGHT }} aria-label={job.name}>
      <span css={nameStyle} title={job.name}>{job.name}</span>
      <span css={[stateStyle, job.phase === 'failed' && failedStyle]}>{stateOf(job)}</span>
      <span css={{ display: 'flex', gap: 4 }}>
        {job.phase === 'failed' ? <Button kind="quiet" onClick={() => uploads.retry(job.id)}>Retry</Button> : null}
        {job.phase === 'needs-file' ? (
          <Button kind="quiet" onClick={() => void pickFiles().then(uploads.provide, () => {})}>Choose file</Button>
        ) : null}
        {UNFINISHED.has(job.phase) ? <IconButton icon={X} label={`Cancel ${job.name}`} onClick={() => uploads.cancel(job.id)} /> : null}
      </span>
      <div css={barStyle} aria-hidden>
        <div style={{ width: `${share * 100}%` }} />
      </div>
    </li>
  )
}

export default TransferRow
