import Lenis from 'lenis'
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Character, type Mood } from './components/Character'
import { ArrowRight, Bell, Bolt, Clock, Laptop, Message, Mic, MicOff, Phone, PhoneDown, Waves } from './components/Icons'
import { Backdrop } from './ui'
import './landing.css'

// The public page people land on from LinkedIn: what Orby is, a live demo
// call, how it works, and a way in. "Try Orby" opens the onboarding.

export const GITHUB = 'https://github.com/Sinu00/OrbyAgentCaller'
export const LINKEDIN = 'https://www.linkedin.com/in/muhammedsinanms'
// cookie-free counts (visits, Try Orby taps); see /api/stats
export const count = (name: string) =>
  fetch('/api/hit', { method: 'POST', body: JSON.stringify({ name }), keepalive: true, headers: { 'Content-Type': 'application/json' } }).catch(() => {})

const reduced = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches

export function Landing({ signedIn }: { signedIn: boolean }) {
  const root = useRef<HTMLDivElement>(null)
  const lenis = useRef<Lenis | null>(null)
  const [scrolled, setScrolled] = useState(false)

  // buttery scrolling
  useEffect(() => {
    if (reduced()) return
    const l = new Lenis({ duration: 1.15, smoothWheel: true })
    lenis.current = l
    let id = 0
    const raf = (t: number) => {
      l.raf(t)
      id = requestAnimationFrame(raf)
    }
    id = requestAnimationFrame(raf)
    return () => {
      cancelAnimationFrame(id)
      l.destroy()
      lenis.current = null
    }
  }, [])

  // nav turns to glass once you scroll
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 24)
    on()
    window.addEventListener('scroll', on, { passive: true })
    return () => window.removeEventListener('scroll', on)
  }, [])

  // reveal sections as they come into view
  useEffect(() => {
    const els = root.current?.querySelectorAll('[data-reveal]') ?? []
    const io = new IntersectionObserver(
      (entries) => entries.forEach((e) => e.isIntersecting && (e.target.classList.add('in'), io.unobserve(e.target))),
      { rootMargin: '0px 0px -12% 0px', threshold: 0.12 },
    )
    els.forEach((el) => io.observe(el))
    return () => io.disconnect()
  }, [])

  const go = (id: string) => (e: React.MouseEvent) => {
    e.preventDefault()
    const el = document.getElementById(id)
    if (!el) return
    if (lenis.current) lenis.current.scrollTo(el, { offset: -72 })
    else el.scrollIntoView({ behavior: 'smooth' })
  }

  const start = () => {
    if (!signedIn) count('try')
    location.href = signedIn ? '/app' : '/app?start=1'
  }
  useEffect(() => {
    count('visit')
  }, [])
  const startLabel = signedIn ? 'Open Orby' : 'Try Orby'

  return (
    <>
    <Backdrop />
    <div className="landing" ref={root}>

      <nav className={`l-nav ${scrolled ? 'scrolled' : ''}`}>
        <div className="l-nav-in">
          <a href="#top" className="l-logo" onClick={go('top')}>
            <Character agent="instinct" mood="idle" size={30} />
            <span>Orby</span>
          </a>
          <div className="l-links">
            <a href="#how" onClick={go('how')}>How it works</a>
            <a href="#calls" onClick={go('calls')}>Calls you</a>
            <a href="#faq" onClick={go('faq')}>FAQ</a>
            <a href={GITHUB} target="_blank" rel="noreferrer">GitHub</a>
          </div>
          <Magnetic>
            <button className="l-btn cream sm" onClick={start}>{startLabel}</button>
          </Magnetic>
        </div>
      </nav>

      {/* ---------- hero ---------- */}
      <Hero start={start} startLabel={startLabel} onWhy={go('faq')} />

      {/* ---------- works with ---------- */}
      <section className="l-strip" data-reveal>
        <span className="l-strip-label">Works with the agent you already text</span>
        <div className="l-strip-row">
          <div className="l-strip-track">
          {[0, 1].map((copy) =>
            [
              ['instinct', 'Instinct'],
              ['dots', 'Dots'],
              ['muse', 'Muse · soon'],
              ['other', 'Any agent on iMessage'],
            ].map(([k, n]) => (
              <span key={copy + k} className={`l-agent glass ${copy ? 'dup' : ''}`} aria-hidden={copy ? true : undefined}>
                <Character agent={k} mood="idle" size={30} /> {n}
              </span>
            )),
          )}
          </div>
        </div>
      </section>

      {/* ---------- story ---------- */}
      <section className="l-story">
        <ScrollWords text="I talk to my AI agent every day. Texts, voice notes, in English and in Malayalam. One day I just wanted to call it. It couldn't pick up. So I built Orby." />
        <p className="l-sign" data-reveal>
          <a href={LINKEDIN} target="_blank" rel="noreferrer">Muhammed Sinan</a>, building this in public
        </p>
      </section>

      {/* ---------- how it works ---------- */}
      <section className="l-section" id="how">
        <div className="l-head" data-reveal>
          <span className="l-kicker">How it works</span>
          <h2 className="l-h2">No new AI. Just a phone line to the one you have.</h2>
        </div>
        <Swipe className="l-cards">
          <Card n="01" title="You talk" body="Tap call and speak like you would to a friend. Orby notices when you stop." d={0}>
            <Bars />
          </Card>
          <Card n="02" title="It goes through your chat" body="What you said reaches your agent as a voice note, in the same Messages chat you already use." d={120}>
            <Bubbles />
          </Card>
          <Card n="03" title="It answers in its own voice" body="The reply plays on your phone like a call. Say something back, and the call goes on." d={240}>
            <div className="l-card-orb">
              <Character agent="instinct" mood="speaking" size={118} />
            </div>
          </Card>
        </Swipe>
        <Flow />
      </section>

      {/* ---------- it calls you ---------- */}
      <section className="l-section r-sec" id="calls">
        <RingDemo>
          <span className="l-kicker">Calls go both ways</span>
          <h2 className="l-h2">Your agent can ring you.</h2>
          <p className="l-p">When it has something for you, your phone rings like a real call. Here's how that goes.</p>
        </RingDemo>
        <div className="r-rules" data-reveal>
          <span className="r-rule glass"><span className="r-emoji">📞</span> A message that starts with 📞 always rings</span>
          <span className="r-rule glass"><Bell size={15} /> Quiet while you're already chatting</span>
          <span className="r-rule glass"><Clock size={15} /> Missed calls stay in your history</span>
        </div>
      </section>

      {/* ---------- modes ---------- */}
      <section className="l-section">
        <div className="l-head" data-reveal>
          <span className="l-kicker">Two ways to talk</span>
          <h2 className="l-h2">Pick natural or pick fast.</h2>
        </div>
        <Swipe className="l-modes">
          <div className="l-mode glass" data-reveal>
            <div className="l-mode-top">
              <span className="l-mode-ico"><Waves size={24} /></span>
              <span className="l-pill">about 15–25 s a reply</span>
            </div>
            <h3>Natural</h3>
            <p>Voice notes both ways. Your agent hears your actual voice and answers in its own, in whatever language you speak.</p>
            <Wave />
          </div>
          <div className="l-mode glass" data-reveal style={{ '--d': '120ms' } as CSSProperties}>
            <div className="l-mode-top">
              <span className="l-mode-ico"><Bolt size={24} /></span>
              <span className="l-pill">about 10 s a reply</span>
            </div>
            <h3>Fast</h3>
            <p>Your words are turned into text, and your phone reads the reply aloud. About twice as quick, great for quick questions.</p>
            <Typing />
          </div>
        </Swipe>
      </section>

      {/* ---------- open source ---------- */}
      <section className="l-section">
        <div className="l-trust glass" data-reveal>
          <div>
            <span className="l-kicker">Open source</span>
            <h2 className="l-h2 sm">Your chat stays yours.</h2>
          </div>
          <div className="l-trust-grid">
            <div>
              <Laptop size={22} />
              <b>A tiny helper on your Mac</b>
              <p>It only reads your agent's chat and sends what you say. Nothing else on your Mac.</p>
            </div>
            <div>
              <Message size={22} />
              <b>The chat you already have</b>
              <p>Your agent talks to you, from your own number, so it knows it's you.</p>
            </div>
            <div>
              <GitHubMark size={22} />
              <b>Every line on GitHub</b>
              <p>MIT licensed. Read it, run it yourself, or help build it.</p>
            </div>
          </div>
        </div>
      </section>

      {/* ---------- faq ---------- */}
      <section className="l-section l-faq-wrap" id="faq">
        <div className="l-head" data-reveal>
          <span className="l-kicker">Questions</span>
          <h2 className="l-h2">Good to know.</h2>
        </div>
        <div className="l-faq" data-reveal>
          <Faq q="How do I call Instinct?">
            Open Orby on your iPhone, connect your Mac with a 4-letter code, and tap Call Instinct. <a className="l-inline" href="/call-instinct">Here's the step-by-step guide.</a>
          </Faq>
          <Faq q="Do I need a Mac?">
            Yes, for now. iMessage only runs on Apple computers, so a small helper on your Mac passes the messages along. Your phone does the talking.
          </Faq>
          <Faq q="Which agents work?">
            Any agent you text on iMessage, like Instinct and Dots. Muse (on WhatsApp) is coming later.
          </Faq>
          <Faq q="Is it real time?">
            Not quite. It's like a walkie-talkie: you speak, your agent thinks for 10 to 25 seconds, then answers. Fast mode is the quicker one.
          </Faq>
          <Faq q="Which languages?">
            Natural mode sends your real voice, so any language your agent understands works. I use it in English and Malayalam.
          </Faq>
          <Faq q="Does it cost anything?">Orby is free. Your agent's own plan still applies.</Faq>
          <Faq q="Android?">It's built and tested on iPhone. Modern Android browsers should work too.</Faq>
        </div>
      </section>

      {/* ---------- final call ---------- */}
      <section className="l-final" data-reveal>
        <div className="l-final-orb">
          <Character agent="instinct" mood="ringing" size={190} />
        </div>
        <h2 className="l-h2 xl">Give your agent a voice.</h2>
        <p className="l-p center">Set up in about two minutes. Your first call teaches your agent how calls work.</p>
        <Magnetic>
          <button className="l-btn cream lg" onClick={start}>
            {startLabel} <ArrowRight size={20} />
          </button>
        </Magnetic>
      </section>

      <footer className="l-foot">
        <span className="l-logo"><Character agent="instinct" mood="idle" size={24} /> Orby</span>
        <span>
          <a href="/call-instinct">How to call Instinct</a> · Built in public by <a href={LINKEDIN} target="_blank" rel="noreferrer">Muhammed Sinan</a> · <a href={GITHUB} target="_blank" rel="noreferrer">GitHub</a> · MIT License
        </span>
      </footer>
    </div>
    </>
  )
}

// ---- hero headline: words rise in, one after another ---------------------------------

function SplitWords({ text, offset = 0, accent }: { text: string; offset?: number; accent?: boolean }) {
  return (
    <span className={accent ? 'l-accent' : undefined}>
      {text.split(' ').map((w, i) => (
        <Fragment key={i}>
          {i > 0 && ' '}
          <span className="l-word-mask">
            <span className="l-word" style={{ '--i': i + offset } as CSSProperties}>{w}</span>
          </span>
        </Fragment>
      ))}
    </span>
  )
}

// ---- story: words light up as you scroll -----------------------------------------------

function ScrollWords({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null)
  const words = text.split(' ')
  const [lit, setLit] = useState(reduced() ? words.length : 0)
  useEffect(() => {
    if (reduced()) return
    let frame = 0
    const update = () => {
      frame = 0
      const el = ref.current
      if (!el) return
      const r = el.getBoundingClientRect()
      const vh = window.innerHeight
      const p = (vh * 0.82 - r.top) / (r.height + vh * 0.3)
      setLit(Math.round(Math.max(0, Math.min(1, p)) * words.length))
    }
    const on = () => (frame ||= requestAnimationFrame(update))
    update()
    window.addEventListener('scroll', on, { passive: true })
    window.addEventListener('resize', on)
    return () => {
      window.removeEventListener('scroll', on)
      window.removeEventListener('resize', on)
      cancelAnimationFrame(frame)
    }
  }, [words.length])
  return (
    <p className="l-story-text" ref={ref}>
      {words.map((w, i) => (
        <span key={i} className={i < lit ? 'on' : ''}>{w} </span>
      ))}
    </p>
  )
}


// ---- calls go both ways: an iPhone that walks through being called ---------------------

const RING = [
  { title: 'It has something to tell you', body: 'Your agent texts you like it always does. Starting a message with 📞 means “call me”.', ms: 3600 },
  { title: 'Your phone rings', body: 'Orby puts “Instinct is calling” on your lock screen, with sound, even when the app is closed.', ms: 3000 },
  { title: 'You pick up', body: 'Tap it and Orby opens on the call. Answer, or decline and find it in your history later.', ms: 3000 },
  { title: 'It tells you, out loud', body: "Your agent says it in its own voice. Talk back and it's a normal call.", ms: 5200 },
]
const SAYS = "It's 7! Time to call your mom. Want me to remind you again tomorrow?"

function RingDemo({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [step, setStep] = useState(0)
  const [t, setT] = useState(0)
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { threshold: 0.25 })
    if (ref.current) io.observe(ref.current)
    return () => io.disconnect()
  }, [])
  useEffect(() => {
    if (!visible || reduced()) return
    const id = window.setInterval(() => setT((x) => x + 100), 100)
    return () => clearInterval(id)
  }, [visible])
  useEffect(() => {
    if (t >= RING[step].ms) {
      setStep((s) => (s + 1) % RING.length)
      setT(0)
    }
  }, [t, step])
  const go = (i: number) => {
    setStep(i)
    setT(0)
  }

  // what the phone shows at this moment
  const msgIn = step > 0 || t >= 1300
  const orbyIn = step > 1 || (step === 1 && t >= 250)
  const screen = step < 2 || (step === 2 && t < 650) ? 'lock' : step === 2 ? 'incoming' : 'call'
  const tap = step === 2 && t < 650 ? 'notif' : step === 2 && t >= 2000 && t < 2700 ? 'answer' : ''
  const words = SAYS.split(' ')
  const shown = step === 3 ? Math.max(0, Math.min(words.length, Math.floor((t - 500) / 170))) : 0
  const secs = step === 3 ? Math.floor(t / 1000) : 0

  return (
    <div className="r-grid" ref={ref}>
      <div className="r-copy" data-reveal>{children}</div>

      <div className="r-phone" data-reveal>
        <div className={`r-waves ${step === 1 ? 'on' : ''}`} aria-hidden><i /><i /><i /></div>
        <div className={`r-shake ${step === 1 ? 'ringing' : ''}`}>
          <Device clock={screen === 'lock' ? '' : screen === 'call' ? `0:${String(secs).padStart(2, '0')}` : '7:00'} inCall={screen === 'call'}>
            {/* lock screen */}
            <div className={`scr lock ${screen === 'lock' ? 'show' : ''}`}>
              <div className="lk-top">
                <LockGlyph />
                <span className="lk-date">Tuesday 2 December</span>
                <span className="lk-time">{step === 0 && t < 1100 ? '6:59' : '7:00'}</span>
              </div>
              <div className="lk-notifs">
                <Notif show={orbyIn} icon="orby" title="Instinct is calling" body="📞 Tap to answer" time="now" tapped={tap === 'notif'} />
                <Notif show={msgIn} icon="msg" title="Instinct" body="📞 It's 7. Time to call your mom." time="now" />
              </div>
              <div className="lk-bottom">
                <span><TorchGlyph /></span>
                <span><CameraGlyph /></span>
              </div>
            </div>

            {/* Orby: incoming */}
            <div className={`scr app ${screen === 'incoming' ? 'show' : ''}`}>
              <div className="ap-head">
                <b>Instinct</b>
                <small>calling you…</small>
              </div>
              <div className="ap-orb">
                <span className="ap-halo" />
                <Character agent="instinct" mood="ringing" size={140} />
              </div>
              <div className="ap-cap">
                <small>Instinct says</small>
                It's 7. Time to call your mom.
              </div>
              <div className="ap-btns">
                <span><i className="end"><PhoneDown size={24} /></i>Decline</span>
                <span>
                  <i className="ans"><Phone size={24} />{tap === 'answer' && <em className="tap" />}</i>
                  Answer
                </span>
              </div>
            </div>

            {/* Orby: on the call */}
            <div className={`scr app ${screen === 'call' ? 'show' : ''}`}>
              <div className="ap-head">
                <span className="ap-pill"><Waves size={10} /> Natural</span>
                <b>Instinct</b>
                <small>0:{String(secs).padStart(2, '0')}</small>
              </div>
              <div className="ap-orb speaking">
                <span className="ap-halo" />
                <Character agent="instinct" mood="speaking" size={140} />
              </div>
              <div className="ap-cap">
                <small>Instinct</small>
                {shown ? words.slice(0, shown).join(' ') : <span className="ap-dim">…</span>}
              </div>
              <div className="ap-ctl">
                <i><MicOff size={20} /></i>
                <i className="end"><PhoneDown size={24} /></i>
                <i className="on"><Message size={19} /></i>
              </div>
            </div>
          </Device>
        </div>
      </div>

      <ol className="r-steps" data-reveal>
        {RING.map((s, i) => (
          <li key={s.title} className={i === step ? 'on' : i < step ? 'done' : ''}>
            <span className="r-bar"><i style={{ transform: `scaleY(${i === step ? Math.min(1, t / s.ms) : i < step ? 1 : 0})` }} /></span>
            <button onClick={() => go(i)}>
              <span className="r-n">{i + 1}</span>
              <span className="r-txt">
                <b>{s.title}</b>
                <span className="r-body"><span>{s.body}</span></span>
              </span>
            </button>
          </li>
        ))}
      </ol>
    </div>
  )
}

function Device({ children, clock, inCall }: { children: ReactNode; clock: string; inCall: boolean }) {
  return (
    <div className="dev">
      <span className="dev-btn action" />
      <span className="dev-btn up" />
      <span className="dev-btn down" />
      <span className="dev-btn power" />
      <div className="dev-screen">
        {children}
        <div className="dev-status">
          <span className={`sb-clock ${inCall ? 'call' : ''}`}>{clock}</span>
          <span className="sb-right"><SignalGlyph /><WifiGlyph /><BatteryGlyph /></span>
        </div>
        <div className={`dev-island ${inCall ? 'live' : ''}`}>
          <span className="isl-orb"><Character agent="instinct" mood="speaking" size={18} /></span>
          <span className="isl-wave"><i /><i /><i /><i /></span>
        </div>
        <span className="dev-home" />
      </div>
    </div>
  )
}

function Notif({ show, icon, title, body, time, tapped }: { show: boolean; icon: 'orby' | 'msg'; title: string; body: string; time: string; tapped?: boolean }) {
  return (
    <div className={`nt-wrap ${show ? 'show' : ''}`}>
      <div className="nt-clip">
        <div className="nt">
          <span className={`nt-ico ${icon}`}>{icon === 'orby' ? <Character agent="instinct" mood="idle" size={30} /> : <MessagesGlyph />}</span>
          <span className="nt-txt">
            <span className="nt-top"><b>{title}</b><small>{time}</small></span>
            <span className="nt-body">{body}</span>
          </span>
          {tapped && <em className="tap" />}
        </div>
      </div>
    </div>
  )
}

const LockGlyph = () => (
  <svg width="13" height="16" viewBox="0 0 13 16" fill="currentColor" aria-hidden><path d="M3 6V4.5a3.5 3.5 0 0 1 7 0V6h.5A1.5 1.5 0 0 1 12 7.5v6A1.5 1.5 0 0 1 10.5 15h-8A1.5 1.5 0 0 1 1 13.5v-6A1.5 1.5 0 0 1 2.5 6H3Zm1.4 0h4.2V4.5a2.1 2.1 0 0 0-4.2 0V6Z" /></svg>
)
const TorchGlyph = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M7 3h10v4l-3 4v10h-4V11L7 7Z" /><path d="M12 14v2" /></svg>
)
const CameraGlyph = () => (
  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden><path d="M4 8h3l2-3h6l2 3h3v11H4Z" /><circle cx="12" cy="13" r="3.5" /></svg>
)
const SignalGlyph = () => (
  <svg width="17" height="11" viewBox="0 0 17 11" fill="currentColor" aria-hidden><rect x="0" y="7" width="3" height="4" rx="1" /><rect x="4.6" y="5" width="3" height="6" rx="1" /><rect x="9.2" y="2.5" width="3" height="8.5" rx="1" /><rect x="13.8" y="0" width="3" height="11" rx="1" /></svg>
)
const WifiGlyph = () => (
  <svg width="15" height="11" viewBox="0 0 15 11" fill="currentColor" aria-hidden><path d="M7.5 2.3c2.2 0 4.2.8 5.7 2.2l1.2-1.3A10 10 0 0 0 7.5.5 10 10 0 0 0 .6 3.2l1.2 1.3A8.2 8.2 0 0 1 7.5 2.3Zm0 3.2c1.3 0 2.5.5 3.4 1.3l1.2-1.3a6.8 6.8 0 0 0-9.2 0l1.2 1.3c.9-.8 2.1-1.3 3.4-1.3Zm0 3.2c-.5 0-1 .2-1.3.5L7.5 10.5l1.3-1.3a1.9 1.9 0 0 0-1.3-.5Z" /></svg>
)
const BatteryGlyph = () => (
  <svg width="25" height="12" viewBox="0 0 25 12" fill="none" aria-hidden><rect x=".5" y=".5" width="21" height="11" rx="3.2" stroke="currentColor" opacity=".4" /><rect x="2" y="2" width="15" height="8" rx="2" fill="currentColor" /><path d="M23 4v4c.8-.3 1.3-1.1 1.3-2S23.8 4.3 23 4Z" fill="currentColor" opacity=".45" /></svg>
)
const MessagesGlyph = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="#fff" aria-hidden><path d="M12 3C6.5 3 2 6.7 2 11.3c0 2.6 1.4 4.9 3.7 6.4-.2 1.3-.9 2.5-1.9 3.3 2-.1 3.8-.9 5-2 1 .3 2.1.4 3.2.4 5.5 0 10-3.7 10-8.1S17.5 3 12 3Z" /></svg>
)

// Horizontal swipe on phones (a grid on wider screens), with page dots.
function Swipe({ className, children }: { className: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState(0)
  const count = Array.isArray(children) ? children.length : 1
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const on = () => {
      const kids = el.children
      if (kids.length < 2) return
      const step = (kids[1] as HTMLElement).offsetLeft - (kids[0] as HTMLElement).offsetLeft
      setAt(Math.max(0, Math.min(kids.length - 1, Math.round(el.scrollLeft / step))))
    }
    el.addEventListener('scroll', on, { passive: true })
    return () => el.removeEventListener('scroll', on)
  }, [])
  return (
    <>
      <div className={`${className} l-swipe`} ref={ref}>
        {children}
      </div>
      <div className="l-pagedots" aria-hidden>
        {Array.from({ length: count }, (_, i) => (
          <i key={i} className={i === at ? 'on' : ''} />
        ))}
      </div>
    </>
  )
}

// ---- little illustrations ---------------------------------------------------------------

function Card({ n, title, body, d, children }: { n: string; title: string; body: string; d: number; children: ReactNode }) {
  return (
    <div data-reveal style={{ '--d': `${d}ms` } as CSSProperties}>
      <div className="l-card glass">
        <div className="l-card-art">{children}</div>
        <span className="l-card-n">{n}</span>
        <h3>{title}</h3>
        <p>{body}</p>
      </div>
    </div>
  )
}

function Bars() {
  return (
    <div className="l-bars" aria-hidden>
      {Array.from({ length: 22 }, (_, i) => (
        <i key={i} style={{ '--i': i } as CSSProperties} />
      ))}
    </div>
  )
}

function Bubbles() {
  return (
    <div className="l-bubbles" aria-hidden>
      <div className="l-bub me">
        <span className="l-play"><Phone size={10} /></span>
        <span className="l-mini-wave">
          {Array.from({ length: 16 }, (_, i) => (
            <i key={i} style={{ height: `${30 + ((i * 37) % 60)}%` }} />
          ))}
        </span>
        <small>0:04</small>
      </div>
      <div className="l-bub them">
        <span className="l-mini-wave">
          {Array.from({ length: 16 }, (_, i) => (
            <i key={i} style={{ height: `${25 + ((i * 53) % 70)}%` }} />
          ))}
        </span>
        <small>0:06</small>
      </div>
    </div>
  )
}

function Wave() {
  return (
    <svg className="l-wave" viewBox="0 0 400 60" preserveAspectRatio="none" aria-hidden>
      <path d="M0 30 Q 25 5 50 30 T 100 30 T 150 30 T 200 30 T 250 30 T 300 30 T 350 30 T 400 30" />
      <path d="M0 30 Q 25 50 50 30 T 100 30 T 150 30 T 200 30 T 250 30 T 300 30 T 350 30 T 400 30" />
    </svg>
  )
}

function Typing() {
  return (
    <div className="l-typing" aria-hidden>
      <span>what's the weather tomorrow</span>
      <i />
    </div>
  )
}

function Flow() {
  const nodes: [ReactNode, string][] = [
    [<Phone size={18} key="p" />, 'Your phone'],
    [<Character agent="instinct" mood="idle" size={26} key="o" />, 'Orby'],
    [<Laptop size={18} key="l" />, 'Your Mac'],
    [<Message size={18} key="m" />, 'Messages'],
    [<Character agent="dots" mood="idle" size={26} key="a" />, 'Your agent'],
  ]
  return (
    <div className="l-flow" data-reveal>
      {nodes.map(([icon, label], i) => (
        <div className="l-flow-step" key={label}>
          <span className="l-flow-node glass">{icon}</span>
          <small>{label}</small>
          {i < nodes.length - 1 && <span className="l-flow-line" style={{ '--i': i } as CSSProperties} />}
        </div>
      ))}
    </div>
  )
}

export function Faq({ q, children }: { q: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div className={`l-q ${open ? 'open' : ''}`}>
      <button onClick={() => setOpen(!open)} aria-expanded={open}>
        <span>{q}</span>
        <i className="l-plus" />
      </button>
      <div className="l-a">
        <div>
          <p>{children}</p>
        </div>
      </div>
    </div>
  )
}

export function GitHubMark({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.52-1.33-1.28-1.69-1.28-1.69-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.68 0-1.26.45-2.28 1.19-3.08-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.8 1.19 1.82 1.19 3.08 0 4.41-2.69 5.38-5.26 5.67.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5Z" />
    </svg>
  )
}

// ---- motion helpers -----------------------------------------------------------------------

// Buttons lean toward the cursor a little.
export function Magnetic({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el || reduced() || !matchMedia('(hover: hover)').matches) return
    const move = (e: PointerEvent) => {
      const r = el.getBoundingClientRect()
      const x = e.clientX - (r.left + r.width / 2)
      const y = e.clientY - (r.top + r.height / 2)
      el.style.transform = `translate(${x * 0.18}px, ${y * 0.28}px)`
    }
    const leave = () => (el.style.transform = '')
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerleave', leave)
    return () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerleave', leave)
    }
  }, [])
  return (
    <span className="l-magnet" ref={ref}>
      {children}
    </span>
  )
}

// ---- hero: one line, the orb, and how a call works around it -----------------------------

const STEP_MOODS: Mood[] = ['listening', 'thinking', 'speaking']
const HERO_STEPS = [
  ['Speak', "Talk like it's a phone call."],
  ['Sent', 'It reaches your agent as a voice note.'],
  ['Answer', 'The reply plays back in its own voice.'],
]

function Hero({ start, startLabel, onWhy }: { start: () => void; startLabel: string; onWhy: (e: React.MouseEvent) => void }) {
  const ref = useRef<HTMLElement>(null)
  const [step, setStep] = useState(0)

  // the orb walks through a call: you speak → it's sent → it answers
  useEffect(() => {
    const t = window.setInterval(() => setStep((s) => (s + 1) % 3), 2600)
    return () => clearInterval(t)
  }, [])

  // cards drift with the cursor, each at its own depth
  useEffect(() => {
    const el = ref.current
    if (!el || reduced() || !matchMedia('(hover: hover)').matches) return
    let frame = 0
    const move = (e: PointerEvent) => {
      const x = (e.clientX / window.innerWidth - 0.5) * 2
      const y = (e.clientY / window.innerHeight - 0.5) * 2
      frame ||= requestAnimationFrame(() => {
        frame = 0
        el.style.setProperty('--mx', x.toFixed(3))
        el.style.setProperty('--my', y.toFixed(3))
      })
    }
    window.addEventListener('pointermove', move)
    return () => {
      window.removeEventListener('pointermove', move)
      cancelAnimationFrame(frame)
    }
  }, [])

  return (
    <header className="h-hero" id="top" ref={ref}>
      <div className="h-copy">
        <h1 className="h-title">
          <span className="h-line"><SplitWords text="You already text" /> <AgentName /></span>
          <span className="h-line h-italic"><SplitWords text="Now call it." offset={5} accent /></span>
        </h1>
        <p className="h-sub l-fade" style={{ '--d': '560ms' } as CSSProperties}>
          Instinct, Dots and other AI agents live in your messages. Orby turns that chat into a phone call, in any language, and lets them ring you back.
        </p>
        <div className="l-ctas h-ctas l-fade" style={{ '--d': '680ms' } as CSSProperties}>
          <Magnetic>
            <button className="l-btn cream" onClick={start}>
              {startLabel} <ArrowRight size={18} />
            </button>
          </Magnetic>
          <a className="l-btn glass" href={GITHUB} target="_blank" rel="noreferrer">
            <GitHubMark /> Star on GitHub
          </a>
        </div>
        <a className="h-why l-fade" href="#faq" onClick={onWhy} style={{ '--d': '800ms' } as CSSProperties}>
          Needs a Mac with Messages. Here's why
        </a>
        <TriedCount />
      </div>

      <div className="h-badge l-fade" style={{ '--d': '900ms' } as CSSProperties} aria-hidden>
        <svg className="h-badge-ring" viewBox="0 0 120 120">
          <defs>
            <path id="h-circle" d="M60,60 m-47,0 a47,47 0 1,1 94,0 a47,47 0 1,1 -94,0" />
          </defs>
          <text>
            <textPath href="#h-circle">FOR IPHONE · ANY AGENT ON IMESSAGE · </textPath>
          </text>
        </svg>
        <span className="h-badge-orb"><Character agent="instinct" mood="idle" size={46} /></span>
      </div>

      <div className="h-stage">
        <svg className="h-lines" viewBox="0 0 1200 900" aria-hidden>
          <path d="M140 250 C 150 470, 230 540, 300 568" />
          <path d="M1075 372 C 1080 450, 1020 500, 960 528" />
        </svg>

        <Float className="h-side left" depth={14} r={-5} delay={950}>
          <span className="h-side-ico"><Waves size={18} /></span>
          <b>Talk in any language.</b>
          <p>English, Malayalam, a mix. It hears your real voice.</p>
        </Float>
        <Float className="h-side right" depth={18} r={5} delay={1100}>
          <span className="h-side-ico"><Bell size={18} /></span>
          <b>It can call you back.</b>
          <p>Reminders and urgent news ring like a real call.</p>
        </Float>

        <div className={`h-orb ${STEP_MOODS[step]}`}>
          <span className="h-orb-glow" />
          <Character agent="instinct" mood={STEP_MOODS[step]} size={290} />
        </div>

        <Float className={`h-step s0 ${step === 0 ? 'on' : ''}`} depth={26} r={-3} delay={1150}>
          <span className="h-step-ico green"><Mic size={20} /></span>
          <div><b>Speak</b><small>Talk like it's a phone call.</small></div>
        </Float>
        <Float className={`h-step s1 ${step === 1 ? 'on' : ''}`} depth={34} r={-2} delay={1300}>
          <span className="h-step-ico blue"><Message size={19} /></span>
          <div><b>Sent</b><small>Reaches your agent as a voice note.</small></div>
        </Float>
        <Float className={`h-step s2 ${step === 2 ? 'on' : ''}`} depth={28} r={4} delay={1450}>
          <span className="h-step-ico orange"><Waves size={20} /></span>
          <div><b>Answer</b><small>Plays back in its own voice.</small></div>
        </Float>

        <div className="h-msteps glass" aria-hidden>
          <div className="h-mtabs">
            {HERO_STEPS.map(([name], i) => (
              <span key={name} className={i === step ? 'on' : ''}>{name}</span>
            ))}
          </div>
          <p key={step} className="h-mdesc">{HERO_STEPS[step][1]}</p>
        </div>

        <Float className="h-tile t0" depth={40} r={-6} delay={1550}>
          <Character agent="instinct" mood="idle" size={58} />
          <b>Instinct</b>
          <small><i className="dot on" /> Connected</small>
        </Float>
        <Float className="h-tile t1 dark" depth={36} r={6} delay={1650}>
          <Character agent="dots" mood="idle" size={58} />
          <b>Dots</b>
          <small><i className="dot on" /> Connected</small>
        </Float>

        <div className="h-note left l-fade" style={{ '--d': '1700ms' } as CSSProperties}>
          <span className="h-rule" />
          <p>Tap call, talk, hang up.<br />Or let your agent ring you.</p>
        </div>
        <div className="h-note right l-fade" style={{ '--d': '1800ms' } as CSSProperties}>
          <span className="h-rule" />
          <p>Free and open source.<br />No new AI to pay for.</p>
        </div>
      </div>
    </header>
  )
}

// "your agent" rolls through the agents people actually text.
const NAMES = ['your agent', 'Instinct', 'Dots', 'Muse']

function AgentName() {
  const box = useRef<HTMLSpanElement>(null)
  const [at, setAt] = useState(0)
  const [width, setWidth] = useState<number>()
  useEffect(() => {
    if (reduced()) return
    const t = window.setInterval(() => setAt((i) => (i + 1) % NAMES.length), 2400)
    return () => clearInterval(t)
  }, [])
  // the line resizes to fit each name, so the headline stays centred
  useLayoutEffect(() => {
    const measure = () => {
      const el = box.current?.children[at] as HTMLElement | undefined
      if (el) setWidth(el.offsetWidth)
    }
    measure()
    document.fonts?.ready.then(measure)
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [at])
  const prev = (at - 1 + NAMES.length) % NAMES.length
  return (
    <span className="h-rot" ref={box} style={{ width }}>
      {NAMES.map((n, i) => (
        <span key={n} className={`h-rot-w ${i === at ? 'on' : i === prev ? 'out' : ''}`} aria-hidden={i !== at}>
          {n}.
        </span>
      ))}
    </span>
  )
}

// "N people have called their agent": shown once the number is worth showing.
function TriedCount() {
  const [label, setLabel] = useState('')
  useEffect(() => {
    fetch('/api/stats')
      .then((r) => r.json())
      .then((s: { people_who_called: number; calls: number }) => {
        if (s.people_who_called >= 20) setLabel(`${s.people_who_called.toLocaleString()} people have already called their agent`)
        else if (s.calls >= 25) setLabel(`${s.calls.toLocaleString()} calls made with Orby so far`)
      })
      .catch(() => {})
  }, [])
  if (!label) return null
  return (
    <span className="h-count glass">
      <i className="h-live" /> {label}
    </span>
  )
}

function Float({ className, depth, r, delay, children }: { className: string; depth: number; r: number; delay: number; children: ReactNode }) {
  return (
    <div className={`h-float ${className}`} style={{ '--depth': depth, '--r': `${r}deg`, '--delay': `${delay}ms` } as CSSProperties}>
      <div className="h-float-in glass">{children}</div>
    </div>
  )
}
