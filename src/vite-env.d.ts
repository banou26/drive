/// <reference types="vite-plus/client" />

interface ImportMetaEnv {
  readonly VITE_DRIVE_MOCK?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
