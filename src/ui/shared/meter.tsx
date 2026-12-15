import { css } from '@emotion/react'

const track = css`
  height: 4px;
  overflow: hidden;
  border-radius: 2px;
  background: var(--border-strong);
`

const fill = css`
  height: 100%;
  background: var(--accent);
`

const full = css`
  background: var(--danger);
`

const Meter = ({ used, limit, label }: { used: number, limit: number, label: string }) => {
  const share = limit > 0 ? Math.min(1, used / limit) : 1
  return (
    <div css={track} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={Math.min(used, limit)}>
      <div css={[fill, share >= 0.95 && full]} style={{ width: `${share * 100}%` }} />
    </div>
  )
}

export default Meter
