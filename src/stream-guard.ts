/** Synthetic download path served by `src/sw.js` (duplicated there because the SW cannot import). */
export const STREAM_PREFIX = '/__drive-stream/'

// WebKit requires allow-scripts in the hidden download iframe, so block app boot if the SW misses a synthetic URL.
if (globalThis.location?.pathname.startsWith(STREAM_PREFIX) && globalThis.top !== globalThis.self) {
  throw new Error(`Drive does not start under ${STREAM_PREFIX}`)
}
