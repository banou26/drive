import type { ShareFile, ShareManifest } from '../../../src/domain/types'

const KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'

export const linked = (name: string, folder: number, extra: Partial<ShareFile> = {}): ShareFile => ({
  name,
  folder,
  size: 10,
  modifiedAt: 0,
  locator: 'https://cdn.fkn.app/00000000-0000-4000-8000-000000000001',
  key: KEY,
  ...extra,
})

/** Trip, holding Day 1 (with Morning inside) and Day 2, with files at each level. */
export const trip = (): ShareManifest => ({
  v: 1,
  kind: 'folder',
  name: 'Trip',
  madeAt: 0,
  folders: [{ name: 'Trip', parent: -1 }, { name: 'Day 2', parent: 0 }, { name: 'Day 1', parent: 0 }, { name: 'Morning', parent: 2 }],
  files: [
    linked('notes.txt', 0, { size: 30, modifiedAt: 3 }),
    linked('b.png', 2, { size: 5, modifiedAt: 9 }),
    linked('a.png', 2, { size: 50, modifiedAt: 1 }),
    linked('Agenda.txt', 0, { size: 20, modifiedAt: 7 }),
    linked('dawn.png', 3),
  ],
  pack: null,
})

export const album = (files: ShareFile[]): ShareManifest => ({ v: 1, kind: 'album', name: 'Kyoto', madeAt: 0, folders: [], files, pack: null })
