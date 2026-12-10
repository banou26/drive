import type { ShareWindowResult } from '@banou/social'

import { createShare } from '@banou/social'

const share = createShare()

/** Turns a refused or invalid `openShare` result into one short user-facing line, or `null` when it opened cleanly. */
export const socialShareError = (result: ShareWindowResult): string | null => {
  if (result.ok) return null
  return result.reason === 'blocked'
    ? 'Allow popups to share on Social, or copy the link instead.'
    : 'Could not open Social right now.'
}

/** Synchronously opens `social.fkn.app/embed/share` for `url` inside a click gesture and reports whether a friend received it. */
export const sendToSocial = (
  url: string,
  onOutcome: (outcome: { sent: boolean, error: string | null }) => void,
  open: (link: string) => Promise<ShareWindowResult> = link => share.openShare({ url: link }),
): void => {
  void open(url).then(
    result => onOutcome({ sent: result.ok && result.sent, error: socialShareError(result) }),
    () => onOutcome({ sent: false, error: 'Could not open Social right now.' }),
  )
}
