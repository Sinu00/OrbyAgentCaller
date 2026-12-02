import { useEffect, useState } from 'react'
import { Character, lookFor } from './components/Character'
import { ArrowIn, ArrowOut, Bell, Bolt, Gear, Laptop, Phone, Plus, Share, Waves } from './components/Icons'
import { ago, api, duration, enablePush, isIOS, isStandalone, pushEnabled, pushSupported, type Me } from './lib'
import { AGENTS, Backdrop, SOON_WHY } from './ui'

export function Home({ me, refresh, onCall, onSetup, say }: {
  me: Me
  refresh: () => void
  onCall: () => void
  onSetup: (step: 'agent' | 'mac') => void
  say: (m: string) => void
}) {
  const [pushOn, setPushOn] = useState<boolean | null>(null)
  const [settings, setSettings] = useState(false)
  const agent = me.agent!
  const r = me.relay!
  const ready = r.connected && r.messages_access && r.chat_found
  const mode = me.user!.mode
  const hue = lookFor(agent.kind).hue

  useEffect(() => {
    pushEnabled().then(setPushOn)
  }, [])

  const setMode = async (m: 'natural' | 'fast') => {
    await api('PUT', '/api/settings', { mode: m }).catch((e) => say(e.message))
    refresh()
  }
  const turnOnPush = async () => {
    try {
      await enablePush(me.push_key!)
      setPushOn(true)
      await api('POST', '/api/push/test')
    } catch (e) {
      say((e as Error).message)
    }
  }

  const calls = (me.calls ?? []).filter((c) => c.status !== 'connecting').slice(0, 6)
  const lastCall = calls.find((c) => c.status === 'ended')
  const status = !r.paired ? 'Mac not connected' : !r.connected ? 'Mac offline' : !r.messages_access ? 'Mac needs access' : !r.chat_found ? 'Chat not found' : 'Ready'

  return (
    <>
      <Backdrop hue={hue} />
      <main className="screen stagger fit home">
        <div className="topbar">
          <span className="chip glass">
            <span className={`dot ${ready ? 'on' : ''}`} />
            <Laptop size={15} /> {ready ? r.hostname || 'Mac connected' : status}
          </span>
          <button className="icon-btn glass" aria-label="Settings" onClick={() => setSettings(true)}>
            <Gear size={20} />
          </button>
        </div>

        <AgentRow me={me} refresh={refresh} say={say} onAdd={() => onSetup('agent')} />

        <section className="agent-card glass hero-card">
          <div className="portrait">
            <Character agent={agent.kind} mood={ready ? 'idle' : 'off'} size={210} />
          </div>
          <h2 className="name">{agent.name}</h2>
          <p className="handle">{agent.handle}</p>
          <div className="segmented" role="radiogroup" aria-label="Call mode">
            <button role="radio" aria-checked={mode === 'natural'} className={mode === 'natural' ? 'on' : ''} onClick={() => setMode('natural')}>
              <Waves size={16} /> Natural
            </button>
            <button
              role="radio"
              aria-checked={mode === 'fast'}
              className={mode === 'fast' ? 'on' : ''}
              onClick={() => (me.fast_ready ? setMode('fast') : say('Fast mode isn’t available on this server yet.'))}
            >
              <Bolt size={16} /> Fast
            </button>
          </div>
          <p className="mode-note">
            {mode === 'natural'
              ? `${agent.name} hears your voice and answers in its own. Any language.`
              : 'Text both ways, read aloud. About twice as quick.'}
          </p>
          <div className="rule" />
          <div className="line">
            <small>{lastCall ? 'Last call' : me.rules_ok ? 'Ready' : 'First call'}</small>
            {lastCall
              ? `${ago(lastCall.created_at)}${duration(lastCall.connected_at, lastCall.ended_at) ? ' · ' + duration(lastCall.connected_at, lastCall.ended_at) : ''}`
              : me.rules_ok
                ? 'Give it a few seconds to think on each reply.'
                : `Your first call teaches ${agent.name} how calls work.`}
          </div>
        </section>

        <button className="cta big call-cta" disabled={!ready} onClick={onCall}>
          <Phone size={22} /> Call {agent.name}
        </button>

        {!ready && (
          <div className="notice glass">
            <Laptop size={22} />
            <p>
              {!r.paired ? (
                <><b>Connect your Mac</b> so calls can reach {agent.name}.</>
              ) : !r.connected ? (
                <><b>Your Mac is offline.</b> Wake it up; the relay reconnects by itself.</>
              ) : !r.messages_access ? (
                <><b>The relay needs Full Disk Access</b> to read Messages. {r.error}</>
              ) : (
                <><b>No chat with {agent.handle}</b> on {r.hostname || 'your Mac'}. Check the number.</>
              )}
            </p>
            <button className="small" onClick={() => onSetup(!r.chat_found && r.messages_access ? 'agent' : 'mac')}>
              Fix
            </button>
          </div>
        )}
        {isIOS() && !isStandalone() && (
          <div className="notice glass">
            <Share size={22} />
            <p>
              <b>Add to Home Screen</b> so {agent.name} can call you. Tap Share, then “Add to Home Screen”.
            </p>
          </div>
        )}
        {(isStandalone() || !isIOS()) && pushSupported() && pushOn === false && (
          <div className="notice glass">
            <Bell size={22} />
            <p>
              <b>Let {agent.name} call you.</b> Get a notification when it rings.
            </p>
            <button className="small" onClick={turnOnPush}>
              Turn on
            </button>
          </div>
        )}

        <p className="section-label">Recent</p>
        <div className="history glass">
          {calls.length === 0 && <p className="empty">No calls yet. Your first one is a tap away.</p>}
          {calls.map((c) => {
            const missed = c.status === 'missed' || c.status === 'declined' || c.status === 'failed'
            const label =
              c.status === 'missed' ? 'Missed call' : c.status === 'declined' ? 'Declined' : c.status === 'failed' ? "Didn't connect" : c.status === 'ringing' ? 'Ringing…' : c.direction === 'incoming' ? 'Called you' : 'You called'
            return (
              <div key={c.id} className={`history-row ${missed ? 'missed' : ''}`}>
                <span className="glyph">{c.direction === 'incoming' ? <ArrowIn size={18} /> : <ArrowOut size={18} />}</span>
                <span className="what">
                  <span>{agent.name}</span>
                  <small>
                    {label}
                    {c.mode === 'fast' ? ' · fast' : ''}
                    {c.preview ? ` · ${c.preview}` : ''}
                  </small>
                </span>
                <span className="when">{duration(c.connected_at, c.ended_at) || ago(c.created_at)}</span>
              </div>
            )
          })}
        </div>
      </main>
      {settings && <Settings me={me} refresh={refresh} close={() => setSettings(false)} onSetup={onSetup} say={say} />}
    </>
  )
}

function Settings({ me, refresh, close, onSetup, say }: {
  me: Me
  refresh: () => void
  close: () => void
  onSetup: (step: 'agent' | 'mac') => void
  say: (m: string) => void
}) {
  const r = me.relay!
  const agent = me.agent!
  return (
    <div className="sheet-wrap" onClick={close}>
      <div className="sheet glass enter" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Settings">
        <div className="sheet-grab" />
        <h2 className="sheet-title">Settings</h2>

        {(me.agents ?? [agent]).map((a) => (
          <AgentSetting key={a.id} a={a} calling={a.id === agent.id} canRemove={(me.agents?.length ?? 1) > 1} refresh={refresh} />
        ))}
        <div className="sheet-row">
          <div>
            <b>Add an agent</b>
            <small>Instinct or Dots. More are coming soon</small>
          </div>
          <button className="small" onClick={() => { close(); onSetup('agent') }}>Add</button>
        </div>

        <div className="sheet-row">
          <div>
            <b>Mac relay</b>
            <small>
              {!r.paired ? 'Not connected' : r.connected ? `Online${r.hostname ? ` · ${r.hostname}` : ''}${r.version ? ` · v${r.version}` : ''}` : 'Offline'}
            </small>
          </div>
          <button className="small" onClick={() => { close(); onSetup('mac') }}>{r.paired ? 'Set up again' : 'Connect'}</button>
        </div>

        <div className="sheet-row">
          <div>
            <b>Call rules</b>
            <small>{me.rules_ok ? `${agent.name} knows how calls work` : 'Taught on your next call'}</small>
          </div>
          {me.rules_ok && (
            <button
              className="small"
              onClick={async () => {
                await api('POST', '/api/agent/resend-rules').catch(() => {})
                say(`${agent.name} will get the call rules on your next call.`)
                refresh()
              }}
            >
              Resend
            </button>
          )}
        </div>

        {me.user!.guest ? (
          <div className="sheet-row">
            <div>
              <b>Save your account</b>
              <small>Keep your setup if you change phones</small>
            </div>
            <a className="small" href="/auth/google" style={{ display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}>
              Use Google
            </a>
          </div>
        ) : (
          <div className="sheet-row">
            <div>
              <b>{me.user!.name || 'Your account'}</b>
              <small>{me.user!.email}</small>
            </div>
            <button
              className="small"
              onClick={async () => {
                await api('POST', '/api/signout').catch(() => {})
                location.href = '/'
              }}
            >
              Sign out
            </button>
          </div>
        )}

        {r.paired && (
          <button
            className="link-btn danger"
            onClick={async () => {
              await api('DELETE', '/api/relay').catch(() => {})
              say('Your Mac was disconnected. To remove the relay from it, run: ~/.agent-call/agent-call-relay uninstall')
              refresh()
              close()
            }}
          >
            Disconnect my Mac
          </button>
        )}
        <p className="tiny center">
          Orby is open source · <a href="https://github.com/Sinu00/OrbyAgentCaller" target="_blank" rel="noreferrer">GitHub</a>
        </p>
      </div>
    </div>
  )
}

// ---- your agents: Instinct · Dots · Muse (soon) · Other (soon) ------------------------------------

function AgentRow({ me, refresh, say, onAdd }: { me: Me; refresh: () => void; say: (m: string) => void; onAdd: () => void }) {
  const agents = me.agents?.length ? me.agents : me.agent ? [me.agent] : []
  const select = async (id: number) => {
    if (id === me.agent?.id) return
    try {
      await api('POST', `/api/agents/${id}/select`)
      refresh()
    } catch (e) {
      say((e as Error).message)
    }
  }
  // the fixed lineup, plus any agent added before "Other" became "soon"
  const extra = agents.filter((a) => !AGENTS.some((x) => x.ready && x.kind === a.kind))
  return (
    <div className="agent-row" role="list">
      {AGENTS.filter((x) => x.ready).map((x) => {
        const mine = agents.find((a) => a.kind === x.kind)
        if (!mine) {
          return (
            <button key={x.kind} role="listitem" className="agent-dot add" onClick={onAdd} aria-label={`Add ${x.name}`}>
              <span className="agent-dot-orb"><Character agent={x.kind} mood="idle" size={44} /><b className="agent-dot-plus"><Plus size={12} /></b></span>
              <span className="agent-dot-name">{x.name}</span>
            </button>
          )
        }
        return (
          <button key={x.kind} role="listitem" className={`agent-dot ${mine.id === me.agent?.id ? 'on' : ''}`} onClick={() => select(mine.id)} aria-pressed={mine.id === me.agent?.id}>
            <span className="agent-dot-orb"><Character agent={mine.kind} mood="idle" size={44} /></span>
            <span className="agent-dot-name">{mine.name}</span>
          </button>
        )
      })}
      {extra.map((a) => (
        <button key={a.id} role="listitem" className={`agent-dot ${a.id === me.agent?.id ? 'on' : ''}`} onClick={() => select(a.id)}>
          <span className="agent-dot-orb"><Character agent={a.kind} mood="idle" size={44} /></span>
          <span className="agent-dot-name">{a.name}</span>
        </button>
      ))}
      {AGENTS.filter((x) => !x.ready).map((x) => (
        <button key={x.kind} role="listitem" className="agent-dot soon" onClick={() => say(SOON_WHY[x.kind] ?? 'Coming soon.')}>
          <span className="agent-dot-orb"><Character agent={x.kind} mood="off" size={44} /><em>Soon</em></span>
          <span className="agent-dot-name">{x.name}</span>
        </button>
      ))}
    </div>
  )
}

function AgentSetting({ a, calling, canRemove, refresh }: { a: { id: number; kind: string; name: string; handle: string }; calling: boolean; canRemove: boolean; refresh: () => void }) {
  const [sure, setSure] = useState(false)
  return (
    <div className="sheet-row">
      <Character agent={a.kind} mood="idle" size={36} />
      <div>
        <b>{a.name}{calling ? ' · selected' : ''}</b>
        <small>{a.handle}</small>
      </div>
      {canRemove && (
        <button
          className="small"
          onClick={async () => {
            if (!sure) {
              setSure(true)
              window.setTimeout(() => setSure(false), 3000)
              return
            }
            await api('DELETE', `/api/agents/${a.id}`).catch(() => {})
            refresh()
          }}
        >
          {sure ? 'Remove?' : 'Remove'}
        </button>
      )}
    </div>
  )
}
