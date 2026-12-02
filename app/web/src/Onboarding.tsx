import qrcode from 'qrcode-generator'
import { useEffect, useState, type ReactNode } from 'react'
import { Character, type Mood } from './components/Character'
import { ArrowRight, Bell, Check, Copy, Share } from './components/Icons'
import { api, enablePush, isIOS, isStandalone, pushEnabled, pushSupported, type Me } from './lib'
import { AGENTS, Backdrop, CopyBox, Dots, Guide } from './ui'

// First run, one screen per step, phone taps only:
//   welcome → (iPhone: add to Home Screen) → your Mac (type a 4-letter code on
//   orby.craftit.here/mac) → your agent (found in Messages automatically) →
//   allow calls → done.
// No sign-in: you start as a guest and can save the account with Google later.

type Step = 'welcome' | 'install' | 'starting' | 'mac' | 'agent' | 'notify' | 'done'
const ORDER: Step[] = ['mac', 'agent', 'notify', 'done']

// one guest account per phone, even if this runs twice
let starting: Promise<unknown> | null = null
const startGuest = () => (starting ??= api('POST', '/api/guest').catch((e) => { starting = null; throw e }))

const onDesktop = () => !isIOS() && !/Android/i.test(navigator.userAgent) && !matchMedia('(pointer: coarse)').matches

export function Onboarding({ me, refresh, onFinish, say, startAt, skipWelcome }: {
  me: Me
  refresh: () => void | Promise<void>
  onFinish: (callNow: boolean) => void
  say: (m: string) => void
  startAt?: 'agent' | 'mac'
  skipWelcome?: boolean // the landing page already said hello
}) {
  const [step, setStep] = useState<Step>(() => {
    if (!me.signed_in) return skipWelcome && !onDesktop() ? (isIOS() && !isStandalone() ? 'install' : 'starting') : 'welcome'
    if (startAt) return startAt
    const r = me.relay
    if (!(r?.connected && r.messages_access)) return 'mac'
    if (!me.agent || !r.chat_found) return 'agent'
    return 'notify'
  })
  const [signinError] = useState(() => new URLSearchParams(location.search).get('signin_error'))
  // opened from "+ Add" on the home screen: add another agent and go back
  const [adding] = useState(() => startAt === 'agent' && !!me.user?.onboarded && (me.agents?.length ?? 0) > 0)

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

  const at = ORDER.indexOf(step)
  return (
    <>
      <Backdrop hue={step === 'welcome' ? '#e98a4c' : undefined} />
      <main className="screen onb fit">
        {at >= 0 && (
          <div className="progress" aria-hidden>
            {ORDER.map((s, i) => <i key={s} className={i < at ? 'done' : i === at ? 'on' : ''} />)}
          </div>
        )}
        <div className="ob-step" key={step}>
          {step === 'welcome' && <Welcome error={signinError} next={() => (isIOS() && !isStandalone() ? setStep('install') : begin())} />}
          {step === 'install' && <Install skip={begin} />}
          {step === 'starting' && <Screen guide={<Guide mood="thinking" size={220} say="One sec…" />} />}
          {step === 'mac' && <ConnectMac me={me} next={() => setStep('agent')} />}
          {step === 'agent' && (
            <PickAgent
              me={me}
              say={say}
              adding={adding}
              cancel={() => onFinish(false)}
              next={() => { refresh(); if (adding) onFinish(false); else setStep('notify') }}
            />
          )}
          {step === 'notify' && <Notify me={me} say={say} next={() => setStep('done')} />}
          {step === 'done' && <Done me={me} refresh={refresh} onFinish={onFinish} />}
        </div>
      </main>
    </>
  )
}

// One screen: Orby on top, a short title, then the actions at the bottom.
function Screen({ guide, title, children, actions }: { guide: ReactNode; title?: ReactNode; children?: ReactNode; actions?: ReactNode }) {
  return (
    <>
      <div className="ob-guide">{guide}</div>
      <div className="ob-mid">
        {title && <h1 className="ob-title">{title}</h1>}
        {children}
      </div>
      {actions && <div className="ob-actions">{actions}</div>}
    </>
  )
}

// ---- welcome ------------------------------------------------------------------------------------

function Welcome({ next, error }: { next: () => void; error: string | null }) {
  const [here, setHere] = useState(false)
  if (onDesktop() && !here) return <OpenOnPhone stay={() => setHere(true)} />
  return (
    <Screen
      guide={<Guide mood="speaking" size={230} say={<>Hi, I'm <b>Orby</b>! I let you call the AI agents you text.</>} />}
      title={<>Call the agents<br />you text.</>}
      actions={
        <>
          {error && <p className="err">Sign-in didn't finish: {error}</p>}
          <button className="cta big" onClick={next}>Get started <ArrowRight size={20} /></button>
          <a className="ob-link" href="/auth/google">I already have an account</a>
        </>
      }
    />
  )
}

// On a computer, Orby lives on your phone: scan to start there.
function OpenOnPhone({ stay }: { stay: () => void }) {
  const qr = qrcode(0, 'M')
  qr.addData(`${location.origin}/app?start=1`)
  qr.make()
  return (
    <Screen
      guide={<Guide mood="speaking" size={170} say="I live on your phone. Scan me to start there." />}
      title="Open Orby on your iPhone"
      actions={<button className="ob-link" onClick={stay}>Continue on this computer</button>}
    >
      <div className="ob-qr" dangerouslySetInnerHTML={{ __html: qr.createSvgTag({ cellSize: 5, margin: 2, scalable: true }) }} />
    </Screen>
  )
}

// ---- iPhone: add to the Home Screen first (calls can only ring there) --------------------------------

function Install({ skip }: { skip: () => void }) {
  return (
    <Screen
      guide={<Guide mood="listening" size={190} say="Add me to your Home Screen so I can ring you like a real phone." />}
      title="Add Orby to your Home Screen"
      actions={<button className="ob-link" onClick={skip}>Skip for now</button>}
    >
      <div className="ob-howto">
        <span className="glass"><i>1</i> Tap <b>Share</b> <Share size={17} /></span>
        <span className="glass"><i>2</i> <b>Add to Home Screen</b></span>
        <span className="glass"><i>3</i> Open <b>Orby</b> from there</span>
      </div>
    </Screen>
  )
}

// ---- your Mac: type a code on orby.craftit.here/mac --------------------------------------------------

function ConnectMac({ me, next }: { me: Me; next: () => void }) {
  const [link, setLink] = useState<{ code: string; command: string; mac_url: string } | null>(null)
  const [help, setHelp] = useState(false)
  const r = me.relay
  const online = !!r?.connected
  const access = online && r.messages_access

  useEffect(() => {
    if (online) return
    const get = () => api<{ code: string; command: string; mac_url: string }>('POST', '/api/relay/code').then(setLink).catch(() => {})
    get()
    const t = window.setInterval(get, 14 * 60 * 1000) // codes last 15 minutes
    return () => clearInterval(t)
  }, [online])

  // move on by itself once the Mac is ready
  useEffect(() => {
    if (!access) return
    const t = window.setTimeout(next, 1400)
    return () => clearTimeout(t)
  }, [access, next])

  const host = (link?.mac_url ?? `${location.origin}/mac`).replace(/^https?:\/\//, '')
  const mood: Mood = access ? 'speaking' : online ? 'thinking' : 'listening'
  const line = access ? 'Your Mac is connected!' : online ? 'Almost! Finish the last step on your Mac.' : 'Now your Mac. Open this on it and type the code.'

  return (
    <Screen
      guide={<Guide mood={mood} size={150} say={line} />}
      title={access ? 'Mac connected' : <>On your Mac, open<br /><span className="ob-url">{host}</span></>}
      actions={
        <>
          <div className={`ob-status ${access ? 'ok' : ''}`}>
            {access ? <><Check size={16} /> Connected{r?.hostname ? ` · ${r.hostname}` : ''}</> : online ? <>Waiting for Messages access<Dots /></> : <>Waiting for your Mac<Dots /></>}
          </div>
          {!online && <button className="ob-link" onClick={() => setHelp(!help)}>{help ? 'Hide' : 'Need help?'}</button>}
        </>
      }
    >
      {!access && !online && (
        <div className="ob-code" aria-label={`Code ${link?.code ?? ''}`}>
          {(link?.code ?? '····').split('').map((c, i) => <span key={i} className="glass">{c}</span>)}
        </div>
      )}
      {help && link && !online && (
        <div className="ob-help glass">
          <p>Or run this in Terminal on your Mac:</p>
          <CopyBox text={link.command} />
        </div>
      )}
    </Screen>
  )
}

// ---- your agent: found in Messages, or say hi so Orby can find it ------------------------------------------

function PickAgent({ me, next, say, adding, cancel }: { me: Me; next: () => void; say: (m: string) => void; adding?: boolean; cancel?: () => void }) {
  const have = new Set((me.agents ?? []).map((a) => a.kind))
  const known = (me.relay?.known ?? []).filter((k) => !adding || !have.has(k))
  const firstNew = AGENTS.find((a) => a.ready && a.kind !== 'other' && !have.has(a.kind))?.kind ?? 'other'
  const [kind, setKind] = useState(adding ? known[0] ?? firstNew : me.agent?.kind ?? known[0] ?? 'instinct')
  const [startId] = useState(me.agent?.id)
  const [mode, setMode] = useState<'auto' | 'hi' | 'type'>(known.length ? 'auto' : 'hi')
  const [name, setName] = useState(me.agent?.kind === 'other' ? me.agent.name : '')
  const [code, setCode] = useState('')
  const [handle, setHandle] = useState('')
  const [copied, setCopied] = useState(false)
  const chosen = AGENTS.find((a) => a.kind === kind) ?? AGENTS[0]
  const display = kind === 'other' ? name.trim() || 'your agent' : chosen.name
  const r = me.relay
  // when adding, "found" means a new agent got selected
  const found = !!(me.agent && me.agent.kind === kind && r?.chat_found && (!adding || me.agent.id !== startId))

  // a known agent appeared while on this screen
  useEffect(() => {
    if (known.length && mode === 'hi' && !code) {
      setKind(known[0])
      setMode('auto')
    }
  }, [known.join(','), mode, code]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!found) return
    const t = window.setTimeout(next, 1600)
    return () => clearTimeout(t)
  }, [found, next])

  // say hi: the Mac watches for the message with this code
  useEffect(() => {
    if (found || mode !== 'hi') return
    const t = window.setTimeout(() => {
      api<{ code: string }>('POST', '/api/agent/find', { kind, name: kind === 'other' ? name : '' })
        .then((res) => setCode(res.code))
        .catch((e) => say((e as Error).message))
    }, kind === 'other' ? 500 : 0)
    return () => clearTimeout(t)
  }, [kind, name, found, mode, r?.connected, say])

  const save = async (k: string, h: string) => {
    try {
      await api('PUT', '/api/agent', { kind: k, handle: h, name: k === 'other' ? name : '' })
    } catch (e) {
      say((e as Error).message)
    }
  }

  if (found) {
    return (
      <Screen
        guide={<Guide agent={kind} mood="speaking" size={190} say={`Found ${display}! We're connected.`} />}
        title={<>{display} is connected <span className="ob-tick"><Check size={22} /></span></>}
        actions={<button className="cta big" onClick={next}>Continue <ArrowRight size={20} /></button>}
      />
    )
  }

  if (mode === 'auto') {
    const k = AGENTS.find((a) => a.kind === kind)!
    return (
      <Screen
        guide={<Guide agent={kind} mood="speaking" size={190} say={<>I found <b>{k.name}</b> in your Messages!</>} />}
        title={<>Is {k.name} who<br />you want to call?</>}
        actions={
          <>
            <button className="cta big" onClick={() => save(kind, k.handle!)}>Yes, {k.name} <ArrowRight size={20} /></button>
            <button className="ob-link" onClick={() => setMode('hi')}>Someone else</button>
            {adding && <button className="ob-link" onClick={cancel}>Cancel</button>}
          </>
        }
      />
    )
  }

  const message = code
    ? `Hey${kind === 'other' && !name.trim() ? '' : ` ${display}`}! 👋 I'm setting up Orby so we can talk on calls. My setup code: ${code}`
    : ''
  const smsTo = chosen.handle ?? ''
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message)
    } catch {
      /* the bubble text is selectable */
    }
    setCopied(true)
    window.setTimeout(() => setCopied(false), 2000)
  }

  if (mode === 'type') {
    return (
      <Screen
        guide={<Guide agent={kind} mood="listening" size={130} say={`What number does ${display} text you from?`} />}
        title={`${display}'s number`}
        actions={
          <>
            <button className="cta big" disabled={handle.trim().length < 6} onClick={() => save(kind, handle)}>Save <ArrowRight size={20} /></button>
            <button className="ob-link" onClick={() => setMode('hi')}>Back</button>
          </>
        }
      >
        <input className="input ob-input" value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="+1 650 555 0123" inputMode="tel" autoComplete="off" autoFocus />
      </Screen>
    )
  }

  return (
    <Screen
      guide={<Guide agent={kind === 'other' ? 'other' : kind} mood="listening" size={120} say={`Send ${display} this hi, and I'll find your chat.`} />}
      title={`Say hi to ${display}`}
      actions={
        <>
          <a className="cta big" href={message ? `sms:${smsTo}&body=${encodeURIComponent(message)}` : undefined}>
            Send in Messages <ArrowRight size={20} />
          </a>
          <div className="ob-row">
            <button className="ob-link" onClick={copy}>{copied ? <><Check size={14} /> Copied</> : <><Copy size={14} /> Copy instead</>}</button>
            <button className="ob-link" onClick={() => setMode('type')}>Type the number</button>
            {adding && <button className="ob-link" onClick={cancel}>Cancel</button>}
          </div>
        </>
      }
    >
      <div className="agent-pills">
        {AGENTS.map((a) =>
          a.ready ? (
            <button key={a.kind} className={`agent-pill glass ${kind === a.kind ? 'on' : ''}`} onClick={() => setKind(a.kind)}>
              <Character agent={a.kind} mood="idle" size={24} /> {a.kind === 'other' ? 'Other' : a.name}
            </button>
          ) : (
            <button key={a.kind} className="agent-pill glass soon" onClick={() => say(`${a.name} lives on WhatsApp. Orby works through iMessage today, so it's coming soon.`)}>
              <Character agent={a.kind} mood="off" size={24} /> {a.name} <em>Soon</em>
            </button>
          ),
        )}
      </div>
      {kind === 'other' && <input className="input ob-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Its name" maxLength={40} />}
      <div className="imsg">{message || <Dots />}</div>
      <div className="ob-status">{r?.connected ? <>Waiting for your message<Dots /></> : 'Your Mac needs to be on'}</div>
    </Screen>
  )
}

// ---- let your agent call you ---------------------------------------------------------------------------

function Notify({ me, next, say }: { me: Me; next: () => void; say: (m: string) => void }) {
  const [on, setOn] = useState<boolean | null>(null)
  const agent = me.agent?.name ?? 'your agent'
  const canInstall = isIOS() && !isStandalone()
  useEffect(() => {
    pushEnabled().then(setOn)
  }, [])
  useEffect(() => {
    if (!on) return
    const t = window.setTimeout(next, 1200)
    return () => clearTimeout(t)
  }, [on, next])
  const enable = async () => {
    try {
      await enablePush(me.push_key!)
      await api('POST', '/api/push/test')
      setOn(true)
    } catch (e) {
      say((e as Error).message)
    }
  }
  const blocked = canInstall || !pushSupported()
  return (
    <Screen
      guide={<Guide agent={me.agent?.kind} mood="ringing" size={190} say={on ? 'Done! It will ring right here.' : <>So I can show <b>“📞 {agent} is calling”</b> on this phone.</>} />}
      title={`Let ${agent} call you`}
      actions={
        <>
          {!blocked && !on && <button className="cta big" onClick={enable}><Bell size={20} /> Allow</button>}
          {on && <div className="ob-status ok"><Check size={16} /> Calls will reach this phone</div>}
          {blocked && <p className="ob-note">{canInstall ? 'Open Orby from your Home Screen to turn this on.' : "This browser can't ring. Calling out still works."}</p>}
          {!on && <button className="ob-link" onClick={next}>Not now</button>}
        </>
      }
    />
  )
}

// ---- done ----------------------------------------------------------------------------------------------

function Done({ me, refresh, onFinish }: { me: Me; refresh: () => void | Promise<void>; onFinish: (callNow: boolean) => void }) {
  const agent = me.agent?.name ?? 'your agent'
  const ready = !!(me.relay?.connected && me.relay.messages_access && me.relay.chat_found)
  const finish = async (callNow: boolean) => {
    await api('PUT', '/api/settings', { onboarded: true }).catch(() => {})
    await refresh()
    onFinish(callNow && ready)
  }
  return (
    <Screen
      guide={<Guide agent={me.agent?.kind} mood="speaking" size={230} say={<>All set! On your first call I'll teach {agent} how calls work.</>} />}
      title="You're ready"
      actions={
        <>
          <button className="cta big" onClick={() => finish(true)} disabled={!ready}>
            {ready ? `Call ${agent}` : 'Your Mac needs to be on'} <ArrowRight size={20} />
          </button>
          <button className="ob-link" onClick={() => finish(false)}>Go to the home screen</button>
        </>
      }
    />
  )
}
