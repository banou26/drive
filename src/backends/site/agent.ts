/**
 * The code a provider runs in the service's own page, with the person's own signed-in session there. It answers the
 * messages of `protocol.ts` on `port`, for paths under `options.folder` in the service.
 * It must be ONE arrow function or function expression (never a method shorthand) with no import and no reference to
 * anything outside its own body: it is sent as its source text, so anything it reaches outside itself does not exist
 * in the page.
 */
export type SiteAgent = (port: MessagePort, options: { folder: string }) => void

/**
 * One service Drive can store in through its web app. `appUrl` is the page the agent runs in, on `origin`;
 * `signInUrl` is where the person signs in; `domains` every host either one passes through. `signedIn` is a selector
 * that matches only while the person is signed in.
 */
export type SiteProvider = {
  id: string
  name: string
  origin: string
  appUrl: string
  signInUrl: string
  domains: string[]
  signedIn: string
  agent: SiteAgent
}
