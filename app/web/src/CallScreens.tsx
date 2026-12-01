import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { Character, lookFor, type Mood } from './components/Character'
import { Bolt, Message, MicOff, Phone, PhoneDown, Waves } from './components/Icons'
import { CallClient, ringtone, type CallPhase, type Line, type Ringing } from './lib'
import { Backdrop, Dots } from './ui'

const MOOD: Record<CallPhase, Mood> = {
  connecting: 'idle',
  ringing: 'ringing',
  listening: 'listening',
  thinking: 'thinking',
  speaking: 'speaking',
  ended: 'idle',
}

export function Call({ kind, name, incomingId, audio, onDone }: {
  kind: string
  name: string
  incomingId?: string
  audio: HTMLAudioElement
  onDone: (err?: string) => void
}) {
  const [phase, setPhase] = useState<CallPhase>('connecting')
  const [line, setLine] = useState<Line | null>(null)
  const [heard, setHeard] = useState(false)
  const [talking, setTalking] = useState(false)
  const [muted, setMuted] = useState(false)
  const [captions, setCaptions] = useState(true)
  const [notice, setNotice] = useState('')
  const [mode, setMode] = useState<'natural' | 'fast'>('natural')
  const [startedAt, setStartedAt] = useState<number | null>(null)
  const [now, setNow] = useState(Date.now())
  const client = useRef<CallClient | null>(null)
  const doneRef = useRef(onDone)
  doneRef.current = onDone

  useEffect(() => {
    const c = new CallClient(
      {
        onPhase: (p) => {
          setPhase(p)
          if (p !== 'thinking') setHeard(false)
          if (p === 'listening' || p === 'speaking' || p === 'thinking') setStartedAt((t) => t ?? Date.now())
          if (c.mode) setMode(c.mode)
        },
        onLine: setLine,
        onHeard: () => setHeard(true),
        onUserSpeaking: setTalking,
        onNotice: (m) => {
          setNotice(m)
          window.setTimeout(() => setNotice((n) => (n === m ? '' : n)), 5000)
        },
        onEnded: (err) => window.setTimeout(() => doneRef.current(err), err ? 0 : 1100),
      },
      audio,
    )
    client.current = c
    c.start(incomingId)
    return () => c.hangup()
  }, [incomingId, audio])

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(t)
  }, [])

  const secs = startedAt ? Math.floor((now - startedAt) / 1000) : 0
  const clock = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`
  const status =
    phase === 'connecting' ? 'connecting…' : phase === 'ringing' ? 'ringing…' : phase === 'ended' ? `call ended${startedAt ? ' · ' + clock : ''}` : clock
  const hue = lookFor(kind).hue
  const mood: Mood = talking ? 'listening' : MOOD[phase]

  let caption: React.ReactNode = null
  if (talking) caption = (<><small>You</small><span className="caption-text">talking<Dots /></span></>)
  else if (phase === 'thinking') caption = (<><small>{name}</small>{heard ? 'heard you · thinking' : 'thinking'}<Dots /></>)
  else if (line) caption = (<><small>{line.who === 'you' ? 'You' : name}</small><span className="caption-text">{line.text}</span></>)

  return (
    <>
      <Backdrop hue={hue} />
      <main className="screen call-screen enter fit" style={{ '--agent-hue': hue } as CSSProperties}>
        <div className="call-head">
          <span className="mode-pill glass">{mode === 'fast' ? <><Bolt size={13} /> Fast</> : <><Waves size={13} /> Natural</>}</span>
          <h1 className="huge">{name}</h1>
          <p className="status">{status}</p>
        </div>

        <div className={`call-portrait glass ${phase} ${talking ? 'talking' : ''}`}>
          <div className="halo" />
          <div className="figure">
            <Character agent={kind} mood={mood} size={200} />
          </div>
          {captions && caption && (
            <div className="caption glass" aria-live="polite">
              {caption}
            </div>
          )}
        </div>

        {notice && <p className="call-notice glass">{notice}</p>}

        <div className="controls">
          <div className={`ctl ${muted ? 'active' : ''}`}>
            <button
              className="round glass"
              aria-label={muted ? 'Unmute' : 'Mute'}
              onClick={() => {
                client.current?.setMuted(!muted)
                setMuted(!muted)
              }}
            >
              <MicOff size={28} />
            </button>
            mute
          </div>
          <div className="ctl end">
            <button className="round" aria-label="End call" onClick={() => client.current?.hangup()}>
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

export function Incoming({ ring, kind, onAnswer, onDecline }: { ring: Ringing; kind: string; onAnswer: () => void; onDecline: () => void }) {
  useEffect(() => {
    const tone = ringtone()
    try {
      tone.start()
    } catch {
      /* no sound before a tap; the screen still rings */
    }
    navigator.vibrate?.([400, 300, 400, 300, 400])
    return () => tone.stop()
  }, [])
  const hue = lookFor(kind).hue
  return (
    <>
      <Backdrop hue={hue} />
      <main className="screen call-screen enter fit" style={{ '--agent-hue': hue } as CSSProperties}>
        <div className="call-head">
          <h1 className="huge">{ring.name}</h1>
          <p className="status">calling you…</p>
        </div>
        <div className="call-portrait glass ringing">
          <div className="halo" />
          <div className="figure">
            <Character agent={kind} mood="ringing" size={200} />
          </div>
          {ring.preview && (
            <div className="caption glass">
              <small>{ring.name} says</small>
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
