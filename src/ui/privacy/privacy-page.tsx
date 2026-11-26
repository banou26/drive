import { css } from '@emotion/react'
import { useEffect } from 'react'
import { Link } from 'wouter'

import { site, SITE_NAME } from '../../site'

const style = css`
  height: 100%;
  overflow-y: auto;
`

const headStyle = css`
  display: flex;
  align-items: center;
  height: 56px;
  padding: 0 20px;
  border-bottom: 1px solid var(--border);
  font-size: 16px;
  font-weight: 600;
`

const bodyStyle = css`
  max-width: 640px;
  margin: 0 auto;
  padding: 32px 20px 64px;
  font-size: 15px;
  line-height: 1.6;

  h1 {
    margin: 0 0 24px;
    font-size: 24px;
    font-weight: 600;
  }

  h2 {
    margin: 32px 0 8px;
    font-size: 16px;
    font-weight: 600;
  }

  p {
    margin: 0 0 12px;
  }

  a {
    color: var(--accent);
    text-decoration: underline;
  }
`

const PrivacyPage = () => {
  useEffect(() => {
    document.title = `Privacy - ${SITE_NAME[site]}`
  }, [])

  return (
    <div css={style}>
      <header css={headStyle}>
        <Link href="/">{SITE_NAME[site]}</Link>
      </header>
      <main css={bodyStyle}>
        <h1>Privacy</h1>
        <h2>In your FKN account</h2>
        <p>
          Files are encrypted in your browser before they are uploaded. FKN stores the encrypted bytes and their size, and
          cannot read a file's content, name, folder or type.
        </p>
        <p>
          Names, folders and each file's key are kept in a library that is encrypted under your account key and stored as
          small files in your account. Their paths hold a random id made for each browser session that changed something,
          and a counter. FKN can see how many of these files exist, how large they are and when they were written.
        </p>
        <h2>On this device</h2>
        <p>
          Uploads that are waiting or running are listed in this browser's storage so they survive a reload: the file's
          name, size and target folder, and in browsers that support it a handle to the file on disk. An entry is removed
          when its upload finishes or is cancelled.
        </p>
        <p>
          Your theme choice is kept in this browser. The list of your files is held in memory only and is not written to
          disk.
        </p>
        <h2>On the network</h2>
        <p>
          Uploads and downloads go between your browser and FKN storage, which is delivered through Cloudflare. Cloudflare
          sees your IP address.
        </p>
        <h2>Share links</h2>
        <p>
          A share link holds the address of a file's encrypted bytes and, after the #, the key that opens them and the
          file's name. Browsers do not send the part after the # to any server.
        </p>
        <p>
          Anyone who has the link can download and open the file until you stop sharing it or delete it for good. Stopping
          stores the file again under a new key and removes the old copy.
        </p>
        <h2>Deleting</h2>
        <p>Files in the trash are deleted for good after 30 days. Deleting a file for good removes its encrypted bytes.</p>
        <h2>Contact</h2>
        <p>
          <a href="mailto:admin@fkn.app">admin@fkn.app</a>
        </p>
      </main>
    </div>
  )
}

export default PrivacyPage
