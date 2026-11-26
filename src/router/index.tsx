import { useState } from 'react'
import { Route, Switch } from 'wouter'

import { applyTheme, getThemePref, setThemePref, type ThemePreference } from '../theme'
import { DrivePage } from './drive-page'
import { PrivacyPage } from './privacy-page'
import { SharePage } from './share-page'

const NEXT_THEME: Record<ThemePreference, ThemePreference> = {
  system: 'dark',
  dark: 'light',
  light: 'system',
}

applyTheme(getThemePref())

export const Router = () => {
  const [themePref, setTheme] = useState<ThemePreference>(getThemePref)

  const cycleTheme = () => {
    const next = NEXT_THEME[themePref]
    setThemePref(next)
    setTheme(next)
  }

  return (
    <Switch>
      <Route path="/s/:uuid">
        <SharePage themePref={themePref} onCycleTheme={cycleTheme} />
      </Route>
      <Route path="/f/:folderId">
        {(params: { folderId?: string }) => (
          <DrivePage
            view="my-drive"
            folderId={params.folderId ?? null}
            themePref={themePref}
            onCycleTheme={cycleTheme}
          />
        )}
      </Route>
      <Route path="/recent">
        <DrivePage view="recent" folderId={null} themePref={themePref} onCycleTheme={cycleTheme} />
      </Route>
      <Route path="/starred">
        <DrivePage view="starred" folderId={null} themePref={themePref} onCycleTheme={cycleTheme} />
      </Route>
      <Route path="/trash">
        <DrivePage view="trash" folderId={null} themePref={themePref} onCycleTheme={cycleTheme} />
      </Route>
      <Route path="/storage">
        <DrivePage view="storage" folderId={null} themePref={themePref} onCycleTheme={cycleTheme} />
      </Route>
      <Route path="/privacy">
        <PrivacyPage themePref={themePref} onCycleTheme={cycleTheme} />
      </Route>
      <Route>
        <DrivePage view="my-drive" folderId={null} themePref={themePref} onCycleTheme={cycleTheme} />
      </Route>
    </Switch>
  )
}
