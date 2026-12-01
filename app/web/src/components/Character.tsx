import { useId } from 'react'

// Each agent is a living glass orb: a glossy sphere with slow light moving
// inside, a soft rim, and two pill eyes that blink and react to the call.

export type Mood = 'idle' | 'ringing' | 'listening' | 'thinking' | 'speaking' | 'off'

export type AgentLook = {
  light: string // highlight
  mid: string // body
  deep: string // shadow side
  swirl: string // light moving inside
  hue: string // glow on calls and in the background
}

export const LOOKS: Record<string, AgentLook> = {
  instinct: { light: '#ffe2b8', mid: '#f08f52', deep: '#7c2c1d', swirl: '#ffd27a', hue: '#e98a4c' },
  dots: { light: '#dfeaff', mid: '#6f95e8', deep: '#1f2f66', swirl: '#9fe0ff', hue: '#7d9be0' },
  muse: { light: '#f3e0ff', mid: '#b07be6', deep: '#43205f', swirl: '#ffb3e6', hue: '#b583e0' },
  other: { light: '#e2f7f2', mid: '#55b3a4', deep: '#17423c', swirl: '#b8fff0', hue: '#5fb3a6' },
}

export const lookFor = (id: string): AgentLook => LOOKS[id] ?? LOOKS.instinct

const CSS = `
.orb { overflow: visible; }
.orb .orb-float { animation: orb-float 6s ease-in-out infinite; transform-origin: 100px 100px; }
@keyframes orb-float { 0%,100% { transform: translateY(0); } 50% { transform: translateY(-4px); } }
.orb.mood-ringing .orb-float { animation: orb-ring 1.1s ease-in-out infinite; }
@keyframes orb-ring { 0%,100% { transform: translateY(0) rotate(0); } 20% { transform: translateY(-6px) rotate(-4deg); } 40% { transform: translateY(0) rotate(3deg); } 60% { transform: translateY(-3px) rotate(-2deg); } }
.orb.mood-speaking .orb-body { animation: orb-pulse .42s ease-in-out infinite alternate; transform-origin: 100px 100px; }
@keyframes orb-pulse { from { transform: scale(0.985); } to { transform: scale(1.03); } }
.orb .orb-swirl { transform-origin: 100px 100px; animation: orb-spin 14s linear infinite; }
.orb.mood-thinking .orb-swirl { animation-duration: 4s; }
.orb.mood-speaking .orb-swirl { animation-duration: 6s; }
@keyframes orb-spin { to { transform: rotate(360deg); } }
.orb .orb-eyes { transition: transform 450ms cubic-bezier(.2,.8,.2,1); }
.orb .orb-eye { transform-box: fill-box; transform-origin: center; animation: orb-blink 5.4s infinite; }
.orb .orb-eye:nth-of-type(2) { animation-delay: 30ms; }
@keyframes orb-blink { 0%, 93%, 100% { transform: scaleY(1); } 95% { transform: scaleY(0.08); } }
.orb.mood-listening .orb-eye { animation-name: orb-blink-wide; }
@keyframes orb-blink-wide { 0%, 93%, 100% { transform: scaleY(1.12); } 95% { transform: scaleY(0.08); } }
.orb.mood-thinking .orb-eye { animation-name: orb-squint; }
@keyframes orb-squint { 0%, 100% { transform: scaleY(0.62); } 50% { transform: scaleY(0.5); } }
.orb .orb-ripple { transform-box: fill-box; transform-origin: center; opacity: 0; }
.orb.mood-speaking .orb-ripple, .orb.mood-ringing .orb-ripple { animation: orb-ripple 1.8s ease-out infinite; }
.orb .orb-ripple:nth-of-type(2) { animation-delay: .6s !important; }
.orb .orb-ripple:nth-of-type(3) { animation-delay: 1.2s !important; }
@keyframes orb-ripple { 0% { transform: scale(1); opacity: .45; } 100% { transform: scale(1.45); opacity: 0; } }
.orb .orb-satellite { transform-origin: 100px 100px; animation: orb-spin 2.4s linear infinite; }
.orb.mood-off .orb-body { filter: saturate(0.35) brightness(0.8); }
@media (prefers-reduced-motion: reduce) { .orb * { animation: none !important; } }
`

export function Character({ agent, mood = 'idle', size = 180, look }: { agent: string; mood?: Mood; size?: number; look?: { x: number; y: number } }) {
  const l = lookFor(agent)
  const id = useId().replace(/:/g, '')
  const off = mood === 'off'
  // where the eyes look
  const gaze = look ? `translate(${(look.x * 11).toFixed(1)}px,${(look.y * 9).toFixed(1)}px)` : mood === 'thinking' ? 'translate(9px,-9px)' : mood === 'listening' ? 'translate(0,2px)' : 'translate(0,0)'
  return (
    <svg className={`orb mood-${mood}`} width={size} height={size} viewBox="0 0 200 200" role="img" aria-label={agent}>
      <style>{CSS}</style>
      <defs>
        <radialGradient id={`${id}-body`} cx="34%" cy="30%" r="78%">
          <stop offset="0%" stopColor={l.light} />
          <stop offset="38%" stopColor={l.mid} />
          <stop offset="100%" stopColor={l.deep} />
        </radialGradient>
        <radialGradient id={`${id}-swirl`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={l.swirl} stopOpacity="0.95" />
          <stop offset="100%" stopColor={l.swirl} stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${id}-spec`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#fff" stopOpacity="0.9" />
          <stop offset="100%" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${id}-glow`} cx="50%" cy="50%" r="50%">
          <stop offset="55%" stopColor={l.hue} stopOpacity="0.55" />
          <stop offset="100%" stopColor={l.hue} stopOpacity="0" />
        </radialGradient>
        <filter id={`${id}-soft`} x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="9" />
        </filter>
        <filter id={`${id}-eyeglow`} x="-100%" y="-100%" width="300%" height="300%">
          <feGaussianBlur stdDeviation="2.2" result="b" />
          <feMerge>
            <feMergeNode in="b" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
        <clipPath id={`${id}-clip`}>
          <circle cx="100" cy="100" r="72" />
        </clipPath>
      </defs>

      {/* ripples while speaking / ringing */}
      <g fill="none" stroke={l.hue} strokeWidth="1.5">
        <circle className="orb-ripple" cx="100" cy="100" r="74" />
        <circle className="orb-ripple" cx="100" cy="100" r="74" />
        <circle className="orb-ripple" cx="100" cy="100" r="74" />
      </g>

      <g className="orb-float">
        {/* ambient glow */}
        {!off && <circle cx="100" cy="104" r="96" fill={`url(#${id}-glow)`} />}

        <g className="orb-body">
          <circle cx="100" cy="100" r="72" fill={`url(#${id}-body)`} />
          {/* light moving inside the glass */}
          <g clipPath={`url(#${id}-clip)`}>
            <g className="orb-swirl" filter={`url(#${id}-soft)`}>
              <ellipse cx="72" cy="128" rx="46" ry="26" fill={`url(#${id}-swirl)`} opacity="0.75" />
              <ellipse cx="138" cy="84" rx="30" ry="18" fill={`url(#${id}-swirl)`} opacity="0.5" />
            </g>
            {/* bottom bounce light + depth */}
            <ellipse cx="100" cy="168" rx="60" ry="22" fill={l.light} opacity="0.18" filter={`url(#${id}-soft)`} />
          </g>
          {/* glass rim and specular highlight */}
          <circle cx="100" cy="100" r="71.5" fill="none" stroke="#fff" strokeOpacity="0.38" strokeWidth="1.2" />
          <ellipse cx="74" cy="62" rx="30" ry="16" fill={`url(#${id}-spec)`} transform="rotate(-28 74 62)" />
          <ellipse cx="136" cy="150" rx="10" ry="5" fill="#fff" opacity="0.18" transform="rotate(-35 136 150)" />

          {/* eyes */}
          <g className="orb-eyes" style={{ transform: gaze }} filter={off ? undefined : `url(#${id}-eyeglow)`}>
            {off ? (
              <g stroke="#fff" strokeOpacity="0.85" strokeWidth="5" strokeLinecap="round">
                <line x1="76" y1="98" x2="90" y2="98" />
                <line x1="110" y1="98" x2="124" y2="98" />
              </g>
            ) : (
              <g fill="#fff">
                <rect className="orb-eye" x="78" y="80" width="12" height="30" rx="6" />
                <rect className="orb-eye" x="110" y="80" width="12" height="30" rx="6" />
              </g>
            )}
          </g>
        </g>

        {/* a small light orbiting while it thinks */}
        {mood === 'thinking' && (
          <g className="orb-satellite">
            <circle cx="100" cy="16" r="5" fill={l.light} filter={`url(#${id}-eyeglow)`} />
          </g>
        )}
      </g>
    </svg>
  )
}
