import { Vector3, MathUtils, Euler, Matrix4 } from 'three'
import type { EvaluatedScene, SceneObject } from '../creative-scene/api.ts'
import { boneName } from '../creative-scene/pose/names.ts'
import { trackingOf, type TrackPoint } from '../creative-scene/rig/tracking.ts'
import { worldOf } from '../creative-scene/state/world.ts'
import { shutterLabel } from '../creative-scene/world/exposure.ts'
import { powerLabel } from '../creative-scene/fixtures/flash.ts'
import { fLabel, stops, type Meter } from '../creative-scene/fixtures/incident.ts'
import { opticOf } from '../creative-scene/fixtures/catalog.ts'

const html = (v: string) =>
  v.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
const metres = (d: number) => d.toFixed(2) + ' m'
const bearing = (x: number, z: number) => Math.round(MathUtils.radToDeg(Math.atan2(x, z)))

// Print the evaluated, currently visible setup. Do not serialize the
// document, scene IDs, URLs, profile data, or any script into the file.
export function fieldSheet(scene: EvaluatedScene, id: string, title: string, target: string, m: Meter) {
  const camera = scene.objects.find((o) => o.id === id)
  if (!camera?.camera) throw Error('请先选机位')
  const world = worldOf(scene.objects)
  const point = new Vector3().fromArray(m.point)
  const eye = new Vector3().setFromMatrixPosition(world(id))
  const front = eye.clone().sub(point).setY(0)
  if (front.lengthSq() < 1e-8) front.set(0, 0, 1)
  front.normalize()
  const side = new Vector3(front.z, 0, -front.x)
  const relative = (matrix: Matrix4) => {
    const at = new Vector3().setFromMatrixPosition(matrix)
    const delta = at.clone().sub(point)
    return { x: delta.dot(side), z: delta.dot(front), height: at.y }
  }
  const coordinate = (x: number, z: number) => {
    const n = bearing(x, z)
    if (Math.hypot(x, z) < 0.01) return '正上或正下'
    return n ? (n < 0 ? '左 ' : '右 ') + Math.abs(n) + '°' : '正前方'
  }
  const cam = relative(world(id))
  const rot = new Matrix4().extractRotation(world(id))
  const direction = new Vector3(0, 0, -1).transformDirection(rot)
  const roll = MathUtils.radToDeg(new Euler().setFromRotationMatrix(rot, 'YXZ').z)
  const targetName = (p: TrackPoint) => {
    const item = scene.objects.find(o => o.id === p.object_id)
    if (!item) return '原目标已移除'
    const parts = [html(item.name || '主体'), p.bone ? html(boneName(p.bone)) : '原点']
    const axes = [['左', '右'], ['下', '上'], ['后', '前']]
    const offsets = (p.offset_m ?? []).flatMap((n,i) =>
      Math.abs(n) < .0005 ? [] : [axes[i][n > 0 ? 1 : 0] + Number((Math.abs(n)*100).toFixed(1)) + ' cm'],
    )
    if (offsets.length) parts.push('沿主体轴向' + offsets.join('、'))
    return parts.join(' · ')
  }
  const tracking = (obj: SceneObject) => {
    const t = obj.tracking
    if (!t || !(t.target || t.focus)) return ''
    const rows: string[] = []
    if (t.disabled) return '<br><small>跟踪已暂停</small>'
    const error = trackingOf(obj)?.error
    if (error) return '<br><small>' + html(error) + '</small>'
    if (t.mode && t.target) {
      rows.push((obj.camera ? '取景跟踪 ' : '照向 ') + targetName(t.target))
      if (t.rotation_offset) rows.push('含手动偏转')
      if ((t.influence ?? 1) < 1) rows.push('权重 ' + Math.round(t.influence! * 100) + '%')
      if (obj.camera && !t.rotation_offset && (t.influence ?? 1) === 1) {
        const [x,y] = (t.anchor ?? [.5,.5]).map(n=>Number((n*100).toFixed(1)) + '%')
        rows.push('画幅左起 ' + x + '、上起 ' + y)
      }
      if (obj.light && t.roll_deg) rows.push('灯面旋转 ' + Number(t.roll_deg.toFixed(1)) + '°')
    }
    if (t.origin_m || t.basis) rows.push([t.origin_m && '跟随移动', t.basis && '跟随转身'].filter(Boolean).join('、'))
    if (t.focus && obj.camera) rows.push('对焦 ' + targetName(t.focus) + ' · ' + metres(obj.camera.focus ?? 0))
    return rows.length ? '<br><small>' + rows.join('<br>') + '</small>' : ''
  }
  const list = m.rows.map((r, i) => {
    const obj = scene.objects.find((o) => o.id === r.id)!
    const spec = obj.light!
    const kit = spec.fixture
    const cloth = kit?.cloth ?? opticOf(kit)?.cloth[0]
    const diffuser = cloth === undefined ? '' : ' · ' + ['无布', '单层布', '双层布'][cloth]
    const pos = relative(world(r.id))
    const out = r.step !== null ? powerLabel(r.step) : '强度 ' + Number(spec.intensity?.toFixed(2) ?? 1)
    const aim = new Vector3(0, 0, -1).transformDirection(world(r.id))
    const tilt = Math.round(-MathUtils.radToDeg(Math.asin(MathUtils.clamp(aim.y, -1, 1))))
    const off = aim.angleTo(point.clone().sub(new Vector3().setFromMatrixPosition(world(r.id))))
    const axis = spec.type === 'point' ? '' : ` · ${tilt >= 0 ? '俯' : '仰'} ${Math.abs(tilt)}°`
    const row = `<tr><td><b>${i + 1}　${html(r.name || '灯具')}</b><br>${html(r.model || spec.type)}<br><small>${html(r.modifier + diffuser)}</small>${tracking(obj)}</td>
     <td><b>${r.on ? out : '已关'}</b><br>${html((spec.color ?? '#ffffff').toLowerCase() === '#ffffff' ? '白光' : spec.color!)}<br><small>${html(r.source)}${r.scaled ? ' · 已缩放' : ''}</small></td>
     <td>${r.distance === null ? '远光源' : coordinate(pos.x, pos.z) + ' · ' + metres(r.distance) + '<br>高 ' + metres(pos.height)}${axis}
     ${spec.type !== 'point' && r.distance !== null ? '<br><small>偏离测光点 ' + Math.round(MathUtils.radToDeg(off)) + '°</small>' : ''}</td>
     <td>${!r.on ? '—' : r.occluded ? '遮挡' : r.h === 0 ? '背光' : fLabel(r.aperture)}</td></tr>`
    return { pos, row, on: r.on, show: r.distance !== null }
  })
  const max = Math.max(1, cam.z, ...list.filter((l) => l.show).map((l) => Math.hypot(l.pos.x, l.pos.z)))
  const step = 105 / max
  const map = (p: typeof cam) => [144 + p.x * step, 132 + p.z * step]
  const plan = list
    .map(({ pos, show, on }, i) => {
      if (!show) return ''
      const [x, y] = map(pos)
      return `<g opacity="${on ? 1 : 0.45}"><path d="M144 132 L${x} ${y}" stroke="#667785" stroke-dasharray="4 3"/><circle cx="${x}" cy="${y}" r="11" fill="#794214"/><text x="${x}" y="${y + 4}" fill="white">${i + 1}</text></g>`
    })
    .join('')
  const aimTo = m.toward === id ? '机位' : (m.rows.find((r) => r.id === m.toward)?.name ?? '所选灯')
  const c = camera.camera
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${html(title)} · 灯位单</title>
  <style>@page{size:A4;margin:15mm}*{box-sizing:border-box}body{margin:auto;padding:18px 0;width:min(94%,800px);font:14px/1.55 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;color:#222b35;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
  h1{line-height:1.3;font-size:25px;margin:7px 0}h2{font-size:17px;margin:14px 0 6px}header{display:flex;align-items:center;justify-content:space-between;border-bottom:2px solid #202834;padding-bottom:10px}section{display:flex;align-items:center;justify-content:space-between;gap:10px}
  small{font-size:12px;color:#4a5665}table{border-collapse:collapse;width:100%;text-align:left;font-size:13px}th,td{border-bottom:1px solid #b1bbc5;padding:9px 4px;vertical-align:top}td:first-child{width:33%}tr{break-inside:avoid}th{border-top:1px solid #21242a}aside{break-inside:avoid}svg{max-width:215px;width:35%;font-size:12px;text-anchor:middle}p{margin:6px 0 15px}.blank{height:46px;border-bottom:1px dotted #788995}strong{letter-spacing:.06em;color:#854813}
  @media(max-width:560px){section{display:block}svg{width:100%;display:block;margin:auto}table,small{font-size:11px}h1{font-size:20px}}@media print{body{width:100%;padding:0}svg{print-color-adjust:exact}}</style></head>
  <body><header><div><strong>摄影现场　 /　布光预演</strong><h1>${html(title)}</h1></div><small>混合光 · 模拟估算</small></header>
  <section><div><h2>${+(c.focal_mm ?? 35).toFixed(1)} mm　${html(c.aspect ?? '3:2')}　f/${m.f}　${shutterLabel(m.seconds)}　ISO ${m.iso}</h2>
  <p>镜头高 ${metres(eye.y)} · 到测光点 ${metres(eye.distanceTo(point))}<br>仰角 ${MathUtils.radToDeg(Math.asin(direction.y)).toFixed(1)}° · 滚转 ${roll.toFixed(1)}°${tracking(camera)}</p>
  <h2>${html(target)} · 平面表朝向${html(aimTo)}</h2>
  <p>受光点高 ${metres(point.y)} · 常亮及场地 ${Math.round(m.continuous / m.seconds)} lx<br>
  ${m.reason ? html(m.reason) : m.total ? '合计 ' + fLabel(m.aperture) + '　' + stops(m.offset!) + '　闪光占比 ' + Math.round(m.share * 100) + '%' : '无入射光'}</p></div>
  <svg viewBox="0 0 288 264" role="img" aria-label="灯位俯视示意">
   <g fill="none" stroke="#c0c9d0"><circle cx="144" cy="132" r="105"/><circle cx="144" cy="132" r="52.5"/><path d="M23 132H265M144 12V250"/></g>${plan}
   <circle cx="144" cy="132" r="6" fill="#222b35"/><rect x="135" y="${map(cam)[1] - 5}" width="18" height="10" rx="1" fill="#246889"/>
   <text x="144" y="261">深色点为受光点 · 蓝色为机位</text></svg></section>
  <table><thead><tr><th>灯具与装配</th><th>输出与光色</th><th>方位与灯距</th><th>单灯估算</th></tr></thead><tbody>${list.map((l) => l.row).join('')}</tbody></table>
  <aside><p><small>从受光点朝机位为 0°，左右以摄影师视角为准。灯距量到发光面中心，灯高量到地面。俯角从水平向下量。平面表 C250，普通同步假定 1/200 秒。入射估算不含反弹、模型遮挡和雾，复杂场地以实际试拍为准。轮廓灯在平面受光器背后时，需转向灯心另测。</small></p>
  <h2>现场复记</h2><div class="blank">日期及地点　　　　　　　　　机身与镜头　　　　　　　　　测光表</div>
  <div class="blank">关闪读数　　　　　　　　单灯读数　　　　　　　　　　合计读数</div>
  <div class="blank">附件与功率修正</div><div class="blank">灰卡与样片编号</div></aside></body></html>`
}

export function saveFieldSheet(content: string, frame: number) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/html;charset=utf-8' }))
  const link = document.createElement('a')
  link.download = '灯位单-第' + frame + '帧.html'
  link.href = url
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
