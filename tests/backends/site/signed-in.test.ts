// @vitest-environment happy-dom
// FKN lets an app ask whether an element is on a page it shows. A piece of a text, a link or a label it counts as reading
// the page, which would ask the person for more than a sign-in needs. The marks were seen on Google's own pages.
import { expect, test } from 'vite-plus/test'

import { GOOGLE_DRIVE } from '../../../src/backends/site/google'
import { GOOGLE_PHOTOS } from '../../../src/backends/site/google-photos'
import { PROVIDERS } from '../../../src/backends/site/providers'

test.for([...PROVIDERS.values(), GOOGLE_PHOTOS].map(({ name, signedIn }) => [name, signedIn] as const))('%s is asked only whether an element is there', ([, signedIn]) => {
  expect(signedIn).not.toMatch(/[*^$~|]=|text/)
})

const bar = (last: string) => `<div id="gb"><a role="button" aria-expanded="false" href="https://www.google.com/intl/en/about/products"><svg></svg></a>${last}</div>`
const picture = (classes: string) => `<a class="gb_C" role="button" aria-expanded="false" href="https://accounts.google.com/SignOutOptions?hl=en"><img class="${classes}" alt=""></a>`

test.for([
  ['by its New button', '<button guidedhelpid="new_menu_button">New</button>', true],
  ['by the picture of the account in the bar', bar(picture('gb_4')), true],
  ['by that picture wherever it is', '<img class="gb_4 gbii" alt="">', true],
  ['not by a bar that offers the sign-in', bar('<a class="gb_A" href="https://accounts.google.com/ServiceLogin?hl=en"><span>Sign in</span></a>'), false],
] as const)('a sign-in to Google Drive is told %s', ([, html, isSignedIn]) => {
  const page = new DOMParser().parseFromString(html, 'text/html')
  expect(page.querySelector(GOOGLE_DRIVE.signedIn) !== null).toBe(isSignedIn)
})
