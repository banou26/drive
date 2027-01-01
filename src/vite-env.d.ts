/// <reference types="vite-plus/client" />

interface ImportMetaEnv {
  readonly VITE_DRIVE_MOCK?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

interface LaunchParams {
  readonly targetURL?: string
  readonly files?: readonly FileSystemHandle[]
}

interface LaunchQueue {
  setConsumer(consumer: (params: LaunchParams) => void): void
}

interface Window {
  launchQueue?: LaunchQueue
}

// Vite's own `*?url` matches only a specifier ending in `?url`.
declare module '*?no-inline&url' {
  const url: string
  export default url
}
