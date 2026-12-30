import { meterStudio } from '../shootbinding/version.ts'
import { useStudio } from './session.ts'
import { Place } from './ResourceRack.tsx'
import {
  fitted,
  kitFor,
  modifierName,
  optics,
  modifiers,
  heads,
  dimensions,
  type Modifier,
  type Kit,
} from '../creative-scene/fixtures/catalog.ts'
import { Sun, Lightbulb, Contrast } from 'lucide-react'
import { useAssets } from './audition.ts'

const kits: [Exclude<Modifier, 'custom'>, string, Kit['head']?][] = [
  ['octa', '八角柔光箱'],
  ['strip', '条形柔光箱'],
  ['box', '矩形柔光箱'],
  ['dish', '雷达罩'],
  ['reflector', '标准罩'],
  ['bare', '裸灯头'],
  ['snoot', '束光筒'],
  ['bare', '外拍闪光灯', 'flash'],
  ['storm_bare', 'STORM 80c'],
  ['nova_box', 'NOVA II 1×1'],
]
if (meterStudio)
  kits.unshift(['reflector', '神牛 AD200', 'ad200'], ['reflector', '神牛 AD400Pro', 'ad400pro'])
function Preview({ id }: { id: Modifier | 'ad200' | 'ad400pro' }) {
  return <img draggable={false} alt="" src={new URL('./equipment/' + id + '.webp', import.meta.url).href} />
}
export function FixtureRack({ mounting }: { mounting: boolean }) {
  const { current } = useStudio()
  const a = useAssets()
  const lamp = current?.light,
    kit = fitted(lamp)
  const head = kit?.head ?? 'studio'
  const variants = modifiers.filter((id) => id !== 'custom' && (optics[id].heads as string[]).includes(head))
  return mounting ? (
    <div className="ph-rack fx-rack">
      <small>
        {lamp ? current?.name : '请选择灯具'}
        <br />
        {!lamp ? '也可拖到灯上' : kit ? heads[head] : '普通面光'}
      </small>
      {head === 'custom' && <small>自定义 IES 已包含配光，请先更换灯头。</small>}
      {variants.map(
        (id) =>
          id !== 'custom' && (
            <Place
              key={id}
              target={current?.id}
              item={{ kind: 'modifier', id }}
              title={modifierName(head, id)}
              detail={
                kit?.modifier === id && !a.showing
                  ? '已安装'
                  : dimensions(optics[id].width, optics[id].height)
              }
            >
              <Preview id={id} />
            </Place>
          ),
      )}
    </div>
  ) : (
    <div className="ph-rack fx-rack">
      {kits.map(([id, name, base]) => {
        const fixture = kitFor(id)
        if (base) fixture.head = base
        return (
          <Place
            key={name}
            title={name}
            item={{ kind: 'fixture', id: id === 'strip' ? 'strip' : 'soft', kit: fixture }}
            detail={
              optics[id].profile
                ? '厂商 IES'
                : base === 'ad200'
                  ? 'AD-S2 · 200 Ws'
                  : base === 'ad400pro'
                    ? '高效罩 · 400 Ws'
                    : base
                      ? '模拟输出'
                      : dimensions(optics[id].width, optics[id].height)
            }
          >
            <Preview id={base === 'ad200' || base === 'ad400pro' ? base : id} />
          </Place>
        )
      })}
      <Place item={{ kind: 'fixture', id: 'pair' }} title="冷暖双灯" detail="双色预设">
        <Contrast className="ph-icon-art" />
      </Place>
      <Place item={{ kind: 'fixture', id: 'point' }} title="点光源" detail="通用">
        <Sun className="ph-icon-art" />
      </Place>
      <Place item={{ kind: 'fixture', id: 'spot' }} title="聚光灯" detail="通用">
        <Lightbulb className="ph-icon-art" />
      </Place>
    </div>
  )
}
