import { css } from '@emotion/react'
import { Link } from 'wouter'

import { APPS } from '../../domain/apps'
import { useLibrary, useSession } from '../context'
import { isLiveFolder } from '../files/listing'
import Button from '../shared/button'
import { lineStyle, mainStyle, nameStyle, rowStyle } from './storage-row'

const style = css`
  h2 {
    margin: 8px 0 12px;
    font-size: 16px;
    font-weight: 500;
  }

  ul {
    margin: 0;
    padding: 0;
    border-top: 1px solid var(--border);
    list-style: none;
  }

  a {
    color: var(--accent);
  }
`

/** The FKN apps the person lets add files, each with a way to take that back. Nothing while there are none. */
const AllowedApps = () => {
  const { apps } = useSession()
  const { view } = useLibrary()
  const allowed = [...view.apps.values()].sort((a, b) => a.allowedAt - b.allowedAt)
  if (allowed.length === 0) return null

  return (
    <section css={style} aria-labelledby="allowed-apps">
      <h2 id="allowed-apps">Apps</h2>
      <ul>
        {allowed.map(({ id, folder }) => {
          const name = APPS.get(id) ?? id
          return (
            <li key={id} css={rowStyle} aria-label={name}>
              <div css={mainStyle}>
                <div css={nameStyle}><strong>{name}</strong></div>
                <div css={lineStyle}>
                  {folder !== null && isLiveFolder(view, folder)
                    ? <span>Adds files to <Link href={`/files/${folder}`}>{view.nodes.get(folder)?.name}</Link></span>
                    : <span>Can add files</span>}
                </div>
              </div>
              <Button aria-label={`Remove ${name}`} onClick={() => void apps.remove(id).catch(() => {})}>Remove</Button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

export default AllowedApps
