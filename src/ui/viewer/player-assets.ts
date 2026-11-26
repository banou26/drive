import jassubWorkerUrl from 'jassub/dist/worker/worker.js?worker&url'
import jassubWasmUrl from 'jassub/dist/wasm/jassub-worker-modern.wasm?no-inline&url'
import jassubWasmWorkerUrl from 'jassub/dist/wasm/jassub-worker-modern.js?no-inline&url'
import jassubLegacyWasmUrl from 'jassub/dist/wasm/jassub-worker.wasm?no-inline&url'
import jassubLegacyWasmWorkerUrl from 'jassub/dist/wasm/jassub-worker.js?no-inline&url'
import defaultFontUrl from 'jassub/dist/default.woff2?no-inline&url'
import cjkFontUrl from '@banou/media-player/noto-sans-jp.otf?no-inline&url'

/** Where the player loads its workers, wasm and fonts from, all on this origin. `/player/` is filled by the build. */
export const playerAssets = () => ({
  publicPath: `${location.origin}/player/`,
  libavWorkerUrl: `${location.origin}/player/libav-worker.js`,
  jassubWorkerUrl,
  jassubWasmUrl,
  jassubWasmWorkerUrl,
  jassubLegacyWasmUrl,
  jassubLegacyWasmWorkerUrl,
  defaultFontUrl,
  cjkFontUrl,
})
