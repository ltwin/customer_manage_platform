import { PerspectiveCamera, Vector3 } from 'three'
import { Sparkles } from 'lucide-react'
import { useMemo, useState } from 'react'
import { evaluateAt } from '../creative-scene/timeline/evaluate.ts'
import { newLight } from '../creative-scene/editing.ts'
import type { SceneDocument, Marker } from '../creative-scene/api.ts'
import { Preview } from '../shootdemo/Preview.tsx'
import { lightBrief } from './data.ts'

// Temporary light studies use the actual evaluated shot, without registering a
// camera, touching the saved scene or changing which revision a plan adopted.
function lightTrial(source: SceneDocument, shot: Marker, low: boolean, flip: boolean, ev: number) {
  const scene = evaluateAt(source.scene, shot.frame)
  const camera = scene.objects.find((o) => o.id === shot.camera_object_id)
  if (!camera || camera.parent_id) return
  const subject = scene.objects.find(
    (o) => o.visible && !o.parent_id && o.model?.builtin?.startsWith('body_'),
  )
  const target = new Vector3().fromArray(subject?.transform.position ?? [0, 0, 0])
  target.y += (subject?.transform.scale[1] ?? 1) * 1.37
  const front = new Vector3().fromArray(camera.transform.position).sub(target).setY(0)
  if (front.lengthSq() < 0.0001) front.set(0, 0, 1)
  front.normalize()
  const right = new Vector3(front.z, 0, -front.x).multiplyScalar(flip ? -1 : 1)
  const objects = scene.objects.map((o) => (o.light ? { ...o, visible: false } : o))
  const setup: string[] = []
  function light(
    name: string,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    intensity: number,
    color: string,
  ) {
    const c = new PerspectiveCamera()
    c.position.copy(target).addScaledVector(right, x).addScaledVector(front, z)
    c.position.y += y
    c.lookAt(target)
    const o = newLight('area', [0, 0, 0], c.quaternion.toArray(), objects)
    o.transform.position = c.position.toArray()
    o.name = name
    o.light = { type: 'area', width: w, height: h, intensity, color, cast_shadow: true }
    objects.push(o)
    setup.push(
      name +
        ' ' +
        c.position
          .toArray()
          .map((n) => n.toFixed(2))
          .join(',') +
        ' 米，' +
        w +
        '×' +
        h +
        ' 米，' +
        color +
        '，亮度 ' +
        intensity,
    )
  }
  if (low) {
    light('侧前主光', -1.45, 0.64, 0.53, 0.48, 0.85, 26, '#ffebdb')
    light('冷色条形轮廓', 0.85, 0.48, -1.02, 0.25, 1.38, 46, '#91c9ff')
  } else {
    light('前侧柔光', -1.08, 0.58, 1.23, 1.18, 1.37, 5.4, '#fff1e0')
    light('大窗侧逆光', 1.78, 0.57, -1.19, 1.7, 2.3, 4.5, '#d5eaff')
  }
  const sky = low ? '#162339' : '#c4d7e7'
  const ambient = low ? 0.16 : 0.66
  const hint =
    '临时试灯参考（场景坐标）：纯色天空 ' +
    sky +
    '，白色环境光强度 ' +
    ambient +
    '，曝光补偿 ' +
    ev +
    ' EV。面光朝向 ' +
    target
      .toArray()
      .map((n) => n.toFixed(2))
      .join(',') +
    '。' +
    setup.join('。')
  const doc: SceneDocument = {
    ...source,
    id: source.id + '-trial-' + (low ? 'low' : 'high') + '-' + flip + '-' + ev,
    scene: {
      ...scene,
      objects,
      timeline: source.scene.timeline,
      environment: {
        sky: { kind: 'color', color: sky },
        ambient: { color: '#ffffff', intensity: ambient },
        fog: null,
      },
      render: { ...scene.render, mode: 'lit', exposure_ev: ev },
    },
  }
  return { doc, hint, centered: !subject }
}

export function LightStudy({
  source,
  shot,
  ask,
  back,
  output,
}: {
  source: SceneDocument
  shot: Marker
  ask: (text: string) => void
  back: () => void
  output: (items: { doc: SceneDocument; title: string }[], discussion?: string) => void
}) {
  const [flip, mirror] = useState(false)
  const [bright, setBright] = useState(-0.5)
  const [dark, setDark] = useState(0)
  const a = useMemo(() => lightTrial(source, shot, false, flip, bright), [source, shot, flip, bright])
  const b = useMemo(() => lightTrial(source, shot, true, flip, dark), [source, shot, flip, dark])
  const trials = [a, b]
  const target =
    '「' + source.title + '」v' + source.revision + ' 的「' + shot.name + '」（第 ' + shot.frame + ' 帧）'
  const titles = ['亮调 · 通透窗光', '暗调 · 冷色轮廓']
  const notes = [
    '大面积侧逆光托起环境，前侧柔光补眼窝。看浅发与亮背景能否分开。',
    '收窄主光，冷色轮廓擦亮暗侧。看近眼、握持手和道具边缘。',
  ]
  const options = trials.flatMap((t, i) => (t ? [{ ...t, title: titles[i], note: notes[i] }] : []))
  return (
    <>
      <h3>
        {shot.name}
        <small>
          同一动作与机位 · 第 {shot.frame} 帧 · v{source.revision}
        </small>
        <button aria-pressed={flip} onClick={() => mirror(!flip)}>
          左右换光
        </button>
      </h3>
      {options.length === 2 ? (
        <>
          <div className="ex-studies">
            {options.map(({ doc, hint, title, note }, i) => (
              <article key={title}>
                <Preview doc={doc} id={shot.id} lit />
                <h3>
                  {title}
                  <span className="ex-spacer" />
                  <button
                    aria-label={title + ' 减半档'}
                    disabled={(i ? dark : bright) <= -2}
                    onClick={() => (i ? setDark(dark - 0.5) : setBright(bright - 0.5))}
                  >
                    −
                  </button>
                  <span className="ex-ev">{i ? dark : bright} EV</span>
                  <button
                    aria-label={title + ' 加半档'}
                    disabled={(i ? dark : bright) >= 2}
                    onClick={() => (i ? setDark(dark + 0.5) : setBright(bright + 0.5))}
                  >
                    +
                  </button>
                </h3>
                <p>{note}</p>
                <button
                  onClick={() =>
                    ask(
                      '我喜欢' +
                        target +
                        '的「' +
                        title +
                        '」。' +
                        hint +
                        '。参照漫展布光指南，结合现有灯具、角色和道具讨论怎样实现，指出与场地冲突的地方。先讨论，不改场景或策划。',
                    )
                  }
                >
                  <Sparkles />
                  用这版和助手细聊
                </button>
                <button
                  className="ex-try"
                  onClick={() =>
                    ask(
                      '参考' +
                        target +
                        '的「' +
                        title +
                        '」试灯，帮我在来源 3D 场景中实际布光并回看这一镜。' +
                        hint +
                        '。先按布光指南核对原灯、现场实际条件和版本。如果该改动会影响其他镜头、需要删除已有灯光或来源版本已变，先说明并问我。保留动作、机位和策划，不做 AI 生图。',
                    )
                  }
                >
                  委托布光
                </button>
              </article>
            ))}
          </div>
          <small>
            两版都是 3D
            临时试灯，不改原场景。细聊和委托带入灯位参数。「放到画布并讨论」还会保存两张图供助手读取，发送后才调用模型。
            {options[0].centered ? '未找到独立素体，灯光朝向场景中心。' : ''} 实拍需现场测光。
          </small>
        </>
      ) : (
        <p>这台机位有父级或已失效，请在 3D 场景里核对机位。</p>
      )}
      <footer>
        <button onClick={back}>返回选片</button>
        {options.length === 2 && <button onClick={() => output(options)}>对照图放到画布</button>}
        {options.length === 2 && (
          <button
            className="ex-primary"
            title="保存对照图并预填委托，发送后才会调用模型"
            onClick={() =>
              output(
                options,
                lightBrief(target) +
                  '请比较附上的两幅 3D 试灯图，观察和推测分开写，可另提第三种。当前主光在画面' +
                  (flip ? '右侧' : '左侧') +
                  '，亮调补偿 ' +
                  bright +
                  ' EV，暗调补偿 ' +
                  dark +
                  ' EV。',
              )
            }
          >
            <Sparkles />
            放到画布并讨论
          </button>
        )}
      </footer>
    </>
  )
}
