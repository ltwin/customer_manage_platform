---
slug: tsl-select-bvec3-all-trap
status: observed
scope: 3D 场景编辑器：three r186 TSL 逐分量条件运算（颜色、辐射度、安全幂）
createdAt: 2026-12-08T07:20:12.175Z
source: 07a9c070-88bd-4c74-a13b-23a4e9ac27fa
---
Three r186 将 select(vec3.greaterThan(0), a, b)（bvec3 条件）编译为 WGSL if (all(...)) 而非逐分量选择：当输入是纯红/纯绿/纯蓝单通道颜色时 all() 为 false，整个三通道被静默清零。逐分量掩码应改用无分支 step(vec3(1e-30), v) 乘积（如 probes/encoding.ts safePow3），避免对多通道向量调用 select(bvec3)。
