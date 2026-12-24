import { useId } from 'react'

// An orientation sketch. The shoot frames themselves always use the real scene.
export function VenueArt({ place }: { place: string }) {
  const id = useId()
  const [light, mid, deep] =
    place === 'glass'
      ? ['#fff2c9', '#8abcc5', '#214859']
      : place === 'hall'
        ? ['#fff0d1', '#df9b71', '#642d36']
        : ['#ffead7', '#ae9ecb', '#463961']
  const beam = Array.from({ length: 9 }, (_, i) => i)
  return (
    <svg className="ex-art" viewBox="0 0 400 244" preserveAspectRatio="xMidYMid slice" aria-hidden>
      <defs>
        <linearGradient id={id} x2=".95" y2=".45">
          <stop stopColor={light} />
          <stop offset=".92" stopColor={mid} />
        </linearGradient>
        <linearGradient id={id + 'f'} x2="0" y2="1">
          <stop stopColor={mid} />
          <stop offset="1" stopColor={light} />
        </linearGradient>
      </defs>
      <path fill={'url(#' + id + ')'} d="M0 0H400V244H0Z" />
      <path fill={'url(#' + id + 'f)'} d="M0 151H400V244H0Z" />
      {beam.map((i) => (
        <path key={i} stroke={deep} opacity=".16" d={'M240 143L' + (i * 116 - 250) + ' 244'} />
      ))}
      {place === 'glass' ? (
        <>
          <circle cx="105" cy="84" r="36" fill={light} opacity=".9" />
          <path fill={mid} opacity=".45" d="M0 146v-45l34 10v-15h12v9h37v12l54 6v-21h12v18l20-6v37H0Z" />
          <path fill={light} opacity=".8" d="M0 180L183 148H240L366 244H0Z" />
          <g fill={deep}>
            {[22, 106, 166, 207, 237, 259].map((x, i) => (
              <path key={x} d={'M' + x + ' 0 v' + (180 - i * 6) + ' h' + (7 - i) + ' V0Z'} />
            ))}
            <path d="M0 51L286 111V114L0 57ZM0 180L280 141V144L0 187ZM0 0H400V85H288L58 0Z" />
            <path opacity=".7" d="M264 0L283 142H291V0ZM310 0V153H330V0ZM358 0V174H400V0Z" />
          </g>
          <path d="M0 169L350 135M0 29L280 106" stroke={deep} strokeWidth="2" opacity=".65" />
          <path
            fill={mid}
            opacity=".62"
            d="M28 180L164 244H134L18 184ZM112 169L330 244H286L103 169ZM172 160L400 205V222L164 161Z"
          />
        </>
      ) : place === 'hall' ? (
        <>
          <path fill={deep} opacity=".62" d="M0 0H400L246 105H175Z" />
          {[0, 1].map((side) => (
            <g key={side} transform={side ? 'translate(400 0) scale(-1 1)' : ''}>
              {[0, 74, 124, 156, 174].map((x, i) => (
                <g key={i}>
                  <path
                    fill={deep}
                    d={'M' + x + ' 0h' + (48 - i * 11) + 'V' + (197 - 12 * i) + 'H' + x + 'Z'}
                  />
                  <path
                    fill={light}
                    opacity=".73"
                    d={'M' + x + ' 0v' + (197 - 12 * i) + 'l' + (13 - i * 3) + ' -3V0Z'}
                  />
                </g>
              ))}
            </g>
          ))}
          <path
            fill={deep}
            opacity=".45"
            d="M0 236L276 164L292 166L45 244H0ZM173 244L360 199H400L316 244Z"
          />
        </>
      ) : (
        <>
          <path fill={deep} d="M0 0H400L280 70H114Z" />
          {beam.map((i) => (
            <path key={i} d={'M' + i * 58 + ' 0L209 119'} stroke={light} opacity=".65" strokeWidth="3" />
          ))}
          <path d="M0 26L164 100V151L0 199ZM400 36L262 105V149L400 208Z" fill={deep} />
          {[0, 1].map((i) => (
            <g key={i} transform={i ? 'translate(400 0) scale(-1 1)' : ''}>
              <path fill={light} d="M0 60L150 112V122L0 92Z" />
              <path fill={mid} d="M30 191V101L75 110V177ZM102 170V120L119 123V167Z" />
            </g>
          ))}
          <path d="M164 72H262V97H164Z" fill={deep} />
          <path d="M177 84H238M230 78L238 84L230 90" fill="none" stroke={light} strokeWidth="2" />
        </>
      )}
      {[63, 85, 137, 257, 283, 308, 319, 370].map((x, i) => (
        <g
          key={i}
          opacity=".45"
          fill={deep}
          transform={
            'translate(' + x + ' ' + (157 + (i % 3) * 5) + ') scale(' + (0.54 + (i % 3) * 0.1) + ')'
          }
        >
          <circle cy="-39" r="4.4" />
          <path d="M-4 -34L-7 -19L-4 -16L-2 0H0L1 -14L4 0H6L5 -18L7 -22L4 -34Z" />
        </g>
      ))}
      <path d="M191 201L305 244H353L206 198Z" fill={deep} opacity=".45" />
      <g transform="translate(199 131)" fill="#152d39">
        <path d="M-8 -22Q-13 -14 -8 -5L-10 -3L-17 2L-21 24L-37 41Q-11 41 -6 30L-4 42L-11 66L-18 71L-6 71L1 53L7 34L11 47L17 66L12 70H25L20 62L18 40L15 16L11 5L21 14L15 23L20 26L27 15L13 -1L6 -4L5 -9L10 -10L7 -20Q3 -31 -8 -22Z" />
        <path
          d="M-4 -17Q-17 -18 -21 -10T-49 -5Q-18 2 -15 -7T-4 -11M6 -3Q-24 4 -40 27T-85 26Q-45 51 -28 27T8 1"
          fill="#cf583e"
        />
        <path d="M-9 2L11 21L13 20L-7 1Z" fill={light} />
      </g>
    </svg>
  )
}
