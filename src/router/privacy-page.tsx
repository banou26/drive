import { css } from '@emotion/react'
import { PoweredByFkn } from '@fkn/lib/react'
import { Folder, Monitor, Moon, Sun } from 'lucide-react'
import { Link } from 'wouter'

import type { ThemePreference } from '../theme'

const pageStyle = css`
  min-height: 100%;
  display: flex;
  flex-direction: column;
`

const headerStyle = css`
  height: 58px;
  padding: 0 18px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;

  .brand {
    display: flex;
    align-items: center;
    gap: 10px;
    font-weight: 700;
    font-size: 1.0625rem;
  }

  .right {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .btn-link, .icon-btn {
    height: 36px;
    padding: 0 12px;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--control);
    font-size: 0.875rem;
    font-weight: 600;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;

    &:hover {
      background: var(--control-hover);
      border-color: var(--border-strong);
    }
  }

  .icon-btn {
    width: 36px;
    padding: 0;
    justify-content: center;
  }
`

const mainStyle = css`
  flex: 1;
  display: flex;
  justify-content: center;
  padding: 28px 16px;
`

const cardStyle = css`
  width: min(680px, 100%);
  height: fit-content;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface);
  padding: 24px;
  display: grid;
  gap: 16px;

  h1 {
    margin: 0;
    font-size: 1.25rem;
  }

  section {
    display: grid;
    gap: 6px;

    h2 {
      margin: 0;
      font-size: 0.9375rem;
      font-weight: 700;
    }

    p {
      margin: 0;
      color: var(--muted);
      font-size: 0.875rem;
      line-height: 1.55;
    }
  }
`

export const PrivacyPage = ({
  themePref,
  onCycleTheme,
}: {
  themePref: ThemePreference
  onCycleTheme: () => void
}) => {
  return (
    <div css={pageStyle}>
      <header css={headerStyle}>
        <div className="brand">
          <Link href="/" style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <Folder size={20} />
            <span>Drive</span>
          </Link>
          <PoweredByFkn />
        </div>
        <div className="right">
          <button className="icon-btn" type="button" aria-label={`Theme: ${themePref}`} onClick={onCycleTheme}>
            {themePref === 'dark' ? <Moon size={16} /> : themePref === 'light' ? <Sun size={16} /> : <Monitor size={16} />}
          </button>
          <Link className="btn-link" href="/">Open Drive</Link>
        </div>
      </header>

      <main css={mainStyle}>
        <article css={cardStyle}>
          <h1>Drive Privacy &amp; Storage</h1>

          <section>
            <h2>What stays in your browser</h2>
            <p>
              Drive stores your UI layout and theme preference in localStorage, local folder directory handles in
              IndexedDB (drive-local-handles), and in-flight upload recovery records (object locators and upload
              decryption keys until each upload finishes) in IndexedDB (drive-pending-uploads).
            </p>
          </section>

          <section>
            <h2>What is stored on FKN cloud.fs</h2>
            <p>
              Your file tree index and optional external backend configurations (including S3 or WebDAV endpoints and
              credentials) are encrypted client-side inside your FKN cloud.fs storage before leaving the browser.
            </p>
          </section>

          <section>
            <h2>Built-in FKN Storage</h2>
            <p>
              Files stored on FKN Storage (cdn.fkn.app) are encrypted client-side. Public share links place the
              decryption key only in the URL fragment after #, which is not transmitted to servers.
            </p>
          </section>

          <section>
            <h2>External storage backends</h2>
            <p>
              External S3, WebDAV, and local folder backends default to client-side AES-256-GCM encryption (DKC1) with
              opaque object names. If you disable encryption on a backend for native browsing, Drive writes plaintext
              file bytes, folder names, and filenames directly to that destination.
            </p>
            <p>
              Direct requests from your browser to a configured S3 or WebDAV host expose your IP address to that host.
              Only when CORS blocks a read-only GET to an encrypted public S3 host, or an unauthenticated encrypted
              public WebDAV host, may Drive fall back to the FKN HTTP relay. For encrypted S3 GET fallbacks, the relay
              receives that request&apos;s AWS SigV4 headers (access key ID and single-request signature, never your secret
              access key). Unencrypted files and authenticated WebDAV requests never use the relay. Local folder handles
              stay in your browser and are never transmitted.
            </p>
          </section>
        </article>
      </main>
    </div>
  )
}
