// Day headers name days the way people say them, from one clock passed in, so they read the same in every zone.
import { describe, expect, test } from 'vite-plus/test'

import { dayAt, dayLabel, durationText, monthLabel } from '../../../src/ui/photos/labels'

describe('dayLabel with today fixed at 2026-11-27', () => {
  test.for([
    ['today', '2026-11-27', 'Today'],
    ['yesterday', '2026-11-26', 'Yesterday'],
    ['earlier this year', '2026-11-23', 'Mon, Nov 23'],
    ['the first day of this year', '2026-01-01', 'Thu, Jan 1'],
    ['the last day of last year', '2025-12-31', 'Dec 31, 2025'],
    ['another year', '2024-11-23', 'Nov 23, 2024'],
    ['tomorrow', '2026-11-28', 'Sat, Nov 28'],
    ['no day', '', ''],
  ] as const)('%s', ([, day, expected]) => {
    expect(dayLabel(day, '2026-11-27', 'en-US')).toBe(expected)
  })

  test('yesterday across a year', () => {
    expect(dayLabel('2025-12-31', '2026-01-01', 'en-US')).toBe('Yesterday')
  })
})

describe('dayAt', () => {
  const at = Date.UTC(2026, 10, 27, 23, 30)

  test.for([
    ['UTC', 0, '2026-11-27'],
    ['Tokyo', 540, '2026-11-28'],
    ['New York', -300, '2026-11-27'],
  ] as const)('in %s', ([, zone, expected]) => {
    expect(dayAt(at, zone)).toBe(expected)
  })
})

describe('monthLabel', () => {
  test.for([['2024-11', 'Nov 2024'], ['2026-01', 'Jan 2026'], ['', '']] as const)('%j', ([month, expected]) => {
    expect(monthLabel(month, 'en-US')).toBe(expected)
  })
})

describe('durationText', () => {
  test.for([
    [0, '0:00'],
    [42_000, '0:42'],
    [41_600, '0:42'],
    [62_000, '1:02'],
    [725_000, '12:05'],
    [3_723_000, '1:02:03'],
    [36_000_000, '10:00:00'],
  ] as const)('%i ms', ([ms, expected]) => {
    expect(durationText(ms)).toBe(expected)
  })
})
