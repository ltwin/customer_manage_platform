/* ==========================================================================
   cg-composite M0-A v2 · 照片级实时合成渲染引擎
   基于同构图真实摄影素材实现：像素无损保护蒙版、前景遮挡切边、
   双版 AI 候选原位对比与局部拼合画笔、3D 前景实时浅景深虚化、
   随行深度/法线通道透视与真实 PNG 成片导出。
   ========================================================================== */
(function () {
  const W = 1200;
  const H = 800;

  // 离线工作画布
  const maskCanvas = makeCanvas(W, H);       // 创作者涂抹的添加区（白色=允许植入）
  const protectCanvas = makeCanvas(W, H);    // 前景遮挡保护区（白色=长枪/人脸保护）
  const effMaskCanvas = makeCanvas(W, H);    // 有效蒙版 = mask - protect + 柔化过渡
  const compWeightCanvas = makeCanvas(W, H); // 局部拼合画笔权重（0=方案1，255=方案2）
  const blendedAiCanvas = makeCanvas(W, H);  // 实时拼合后的 AI 候选图
  const maskedAiCanvas = makeCanvas(W, H);   // 经过有效蒙版裁切后的 AI 植入图层
  const finalCanvas = makeCanvas(W, H);      // 完整合成结果（无 UI 辅助线，可直接导出）

  const assets = {
    base: null,
    cand1: null,
    cand2: null,
    cone: null,
    loaded: false,
  };

  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }

  function loadImage(src) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = src;
    });
  }

  async function initAssets(onReady) {
    const [base, cand1, cand2, cone] = await Promise.all([
      loadImage('assets/base-plate.jpg'),
      loadImage('assets/cand-1-street.jpg'),
      loadImage('assets/cand-2-beacon.jpg'),
      loadImage('assets/fg-cone.png'),
    ]);
    assets.base = base;
    assets.cand1 = cand1 || base;
    assets.cand2 = cand2 || cand1 || base;
    assets.cone = cone;
    assets.loaded = Boolean(base);
    resetCompWeight('c1');
    if (onReady) onReady();
  }

  /* ------------------------------------------------------------------------
     蒙版工具：清除、自动选右侧空地、手绘涂抹、自动保护前景长枪与面部
     ------------------------------------------------------------------------ */
  function clearMask() {
    maskCanvas.getContext('2d').clearRect(0, 0, W, H);
  }

  function clearProtect() {
    protectCanvas.getContext('2d').clearRect(0, 0, W, H);
  }

  function applyPresetRightZone() {
    clearMask();
    const ctx = maskCanvas.getContext('2d');
    ctx.save();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    // 紧贴右侧空地与长枪右侧空域，覆盖实测两版候选添加物全部像素
    ctx.moveTo(640, 28);
    ctx.lineTo(1185, 28);
    ctx.lineTo(1185, 788);
    ctx.lineTo(630, 788);
    ctx.quadraticCurveTo(605, 520, 640, 28);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function applyPresetSpearProtection() {
    clearProtect();
    const ctx = protectCanvas.getContext('2d');
    ctx.save();
    ctx.strokeStyle = '#ffffff';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    // 精确对齐本实拍照片中的斜向前景长枪枪杆与枪刃
    ctx.lineWidth = 36;
    ctx.beginPath();
    ctx.moveTo(368, 675);
    ctx.lineTo(600, 290);
    ctx.stroke();
    ctx.restore();
  }

  function paintMaskStroke(x0, y0, x1, y1, radius, mode) {
    const target = mode === 'protect' ? protectCanvas : maskCanvas;
    const ctx = target.getContext('2d');
    ctx.save();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = radius * 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
    ctx.restore();
  }

  function eraseMaskStroke(x0, y0, x1, y1, radius) {
    [maskCanvas, protectCanvas].forEach((c) => {
      const ctx = c.getContext('2d');
      ctx.save();
      ctx.globalCompositeOperation = 'destination-out';
      ctx.lineWidth = radius * 2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
      ctx.restore();
    });
  }

  function hasAnyMask() {
    const data = maskCanvas.getContext('2d').getImageData(0, 0, W, H).data;
    for (let i = 3; i < data.length; i += 64) {
      if (data[i] > 20) return true;
    }
    return false;
  }

  function isPointInFaceZone(x, y) {
    const dx = (x - 365) / 56;
    const dy = (y - 315) / 68;
    return dx * dx + dy * dy <= 1;
  }

  function rebuildEffectiveMask(featherPx, protectEnabled) {
    const ctx = effMaskCanvas.getContext('2d');
    ctx.clearRect(0, 0, W, H);
    ctx.save();
    if (featherPx > 0) {
      ctx.filter = `blur(${featherPx}px)`;
    }
    ctx.drawImage(maskCanvas, 0, 0);
    ctx.restore();

    if (protectEnabled) {
      ctx.save();
      ctx.globalCompositeOperation = 'destination-out';
      ctx.filter = 'blur(2px)';
      ctx.drawImage(protectCanvas, 0, 0);
      ctx.restore();
    }
  }

  /* ------------------------------------------------------------------------
     局部拼合画笔：在方案 1 与方案 2 之间做实时像素级无缝混合
     ------------------------------------------------------------------------ */
  function resetCompWeight(baseScheme) {
    const ctx = compWeightCanvas.getContext('2d');
    ctx.clearRect(0, 0, W, H);
    if (baseScheme === 'c2') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, W, H);
    }
  }

  function paintCompBlend(x0, y0, x1, y1, radius, targetScheme) {
    const ctx = compWeightCanvas.getContext('2d');
    ctx.save();
    ctx.lineWidth = radius * 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.filter = 'blur(10px)';
    if (targetScheme === 'c2') {
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = '#ffffff';
    } else {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.strokeStyle = '#ffffff';
    }
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
    ctx.restore();
  }

  function getActiveAiSource(state) {
    const scheme = state.aiResult.applied ? state.aiResult.adopted : state.aiResult.preview;
    if (scheme === 'c1') return assets.cand1;
    if (scheme === 'c2') return assets.cand2;
    // 局部拼合模式：底图用方案 1，按 compWeightCanvas 软混合方案 2
    const bctx = blendedAiCanvas.getContext('2d');
    bctx.clearRect(0, 0, W, H);
    if (assets.cand1) bctx.drawImage(assets.cand1, 0, 0, W, H);
    // 用临时画布切出方案 2 权重区
    const tmp = makeCanvas(W, H);
    const tctx = tmp.getContext('2d');
    if (assets.cand2) tctx.drawImage(assets.cand2, 0, 0, W, H);
    tctx.globalCompositeOperation = 'destination-in';
    tctx.drawImage(compWeightCanvas, 0, 0);
    bctx.drawImage(tmp, 0, 0);
    return blendedAiCanvas;
  }

  /* ------------------------------------------------------------------------
     核心合成渲染：输出纯净最终成片至 finalCanvas
     ------------------------------------------------------------------------ */
  function composeFinal(state) {
    const ctx = finalCanvas.getContext('2d');
    ctx.clearRect(0, 0, W, H);

    // 1. 底图
    const baseLayer = state.layers.find((l) => l.id === 'base');
    if (baseLayer && baseLayer.visible && assets.base) {
      ctx.save();
      ctx.globalAlpha = baseLayer.opacity / 100;
      ctx.drawImage(assets.base, 0, 0, W, H);
      ctx.restore();
    } else {
      drawCheckerboard(ctx, W, H);
    }

    // 2. AI 植入内容（正在审核候选 或 已落入图层）
    const aiLayer = state.layers.find((l) => l.id === 'ai-insert');
    const showAiReview = state.stage === 'review' || (state.stage === 'generating' && state.queue.c1Ready);
    const showAiLayer = Boolean(aiLayer && aiLayer.visible);

    if (showAiReview || showAiLayer) {
      rebuildEffectiveMask(state.mask.feather, state.mask.protectEnabled);
      const srcImg = getActiveAiSource(state);
      if (srcImg) {
        const mctx = maskedAiCanvas.getContext('2d');
        mctx.clearRect(0, 0, W, H);
        mctx.drawImage(srcImg, 0, 0, W, H);
        mctx.globalCompositeOperation = 'destination-in';
        mctx.drawImage(effMaskCanvas, 0, 0);
        mctx.globalCompositeOperation = 'source-over';

        ctx.save();
        const op = showAiLayer ? aiLayer.opacity / 100 : 1;
        const dx = showAiLayer ? aiLayer.offsetX : 0;
        const dy = showAiLayer ? aiLayer.offsetY : 0;
        ctx.globalAlpha = op;
        if (showAiLayer && aiLayer.blendMode && aiLayer.blendMode !== 'normal') {
          ctx.globalCompositeOperation = aiLayer.blendMode;
        }
        ctx.drawImage(maskedAiCanvas, dx, dy);

        // 若关闭了「地面反光与接触影」子开关，温和压回局部底部反光示意独立可控
        if (showAiLayer && !aiLayer.shadowVisible && assets.base) {
          ctx.save();
          ctx.globalAlpha = 0.42;
          ctx.beginPath();
          ctx.rect(690 + dx, 690 + dy, 480, 105);
          ctx.clip();
          ctx.drawImage(assets.base, 0, 0, W, H);
          ctx.restore();
        }
        ctx.restore();
      }
    }

    // 3. 可选能量特效层（演示复合 FX 双独立子槽：特效本体 + 环境反光）
    const fxLayer = state.layers.find((l) => l.id === 'fx-energy');
    if (fxLayer && fxLayer.visible) {
      drawEnergyFxLayer(ctx, fxLayer);
    }

    // 4. 3D 前景反光锥（已落层或在 3D 视口中实时编辑）
    const propLayer = state.layers.find((l) => l.id === 'fg-3d-cone');
    if (propLayer && propLayer.visible && assets.cone) {
      draw3DCone(ctx, state.prop3d, propLayer.opacity / 100, propLayer.shadowVisible !== false);
    }
  }

  function drawEnergyFxLayer(ctx, fxLayer) {
    ctx.save();
    ctx.globalAlpha = fxLayer.opacity / 100;
    // 子槽 B：环境局部交互光（可独立关闭）
    if (fxLayer.lightVisible !== false) {
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      const glow = ctx.createRadialGradient(730, 390, 12, 730, 390, 270);
      glow.addColorStop(0, 'rgba(92, 208, 255, 0.34)');
      glow.addColorStop(0.5, 'rgba(65, 160, 245, 0.14)');
      glow.addColorStop(1, 'rgba(65, 160, 245, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(420, 100, 620, 580);
      ctx.restore();
    }
    // 子槽 A：特效本体（可独立关闭）
    if (fxLayer.bodyVisible !== false) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = 'rgba(130, 224, 255, 0.85)';
      ctx.lineWidth = 4;
      ctx.shadowColor = '#4dc9ff';
      ctx.shadowBlur = 18;
      ctx.beginPath();
      ctx.moveTo(645, 535);
      ctx.bezierCurveTo(705, 435, 745, 345, 815, 228);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(235, 248, 255, 0.92)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(662, 520);
      ctx.bezierCurveTo(728, 430, 720, 340, 822, 238);
      ctx.stroke();

      // 细碎光点粒子
      const sparks = [
        [692, 470, 3], [728, 405, 2.2], [766, 336, 3.2], [790, 286, 2],
        [710, 442, 1.8], [750, 368, 2.5], [805, 255, 2.6], [676, 496, 2],
      ];
      ctx.fillStyle = 'rgba(210, 245, 255, 0.92)';
      for (const [sx, sy, sr] of sparks) {
        ctx.beginPath();
        ctx.arc(sx, sy, sr, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
    ctx.restore();
  }

  function draw3DCone(ctx, prop3d, opacity, showShadow) {
    const drawW = Math.round(250 * prop3d.scale);
    const drawH = Math.round(drawW * (assets.cone.height / assets.cone.width));
    const left = prop3d.x - drawW / 2;
    const top = prop3d.y - drawH / 2;
    const blurPx = prop3d.dofBlur;

    ctx.save();
    ctx.globalAlpha = opacity;

    // 独立接触影（可开关）
    if (showShadow) {
      ctx.save();
      ctx.filter = `blur(${Math.max(4, blurPx + 4)}px)`;
      ctx.fillStyle = 'rgba(0, 0, 0, 0.62)';
      ctx.beginPath();
      ctx.ellipse(prop3d.x + 8, top + drawH - 16, drawW * 0.48, drawH * 0.08, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 实时浅景深虚化前景反光锥
    ctx.save();
    if (blurPx > 0.2) {
      ctx.filter = `blur(${blurPx.toFixed(1)}px)`;
    }
    ctx.drawImage(assets.cone, left, top, drawW, drawH);
    ctx.restore();
    ctx.restore();
  }

  function drawCheckerboard(ctx, w, h) {
    const sz = 20;
    for (let y = 0; y < h; y += sz) {
      for (let x = 0; x < w; x += sz) {
        ctx.fillStyle = ((x / sz + y / sz) % 2 === 0) ? '#1c1c1f' : '#131316';
        ctx.fillRect(x, y, sz, sz);
      }
    }
  }

  /* ------------------------------------------------------------------------
     主视口渲染（支持 2D 合成、3D 道具视口、拉帘对比、单通道与随行通道预览）
     ------------------------------------------------------------------------ */
  function renderViewport(canvas, state) {
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, W, H);

    if (state.viewMode === '3d') {
      render3DViewport(ctx, state);
      return;
    }

    composeFinal(state);

    // 拉帘对比原片模式
    if (state.compare.enabled && assets.base) {
      const splitX = Math.round(W * state.compare.ratio);
      ctx.drawImage(assets.base, 0, 0, splitX, H, 0, 0, splitX, H);
      ctx.drawImage(finalCanvas, splitX, 0, W - splitX, H, splitX, 0, W - splitX, H);
    } else {
      ctx.drawImage(finalCanvas, 0, 0);
    }

    // 3D 随行通道预览（深度图 / 法线图）
    if (state.sidecarPreview) {
      renderSidecarPass(ctx, state);
      return;
    }

    // 单通道 / 红罩检查模式
    if (state.inspect !== 'rgb') {
      applyDiagnosticFilter(ctx, state.inspect, state);
    }

    // 仅在已有选区或主动使用保护笔时叠显蒙版，初始进入保持 100% 纯净原片
    const showMaskOverlay =
      state.mask.showOverlay &&
      ((state.mask.hasSelection && (state.stage === 'select' || state.stage === 'compose' || state.stage === 'safety')) ||
        state.activeTool === 'select-protect');

    if (showMaskOverlay) {
      drawMaskOverlay(ctx, state);
    }

    // 若画笔误触面部保护区，短暂显示克制的虚线环提示而不污染常态画面
    if (state.faceGuardFlash) {
      ctx.save();
      ctx.strokeStyle = 'rgba(239, 122, 112, 0.92)';
      ctx.lineWidth = 2.5;
      ctx.setLineDash([7, 5]);
      ctx.beginPath();
      ctx.ellipse(365, 315, 58, 70, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 安全误杀局部裁片重试框
    if (state.stage === 'safety') {
      drawSafetyCropGuide(ctx);
    }
  }

  function render3DViewport(ctx, state) {
    // 1. 底色 / 透明边缘检查背景
    if (state.prop3d.edgeBg === 'black') {
      ctx.fillStyle = '#050506';
      ctx.fillRect(0, 0, W, H);
    } else if (state.prop3d.edgeBg === 'white') {
      ctx.fillStyle = '#ececef';
      ctx.fillRect(0, 0, W, H);
    } else {
      // 原图模式：先画暗房 3D 空间背景 + 半透明 2D 照片底图
      ctx.fillStyle = '#111114';
      ctx.fillRect(0, 0, W, H);
      composeFinal({
        ...state,
        layers: state.layers.map((l) => (l.id === 'fg-3d-cone' ? { ...l, visible: false } : l)),
      });
      ctx.save();
      ctx.globalAlpha = state.prop3d.plateOpacity / 100;
      ctx.drawImage(finalCanvas, 0, 0);
      ctx.restore();
    }

    // 2. 透视地平面网格（帮助创作者一眼对齐地面与镜头透视）
    if (state.prop3d.edgeBg === 'plate') {
      ctx.save();
      const horizonY = 470;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
      ctx.lineWidth = 1;
      for (let i = -8; i <= 8; i++) {
        ctx.beginPath();
        ctx.moveTo(W / 2 + i * 24, horizonY);
        ctx.lineTo(W / 2 + i * 210, H + 40);
        ctx.stroke();
      }
      for (let r = 1; r <= 7; r++) {
        const t = Math.pow(r / 7, 1.7);
        const y = horizonY + t * (H - horizonY);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(W, y);
        ctx.stroke();
      }
      ctx.strokeStyle = 'rgba(130, 200, 255, 0.32)';
      ctx.beginPath();
      ctx.moveTo(0, horizonY);
      ctx.lineTo(W, horizonY);
      ctx.stroke();
      ctx.restore();
    }

    // 3. 实时渲染 3D 前景反光锥 + 可拖拽定位边框
    if (assets.cone) {
      draw3DCone(ctx, state.prop3d, 1, state.prop3d.shadowSplit);

      const drawW = Math.round(250 * state.prop3d.scale);
      const drawH = Math.round(drawW * (assets.cone.height / assets.cone.width));
      const left = state.prop3d.x - drawW / 2;
      const top = state.prop3d.y - drawH / 2;

      ctx.save();
      ctx.strokeStyle = 'rgba(244, 244, 245, 0.55)';
      ctx.setLineDash([6, 5]);
      ctx.lineWidth = 1.5;
      ctx.strokeRect(left - 6, top - 6, drawW + 12, drawH + 12);
      // 四角定位点
      ctx.setLineDash([]);
      ctx.fillStyle = '#f4f4f5';
      const pts = [
        [left - 6, top - 6],
        [left + drawW + 6, top - 6],
        [left - 6, top + drawH + 6],
        [left + drawW + 6, top + drawH + 6],
      ];
      for (const [px, py] of pts) {
        ctx.beginPath();
        ctx.arc(px, py, 4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  function drawMaskOverlay(ctx, state) {
    // 蓝色半透明提示「要添加物体的区域」
    const tint = makeCanvas(W, H);
    const tctx = tint.getContext('2d');
    tctx.fillStyle = 'rgba(110, 200, 248, 0.34)';
    tctx.fillRect(0, 0, W, H);
    tctx.globalCompositeOperation = 'destination-in';
    tctx.drawImage(maskCanvas, 0, 0);
    if (state.mask.protectEnabled) {
      tctx.globalCompositeOperation = 'destination-out';
      tctx.drawImage(protectCanvas, 0, 0);
    }
    ctx.drawImage(tint, 0, 0);

    // 柔和红色提示「已保护的前景（长枪与面部）」
    if (state.mask.protectEnabled) {
      const pt = makeCanvas(W, H);
      const pctx = pt.getContext('2d');
      pctx.fillStyle = 'rgba(239, 122, 112, 0.36)';
      pctx.fillRect(0, 0, W, H);
      pctx.globalCompositeOperation = 'destination-in';
      pctx.drawImage(protectCanvas, 0, 0);
      ctx.drawImage(pt, 0, 0);
    }
  }

  function drawSafetyCropGuide(ctx) {
    ctx.save();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.56)';
    ctx.fillRect(0, 0, W, H);
    const rx = 685, ry = 36, rw = 485, rh = 735;
    ctx.clearRect(rx, ry, rw, rh);
    ctx.drawImage(finalCanvas, rx, ry, rw, rh, rx, ry, rw, rh);
    ctx.strokeStyle = '#7bcf9b';
    ctx.lineWidth = 2.5;
    ctx.setLineDash([8, 6]);
    ctx.strokeRect(rx, ry, rw, rh);
    ctx.setLineDash([]);
    ctx.fillStyle = '#151517';
    ctx.fillRect(rx + 12, ry + 12, 236, 30);
    ctx.fillStyle = '#7bcf9b';
    ctx.font = '600 13px -apple-system, PingFang SC, sans-serif';
    ctx.fillText('仅提交此局部空地重试（避开人物）', rx + 22, ry + 32);
    ctx.restore();
  }

  function renderSidecarPass(ctx, state) {
    if (state.sidecarPreview === 'depth') {
      // 模拟真实深度通道：远景黑、中景人物灰、前景 3D 反光锥纯白
      const g = ctx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, '#101014');
      g.addColorStop(0.55, '#2b2b32');
      g.addColorStop(1, '#585862');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      ctx.save();
      ctx.globalAlpha = 0.32;
      ctx.filter = 'grayscale(100%) contrast(1.2)';
      ctx.drawImage(finalCanvas, 0, 0);
      ctx.restore();
      if (assets.cone) {
        const tmp = makeCanvas(W, H);
        const tctx = tmp.getContext('2d');
        draw3DCone(tctx, { ...state.prop3d, dofBlur: 0 }, 1, false);
        tctx.globalCompositeOperation = 'source-in';
        tctx.fillStyle = '#f5f5f7';
        tctx.fillRect(0, 0, W, H);
        ctx.drawImage(tmp, 0, 0);
      }
    } else if (state.sidecarPreview === 'normal') {
      // 模拟相机空间法线通道（经典蓝紫/青/粉法线视图）
      ctx.fillStyle = '#7c7cf5';
      ctx.fillRect(0, 0, W, H);
      const fl = ctx.createLinearGradient(0, 470, 0, H);
      fl.addColorStop(0, '#80d8a8');
      fl.addColorStop(1, '#68e2bc');
      ctx.fillStyle = fl;
      ctx.fillRect(0, 470, W, H - 470);
      ctx.save();
      ctx.globalAlpha = 0.28;
      ctx.drawImage(finalCanvas, 0, 0);
      ctx.restore();
      if (assets.cone) {
        const tmp = makeCanvas(W, H);
        const tctx = tmp.getContext('2d');
        draw3DCone(tctx, { ...state.prop3d, dofBlur: 0 }, 1, false);
        tctx.globalCompositeOperation = 'source-in';
        const ng = tctx.createLinearGradient(state.prop3d.x - 100, 0, state.prop3d.x + 100, 0);
        ng.addColorStop(0, '#5ce0d8');
        ng.addColorStop(0.5, '#8c92ff');
        ng.addColorStop(1, '#f282b8');
        tctx.fillStyle = ng;
        tctx.fillRect(0, 0, W, H);
        ctx.drawImage(tmp, 0, 0);
      }
    }
  }

  function applyDiagnosticFilter(ctx, mode, state) {
    if (mode === 'ruby') {
      const overlay = makeCanvas(W, H);
      const octx = overlay.getContext('2d');
      octx.fillStyle = 'rgba(220, 46, 56, 0.52)';
      octx.fillRect(0, 0, W, H);
      octx.globalCompositeOperation = 'destination-out';
      rebuildEffectiveMask(state.mask.feather, state.mask.protectEnabled);
      octx.drawImage(effMaskCanvas, 0, 0);
      ctx.drawImage(overlay, 0, 0);
      return;
    }
    if (mode === 'a') {
      rebuildEffectiveMask(state.mask.feather, state.mask.protectEnabled);
      ctx.fillStyle = '#08080a';
      ctx.fillRect(0, 0, W, H);
      ctx.drawImage(effMaskCanvas, 0, 0);
      return;
    }
    const imgData = ctx.getImageData(0, 0, W, H);
    const d = imgData.data;
    const ch = mode === 'r' ? 0 : mode === 'g' ? 1 : 2;
    for (let i = 0; i < d.length; i += 4) {
      const v = d[i + ch];
      d[i] = d[i + 1] = d[i + 2] = v;
    }
    ctx.putImageData(imgData, 0, 0);
  }

  function renderLoupe(loupeCanvas, srcCanvas, cx, cy) {
    const lctx = loupeCanvas.getContext('2d');
    const lw = loupeCanvas.width;
    const lh = loupeCanvas.height;
    const sampleSize = 88;
    lctx.clearRect(0, 0, lw, lh);
    lctx.drawImage(
      srcCanvas,
      Math.max(0, Math.min(W - sampleSize, cx - sampleSize / 2)),
      Math.max(0, Math.min(H - sampleSize, cy - sampleSize / 2)),
      sampleSize,
      sampleSize,
      0,
      0,
      lw,
      lh
    );
    // 中心十字准星
    lctx.strokeStyle = 'rgba(255,255,255,0.45)';
    lctx.lineWidth = 1;
    lctx.beginPath();
    lctx.moveTo(lw / 2 - 10, lh / 2);
    lctx.lineTo(lw / 2 + 10, lh / 2);
    lctx.moveTo(lw / 2, lh / 2 - 10);
    lctx.lineTo(lw / 2, lh / 2 + 10);
    lctx.stroke();
  }

  function renderExportPreview(targetCanvas, state) {
    composeFinal(state);
    const tctx = targetCanvas.getContext('2d');
    tctx.clearRect(0, 0, W, H);
    tctx.drawImage(finalCanvas, 0, 0);
  }

  function exportFinalDataURL(state, format) {
    composeFinal(state);
    const mime = format === 'jpeg' ? 'image/jpeg' : 'image/png';
    return finalCanvas.toDataURL(mime, 0.94);
  }

  function hitTest3DCone(x, y, prop3d) {
    if (!assets.cone) return false;
    const drawW = 250 * prop3d.scale;
    const drawH = drawW * (assets.cone.height / assets.cone.width);
    return (
      x >= prop3d.x - drawW / 2 - 16 &&
      x <= prop3d.x + drawW / 2 + 16 &&
      y >= prop3d.y - drawH / 2 - 16 &&
      y <= prop3d.y + drawH / 2 + 16
    );
  }

  window.StudioEngine = {
    W,
    H,
    initAssets,
    clearMask,
    clearProtect,
    applyPresetRightZone,
    applyPresetSpearProtection,
    paintMaskStroke,
    eraseMaskStroke,
    hasAnyMask,
    isPointInFaceZone,
    resetCompWeight,
    paintCompBlend,
    renderViewport,
    renderLoupe,
    renderExportPreview,
    exportFinalDataURL,
    hitTest3DCone,
  };
})();
