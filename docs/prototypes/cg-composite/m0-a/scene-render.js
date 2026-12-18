/* ==========================================================================
   cg-composite M0-A 可交互原型 · 实时 HTML5 Canvas 场景与多通道渲染引擎
   100% 离线自包含：渲染暗顶漫展长枪场照、双层语义蒙版 + Holdout 裁切、
   同基准 Comping Brush 非破坏混合、4 类 DAG 载体实时合成、
   轻度 3D 2D 底图叠底 + 相机浅景深前景虚焦透明件、单通道/红罩/放大镜诊断。
   ========================================================================== */

window.VfxRenderer = (function () {
  const W = 760;
  const H = 500;

  // 离屏离板缓存：原片底板、前景人物+长枪硬遮挡、候选1、候选2、Comping Brush 采用蒙版
  const plateCanvas = makeOffscreen(W, H);
  const cand1Canvas = makeOffscreen(W, H);
  const cand2Canvas = makeOffscreen(W, H);
  const compMaskCanvas = makeOffscreen(W, H); // 非破坏采用蒙版：alpha/色值决定候选1 vs 候选2 vs 原图
  const coreMaskCanvas = makeOffscreen(W, H);
  const ringMaskCanvas = makeOffscreen(W, H);
  const holdoutCanvas = makeOffscreen(W, H);
  const compositeCanvas = makeOffscreen(W, H);
  const reviewCanvas = makeOffscreen(W, H);
  const fxCanvas = makeOffscreen(W, H);

  // 关键前景几何区域（用于演示真实 Holdout 切边、眼妆硬锁保护与 5 级裁决）
  const EYE_PROTECT_RECT = { x: 282, y: 120, w: 92, h: 48 };
  const SPEAR_LINE = { x1: 245, y1: 448, x2: 612, y2: 118 };

  function makeOffscreen(w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }

  /* ------------------------------------------------------------------------
     1. 绘制逼真暗顶漫展场照底板（暗黑射灯桁架 + 磨砂反光地面 + 逆光持枪 Coser）
     ------------------------------------------------------------------------ */
  function buildBasePlates() {
    drawHallPlate(plateCanvas.getContext('2d'), false);
    drawCandidate1(cand1Canvas.getContext('2d'));
    drawCandidate2(cand2Canvas.getContext('2d'));
    resetCompMask();
  }

  function drawHallPlate(ctx) {
    // 暗黑展馆顶棚渐变
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#0a0b0e');
    bg.addColorStop(0.56, '#151820');
    bg.addColorStop(0.68, '#1e212a');
    bg.addColorStop(1, '#101217');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // 展馆钢架桁架斜线
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.05)';
    ctx.lineWidth = 2;
    for (let i = -3; i < 14; i++) {
      ctx.beginPath();
      ctx.moveTo(i * 74, 0);
      ctx.lineTo(i * 58 + 140, 290);
      ctx.stroke();
    }
    for (let y = 26; y < 270; y += 34) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(W, y + 14);
      ctx.stroke();
    }

    // 漫展顶棚矩阵冷白射灯光斑（模拟实拍浅景深散景圆点）
    for (let row = 0; row < 6; row++) {
      const y = 26 + row * 42;
      const r = Math.max(2.2, 6.2 - row * 0.72);
      const count = 9 + row * 2;
      for (let col = 0; col < count; col++) {
        const x = 24 + (col * (W - 48)) / (count - 1) + (row % 2 ? 12 : -8);
        const g = ctx.createRadialGradient(x, y, 0.5, x, y, r * 3.1);
        g.addColorStop(0, 'rgba(244, 248, 255, 0.92)');
        g.addColorStop(0.35, 'rgba(198, 216, 244, 0.35)');
        g.addColorStop(1, 'rgba(198, 216, 244, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(x, y, r * 3.1, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();

    // 展馆中远景微虚化地平线杂光
    const haze = ctx.createLinearGradient(0, 285, 0, 355);
    haze.addColorStop(0, 'rgba(130, 146, 174, 0.16)');
    haze.addColorStop(1, 'rgba(18, 20, 26, 0)');
    ctx.fillStyle = haze;
    ctx.fillRect(0, 285, W, 70);

    // 反光展馆环氧地面
    const floor = ctx.createLinearGradient(0, 330, 0, H);
    floor.addColorStop(0, '#222631');
    floor.addColorStop(0.55, '#191c24');
    floor.addColorStop(1, '#111319');
    ctx.fillStyle = floor;
    ctx.fillRect(0, 330, W, H - 330);

    // 地面垂直灯光倒影条纹
    ctx.save();
    for (let i = 0; i < 16; i++) {
      const rx = 38 + i * 48;
      const rg = ctx.createLinearGradient(rx, 335, rx, 488);
      rg.addColorStop(0, 'rgba(220, 232, 250, 0.12)');
      rg.addColorStop(1, 'rgba(220, 232, 250, 0)');
      ctx.fillStyle = rg;
      ctx.fillRect(rx - 8, 335, 16, 145);
    }
    ctx.restore();

    // 绘制主体 Coser（金发兽耳 + 白褐战甲 + 握持长枪前景）
    drawCoserSubject(ctx);
  }

  function drawCoserSubject(ctx) {
    ctx.save();
    // 脚下自然实拍软影
    const footShadow = ctx.createRadialGradient(320, 446, 12, 320, 446, 120);
    footShadow.addColorStop(0, 'rgba(0,0,0,0.68)');
    footShadow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = footShadow;
    ctx.beginPath();
    ctx.ellipse(320, 448, 124, 24, 0, 0, Math.PI * 2);
    ctx.fill();

    // 飘逸金发尾（后层）
    const hairGrad = ctx.createLinearGradient(165, 130, 355, 315);
    hairGrad.addColorStop(0, '#f4d9ad');
    hairGrad.addColorStop(0.6, '#d9ab73');
    hairGrad.addColorStop(1, '#9c6e42');
    ctx.fillStyle = hairGrad;
    ctx.beginPath();
    ctx.moveTo(290, 145);
    ctx.bezierCurveTo(222, 162, 174, 198, 134, 178);
    ctx.bezierCurveTo(175, 226, 224, 228, 286, 206);
    ctx.closePath();
    ctx.fill();

    // 蓬松尾巴
    ctx.beginPath();
    ctx.moveTo(260, 278);
    ctx.bezierCurveTo(188, 294, 142, 344, 108, 312);
    ctx.bezierCurveTo(148, 368, 214, 344, 272, 312);
    ctx.closePath();
    ctx.fill();

    // 腿部与长靴
    ctx.fillStyle = '#e7e9ef';
    ctx.beginPath();
    ctx.moveTo(278, 290);
    ctx.lineTo(314, 290);
    ctx.lineTo(298, 424);
    ctx.lineTo(266, 424);
    ctx.closePath();
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(324, 292);
    ctx.lineTo(358, 292);
    ctx.lineTo(384, 424);
    ctx.lineTo(352, 424);
    ctx.closePath();
    ctx.fill();

    // 黑色高跟战靴
    ctx.fillStyle = '#1b1d22';
    ctx.fillRect(256, 418, 46, 28);
    ctx.fillRect(350, 418, 44, 28);

    // 躯干白褐服饰
    const torso = ctx.createLinearGradient(272, 180, 370, 295);
    torso.addColorStop(0, '#f5f6fa');
    torso.addColorStop(0.55, '#d6dae4');
    torso.addColorStop(1, '#71513d');
    ctx.fillStyle = torso;
    ctx.beginPath();
    ctx.moveTo(292, 178);
    ctx.lineTo(366, 184);
    ctx.lineTo(356, 298);
    ctx.lineTo(276, 294);
    ctx.closePath();
    ctx.fill();

    // 蓝色腰带饰带
    ctx.fillStyle = '#3b73c7';
    ctx.fillRect(306, 232, 38, 16);

    // 右手臂（伸出握枪）与左手臂（抬手敬礼）
    ctx.strokeStyle = '#e8c4b0';
    ctx.lineWidth = 20;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(296, 192);
    ctx.lineTo(248, 170);
    ctx.lineTo(274, 130);
    ctx.stroke();

    ctx.strokeStyle = '#dde1ea';
    ctx.lineWidth = 22;
    ctx.beginPath();
    ctx.moveTo(354, 198);
    ctx.lineTo(418, 232);
    ctx.lineTo(466, 240);
    ctx.stroke();

    // 头部、脸庞、兽耳与发饰（眼妆保护锚点所在）
    ctx.fillStyle = '#f2d4c2';
    ctx.beginPath();
    ctx.ellipse(328, 138, 30, 36, 0, 0, Math.PI * 2);
    ctx.fill();

    // 兽耳
    ctx.fillStyle = '#e6c28e';
    ctx.beginPath();
    ctx.moveTo(304, 110);
    ctx.lineTo(292, 68);
    ctx.lineTo(324, 98);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(334, 102);
    ctx.lineTo(358, 66);
    ctx.lineTo(358, 112);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#d98f92';
    ctx.beginPath();
    ctx.moveTo(304, 104);
    ctx.lineTo(298, 78);
    ctx.lineTo(318, 98);
    ctx.closePath();
    ctx.fill();

    // 刘海与发冠
    ctx.fillStyle = '#edd0a0';
    ctx.beginPath();
    ctx.arc(328, 126, 33, Math.PI * 0.96, Math.PI * 2.04);
    ctx.fill();
    ctx.fillStyle = '#5c6678';
    ctx.fillRect(306, 106, 44, 9);

    // 精致蓝瞳与眼妆
    ctx.fillStyle = '#2d5ca8';
    ctx.beginPath();
    ctx.ellipse(317, 140, 5.5, 4.5, 0, 0, Math.PI * 2);
    ctx.ellipse(340, 140, 5.5, 4.5, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(315, 138, 2, 2);
    ctx.fillRect(338, 138, 2, 2);
    ctx.strokeStyle = '#c87373';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(322, 157);
    ctx.quadraticCurveTo(328, 161, 335, 157);
    ctx.stroke();

    // 前景白蓝金属长枪（斜穿右半画布：这是 Holdout 前景遮挡切边的真实核心！）
    ctx.save();
    ctx.strokeStyle = '#eef1f8';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.moveTo(SPEAR_LINE.x1, SPEAR_LINE.y1);
    ctx.lineTo(SPEAR_LINE.x2, SPEAR_LINE.y2);
    ctx.stroke();

    ctx.strokeStyle = '#8b99b2';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(SPEAR_LINE.x1 + 2, SPEAR_LINE.y1 + 2);
    ctx.lineTo(SPEAR_LINE.x2 + 2, SPEAR_LINE.y2 + 2);
    ctx.stroke();

    // 枪尖菱形蓝金刃
    ctx.translate(SPEAR_LINE.x2, SPEAR_LINE.y2);
    ctx.rotate(-0.73);
    ctx.fillStyle = '#dce4f2';
    ctx.beginPath();
    ctx.moveTo(46, 0);
    ctx.lineTo(-10, -16);
    ctx.lineTo(-22, 0);
    ctx.lineTo(-10, 16);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#3876d4';
    ctx.beginPath();
    ctx.moveTo(22, 0);
    ctx.lineTo(-4, -8);
    ctx.lineTo(-10, 0);
    ctx.lineTo(-4, 8);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // 前景握枪手套手掌
    ctx.fillStyle = '#f3f4f8';
    ctx.beginPath();
    ctx.ellipse(466, 240, 16, 13, -0.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  /* ------------------------------------------------------------------------
     2. 生成候选 1 与候选 2（在选区内原地对比 + Comping Brush 局部拼装用）
     ------------------------------------------------------------------------ */
  function drawCandidate1(ctx) {
    ctx.drawImage(plateCanvas, 0, 0);
    ctx.save();
    // 候选 1：右侧绝区零风蓝白街灯路牌 + 地面可爱黑黄邦布 + 柔和冷蓝接触光影
    // 街灯柱
    ctx.fillStyle = '#8c95a6';
    ctx.fillRect(634, 48, 14, 372);
    ctx.fillStyle = '#c8d0de';
    ctx.fillRect(636, 48, 4, 372);
    // 顶部蓝光路灯头
    ctx.fillStyle = '#3c4558';
    ctx.fillRect(546, 44, 104, 16);
    const lampGlow = ctx.createRadialGradient(585, 62, 4, 585, 62, 68);
    lampGlow.addColorStop(0, 'rgba(116, 198, 255, 0.85)');
    lampGlow.addColorStop(1, 'rgba(116, 198, 255, 0)');
    ctx.fillStyle = lampGlow;
    ctx.beginPath();
    ctx.arc(585, 62, 68, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#9cd8ff';
    ctx.fillRect(556, 56, 62, 6);

    // 蓝白交通指向牌（刚好在长枪杆后方！）
    ctx.fillStyle = '#255da8';
    ctx.strokeStyle = '#d7e2f2';
    ctx.lineWidth = 3;
    roundRect(ctx, 518, 128, 114, 50, 7);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#eef4ff';
    ctx.font = 'bold 18px sans-serif';
    ctx.fillText('↖  B3', 538, 160);

    // 灯柱刷卡发光面板
    ctx.fillStyle = '#1f2634';
    ctx.strokeStyle = '#6e82a3';
    ctx.lineWidth = 2;
    roundRect(ctx, 616, 224, 48, 82, 8);
    ctx.fill();
    ctx.stroke();
    const screenG = ctx.createLinearGradient(624, 234, 656, 286);
    screenG.addColorStop(0, '#5ad0ff');
    screenG.addColorStop(1, '#2a6bb8');
    ctx.fillStyle = screenG;
    roundRect(ctx, 624, 234, 32, 46, 4);
    ctx.fill();

    // 地面邦布小人偶 + 接触影
    const bShadow = ctx.createRadialGradient(552, 434, 8, 552, 434, 56);
    bShadow.addColorStop(0, 'rgba(0,0,0,0.72)');
    bShadow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = bShadow;
    ctx.beginPath();
    ctx.ellipse(552, 434, 56, 14, 0, 0, Math.PI * 2);
    ctx.fill();

    // 邦布主体
    ctx.fillStyle = '#2b303a';
    ctx.beginPath();
    ctx.ellipse(552, 386, 36, 46, 0, 0, Math.PI * 2);
    ctx.fill();
    // 黄色兜帽圈
    ctx.strokeStyle = '#e5b842';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.ellipse(552, 364, 24, 18, 0, 0, Math.PI * 2);
    ctx.stroke();
    // 兔耳
    ctx.fillStyle = '#2b303a';
    ctx.beginPath();
    ctx.ellipse(534, 326, 8, 22, -0.25, 0, Math.PI * 2);
    ctx.ellipse(570, 326, 8, 22, 0.25, 0, Math.PI * 2);
    ctx.fill();
    // 发光圆眼
    ctx.strokeStyle = '#f5f7ff';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(542, 364, 6, 0, Math.PI * 2);
    ctx.arc(562, 364, 6, 0, Math.PI * 2);
    ctx.stroke();
    // 黄色围巾拉链
    ctx.fillStyle = '#e5b842';
    ctx.fillRect(549, 384, 6, 38);
    ctx.restore();
  }

  function drawCandidate2(ctx) {
    ctx.drawImage(plateCanvas, 0, 0);
    ctx.save();
    // 候选 2：赛博金属能量信标柱 + 底部冷蓝蜂窝能量环 + 强化冷钢质感
    ctx.fillStyle = '#2a3240';
    ctx.strokeStyle = '#7b8ca8';
    ctx.lineWidth = 2;
    roundRect(ctx, 614, 66, 42, 356, 6);
    ctx.fill();
    ctx.stroke();

    // 垂直发光蜂窝槽
    const glow = ctx.createLinearGradient(622, 92, 646, 360);
    glow.addColorStop(0, '#72e3ff');
    glow.addColorStop(0.5, '#3b9eff');
    glow.addColorStop(1, '#1d56a8');
    ctx.fillStyle = glow;
    roundRect(ctx, 626, 92, 16, 260, 4);
    ctx.fill();

    // 顶部悬浮能量警示全息框
    ctx.strokeStyle = 'rgba(122, 214, 255, 0.82)';
    ctx.fillStyle = 'rgba(42, 108, 178, 0.34)';
    ctx.lineWidth = 2;
    roundRect(ctx, 514, 122, 118, 56, 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#c5eeff';
    ctx.font = '600 14px monospace';
    ctx.fillText('SECTOR 04', 530, 155);

    // 地面冷蓝能量投影环 + 迷你机甲浮标
    const ringGlow = ctx.createRadialGradient(554, 426, 12, 554, 426, 74);
    ringGlow.addColorStop(0, 'rgba(90, 206, 255, 0.52)');
    ringGlow.addColorStop(1, 'rgba(90, 206, 255, 0)');
    ctx.fillStyle = ringGlow;
    ctx.beginPath();
    ctx.ellipse(554, 426, 74, 20, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#404b5e';
    ctx.strokeStyle = '#99b8d8';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(554, 336);
    ctx.lineTo(586, 376);
    ctx.lineTo(554, 418);
    ctx.lineTo(522, 376);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#80e6ff';
    ctx.beginPath();
    ctx.arc(554, 376, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  function resetCompMask() {
    const ctx = compMaskCanvas.getContext('2d');
    ctx.clearRect(0, 0, W, H);
  }

  function paintCompMask(x, y, radius, sourceId, mode) {
    // 红色通道编码：sourceId==='c1' -> #ff0000，'c2' -> #00ff00，'orig' -> #0000ff
    const ctx = compMaskCanvas.getContext('2d');
    ctx.save();
    const color = sourceId === 'c1' ? 'rgba(255,60,60,0.92)'
      : sourceId === 'c2' ? 'rgba(60,255,140,0.92)'
      : 'rgba(80,150,255,0.92)';
    const feather = mode === 'full' ? radius : radius * 0.45;
    const g = ctx.createRadialGradient(x, y, Math.max(2, radius - feather), x, y, radius);
    g.addColorStop(0, color);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  /* ------------------------------------------------------------------------
     3. 重建参数化双层蒙版（核心区 + 可调宽度融合外环 - Holdout 前景切边）
     ------------------------------------------------------------------------ */
  function rebuildDualMask(state) {
    const cCtx = coreMaskCanvas.getContext('2d');
    const rCtx = ringMaskCanvas.getContext('2d');
    const hCtx = holdoutCanvas.getContext('2d');
    cCtx.clearRect(0, 0, W, H);
    rCtx.clearRect(0, 0, W, H);
    hCtx.clearRect(0, 0, W, H);

    // 1) Holdout 切边：自动前景枪杆/手掌 + 创作者手涂 Holdout 笔触
    if (state.mask.autoClipForeground) {
      hCtx.save();
      hCtx.strokeStyle = '#ffffff';
      hCtx.lineCap = 'round';
      hCtx.lineWidth = 22;
      hCtx.beginPath();
      hCtx.moveTo(SPEAR_LINE.x1, SPEAR_LINE.y1);
      hCtx.lineTo(SPEAR_LINE.x2, SPEAR_LINE.y2);
      hCtx.stroke();
      hCtx.fillStyle = '#ffffff';
      hCtx.beginPath();
      hCtx.ellipse(466, 240, 22, 18, -0.4, 0, Math.PI * 2);
      hCtx.fill();
      // 眼妆像素硬锁区
      hCtx.fillRect(EYE_PROTECT_RECT.x, EYE_PROTECT_RECT.y, EYE_PROTECT_RECT.w, EYE_PROTECT_RECT.h);
      hCtx.restore();
    }
    state.mask.holdoutStrokes.forEach((st) => drawStrokePath(hCtx, st.points, st.width, '#ffffff'));

    // 2) 核心引导区轨迹段
    state.mask.segments.forEach((seg) => {
      if (!seg.visible) return;
      drawStrokePath(cCtx, seg.points, seg.width, '#ffffff');
    });

    // 3) 融合外环 = 核心区按 ringWidth 扩张 + 创作者局部增补融合区 + 长影拉伸
    const ringExpand = Math.max(0, state.mask.ringWidth);
    state.mask.segments.forEach((seg) => {
      if (!seg.visible) return;
      drawStrokePath(rCtx, seg.points, seg.width + ringExpand * 1.4, '#ffffff');
    });
    state.mask.ringStrokes.forEach((st) => drawStrokePath(rCtx, st.points, st.width, '#ffffff'));

    // 4) 核心区与外环严格受 Holdout 前景切边裁切（绝不溢入前景）
    cCtx.globalCompositeOperation = 'destination-out';
    cCtx.drawImage(holdoutCanvas, 0, 0);
    cCtx.globalCompositeOperation = 'source-over';

    rCtx.globalCompositeOperation = 'destination-out';
    rCtx.drawImage(holdoutCanvas, 0, 0);
    rCtx.drawImage(coreMaskCanvas, 0, 0);
    rCtx.globalCompositeOperation = 'source-over';
  }

  function drawStrokePath(ctx, pts, width, color) {
    if (!pts || pts.length < 2) return;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.stroke();
    ctx.restore();
  }

  /* ------------------------------------------------------------------------
     4. 渲染 2D 合成主画面（含图层栈合成、原地候选、Comping Brush、叠色与诊断）
     ------------------------------------------------------------------------ */
  function render2D(canvas, state) {
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, W, H);

    if (state.emptyDoc) {
      drawCheckerboard(ctx);
      return;
    }

    // 1) 如果正在查看 3D 随行数据通道（Depth / Normal / Object ID），直接渲染 Raw 数据透视
    if (state.activeSidecarPreview) {
      renderSidecarChannel(ctx, state.activeSidecarPreview);
      applyDiagnostics(canvas, state);
      return;
    }

    // 2) 基础底板与图层栈实时合成
    const compCtx = compositeCanvas.getContext('2d');
    compCtx.clearRect(0, 0, W, H);

    const plateLayer = state.layers.find((l) => l.id === 'layer-plate');
    if (plateLayer && plateLayer.visible) {
      compCtx.drawImage(plateCanvas, 0, 0);
    } else {
      drawCheckerboard(compCtx);
    }

    // 烘焙局部补片层（左下地面补丁）
    const bakedLayer = state.layers.find((l) => l.id === 'layer-baked');
    if (bakedLayer && bakedLayer.visible) {
      compCtx.save();
      const g = compCtx.createRadialGradient(210, 442, 8, 210, 442, 74);
      g.addColorStop(0, 'rgba(64, 96, 138, 0.42)');
      g.addColorStop(1, 'rgba(64, 96, 138, 0)');
      compCtx.fillStyle = g;
      compCtx.beginPath();
      compCtx.ellipse(210, 442, 74, 18, 0, 0, Math.PI * 2);
      compCtx.fill();
      compCtx.restore();
    }

    // 估计融合接触影（如果父层 AI-1 移位，影仍停在旧位，直观暴露“移位需重融”！）
    const shadowLayer = state.layers.find((l) => l.id === 'layer-est-shadow');
    if (shadowLayer && shadowLayer.visible) {
      compCtx.save();
      const sg = compCtx.createRadialGradient(552, 434, 8, 552, 434, 62);
      sg.addColorStop(0, 'rgba(0, 0, 0, 0.72)');
      sg.addColorStop(1, 'rgba(0, 0, 0, 0)');
      compCtx.fillStyle = sg;
      compCtx.beginPath();
      compCtx.ellipse(552, 434, 62, 16, 0, 0, Math.PI * 2);
      compCtx.fill();
      compCtx.restore();
    }

    // 已采用 AI-1 独立前景道具（支持移动 V 拖拽演示移位失效！）
    const propLayer = state.layers.find((l) => l.id === 'layer-ai-prop');
    if (propLayer && propLayer.visible) {
      compCtx.save();
      compCtx.translate(propLayer.offsetX || 0, propLayer.offsetY || 0);
      drawAdoptedBangbooAndSign(compCtx, state.adoptedSource || 'c1');
      compCtx.restore();
    }

    // 复合 FX 双子槽（绕枪能量环：本体 + 受限局部交互光独立开关）
    const fxLayer = state.layers.find((l) => l.id === 'layer-fx');
    if (fxLayer && fxLayer.visible) {
      drawCompositeFX(compCtx, fxLayer);
    }

    // 3D 随行通道包层（通道 B 浅景深前景反光锥/飞刃，可独立开关简易影）
    const d3Layer = state.layers.find((l) => l.id === 'layer-3d-fg');
    if (d3Layer && d3Layer.visible) {
      drawDropped3DLayer(compCtx, d3Layer, state.light3d.dofBlurPx);
    }

    // 复合图谱组确定性光学微调（如暗角/对比微调滑杆）
    const groupLayer = state.layers.find((l) => l.id === 'layer-graph-group');
    if (groupLayer && groupLayer.visible && groupLayer.params) {
      const vig = groupLayer.params.vignette / 100;
      if (vig > 0.01) {
        const vg = compCtx.createRadialGradient(W * 0.45, H * 0.44, 150, W * 0.5, H * 0.5, 480);
        vg.addColorStop(0, 'rgba(0,0,0,0)');
        vg.addColorStop(1, `rgba(4,5,8,${(vig * 0.62).toFixed(2)})`);
        compCtx.fillStyle = vg;
        compCtx.fillRect(0, 0, W, H);
      }
    }

    // 3) 创作者在途手修新笔触（验证“迟到结果遇新笔触不覆写”）
    if (state.manualPaintStrokes.length > 0) {
      state.manualPaintStrokes.forEach((st) => drawStrokePath(compCtx, st.points, st.width, st.color));
    }

    // 4) 若处于候选审核态（或串行队列首张就绪态），在选区内原地合成候选 / 拼装稿 / A-B 卷帘
    let displaySource = compositeCanvas;
    if (state.hudMode === 'review' || (state.hudMode === 'queue' && state.queue.c1Ready)) {
      buildReviewComposite(state);
      displaySource = reviewCanvas;
    }

    if (state.wipe.enabled) {
      const splitX = Math.round(W * state.wipe.ratio);
      // 左半边显示对比基准（原片），右半边显示当前审核/合成画面
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, splitX, H);
      ctx.clip();
      ctx.drawImage(plateCanvas, 0, 0);
      ctx.restore();

      ctx.save();
      ctx.beginPath();
      ctx.rect(splitX, 0, W - splitX, H);
      ctx.clip();
      ctx.drawImage(displaySource, 0, 0);
      ctx.restore();
    } else {
      ctx.drawImage(displaySource, 0, 0);
    }

    // 5) 漂移核对态：50% 轮廓叠图
    if (state.driftOverlay) {
      ctx.save();
      ctx.globalAlpha = 0.42;
      ctx.translate(18, -9);
      ctx.drawImage(cand2Canvas, 0, 0);
      ctx.restore();
      ctx.save();
      ctx.strokeStyle = '#d7bf98';
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1.5;
      ctx.strokeRect(486, 46, 200, 398);
      ctx.fillStyle = '#d7bf98';
      ctx.font = '11px monospace';
      ctx.fillText('轮廓漂移 Δ = 18.4px（超同基准阈值）', 492, 62);
      ctx.restore();
    }

    // 6) 生成前叠色预览覆层（核心引导区 + 暖沙融合外环 + 暗红 Holdout/硬锁禁区）
    if (state.mask.showOverlay && state.hudMode !== 'review') {
      drawMaskOverlay(ctx, state);
    }

    // 7) 5 级保护裁决冲突示警态（眼妆硬锁区红斜纹）
    if (state.protectionConflict) {
      drawConflictOverlay(ctx, EYE_PROTECT_RECT, 'L2 像素硬锁 · 眼妆保护区冲突');
    }

    // 8) Cosplay 安全审核误杀逃生态：显示可拖动「局部去上下文裁片框」
    if (state.hudMode === 'safety') {
      const r = state.safetyCropRect;
      ctx.save();
      ctx.fillStyle = 'rgba(11, 11, 12, 0.56)';
      ctx.beginPath();
      ctx.rect(0, 0, W, H);
      ctx.rect(r.x, r.y, r.w, r.h);
      ctx.fill('evenodd');

      ctx.strokeStyle = '#f4f4f5';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(r.x, r.y, r.w, r.h);
      ctx.setLineDash([]);
      ctx.fillStyle = '#1b1b1d';
      ctx.fillRect(r.x, r.y - 22, 198, 20);
      ctx.strokeStyle = 'rgba(255,255,255,0.2)';
      ctx.strokeRect(r.x, r.y - 22, 198, 20);
      ctx.fillStyle = '#ededee';
      ctx.font = '11px sans-serif';
      ctx.fillText('局部去上下文裁片（可拖动框选）', r.x + 6, r.y - 8);
      ctx.restore();
    }

    // 9) 通道诊断覆层（R / G / B / A / 红罩）
    applyDiagnostics(canvas, state);
  }

  function buildReviewComposite(state) {
    const rCtx = reviewCanvas.getContext('2d');
    rCtx.clearRect(0, 0, W, H);
    rCtx.drawImage(compositeCanvas, 0, 0);

    const activeCand = state.review.activeCandidate;
    if (activeCand === 'orig') return;

    // 计算允许写入区域 = 核心区 ∪ 融合外环（已严格扣除 Holdout 前景枪杆/手指与硬锁区！）
    const allow = makeOffscreen(W, H);
    const aCtx = allow.getContext('2d');
    aCtx.drawImage(coreMaskCanvas, 0, 0);
    aCtx.globalAlpha = 0.85;
    aCtx.drawImage(ringMaskCanvas, 0, 0);
    aCtx.globalAlpha = 1;

    const patch = makeOffscreen(W, H);
    const pCtx = patch.getContext('2d');
    if (activeCand === 'c1') {
      pCtx.drawImage(cand1Canvas, 0, 0);
    } else if (activeCand === 'c2') {
      pCtx.drawImage(cand2Canvas, 0, 0);
    } else if (activeCand === 'comp') {
      // 非破坏 Comping Brush 实时像素混合：以候选 2 为底，按 compMaskCanvas 局部采用候选 1 / 原图
      pCtx.drawImage(cand2Canvas, 0, 0);
      const maskData = compMaskCanvas.getContext('2d').getImageData(0, 0, W, H).data;
      const c1Data = cand1Canvas.getContext('2d').getImageData(0, 0, W, H).data;
      const origData = plateCanvas.getContext('2d').getImageData(0, 0, W, H).data;
      const outImg = pCtx.getImageData(0, 0, W, H);
      const out = outImg.data;
      for (let i = 0; i < out.length; i += 4) {
        const ma = maskData[i + 3] / 255;
        if (ma < 0.02) continue;
        const r = maskData[i], g = maskData[i + 1], b = maskData[i + 2];
        if (r > g && r > b) {
          out[i] = out[i] * (1 - ma) + c1Data[i] * ma;
          out[i + 1] = out[i + 1] * (1 - ma) + c1Data[i + 1] * ma;
          out[i + 2] = out[i + 2] * (1 - ma) + c1Data[i + 2] * ma;
        } else if (b > r && b > g) {
          out[i] = out[i] * (1 - ma) + origData[i] * ma;
          out[i + 1] = out[i + 1] * (1 - ma) + origData[i + 1] * ma;
          out[i + 2] = out[i + 2] * (1 - ma) + origData[i + 2] * ma;
        }
      }
      pCtx.putImageData(outImg, 0, 0);
    }

    pCtx.globalCompositeOperation = 'destination-in';
    pCtx.drawImage(allow, 0, 0);
    pCtx.globalCompositeOperation = 'source-over';
    rCtx.drawImage(patch, 0, 0);

    // 标出审核选区细框（提醒创作者正在原地查看候选）
    rCtx.save();
    rCtx.strokeStyle = 'rgba(244, 244, 245, 0.35)';
    rCtx.setLineDash([4, 4]);
    rCtx.lineWidth = 1;
    rCtx.strokeRect(482, 34, 212, 418);
    rCtx.restore();
  }

  function drawAdoptedBangbooAndSign(ctx, source) {
    // 简化清晰绘制已采纳的独立透明前景件（扣除了长枪前景遮挡，可随移动 V 平移）
    const tmp = makeOffscreen(W, H);
    const tCtx = tmp.getContext('2d');
    tCtx.drawImage(source === 'c2' ? cand2Canvas : cand1Canvas, 0, 0);
    tCtx.globalCompositeOperation = 'destination-in';
    tCtx.fillStyle = '#ffffff';
    tCtx.fillRect(500, 36, 185, 405);
    tCtx.globalCompositeOperation = 'destination-out';
    tCtx.drawImage(holdoutCanvas, 0, 0);
    tCtx.globalCompositeOperation = 'source-over';
    ctx.drawImage(tmp, 0, 0);
  }

  function drawCompositeFX(ctx, fxLayer) {
    ctx.save();
    // 局部交互光子槽（独立受控，仅落在长枪与手臂局部，绝不扩及整脸）
    if (fxLayer.fxLightOn) {
      const lg = ctx.createRadialGradient(458, 242, 8, 458, 242, 92);
      lg.addColorStop(0, 'rgba(104, 198, 255, 0.38)');
      lg.addColorStop(1, 'rgba(104, 198, 255, 0)');
      ctx.globalCompositeOperation = 'screen';
      ctx.fillStyle = lg;
      ctx.beginPath();
      ctx.arc(458, 242, 92, 0, Math.PI * 2);
      ctx.fill();
    }
    // 特效本体子槽（加性 Screen 发光绕枪光带）
    if (fxLayer.fxBodyOn) {
      ctx.globalCompositeOperation = 'screen';
      ctx.strokeStyle = 'rgba(148, 224, 255, 0.88)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.ellipse(486, 224, 62, 20, -0.68, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(110, 196, 255, 0.34)';
      ctx.lineWidth = 10;
      ctx.beginPath();
      ctx.ellipse(486, 224, 62, 20, -0.68, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawDropped3DLayer(ctx, d3Layer, blurPx) {
    ctx.save();
    // 独立简易接触影开关
    if (d3Layer.shadowVisible) {
      const sh = ctx.createRadialGradient(94, 466, 8, 94, 466, 62);
      sh.addColorStop(0, 'rgba(0,0,0,0.75)');
      sh.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = sh;
      ctx.beginPath();
      ctx.ellipse(94, 466, 62, 16, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    // 前景虚焦蓝白反光锥（复现漫展场照的近镜头大光圈浅景深夹帧）
    if (blurPx > 0) ctx.filter = `blur(${blurPx}px)`;
    ctx.fillStyle = '#3c68a8';
    ctx.beginPath();
    ctx.moveTo(64, 344);
    ctx.lineTo(100, 344);
    ctx.lineTo(132, 476);
    ctx.lineTo(36, 476);
    ctx.closePath();
    ctx.fill();
    // 白色反光带
    ctx.fillStyle = '#e4ebf6';
    ctx.beginPath();
    ctx.moveTo(57, 378);
    ctx.lineTo(108, 378);
    ctx.lineTo(116, 412);
    ctx.lineTo(49, 412);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(45, 430);
    ctx.lineTo(121, 430);
    ctx.lineTo(127, 456);
    ctx.lineTo(39, 456);
    ctx.closePath();
    ctx.fill();
    ctx.filter = 'none';
    ctx.restore();
  }

  function drawMaskOverlay(ctx, state) {
    ctx.save();
    // 外环以外轻度暗房压暗，明示像素级硬锁
    const outside = makeOffscreen(W, H);
    const oCtx = outside.getContext('2d');
    oCtx.fillStyle = 'rgba(11, 11, 12, 0.36)';
    oCtx.fillRect(0, 0, W, H);
    oCtx.globalCompositeOperation = 'destination-out';
    oCtx.drawImage(coreMaskCanvas, 0, 0);
    oCtx.drawImage(ringMaskCanvas, 0, 0);
    oCtx.globalCompositeOperation = 'source-over';
    ctx.drawImage(outside, 0, 0);

    // 融合外环：暖沙斜纹填充（与 --run 琥珀明确区分）
    const ringTint = makeOffscreen(W, H);
    const rt = ringTint.getContext('2d');
    rt.fillStyle = createStripePattern(rt, 'rgba(215, 191, 152, 0.28)', 'rgba(215, 191, 152, 0.08)');
    rt.fillRect(0, 0, W, H);
    rt.globalCompositeOperation = 'destination-in';
    rt.drawImage(ringMaskCanvas, 0, 0);
    ctx.drawImage(ringTint, 0, 0);

    // 核心引导区：冷中性青白填充
    const coreTint = makeOffscreen(W, H);
    const ct = coreTint.getContext('2d');
    ct.fillStyle = 'rgba(130, 198, 224, 0.28)';
    ct.fillRect(0, 0, W, H);
    ct.globalCompositeOperation = 'destination-in';
    ct.drawImage(coreMaskCanvas, 0, 0);
    ctx.drawImage(coreTint, 0, 0);

    // Holdout 前景切边与像素硬锁禁区：克制暗红斜线
    const holdTint = makeOffscreen(W, H);
    const ht = holdTint.getContext('2d');
    ht.fillStyle = createStripePattern(ht, 'rgba(207, 107, 103, 0.34)', 'rgba(207, 107, 103, 0.1)');
    ht.fillRect(0, 0, W, H);
    ht.globalCompositeOperation = 'destination-in';
    ht.drawImage(holdoutCanvas, 0, 0);
    ctx.drawImage(holdTint, 0, 0);

    // 标出眼妆像素硬锁虚框
    ctx.strokeStyle = '#cf6b67';
    ctx.lineWidth = 1.25;
    ctx.strokeRect(EYE_PROTECT_RECT.x, EYE_PROTECT_RECT.y, EYE_PROTECT_RECT.w, EYE_PROTECT_RECT.h);
    ctx.fillStyle = '#cf6b67';
    ctx.font = '10.5px sans-serif';
    ctx.fillText('硬锁 · 眼妆身份保护', EYE_PROTECT_RECT.x, EYE_PROTECT_RECT.y - 4);
    ctx.restore();
  }

  function drawConflictOverlay(ctx, rect, label) {
    ctx.save();
    ctx.fillStyle = createStripePattern(ctx, 'rgba(239, 122, 112, 0.45)', 'rgba(239, 122, 112, 0.14)');
    ctx.fillRect(rect.x - 10, rect.y - 10, rect.w + 20, rect.h + 20);
    ctx.strokeStyle = '#ef7a70';
    ctx.lineWidth = 2;
    ctx.strokeRect(rect.x - 10, rect.y - 10, rect.w + 20, rect.h + 20);
    ctx.fillStyle = '#1b1b1d';
    ctx.fillRect(rect.x - 10, rect.y - 32, 190, 20);
    ctx.strokeStyle = '#ef7a70';
    ctx.lineWidth = 1;
    ctx.strokeRect(rect.x - 10, rect.y - 32, 190, 20);
    ctx.fillStyle = '#ef7a70';
    ctx.font = '11px sans-serif';
    ctx.fillText(label, rect.x - 4, rect.y - 18);
    ctx.restore();
  }

  function createStripePattern(ctx, c1, c2) {
    const p = makeOffscreen(12, 12);
    const pc = p.getContext('2d');
    pc.fillStyle = c2;
    pc.fillRect(0, 0, 12, 12);
    pc.strokeStyle = c1;
    pc.lineWidth = 2;
    pc.beginPath();
    pc.moveTo(-2, 12);
    pc.lineTo(12, -2);
    pc.moveTo(4, 16);
    pc.lineTo(16, 4);
    pc.stroke();
    return ctx.createPattern(p, 'repeat');
  }

  /* ------------------------------------------------------------------------
     5. 3D 随行数据通道透视（Depth / Normal / Object ID Raw 隔离预览）
     ------------------------------------------------------------------------ */
  function renderSidecarChannel(ctx, channel) {
    if (channel === 'depth') {
      const g = ctx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, '#181818');
      g.addColorStop(0.62, '#4a4a4a');
      g.addColorStop(1, '#d8d8d8');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      // 主体中景灰值
      ctx.fillStyle = '#9e9e9e';
      ctx.beginPath();
      ctx.ellipse(326, 260, 68, 165, 0, 0, Math.PI * 2);
      ctx.fill();
      // 近镜头前景反光锥纯白深度
      ctx.fillStyle = '#f5f5f5';
      ctx.beginPath();
      ctx.moveTo(64, 344);
      ctx.lineTo(100, 344);
      ctx.lineTo(132, 476);
      ctx.lineTo(36, 476);
      ctx.closePath();
      ctx.fill();
    } else if (channel === 'normal') {
      ctx.fillStyle = '#7f80ff';
      ctx.fillRect(0, 0, W, H);
      const ng = ctx.createLinearGradient(40, 340, 130, 470);
      ng.addColorStop(0, '#c87cff');
      ng.addColorStop(0.5, '#84b4ff');
      ng.addColorStop(1, '#4ae0c2');
      ctx.fillStyle = ng;
      ctx.beginPath();
      ctx.moveTo(64, 344);
      ctx.lineTo(100, 344);
      ctx.lineTo(132, 476);
      ctx.lineTo(36, 476);
      ctx.closePath();
      ctx.fill();
    } else if (channel === 'id') {
      ctx.fillStyle = '#111214';
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#4e9af1';
      ctx.beginPath();
      ctx.moveTo(64, 344);
      ctx.lineTo(100, 344);
      ctx.lineTo(132, 476);
      ctx.lineTo(36, 476);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#d48c46';
      ctx.fillRect(518, 128, 114, 50);
      ctx.fillStyle = '#6ec494';
      ctx.beginPath();
      ctx.ellipse(552, 386, 36, 46, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = 'rgba(16,16,18,0.88)';
    ctx.fillRect(14, H - 34, 250, 22);
    ctx.fillStyle = '#ededee';
    ctx.font = '11px monospace';
    ctx.fillText(`Raw 随行通道隔离预览：${channel.toUpperCase()}（不受调色影响）`, 22, H - 19);
  }

  /* ------------------------------------------------------------------------
     6. 轻度 3D 视口渲染（2D 照片半透明叠底 + 透视地格 + 通道 B 浅景深三底快检）
     ------------------------------------------------------------------------ */
  function renderLight3D(canvas, state) {
    const ctx = canvas.getContext('2d');
    const l3 = state.light3d;
    ctx.clearRect(0, 0, W, H);

    // 通道 B 三底边缘快检底色（原图 / 黑底 / 白底）
    if (l3.edgeBg === 'black') {
      ctx.fillStyle = '#080809';
      ctx.fillRect(0, 0, W, H);
    } else if (l3.edgeBg === 'white') {
      ctx.fillStyle = '#f2f2f4';
      ctx.fillRect(0, 0, W, H);
    } else {
      ctx.fillStyle = '#14161a';
      ctx.fillRect(0, 0, W, H);
    }

    // 2D 照片底图置后叠底
    if (l3.edgeBg === 'plate' && l3.showPlate && l3.plateOrder === 'back') {
      ctx.save();
      ctx.globalAlpha = l3.plateOpacity / 100;
      ctx.drawImage(plateCanvas, 0, 0);
      ctx.restore();
    }

    // 3D 透视网格与地平线（仅在原图或黑底显示）
    if (l3.edgeBg === 'plate') {
      ctx.save();
      const horizonY = 316;
      const vpX = W * 0.48 + l3.camShiftX;
      ctx.strokeStyle = 'rgba(255,255,255,0.14)';
      ctx.lineWidth = 1;
      for (let i = -8; i <= 8; i++) {
        ctx.beginPath();
        ctx.moveTo(vpX, horizonY);
        ctx.lineTo(vpX + i * 115, H);
        ctx.stroke();
      }
      for (let r = 1; r <= 7; r++) {
        const y = horizonY + Math.pow(r / 7, 1.75) * (H - horizonY);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(W, y);
        ctx.stroke();
      }
      // 坐标轴
      ctx.strokeStyle = '#e06c75';
      ctx.beginPath();
      ctx.moveTo(vpX, 420);
      ctx.lineTo(vpX + 90, 420);
      ctx.stroke();
      ctx.strokeStyle = '#7ec67b';
      ctx.beginPath();
      ctx.moveTo(vpX, 420);
      ctx.lineTo(vpX, 345);
      ctx.stroke();
      ctx.restore();
    }

    // 绘制可拖拽/旋转的 3D 透明单件（通道 B：近景反光锥 + 简易分离影；或通道 A：结构粗模）
    ctx.save();
    const px = l3.propX;
    const py = l3.propY;
    if (l3.shadowSplit || l3.channel === 'B') {
      const sh = ctx.createRadialGradient(px, py + 62, 6, px, py + 62, 58);
      sh.addColorStop(0, l3.edgeBg === 'white' ? 'rgba(0,0,0,0.32)' : 'rgba(0,0,0,0.72)');
      sh.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = sh;
      ctx.beginPath();
      ctx.ellipse(px, py + 62, 58, 15, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    const blurPx = l3.channel === 'B' && l3.dofEnabled ? l3.dofBlurPx : 0;
    if (blurPx > 0) ctx.filter = `blur(${blurPx}px)`;

    if (l3.channel === 'B') {
      // 3D 前景蓝白反光锥（带透视面与高光）
      ctx.fillStyle = '#3b6cb3';
      ctx.beginPath();
      ctx.moveTo(px - 18, py - 60);
      ctx.lineTo(px + 18, py - 60);
      ctx.lineTo(px + 46, py + 66);
      ctx.lineTo(px - 46, py + 66);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#edf2fa';
      ctx.beginPath();
      ctx.moveTo(px - 26, py - 24);
      ctx.lineTo(px + 26, py - 24);
      ctx.lineTo(px + 33, py + 8);
      ctx.lineTo(px - 33, py + 8);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#1f2836';
      ctx.fillRect(px - 52, py + 58, 104, 12);
    } else {
      // 通道 A：3D 粗模白模/线框（原创机械结构参考）
      ctx.fillStyle = '#9aa3b2';
      ctx.strokeStyle = '#ededee';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(px - 22, py - 64);
      ctx.lineTo(px + 22, py - 64);
      ctx.lineTo(px + 36, py + 58);
      ctx.lineTo(px - 36, py + 58);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(px, py - 64);
      ctx.lineTo(px, py + 58);
      ctx.moveTo(px - 29, py);
      ctx.lineTo(px + 29, py);
      ctx.stroke();
    }
    ctx.filter = 'none';
    ctx.restore();

    // 2D 照片底图置前叠底（用于检查精确透视与握持落点）
    if (l3.edgeBg === 'plate' && l3.showPlate && l3.plateOrder === 'front') {
      ctx.save();
      ctx.globalAlpha = l3.plateOpacity / 100;
      ctx.drawImage(plateCanvas, 0, 0);
      ctx.restore();
    }

    // 视口角标：真实世界相机元数据与零污染声明
    ctx.save();
    ctx.fillStyle = 'rgba(21, 21, 22, 0.9)';
    ctx.fillRect(12, H - 32, 412, 22);
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.strokeRect(12, H - 32, 412, 22);
    ctx.fillStyle = '#a1a1a7';
    ctx.font = '11px monospace';
    const dofStr = l3.channel === 'B' && l3.dofEnabled ? ` · DOF f/${l3.fStop}` : ' · DOF 关';
    ctx.fillText(`36×24mm · ${l3.focalMm}mm · 2D 叠底仅本机临时态（零污染共享3D）${dofStr}`, 19, H - 17);
    ctx.restore();
  }

  /* ------------------------------------------------------------------------
     7. 单通道诊断滤镜（R / G / B / A / 红罩）与 100% 放大镜渲染
     ------------------------------------------------------------------------ */
  function applyDiagnostics(canvas, state) {
    const mode = state.diagnostic;
    if (!mode || mode === 'rgb') return;
    const ctx = canvas.getContext('2d');
    if (mode === 'ruby') {
      const ruby = makeOffscreen(W, H);
      const rc = ruby.getContext('2d');
      rc.fillStyle = 'rgba(214, 58, 58, 0.45)';
      rc.fillRect(0, 0, W, H);
      rc.globalCompositeOperation = 'destination-out';
      rc.drawImage(coreMaskCanvas, 0, 0);
      rc.drawImage(ringMaskCanvas, 0, 0);
      ctx.drawImage(ruby, 0, 0);
      return;
    }
    if (mode === 'a') {
      ctx.fillStyle = '#0b0b0c';
      ctx.fillRect(0, 0, W, H);
      ctx.drawImage(coreMaskCanvas, 0, 0);
      ctx.save();
      ctx.globalAlpha = 0.52;
      ctx.drawImage(ringMaskCanvas, 0, 0);
      ctx.restore();
      return;
    }
    const img = ctx.getImageData(0, 0, W, H);
    const d = img.data;
    const ch = mode === 'r' ? 0 : mode === 'g' ? 1 : 2;
    for (let i = 0; i < d.length; i += 4) {
      const v = d[i + ch];
      d[i] = v;
      d[i + 1] = v;
      d[i + 2] = v;
    }
    ctx.putImageData(img, 0, 0);
  }

  function drawLoupe(mainCanvas, loupeCanvas, cx, cy) {
    const lCtx = loupeCanvas.getContext('2d');
    const size = loupeCanvas.width;
    const zoom = 2.4;
    const srcSize = size / zoom;
    lCtx.clearRect(0, 0, size, size);
    lCtx.imageSmoothingEnabled = false;
    lCtx.drawImage(
      mainCanvas,
      Math.max(0, Math.min(W - srcSize, cx - srcSize / 2)),
      Math.max(0, Math.min(H - srcSize, cy - srcSize / 2)),
      srcSize,
      srcSize,
      0,
      0,
      size,
      size
    );
    lCtx.strokeStyle = 'rgba(244,244,245,0.45)';
    lCtx.lineWidth = 1;
    lCtx.beginPath();
    lCtx.moveTo(size / 2 - 8, size / 2);
    lCtx.lineTo(size / 2 + 8, size / 2);
    lCtx.moveTo(size / 2, size / 2 - 8);
    lCtx.lineTo(size / 2, size / 2 + 8);
    lCtx.stroke();
  }

  function drawCheckerboard(ctx) {
    const s = 14;
    for (let y = 0; y < H; y += s) {
      for (let x = 0; x < W; x += s) {
        ctx.fillStyle = ((x / s + y / s) % 2 === 0) ? '#141416' : '#1b1b1e';
        ctx.fillRect(x, y, s, s);
      }
    }
  }

  return {
    W,
    H,
    EYE_PROTECT_RECT,
    buildBasePlates,
    rebuildDualMask,
    render2D,
    renderLight3D,
    drawLoupe,
    paintCompMask,
    resetCompMask,
  };
})();
