import { useEffect, type CSSProperties } from 'react'
import { Character } from './components/Character'
import { ArrowRight, Bell, Laptop, Phone, Waves } from './components/Icons'
import { count, Faq, GITHUB, GitHubMark, LINKEDIN, Magnetic } from './Landing'
import { Backdrop } from './ui'
import './landing.css'

// orby.craftit.here/call-instinct: a plain guide for people searching
// "how to call Instinct" / "speak to Instinct". Its title, description and
// structured data are set by the server for this path (frontend.go).

export function CallInstinct({ signedIn }: { signedIn: boolean }) {
  useEffect(() => {
    count('visit')
    document.title = 'How to call Instinct (and talk to it out loud) · Orby'
    // reveal on scroll, like the landing page
    const io = new IntersectionObserver(
      (entries) => entries.forEach((e) => e.isIntersecting && (e.target.classList.add('in'), io.unobserve(e.target))),
      { rootMargin: '0px 0px -10% 0px', threshold: 0.1 },
    )
    document.querySelectorAll('.ci [data-reveal]').forEach((el) => io.observe(el))
    return () => io.disconnect()
  }, [])

  const start = () => {
    if (!signedIn) count('try')
    location.href = signedIn ? '/app' : '/app?start=1'
  }

  return (
    <>
      <Backdrop />
      <div className="landing ci">
        <nav className="l-nav scrolled">
          <div className="l-nav-in">
            <a href="/" className="l-logo">
              <Character agent="instinct" mood="idle" size={30} />
              <span>Orby</span>
            </a>
            <Magnetic>
              <button className="l-btn cream sm" onClick={start}>{signedIn ? 'Open Orby' : 'Try Orby'}</button>
            </Magnetic>
          </div>
        </nav>

        <header className="ci-hero">
          <div className="ci-orb l-fade"><Character agent="instinct" mood="ringing" size={150} /></div>
          <span className="l-kicker l-fade" style={{ '--d': '120ms' } as CSSProperties}>Guide</span>
          <h1 className="ci-title l-fade" style={{ '--d': '200ms' } as CSSProperties}>How to call Instinct</h1>
          <p className="ci-lead l-fade" style={{ '--d': '320ms' } as CSSProperties}>
            Instinct lives in your messages. With Orby you can call it like a phone call, talk out loud in any language, and let it ring you back. Here's how to set it up in about two minutes.
          </p>
          <div className="ci-answer glass l-fade" style={{ '--d': '440ms' } as CSSProperties}>
            <b>The short version</b>
            <ol>
              <li>Open <b>orby.craftit.here</b> on your iPhone and tap <b>Try Orby</b>.</li>
              <li>On your Mac, open <b>orby.craftit.here/mac</b> and type the 4-letter code your phone shows.</li>
              <li>Tap <b>Call Instinct</b> and start talking.</li>
            </ol>
          </div>
        </header>

        <section className="l-section">
          <div className="l-head" data-reveal>
            <span className="l-kicker">Step by step</span>
            <h2 className="l-h2">Call Instinct from your iPhone</h2>
          </div>
          <div className="ci-steps">
            <div className="ci-step glass" data-reveal>
              <span className="ci-n">1</span>
              <Phone size={22} />
              <h3>Open Orby on your iPhone</h3>
              <p>Go to orby.craftit.here in Safari, tap Try Orby, and add it to your Home Screen so Instinct can ring you. No sign-up needed.</p>
            </div>
            <div className="ci-step glass" data-reveal style={{ '--d': '100ms' } as CSSProperties}>
              <span className="ci-n">2</span>
              <Laptop size={22} />
              <h3>Connect your Mac</h3>
              <p>Instinct texts you through iMessage, which runs on your Mac. Open orby.craftit.here/mac, type the code, paste one line in Terminal and allow Messages access. Orby finds your Instinct chat by itself.</p>
            </div>
            <div className="ci-step glass" data-reveal style={{ '--d': '200ms' } as CSSProperties}>
              <span className="ci-n">3</span>
              <Waves size={22} />
              <h3>Tap Call Instinct</h3>
              <p>Talk like you would on a phone call. Your voice reaches Instinct as a voice note in your usual chat, and Instinct answers in its own voice.</p>
            </div>
          </div>
        </section>

        <section className="l-section ci-split">
          <div data-reveal>
            <span className="l-kicker">What it's like</span>
            <h2 className="l-h2 sm">Speak to Instinct in your own language</h2>
            <p className="l-p">
              In Natural mode Instinct hears your real voice, so English, Malayalam or a mix all work. Fast mode turns your words into text and reads Instinct's reply aloud, about twice as quick.
            </p>
            <p className="l-p">
              Be ready for a short pause: Instinct thinks for 10 to 25 seconds before it answers, more like a walkie-talkie than an instant call. It's the same Instinct and the same chat, so it remembers what you talked about.
            </p>
          </div>
          <div data-reveal style={{ '--d': '120ms' } as CSSProperties}>
            <span className="l-kicker">Calls go both ways</span>
            <h2 className="l-h2 sm">Let Instinct call you</h2>
            <p className="l-p">
              When Instinct has something for you, like a reminder, your phone shows <b>“📞 Instinct is calling”</b>. Tap it and Instinct tells you out loud. A message from Instinct that starts with 📞 always rings.
            </p>
            <p className="ci-chip glass"><Bell size={15} /> Allow notifications during setup to get these calls.</p>
          </div>
        </section>

        <section className="l-section l-faq-wrap">
          <div className="l-head" data-reveal>
            <span className="l-kicker">Questions</span>
            <h2 className="l-h2">Calling Instinct: FAQ</h2>
          </div>
          <div className="l-faq" data-reveal>
            <Faq q="Can I call Instinct without a Mac?">
              Not with Orby yet. Instinct texts you over iMessage, which only runs on Apple computers, so a small helper on your Mac passes your call along.
            </Faq>
            <Faq q="Does Instinct know it's me?">
              Yes. Orby uses your own Messages chat with Instinct, so the call comes from you, with your history.
            </Faq>
            <Faq q="Can I talk to Instinct in Malayalam or other languages?">
              Yes. In Natural mode your actual voice goes to Instinct, so any language it understands works.
            </Faq>
            <Faq q="Is it free?">Orby is free and open source. Your Instinct plan still applies.</Faq>
            <Faq q="Is Orby made by Instinct?">
              No. Orby is an independent project and isn't affiliated with or endorsed by Instinct. Instinct may offer its own ways to call it; Orby works through the chat you already have.
            </Faq>
          </div>
        </section>

        <section className="l-final" data-reveal>
          <h2 className="l-h2 xl">Ready to call Instinct?</h2>
          <p className="l-p center">Setup takes about two minutes.</p>
          <Magnetic>
            <button className="l-btn cream lg" onClick={start}>
              {signedIn ? 'Open Orby' : 'Try Orby'} <ArrowRight size={20} />
            </button>
          </Magnetic>
        </section>

        <footer className="l-foot">
          <a href="/" className="l-logo"><Character agent="instinct" mood="idle" size={24} /> Orby</a>
          <span>
            Independent project, not affiliated with Instinct · Built by <a href={LINKEDIN} target="_blank" rel="noreferrer">Muhammed Sinan</a> · <a href={GITHUB} target="_blank" rel="noreferrer"><GitHubMark size={13} /> GitHub</a>
          </span>
        </footer>
      </div>
    </>
  )
}
