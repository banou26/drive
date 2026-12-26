/** Where what is added from Photos lands: straight in `Photos`, its own folders dropped. */
export const intoPhotos = <T extends object>(picked: readonly T[]): Array<T & { path: string[] }> =>
  picked.map(pick => ({ ...pick, path: ['Photos'] }))
