// API client, types, push helpers, sounds, and the call client (turn
// recording in the browser, replies played or read aloud).

export type User = { id: number; email: string; name: string; avatar: string; mode: 'natural' | 'fast'; onboarded: boolean; guest?: boolean }
export type Agent = { id: number; kind: string; name: string; handle: string; rules_version: number }
export type Relay = {
  paired: boolean
  connected: boolean
  hostname: string
  version: string
  messages_access: boolean
  chat_found: boolean
  message_count: number
  error: string
  status_at: string
  known?: string[] // known agents (kinds) whose chat is on this Mac
}
export type Ringing = { id: string; agent_id?: number; agent: string; name: string; preview: string; at: string }
export type CallRow = {
  id: string
  agent: string
  direction: 'outgoing' | 'incoming'
  status: string
  preview: string
  mode: string
  created_at: string
  connected_at: string | null
  ended_at: string | null
}
export type Me = {
  signed_in: boolean
  user?: User
  agent?: Agent | null
  agents?: Agent[]
  rules_ok?: boolean
  relay?: Relay
  ringing?: Ringing | null
  active_call?: { id: string; mode: string } | null
  calls?: CallRow[]
  push_key?: string
  fast_ready?: boolean
}

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new HttpError(res.status, (data as { error?: string }).error || `Request failed (${res.status})`)
  return data as T
}

// ---- device helpers ---------------------------------------------------------------------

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

// ---- formatting ------------------------------------------------------------------------------

const toDate = (iso: string) => new Date(iso.endsWith('Z') ? iso : iso + 'Z')

export function ago(iso: string) {
  const s = Math.max(0, (Date.now() - toDate(iso).getTime()) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  return `${Math.floor(s / 86400)}d ago`
}

export function duration(a: string | null, b: string | null) {
  if (!a || !b) return ''
  const s = Math.round((toDate(b).getTime() - toDate(a).getTime()) / 1000)
  if (s <= 0) return ''
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

// ---- sounds -----------------------------------------------------------------------------------

let sharedCtx: AudioContext | null = null
/** The one AudioContext; create it inside a tap so iOS lets it make sound. */
export function audioCtx() {
  if (!sharedCtx || sharedCtx.state === 'closed') {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    sharedCtx = new Ctx()
  }
  if (sharedCtx.state === 'suspended') sharedCtx.resume().catch(() => {})
  return sharedCtx
}

function tone(freqs: number[], at: number, len: number, vol: number) {
  const ctx = audioCtx()
  for (const f of freqs) {
    const o = ctx.createOscillator()
    const g = ctx.createGain()
    o.type = 'sine'
    o.frequency.value = f
    g.gain.setValueAtTime(0, at)
    g.gain.linearRampToValueAtTime(vol / freqs.length, at + 0.03)
    g.gain.setValueAtTime(vol / freqs.length, at + len - 0.05)
    g.gain.linearRampToValueAtTime(0, at + len)
    o.connect(g).connect(ctx.destination)
    o.start(at)
    o.stop(at + len + 0.02)
  }
}

/** Repeats a sound until stopped: ringback, thinking ticks, ringtone. */
export class Loop {
  private timer?: number
  constructor(private play: () => void, private every: number) {}
  start() {
    if (this.timer) return
    this.play()
    this.timer = window.setInterval(this.play, this.every)
  }
  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
  }
}

export const ringback = () => new Loop(() => tone([440, 480], audioCtx().currentTime, 2, 0.12), 6000)
export const thinkingTicks = () =>
  new Loop(() => {
    const t = audioCtx().currentTime
    tone([660], t, 0.09, 0.05)
    tone([880], t + 0.2, 0.07, 0.04)
  }, 3000)
export const ringtone = () =>
  new Loop(() => {
    const t = audioCtx().currentTime
    ;[784, 988, 1175, 784, 988, 1175].forEach((f, i) => tone([f], t + i * 0.18 + (i > 2 ? 0.36 : 0), 0.28, 0.1))
  }, 3000)

// ---- recording your turns ------------------------------------------------------------------------

function encodeWav(samples: Float32Array, rate: number) {
  const buf = new ArrayBuffer(44 + samples.length * 2)
  const v = new DataView(buf)
  const w = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)))
  w(0, 'RIFF')
  v.setUint32(4, 36 + samples.length * 2, true)
  w(8, 'WAVE')
  w(12, 'fmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true)
  v.setUint16(22, 1, true)
  v.setUint32(24, rate, true)
  v.setUint32(28, rate * 2, true)
  v.setUint16(32, 2, true)
  v.setUint16(34, 16, true)
  w(36, 'data')
  v.setUint32(40, samples.length * 2, true)
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true)
  }
  return new Blob([buf], { type: 'audio/wav' })
}

function resample(input: Float32Array, from: number, to: number) {
  if (from === to) return input
  const ratio = from / to
  const out = new Float32Array(Math.floor(input.length / ratio))
  for (let i = 0; i < out.length; i++) {
    const x = i * ratio
    const i0 = Math.floor(x)
    const i1 = Math.min(i0 + 1, input.length - 1)
    out[i] = input[i0] + (input[i1] - input[i0]) * (x - i0)
  }
  return out
}

/**
 * Listens to the mic and cuts it into turns: a turn starts when you speak and
 * ends after ~1.3 s of quiet. A slowly adapting noise floor keeps it working
 * in a quiet room and a noisy one. Paused while the agent talks.
 */
export class TurnRecorder {
  onTurn: (wav: Blob, secs: number) => void = () => {}
  onSpeaking: (speaking: boolean) => void = () => {}
  paused = false
  private node?: ScriptProcessorNode
  private src?: MediaStreamAudioSourceNode
  private rate = 48000
  private floor = 0.008
  private speaking = false
  private loudFor = 0
  private quietFor = 0
  private chunks: Float32Array[] = []
  private preroll: Float32Array[] = []
  private voiced = 0

  start(stream: MediaStream) {
    const ctx = audioCtx()
    this.rate = ctx.sampleRate
    this.src = ctx.createMediaStreamSource(stream)
    this.node = ctx.createScriptProcessor(2048, 1, 1)
    this.node.onaudioprocess = (e) => this.process(new Float32Array(e.inputBuffer.getChannelData(0)))
    this.src.connect(this.node)
    this.node.connect(ctx.destination) // required for onaudioprocess to fire; the output stays silent
  }

  stop() {
    this.node?.disconnect()
    this.src?.disconnect()
    this.reset()
  }

  setPaused(p: boolean) {
    this.paused = p
    if (p) this.reset()
  }

  private reset() {
    if (this.speaking) this.onSpeaking(false)
    this.speaking = false
    this.chunks = []
    this.preroll = []
    this.loudFor = this.quietFor = this.voiced = 0
  }

  private process(buf: Float32Array) {
    const secs = buf.length / this.rate
    if (this.paused) return
    let sum = 0
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i]
    const rms = Math.sqrt(sum / buf.length)
    const threshold = Math.max(0.012, this.floor * 3.2)
    const loud = rms > threshold
    if (!this.speaking) {
      this.floor = this.floor * 0.97 + Math.min(rms, 0.05) * 0.03 // learn the room
      this.preroll.push(buf)
      while (this.preroll.length * secs > 0.45) this.preroll.shift()
      this.loudFor = loud ? this.loudFor + secs : 0
      if (this.loudFor >= 0.12) {
        this.speaking = true
        this.chunks = [...this.preroll]
        this.preroll = []
        this.quietFor = 0
        this.voiced = this.loudFor
        this.onSpeaking(true)
      }
      return
    }
    this.chunks.push(buf)
    if (loud) {
      this.quietFor = 0
      this.voiced += secs
    } else {
      this.quietFor += secs
    }
    const total = this.chunks.length * secs
    if (this.quietFor >= 1.3 || total >= 60) {
      const keep = this.chunks
      const voiced = this.voiced
      this.speaking = false
      this.chunks = []
      this.loudFor = this.quietFor = this.voiced = 0
      this.onSpeaking(false)
      if (voiced < 0.35) return // a cough or a click
      const all = new Float32Array(keep.reduce((n, c) => n + c.length, 0))
      let o = 0
      for (const c of keep) {
        all.set(c, o)
        o += c.length
      }
      const trimmed = all.subarray(0, Math.max(0, all.length - Math.floor(this.rate * 0.9))) // drop most of the trailing quiet
      const pcm = resample(trimmed, this.rate, 16000)
      this.onTurn(encodeWav(pcm, 16000), pcm.length / 16000)
    }
  }
}

// ---- the call --------------------------------------------------------------------------------------

export type CallPhase = 'connecting' | 'ringing' | 'listening' | 'thinking' | 'speaking' | 'ended'
export type Line = { who: 'you' | 'agent'; text: string }
type CallEvent = { seq: number; type: string; state?: string; text?: string; audio?: string }

type Handlers = {
  onPhase: (p: CallPhase) => void
  onLine: (l: Line) => void
  onHeard: () => void
  onUserSpeaking: (s: boolean) => void
  onNotice: (msg: string) => void
  onEnded: (err?: string) => void
}

/** Unlock speech and audio playback on iOS: must run inside the tap that starts the call. */
export function unlockAudio(audio: HTMLAudioElement) {
  audioCtx()
  try {
    const u = new SpeechSynthesisUtterance(' ')
    u.volume = 0
    speechSynthesis.speak(u)
  } catch {
    /* no speech synthesis */
  }
  audio.muted = true
  audio
    .play()
    .catch(() => {})
    .finally(() => {
      audio.pause()
      audio.muted = false
    })
}

export class CallClient {
  id = ''
  mode: 'natural' | 'fast' = 'natural'
  private es?: EventSource
  private stream?: MediaStream
  private rec = new TurnRecorder()
  private ring = ringback()
  private ticks = thinkingTicks()
  private queue: { audio?: string; text?: string }[] = []
  private playing = false
  private pendingSpeak?: number
  private ended = false
  private muted = false
  private agentVoice?: SpeechSynthesisVoice

  constructor(private h: Handlers, private audio: HTMLAudioElement) {}

  async start(incomingId?: string) {
    this.h.onPhase('connecting')
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      })
    } catch {
      return this.finish('Microphone access is needed for calls.')
    }
    if (this.ended) return this.cleanup()
    let res: { id: string; mode: 'natural' | 'fast' }
    try {
      res = await api('POST', '/api/calls', { incoming_id: incomingId ?? '' })
    } catch (e) {
      return this.finish((e as Error).message)
    }
    this.id = res.id
    this.mode = res.mode
    if (this.ended) {
      api('POST', `/api/calls/${this.id}/end`).catch(() => {})
      return this.cleanup()
    }
    this.pickVoice()
    this.rec.onSpeaking = (s) => this.h.onUserSpeaking(s)
    this.rec.onTurn = (wav, secs) => this.sendTurn(wav, secs)
    this.rec.start(this.stream)
    this.es = new EventSource(`/api/calls/${this.id}/events`)
    this.es.onmessage = (m) => this.onEvent(JSON.parse(m.data) as CallEvent)
  }

  private pickVoice() {
    const pick = () => {
      const vs = speechSynthesis.getVoices().filter((v) => v.lang.startsWith('en'))
      this.agentVoice =
        vs.find((v) => /Samantha|Ava|Allison|Google US English|Natural/i.test(v.name)) ?? vs.find((v) => v.default) ?? vs[0]
    }
    try {
      pick()
      speechSynthesis.onvoiceschanged = pick
    } catch {
      /* no voices */
    }
  }

  private onEvent(e: CallEvent) {
    switch (e.type) {
      case 'state':
        if (e.state === 'ringing') this.ring.start()
        else this.ring.stop()
        if (e.state === 'thinking') this.ticks.start()
        else this.ticks.stop()
        if (e.state === 'speaking' || e.state === 'ended') return // "speaking" is shown when audio actually plays
        if (this.playing) return
        this.h.onPhase(e.state as CallPhase)
        break
      case 'you':
        this.h.onLine({ who: 'you', text: e.text ?? '' })
        break
      case 'heard':
        this.h.onHeard()
        break
      case 'agent':
        this.ring.stop()
        this.ticks.stop()
        if (e.text) this.h.onLine({ who: 'agent', text: e.text })
        if (e.audio) {
          if (this.pendingSpeak) {
            // a voice note right after its text: play the voice, skip reading the text
            clearTimeout(this.pendingSpeak)
            this.pendingSpeak = undefined
          }
          this.enqueue({ audio: e.audio })
        } else if (e.text) {
          if (this.mode === 'fast') this.enqueue({ text: e.text })
          else {
            // natural mode: the agent may follow its text with a voice note; give it 4 s
            const text = e.text
            this.pendingSpeak = window.setTimeout(() => {
              this.pendingSpeak = undefined
              this.enqueue({ text })
            }, 4000)
          }
        }
        break
      case 'error':
        if (e.text === 'missed') this.enqueue({ text: "Sorry, I didn't catch that. Could you say it again?" })
        else if (e.text) this.h.onNotice(e.text)
        break
      case 'ended':
        this.finish()
        break
    }
  }

  private enqueue(item: { audio?: string; text?: string }) {
    this.queue.push(item)
    if (!this.playing) this.playNext()
  }

  private playNext() {
    const item = this.queue.shift()
    if (!item || this.ended) {
      this.playing = false
      this.rec.setPaused(this.muted)
      if (!this.ended) this.h.onPhase('listening')
      return
    }
    this.playing = true
    this.rec.setPaused(true) // don't record the agent's own voice
    this.h.onPhase('speaking')
    const next = () => window.setTimeout(() => this.playNext(), 350)
    if (item.audio) {
      this.audio.src = item.audio
      this.audio.onended = next
      this.audio.onerror = next
      this.audio.play().catch(next)
    } else if (item.text) {
      try {
        const u = new SpeechSynthesisUtterance(item.text)
        if (this.agentVoice) u.voice = this.agentVoice
        u.rate = 1.04
        u.onend = next
        u.onerror = next
        speechSynthesis.speak(u)
      } catch {
        next()
      }
    }
  }

  private async sendTurn(wav: Blob, secs: number) {
    if (this.ended || !this.id) return
    try {
      const r = await fetch(`/api/calls/${this.id}/turn?secs=${secs.toFixed(1)}`, {
        method: 'POST',
        body: wav,
        headers: { 'Content-Type': 'audio/wav' },
      })
      if (!r.ok) throw new Error()
    } catch {
      this.h.onNotice("Your last sentence didn't send. Say it again?")
    }
  }

  setMuted(m: boolean) {
    this.muted = m
    this.stream?.getAudioTracks().forEach((t) => (t.enabled = !m))
    this.rec.setPaused(m || this.playing)
  }

  hangup() {
    if (this.id && !this.ended) api('POST', `/api/calls/${this.id}/end`).catch(() => {})
    this.finish()
  }

  private finish(err?: string) {
    if (this.ended) return
    this.ended = true
    this.cleanup()
    this.h.onPhase('ended')
    this.h.onEnded(err)
  }

  private cleanup() {
    this.es?.close()
    this.ring.stop()
    this.ticks.stop()
    if (this.pendingSpeak) clearTimeout(this.pendingSpeak)
    try {
      speechSynthesis.cancel()
    } catch {
      /* ignore */
    }
    this.audio.pause()
    this.rec.stop()
    this.stream?.getTracks().forEach((t) => t.stop())
  }
}
