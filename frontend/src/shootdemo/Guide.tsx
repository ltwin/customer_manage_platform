import { useId } from 'react'
import type { Shot } from './data.ts'

// A framing diagram. No image is generated or written to the 3D scene.
const scales: Record<string, number> = { 特写: 5.35, 半身: 1.91, 全身: 1, 远景: 0.51, 空镜: 0, 细节: 0 }
export function Guide({ shot }: { shot: Shot }) {
  const id = useId()
  const size = scales[shot.guide] ?? 1
  const x = shot.anchor === '靠左' ? 100 : shot.anchor === '靠右' ? 200 : 150
  const top = shot.guide === '远景' ? 89 : shot.guide === '特写' ? -12 : 14
  return (
    <div className="v8-frame sp-diagram">
      <svg
        viewBox="0 0 300 200"
        role="img"
        aria-label={shot.guide + '构图示意'}
        preserveAspectRatio="xMidYMid meet"
      >
        <defs>
          <linearGradient id={id} x1="0" y1="1" x2="1" y2="0">
            <stop stopColor="#b8c9c8" />
            <stop stopColor="#eee9dc" offset="1" />
          </linearGradient>
          <linearGradient id={id + 'a'}>
            <stop stopColor="#34474b" />
            <stop stopColor="#658082" offset="1" />
          </linearGradient>
        </defs>
        <path fill={'url(#' + id + ')'} d="M0 0H300V200H0Z" />
        <circle cx={x > 150 ? 64 : 232} cy="59" r="29" fill="#fff7db" />
        <path fill="#b2c3bf" d="M0 64L46 99L76 95L110 118L162 96L206 104L264 76L300 70V155H0Z" />
        <path fill="#92abaa" d="M0 106L67 122L119 115L180 121L260 96L300 100V143H0Z" />
        <path fill="#a8bbba" d="M0 141H300V200H0Z" />
        <path fill="#839d9e" d="M0 152L123 161L195 151L300 157V200H0Z" />
        <path d="M0 142H300 M0 161L300 186 M300 163L0 193" stroke="#d5ded7" strokeWidth=".7" fill="none" />
        {size > 0 && (
          <g
            transform={`translate(${x},${top}) scale(${x > 150 ? -size : size} ${size})`}
            fill={'url(#' + id + 'a)'}
          >
            <ellipse cx="-19" cy="171" rx="39" ry="2" fill="#4a6160" opacity=".32" />
            <path d="M-6 18C-15 12 -12 0 -2 0 C6 -1 9 4 9 8 L12 13 L9 14 L9 19 Q8 22 3 21 L4 27 Q7 29 18 31 L11 53 L10 67 L15 87 L21 126 L18 163 L26 168 Q29 172 14 171 L10 168 L9 130 L-3 98 L-12 128 L-24 164 L-19 170 H-36 L-31 161 L-26 124 L-18 81 L-11 67 L-16 48 L-21 33 L-8 27 Z" />
            <path d="M-18 32 Q-23 33 -26 42 L-35 63 L-21 83 L-13 84 L-15 77 L-25 62 L-14 43Z M16 31 Q21 34 22 43 L24 59 L38 42 L40 34 L44 36 L43 45 L24 72 Q18 76 16 64 L11 40Z" />
            <path d="M-8 26 Q-12 17 -18 26 Q-30 35 -37 30 Q-23 49 -8 26" fill="#475e60" />
            <path
              d="M0 4Q-9 6 -4 15 M-4 23L2 26M-10 31L1 34L12 32M-15 78L10 79"
              fill="none"
              stroke="#bdcbc1"
              strokeWidth=".65"
            />
          </g>
        )}
        {shot.guide === '细节' && (
          <g transform={`translate(${x},100)`} stroke="#34474b" fill="none">
            <circle r="60" strokeWidth="4" />
            <circle r="50" />
            <path d="M-60 0H60M0 -60V60" />
            <path d="M-26 35L-2 -8L27 -34L8 7Z" fill="#455e60" />
          </g>
        )}
        <path
          stroke="#fcfffe"
          strokeOpacity=".65"
          strokeWidth=".65"
          d="M100 0V200M200 0V200M0 66.67H300M0 133.33H300"
        />
        <path
          stroke="white"
          strokeWidth="1.4"
          fill="none"
          d="M9 23V9H23M277 9H291V23M291 177V191H277M23 191H9V177"
        />
      </svg>
    </div>
  )
}
export function Composition({ shot, change }: { shot: Shot; change: (patch: Partial<Shot>) => void }) {
  return (
    <div className="sp-composition">
      {shot.guide ? <Guide shot={shot} /> : <div className="sp-none">选一个景别开始构图</div>}
      <div className="sp-quick" aria-label="景别">
        {Object.keys(scales).map((g) => (
          <button key={g} aria-pressed={shot.guide === g} onClick={() => change({ guide: g })}>
            {g}
          </button>
        ))}
      </div>
      {shot.guide && shot.guide !== '空镜' && (
        <div className="sp-quick" aria-label="主体位置">
          {['靠左', '居中', '靠右'].map((a) => (
            <button
              key={a}
              aria-pressed={(shot.anchor || '居中') === a}
              onClick={() => change({ anchor: a })}
            >
              {a}
            </button>
          ))}
        </div>
      )}
      <small>构图示意 · 只记录景别和主体位置，姿态在 3D 场景中调整</small>
    </div>
  )
}
