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

export const globalThemeCss = css`
  :root {
    color-scheme: light dark;
    --bg: #f6f7f9;
    --surface: #ffffff;
    --elevated: #ffffff;
    --sunken: #eef1f5;
    --control: #e6e9ef;
    --control-hover: #d9dee7;
    --control-active: #cdd4e0;
    --border: #dfe3eb;
    --border-strong: #c0c7d4;
    --border-ctrl: #737986;
    --text: #14161a;
    --muted: #525864;
    --accent: #1a66e6;
    --accent-hover: #1557c7;
    --accent-ink: #ffffff;
    --accent-wash: rgba(26, 102, 230, 0.12);
    --focus: #1a66e6;
    --ok: #138a47;
    --warn: #9c6500;
    --danger: #c62828;
    --danger-wash: rgba(198, 40, 40, 0.1);
    --hover-wash: rgba(20, 22, 26, 0.05);
    --shadow: 0 12px 28px rgba(0, 0, 0, 0.14);
    --on-photo: #ffffff;
    --on-photo-wash: rgba(0, 0, 0, 0.24);
  }

  @media (prefers-color-scheme: dark) {
    :root:not([data-theme='light']) {
      --bg: #0f0f0f;
      --surface: #171717;
      --elevated: #1e1e1e;
      --sunken: #0f0f0f;
      --control: #242424;
      --control-hover: #2e2e2e;
      --control-active: #383838;
      --border: #272727;
      --border-strong: #3d3d3d;
      --border-ctrl: #757575;
      --text: #f2f2f2;
      --muted: #9a9a9a;
      --accent: #4c8dff;
      --accent-hover: #649eff;
      --accent-ink: #0f0f0f;
      --accent-wash: rgba(76, 141, 255, 0.16);
      --focus: #6ca2ff;
      --ok: #46c97a;
      --warn: #eab04e;
      --danger: #ff7b7b;
      --danger-wash: rgba(255, 123, 123, 0.14);
      --hover-wash: rgba(255, 255, 255, 0.06);
      --shadow: 0 14px 34px rgba(0, 0, 0, 0.52);
    }
  }

  :root[data-theme='dark'] {
    color-scheme: dark;
    --bg: #0f0f0f;
    --surface: #171717;
    --elevated: #1e1e1e;
    --sunken: #0f0f0f;
    --control: #242424;
    --control-hover: #2e2e2e;
    --control-active: #383838;
    --border: #272727;
    --border-strong: #3d3d3d;
    --border-ctrl: #757575;
    --text: #f2f2f2;
    --muted: #9a9a9a;
    --accent: #4c8dff;
    --accent-hover: #649eff;
    --accent-ink: #0f0f0f;
    --accent-wash: rgba(76, 141, 255, 0.16);
    --focus: #6ca2ff;
    --ok: #46c97a;
    --warn: #eab04e;
    --danger: #ff7b7b;
    --danger-wash: rgba(255, 123, 123, 0.14);
    --hover-wash: rgba(255, 255, 255, 0.06);
    --shadow: 0 14px 34px rgba(0, 0, 0, 0.52);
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
