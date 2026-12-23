import type { ComponentType } from 'react'
import type { Section, Site } from '../site'

import { Folder, HardDrive, Image, Images, Link2, Trash2 } from 'lucide-react'

import AlbumsRoute from './albums/albums-route'
import FilesRoute from './files/files-route'
import PhotosRoute from './photos/photos-route'
import StoragePage from './storage/storage-page'
import { homeOf as homeIn, railOf as railIn } from './section-order'
import SharedPage from './sharing/shared-page'
import TrashPage from './trash/trash-page'

export type Screen = {
  label: string
  path: string
  /** The wouter pattern, when the section takes more than its own path. */
  route?: string
  icon: ComponentType<{ size?: number, 'aria-hidden'?: boolean }>
  screen: ComponentType
}

/** The sections this build can draw. A later milestone adds entries; nothing else assumes which exist. */
export const SCREENS: Partial<Record<Section, Screen>> = {
  files: { label: 'Files', path: '/files', route: '/files/:folderId?', icon: Folder, screen: FilesRoute },
  photos: { label: 'Photos', path: '/photos', route: '/photos/:source?', icon: Image, screen: PhotosRoute },
  albums: { label: 'Albums', path: '/albums', route: '/albums/:albumId?', icon: Images, screen: AlbumsRoute },
  shared: { label: 'Shared', path: '/shared', icon: Link2, screen: SharedPage },
  trash: { label: 'Trash', path: '/trash', icon: Trash2, screen: TrashPage },
  storage: { label: 'Storage', path: '/storage', icon: HardDrive, screen: StoragePage },
}

export const railOf = (site: Site): Section[] => railIn(site, SCREENS)

export const homeOf = (site: Site): Section => homeIn(site, SCREENS)

export const screenOf = (section: Section): Screen => {
  const screen = SCREENS[section] ?? SCREENS.files
  if (!screen) throw new Error('No screen is registered.')
  return screen
}

/** The registered section a path belongs to, if any. */
export const sectionAt = (site: Site, location: string): Section | undefined =>
  railOf(site).find(section => {
    const { path } = screenOf(section)
    return location === path || location.startsWith(`${path}/`)
  })
