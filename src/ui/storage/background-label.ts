import { canMoveFiles } from '../../transfer/folder-disk'

export const canPickFolder = () => typeof (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function'

export const backgroundRunLabel = (needsTab: boolean): string =>
  needsTab ? 'Run in the background' : canPickFolder() && canMoveFiles()
    ? 'Sync and upload with this tab closed' : 'Keep uploading when this tab closes'
