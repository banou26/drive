import type { Draft } from '../../src/domain/ops'
import type { JobOrigin } from '../../src/transfer/job'
import type { Remote } from '../../src/transfer/uploads'

import { png } from '../media/bytes'

export type Ask = {
  key: string
  signal: AbortSignal
  onProgress: (loaded: number) => void
  give: (file: Blob) => void
  refuse: (code?: string) => void
}

/** The picture behind a key: every key has bytes of its own, and keys of one length have files of one size. */
export const bytesOf = (key: string) => new Blob([png(640, 480, 8), key], { type: 'image/png' })

/** A service to import from. `answers` gives a file or a refusal's code at once; an ask it leaves out waits for the test. */
export const service = (answers: (key: string) => Blob | string | undefined = () => undefined) => {
  const asked: Ask[] = []
  const waiting = new Map<number, (ask: Ask) => void>()
  const file = (origin: JobOrigin, signal: AbortSignal, onProgress: (loaded: number) => void) =>
    new Promise<Blob>((give, reject) => {
      const refuse = (code?: string) => reject(Object.assign(new Error('Not fetched.'), code === undefined ? {} : { code }))
      const ask: Ask = { key: origin.key, signal, onProgress, give, refuse }
      // An aborted fetch must not count as an answer, so it gives the one that would pause everything.
      signal.addEventListener('abort', () => refuse('busy'), { once: true })
      asked.push(ask)
      waiting.get(asked.length - 1)?.(ask)
      const answer = answers(origin.key)
      if (typeof answer === 'string') refuse(answer)
      else if (answer) give(answer)
    })
  return {
    remote: { file },
    /** The keys asked for so far, in order. */
    keys: () => asked.map(ask => ask.key),
    /** The ask number `index`, once it has come. */
    ask: (index: number) => new Promise<Ask>(resolve => {
      const ask = asked[index]
      if (ask) resolve(ask)
      else waiting.set(index, resolve)
    }),
  }
}

/** The photo behind `key` as the import page hands it over. */
export const photo = (key: string, extra: Partial<Remote> = {}): Remote => ({
  origin: { source: 'google-photos', key },
  name: `${key}.png`,
  size: bytesOf(key).size,
  modifiedAt: 1_700_000_000_000,
  path: ['Photos'],
  ...extra,
})

export const photos = (count: number) => Array.from({ length: count }, (_, index) => photo(`p${index}`))

export const album = (id: string): Draft[] => [{ e: 'album', id, g: 'info', v: { name: id, createdAt: 1 } }]
