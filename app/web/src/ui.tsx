import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Character, type Mood } from './components/Character'
import { Check, Copy } from './components/Icons'

export const AGENTS: { kind: string; name: string; blurb: string; ready: boolean; handle?: string }[] = [
  { kind: 'instinct', name: 'Instinct', blurb: 'The assistant you text on WhatsApp or iMessage', ready: true, handle: '+16505056934' },
  { kind: 'dots', name: 'Dots', blurb: "OpenAI's agent on iMessage", ready: true },
  { kind: 'muse', name: 'Muse', blurb: "Meta's agent (WhatsApp, coming later)", ready: false },
  { kind: 'other', name: 'Other', blurb: 'More agents on iMessage (coming soon)', ready: false },
]

export function Backdrop({ hue }: { hue?: string }) {
  return (
    <>
      <div className="backdrop" style={{ '--agent-hue': hue } as CSSProperties}>
        <i />
        <i />
        <i />
        <i />
      </div>
      <div className="backdrop-fade" />
      <div className="grain" />
    </>
  )
}

export function Dots() {
  return (
    <span className="thinking-dots">
      <i />
      <i />
      <i />
    </span>
  )
}

export function CopyBox({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="cmd">
      <code>{text}</code>
      <button
        className="small"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text)
          } catch {
            /* older browsers: the text is selectable */
          }
          setCopied(true)
          setTimeout(() => setCopied(false), 1800)
        }}
      >
        {copied ? <Check size={16} /> : <Copy size={16} />} {copied ? 'Copied' : label}
      </button>
    </div>
  )
}

export function CheckRow({ state, title, detail }: { state: 'done' | 'wait' | 'todo' | 'warn'; title: string; detail?: ReactNode }) {
  return (
    <div className={`check-row ${state}`}>
      <span className="check-mark">{state === 'done' ? <Check size={15} /> : state === 'warn' ? '!' : state === 'wait' ? <i className="spin" /> : null}</span>
      <div>
        <b>{title}</b>
        {detail && <p>{detail}</p>}
      </div>
    </div>
  )
}

// Orby as a guide: a big orb whose eyes follow your finger, that wiggles when
// you tap it, and says each step in its own words.
const BOOPS = ['Hehe, that tickles.', 'Hi again!', "I'm listening.", 'Boop!', 'Almost there, promise.']

export function Guide({ say, mood = 'idle', size = 190, agent = 'instinct' }: { say: ReactNode; mood?: Mood; size?: number; agent?: string }) {
  const ref = useRef<HTMLButtonElement>(null)
  const [look, setLook] = useState<{ x: number; y: number }>()
  const [boops, setBoops] = useState(0)
  const [reacting, setReacting] = useState(false)

  useEffect(() => {
    let frame = 0
    let idle = 0
    const follow = (x: number, y: number) => {
      const el = ref.current
      if (!el) return
      const r = el.getBoundingClientRect()
      const dx = (x - (r.left + r.width / 2)) / (window.innerWidth / 2)
      const dy = (y - (r.top + r.height / 2)) / (window.innerHeight / 2)
      frame ||= requestAnimationFrame(() => {
        frame = 0
        setLook({ x: Math.max(-1, Math.min(1, dx)), y: Math.max(-1, Math.min(1, dy)) })
      })
      clearTimeout(idle)
      idle = window.setTimeout(() => setLook(undefined), 2500)
    }
    const onMove = (e: PointerEvent) => follow(e.clientX, e.clientY)
    const onTouch = (e: TouchEvent) => e.touches[0] && follow(e.touches[0].clientX, e.touches[0].clientY)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('touchstart', onTouch, { passive: true })
    window.addEventListener('touchmove', onTouch, { passive: true })
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('touchstart', onTouch)
      window.removeEventListener('touchmove', onTouch)
      cancelAnimationFrame(frame)
      clearTimeout(idle)
    }
  }, [])

  const boop = () => {
    setBoops((b) => b + 1)
    setReacting(true)
    navigator.vibrate?.(12)
    window.setTimeout(() => setReacting(false), 1400)
  }

  return (
    <div className="guide">
      <button
        ref={ref}
        className={`guide-orb ${boops ? (boops % 2 ? 'boop-a' : 'boop-b') : ''}`}
        style={{ '--gx': look?.x ?? 0, '--gy': look?.y ?? 0, '--gs': `${size}px` } as CSSProperties}
        onClick={boop}
        aria-label="Orby"
      >
        <span className="guide-glow" />
        <Character agent={agent} mood={reacting ? 'speaking' : mood} size={size} look={look} />
      </button>
      <div className="guide-bubble glass" key={reacting ? `boop${boops}` : 'say'}>
        {reacting ? BOOPS[(boops - 1) % BOOPS.length] : say}
      </div>
    </div>
  )
}

// Why an agent isn't available yet (shown when someone taps it).
export const SOON_WHY: Record<string, string> = {
  muse: 'Muse lives on WhatsApp. Orby works through iMessage today, so Muse is coming soon.',
  other: 'More agents are coming soon. Today Orby works with Instinct and Dots.',
}
