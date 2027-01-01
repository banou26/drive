/** Where `libav-wasm` loads its worker and wasm files from, all on this origin. `/player/` is filled by the build. */
export const playerAssets = () => ({
  publicPath: `${location.origin}/player/`,
  libavWorkerUrl: `${location.origin}/player/libav-worker.js`,
})
