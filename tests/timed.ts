/** What `run` answers, and for how many milliseconds it kept the processor busy. A clock would count what else the machine does. */
export const timed = async <T>(run: () => T | Promise<T>) => {
  const before = process.threadCpuUsage()
  const answer = await run()
  const { user, system } = process.threadCpuUsage(before)
  return { answer, ms: (user + system) / 1_000 }
}
