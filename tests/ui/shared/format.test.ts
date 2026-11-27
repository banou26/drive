// Sizes are shown in the decimal units the platform's quota counts in, so the meter and a file's size agree with it.
import { describe, expect, test } from 'vite-plus/test'

import { formatDate, formatSize, linkSummary } from '../../../src/ui/shared/format'

describe('formatSize', () => {
  test.for([
    [0, '0 B'],
    [999, '999 B'],
    [1_000, '1 KB'],
    [1_234, '1.2 KB'],
    [12_345, '12 KB'],
    [999_499, '999 KB'],
    [999_600, '1 MB'],
    [1_200_000_000, '1.2 GB'],
    [100_000_000_000, '100 GB'],
    [2_500_000_000_000, '2.5 TB'],
  ] as const)('%d is %s', ([bytes, text]) => {
    expect(formatSize(bytes)).toBe(text)
  })
})

describe('formatDate', () => {
  const options = { locale: 'en-US', timeZone: 'UTC' }
  const now = Date.UTC(2026, 10, 26, 15, 0)

  test('today shows the time', () => {
    expect(formatDate(Date.UTC(2026, 10, 26, 9, 5), now, options)).toMatch(/^9:05\sAM$/)
  })

  test('this year shows the day and month', () => {
    expect(formatDate(Date.UTC(2026, 2, 3, 12), now, options)).toBe('Mar 3')
  })

  test('another year shows the full date', () => {
    expect(formatDate(Date.UTC(2024, 0, 31, 12), now, options)).toBe('Jan 31, 2024')
  })

  test('today is the day in the zone shown', () => {
    const at = Date.UTC(2026, 10, 26, 14)
    expect(formatDate(at, now, options)).toMatch(/^2:00\sPM$/)
    expect(formatDate(at, now, { locale: 'en-US', timeZone: 'Asia/Tokyo' })).toBe('Nov 26')
  })
})

test('linkSummary is the count and the day the link was made', () => {
  const at = Date.UTC(2026, 10, 27, 23, 30)
  expect(linkSummary(340, at, { locale: 'en-US', timeZone: 'UTC' })).toBe('340 items · Nov 27, 2026')
  expect(linkSummary(1, at, { locale: 'en-US', timeZone: 'Asia/Tokyo' })).toBe('1 item · Nov 28, 2026')
})
