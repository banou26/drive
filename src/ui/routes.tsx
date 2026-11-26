import { useEffect } from 'react'
import { Redirect, Route, Switch, useLocation } from 'wouter'

import { site, SITE_NAME } from '../site'
import { homeOf, railOf, screenOf, sectionAt } from './sections'

const Routes = () => {
  const [location] = useLocation()
  const home = screenOf(homeOf(site)).path
  const section = sectionAt(site, location)

  useEffect(() => {
    if (section) document.title = `${screenOf(section).label} - ${SITE_NAME[site]}`
  }, [section])

  return (
    <Switch>
      {railOf(site).map(key => {
        const screen = screenOf(key)
        return <Route key={key} path={screen.route ?? screen.path} component={screen.screen} />
      })}
      <Route>
        <Redirect to={home} replace />
      </Route>
    </Switch>
  )
}

export default Routes
