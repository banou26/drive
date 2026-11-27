/** Runs `run` after `ms`; the answer cancels it. */
export type Schedule = (run: () => void, ms: number) => () => void

export const timer: Schedule = (run, ms) => {
  const id = setTimeout(run, ms)
  return () => clearTimeout(id)
}
