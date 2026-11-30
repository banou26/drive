import icon from '../../public/drive.svg?raw'

const CSS = `
:root {
  color-scheme: light dark;
  --bg: #f6f7f9;
  --text: #14161a;
  --control: #e6e9ef;
  --control-hover: #d9dee7;
  --border-strong: #c0c7d4;
  --accent: #1a66e6;
  --accent-hover: #1557c7;
  --accent-ink: #ffffff;
  --focus: #1a66e6;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0f0f0f;
    --text: #f2f2f2;
    --control: #242424;
    --control-hover: #2e2e2e;
    --border-strong: #3d3d3d;
    --accent: #4c8dff;
    --accent-hover: #649eff;
    --accent-ink: #0f0f0f;
    --focus: #6ca2ff;
  }
}
body {
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
  line-height: 1.45;
  -webkit-font-smoothing: antialiased;
}
main {
  box-sizing: border-box;
  min-height: 100vh;
  padding: 24px 16px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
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
nav {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
}
a {
  display: inline-flex;
  align-items: center;
  height: 36px;
  padding: 0 16px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: var(--control);
  color: inherit;
  font-size: 14px;
  text-decoration: none;
  transition: background 120ms;
}
a:hover {
  background: var(--control-hover);
}
a:first-child {
  border-color: transparent;
  background: var(--accent);
  color: var(--accent-ink);
}
a:first-child:hover {
  background: var(--accent-hover);
}
a:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  a {
    transition: none;
  }
}
`

const link = (label: string, href: string) => `<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`

document.documentElement.lang = 'en'
document.title = 'Drive'
document.head.insertAdjacentHTML('beforeend', `<style>${CSS}</style>`)
document.body.insertAdjacentHTML(
  'beforeend',
  `<main>${icon.replace('<svg', '<svg aria-hidden="true"')}<h1>Drive</h1><nav>${link('Open Drive', 'https://drive.fkn.app/')}${link('Open Photos', 'https://photos.fkn.app/')}</nav></main>`,
)
