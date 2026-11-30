import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import { Character, lookFor, type Mood } from './components/Character'
import { ArrowIn, ArrowOut, Bell, Message, Mic, MicOff, Phone, PhoneDown, Share, Waves } from './components/Icons'
import {
  ago,
  api,
  CallSession,
  duration,
  enablePush,
  HttpError,
  isIOS,
  isStandalone,
  pushEnabled,
  pushSupported,
  registerSW,
  Ringtone,
  type AppState,
  type CallPhase,
  type Line,
  type Ringing,
} from './lib'

// Agents the app knows how to show. Which ones are actually connected comes
// from the bridge on the Mac.
const CATALOG = [
  { id: 'instinct', name: 'Instinct', channel: 'iMessage' },
  { id: 'dots', name: 'Dots', channel: 'iMessage' },
  { id: 'muse', name: 'Muse', channel: 'WhatsApp' },
]

type View = { kind: 'home' } | { kind: 'call'; agent: string; incomingId?: string } | { kind: 'incoming'; ring: Ringing }

function Backdrop({ hue }: { hue?: string }) {
  return (
    <>
      <div className="backdrop" style={{ '--agent-hue': hue } as CSSProperties}>
        <i />
        <i />
        <i />
        <i />
      </div>
      <div className="grain" />
    </>
  )
}

export function App() {
  const [signedIn, setSignedIn] = useState<boolean | null>(null)
  const [state, setState] = useState<AppState | null>(null)
  const [view, setView] = useState<View>({ kind: 'home' })
  const [toast, setToast] = useState('')
  const viewRef = useRef(view)
  viewRef.current = view

  const say = useCallback((msg: string) => {
    setToast(msg)
    window.setTimeout(() => setToast((t) => (t === msg ? '' : t)), 4200)
  }, [])

  useEffect(() => {
    registerSW()
    api<{ signed_in: boolean }>('GET', '/api/me')
      .then((r) => setSignedIn(r.signed_in))
      .catch(() => setSignedIn(false))
  }, [])

  const refresh = useCallback(async () => {
    try {
      const s = await api<AppState>('GET', '/api/state')
      setState(s)
      return s
    } catch (e) {
      if (e instanceof HttpError && e.status === 401) setSignedIn(false)
      return null
    }
  }, [])

  // live updates: the server says "changed", we reload the state
  useEffect(() => {
    if (!signedIn) return
    refresh()
    const es = new EventSource('/api/events')
    es.addEventListener('changed', () => refresh())
    const onVisible = () => document.visibilityState === 'visible' && refresh()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      es.close()
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [signedIn, refresh])

  useEffect(() => {
    window.scrollTo(0, 0)
  }, [view.kind])

  // an agent is calling: show the incoming screen unless we're already on a call
  useEffect(() => {
    const ring = state?.ringing
    const v = viewRef.current
    if (ring && v.kind === 'home') setView({ kind: 'incoming', ring })
    if (!ring && v.kind === 'incoming') setView({ kind: 'home' })
  }, [state?.ringing])

  // opened from a notification tap
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.data?.type === 'open') refresh()
    }
    navigator.serviceWorker?.addEventListener('message', onMsg)
    if (new URLSearchParams(location.search).has('incoming')) history.replaceState(null, '', '/')
    return () => navigator.serviceWorker?.removeEventListener('message', onMsg)
  }, [refresh])

  const agents = useMemo(() => {
    const live = state?.agents ?? []
    return CATALOG.map((c) => {
      const a = live.find((x) => x.id === c.id)
      return { ...c, name: a?.name ?? c.name, connected: !!a?.connected }
    }).concat(live.filter((a) => !CATALOG.some((c) => c.id === a.id)).map((a) => ({ ...a, channel: 'iMessage' })))
  }, [state?.agents])

  if (signedIn === null) return <Backdrop />
  if (!signedIn) return <SignIn onDone={() => setSignedIn(true)} />

  const nameOf = (id: string) => agents.find((a) => a.id === id)?.name ?? id

  return (
    <>
      {view.kind === 'home' && (
        <Home
          state={state}
          agents={agents}
          onCall={(agent) => setView({ kind: 'call', agent })}
          say={say}
        />
      )}
      {view.kind === 'incoming' && (
        <Incoming
          ring={view.ring}
          name={nameOf(view.ring.agent)}
          onAnswer={() => setView({ kind: 'call', agent: view.ring.agent, incomingId: view.ring.id })}
          onDecline={async () => {
            setView({ kind: 'home' })
            await api('POST', `/api/incoming/${view.ring.id}/decline`).catch(() => {})
            refresh()
          }}
        />
      )}
      {view.kind === 'call' && (
        <Call
          agent={view.agent}
          name={nameOf(view.agent)}
          incomingId={view.incomingId}
          onDone={(err) => {
            if (err) say(err)
            setView({ kind: 'home' })
            refresh()
          }}
        />
      )}
      {toast && <div className="toast glass enter">{toast}</div>}
    </>
  )
}

// ---- sign in ----------------------------------------------------------------------------

function SignIn({ onDone }: { onDone: () => void }) {
  const [code, setCode] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setErr('')
    try {
      await api('POST', '/api/login', { code })
      onDone()
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Backdrop />
      <main className="screen signin stagger">
        <div>
          <Character agent="instinct" mood="idle" size={140} />
        </div>
        <div>
          <h1 className="huge">Call your
            <br />
            agents.</h1>
          <p className="sub" style={{ marginTop: 12 }}>
            Talk to the AI agents you text, out loud. Enter your access code to start.
          </p>
        </div>
        <form className="glass" onSubmit={submit}>
          <input
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="Access code"
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="current-password"
            type="password"
            aria-label="Access code"
          />
          <p className="err" role="alert">{err}</p>
          <button className="cta" disabled={busy || !code.trim()}>
            {busy ? 'Checking…' : 'Continue'}
          </button>
        </form>
      </main>
    </>
  )
}

// ---- home ------------------------------------------------------------------------------------

type AgentView = { id: string; name: string; channel: string; connected: boolean }

function Home({ state, agents, onCall, say }: { state: AppState | null; agents: AgentView[]; onCall: (agent: string) => void; say: (m: string) => void }) {
  const [selected, setSelected] = useState('instinct')
  const [pushOn, setPushOn] = useState<boolean | null>(null)
  const [dismissedTeach, setDismissedTeach] = useState('')
  const agent = agents.find((a) => a.id === selected) ?? agents[0]
  const online = !!state?.bridge_online
  const ready = online && agent.connected
  const hue = lookFor(agent.id).hue

  useEffect(() => {
    pushEnabled().then(setPushOn)
  }, [])

  const lastCall = state?.calls.find((c) => c.agent === agent.id && (c.status === 'ended' || c.status === 'connected'))
  const recent = (state?.calls ?? []).filter((c) => c.status !== 'connecting').slice(0, 6)

  const taught = !!state?.taught?.[agent.id]
  const teach = state?.teaching?.[agent.id]
  const startTeach = async () => {
    try {
      await api('POST', `/api/agents/${agent.id}/teach`)
    } catch (e) {
      say((e as Error).message)
    }
  }

  const turnOnPush = async () => {
    try {
      await enablePush(state!.push_key)
      setPushOn(true)
      await api('POST', '/api/push/test')
      say('Notifications are on.')
    } catch (e) {
      say((e as Error).message)
    }
  }

  return (
    <>
      <Backdrop hue={hue} />
      <main className="screen stagger">
        <div className="topbar">
          <span className={`chip glass`}>
            <span className={`dot ${online ? 'on' : ''}`} />
            {state === null ? 'Connecting…' : online ? 'Mac bridge online' : 'Mac bridge offline'}
          </span>
          <button
            className="icon-btn glass"
            aria-label="Notifications"
            onClick={() => (pushOn ? say('Call notifications are on.') : turnOnPush())}
            style={{ color: pushOn ? 'var(--cream)' : undefined }}
          >
            <Bell size={20} />
          </button>
        </div>

        <h1 className="title">
          Who do you
          <br />
          want to call?
        </h1>

        <div className="bubbles" role="listbox" aria-label="Agents">
          {agents.map((a) => {
            const l = lookFor(a.id)
            return (
              <button
                key={a.id}
                role="option"
                aria-selected={a.id === agent.id}
                className={`bubble glass ${a.id === agent.id ? 'selected' : ''} ${a.connected ? '' : 'off'}`}
                onClick={() => setSelected(a.id)}
                style={{ background: `radial-gradient(circle at 50% 30%, ${l.hue}55, transparent 70%), var(--glass)` }}
              >
                <span className="bubble-face" style={{ transform: 'translateY(-6px)' }}>
                  <Character agent={a.id} mood={a.connected ? 'idle' : 'off'} size={58} />
                </span>
                <span className="bubble-label">{a.name}</span>
              </button>
            )
          })}
        </div>

        <section className="agent-card glass" key={agent.id}>
          <div className="meta">
            <span className="pill-tag">
              <Message size={14} /> {agent.channel}
            </span>
            <span className="pill-tag">
              <span className={`dot ${ready ? 'on' : ''}`} />
              {!agent.connected ? 'Not connected' : online ? 'Ready' : 'Mac offline'}
            </span>
          </div>
          <div className="portrait">
            <Character agent={agent.id} mood={agent.connected ? 'idle' : 'off'} size={210} />
          </div>
          <h2 className="name">{agent.name}</h2>
          <div className="rule" />
          <div className="line">
            {agent.connected ? (
              <>
                <small>{lastCall ? 'Last call' : 'How it works'}</small>
                {lastCall
                  ? `${ago(lastCall.created_at)}${duration(lastCall.connected_at, lastCall.ended_at) ? ' · ' + duration(lastCall.connected_at, lastCall.ended_at) : ''}`
                  : `Answers in its own voice. Give it a few seconds to think.`}
              </>
            ) : (
              <>
                <small>Coming soon</small>
                Connect {agent.name} on your Mac to call it here.
              </>
            )}
          </div>
        </section>

        <div className="action-bar glass">
          <span className="side" aria-hidden>
            <Waves size={22} />
          </span>
          <button className="cta" disabled={!ready} onClick={() => onCall(agent.id)}>
            <Phone size={20} /> Call {agent.name}
          </button>
          <span className="side" aria-hidden>
            <Mic size={22} />
          </span>
        </div>

        {online && agent.connected && teach?.state === 'waiting' && (
          <div className="notice glass enter">
            <Message size={22} />
            <p>
              <b>Sent {agent.name} the call rules.</b> Waiting for its reply
              <span className="thinking-dots"><i /><i /><i /></span>
            </p>
          </div>
        )}
        {agent.connected && teach?.state === 'done' && dismissedTeach !== teach.at && (
          <div className="notice glass enter">
            <Message size={22} />
            <p>
              <b>{agent.name} {teach.voice ? 'said' : 'replied'}:</b> “{teach.text}”
            </p>
            <button className="small" onClick={() => setDismissedTeach(teach.at)}>
              Nice
            </button>
          </div>
        )}
        {online && agent.connected && teach?.state === 'error' && (
          <div className="notice glass enter">
            <Message size={22} />
            <p>
              <b>No answer yet.</b> {teach.error}
            </p>
            <button className="small" onClick={startTeach}>
              Retry
            </button>
          </div>
        )}
        {online && agent.connected && !taught && !teach && (
          <div className="notice glass">
            <Message size={22} />
            <p>
              <b>Teach {agent.name} how calls work.</b> One message so it knows when you're on a call and answers by voice.
            </p>
            <button className="small" onClick={startTeach}>
              Teach
            </button>
          </div>
        )}
        {!online && state !== null && (
          <div className="notice glass">
            <p>
              <b>Your Mac is offline.</b> Start the bridge on your Mac to make and get calls.
            </p>
          </div>
        )}
        {isIOS() && !isStandalone() && (
          <div className="notice glass">
            <Share size={22} />
            <p>
              <b>Add to Home Screen</b> so agents can call you. Tap Share, then “Add to Home Screen”.
            </p>
          </div>
        )}
        {(isStandalone() || !isIOS()) && pushSupported() && pushOn === false && (
          <div className="notice glass">
            <Bell size={22} />
            <p>
              <b>Let agents call you.</b> Get a notification when {agent.name} rings.
            </p>
            <button className="small" onClick={turnOnPush}>
              Turn on
            </button>
          </div>
        )}

        <p className="section-label">Recent</p>
        <div className="history glass">
          {recent.length === 0 && <p className="empty">No calls yet. Your first one is a tap away.</p>}
          {recent.map((c) => {
            const missed = c.status === 'missed' || c.status === 'declined' || c.status === 'failed'
            const name = agents.find((a) => a.id === c.agent)?.name ?? c.agent
            const label =
              c.status === 'missed' ? 'Missed call' : c.status === 'declined' ? 'Declined' : c.status === 'failed' ? "Didn't connect" : c.status === 'ringing' ? 'Ringing…' : c.direction === 'incoming' ? 'Called you' : 'You called'
            return (
              <div key={c.id} className={`history-row ${missed ? 'missed' : ''}`}>
                <span className="glyph">{c.direction === 'incoming' ? <ArrowIn size={18} /> : <ArrowOut size={18} />}</span>
                <span className="what">
                  <span>{name}</span>
                  <small>
                    {label}
                    {c.preview ? ` · ${c.preview}` : ''}
                  </small>
                </span>
                <span className="when">
                  {duration(c.connected_at, c.ended_at) || ago(c.created_at)}
                </span>
              </div>
            )
          })}
        </div>
      </main>
    </>
  )
}

// ---- incoming -----------------------------------------------------------------------------

function Incoming({ ring, name, onAnswer, onDecline }: { ring: Ringing; name: string; onAnswer: () => void; onDecline: () => void }) {
  useEffect(() => {
    const tone = new Ringtone()
    tone.start()
    navigator.vibrate?.([400, 300, 400, 300, 400])
    return () => tone.stop()
  }, [])
  const hue = lookFor(ring.agent).hue
  return (
    <>
      <Backdrop hue={hue} />
      <main className="screen call-screen enter" style={{ '--agent-hue': hue } as CSSProperties}>
        <div className="call-head">
          <h1 className="huge">{name}</h1>
          <p className="status">calling you…</p>
        </div>
        <div className="call-portrait glass ringing">
          <div className="halo" />
          <div className="figure">
            <Character agent={ring.agent} mood="ringing" size={200} />
          </div>
          {ring.preview && (
            <div className="caption glass">
              <small>{name} says</small>
              <span className="caption-text">{ring.preview}</span>
            </div>
          )}
        </div>
        <div className="incoming-controls">
          <div className="ctl end">
            <button className="round" aria-label="Decline" onClick={onDecline}>
              <PhoneDown size={32} />
            </button>
            Decline
          </div>
          <div className="ctl answer">
            <button className="round" aria-label="Answer" onClick={onAnswer}>
              <Phone size={32} />
            </button>
            Answer
          </div>
        </div>
      </main>
    </>
  )
}

// ---- in a call ---------------------------------------------------------------------------------

const MOOD: Record<CallPhase, Mood> = {
  connecting: 'idle',
  ringing: 'ringing',
  listening: 'listening',
  thinking: 'thinking',
  speaking: 'speaking',
  ended: 'idle',
  failed: 'off',
}

function Call({ agent, name, incomingId, onDone }: { agent: string; name: string; incomingId?: string; onDone: (err?: string) => void }) {
  const [phase, setPhase] = useState<CallPhase>('connecting')
  const [line, setLine] = useState<Line | null>(null)
  const [muted, setMuted] = useState(false)
  const [captions, setCaptions] = useState(true)
  const [heard, setHeard] = useState(false)
  const [startedAt, setStartedAt] = useState<number | null>(null)
  const [now, setNow] = useState(Date.now())
  const session = useRef<CallSession | null>(null)
  const doneRef = useRef(onDone)
  doneRef.current = onDone

  useEffect(() => {
    let errMsg: string | undefined
    const s = new CallSession({
      onPhase: (p) => {
        setPhase(p)
        if (p !== 'thinking') setHeard(false)
        if (p === 'listening' || p === 'speaking' || p === 'thinking') setStartedAt((t) => t ?? Date.now())
        if (p === 'ended') window.setTimeout(() => doneRef.current(errMsg), 1100)
      },
      onLine: setLine,
      onError: (m) => (errMsg = m),
      onHeard: () => setHeard(true),
    })
    session.current = s
    s.start(agent, incomingId).catch((e) => {
      errMsg = (e as Error).message
      s.hangup()
    })
    return () => s.hangup()
  }, [agent, incomingId])

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(t)
  }, [])

  const secs = startedAt ? Math.floor((now - startedAt) / 1000) : 0
  const clock = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`
  const status =
    phase === 'connecting' ? 'connecting…' : phase === 'ringing' ? 'ringing…' : phase === 'ended' ? `call ended${startedAt ? ' · ' + clock : ''}` : clock
  const hue = lookFor(agent).hue

  return (
    <>
      <Backdrop hue={hue} />
      <main className="screen call-screen enter" style={{ '--agent-hue': hue } as CSSProperties}>
        <div className="call-head">
          <h1 className="huge">{name}</h1>
          <p className="status">{status}</p>
        </div>

        <div className={`call-portrait glass ${phase}`}>
          <div className="halo" />
          <div className="figure">
            <Character agent={agent} mood={MOOD[phase]} size={200} />
          </div>
          {captions && (phase === 'thinking' || line) && (
            <div className="caption glass" aria-live="polite">
              {phase === 'thinking' ? (
                <>
                  <small>{name}</small>
                  {heard ? 'heard you 👀 thinking' : 'thinking'}
                  <span className="thinking-dots"><i /><i /><i /></span>
                </>
              ) : line ? (
                <>
                  <small>{line.who === 'you' ? 'You' : name}</small>
                  <span className="caption-text">{line.text}</span>
                </>
              ) : null}
            </div>
          )}
        </div>

        <div className="controls">
          <div className={`ctl ${muted ? 'active' : ''}`}>
            <button
              className="round glass"
              aria-label={muted ? 'Unmute' : 'Mute'}
              onClick={() => {
                session.current?.setMuted(!muted)
                setMuted(!muted)
              }}
            >
              <MicOff size={28} />
            </button>
            mute
          </div>
          <div className="ctl end">
            <button className="round" aria-label="End call" onClick={() => session.current?.hangup()}>
              <PhoneDown size={32} />
            </button>
            end
          </div>
          <div className={`ctl ${captions ? 'active' : ''}`}>
            <button className="round glass" aria-label="Captions" onClick={() => setCaptions(!captions)}>
              <Message size={26} />
            </button>
            captions
          </div>
        </div>
      </main>
    </>
  )
}
