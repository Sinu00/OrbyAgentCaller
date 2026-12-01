import { useCallback, useEffect, useRef, useState } from 'react'
import { Call, Incoming } from './CallScreens'
import { Home } from './Home'
import { Landing } from './Landing'
import { Onboarding } from './Onboarding'
import { api, isStandalone, registerSW, unlockAudio, type Me } from './lib'
import { Backdrop } from './ui'

type View =
  | { kind: 'app' }
  | { kind: 'setup'; step: 'agent' | 'mac' }
  | { kind: 'call'; incomingId?: string }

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
  // Visitors in a browser see the landing page first; /about always shows it.
  const [started, setStarted] = useState(false)
  const aboutPage = location.pathname === '/about'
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
    if (!me?.signed_in) return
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
    if (location.search) history.replaceState(null, '', '/')
    return () => navigator.serviceWorker?.removeEventListener('message', onMsg)
  }, [refresh])

  useEffect(() => { window.scrollTo(0, 0) }, [view.kind])

  const startCall = (incomingId?: string) => {
    unlockAudio(voice)
    setView({ kind: 'call', incomingId })
  }

  if (!me) return <Backdrop />

  if (aboutPage || (!me.signed_in && !isStandalone() && !started)) {
    return (
      <Landing
        signedIn={!!me.signed_in}
        onStart={() => {
          if (aboutPage) history.replaceState(null, '', '/')
          setStarted(true)
          window.scrollTo(0, 0)
        }}
      />
    )
  }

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
        skipWelcome={started}
        onFinish={(callNow) => {
          setView({ kind: 'app' })
          if (callNow) startCall()
        }}
      />
    )
  } else if (inCall) {
    screen = (
      <Call
        kind={me.agent.kind}
        name={me.agent.name}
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
        kind={me.agent.kind}
        onAnswer={() => startCall(ring.id)}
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
