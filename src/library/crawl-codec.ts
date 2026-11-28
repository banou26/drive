import type { CrawledFile, ProviderCrawl } from '../domain/crawl'
import type { DecodeError } from './codec'

import { hasExactly, isCount, isFields } from '../domain/check'
import { normalizeCrawlPath } from '../domain/crawl'
import { FORMAT_VERSION } from '../domain/ops'
import { gunzipValue, gzipValue } from './codec'
import { isId } from './validate'

const isCrawledFile = (value: unknown): value is CrawledFile =>
  isFields(value)
  && hasExactly(value, ['path', 'size', 'modified'])
  && normalizeCrawlPath(value.path as string) !== null
  && isCount(value.size)
  && Number.isSafeInteger(value.modified)

/** Encodes a separate per-provider crawl snapshot as gzipped JSON for sealed `cloud.fs` storage. */
export const encodeCrawl = (crawl: ProviderCrawl): Promise<Uint8Array> =>
  gzipValue({ v: FORMAT_VERSION, backendId: crawl.backendId, crawledAt: crawl.crawledAt, entries: crawl.entries })

/** Decodes and validates a stored per-provider crawl snapshot. */
export const decodeCrawl = (bytes: Uint8Array): Promise<ProviderCrawl | DecodeError> =>
  gunzipValue<{ v: number } & ProviderCrawl>(
    bytes,
    ['backendId', 'crawledAt', 'entries'],
    value =>
      isId(value.backendId)
      && isCount(value.crawledAt)
      && Array.isArray(value.entries)
      && value.entries.every(isCrawledFile),
  ).then(result => (result === 'corrupt' || result === 'unsupported'
    ? result
    : { backendId: result.backendId, crawledAt: result.crawledAt, entries: result.entries }))
