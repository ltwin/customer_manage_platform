# 压力场景的几何量与 Q5 计时边界

2026-12-13 · 本地 `develop` · `02b3ff84`。复核 Q4 留存结果，并用仓库的确定性生成器补做 CPU 视锥测试。下表统计主相机单趟的几何候选量，未运行新的 GPU 压测。

## 先按物件剔除，再考虑合批

[固定夹具](../../../../../frontend/scripts/fixtures/scene-stress/spec.json) 由 60 份几何生成 2,000 个物件。生成器的 `counts().triangles` 对每份几何只计一次，共 20,115,680 面。实例展开后，**单趟、剔除前有 601,501,828 面**。用 [Q4 压测相机](../../../../../frontend/scripts/creative-scene.e2e.mjs#L21245) 的 45° 视角、2048 × 1365 分辨率及原始机位，按物件变换后的包围球测试如下。

| 策略 | 候选批数 | 保留实例 | 候选三角面 |
|---|---:|---:|---:|
| 逐物件剔除 | 867 | 867 | 261,252,248 |
| 按几何全局分组，再剔除整组 | 60 | 2,000 | 601,501,828 |
| 逐物件剔除，再按几何分组 | 60 | 867 | 261,252,248 |

同材质的理想条件下，两种实例化方案都能把候选批数降至 60。全局分组使候选三角面变成逐物件剔除的 **2.30 倍**。P4 应将可见实例压紧或空间分组纳入对照，分别统计 CPU 重排、上传及 GPU 时间。P6 再评估保守分簇剔除。此处没有计算遮挡、背面、裁剪、小三角形、抖动或额外通道开销，不能将候选数当作实际 draw 数、GPU 执行量或帧时收益。阴影使用独立视锥，反射和间接光仍需完整的屏外几何。

## Q4 证据如何用于 Q5

[原始数据](../../../2026-12-03-scene-render-quality/features/2026-12-08-scene-traced-shadows/discovery/research/screenshots/q4-perf-benchmark.json#L622) 记录 M4 Pro 上的一组对照。[计时代码](../../../../../frontend/scripts/creative-scene.e2e.mjs#L21301) 先编译、等待追踪就绪，再创建出图计时区间。

| 项目 | Q4 | 关闭光追阴影 |
|---|---:|---:|
| 追踪就绪（共用，计时区间外） | 6,986 ms | 复用 |
| 探针预热 | 487 ms | 1,208 ms |
| 66 次绘制及捕获循环 | 35,095 ms | 33,749 ms |
| 出图总耗时 | 35,582 ms | 34,957 ms |

两列都是完整 GI 管线，关闭光追阴影后仍有探针、反射等开销。总耗时差 625 ms 含预热差异，不能据此解释单个 GPU pass 的成本。Q4 记录了 `target35sMet = false`，脚本只断言相对增量不超过 2,500 ms。Q5 需先保存记录，再按绝对时限断言。新实验单列打开至首张可用图的时间，避免把准备阶段的加速计入出图。

## 复现几何统计

在仓库根目录执行下列命令。仅使用本地前端依赖和 CPU，运行一次后进程释放几何数组。

```sh
cd frontend
node --input-type=module <<'PROBE'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { BufferAttribute, BufferGeometry, Frustum, Matrix4, PerspectiveCamera, Sphere } from 'three'
import { counts, generate } from './scripts/fixtures/scene-stress/generate.mjs'
const spec = JSON.parse(readFileSync('./scripts/fixtures/scene-stress/spec.json', 'utf8'))
const { geometries, instances } = generate(spec)
const cam = new PerspectiveCamera(45, 2048 / 1365, 0.1, 200)
cam.position.fromArray(spec.camera.position)
cam.lookAt(...spec.camera.target)
cam.updateMatrixWorld()
const frustum = new Frustum().setFromProjectionMatrix(new Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse))
const shapes = new Map(geometries.map(g => {
  const geo = new BufferGeometry()
  geo.setAttribute('position', new BufferAttribute(g.positions, 3))
  geo.computeBoundingSphere()
  return [g.id, { sphere: geo.boundingSphere, triangles: g.indices.length / 3 }]
}))
const rows = instances.map(({ geometry, matrix }) => {
  const shape = shapes.get(geometry)
  const sphere = shape.sphere.clone().applyMatrix4(new Matrix4().fromArray(matrix))
  return { geometry, sphere, triangles: shape.triangles, visible: frustum.intersectsSphere(sphere) }
})
const sum = items => items.reduce((n, i) => n + i.triangles, 0)
const info = counts(spec)
assert.equal(sum([...shapes.values()]), info.triangles)
assert.equal(rows.length, info.instances)
console.log(info)
const visible = rows.filter(r => r.visible)
console.log('unfiltered', rows.length, sum(rows), 'per object', visible.length, sum(visible))
for (const [mode, input] of [['group then cull', rows], ['cull then group', visible]]) {
  const groups = Map.groupBy(input, r => r.geometry)
  const kept = [...groups.values()].filter(group =>
    frustum.intersectsSphere(group.reduce((s, r) => s.union(r.sphere), new Sphere())))
  assert.equal(kept.flat().filter(r => r.visible).length, visible.length)
  console.log(mode, kept.length, kept.flat().length, sum(kept.flat()))
}
PROBE
```
