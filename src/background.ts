import { startDrive } from './start'

if (location.hash === '#fkn-background' && navigator.locks && 'BroadcastChannel' in globalThis) void startDrive().catch(() => {})
