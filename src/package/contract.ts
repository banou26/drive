/** The tag an app connects with: `packages.connect('npm:@banou/drive', { protocol: 'drive-files@1' })`. */
export type DriveFilesTag = 'drive-files@1'

export type Access = {
  /** Whether the app may save files, `ask` when the person was not asked yet or said not now, or what is in the way. */
  state: 'allowed' | 'ask' | 'signed-out' | 'locked' | 'unavailable'
  /** How many bytes still fit, for an app that is allowed. Left out while that is not known. */
  room?: number
}

export type FileToSave = {
  /** Where it goes in the app's own folder, with `/` between the folders and the file's name. Missing folders are made. */
  path: string
  size: number
  /**
   * When it last changed, in ms. A file at the same path with the same size and date is taken for this one, and nothing
   * is read. So give a date that is the same on every device: the file's own, not that of a download.
   */
  modifiedAt: number
  /** Its MIME type. */
  type?: string
  /**
   * Answers all of the bytes from `start` up to `end`, at most 8 MiB. Asked for one piece at a time and in order, once
   * more from the start when Drive has to begin again.
   */
  read: (start: number, end: number) => Promise<Uint8Array>
}

export type SaveOptions = {
  onProgress?: (saved: number) => void
  /** Stops the save, and nothing of the file is kept. */
  signal?: AbortSignal
}

export type SaveRefusal = 'not-allowed' | 'full' | 'too-large' | 'unavailable' | 'stopped'

/** `folder` is the first folder in the file's path, `null` when it has none. */
export type SaveResult = { id: string, folder: string | null } | { refused: SaveRefusal }

/** What Drive answers an app that connects with `drive-files@1`. */
export type DriveFiles = {
  access: () => Promise<Access>
  /**
   * Lets the person sign in and unlock their files when that is in the way, then asks them whether the app may save
   * files, unless they allowed it before. Drive draws the question in the middle of its frame, so show that with
   * `packages.show` first, as large as the window, and hide it once this answered. Hiding it earlier is a no. Until the
   * question is there your page shows through the frame, which takes every press.
   */
  ask: () => Promise<Access>
  /**
   * Resolves once the file is in Drive, with the one that was there when it is the same. It can be called for many files
   * at once: Drive takes a few at a time, in the order of the calls, and waits for the next hour when the account's
   * uploads of this one are used up. Nothing goes on after the app's tab is closed.
   */
  save: (file: FileToSave, options?: SaveOptions) => Promise<SaveResult>
  /** What became of saved files and folders, by their ids. `null` when the app is not allowed or Drive cannot be read. */
  saved: (ids: string[]) => Promise<Record<string, 'there' | 'trash' | 'gone'> | null>
  /** The address that opens a saved file or folder in Drive, `null` when it is gone, and as in `saved`. */
  link: (id: string) => Promise<string | null>
}
