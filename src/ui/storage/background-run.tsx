import { useEffect, useState } from 'react'

import { canMoveFiles } from '../../app/folders'
import { needsServicePage } from '../../transfer/policy'
import { useLibrary, useSession } from '../context'
import Checkbox from '../shared/checkbox'
import { canPickFolder } from './storage-dialog'
import { lineStyle, mainStyle } from './storage-row'

const FAILED = 'Could not change background uploads. Try again.'

const BackgroundRun = () => {
  const { background } = useSession()
  const { view } = useLibrary()
  const [running, setRunning] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const needsTab = needsServicePage(view)
  const label = needsTab ? 'Run in the background' : canPickFolder() && canMoveFiles()
    ? 'Sync and upload with this tab closed' : 'Keep uploading when this tab closes'

  useEffect(() => {
    if (busy || !navigator.locks || !('BroadcastChannel' in globalThis)) return
    let turn = 0
    const check = async () => {
      const current = ++turn
      if (!background.supported()) return setRunning(null)
      const active = await background.running().catch(() => null)
      if (current !== turn || active === null) return
      setRunning(active)
      if (active) setNote('')
    }
    const refresh = () => {
      if (!document.hidden) void check()
    }
    void check()
    const timer = setInterval(refresh, 5_000)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      turn++
      clearInterval(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [background, busy])

  const change = async (on: boolean) => {
    setBusy(true)
    setNote('')
    try {
      if (!on) await background.stop()
      else {
        const answer = await background.start(label)
        if (answer === 'denied') return setNote('Background uploads were declined.')
        if (answer !== 'granted') return setNote(FAILED)
      }
      const active = await background.running()
      setRunning(active)
      if (on && !active) setNote('Allow hidden tabs in Firefox.')
      if (!on && active) setNote(FAILED)
    } catch {
      setNote(FAILED)
    } finally {
      setBusy(false)
    }
  }

  if (running === null || (!running && needsTab)) return null
  return (
    <div css={mainStyle} style={{ flex: 'none' }}>
      <Checkbox role="switch" label={label} checked={running} disabled={busy} onChange={on => void change(on)} />
      {note && <div css={lineStyle} role="status">{note}</div>}
    </div>
  )
}

export default BackgroundRun
