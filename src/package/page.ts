import icon from '../../public/drive.svg?raw'

const CSS = `
/* FKN's page that runs a package gives its root and body a ground and a colour scheme of their own. */
:root {
  color-scheme: normal;
  background: none;
  --bg: #f6f7f9;
  --text: #14161a;
  --muted: #5b6472;
  --control: #e6e9ef;
  --control-hover: #d9dee7;
  --border-strong: #c0c7d4;
  --accent: #1a66e6;
  --accent-hover: #1557c7;
  --accent-ink: #ffffff;
  --focus: #1a66e6;
  --card: #ffffff;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0f0f0f;
    --text: #f2f2f2;
    --muted: #a3a8b0;
    --control: #242424;
    --control-hover: #2e2e2e;
    --border-strong: #3d3d3d;
    --accent: #4c8dff;
    --accent-hover: #649eff;
    --accent-ink: #0f0f0f;
    --focus: #6ca2ff;
    --card: #2a2d31;
  }
}
body {
  box-sizing: border-box;
  min-height: 100vh;
  margin: 0;
  padding: 16px;
  display: grid;
  place-items: center;
  background: none;
  color: var(--text);
  font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
  line-height: 1.45;
  -webkit-font-smoothing: antialiased;
}
main {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;
}
main svg {
  width: 72px;
  height: 72px;
}
h1 {
  margin: 0;
  font-size: 24px;
  font-weight: 600;
}
p {
  margin: 0;
  color: var(--muted);
  font-size: 14px;
}
nav {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
}
/* The launcher has a tab of its own. Otherwise this lies over the app's page, where a frame that follows light and dark would be opaque. */
.launcher {
  color-scheme: light dark;
}
.launcher body {
  background: var(--bg);
}
body:has([role='dialog']) {
  background: rgb(14 22 36 / 0.38);
}
[role='dialog'] {
  box-sizing: border-box;
  width: min(400px, 100%);
  align-items: stretch;
  gap: 12px;
  padding: 20px;
  border-radius: 18px;
  background: var(--card);
  box-shadow: 0 4px 16px rgb(0 0 0 / 0.24);
}
[role='dialog']:focus {
  outline: none;
}
[role='dialog'] h1 {
  font-size: 20px;
  font-weight: 500;
}
[role='dialog'] nav {
  justify-content: flex-end;
  margin-top: 8px;
}
a, button {
  display: inline-flex;
  align-items: center;
  height: 36px;
  padding: 0 16px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: var(--control);
  color: inherit;
  font: inherit;
  font-size: 14px;
  text-decoration: none;
  cursor: pointer;
  transition: background 120ms;
}
a:hover, button:hover {
  background: var(--control-hover);
}
.primary {
  border-color: transparent;
  background: var(--accent);
  color: var(--accent-ink);
}
.primary:hover {
  background: var(--accent-hover);
}
a:focus-visible, button:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  a, button {
    transition: none;
  }
}
`

const link = (label: string, href: string, look = '') => `<a class="${look}" href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`

const LAUNCHER = `<main>${icon.replace('<svg', '<svg aria-hidden="true"')}<h1>Drive</h1><nav>${link('Open Drive', 'https://drive.fkn.app/', 'primary')}${link('Open Photos', 'https://photos.fkn.app/')}</nav></main>`

const question = (name: string) => `<main role="dialog" aria-labelledby="question" aria-describedby="scope" tabindex="-1">
<h1 id="question">Let ${name} save files to your Drive?</h1>
<p id="scope">It can add files to its own folder. It can't see, change or delete your other files.</p>
<nav><button type="button">Not now</button><button type="button" class="primary">Allow</button></nav>
</main>`

// FKN passes the page inside /app/npm:@banou/drive to this frame and sends popstate when it changes.
// Set the parts on each link so even a path starting with // stays on that site and share keys stay in the fragment.
const followAddress = () => {
  for (const link of document.querySelectorAll<HTMLAnchorElement>('main nav a')) {
    link.pathname = location.pathname
    link.search = location.search
    link.hash = location.hash
  }
}

/** The page as fkn.app opens it in a tab: a way to the same place on either of Drive's sites. */
export const drawLauncher = () => {
  document.documentElement.lang = 'en'
  document.documentElement.classList.add('launcher')
  document.title = 'Drive'
  document.head.insertAdjacentHTML('beforeend', `<style>${CSS}</style>`)
  document.body.innerHTML = LAUNCHER
  followAddress()
  window.addEventListener('popstate', followAddress)
  window.addEventListener('hashchange', followAddress)
}

/** Takes away what is drawn, and the page behind the frame shows. */
export const clearPage = () => {
  window.removeEventListener('popstate', followAddress)
  window.removeEventListener('hashchange', followAddress)
  document.documentElement.classList.remove('launcher')
  document.body.replaceChildren()
}

// As long as a browser's own questions wait: the second press of a double click on the app's button is no answer.
const ARMED_MS = 500

/**
 * Draws the question whether the app of that name may save files, and answers whether the person allowed it. `watch`
 * tells whether the frame is shown: once hidden again, that is a no.
 */
export const askPerson = (name: string, watch: (listener: (visible: boolean) => void) => { unsubscribe: () => void }): Promise<boolean> =>
  new Promise(resolve => {
    let shown = false
    let shownAt = 0
    const answer = (yes: boolean) => {
      watching.unsubscribe()
      document.removeEventListener('keydown', onKey)
      clearPage()
      resolve(yes)
    }
    const onKey = ({ key }: KeyboardEvent) => {
      if (key === 'Escape') answer(false)
    }
    document.body.innerHTML = question(name)
    const [notNow, allow] = document.querySelectorAll('button')
    notNow?.addEventListener('click', () => answer(false))
    allow?.addEventListener('click', () => {
      if (performance.now() - shownAt >= ARMED_MS) answer(true)
    })
    document.addEventListener('keydown', onKey)
    const watching = watch(visible => {
      if (visible && !shown) {
        shownAt = performance.now()
        document.querySelector('main')?.focus()
      }
      if (shown && !visible) return answer(false)
      shown = visible
    })
  })
