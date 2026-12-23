/**
 * The code a provider runs in the service's own page, with the person's own signed-in session there. It answers the
 * messages of `protocol.ts` on `port`, for paths under `options.folder` in the service.
 * The page's jar is shared, so another tab or app can sign another account in while it is open. An agent whose `whoami`
 * names the account goes on for one only and is signed out for any other: the first it meets, or `options.account`, which
 * `whoami` answered on this page before the agent was installed again.
 * It must be ONE arrow function or function expression (never a method shorthand) with no import and no reference to
 * anything outside its own body: it is sent as its source text, so anything it reaches outside itself does not exist
 * in the page.
 */
export type SiteAgent = (port: MessagePort, options: { folder: string, account?: string }) => void

/**
 * How a service's file bytes are read when its own page cannot fetch them (they sit on another origin that answers
 * only itself). The agent's `locate` answers a reference to a file, and `url` turns it into the address its bytes are
 * read from with a `Range` header. That request is made by Drive's own reader agent in a second, empty page presented
 * at `origin`, which only the cloud can do: a provider with a `reader` is never `native`. When the address answers
 * something else than the bytes, the agent's `unlock` is asked once for a reference to try instead, unless the file is
 * read whole.
 */
export type SiteReader = { origin: string, url: (reference: unknown) => string }

/**
 * One service Drive can store in through its web app. `appUrl` is the page the agent runs in, on `origin`;
 * `signInUrl` is where the person signs in; `domains` every host either one passes through. `signedIn` is a selector
 * that matches only while the person is signed in. It asks whether an element is there, never for a piece of a text, a
 * link or a label, which FKN counts as reading the page. `signInWith` names the account system the sign-in goes through,
 * when it is one the platform knows its way around.
 * `blank` says the agent needs only the page's origin and cookies, so on the cloud it runs in an empty page presented
 * at `origin` and nothing of the service's app is loaded; the extension cannot do that and loads `appUrl` itself.
 * `native` says the service also works in the person's own browser session, through the extension. Without it only
 * FKN's jar is offered and a storage set to the browser's session is not served: some services refuse to run in a
 * frame on the browser's own cookies.
 * Without `reader` the agent reads bytes itself, through `open`.
 * `uploadChunk` overrides the default upload chunk size when a service requires a specific fragment alignment.
 * `purpose` is what the person reads when asked to let Drive run code there; by default, that it keeps files there.
 */
export type SiteProvider = {
  id: string
  name: string
  origin: string
  appUrl: string
  blank?: true
  native?: true
  signInUrl: string
  signInWith?: 'google'
  domains: string[]
  signedIn: string
  uploadChunk?: number
  purpose?: string
  agent: SiteAgent
  reader?: SiteReader
}
