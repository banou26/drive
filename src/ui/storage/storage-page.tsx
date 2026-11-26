import { css } from '@emotion/react'
import { useEffect, useState } from 'react'

import { useLibrary, useQuota, useSession } from '../context'
import { usageOf } from '../files/listing'
import Button from '../shared/button'
import ConfirmDialog from '../shared/confirm-dialog'
import { formatSize } from '../shared/format'
import Meter from '../shared/meter'

const style = css`
  display: flex;
  flex-direction: column;
  gap: 16px;
  width: 100%;
  max-width: 560px;
  padding: 24px 16px;
  overflow-y: auto;

  h1 {
    margin: 0;
    font-size: 18px;
    font-weight: 600;
  }

  p {
    margin: 0;
    color: var(--muted);
    font-size: 14px;
    font-variant-numeric: tabular-nums;
  }
`

const listStyle = css`
  display: grid;
  grid-template-columns: max-content 1fr;
  align-items: center;
  margin: 8px 0 0;
  border-top: 1px solid var(--border);
  font-size: 14px;

  dt, dd {
    display: flex;
    align-items: center;
    min-height: 48px;
    margin: 0;
    border-bottom: 1px solid var(--border);
  }

  dt {
    padding-right: 32px;
    color: var(--muted);
  }

  dd {
    gap: 16px;
    font-variant-numeric: tabular-nums;
  }
`

const StoragePage = () => {
  const session = useSession()
  const { view } = useLibrary()
  const quota = useQuota()
  const usage = usageOf(view)
  const [confirm, setConfirm] = useState(false)

  useEffect(() => {
    void session.quota.refresh().catch(() => {})
  }, [session.quota])

  return (
    <section css={style}>
      <h1>Storage</h1>
      {quota ? (
        <>
          <Meter used={quota.usedBytes} limit={quota.limitBytes} label="Storage used" />
          <p>{`${formatSize(quota.usedBytes)} of ${formatSize(quota.limitBytes)} used`}</p>
        </>
      ) : null}
      <dl css={listStyle}>
        <dt>Files</dt>
        <dd>{usage.files}</dd>
        <dt>Their size</dt>
        <dd>{formatSize(usage.size)}</dd>
        <dt>In trash</dt>
        <dd>
          {formatSize(usage.trash)}
          {usage.trash > 0 ? <Button onClick={() => setConfirm(true)}>Empty trash</Button> : null}
        </dd>
      </dl>
      {confirm ? (
        <ConfirmDialog
          title="Empty trash"
          sentence="Everything in the trash will be deleted for good."
          confirm="Empty trash"
          onConfirm={async () => {
            await session.emptyTrash()
            await session.quota.refresh().catch(() => {})
          }}
          onClose={() => setConfirm(false)}
        />
      ) : null}
    </section>
  )
}

export default StoragePage
