---
slug: ddgi-bounce2-probe-bias-hit-normal
status: observed
scope: frontend/src/creative-scene/render/trace
createdAt: 2026-12-08T12:05:05.020Z
source: c8e8cb91-1cc5-4390-b0f3-36daf96dcdff
---
在 Final Gather 或任意二跳及以上光线命中点调用 probeIrradiance(probes, P, nGeom, queryDir, V) 承接多反弹时，V 必须固定传入命中面朝内几何法线 nGeom，严禁传 -rayDir。probeIrradiance 会按 0.8 * V * 0.5 * s 叠加视向偏移；当一阶射线打在 2 cm 薄墙内侧拐角附近时，-rayDir 往往指向薄墙背面，叠加偏移会把采样点反推穿出薄墙外误采室外阳光探针，形成约 12.5 cm 的拐角穿墙亮边。Q3 真机对照（track-2Fixups.json）：改为 V = nGeom 后，thin-wall 误差从 8.69% 降至 5.87%，真 2 cm dark-room 天花板峰值漏光从 0.0597 降至 0.0101（整图均值 0.0087），拐角亮边完全消失。
