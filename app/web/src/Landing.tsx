import Lenis from 'lenis'
import { Fragment, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Character, lookFor, type Mood } from './components/Character'
import { ArrowRight, Bell, Bolt, Laptop, Message, Mic, Phone, PhoneDown, Waves } from './components/Icons'
import { Backdrop } from './ui'
import './landing.css'

// The public page people land on from LinkedIn: what Orby is, a live demo
// call, how it works, and a way in. "Try Orby" opens the onboarding.

const GITHUB = 'https://github.com/Sinu00/agent-call'
const LINKEDIN = 'https://www.linkedin.com/in/muhammedsinanms'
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

  const start = () => (location.href = signedIn ? '/app' : '/app?start=1')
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
          {[
            ['instinct', 'Instinct'],
            ['dots', 'Dots'],
            ['muse', 'Muse · soon'],
            ['other', 'Any agent on iMessage'],
          ].map(([k, n]) => (
            <span key={k} className="l-agent glass">
              <Character agent={k} mood="idle" size={30} /> {n}
            </span>
          ))}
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
        <div className="l-cards">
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
        </div>
        <Flow />
      </section>

      {/* ---------- it calls you ---------- */}
      <section className="l-section l-split" id="calls">
        <div className="l-split-copy" data-reveal>
          <span className="l-kicker">Calls go both ways</span>
          <h2 className="l-h2">Your agent can ring you.</h2>
          <p className="l-p">
            When your agent has something for you, like a reminder or something urgent, your phone rings like a real call. Pick up and it tells you.
          </p>
          <ul className="l-ticks">
            <li><Tick /> A message that starts with 📞 always rings</li>
            <li><Tick /> Stays quiet while you're already chatting</li>
            <li><Tick /> Missed it? It shows up in your recent calls</li>
          </ul>
        </div>
        <div className="l-split-demo" data-reveal>
          <LockDemo />
        </div>
      </section>

      {/* ---------- modes ---------- */}
      <section className="l-section">
        <div className="l-head" data-reveal>
          <span className="l-kicker">Two ways to talk</span>
          <h2 className="l-h2">Pick natural or pick fast.</h2>
        </div>
        <div className="l-modes">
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
        </div>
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
          Built in public by <a href={LINKEDIN} target="_blank" rel="noreferrer">Muhammed Sinan</a> · <a href={GITHUB} target="_blank" rel="noreferrer">GitHub</a> · MIT License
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

// ---- lock screen: the agent calls you ---------------------------------------------------

function LockDemo() {
  const ref = useRef<HTMLDivElement>(null)
  const [stage, setStage] = useState(0) // 0 lock, 1 banner, 2 ringing, 3 answered
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { threshold: 0.3 })
    if (ref.current) io.observe(ref.current)
    return () => io.disconnect()
  }, [])
  useEffect(() => {
    if (!visible) return
    const ms = [1400, 1900, 3200, 2600][stage]
    const t = window.setTimeout(() => setStage((s) => (s + 1) % 4), ms)
    return () => clearTimeout(t)
  }, [stage, visible])
  return (
    <div className="l-phone lock" ref={ref}>
      <div className={`l-phone-screen stage-${stage}`} style={{ '--agent-hue': lookFor('instinct').hue } as CSSProperties}>
        <div className="l-island" />
        <div className="l-lock">
          <small>Tuesday, 2 December</small>
          <b>{stage === 0 ? '6:59' : '7:00'}</b>
        </div>
        <div className="l-banner glass">
          <span className="l-banner-ico"><Phone size={14} /></span>
          <div>
            <small>ORBY · now</small>
            <b>Instinct is calling</b>
            <span>“It's 7. Time to call your mom.”</span>
          </div>
        </div>
        <div className="l-ring">
          <b>Instinct</b>
          <small>{stage === 3 ? '0:02' : 'calling you…'}</small>
          <div className="l-ring-orb">
            <Character agent="instinct" mood={stage === 3 ? 'speaking' : 'ringing'} size={140} />
          </div>
          <div className="l-ring-btns">
            <span className="end"><PhoneDown size={20} /></span>
            <span className="answer"><Phone size={20} /></span>
          </div>
        </div>
      </div>
    </div>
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

function Faq({ q, children }: { q: string; children: ReactNode }) {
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

const Tick = () => (
  <span className="l-tick">
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  </span>
)

function GitHubMark({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.52-1.33-1.28-1.69-1.28-1.69-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.68 0-1.26.45-2.28 1.19-3.08-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.8 1.19 1.82 1.19 3.08 0 4.41-2.69 5.38-5.26 5.67.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5Z" />
    </svg>
  )
}

// ---- motion helpers -----------------------------------------------------------------------

// Buttons lean toward the cursor a little.
function Magnetic({ children }: { children: ReactNode }) {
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
          <span className="h-line"><SplitWords text="You already text your agent." /></span>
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

function Float({ className, depth, r, delay, children }: { className: string; depth: number; r: number; delay: number; children: ReactNode }) {
  return (
    <div className={`h-float ${className}`} style={{ '--depth': depth, '--r': `${r}deg`, '--delay': `${delay}ms` } as CSSProperties}>
      <div className="h-float-in glass">{children}</div>
    </div>
  )
}
