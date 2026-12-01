import { useEffect, useRef, useState } from 'react'
import { Check, Copy } from './components/Icons'
import { api } from './lib'
import { Backdrop, Dots, Guide } from './ui'

// orby.craftit.here/mac: the Mac half of setup. Type the code your phone
// shows, paste one command in Terminal, allow Messages access. Everything is
// copied and pasted on this Mac, so nothing has to travel between devices.

type Info = { paired: boolean; connected?: boolean; messages_access?: boolean; hostname?: string; command?: string }

const FDA_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles'

export function MacSetup() {
  const [code, setCode] = useState('')
  const [info, setInfo] = useState<Info | null>(null)
  const [err, setErr] = useState('')
  const [copied, setCopied] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (code.length < 4) return
    api<Info>('GET', `/api/mac/${code}`)
      .then((i) => {
        setInfo(i)
        setErr('')
      })
      .catch((e) => {
        setErr((e as Error).message)
        setCode('')
        input.current?.focus()
      })
  }, [code])

  // follow along while Terminal and System Settings do their part
  const done = !!(info?.paired && info.messages_access)
  useEffect(() => {
    if (!info || done) return
    const t = window.setInterval(() => {
      api<Info>('GET', `/api/mac/${code}`).then((i) => setInfo((old) => ({ ...old, ...i }))).catch(() => {})
    }, 2000)
    return () => clearInterval(t)
  }, [!!info, done, code]) // eslint-disable-line react-hooks/exhaustive-deps

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(info!.command!)
    } catch {
      /* the command is selectable */
    }
    setCopied(true)
    window.setTimeout(() => setCopied(false), 2500)
  }

  const stage = !info ? 'code' : done ? 'done' : info.paired && info.connected ? 'access' : 'install'

  return (
    <>
      <Backdrop />
      <main className="mac" key={stage}>
        {stage === 'code' && (
          <>
            <Guide mood="listening" size={170} say={<>Hi from your phone! Type the code it shows.</>} />
            <h1 className="mac-title">Enter the code from your phone</h1>
            <label className="mac-code" onClick={() => input.current?.focus()}>
              {[0, 1, 2, 3].map((i) => (
                <span key={i} className={`glass ${i === code.length ? 'at' : ''}`}>{code[i] ?? ''}</span>
              ))}
              <input
                ref={input}
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4))}
                autoFocus
                autoComplete="off"
                spellCheck={false}
                aria-label="Code from your phone"
              />
            </label>
            {err && <p className="err">{err}</p>}
          </>
        )}

        {stage === 'install' && (
          <>
            <Guide mood={info?.paired ? 'thinking' : 'speaking'} size={150} say={info?.paired ? 'Installing… almost there.' : 'Linked! Now one paste in Terminal.'} />
            <h1 className="mac-title">Copy this, then paste it in Terminal</h1>
            <div className="mac-cmd glass">
              <code>{info?.command}</code>
              <button className="cta" onClick={copy}>{copied ? <><Check size={18} /> Copied</> : <><Copy size={18} /> Copy</>}</button>
            </div>
            <div className="mac-keys">
              <div><span className="mac-n">1</span><span>Open Terminal:</span><kbd>⌘</kbd><kbd>Space</kbd><span>type <b>Terminal</b></span><kbd>Return</kbd></div>
              <div><span className="mac-n">2</span><span>Paste and run:</span><kbd>⌘</kbd><kbd>V</kbd><kbd>Return</kbd></div>
            </div>
            <div className="ob-status">{info?.paired ? <>Connecting<Dots /></> : <>Waiting for Terminal<Dots /></>}</div>
          </>
        )}

        {stage === 'access' && (
          <>
            <Guide mood="thinking" size={140} say="Last step! Let me read your chat so I can pass calls along." />
            <h1 className="mac-title">Turn on Messages access</h1>
            <div className="mac-fda">
              <ol>
                <li>In <b>System Settings</b> (it just opened), you're on <b>Full Disk Access</b>.</li>
                <li>Drag <b>agent-call-relay</b> from the Finder window into the list.</li>
                <li>Make sure its switch is <b>on</b>.</li>
              </ol>
              <div className="mac-window glass" aria-hidden>
                <div className="mac-bar"><i /><i /><i /><b>Full Disk Access</b></div>
                <div className="mac-row"><span className="mac-app t" />Terminal<em className="sw on" /></div>
                <div className="mac-row drop"><span className="mac-app r" />agent-call-relay<em className="sw anim" /></div>
                <span className="mac-drag">agent-call-relay</span>
              </div>
            </div>
            <a className="ob-link" href={FDA_URL}>Open Full Disk Access again</a>
            <div className="ob-status">Waiting for access<Dots /></div>
          </>
        )}

        {stage === 'done' && (
          <>
            <Guide mood="speaking" size={200} say="All done! Pick up your phone." />
            <h1 className="mac-title">Your Mac is ready <span className="ob-tick"><Check size={22} /></span></h1>
            <p className="mac-note">You can close this tab. Keep this Mac on and awake for calls.{info?.hostname ? ` (${info.hostname})` : ''}</p>
          </>
        )}
      </main>
    </>
  )
}
