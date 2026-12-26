import type { Sampled as Meter } from '../shootstudio/spot.ts'
import { meterLabel } from '../shootdemo/meter.ts'
export function Exposure({ sample }: { sample: Meter }) {
  const max = Math.max(...sample.bins)
  return (
    <div
      className="sd-meter"
      title="光影预览 · 按全图显示亮度取样。≤ 5 为近黑，≥ 250 为近白。亮背景、反光也在统计内。"
    >
      <svg viewBox="0 0 96 24" aria-label="预演亮度分布" role="img">
        {sample.bins.map((n, i) => {
          const height = 23 * Math.sqrt(n / max)
          return (
            <rect
              key={i}
              x={i * 3}
              y={24 - height}
              width={2.5}
              height={height}
              fill={i >= 31 && sample.bright >= 5 ? '#e09949' : 'currentColor'}
            />
          )
        })}
      </svg>
      <span>{meterLabel(sample)}</span>
      {sample.regions && (
        <span
          className="ss-spots"
          title="按角色骨骼投影附近的一小块像素取中位值，范围 0–255。可能含遮挡和背景，不能换算成现场闪光功率。"
        >
          局部估算　{sample.regions}
        </span>
      )}
      {sample.bright >= 5 ? (
        <strong>放大看脸和浅色衣料是否还有层次</strong>
      ) : (
        sample.dark >= 35 && <strong>请核对暗部细节</strong>
      )}
    </div>
  )
}
