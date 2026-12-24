export const turns = async (count: number) => {
  for (let turn = 0; turn < count; turn++) await new Promise(resolve => setImmediate(resolve))
}

/** Runs `run` for each of `count` seeds from `first` on, 25 side by side, since each mostly waits for its turns. */
export const bySeed = async <T>(count: number, run: (seed: number) => Promise<T>, first = 1): Promise<T[]> => {
  const answers: T[] = []
  while (answers.length < count) {
    const from = first + answers.length
    answers.push(...await Promise.all(Array.from({ length: Math.min(25, count - answers.length) }, (_, index) => run(from + index))))
  }
  return answers
}

/** Numbers from 0 to 1 that only depend on `seed` (mulberry32), and what is drawn with them. */
export const drawing = (seed: number) => {
  let state = seed
  const next = () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296
  }
  return {
    next,
    pick: <T>(items: readonly T[]) => items[Math.floor(next() * items.length)] as T,
    /** `call`, which lets others go on before and after it. */
    slow: <A extends unknown[], R>(call: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
      await turns(next() * 4)
      const answer = await call(...args)
      await turns(next() * 4)
      return answer
    },
  }
}
