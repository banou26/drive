import type { Picked } from '../../transfer/uploads'

/** Where an upload made from Photos lands: `Photos/<year of the file's own modified date>`, here. */
export const intoPhotos = (picked: readonly Picked[]): Picked[] =>
  picked.map(pick => ({ ...pick, path: ['Photos', String(new Date(pick.file.lastModified).getFullYear())] }))
