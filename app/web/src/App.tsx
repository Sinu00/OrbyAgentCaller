import { useCallback, useEffect, useRef, useState } from 'react'
import { Call, Incoming } from './CallScreens'
import { Home } from './Home'
import { Landing } from './Landing'
import { MacSetup } from './MacSetup'
import { CallInstinct } from './CallInstinct'
import { Onboarding } from './Onboarding'
import { api, isStandalone, registerSW, unlockAudio, type Me } from './lib'
import { Backdrop } from './ui'

type View =
  | { kind: 'app' }
  | { kind: 'setup'; step: 'agent' | 'mac' }
  | { kind: 'call'; incomingId?: string; agentKind?: string; agentName?: string }

// The landing page lives at / (and /about); the app at /app. Home Screen icons
// and old notification links opened /, so those go to the app.
const params = new URLSearchParams(location.search)
if (!location.pathname.startsWith('/app') && location.pathname !== '/mac' && (isStandalone() || params.has('incoming'))) {
  history.replaceState(null, '', '/app' + location.search)
}
const MAC = location.pathname === '/mac' // the Mac half of setup
const GUIDE = location.pathname === '/call-instinct'
const LANDING = !location.pathname.startsWith('/app') && !MAC
const FROM_LANDING = params.get('start') === '1' // "Try Orby" already said hello

// One <audio> element for the agent's voice, unlocked by the tap that starts
// a call (iOS only plays sound that a tap allowed).
const voice = typeof document !== 'undefined' ? document.createElement('audio') : (null as unknown as HTMLAudioElement)
if (voice) {
  voice.setAttribute('playsinline', '')
  voice.preload = 'auto'
  document.body.appendChild(voice)
}

export function App() {
  const [me, setMe] = useState<Me | null>(null)
  const [view, setView] = useState<View>({ kind: 'app' })
  const [toast, setToast] = useState('')
  const viewRef = useRef(view)
  viewRef.current = view

  const say = useCallback((msg: string) => {
    setToast(msg)
    window.setTimeout(() => setToast((t) => (t === msg ? '' : t)), 4500)
  }, [])

  const refresh = useCallback(async () => {
    try {
      setMe(await api<Me>('GET', '/api/me'))
    } catch {
      setMe((m) => m ?? { signed_in: false })
    }
  }, [])

  useEffect(() => {
    registerSW()
    refresh()
  }, [refresh])

  // live updates while signed in
  useEffect(() => {
    if (LANDING || !me?.signed_in) return
    const es = new EventSource('/api/events')
    es.addEventListener('changed', () => refresh())
    const onVisible = () => document.visibilityState === 'visible' && refresh()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      es.close()
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [me?.signed_in, refresh])

  // opened from a notification tap
  useEffect(() => {
    const onMsg = (e: MessageEvent) => e.data?.type === 'open' && refresh()
    navigator.serviceWorker?.addEventListener('message', onMsg)
    if (location.search) history.replaceState(null, '', location.pathname)
    return () => navigator.serviceWorker?.removeEventListener('message', onMsg)
  }, [refresh])

  useEffect(() => { window.scrollTo(0, 0) }, [view.kind])

  const startCall = (incomingId?: string, agentKind?: string, agentName?: string) => {
    unlockAudio(voice)
    setView({ kind: 'call', incomingId, agentKind, agentName })
  }

  if (MAC) return <MacSetup />
  if (GUIDE) return <CallInstinct signedIn={!!me?.signed_in} />
  if (LANDING) return <Landing signedIn={!!me?.signed_in} />
  if (!me) return <Backdrop />

  const inCall = view.kind === 'call'
  let screen
  if (!me.signed_in || !me.user?.onboarded || !me.agent || view.kind === 'setup') {
    screen = (
      <Onboarding
        key={view.kind === 'setup' ? view.step : 'first'}
        me={me}
        refresh={refresh}
        say={say}
        startAt={view.kind === 'setup' ? view.step : undefined}
        skipWelcome={FROM_LANDING}
        onFinish={(callNow) => {
          setView({ kind: 'app' })
          if (callNow) startCall()
        }}
      />
    )
  } else if (inCall) {
    screen = (
      <Call
        kind={view.agentKind ?? me.agent.kind}
        name={view.agentName ?? me.agent.name}
        incomingId={view.incomingId}
        audio={voice}
        onDone={(err) => {
          if (err) say(err)
          setView({ kind: 'app' })
          refresh()
        }}
      />
    )
  } else if (me.ringing) {
    const ring = me.ringing
    screen = (
      <Incoming
        ring={ring}
        kind={ring.agent || me.agent.kind}
        onAnswer={() => startCall(ring.id, ring.agent, ring.name)}
        onDecline={async () => {
          await api('POST', `/api/incoming/${ring.id}/decline`).catch(() => {})
          refresh()
        }}
      />
    )
  } else {
    screen = <Home me={me} refresh={refresh} onCall={() => startCall()} onSetup={(step) => setView({ kind: 'setup', step })} say={say} />
  }

  return (
    <>
      {screen}
      {toast && <div className="toast glass enter">{toast}</div>}
    </>
  )
}
