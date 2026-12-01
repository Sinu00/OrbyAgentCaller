import { useEffect, useState } from 'react'
import { Character } from './components/Character'
import { ArrowRight, Bell, Bolt, Check, Copy, Share, Waves } from './components/Icons'
import { api, enablePush, isIOS, isStandalone, pushEnabled, pushSupported, type Me } from './lib'
import { AGENTS, Backdrop, CheckRow, CopyBox, Dots, Guide } from './ui'

// First-run experience: welcome → (install on iPhone) → connect your Mac →
// say hi to your agent (Orby finds it from that message) → let it call you →
// ready. No sign-in needed: you start as a guest and can save it with Google.

type Step = 'welcome' | 'install' | 'starting' | 'mac' | 'agent' | 'notify' | 'ready'
const ORDER: Step[] = ['welcome', 'mac', 'agent', 'notify', 'ready']

// one guest account per phone, even if this runs twice
let starting: Promise<unknown> | null = null
const startGuest = () => (starting ??= api('POST', '/api/guest').catch((e) => { starting = null; throw e }))

function Progress({ step }: { step: Step }) {
  const at = ORDER.indexOf(step === 'install' || step === 'starting' ? 'welcome' : step)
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
  refresh: () => void | Promise<void>
  onFinish: (callNow: boolean) => void
  say: (m: string) => void
  startAt?: 'agent' | 'mac'
  skipWelcome?: boolean // the landing page already said hello
}) {
  const [step, setStep] = useState<Step>(() => {
    if (!me.signed_in) return skipWelcome ? (isIOS() && !isStandalone() ? 'install' : 'starting') : 'welcome'
    if (startAt) return startAt
    const r = me.relay
    if (!(r?.connected && r.messages_access)) return 'mac'
    if (!me.agent || !r.chat_found) return 'agent'
    return 'notify'
  })
  useEffect(() => { window.scrollTo(0, 0) }, [step])

  const [signinError] = useState(() => new URLSearchParams(location.search).get('signin_error'))

  // start as a guest: no sign-in step
  const begin = async () => {
    setStep('starting')
    try {
      await startGuest()
      await refresh()
      setStep('mac')
    } catch (e) {
      say((e as Error).message)
      setStep('welcome')
    }
  }
  useEffect(() => {
    if (step === 'starting' && !me.signed_in) begin()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <>
      <Backdrop hue={step === 'welcome' ? '#e98a4c' : undefined} />
      <main className="screen onb" key={step}>
        {step !== 'welcome' && <Progress step={step} />}
        {step === 'welcome' && <Welcome error={signinError} next={() => (isIOS() && !isStandalone() ? setStep('install') : begin())} />}
        {step === 'install' && <Install next={begin} />}
        {step === 'starting' && (
          <div className="onb-body centered"><Guide mood="thinking" size={200} say="Getting things ready…" /></div>
        )}
        {step === 'mac' && <ConnectMac me={me} next={() => setStep('agent')} />}
        {step === 'agent' && <Introduce me={me} next={() => { refresh(); setStep('notify') }} say={say} />}
        {step === 'notify' && <Notify me={me} next={() => setStep('ready')} say={say} />}
        {step === 'ready' && <Ready me={me} refresh={refresh} onFinish={onFinish} />}
      </main>
    </>
  )
}

// ---- welcome --------------------------------------------------------------------------------

function Welcome({ next, error }: { next: () => void; error: string | null }) {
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
      {error && <p className="err">Sign-in didn't finish: {error}</p>}
      <button className="cta big" onClick={next}>
        Get started <ArrowRight size={20} />
      </button>
      <p className="tiny center">
        Free and open source · Needs a Mac with Messages ·{' '}
        <a className="link-inline" href="/auth/google">Sign in</a>
      </p>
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

// ---- say hi to your agent: Orby finds it from that message --------------------------------------

function Introduce({ me, next, say }: { me: Me; next: () => void; say: (m: string) => void }) {
  const [kind, setKind] = useState(me.agent?.kind ?? 'instinct')
  const [name, setName] = useState(me.agent?.kind === 'other' ? me.agent.name : '')
  const [code, setCode] = useState('')
  const [copied, setCopied] = useState(false)
  const [manual, setManual] = useState(false)
  const [handle, setHandle] = useState('')
  const [busy, setBusy] = useState(false)
  const chosen = AGENTS.find((a) => a.kind === kind)!
  const display = kind === 'other' ? name.trim() || 'your agent' : chosen.name
  const r = me.relay
  const online = !!r?.connected
  const found = !!(me.agent && me.agent.kind === kind && r?.chat_found)

  // ask the Mac to watch for the message (and get the code to put in it)
  useEffect(() => {
    if (found) return
    const t = window.setTimeout(() => {
      api<{ code: string }>('POST', '/api/agent/find', { kind, name: kind === 'other' ? name : '' })
        .then((res) => setCode(res.code))
        .catch((e) => say((e as Error).message))
    }, kind === 'other' ? 500 : 0)
    return () => clearTimeout(t)
  }, [kind, name, found, online, say])

  const message = code
    ? `Hey${kind === 'other' && !name.trim() ? '' : ` ${display}`}! 👋 I'm setting up Orby so we can talk on calls. My setup code: ${code}`
    : ''

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message)
    } catch {
      /* the bubble text is selectable */
    }
    setCopied(true)
    window.setTimeout(() => setCopied(false), 2200)
  }

  const saveManual = async () => {
    setBusy(true)
    try {
      await api('PUT', '/api/agent', { kind, handle, name: kind === 'other' ? name : '' })
    } catch (e) {
      say((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="onb-body stagger">
      <Guide
        agent={kind === 'other' ? 'other' : kind}
        mood={found ? 'speaking' : 'listening'}
        size={120}
        say={found ? <>Found {display}! We're connected.</> : <>Now say hi to {display} for me. Send this in your chat and I'll find it.</>}
      />
      <div>
        <h1 className="title">{found ? `${display} is connected` : `Say hi to ${display}`}</h1>
      </div>

      <div className="agent-pills">
        {AGENTS.filter((a) => a.ready).map((a) => (
          <button key={a.kind} className={`agent-pill glass ${kind === a.kind ? 'on' : ''}`} onClick={() => setKind(a.kind)}>
            <Character agent={a.kind} mood="idle" size={26} /> {a.kind === 'other' ? 'Other' : a.name}
          </button>
        ))}
      </div>
      {kind === 'other' && !found && (
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Its name, e.g. Poke" maxLength={40} />
      )}

      {found ? (
        <div className="checklist glass">
          <CheckRow state="done" title={`Found your chat with ${display}`} detail={`${me.agent!.handle} · ${r!.message_count} messages on your Mac`} />
        </div>
      ) : manual ? (
        <div className="field-group glass">
          <label>
            The number or email {display} texts you from
            <input className="input" value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="+1 650 555 0123" inputMode="tel" autoComplete="off" />
          </label>
          <button className="cta" disabled={busy || handle.trim().length < 6} onClick={saveManual}>
            {busy ? 'Saving…' : 'Save'}
          </button>
          <button className="link-btn" onClick={() => setManual(false)}>Send a message instead</button>
        </div>
      ) : (
        <>
          <div className="intro glass">
            <div className="imsg">{message || <Dots />}</div>
            <div className="intro-actions">
              <button className="cta" onClick={copy} disabled={!message}>
                {copied ? <><Check size={18} /> Copied</> : <><Copy size={18} /> Copy message</>}
              </button>
              <a className="intro-open" href={message ? `sms:&body=${encodeURIComponent(message)}` : undefined}>
                Open Messages
              </a>
            </div>
          </div>
          <div className="checklist glass">
            <CheckRow
              state={online ? 'wait' : 'warn'}
              title={online ? `Waiting for your message to ${display}` : 'Your Mac is offline'}
              detail={online ? 'Send it from your iPhone or your Mac. This turns green by itself.' : 'Orby spots the message through your Mac, so it needs to be on.'}
            />
          </div>
          <button className="link-btn" onClick={() => setManual(true)}>Type {display}'s number instead</button>
        </>
      )}

      <button className="cta big" disabled={!found} onClick={next}>
        {found ? 'Continue' : 'Waiting for your message'} {found ? <ArrowRight size={20} /> : <Dots />}
      </button>
    </div>
  )
}

// ---- connect your Mac ------------------------------------------------------------------------------

function ConnectMac({ me, next }: { me: Me; next: () => void }) {
  const [cmd, setCmd] = useState('')
  const r = me.relay
  const agent = me.agent?.name ?? 'your agent'
  const online = !!r?.connected
  const access = online && r.messages_access
  const allGood = online && access

  useEffect(() => {
    if (online) return
    const get = () => api<{ command: string }>('POST', '/api/relay/code').then((c) => setCmd(c.command)).catch(() => {})
    get()
    const t = window.setInterval(get, 14 * 60 * 1000) // codes last 15 minutes
    return () => clearInterval(t)
  }, [online])

  return (
    <div className="onb-body stagger">
      <Guide mood={allGood ? 'speaking' : online ? 'thinking' : 'listening'} size={130} say={allGood ? <>Your Mac is connected. Nice!</> : <>The clever bit: your Mac passes my calls to {agent}. One paste and you're done.</>} />
      <div>
        <h1 className="title">Connect your Mac</h1>
        <p className="sub lead">
          {me.agent?.name ?? 'Your agent'} lives in Messages on your Mac. A tiny relay passes your calls to it and its replies back. It does nothing else, and you can remove it any time.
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
