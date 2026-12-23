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
          Names, folders, albums, each file's key and hash, and a photo's date, camera and place are kept in a library
          that is encrypted under your account key and stored as small files in your account. Their paths hold a random
          id made for each browser session that changed something, and a counter. FKN can see how many of these files
          exist, how large they are and when they were written.
        </p>
        <h2>On this device</h2>
        <p>
          Uploads that have not finished are listed in this browser's storage so they survive a reload. An entry holds
          the file's name, size, type, date and target folder, and in browsers that support it a handle to the file on
          disk. For a photo imported from Google Photos it also holds its Google Photos id, date, favorite mark and
          album. Until the file is saved in your library it can also hold the file's key and hash, and a photo's date,
          camera and place. An entry is removed when its upload finishes or is cancelled. A large file for a WebDAV
          server is written to this browser's storage on your disk first, as the server gets it, and removed once it is
          sent.
        </p>
        <p>
          Your choice of theme, of list or grid, and of ambient mode for videos is kept in this browser, and so is a
          random value that Drive uses in the names of some files on storage you add. The list of your files is held in
          memory only and is not written to disk, unless you sync a folder both ways.
        </p>
        <h2>On the network</h2>
        <p>
          Uploads and downloads go between your browser and FKN storage, which is delivered through Cloudflare. Cloudflare
          sees your IP address.
        </p>
        <h2>Storage you add</h2>
        <p>
          If you add storage of your own (an S3 bucket, a WebDAV server or a folder on this device), its address and
          credentials are kept in your encrypted library and nowhere else. Files there are encrypted in your browser unless
          you turn encryption off for that storage. With encryption off, file contents, names and folders are readable on
          it.
        </p>
        <p>
          Your browser talks to that storage directly, so it sees your IP address. If an S3 host does not allow a read from
          the browser, the read is made through the FKN relay with a link that opens one file for 10 to 15 minutes, and
          the relay keeps the answer in its cache for up to an hour. A file that is not encrypted passes through the FKN
          relay unencrypted. WebDAV storage is never read through the relay. Your S3 secret key and your WebDAV passwords
          and tokens are never sent through the relay.
        </p>
        <p>
          Drive lists the files already on a storage you add, in Google Drive and OneDrive also those outside the folder it
          uses. That list is kept encrypted in your FKN account until you remove the storage.
        </p>
        <p>
          A folder on this device is reached through your browser's file access. The browser keeps the handle to it, and
          other devices choose a folder of their own.
        </p>
        <p>
          If you sync a folder both ways, every file in it that your browser shows to Drive is added to your Drive, except
          hidden and temporary ones, and every file of your Drive is written into it unencrypted. To tell what changed, this browser keeps a list of the
          files and folders in it, with their names, sizes and dates, until you remove the folder in Drive. Until then a
          hidden folder in it, .fkn-drive, holds a random id and the files that are being written.
        </p>
        <h2>Storage in another service</h2>
        <p>
          If you add storage inside another service, Drive opens pages of that service in a frame and stores your files
          through them, in the session you signed in to there. Drive keeps no password or token for it. FKN asks you before
          Drive may run code on that service's pages. Google Drive and OneDrive are the services Drive can use this way
          today.
        </p>
        <p>
          For Google Drive the frame holds empty pages at drive.google.com and drive.usercontent.google.com. Nothing of
          Google's web app is loaded in them. For OneDrive the frame holds an empty page at onedrive.live.com and briefly
          loads OneDrive there when its short-lived token needs refreshing. Drive talks to the service from those pages as
          you. The sign-in is kept on this device in FKN's
          cookie jar for sites opened inside FKN apps, which other FKN apps on fkn.app use too. It is not your browser's
          own session: signing in to that service in a browser tab does not sign Drive in. Each device signs in for itself,
          and Drive keeps on it only a one-way hash of the account, to notice when another one is signed in.
        </p>
        <p>
          That service is reached through FKN's servers, so it sees an FKN address and not yours. What you upload and
          download there counts toward a daily volume: a free FKN account moves 5 GB a day at full speed and is slowed after
          that until the next day (UTC). Files there are encrypted in your browser unless you turn encryption off for that
          storage. With encryption off, the service can read them. FKN cannot: its servers only pass on a connection that
          is encrypted between your browser and the service.
        </p>
        <p>
          What Drive stored in Google Drive or OneDrive is deleted there for good and does not go to that service's trash
          or recycle bin. A file that was there before Drive does. On Google Drive the older copy also goes for good when
          a file is stored again; on OneDrive an overwritten copy can stay in its recycle bin or version history.
        </p>
        <h2>Import from Google Photos</h2>
        <p>
          Drive reads your photos, their names, dates and albums through empty pages at photos.google.com and
          video-downloads.googleusercontent.com, as you, and changes nothing there. The sign-in is kept in the same cookie
          jar as for Google Drive above, until you use another account. Drive keeps on the device only a one-way hash of the
          Drive account that signed in, and not which Google account it was. What is read counts toward the same daily
          volume.
        </p>
        <h2>Other FKN apps</h2>
        <p>
          Ripple can ask to save files to your Drive. If you allow it, it can add files to a folder of its own and sees
          whether those are still there and how much room is left, and nothing else of your Drive. That you allowed it is
          kept in your encrypted library, and you can take it back on the Storage page. Its files are encrypted in your
          browser and stored in your FKN account. If you keep your files on other storage, Drive moves them there the next
          time it is open.
        </p>
        <p>
          Social and other apps can open a window of Drive in which you pick files, folders and albums. The app gets share
          links to what you picked and sees nothing else of your Drive.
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
        <p>
          A link to a folder or an album opens a list of its files as they were when the link was made, with the key of
          each one. Files added later are not in it. Stopping the link deletes that list at once, and then stores each of
          its files again under a new key.
        </p>
        <p>
          A shared photo or video carries what the camera wrote in it, such as the date, the time zone and the camera, but
          not the place unless you include places: the link opens a copy without it, which is deleted when you stop the
          link. The same goes for the files that Google Takeout, a camera or an editor puts beside a photo. Positions that
          some cameras record all along a video, what a camera keeps in notes of its own, and what you wrote in captions
          and tags stay in the file. So does a place in a format that Drive does not read, such as a Photoshop document.
          Links made before this choice existed open the files as they are.
        </p>
        <h2>Deleting</h2>
        <p>
          Files that have been in the trash for 30 days are deleted for good the next time Drive is opened. Deleting a
          file for good removes its bytes from every storage that has a copy, unless another file in Drive has the same
          bytes. A copy on a storage that Drive cannot reach at that moment is removed the next time it can, as long as that
          storage is still added. A storage that keeps deleted files or older versions of its own, such as a Nextcloud
          server or an S3 bucket with versioning, may still have it.
        </p>
        <p>
          The small pictures of photos and videos are stored in groups, and that of a deleted file is removed once every
          file of its group is deleted. A link to a folder or an album has small pictures of its own, which are removed
          when you stop sharing it.
        </p>
        <h2>Licences</h2>
        <p>
          <a href="/licenses/all.txt" target="_blank" rel="noopener">Software and fonts that Drive includes</a>
        </p>
        <h2>Contact</h2>
        <p>
          <a href="mailto:admin@horionsoftware.com">admin@horionsoftware.com</a>
        </p>
      </main>
    </div>
  )
}

export default PrivacyPage
