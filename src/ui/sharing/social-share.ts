import type { SocialShare } from '../../platform/port'

/** Turns a refused or invalid share into one short user-facing line, or `null` when the window opened. */
export const socialShareError = (result: SocialShare): string | null => {
  if (result.ok) return null
  return result.reason === 'blocked'
    ? 'Allow popups to share on Social, or copy the link instead.'
    : 'Could not open Social right now.'
}

/**
 * Calls `open` (`session.shares.social`) on `url` and its `title` at once, inside the click, and reports whether a
 * friend received it.
 */
export const sendToSocial = (
  url: string,
  title: string,
  onOutcome: (outcome: { sent: boolean, error: string | null }) => void,
  open: (link: string, title?: string) => Promise<SocialShare>,
): void => {
  void open(url, title).then(
    result => onOutcome({ sent: result.ok && result.sent, error: socialShareError(result) }),
    () => onOutcome({ sent: false, error: 'Could not open Social right now.' }),
  )
}
