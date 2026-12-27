// A rehearsal and its eventual write run through the same native solver.
// The only authority a pick carries is an ordinal in the recorded study.
import { check } from './shot-performance.mjs'

export function trialRows(design) {
  check(
    !design.from &&
      !design.layout_only &&
      Array.isArray(design.shots) &&
      design.shots.length > 0 &&
      design.shots.length <= 8,
    '试摆适用于同一布景首次制作的 1–8 镜。已有角色请用原分镜做备选。',
  )
  return design.shots.map(({ alternatives = [], ...shot }) => {
    check(Array.isArray(alternatives), 'alternatives 需要数组')
    // Some designs describe both complete candidates in alternatives and
    // put only the shared camera/intent on the parent. Treat the first as primary.
    if (shot.actors === undefined && alternatives.length) {
      const [first, ...others] = alternatives
      check(first && !first.camera && !first.light && !first.place, '所有试摆候选需沿用本镜机位、场地和灯')
      shot = {
        ...shot,
        actors: first.actors,
        name: first.name || shot.name,
        intent: first.intent || shot.intent,
        adaptation: first.adaptation || shot.adaptation,
      }
      alternatives = others
    }
    check(Array.isArray(shot.actors), '每镜需要给主方案 actors，备选的 actors 也要完整')
    check(alternatives.length <= 3, '每镜最多允许三项 alternatives')
    return [
      shot,
      ...alternatives.map((a) => {
        check(
          a && Array.isArray(a.actors) && a.actors.length === shot.actors.length,
          '备选需要相同人数的完整 actors',
        )
        check(
          a.actors.every((x, i) => x.id === shot.actors[i].id),
          '备选沿用同一组角色及顺序',
        )
        check(!a.camera && !a.light && !a.place, '比较动作时固定相机、场地和灯')
        return {
          ...shot,
          actors: a.actors,
          name: a.name || shot.name,
          intent: a.intent || shot.intent,
          adaptation: a.adaptation || shot.adaptation,
        }
      }),
    ]
  })
}
export function selectedTakes(design, picks) {
  const groups = trialRows(design)
  check(Array.isArray(picks) && picks.length === groups.length, 'picks 按镜数各填一项，从 1 开始')
  const shots = groups.map((group, i) => {
    const n = picks[i]
    check(
      Number.isInteger(n) && n >= 1 && n <= group.length,
      '第 ' + (i + 1) + ' 镜没有这个选项，按试摆结果从 1 选择',
    )
    return group[n - 1]
  })
  return { ...design, shots }
}

// Screen marks for a composited blade, flying fabric or VFX. They are
// intentionally absent from the set, gear list and committed scene.
function guides(shot, receipt) {
  const marks = shot.guides ?? []
  check(Array.isArray(marks) && marks.length <= 12, 'guides 需要不超过 12 条合成辅助线')
  return marks.map((m) => {
    const index = shot.actors.findIndex((a) => a.id === m?.actor)
    check(
      index >= 0 && ['head', 'leftHand', 'rightHand', 'hips', 'leftFoot', 'rightFoot'].includes(m.from),
      'guides 需要 actor 与起点关节 from',
    )
    check(
      Array.isArray(m.to) && m.to.length === 2 && m.to.every((n) => Number.isFinite(n) && n >= 0 && n <= 100),
      'guides.to 为画幅百分比 [x,y]',
    )
    const start = receipt.screen_percent[index + 1 + '.' + m.from]
    check(Array.isArray(start), '辅助线起点在机位后方')
    return [start, m.to]
  })
}

export function directionTitle(shot, direction) {
  if (!direction) return shot.name
  const label = direction.story || '独立'
  return Array.from(label + ' · ' + direction.title)
    .slice(0, 42)
    .join('')
}
export function rehearse(input, compose) {
  const groups = trialRows(input.design)
  const list = groups.flatMap((group, i) =>
    input.shotDirections?.length > 1
      ? group.map((s) => ({ ...s, name: directionTitle(s, input.shotDirections[i]) }))
      : group,
  )
  check(list.length <= 20, '候选总数最多 20 个')
  const { operations, report } = compose({
    ...input,
    studio: true,
    audition: true,
    replay: !!input.preview,
    design: { ...input.design, shots: list },
  })
  let index = 0
  const options = groups.map((group, slot) => {
    const variants = group.map((d, i) => {
      const r = report.shots[index++]
      const figures = r.actors.map((a, actorIndex) => {
        const v = a.performance
        return {
          id: a.cast_id,
          ...(input.visualReview && {
            wrists: Object.fromEntries(
              ['hips', 'leftHand', 'rightHand'].map((key) => [
                key,
                r.screen_percent[actorIndex + 1 + '.' + key],
              ]),
            ),
          }),
          base: a.study?.base,
          inherited: a.study?.inherited,
          layers: a.study?.layers?.length ? a.study.layers : undefined,
          near_neutral: v?.near_neutral,
          ...(d.actors.find((actor) => actor.id === a.cast_id)?.support === 'free'
            ? { support: 'free', ankle_height_cm: a.study?.ankle_height_cm }
            : { hip_left_pct: v?.hip_toward_left_pct }),
          span_cm: v?.stance_cm,
          hip_shift: v?.hip_shift_pct,
          shoulder_hip_deg: v?.axis_gap_deg,
          knees: v?.knees_deg,
          elbows: v?.elbows_deg,
          missed: a.ik
            ?.filter((k) => !k.reached)
            .map((k) => ({ end: k.end, cm: Math.round(k.residual_m * 1000) / 10 })),
          elbow_gap: v?.elbow_gap_pct,
          ...(v && { torso_lean: v.torso_lean_deg }),
          ...(i ? { difference: v?.change } : {}),
          ...(a.prop ? { contact_mm: a.prop.estimated_palm_gap_mm } : {}),
        }
      })
      const marks = guides(d, r)
      const still = r.actors.filter((a) => a.performance?.near_neutral && !a.study?.keep_reason)
      const result = {
        ...(marks.length ? { guides: marks } : {}),
        ...(input.proof ? { cell: index } : {}),
        ...(input.preview && typeof d.adaptation === 'string'
          ? { adaptation: d.adaptation.slice(0, 320) }
          : {}),
        option: i + 1,
        name: d.name,
        figures,
        warnings: r.warnings.slice(0, 5),
      }
      if (still.length)
        result.check = '接近自然站立。若有静态意图，重新试摆时给本人 keep_reason，否则另选或按动作动机调整。'
      return result
    })
    const row = { shot: slot + 1, options: variants }
    if (variants.every((v) => v.check)) {
      row.revisit =
        '这镜的候选都有未说明的静立，请先调整设计再试摆。尝试 balance.left、right 改变落脚点，left_pct 移髋、bend 屈膝，再按动机处理肩胯与空手。'
    }
    return row
  })
  return {
    operations,
    report: {
      study: input.study,
      revision: input.revision,
      options,
      ...(input.preview || input.proof ? { markers: report.shots.map((x) => x.marker.id) } : {}),
      next: options.some((o) => o.revisit)
        ? '未写场景。先看 revisit，调整相应镜头后再试摆。若仍不满意，交还创作者选择，避免连续重试。'
        : '未写场景。根据动机和读数取舍，调用 compose_shots 保持文档与修订，分镜设计里只写 {study,picks}，picks 按镜顺序各选一个从 1 开始的序号。无合适选项可先修正设计。',
    },
  }
}
