// What a person reads when the system's picker gave nothing: never the browser's own words.
import { expect, test } from 'vite-plus/test'

import { messageOf } from '../../../src/ui/shared/message'
import { cancelled } from '../../../src/ui/shared/picker'

const said = (name: string, text: string) => new DOMException(`Failed to execute 'showDirectoryPicker' on 'Window': ${text}`, name)

test('a picker that is closed is no choice', () => {
  expect(cancelled(said('AbortError', 'The user aborted a request.'))).toBe(true)
})

test('a refusal is told in words of Drive', () => {
  const error = said('NotAllowedError', 'User activation required.')
  expect(cancelled(error)).toBe(false)
  expect(messageOf(error)).toBe('That did not work. Try again.')
})
