import { useState, type CSSProperties, type ReactNode } from 'react'
import { Check, Copy } from './components/Icons'

export const AGENTS = [
  { kind: 'instinct', name: 'Instinct', blurb: 'The assistant you text on WhatsApp or iMessage', ready: true },
  { kind: 'dots', name: 'Dots', blurb: "OpenAI's agent on iMessage", ready: true },
  { kind: 'muse', name: 'Muse', blurb: "Meta's agent (WhatsApp, coming later)", ready: false },
  { kind: 'other', name: 'Another agent', blurb: 'Any agent that texts you on iMessage', ready: true },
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
