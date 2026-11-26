import type { HttpTransport } from '../http-transport'
import type { ExternalBackendConfig } from '../types'
import { createLocalFolderAdapter } from './local'
import type { LocalDirectoryHandle, LocalHandleStore } from './local-handles'
import { createS3Adapter } from './s3'
import type { RawStorageAdapter } from './types'
import { createWebDavAdapter } from './webdav'

export type { AdapterPutOptions, AdapterTestResult, RawStorageAdapter } from './types'
export { createObjectExistsError, isObjectExistsError, MAX_BUFFERED_ADAPTER_BYTES } from './types'
export type { LocalDirectoryHandle, LocalFileHandle, LocalHandleState, LocalHandleStore, LocalWritable } from './local-handles'
export { createLocalFolderAdapter } from './local'
export {
  checkLocalHandleState,
  createLocalHandleStore,
  createMemoryLocalHandleStore,
  isLocalFolderSupported,
  makeLocalHandleKey,
  pickLocalDirectory,
  requestLocalHandlePermission,
} from './local-handles'
export { buildS3CorsHintJson, createS3Adapter, S3_CORS_HINT_JSON } from './s3'
export { signS3Request, buildS3Target, encodeS3KeyPath } from './s3-sigv4'
export { createWebDavAdapter } from './webdav'

/** Instantiate the storage adapter for a configured external backend. */
export const createExternalAdapter = (
  config: ExternalBackendConfig,
  deps: {
    transport: HttpTransport
    handleStore: LocalHandleStore
    localHandleKey?: string
    localHandleOverride?: LocalDirectoryHandle | null
  },
): RawStorageAdapter => {
  if (config.kind === 's3') return createS3Adapter(config, deps.transport)
  if (config.kind === 'webdav') return createWebDavAdapter(config, deps.transport)
  return createLocalFolderAdapter(config, deps.handleStore, {
    handleKey: deps.localHandleKey,
    overrideHandle: deps.localHandleOverride,
  })
}
