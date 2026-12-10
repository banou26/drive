import { describe, expect, test, vi } from 'vite-plus/test'

import { sendToSocial, socialShareError } from '../../../src/ui/sharing/social-share'

describe('socialShareError', () => {
  test('maps blocked and failure states cleanly', () => {
    expect(socialShareError({ ok: true, sent: true })).toBeNull()
    expect(socialShareError({ ok: true, sent: false })).toBeNull()
    expect(socialShareError({ ok: false, reason: 'blocked' })).toBe('Allow popups to share on Social, or copy the link instead.')
    expect(socialShareError({ ok: false, reason: 'unavailable' })).toBe('Could not open Social right now.')
    expect(socialShareError({ ok: false, reason: 'invalid' })).toBe('Could not open Social right now.')
  })
})

describe('sendToSocial', () => {
  test('invokes open synchronously inside click gesture and forwards outcome', async () => {
    const link = 'https://drive.fkn.app/s/550e8400-e29b-41d4-a716-446655440000#abc'
    let resolveOpen!: (v: { ok: true, sent: boolean } | { ok: false, reason: 'blocked' }) => void
    const open = vi.fn(() => new Promise<{ ok: true, sent: boolean } | { ok: false, reason: 'blocked' }>(r => { resolveOpen = r }))
    const onOutcome = vi.fn()

    sendToSocial(link, onOutcome, open)
    expect(open).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledWith(link)

    resolveOpen({ ok: true, sent: true })
    await vi.waitFor(() => expect(onOutcome).toHaveBeenCalledWith({ sent: true, error: null }))

    const blockedOutcome = vi.fn()
    sendToSocial(link, blockedOutcome, async () => ({ ok: false, reason: 'blocked' }))
    await vi.waitFor(() => expect(blockedOutcome).toHaveBeenCalledWith({
      sent: false,
      error: 'Allow popups to share on Social, or copy the link instead.',
    }))

    const rejectedOutcome = vi.fn()
    sendToSocial(link, rejectedOutcome, async () => { throw new Error('boom') })
    await vi.waitFor(() => expect(rejectedOutcome).toHaveBeenCalledWith({
      sent: false,
      error: 'Could not open Social right now.',
    }))
  })
})
