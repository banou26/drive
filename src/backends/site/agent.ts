/**
 * The code a provider runs in the service's own page, with the person's own signed-in session there. It answers the
 * messages of `protocol.ts` on `port`, for paths under `options.folder` in the service.
 * It must be ONE arrow function or function expression (never a method shorthand) with no import and no reference to
 * anything outside its own body: it is sent as its source text, so anything it reaches outside itself does not exist
 * in the page.
 */
export type SiteAgent = (port: MessagePort, options: { folder: string }) => void

/**
 * How a service's file bytes are read when its own page cannot fetch them (they sit on another origin that answers
 * only itself). The agent's `locate` answers a reference to a file, and `url` turns it into the address its bytes are
 * read from with a `Range` header. That request is made by Drive's own reader agent in a second page on `origin`: an
 * empty page presented there on the cloud, and `page`, any document the origin serves, on the extension, which cannot
 * present an empty one. When the address answers something else than the bytes, the agent's `unlock` is asked once for
 * a reference to try instead.
 */
export type SiteReader = { origin: string, page: string, url: (reference: unknown) => string }

/**
 * One service Drive can store in through its web app. `appUrl` is the page the agent runs in, on `origin`;
 * `signInUrl` is where the person signs in; `domains` every host either one passes through. `signedIn` is a selector
 * that matches only while the person is signed in.
 * `blank` says the agent needs only the page's origin and cookies, so on the cloud it runs in an empty page presented
 * at `origin` and nothing of the service's app is loaded; the extension cannot do that and loads `appUrl` itself.
 * Without `reader` the agent reads bytes itself, through `open`.
 */
export type SiteProvider = {
  id: string
  name: string
  origin: string
  appUrl: string
  blank?: true
  signInUrl: string
  domains: string[]
  signedIn: string
  agent: SiteAgent
  reader?: SiteReader
}
