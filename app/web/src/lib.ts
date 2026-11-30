// API client, WebRTC call session, push and ring helpers.

export type Agent = { id: string; name: string; connected: boolean; rules_sent?: boolean }
export type Ringing = { id: string; agent: string; preview: string; at: string }
export type CallRow = {
  id: string
  agent: string
  direction: 'outgoing' | 'incoming'
  status: string
  preview: string
  created_at: string
  connected_at: string | null
  ended_at: string | null
}
export type TeachStatus = { state: 'waiting' | 'done' | 'error'; text?: string; voice?: boolean; error?: string; at: string }
export type AppState = {
  taught: Record<string, string> | null
  teaching: Record<string, TeachStatus> | null
  bridge_online: boolean
  agents: Agent[] | null
  ringing: Ringing | null
  calls: CallRow[]
  push_key: string
}

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new HttpError(res.status, (data as { error?: string }).error || `Request failed (${res.status})`)
  return data as T
}

// ---- the call ---------------------------------------------------------------------

export type CallPhase = 'connecting' | 'ringing' | 'listening' | 'thinking' | 'speaking' | 'ended' | 'failed'
export type Line = { who: 'you' | 'agent'; text: string }

type Handlers = {
  onPhase: (p: CallPhase) => void
  onLine: (l: Line) => void
  onError: (msg: string) => void
  onHeard?: (reaction: string) => void
}

const waitForIce = (pc: RTCPeerConnection, ms: number) =>
  new Promise<void>((resolve) => {
    if (pc.iceGatheringState === 'complete') return resolve()
    const done = () => {
      pc.removeEventListener('icegatheringstatechange', check)
      resolve()
    }
    const check = () => pc.iceGatheringState === 'complete' && done()
    pc.addEventListener('icegatheringstatechange', check)
    setTimeout(done, ms)
  })

export class CallSession {
  private pc?: RTCPeerConnection
  private stream?: MediaStream
  private ping?: number
  private ended = false
  readonly audio: HTMLAudioElement
  callId = ''

  constructor(private h: Handlers) {
    // Made inside the tap that starts the call, so iOS lets it play sound.
    this.audio = document.createElement('audio')
    this.audio.autoplay = true
    this.audio.setAttribute('playsinline', '')
    document.body.appendChild(this.audio)
    this.audio.play().catch(() => {})
  }

  async start(agent: string, incomingId?: string) {
    this.h.onPhase('connecting')
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      })
    } catch {
      throw new Error('Microphone access is needed for calls.')
    }
    if (this.ended) return this.cleanup()

    const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] })
    this.pc = pc
    this.stream.getTracks().forEach((t) => pc.addTrack(t, this.stream!))
    pc.ontrack = (e) => {
      this.audio.srcObject = e.streams[0] ?? new MediaStream([e.track])
      this.audio.play().catch(() => {})
    }
    const dc = pc.createDataChannel('chat', { ordered: true })
    dc.onopen = () => {
      this.ping = window.setInterval(() => dc.readyState === 'open' && dc.send('ping: ' + Date.now()), 1000)
    }
    dc.onmessage = (e) => {
      try {
        const msg = JSON.parse(e.data)
        const ac = msg && msg.agent_call
        if (!ac) return
        if (ac.type === 'state') this.h.onPhase(ac.state as CallPhase)
        else if (ac.type === 'you') this.h.onLine({ who: 'you', text: ac.text })
        else if (ac.type === 'agent' && ac.text) this.h.onLine({ who: 'agent', text: ac.text })
        else if (ac.type === 'heard') this.h.onHeard?.(ac.text)
      } catch {
        /* not ours */
      }
    }
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') {
        this.h.onError("The call dropped. Your Mac and phone couldn't stay connected.")
        this.hangup()
      } else if (pc.connectionState === 'closed' || pc.connectionState === 'disconnected') {
        if (pc.connectionState === 'closed') this.hangup()
      }
    }

    const offer = await pc.createOffer()
    await pc.setLocalDescription(offer)
    await waitForIce(pc, 2500)
    if (this.ended) return this.cleanup()

    const answer = await api<{ call_id: string; sdp: string; type: RTCSdpType }>('POST', '/api/call', {
      agent,
      sdp: pc.localDescription!.sdp,
      type: pc.localDescription!.type,
      incoming_id: incomingId ?? '',
    })
    this.callId = answer.call_id
    if (this.ended) return this.cleanup()
    await pc.setRemoteDescription({ type: answer.type, sdp: answer.sdp })
  }

  setMuted(muted: boolean) {
    this.stream?.getAudioTracks().forEach((t) => (t.enabled = !muted))
  }

  hangup() {
    if (this.ended) return
    this.ended = true
    this.cleanup()
    this.h.onPhase('ended')
  }

  private cleanup() {
    if (this.ping) clearInterval(this.ping)
    this.stream?.getTracks().forEach((t) => t.stop())
    try {
      this.pc?.close()
    } catch {
      /* already closed */
    }
    this.audio.srcObject = null
    this.audio.remove()
  }
}

// ---- push notifications ------------------------------------------------------------------

export const isStandalone = () =>
  window.matchMedia('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true
export const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent)
export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window

function b64ToBytes(b64: string) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4)
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(raw, (c) => c.charCodeAt(0))
}

export async function registerSW() {
  if (!('serviceWorker' in navigator)) return null
  try {
    return await navigator.serviceWorker.register('/sw.js')
  } catch {
    return null
  }
}

export async function pushEnabled(): Promise<boolean> {
  if (!pushSupported() || Notification.permission !== 'granted') return false
  const reg = await navigator.serviceWorker.ready
  return !!(await reg.pushManager.getSubscription())
}

export async function enablePush(publicKey: string) {
  const perm = await Notification.requestPermission()
  if (perm !== 'granted') throw new Error('Notifications were not allowed.')
  const reg = await navigator.serviceWorker.ready
  let sub = await reg.pushManager.getSubscription()
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) })
  await api('POST', '/api/push/subscribe', sub.toJSON())
}

// ---- ringtone (in-app, while the incoming screen is open) -------------------------------

export class Ringtone {
  private ctx?: AudioContext
  private timer?: number
  start() {
    try {
      this.ctx = new AudioContext()
    } catch {
      return
    }
    const ring = () => {
      const ctx = this.ctx!
      const t0 = ctx.currentTime
      for (const [i, f] of [[0, 784], [0.18, 988], [0.36, 1175], [0.9, 784], [1.08, 988], [1.26, 1175]] as const) {
        const o = ctx.createOscillator()
        const g = ctx.createGain()
        o.type = 'sine'
        o.frequency.value = f
        g.gain.setValueAtTime(0, t0 + i)
        g.gain.linearRampToValueAtTime(0.12, t0 + i + 0.02)
        g.gain.exponentialRampToValueAtTime(0.001, t0 + i + 0.3)
        o.connect(g).connect(ctx.destination)
        o.start(t0 + i)
        o.stop(t0 + i + 0.32)
      }
    }
    ring()
    this.timer = window.setInterval(ring, 3000)
  }
  stop() {
    if (this.timer) clearInterval(this.timer)
    this.ctx?.close().catch(() => {})
  }
}

// ---- formatting ------------------------------------------------------------------------------

export function ago(iso: string) {
  const t = new Date(iso.endsWith('Z') ? iso : iso + 'Z').getTime()
  const s = Math.max(0, (Date.now() - t) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  return `${Math.floor(s / 86400)}d ago`
}

export function duration(a: string | null, b: string | null) {
  if (!a || !b) return ''
  const s = Math.round((new Date(b + (b.endsWith('Z') ? '' : 'Z')).getTime() - new Date(a + (a.endsWith('Z') ? '' : 'Z')).getTime()) / 1000)
  if (s <= 0) return ''
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
