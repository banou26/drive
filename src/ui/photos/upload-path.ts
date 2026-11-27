import type { Picked } from '../../transfer/uploads'

/** Where an upload made from Photos lands: straight in `Photos`, its own folders dropped. */
export const intoPhotos = (picked: readonly Picked[]): Picked[] => picked.map(pick => ({ ...pick, path: ['Photos'] }))
