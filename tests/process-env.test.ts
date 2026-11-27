// The browser shims the build needs once replaced `process` inside the test runner too, so tests that read the host's
// environment (the storage servers' addresses) saw none of it.
import { expect, test } from 'vite-plus/test'

test('the test runner sees the real process and the host environment', () => {
  expect((process.env.PATH ?? process.env.HOME ?? '').length).toBeGreaterThan(0)
  expect(typeof process.versions.node).toBe('string')
  expect(typeof process.cwd).toBe('function')
})
