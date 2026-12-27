// Only draw an inferred key direction when the text names a camera side.
// Never substitute guessed distances, wattage or elevation for measured facts.
export function LightGuide({ light }: { light: string }) {
  const direction = light.match(
    /(?:相机|镜头|机位|摄影师)(?:的)?(左|右)(前|后)?(?:方|侧)?(?:约)?\s*(\d{1,2})?/,
  )
  if (!direction) return null
  const a = ((direction[3] ? Number(direction[3]) : 45) * Math.PI) / 180
  const x = 132 + (direction[1] === '左' ? -1 : 1) * Math.sin(a) * 68
  const y = 70 + (direction[2] === '后' ? -1 : 1) * Math.cos(a) * 68
  return (
    <figure className="rs-light">
      <svg viewBox="0 0 264 174" role="img" aria-label="建议主光方位俯视图">
        <circle
          cx="132"
          cy="70"
          r="66"
          fill="none"
          stroke="currentColor"
          opacity=".23"
          strokeDasharray="3 4"
        />
        <path d="M132 80V146" stroke="currentColor" opacity=".45" />
        <path d={'M' + x + ' ' + y + ' L132 70'} stroke="#cc914a" strokeWidth="2" />
        <circle cx="132" cy="70" r="10" fill="currentColor" />
        <circle cx={x} cy={y} r="7" fill="#cc914a" />
        <rect x="121" y="140" width="22" height="13" rx="3" fill="currentColor" />
        <g fill="currentColor" fontSize="11" textAnchor="middle">
          <text x="132" y="51">
            主体
          </text>
          <text x="132" y="168">
            机位
          </text>
          <text x={x + (x < 132 ? -25 : 25)} y={y + 4}>
            主光
          </text>
        </g>
      </svg>
      <figcaption>主光方向建议 · 距离与高度待试灯</figcaption>
    </figure>
  )
}
