import { errorCode } from '../../platform/port'

/** The line a rejected command shows: its own message, or a plain one for the technical ones of the platform and the browser. */
export const messageOf = (error: unknown): string =>
  error instanceof Error && !(error instanceof DOMException) && errorCode(error) === null ? error.message : 'That did not work. Try again.'

/**
 * Settles once a command is applied here: a refusal rejects at once, while storing what it changed can take a while
 * and is reported by the problem line instead.
 */
export const applied = (work: Promise<unknown>): Promise<void> => {
  work.catch(() => {})
  return Promise.race([work.then(() => {}), new Promise<void>(resolve => setTimeout(resolve, 0))])
}
