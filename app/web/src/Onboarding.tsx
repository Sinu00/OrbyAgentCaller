import { useEffect, useState } from 'react'
import { Character } from './components/Character'
import { ArrowRight, Bell, Bolt, Share, Waves } from './components/Icons'
import { api, enablePush, isIOS, isStandalone, pushEnabled, pushSupported, type Me } from './lib'
import { AGENTS, Backdrop, CheckRow, CopyBox, Dots, Guide } from './ui'

// First-run experience. Signed out: welcome → (install on iPhone) → Google.
// Signed in: pick your agent → connect your Mac → let it call you → ready.

type Step = 'welcome' | 'install' | 'signin' | 'agent' | 'mac' | 'notify' | 'ready'
const ORDER: Step[] = ['welcome', 'signin', 'agent', 'mac', 'notify', 'ready']

function Progress({ step }: { step: Step }) {
  const at = ORDER.indexOf(step === 'install' ? 'welcome' : step)
  return (
    <div className="progress" aria-hidden>
      {ORDER.map((s, i) => (
        <i key={s} className={i < at ? 'done' : i === at ? 'on' : ''} />
      ))}
    </div>
  )
}

export function Onboarding({ me, refresh, onFinish, say, startAt, skipWelcome }: {
  me: Me
  refresh: () => void
  onFinish: (callNow: boolean) => void
  say: (m: string) => void
  startAt?: 'agent' | 'mac'
  skipWelcome?: boolean // the landing page already said hello
}) {
  const [step, setStep] = useState<Step>(() => {
    if (!me.signed_in) return skipWelcome ? (isIOS() && !isStandalone() ? 'install' : 'signin') : 'welcome'
    if (startAt) return startAt
    if (!me.agent) return 'agent'
    if (!(me.relay?.connected && me.relay.messages_access && me.relay.chat_found)) return 'mac'
    return 'notify'
  })
  useEffect(() => { window.scrollTo(0, 0) }, [step])

  const signinError = new URLSearchParams(location.search).get('signin_error')

  return (
    <>
      <Backdrop hue={step === 'welcome' ? '#e98a4c' : undefined} />
      <main className="screen onb" key={step}>
        {step !== 'welcome' && <Progress step={step} />}
        {step === 'welcome' && <Welcome next={() => setStep(isIOS() && !isStandalone() ? 'install' : 'signin')} />}
        {step === 'install' && <Install next={() => setStep('signin')} />}
        {step === 'signin' && <SignIn error={signinError} />}
        {step === 'agent' && <PickAgent me={me} next={() => { refresh(); setStep('mac') }} say={say} />}
        {step === 'mac' && <ConnectMac me={me} back={() => setStep('agent')} next={() => setStep('notify')} />}
        {step === 'notify' && <Notify me={me} next={() => setStep('ready')} say={say} />}
        {step === 'ready' && <Ready me={me} refresh={refresh} onFinish={onFinish} />}
      </main>
    </>
  )
}

// ---- welcome --------------------------------------------------------------------------------

function Welcome({ next }: { next: () => void }) {
  return (
    <div className="onb-body welcome stagger">
      <div className="hero-orbs">
        <span className="orb-a"><Character agent="dots" mood="idle" size={86} /></span>
        <span className="orb-main"><Character agent="instinct" mood="speaking" size={210} /></span>
        <span className="orb-b"><Character agent="muse" mood="thinking" size={74} /></span>
      </div>
      <div>
        <h1 className="huge">Call the AI agents you text.</h1>
        <p className="sub lead">
          Instinct, Dots and friends live in your messages. Now you can talk to them out loud, and they can ring you back.
        </p>
      </div>
      <ul className="bullets glass">
        <li><Waves size={20} /> <span><b>Talk, don't type.</b> They answer in their own voice.</span></li>
        <li><Bell size={20} /> <span><b>They can call you.</b> Reminders ring like a call.</span></li>
        <li><Bolt size={20} /> <span><b>Any language.</b> English, Malayalam, a mix.</span></li>
      </ul>
      <button className="cta big" onClick={next}>
        Get started <ArrowRight size={20} />
      </button>
      <p className="tiny center">Free and open source · Needs a Mac with Messages</p>
    </div>
  )
}

// ---- iPhone: install to the home screen first (it keeps its own sign-in) ------------------------

function Install({ next }: { next: () => void }) {
  return (
    <div className="onb-body stagger">
      <div>
        <h1 className="title">Put it on your Home Screen</h1>
        <p className="sub lead">So your agent can ring you like a real call, Orby needs to live on your Home Screen. It takes ten seconds.</p>
      </div>
      <ol className="steps glass">
        <li><span className="num">1</span><span>Tap <b>Share</b> <Share size={18} /> at the bottom of Safari</span></li>
        <li><span className="num">2</span><span>Scroll and tap <b>Add to Home Screen</b></span></li>
        <li><span className="num">3</span><span>Open <b>Orby</b> from your Home Screen and continue there</span></li>
      </ol>
      <button className="link-btn" onClick={next}>
        Continue in the browser instead
      </button>
    </div>
  )
}

// ---- sign in ---------------------------------------------------------------------------------

function SignIn({ error }: { error: string | null }) {
  return (
    <div className="onb-body stagger centered">
      <Guide mood="listening" size={200} say={<>Hi, I'm <b>Orby</b>! Sign in so I remember you. Two minutes and you can call.</>} />
      <div>
        <h1 className="title">First, your account</h1>
        <p className="sub lead">We only see your name and email.</p>
      </div>
      {error && <p className="err">Sign-in didn't finish: {error}</p>}
      <a className="cta big google" href="/auth/google">
        <GoogleG /> Continue with Google
      </a>
    </div>
  )
}

function GoogleG() {
  return (
    <svg width="20" height="20" viewBox="0 0 48 48" aria-hidden>
      <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.7 13.2l7.9 6.2C12.5 13.6 17.8 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.1 24.6c0-1.6-.1-3.1-.4-4.6H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.4 5.7c4.3-4 6.9-9.9 6.9-17z" />
      <path fill="#FBBC05" d="M10.6 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.2C1 16.6 0 20.2 0 24s1 7.4 2.7 10.8l7.9-6.2z" />
      <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.4-5.7c-2.1 1.4-4.8 2.3-8.5 2.3-6.2 0-11.5-4.1-13.4-9.9l-7.9 6.2C6.6 42.6 14.6 48 24 48z" />
    </svg>
  )
}

// ---- pick your agent ---------------------------------------------------------------------------

function PickAgent({ me, next, say }: { me: Me; next: () => void; say: (m: string) => void }) {
  const [kind, setKind] = useState(me.agent?.kind ?? 'instinct')
  const [handle, setHandle] = useState(me.agent?.handle ?? '')
  const [name, setName] = useState(me.agent?.kind === 'other' ? me.agent.name : '')
  const [busy, setBusy] = useState(false)
  const chosen = AGENTS.find((a) => a.kind === kind)!
  const display = kind === 'other' ? name || 'your agent' : chosen.name

  const save = async () => {
    setBusy(true)
    try {
      await api('PUT', '/api/agent', { kind, handle, name: kind === 'other' ? name : '' })
      next()
    } catch (e) {
      say((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="onb-body stagger">
      <Guide agent={kind === 'other' ? 'other' : kind} mood="listening" size={120} say="Who do you text the most? Pick them and I'll put the call through." />
      <div>
        <h1 className="title">Who do you want to call?</h1>
        <p className="sub lead">Pick the agent you already text. You can change it later.</p>
      </div>
      <div className="choices">
        {AGENTS.map((a) => (
          <button
            key={a.kind}
            className={`choice glass ${kind === a.kind ? 'selected' : ''}`}
            disabled={!a.ready}
            onClick={() => setKind(a.kind)}
          >
            <Character agent={a.kind} mood={a.ready ? (kind === a.kind ? 'listening' : 'idle') : 'off'} size={52} />
            <span>
              <b>{a.name}</b>
              <small>{a.blurb}</small>
            </span>
          </button>
        ))}
      </div>
      <div className="field-group glass">
        {kind === 'other' && (
          <label>
            Its name
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Poke" maxLength={40} />
          </label>
        )}
        <label>
          The number or email {display} texts you from
          <input
            className="input"
            value={handle}
            onChange={(e) => setHandle(e.target.value)}
            placeholder="+1 650 555 0123"
            inputMode="tel"
            autoComplete="off"
          />
        </label>
        <p className="hint">Find it in Messages on your Mac: open the chat with {display} and tap its name at the top.</p>
      </div>
      <button className="cta big" disabled={busy || handle.trim().length < 6} onClick={save}>
        {busy ? 'Saving…' : 'Continue'} <ArrowRight size={20} />
      </button>
    </div>
  )
}

// ---- connect your Mac ------------------------------------------------------------------------------

function ConnectMac({ me, back, next }: { me: Me; back: () => void; next: () => void }) {
  const [cmd, setCmd] = useState('')
  const r = me.relay
  const agent = me.agent?.name ?? 'your agent'
  const online = !!r?.connected
  const access = online && r.messages_access
  const chat = access && r.chat_found
  const allGood = online && access && chat

  useEffect(() => {
    if (online) return
    const get = () => api<{ command: string }>('POST', '/api/relay/code').then((c) => setCmd(c.command)).catch(() => {})
    get()
    const t = window.setInterval(get, 14 * 60 * 1000) // codes last 15 minutes
    return () => clearInterval(t)
  }, [online])

  return (
    <div className="onb-body stagger">
      <Guide mood={allGood ? 'speaking' : online ? 'thinking' : 'listening'} size={130} say={allGood ? <>Got it! I can reach {agent} now.</> : <>The clever bit: your Mac passes my calls to {agent}. One paste and you're done.</>} />
      <div>
        <h1 className="title">Connect your Mac</h1>
        <p className="sub lead">
          {agent} lives in Messages on your Mac. A tiny relay passes your calls to it and its replies back. It does nothing else, and you can remove it any time.
        </p>
      </div>
      {!online && (
        <div className="glass panel">
          <p className="panel-label">On your Mac, open <b>Terminal</b> and paste:</p>
          {cmd ? <CopyBox text={cmd} /> : <p className="hint">Getting your install command<Dots /></p>}
          <p className="hint">
            <b>On your iPhone?</b> Tap Copy here, then paste on your Mac. Apple's Universal Clipboard moves it across when both are signed in to the same Apple ID.
          </p>
        </div>
      )}
      <div className="checklist glass">
        <CheckRow
          state={online ? 'done' : 'wait'}
          title={online ? `Relay connected${r?.hostname ? ` on ${r.hostname}` : ''}` : 'Waiting for your Mac'}
          detail={online ? undefined : 'This turns green as soon as the command finishes.'}
        />
        <CheckRow
          state={!online ? 'todo' : access ? 'done' : 'warn'}
          title="Messages access"
          detail={
            online && !access ? (
              <>
                Give the relay <b>Full Disk Access</b>: System Settings → Privacy & Security → Full Disk Access → + → choose <code>~/.agent-call/agent-call-relay</code>. The setup opens that screen for you.
              </>
            ) : undefined
          }
        />
        <CheckRow
          state={!access ? 'todo' : chat ? 'done' : 'warn'}
          title={chat ? `Found your chat with ${agent} (${r?.message_count} messages)` : `Your chat with ${agent}`}
          detail={
            access && !chat ? (
              <>
                No chat with {me.agent?.handle} on this Mac yet.{' '}
                <button className="link-inline" onClick={back}>Check the number</button>
              </>
            ) : undefined
          }
        />
      </div>
      <button className="cta big" disabled={!allGood} onClick={next}>
        {allGood ? 'Continue' : 'Waiting for your Mac'} {allGood ? <ArrowRight size={20} /> : <Dots />}
      </button>
      {!allGood && (
        <button className="link-btn" onClick={next}>
          I'll do this later
        </button>
      )}
    </div>
  )
}

// ---- let your agent call you -------------------------------------------------------------------------

function Notify({ me, next, say }: { me: Me; next: () => void; say: (m: string) => void }) {
  const [on, setOn] = useState<boolean | null>(null)
  const agent = me.agent?.name ?? 'your agent'
  const canInstall = isIOS() && !isStandalone()
  useEffect(() => {
    pushEnabled().then(setOn)
  }, [])
  const enable = async () => {
    try {
      await enablePush(me.push_key!)
      await api('POST', '/api/push/test')
      setOn(true)
    } catch (e) {
      say((e as Error).message)
    }
  }
  return (
    <div className="onb-body stagger">
      <Guide agent={me.agent?.kind ?? 'instinct'} mood="ringing" size={170} say={<>Want {agent} to ring you? I'll show <b>“📞 {agent} is calling”</b> right here.</>} />
      <div>
        <h1 className="title">Let {agent} call you</h1>
        <p className="sub lead">
          When {agent} reaches out (a reminder, something urgent), your phone shows <b>“📞 {agent} is calling”</b>. Tap it and you're talking.
        </p>
      </div>
      {canInstall ? (
        <div className="glass panel">
          <p className="hint">
            On iPhone this needs Orby on your Home Screen: tap <b>Share</b> <Share size={16} />, then <b>Add to Home Screen</b>, and open it from there.
          </p>
        </div>
      ) : !pushSupported() ? (
        <div className="glass panel"><p className="hint">This browser can't show call notifications. Calls from your side still work.</p></div>
      ) : on ? (
        <div className="checklist glass"><CheckRow state="done" title="Calls will reach this phone" detail="We sent you a test notification." /></div>
      ) : (
        <button className="cta big" onClick={enable}>
          <Bell size={20} /> Allow calls on this phone
        </button>
      )}
      <button className={on ? 'cta big' : 'link-btn'} onClick={next}>
        {on ? 'Continue' : 'Not now'} {on && <ArrowRight size={20} />}
      </button>
    </div>
  )
}

// ---- ready -----------------------------------------------------------------------------------------------

function Ready({ me, refresh, onFinish }: { me: Me; refresh: () => void; onFinish: (callNow: boolean) => void }) {
  const [mode, setMode] = useState(me.user?.mode ?? 'natural')
  const agent = me.agent?.name ?? 'your agent'
  const ready = !!(me.relay?.connected && me.relay.messages_access && me.relay.chat_found)
  const finish = async (callNow: boolean) => {
    await api('PUT', '/api/settings', { mode, onboarded: true }).catch(() => {})
    refresh()
    onFinish(callNow && ready)
  }
  return (
    <div className="onb-body stagger">
      <Guide agent={me.agent?.kind ?? 'instinct'} mood="speaking" size={130} say={<>All set! One last thing: how should calls with {agent} feel?</>} />
      <div>
        <h1 className="title">How should calls feel?</h1>
        <p className="sub lead">You can switch any time, even between calls.</p>
      </div>
      <div className="choices">
        <button className={`choice glass ${mode === 'natural' ? 'selected' : ''}`} onClick={() => setMode('natural')}>
          <span className="mode-ico"><Waves size={22} /></span>
          <span>
            <b>Natural</b>
            <small>{agent} hears your voice and answers in its own. Any language. About 15–25 s per reply.</small>
          </span>
        </button>
        <button
          className={`choice glass ${mode === 'fast' ? 'selected' : ''}`}
          onClick={() => setMode('fast')}
          disabled={!me.fast_ready}
        >
          <span className="mode-ico"><Bolt size={22} /></span>
          <span>
            <b>Fast</b>
            <small>Your words go as text and your phone reads the reply aloud. About twice as quick. English.</small>
          </span>
        </button>
      </div>
      <div className="glass panel">
        <p className="hint">
          <b>Your first call teaches {agent} how calls work.</b> Its opening message explains the rules once; after that every call starts with a short hello.
        </p>
      </div>
      <button className="cta big" onClick={() => finish(true)} disabled={!ready}>
        {ready ? `Call ${agent}` : 'Connect your Mac to call'} <ArrowRight size={20} />
      </button>
      <button className="link-btn" onClick={() => finish(false)}>
        Go to the home screen
      </button>
    </div>
  )
}
