import { css } from '@emotion/react'

export type ThemePreference = 'system' | 'dark' | 'light'

const THEME_STORAGE_KEY = 'drive:theme'

export const getThemePref = (): ThemePreference => {
  if (typeof localStorage === 'undefined') return 'system'
  try {
    const val = localStorage.getItem(THEME_STORAGE_KEY)
    return val === 'dark' || val === 'light' ? val : 'system'
  } catch {
    return 'system'
  }
}

export const applyTheme = (pref: ThemePreference): void => {
  if (typeof document === 'undefined') return
  if (pref === 'system') document.documentElement.removeAttribute('data-theme')
  else document.documentElement.setAttribute('data-theme', pref)
}

export const setThemePref = (pref: ThemePreference): void => {
  if (typeof localStorage !== 'undefined') {
    try {
      if (pref === 'system') localStorage.removeItem(THEME_STORAGE_KEY)
      else localStorage.setItem(THEME_STORAGE_KEY, pref)
    } catch {}
  }
  applyTheme(pref)
}

/**
 * How far down the folded FKN bar reaches over the top centre of the page in Auto-hide, taking the clicks there.
 * `@fkn/lib` sets it on `<html>`; it is 0 when the bar is docked, floating or absent. A bar at the top of the page
 * grows by it and keeps its controls below it.
 */
export const COVER = 'var(--fkn-cover-height, 0px)'

const dark = css`
  --bg: #151719;
  --surface: #202225;
  --elevated: #2a2d31;
  --sunken: #181a1d;
  --control: #2b2e33;
  --control-hover: #353940;
  --control-active: #42474f;
  --border: #36393e;
  --border-strong: #50545c;
  --border-ctrl: #898e97;
  --text: #f1f3f6;
  --muted: #b3bac5;
  --accent: #a8c7ff;
  --accent-hover: #bdd4ff;
  --accent-ink: #092f63;
  --accent-wash: #273f61;
  --marquee-wash: rgba(168, 199, 255, 0.16);
  --selected: #234878;
  --focus: #a8c7ff;
  --ok: #6ddd9d;
  --warn: #efbd58;
  --danger: #ffaaa3;
  --danger-wash: rgba(255, 123, 123, 0.14);
  --hover-wash: rgba(218, 230, 255, 0.08);
  --shadow: 0 4px 16px rgba(0, 0, 0, 0.36), 0 1px 4px rgba(0, 0, 0, 0.25);
`

export const globalThemeCss = css`
  :root {
    color-scheme: light dark;
    --bg: #f3f6fb;
    --surface: #fff;
    --elevated: #fff;
    --sunken: #edf2fa;
    --control: #edf2fa;
    --control-hover: #e0e8f4;
    --control-active: #d0dced;
    --border: #e1e5ec;
    --border-strong: #c3cad6;
    --border-ctrl: #7b8290;
    --text: #1e232b;
    --muted: #505b6b;
    --accent: #1559bf;
    --accent-hover: #0f4da9;
    --accent-ink: #fff;
    --accent-wash: #e0edff;
    --marquee-wash: rgba(21, 89, 191, 0.14);
    --selected: #d2e5ff;
    --focus: #246adc;
    --ok: #14753f;
    --warn: #865800;
    --danger: #b3261e;
    --danger-wash: rgba(198, 40, 40, 0.1);
    --hover-wash: rgba(33, 56, 93, 0.06);
    --shadow: 0 4px 16px rgba(30, 43, 69, 0.12), 0 1px 4px rgba(30, 43, 69, 0.12);
    --on-photo: #fff;
    --on-photo-wash: rgba(0, 0, 0, 0.24);
  }

  @media (prefers-color-scheme: dark) {
    :root:not([data-theme='light']) {
      ${dark}
    }
  }

  :root[data-theme='dark'] {
    color-scheme: dark;
    ${dark}
  }

  :root[data-theme='light'] {
    color-scheme: light;
  }

  *, *::before, *::after {
    box-sizing: border-box;
  }

  html {
    margin: 0;
    height: calc(100% - var(--fkn-inset-top, 0px));
    font-size: 16px;
  }

  body {
    margin: 0;
    height: 100%;
    background: var(--bg);
    color: var(--text);
    font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
    line-height: 1.45;
    -webkit-font-smoothing: antialiased;
  }

  #drive-root {
    height: 100%;
  }

  a {
    color: inherit;
    text-decoration: none;
  }

  button, input {
    font: inherit;
    color: inherit;
  }

  :focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
  }

  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after {
      transition: none !important;
      animation: none !important;
    }
  }
`
