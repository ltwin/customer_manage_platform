/* ==========================================================================
   cg-composite M0-A v2 · 成品级暗房交互控制器
   核心理念：从真实原片出发的 4 步可完整跑通闭环 + 新手 AI 一键同源协同
   + 渐进披露（高手通道检查/3D 随行通道/评审异常剧本按需展开，零首屏小字堆砌）
   ========================================================================== */
(function () {
  const E = window.StudioEngine;
  const ico = window.svgIcon;

  /* ------------------------------------------------------------------------
     精简 11 工具（全套 Lucide 线性 SVG 图标，无 Unicode 杂符号）
     ------------------------------------------------------------------------ */
  const TOOLS = [
    { id: 'move', key: 'V', label: '移动图层 (V)', icon: 'move', group: 1 },
    { id: 'hand', key: 'H', label: '抓手平移 (H)', icon: 'hand', group: 1 },
    { id: 'select-add', key: 'L', label: '涂抹添加区 (L)', icon: 'lasso', group: 2 },
    { id: 'select-protect', key: 'P', label: '保护前景遮挡 (P)', icon: 'shield', group: 2 },
    { id: 'brush', key: 'B', label: '手修画笔 (B)', icon: 'brush', group: 2 },
    { id: 'eraser', key: 'E', label: '擦除选区 (E)', icon: 'eraser', group: 2 },
    { id: 'marquee', key: 'M', label: '矩形选框 (M)', icon: 'marquee', group: 3 },
    { id: 'crop', key: 'C', label: '裁切构图 (C)', icon: 'crop', group: 3 },
    { id: 'eyedropper', key: 'I', label: '吸管取色 (I)', icon: 'pipette', group: 3 },
    { id: 'dodge', key: 'O', label: '局部提亮/压暗 (O)', icon: 'sun', group: 3 },
    { id: 'zoom', key: 'Z', label: '缩放视图 (Z)', icon: 'zoom', group: 3 },
  ];

  const REF_LIBRARY = [
    {
      id: 'ref-sign',
      name: '蓝白街灯路牌',
      thumb: 'assets/ref-signpost.jpg',
      intent: '对齐现场光影',
      egress: true,
    },
    {
      id: 'ref-mascot',
      name: '机械邦布（桌面截图）',
      thumb: 'assets/ref-mascot.jpg',
      intent: '提取道具主体',
      egress: true,
    },
  ];

  const INTENT_CHOICES = [
    { value: '提取道具主体', desc: '自动过滤截图里的杂物与背景' },
    { value: '对齐现场光影', desc: '保留道具造型并匹配暗顶场照质感' },
    { value: '仅借几何轮廓', desc: '只参考姿态与结构，重新设计材质' },
    { value: '材质同步画布', desc: '参考其表面材质与冷暖反光' },
  ];

  const BLEND_OPTIONS = [
    { value: 'normal', label: '正常' },
    { value: 'screen', label: '滤色（适合发光）' },
    { value: 'multiply', label: '正片叠底（适合阴影）' },
    { value: 'overlay', label: '叠加' },
    { value: 'soft-light', label: '柔光' },
  ];

  const STARTER_PRESETS = [
    { id: 'prop-insert', title: '漫展场照半合成（推荐）', desc: '保留原片人物与现场灯阵，右侧精准植入新道具' },
    { id: 'fg-bokeh', title: '前景 3D 虚焦夹帧', desc: '在真实照片前摆放 3D 透明前景件并实时调浅景深' },
    { id: 'wrap-fx', title: '绕体轻度能量特效', desc: '自动建好特效本体 + 独立可关的环境反光层' },
    { id: 'free-bg', title: '自由换景快速融图', desc: '自动锁定人物五官，快速测试多版新背景光影' },
  ];

  /* ------------------------------------------------------------------------
     统一应用状态（从干净原片出发，逐步演化成完整大片）
     ------------------------------------------------------------------------ */
  const state = {
    demoName: '标准创作流程',
    widthMode: 'full', // full | 1440 | 1280 | 1024
    tier: 'wide',
    emptyDoc: false,
    viewMode: '2d', // '2d' | '3d'
    stage: 'select', // 'select' | 'compose' | 'generating' | 'review' | 'done' | 'safety'
    activeTool: 'select-add',
    agentOpen: false,
    dockOpen: true,
    inspect: 'rgb', // rgb | r | g | b | a | ruby
    loupe: { enabled: false, visible: false, x: 600, y: 400 },
    sidecarPreview: null, // null | 'depth' | 'normal'
    compare: { enabled: false, ratio: 0.5 },
    alert: null, // { tone: 'danger'|'warning'|'info', text, actionLabel?, onAction? }
    faceGuardFlash: false,

    mask: {
      hasSelection: false,
      protectEnabled: true,
      brushRadius: 46,
      feather: 14,
      showOverlay: true,
    },

    references: REF_LIBRARY.map((r) => ({ ...r })),
    prompt: '在右侧空地加入蓝白街灯路牌和机械邦布，保持现场冷蓝反光与长枪遮挡',

    queue: {
      c1Ready: false,
      c2Ready: false,
      progress: 0,
      timers: [],
    },

    aiResult: {
      preview: 'c1', // 'c1' | 'c2' | 'blend'
      adopted: 'c1',
      applied: false,
      compBrushActive: false,
      compPaintTarget: 'c2', // 刷入方案 2 或 方案 1
      compBrushRadius: 56,
    },

    prop3d: {
      added: false,
      x: 158,
      y: 650,
      scale: 0.96,
      dofBlur: 5.5, // f/1.8 柔和前散景
      plateOpacity: 68,
      edgeBg: 'plate', // 'plate' | 'black' | 'white'
      shadowSplit: true,
      mode: 'transparent', // 'transparent' | 'ai-ref'
    },

    layers: [
      {
        id: 'base',
        name: '原片底图 · 漫展场照',
        kind: 'base',
        visible: true,
        opacity: 100,
        blendMode: 'normal',
        thumb: 'assets/base-plate.jpg',
        locked: true,
        subText: '原始实拍 · 五官与长枪已保护',
      },
    ],
    selectedLayerId: 'base',

    chat: [
      {
        role: 'ai',
        text: '你好！我可以陪你一起完成这张漫展场照半合成。你可以自己在画布上涂抹选区，也可以直接让我先帮你跑通第一遍，随时都能手修接管。',
        quick: true,
      },
    ],

    exportFmt: 'png',
    exportModalOpen: false,
    openPopover: null, // 'inspect' | 'demo' | 'ref:<id>' | 'blend'
    history: [],
    redoStack: [],
  };

  /* ------------------------------------------------------------------------
     DOM 快捷引用
     ------------------------------------------------------------------------ */
  const $ = (id) => document.getElementById(id);
  const workbenchEl = $('workbench');
  const mainCanvas = $('main-canvas');
  const loupeCanvas = $('loupe-canvas');
  const loupeRing = $('loupe-ring');
  const photoFrame = $('photo-frame');
  const portalRoot = $('portal-root');

  let toastTimer = null;

  function hydrateStaticIcons() {
    document.querySelectorAll('[data-ico]').forEach((el) => {
      const name = el.getAttribute('data-ico');
      const size = Number(el.getAttribute('data-size')) || 15;
      el.innerHTML = ico(name, size);
    });
    const knob = $('wipe-knob');
    if (knob) knob.innerHTML = ico('columns', 14);
  }

  function showToast(text, action) {
    const el = $('toast');
    el.innerHTML = '';
    const span = document.createElement('span');
    span.textContent = text;
    el.appendChild(span);
    if (action) {
      const btn = document.createElement('button');
      btn.className = 'btn btn-surface btn-sm';
      btn.textContent = action.label;
      btn.onclick = () => {
        el.hidden = true;
        action.onClick();
      };
      el.appendChild(btn);
    }
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.hidden = true;
    }, action ? 4000 : 2600);
  }

  function clearQueueTimers() {
    state.queue.timers.forEach((t) => clearTimeout(t));
    state.queue.timers = [];
  }

  function closePopover() {
    state.openPopover = null;
    portalRoot.innerHTML = '';
    $('btn-inspect-menu')?.setAttribute('aria-expanded', 'false');
    $('btn-demo-menu')?.setAttribute('aria-expanded', 'false');
  }

  function pushUndo(label) {
    state.history.push({
      label,
      stage: state.stage,
      viewMode: state.viewMode,
      layers: JSON.parse(JSON.stringify(state.layers)),
      prop3d: { ...state.prop3d },
      aiResult: { ...state.aiResult },
      mask: { ...state.mask },
    });
    if (state.history.length > 20) state.history.shift();
    state.redoStack = [];
  }

  function restoreSnapshot(snap) {
    state.stage = snap.stage;
    state.viewMode = snap.viewMode;
    state.layers = JSON.parse(JSON.stringify(snap.layers));
    state.prop3d = { ...snap.prop3d };
    state.aiResult = { ...snap.aiResult };
    state.mask = { ...snap.mask };
    if (!state.layers.some((l) => l.id === state.selectedLayerId)) {
      state.selectedLayerId = state.layers[0]?.id || 'base';
    }
    renderAll();
  }

  /* ------------------------------------------------------------------------
     核心业务动作：清晰、直觉、每步都有即时画面反馈
     ------------------------------------------------------------------------ */
  function selectRightZonePreset() {
    pushUndo('一键选中右侧空地');
    E.applyPresetRightZone();
    if (state.mask.protectEnabled) {
      E.applyPresetSpearProtection();
    }
    state.mask.hasSelection = true;
    state.mask.showOverlay = true;
    state.stage = 'compose';
    state.alert = null;
    showToast('已选中右侧空地，并自动避开前景长枪与面部');
    renderAll();
  }

  function startGenerate() {
    if (!state.mask.hasSelection) {
      selectRightZonePreset();
    }
    clearQueueTimers();
    pushUndo('生成 2 版候选');
    state.stage = 'generating';
    state.viewMode = '2d';
    state.alert = null;
    state.queue.c1Ready = false;
    state.queue.c2Ready = false;
    state.queue.progress = 18;
    state.aiResult.preview = 'c1';
    state.aiResult.compBrushActive = false;
    E.resetCompWeight('c1');
    renderAll();

    // 流式进度：先出第 1 版立刻上画布，再出第 2 版
    state.queue.timers.push(
      setTimeout(() => {
        state.queue.progress = 55;
        state.queue.c1Ready = true;
        state.aiResult.preview = 'c1';
        renderAll();
      }, 900)
    );
    state.queue.timers.push(
      setTimeout(() => {
        state.queue.progress = 100;
        state.queue.c2Ready = true;
        state.stage = 'review';
        renderAll();
        showToast('2 版方案已生成，可切换对比或用局部拼合画笔融合');
      }, 2000)
    );
  }

  function stopRemainingAndUseFirst() {
    clearQueueTimers();
    state.queue.c1Ready = true;
    state.queue.c2Ready = false;
    state.stage = 'review';
    state.aiResult.preview = 'c1';
    renderAll();
    showToast('已保留第 1 版并取消剩余排队');
  }

  function applyAiToLayer() {
    pushUndo('确认放入图层');
    const chosen = state.aiResult.preview;
    state.aiResult.adopted = chosen;
    state.aiResult.applied = true;
    state.aiResult.compBrushActive = false;
    state.mask.showOverlay = false;
    state.stage = 'done';
    state.activeTool = 'move';
    state.alert = null;

    const label =
      chosen === 'c1'
        ? '右侧街灯与邦布'
        : chosen === 'c2'
        ? '右侧能量信标'
        : '右侧拼合方案（街灯+光效）';
    const thumb = chosen === 'c2' ? 'assets/cand-2-beacon.jpg' : 'assets/cand-1-street.jpg';

    const existing = state.layers.find((l) => l.id === 'ai-insert');
    if (existing) {
      existing.name = label;
      existing.thumb = thumb;
      existing.visible = true;
      existing.offsetX = 0;
      existing.offsetY = 0;
      existing.needsRefuse = false;
      existing.subText = 'AI 植入 · 与原片长枪遮挡联动';
    } else {
      // 插入到 3D 前景层之下、原片底图之上
      const baseIdx = state.layers.findIndex((l) => l.id === 'base');
      const newLayer = {
        id: 'ai-insert',
        name: label,
        kind: 'ai',
        visible: true,
        opacity: 100,
        blendMode: 'normal',
        thumb,
        offsetX: 0,
        offsetY: 0,
        shadowVisible: true,
        expanded: false,
        needsRefuse: false,
        subText: 'AI 植入 · 含可开关地面反光',
      };
      state.layers.splice(Math.max(0, baseIdx), 0, newLayer);
    }
    state.selectedLayerId = 'ai-insert';
    showToast(`已生成独立图层「${label}」，可继续加 3D 前景或直接导出`);
    renderAll();
  }

  function enter3DMode() {
    state.emptyDoc = false;
    state.viewMode = '3d';
    state.sidecarPreview = null;
    state.compare.enabled = false;
    state.alert = null;
    renderAll();
  }

  function place3DPropToCanvas() {
    pushUndo('放置 3D 前景反光锥');
    state.prop3d.added = true;
    state.viewMode = '2d';
    state.stage = state.aiResult.applied ? 'done' : state.stage;

    const blurLabel = state.prop3d.dofBlur >= 4.5 ? '柔焦前散景' : state.prop3d.dofBlur >= 1.5 ? '轻度景深' : '清晰对焦';
    const existing = state.layers.find((l) => l.id === 'fg-3d-cone');
    if (existing) {
      existing.visible = true;
      existing.shadowVisible = state.prop3d.shadowSplit;
      existing.subText = `3D 前景 · ${blurLabel}`;
    } else {
      state.layers.unshift({
        id: 'fg-3d-cone',
        name: '前景反光锥',
        kind: '3d',
        visible: true,
        opacity: 100,
        blendMode: 'normal',
        thumb: 'assets/fg-cone.png',
        expanded: false,
        shadowVisible: state.prop3d.shadowSplit,
        subText: `3D 前景 · ${blurLabel}`,
      });
    }
    state.selectedLayerId = 'fg-3d-cone';
    showToast('已将 3D 前景反光锥放入顶层，点击右上角「导出」即可完成作品');
    renderAll();
  }

  function addEnergyFxLayer() {
    if (state.layers.some((l) => l.id === 'fx-energy')) {
      state.selectedLayerId = 'fx-energy';
      renderAll();
      return;
    }
    pushUndo('添加能量特效层');
    const baseIdx = state.layers.findIndex((l) => l.id === 'base');
    state.layers.splice(Math.max(0, baseIdx), 0, {
      id: 'fx-energy',
      name: '长枪缠绕能量特效',
      kind: 'fx',
      visible: true,
      opacity: 92,
      blendMode: 'screen',
      bodyVisible: true,
      lightVisible: true,
      expanded: true,
      subText: '复合特效 · 本体与环境光独立开关',
    });
    state.selectedLayerId = 'fx-energy';
    showToast('已添加能量特效层，可在图层下单独开关「环境反光」');
    renderAll();
  }

  function resetToCleanStart() {
    clearQueueTimers();
    E.clearMask();
    E.applyPresetSpearProtection();
    E.resetCompWeight('c1');
    state.demoName = '标准创作流程';
    state.emptyDoc = false;
    state.viewMode = '2d';
    state.stage = 'select';
    state.activeTool = 'select-add';
    state.inspect = 'rgb';
    state.sidecarPreview = null;
    state.compare.enabled = false;
    state.alert = null;
    state.mask.hasSelection = false;
    state.mask.protectEnabled = true;
    state.mask.showOverlay = true;
    state.references = REF_LIBRARY.map((r) => ({ ...r }));
    state.aiResult = {
      preview: 'c1',
      adopted: 'c1',
      applied: false,
      compBrushActive: false,
      compPaintTarget: 'c2',
      compBrushRadius: 56,
    };
    state.prop3d = {
      added: false,
      x: 158,
      y: 650,
      scale: 0.96,
      dofBlur: 5.5,
      plateOpacity: 68,
      edgeBg: 'plate',
      shadowSplit: true,
      mode: 'transparent',
    };
    state.layers = [
      {
        id: 'base',
        name: '原片底图 · 漫展场照',
        kind: 'base',
        visible: true,
        opacity: 100,
        blendMode: 'normal',
        thumb: 'assets/base-plate.jpg',
        locked: true,
        subText: '原始实拍 · 五官与长枪已保护',
      },
    ];
    state.selectedLayerId = 'base';
    renderAll();
  }

  function loadCompletedShowcase() {
    resetToCleanStart();
    state.demoName = '完整成品预览';
    E.applyPresetRightZone();
    E.applyPresetSpearProtection();
    state.mask.hasSelection = true;
    state.mask.showOverlay = false;
    state.aiResult.preview = 'c1';
    state.aiResult.adopted = 'c1';
    state.aiResult.applied = true;
    state.stage = 'done';
    state.activeTool = 'move';
    state.layers = [
      {
        id: 'fg-3d-cone',
        name: '前景反光锥',
        kind: '3d',
        visible: true,
        opacity: 100,
        blendMode: 'normal',
        thumb: 'assets/fg-cone.png',
        expanded: false,
        shadowVisible: true,
        subText: '3D 前景 · 柔焦前散景',
      },
      {
        id: 'ai-insert',
        name: '右侧街灯与邦布',
        kind: 'ai',
        visible: true,
        opacity: 100,
        blendMode: 'normal',
        thumb: 'assets/cand-1-street.jpg',
        offsetX: 0,
        offsetY: 0,
        shadowVisible: true,
        expanded: false,
        needsRefuse: false,
        subText: 'AI 植入 · 含可开关地面反光',
      },
      {
        id: 'base',
        name: '原片底图 · 漫展场照',
        kind: 'base',
        visible: true,
        opacity: 100,
        blendMode: 'normal',
        thumb: 'assets/base-plate.jpg',
        locked: true,
        subText: '原始实拍 · 五官与长枪已保护',
      },
    ];
    state.prop3d.added = true;
    state.selectedLayerId = 'ai-insert';
    renderAll();
  }

  /* ------------------------------------------------------------------------
     AI 助手一键自动演示（与创作者手操 100% 共用同一套图层和蒙版）
     ------------------------------------------------------------------------ */
  function runAiAutopilot(fullWith3D = false) {
    state.agentOpen = true;
    state.emptyDoc = false;
    $('agent-pulse-dot').hidden = false;

    const userText = fullWith3D
      ? '帮我做一整套漫展半合成：右侧加蓝白路牌和邦布，左下再加个虚焦反光锥'
      : '帮我在右侧空地加上蓝白街灯路牌和邦布，别动人物和前景长枪';
    state.chat.push({ role: 'user', text: userText });
    state.chat.push({
      role: 'ai',
      text: '收到！我先框好右侧空地并锁定人物面部与前景长枪，然后用参考图生成两版方案。每一步都会直接落在你的画布上，随时可以手动微调。',
    });
    renderAll();

    // 第 1 拍：选区 + 保护
    setTimeout(() => {
      E.applyPresetRightZone();
      E.applyPresetSpearProtection();
      state.mask.hasSelection = true;
      state.mask.showOverlay = true;
      state.stage = 'compose';
      state.viewMode = '2d';
      renderAll();
    }, 550);

    // 第 2 拍：开始流式生成
    setTimeout(() => {
      startGenerate();
    }, 1250);

    // 第 3 拍：落层并汇报结果
    setTimeout(() => {
      applyAiToLayer();
      if (fullWith3D) {
        place3DPropToCanvas();
        state.chat.push({
          role: 'ai',
          text: '全部完成！右侧已植入「街灯与邦布」，左下也放好了柔和虚焦的「3D 前景反光锥」。你可以直接点上方「对比原片」看前后效果，或直接点击「导出」下载成片。',
          actionButtons: [
            { label: '拉帘对比原片', fn: () => { state.compare.enabled = true; renderAll(); } },
            { label: '打开导出成片', fn: () => openExportModal() },
          ],
        });
      } else {
        state.chat.push({
          role: 'ai',
          text: '右侧街灯与邦布已放入独立图层！人物与前景长枪像素零改动。接下来你可以点「加 3D 前景反光锥」增强画面纵深，或直接导出。',
          actionButtons: [
            { label: '去加 3D 虚焦反光锥', fn: () => enter3DMode() },
            { label: '直接导出成片', fn: () => openExportModal() },
          ],
        });
      }
      $('agent-pulse-dot').hidden = true;
      renderAll();
    }, 3550);
  }

  /* ------------------------------------------------------------------------
     导出弹窗
     ------------------------------------------------------------------------ */
  function openExportModal() {
    state.exportModalOpen = true;
    $('export-modal-backdrop').hidden = false;
    const prevCanvas = $('export-preview-canvas');
    E.renderExportPreview(prevCanvas, state);

    const visibleLayers = state.layers.filter((l) => l.visible);
    $('export-layer-count').textContent = `${visibleLayers.length} 个可见图层`;
    $('export-summary-list').innerHTML = visibleLayers
      .map(
        (l) =>
          `<div style="display:flex;justify-content:space-between;gap:8px"><span>${l.name}</span><span style="color:var(--fg-3)">${l.opacity}%</span></div>`
      )
      .join('');
  }

  function closeExportModal() {
    state.exportModalOpen = false;
    $('export-modal-backdrop').hidden = true;
  }

  /* ------------------------------------------------------------------------
     渲染各核心区块
     ------------------------------------------------------------------------ */
  function syncLayoutTier() {
    let w = window.innerWidth;
    if (state.widthMode !== 'full') {
      w = Number(state.widthMode);
      workbenchEl.classList.add('is-sim-frame');
      workbenchEl.style.width = `${w}px`;
    } else {
      workbenchEl.classList.remove('is-sim-frame');
      workbenchEl.style.width = '100%';
    }

    state.tier = w < 1140 ? 'narrow' : w < 1360 ? 'medium' : 'wide';
    workbenchEl.setAttribute('data-tier', state.tier);

    // 1024px 窄屏时右侧图层坞与 AI 助手自动互斥让位，确保画布始终宽敞 (>= 540px)
    const rightDock = $('right-dock');
    const agentPanel = $('agent-panel');
    const restoreBtn = $('btn-narrow-restore');

    if (state.tier === 'narrow') {
      if (state.agentOpen) {
        rightDock.hidden = true;
        agentPanel.hidden = false;
        restoreBtn.hidden = false;
        $('narrow-restore-label').textContent = '图层与属性';
      } else {
        rightDock.hidden = !state.dockOpen;
        agentPanel.hidden = true;
        restoreBtn.hidden = !rightDock.hidden;
        $('narrow-restore-label').textContent = '图层与属性';
      }
    } else {
      rightDock.hidden = false;
      agentPanel.hidden = !state.agentOpen;
      restoreBtn.hidden = true;
    }

    const vpW = Math.round($('viewport-col').getBoundingClientRect().width);
    $('status-vp').textContent = `视口 ${vpW}px`;

    // 精确按 3:2 原片比例自适应居中填充舞台，绝不在高屏或窄屏拉伸变形
    const stageRect = $('canvas-stage').getBoundingClientRect();
    const availW = Math.max(240, stageRect.width - 36);
    const availH = Math.max(160, stageRect.height - 16);
    const aspect = E.W / E.H;
    let fw = availW;
    let fh = fw / aspect;
    if (fh > availH) {
      fh = availH;
      fw = fh * aspect;
    }
    photoFrame.style.width = `${Math.floor(fw)}px`;
    photoFrame.style.height = `${Math.floor(fh)}px`;
  }

  function renderTopAndStepper() {
    $('btn-mode-2d').setAttribute('aria-pressed', String(state.viewMode === '2d'));
    $('btn-mode-3d').setAttribute('aria-pressed', String(state.viewMode === '3d'));
    $('btn-compare').setAttribute('aria-pressed', String(state.compare.enabled));
    $('btn-toggle-agent').setAttribute('aria-pressed', String(state.agentOpen));
    $('btn-undo').disabled = state.history.length === 0;
    $('btn-redo').disabled = state.redoStack.length === 0;
    $('btn-export').disabled = state.emptyDoc;

    // 检查按钮文案
    const inspectNames = {
      rgb: '检查',
      r: '红通道',
      g: '绿通道',
      b: '蓝通道',
      a: '蒙版 Alpha',
      ruby: '红罩检视',
    };
    $('inspect-label').textContent = state.loupe.enabled
      ? '放大镜'
      : state.sidecarPreview === 'depth'
      ? '深度图'
      : state.sidecarPreview === 'normal'
      ? '法线图'
      : inspectNames[state.inspect];

    $('demo-current-label').textContent = `演示剧本 · ${state.demoName}`;

    // 4 步轻盈进度导航
    const stepIdx =
      state.viewMode === '3d' || state.stage === 'done'
        ? 4
        : state.stage === 'review'
        ? 3
        : state.stage === 'compose' || state.stage === 'generating' || state.stage === 'safety'
        ? 2
        : 1;

    const steps = [
      { n: 1, label: '圈选区域', done: state.mask.hasSelection || state.aiResult.applied },
      { n: 2, label: '参考与生成', done: state.stage === 'review' || state.aiResult.applied },
      { n: 3, label: '挑版落层', done: state.aiResult.applied },
      { n: 4, label: '3D 前景与导出', done: state.prop3d.added && state.aiResult.applied },
    ];

    $('flow-steps').innerHTML = steps
      .map((s) => {
        const cls = s.n === stepIdx ? 'is-active' : s.done ? 'is-done' : '';
        const badge = s.done && s.n !== stepIdx ? ico('check', 11) : s.n;
        return `<button class="flow-step ${cls}" data-jump-step="${s.n}">
          <span class="flow-step-num">${badge}</span>
          <span class="flow-step-text">${s.label}</span>
        </button>`;
      })
      .join('');

    $('flow-steps').querySelectorAll('[data-jump-step]').forEach((btn) => {
      btn.onclick = () => {
        const n = Number(btn.dataset.jumpStep);
        state.emptyDoc = false;
        if (n === 1) {
          state.viewMode = '2d';
          state.stage = 'select';
          state.mask.showOverlay = true;
          state.activeTool = 'select-add';
        } else if (n === 2) {
          state.viewMode = '2d';
          if (!state.mask.hasSelection) {
            E.applyPresetRightZone();
            if (state.mask.protectEnabled) E.applyPresetSpearProtection();
            state.mask.hasSelection = true;
          }
          state.mask.showOverlay = true;
          state.stage = 'compose';
        } else if (n === 3) {
          state.viewMode = '2d';
          if (!state.mask.hasSelection) {
            E.applyPresetRightZone();
            if (state.mask.protectEnabled) E.applyPresetSpearProtection();
            state.mask.hasSelection = true;
          }
          state.queue.c1Ready = true;
          state.queue.c2Ready = true;
          state.stage = 'review';
        } else if (n === 4) {
          enter3DMode();
          return;
        }
        renderAll();
      };
    });
  }

  function renderToolRail() {
    let html = '';
    let lastGroup = 1;
    for (const t of TOOLS) {
      if (t.group !== lastGroup) {
        html += '<div class="rail-divider"></div>';
        lastGroup = t.group;
      }
      const active = state.activeTool === t.id && state.viewMode === '2d';
      html += `<button class="tool-btn" data-tool="${t.id}" aria-pressed="${active}" title="${t.label}">
        ${ico(t.icon, 18)}
      </button>`;
    }
    $('tool-rail').innerHTML = html;
    $('tool-rail').querySelectorAll('[data-tool]').forEach((btn) => {
      btn.onclick = () => {
        state.activeTool = btn.dataset.tool;
        if (state.activeTool === 'select-add' || state.activeTool === 'select-protect') {
          state.viewMode = '2d';
          state.mask.showOverlay = true;
          if (state.stage === 'done') state.stage = 'compose';
        }
        renderAll();
      };
    });
  }

  function renderContextBar() {
    const el = $('ctxbar');

    // 模式 A：3D 道具视口上下文选项（极简 4 项）
    if (state.viewMode === '3d') {
      const fLabel =
        state.prop3d.dofBlur >= 7
          ? 'f/1.4 强虚焦'
          : state.prop3d.dofBlur >= 4
          ? 'f/1.8 柔焦'
          : state.prop3d.dofBlur >= 1.5
          ? 'f/2.8 轻虚'
          : 'f/8 清晰';
      el.innerHTML = `
        <div class="ctxbar-group">
          <label class="slider-field">
            <span>照片底图</span>
            <input type="range" id="ctl-plate-op" min="0" max="100" value="${state.prop3d.plateOpacity}" />
            <span class="slider-val mono">${state.prop3d.plateOpacity}%</span>
          </label>
          <span class="v-sep"></span>
          <label class="slider-field">
            <span>景深虚化</span>
            <input type="range" id="ctl-dof" min="0" max="10" step="0.5" value="${state.prop3d.dofBlur}" />
            <span class="slider-val">${fLabel}</span>
          </label>
          <span class="v-sep"></span>
          <label class="slider-field">
            <span>大小</span>
            <input type="range" id="ctl-cone-scale" min="60" max="140" value="${Math.round(state.prop3d.scale * 100)}" />
            <span class="slider-val mono">${Math.round(state.prop3d.scale * 100)}%</span>
          </label>
        </div>
        <div class="ctxbar-group">
          <div class="seg-inline" role="group" aria-label="透明边缘检查背景">
            <button class="seg-inline-btn" data-edgebg="plate" aria-pressed="${state.prop3d.edgeBg === 'plate'}">原图</button>
            <button class="seg-inline-btn" data-edgebg="black" aria-pressed="${state.prop3d.edgeBg === 'black'}">黑底</button>
            <button class="seg-inline-btn" data-edgebg="white" aria-pressed="${state.prop3d.edgeBg === 'white'}">白底</button>
          </div>
          <button class="btn btn-primary btn-sm" id="btn-ctx-place-3d">
            ${ico('check', 14)}
            <span>放回 2D 画面</span>
          </button>
        </div>
      `;
      $('ctl-plate-op').oninput = (ev) => {
        state.prop3d.plateOpacity = Number(ev.target.value);
        renderContextBar();
        renderCanvasOnly();
      };
      $('ctl-dof').oninput = (ev) => {
        state.prop3d.dofBlur = Number(ev.target.value);
        renderContextBar();
        renderCanvasOnly();
      };
      $('ctl-cone-scale').oninput = (ev) => {
        state.prop3d.scale = Number(ev.target.value) / 100;
        renderContextBar();
        renderCanvasOnly();
      };
      el.querySelectorAll('[data-edgebg]').forEach((b) => {
        b.onclick = () => {
          state.prop3d.edgeBg = b.dataset.edgebg;
          renderContextBar();
          renderCanvasOnly();
        };
      });
      $('btn-ctx-place-3d').onclick = place3DPropToCanvas;
      return;
    }

    // 模式 B：局部拼合画笔激活态
    if (state.stage === 'review' && state.aiResult.compBrushActive) {
      el.innerHTML = `
        <div class="ctxbar-group">
          <span style="font-weight:600;color:var(--fg)">局部拼合画笔</span>
          <span style="color:var(--fg-2)">直接在画布右侧涂抹，把选中方案局部刷入画面</span>
          <span class="v-sep"></span>
          <div class="seg-inline">
            <button class="seg-inline-btn" data-pt="c1" aria-pressed="${state.aiResult.compPaintTarget === 'c1'}">刷入方案 1（街灯/邦布）</button>
            <button class="seg-inline-btn" data-pt="c2" aria-pressed="${state.aiResult.compPaintTarget === 'c2'}">刷入方案 2（能量信标）</button>
          </div>
          <label class="slider-field">
            <span>笔刷大小</span>
            <input type="range" id="ctl-comp-radius" min="20" max="110" value="${state.aiResult.compBrushRadius}" />
            <span class="slider-val mono">${state.aiResult.compBrushRadius}px</span>
          </label>
        </div>
        <div class="ctxbar-group">
          <button class="btn btn-ghost btn-sm" id="btn-exit-comp-brush">退出画笔</button>
        </div>
      `;
      el.querySelectorAll('[data-pt]').forEach((b) => {
        b.onclick = () => {
          state.aiResult.compPaintTarget = b.dataset.pt;
          renderContextBar();
        };
      });
      $('ctl-comp-radius').oninput = (ev) => {
        state.aiResult.compBrushRadius = Number(ev.target.value);
        renderContextBar();
      };
      $('btn-exit-comp-brush').onclick = () => {
        state.aiResult.compBrushActive = false;
        renderAll();
      };
      return;
    }

    // 模式 C：移动图层工具态
    if (state.activeTool === 'move') {
      el.innerHTML = `
        <div class="ctxbar-group">
          <span style="font-weight:600;color:var(--fg)">移动图层</span>
          <span style="color:var(--fg-2)">可在画布中直接拖动当前选中图层（拖动 AI 植入层会自动检测是否需要重融光影）</span>
        </div>
        <div class="ctxbar-group">
          <button class="btn btn-surface btn-sm" id="btn-back-to-mask">切回涂抹选区</button>
        </div>
      `;
      $('btn-back-to-mask').onclick = () => {
        state.activeTool = 'select-add';
        state.mask.showOverlay = true;
        renderAll();
      };
      return;
    }

    // 默认 2D 选区与保护态（极简 3 个直觉控件）
    el.innerHTML = `
      <div class="ctxbar-group">
        <div class="seg-inline" role="group" aria-label="蒙版画笔模式">
          <button class="seg-inline-btn" data-mtool="select-add" aria-pressed="${state.activeTool !== 'select-protect'}">
            ${ico('lasso', 14)} 涂抹添加区
          </button>
          <button class="seg-inline-btn is-protect" data-mtool="select-protect" aria-pressed="${state.activeTool === 'select-protect'}">
            ${ico('shield', 14)} 保护前景遮挡
          </button>
        </div>
        <span class="v-sep"></span>
        <label class="slider-field">
          <span>笔刷大小</span>
          <input type="range" id="ctl-brush-r" min="16" max="96" value="${state.mask.brushRadius}" />
          <span class="slider-val mono">${state.mask.brushRadius}px</span>
        </label>
        <span class="v-sep"></span>
        <label class="slider-field">
          <span>边缘过渡</span>
          <input type="range" id="ctl-feather" min="0" max="36" value="${state.mask.feather}" />
          <span class="slider-val">${state.mask.feather === 0 ? '硬边' : state.mask.feather + 'px'}</span>
        </label>
      </div>
      <div class="ctxbar-group">
        <button class="btn btn-ghost btn-sm" id="btn-toggle-mask-vis" aria-pressed="${state.mask.showOverlay}">
          ${ico(state.mask.showOverlay ? 'eye' : 'eye-off', 14)}
          <span>${state.mask.showOverlay ? '显示选区' : '隐藏选区'}</span>
        </button>
        <button class="btn btn-ghost btn-sm" id="btn-clear-mask">清空选区</button>
      </div>
    `;
    el.querySelectorAll('[data-mtool]').forEach((b) => {
      b.onclick = () => {
        state.activeTool = b.dataset.mtool;
        state.mask.showOverlay = true;
        renderAll();
      };
    });
    $('ctl-brush-r').oninput = (ev) => {
      state.mask.brushRadius = Number(ev.target.value);
      renderContextBar();
    };
    $('ctl-feather').oninput = (ev) => {
      state.mask.feather = Number(ev.target.value);
      renderContextBar();
      renderCanvasOnly();
    };
    $('btn-toggle-mask-vis').onclick = () => {
      state.mask.showOverlay = !state.mask.showOverlay;
      renderContextBar();
      renderCanvasOnly();
    };
    $('btn-clear-mask').onclick = () => {
      E.clearMask();
      state.mask.hasSelection = false;
      state.stage = 'select';
      renderAll();
    };
  }

  function renderActionDock() {
    const wrap = $('action-dock-wrap');
    const dock = $('action-dock');

    if (state.emptyDoc) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;

    // 3D 道具模式：给出非常简洁的双模式选择 + 一键落图
    if (state.viewMode === '3d') {
      dock.innerHTML = `
        <div class="dock-body">
          <div class="dock-row">
            <div class="dock-hint-text">
              ${ico('box', 16)}
              <span><strong>前景反光锥</strong> · 拖动画面即可对齐透视，支持直接做虚焦前景或喂给 AI 当结构参考</span>
            </div>
            <div style="display:flex;gap:8px">
              <button class="btn btn-surface btn-sm" id="btn-3d-to-ref">送入 AI 参考栏</button>
              <button class="btn btn-primary btn-sm" id="btn-3d-commit">
                ${ico('check', 14)} 放回 2D 画面
              </button>
            </div>
          </div>
        </div>
      `;
      $('btn-3d-to-ref').onclick = () => {
        state.viewMode = '2d';
        if (!state.references.some((r) => r.id === 'ref-3d-cone')) {
          state.references.push({
            id: 'ref-3d-cone',
            name: '3D 反光锥结构图',
            thumb: 'assets/fg-cone.png',
            intent: '仅借几何轮廓',
            egress: true,
          });
        }
        if (!state.mask.hasSelection) {
          E.applyPresetRightZone();
          state.mask.hasSelection = true;
        }
        state.stage = 'compose';
        showToast('已导出 3D 几何参考图至底部参考栏');
        renderAll();
      };
      $('btn-3d-commit').onclick = place3DPropToCanvas;
      return;
    }

    // 阶段 1：还没选区（一眼明白第一步干什么！）
    if (state.stage === 'select') {
      dock.innerHTML = `
        <div class="dock-body">
          <div class="dock-row">
            <div class="dock-hint-text">
              ${ico('lasso', 16)}
              <span><strong>第 1 步</strong>：直接在照片右侧涂抹要添加物体的区域，或一键选中右侧空地</span>
            </div>
            <div style="display:flex;gap:8px">
              <button class="btn btn-surface" id="btn-dock-autopilot">
                ${ico('sparkles', 14)} 让 AI 帮我做
              </button>
              <button class="btn btn-primary" id="btn-dock-auto-select">
                一键选中右侧空地
              </button>
            </div>
          </div>
        </div>
      `;
      $('btn-dock-auto-select').onclick = selectRightZonePreset;
      $('btn-dock-autopilot').onclick = () => runAiAutopilot(true);
      return;
    }

    // 阶段 2：已选好区域 → 挂参考 + 写一句白话 + 生成 2 版
    if (state.stage === 'compose') {
      const refsHtml = state.references
        .map(
          (r) => `
          <div class="ref-pill" data-ref-id="${r.id}" title="点击调整这张参考图的用法">
            <img class="ref-thumb" src="${r.thumb}" alt="${r.name}" />
            <div class="ref-pill-meta">
              <span class="ref-pill-name">${r.name}</span>
              <span class="ref-pill-tag">${r.intent}</span>
            </div>
            <button class="ref-remove" data-remove-ref="${r.id}" title="移除参考图">${ico('x', 13)}</button>
          </div>`
        )
        .join('');

      dock.innerHTML = `
        <div class="dock-body">
          <div class="dock-row">
            <div class="ref-strip">
              ${refsHtml}
              <button class="btn btn-surface btn-sm" id="btn-add-ref" title="也可直接按 ⌘V 粘贴截图">
                ${ico('image-plus', 14)} 贴图参考
              </button>
            </div>
            <button class="btn btn-sm ${state.mask.protectEnabled ? 'btn-surface' : 'btn-ghost'}" id="btn-protect-toggle" aria-pressed="${state.mask.protectEnabled}">
              ${ico('shield', 14)}
              <span>${state.mask.protectEnabled ? '已保护前景长枪与面部' : '未开启前景保护'}</span>
            </button>
          </div>
          <div class="dock-row-nowrap">
            <input class="prompt-input" id="ctl-prompt" value="${escapeHtml(state.prompt)}" placeholder="用白话描述想在选中区域加入什么…" />
            <button class="btn btn-primary" id="btn-run-gen">
              ${ico('sparkles', 15)}
              <span>生成 2 版</span>
            </button>
          </div>
        </div>
      `;

      dock.querySelectorAll('[data-ref-id]').forEach((card) => {
        card.onclick = (ev) => {
          if (ev.target.closest('[data-remove-ref]')) return;
          openRefIntentPopover(card.dataset.refId, card);
        };
      });
      dock.querySelectorAll('[data-remove-ref]').forEach((btn) => {
        btn.onclick = (ev) => {
          ev.stopPropagation();
          state.references = state.references.filter((r) => r.id !== btn.dataset.removeRef);
          renderActionDock();
        };
      });
      $('btn-add-ref').onclick = addSampleReference;
      $('btn-protect-toggle').onclick = () => {
        state.mask.protectEnabled = !state.mask.protectEnabled;
        if (state.mask.protectEnabled) E.applyPresetSpearProtection();
        renderAll();
      };
      $('ctl-prompt').oninput = (ev) => {
        state.prompt = ev.target.value;
      };
      $('ctl-prompt').onkeydown = (ev) => {
        if (ev.key === 'Enter') startGenerate();
      };
      $('btn-run-gen').onclick = startGenerate;
      return;
    }

    // 阶段 2.5：串行流式生成中（先出先看，诚实进度）
    if (state.stage === 'generating') {
      const msg = state.queue.c1Ready
        ? '第 1 版已直接显示在画面上 · 第 2 版正在排队生成中…'
        : '正在生成第 1 / 2 版（严格按前景长枪遮挡无损合成）…';
      dock.innerHTML = `
        <div class="action-dock-progress" style="width:${state.queue.progress}%"></div>
        <div class="dock-body">
          <div class="dock-row">
            <div class="dock-hint-text">
              <span class="cand-dot is-run"></span>
              <span>${msg}</span>
            </div>
            <div style="display:flex;gap:8px">
              ${
                state.queue.c1Ready
                  ? '<button class="btn btn-surface btn-sm" id="btn-use-c1-now">停止剩余，先用第 1 版</button>'
                  : '<button class="btn btn-ghost btn-sm" id="btn-cancel-gen">取消</button>'
              }
            </div>
          </div>
        </div>
      `;
      if ($('btn-use-c1-now')) $('btn-use-c1-now').onclick = stopRemainingAndUseFirst;
      if ($('btn-cancel-gen')) {
        $('btn-cancel-gen').onclick = () => {
          clearQueueTimers();
          state.stage = 'compose';
          renderAll();
        };
      }
      return;
    }

    // 阶段 3：挑版本 / 局部拼合画笔 → 确认落层
    if (state.stage === 'review') {
      dock.innerHTML = `
        <div class="dock-body">
          <div class="dock-row">
            <div class="cand-tabs" role="group" aria-label="切换候选方案">
              <button class="cand-tab" data-cand="c1" aria-pressed="${state.aiResult.preview === 'c1'}">
                <span class="cand-dot"></span> 方案 1 · 街灯与邦布
              </button>
              <button class="cand-tab" data-cand="c2" aria-pressed="${state.aiResult.preview === 'c2'}">
                <span class="cand-dot"></span> 方案 2 · 能量信标
              </button>
              <button class="cand-tab" data-cand="blend" aria-pressed="${state.aiResult.preview === 'blend'}">
                拼合结果
              </button>
            </div>
            <div style="display:flex;gap:8px">
              <button class="btn btn-surface btn-sm" id="btn-comp-brush" aria-pressed="${state.aiResult.compBrushActive}" title="用画笔把方案 1 和方案 2 的优点拼在一起">
                ${ico('brush', 14)} 局部拼合画笔
              </button>
              <button class="btn btn-ghost btn-sm" id="btn-recompose">重设提示词</button>
              <button class="btn btn-primary btn-sm" id="btn-apply-layer">
                ${ico('check', 14)} 确认放入图层
              </button>
            </div>
          </div>
        </div>
      `;
      dock.querySelectorAll('[data-cand]').forEach((b) => {
        b.onclick = () => {
          state.aiResult.preview = b.dataset.cand;
          if (b.dataset.cand !== 'blend') state.aiResult.compBrushActive = false;
          renderAll();
        };
      });
      $('btn-comp-brush').onclick = () => {
        state.aiResult.compBrushActive = !state.aiResult.compBrushActive;
        if (state.aiResult.compBrushActive) {
          state.aiResult.preview = 'blend';
          showToast('局部拼合画笔已开启：直接在右侧画面涂抹，即可把方案 2 的光效融进方案 1');
        }
        renderAll();
      };
      $('btn-recompose').onclick = () => {
        state.stage = 'compose';
        state.mask.showOverlay = true;
        renderAll();
      };
      $('btn-apply-layer').onclick = applyAiToLayer;
      return;
    }

    // 异常演练态：Cosplay 安全审核误杀零扣费逃生
    if (state.stage === 'safety') {
      dock.innerHTML = `
        <div class="dock-body">
          <div class="safety-box">
            <div class="safety-head">
              <span class="safety-title">${ico('alert', 16)} 整图触发云端内容安全误判，本次已自动退款</span>
              <span class="zero-charge-pill">已确认 0 扣费</span>
            </div>
            <div class="dock-row">
              <span style="font-size:12.5px;color:var(--fg-2)">系统已为你框出避开人物的右侧局部空地，直接局部重试即可无缝回贴。</span>
              <div style="display:flex;gap:8px">
                <button class="btn btn-surface btn-sm" id="btn-safety-3d">改用本地 3D 道具</button>
                <button class="btn btn-primary btn-sm" id="btn-safety-retry">仅提交空地裁片重试</button>
              </div>
            </div>
          </div>
        </div>
      `;
      $('btn-safety-3d').onclick = enter3DMode;
      $('btn-safety-retry').onclick = () => {
        state.demoName = '标准创作流程';
        startGenerate();
      };
      return;
    }

    // 阶段 4：已成功落层！给出极其清晰的收尾引导
    dock.innerHTML = `
      <div class="dock-body">
        <div class="dock-row">
          <div class="dock-hint-text">
            <span class="cand-dot"></span>
            <span>${
              state.prop3d.added
                ? '<strong>作品已就绪！</strong> 所有元素均保留为独立可调图层，随时可导出成片'
                : '<strong>已放入独立图层！</strong> 下一步可去「3D 道具」加个前景虚焦反光锥，或直接导出'
            }</span>
          </div>
          <div style="display:flex;gap:8px">
            <button class="btn btn-ghost btn-sm" id="btn-more-edit">继续局部添加</button>
            ${
              !state.prop3d.added
                ? `<button class="btn btn-surface btn-sm" id="btn-go-3d">${ico('box', 14)} 去加 3D 前景道具</button>`
                : ''
            }
            <button class="btn btn-primary btn-sm" id="btn-dock-export">
              ${ico('download', 14)} 导出成片
            </button>
          </div>
        </div>
      </div>
    `;
    $('btn-more-edit').onclick = () => {
      state.stage = 'compose';
      state.mask.showOverlay = true;
      state.activeTool = 'select-add';
      renderAll();
    };
    if ($('btn-go-3d')) $('btn-go-3d').onclick = enter3DMode;
    $('btn-dock-export').onclick = openExportModal;
  }

  function renderLayersAndProps() {
    const listEl = $('layer-list');
    if (state.emptyDoc) {
      listEl.innerHTML = '<div style="padding:20px 10px;text-align:center;color:var(--fg-3)">暂无图层，请先从左侧模板或照片开始</div>';
      $('props-body').innerHTML = '<div style="color:var(--fg-3)">选中图层后可调整不透明度、混合模式与光影选项</div>';
      return;
    }

    listEl.innerHTML = state.layers
      .map((l) => {
        const selected = l.id === state.selectedLayerId;
        let chip = '';
        if (l.kind === '3d') {
          chip = `<button class="layer-chip" data-expand-layer="${l.id}" title="展开 3D 随行深度/法线通道与阴影">3D ${l.expanded ? '▴' : '▾'}</button>`;
        } else if (l.kind === 'ai' && l.needsRefuse) {
          chip = `<button class="layer-chip is-warn" data-refuse-layer="${l.id}" title="位置已变动，点此重融地面反光">需重融</button>`;
        } else if (l.kind === 'ai') {
          chip = `<button class="layer-chip" data-expand-layer="${l.id}" title="展开独立地面反光与联动蒙版">${ico('link', 11)} ${l.expanded ? '▴' : '▾'}</button>`;
        } else if (l.kind === 'fx') {
          chip = `<button class="layer-chip" data-expand-layer="${l.id}" title="展开特效本体与环境光独立开关">特效 ${l.expanded ? '▴' : '▾'}</button>`;
        }

        const thumbHtml = l.thumb
          ? `<img src="${l.thumb}" alt="" />`
          : ico(l.kind === 'fx' ? 'wand' : 'layers', 16);

        let subtray = '';
        if (l.expanded && l.kind === '3d') {
          subtray = `
            <div class="layer-subtray">
              <button class="subtray-row ${state.sidecarPreview === null ? 'is-active' : ''}" data-sidecar="none">
                <span>美感渲染图</span><span>当前</span>
              </button>
              <button class="subtray-row ${state.sidecarPreview === 'depth' ? 'is-active' : ''}" data-sidecar="depth">
                <span>深度通道 (Depth)</span><span>点击透视</span>
              </button>
              <button class="subtray-row ${state.sidecarPreview === 'normal' ? 'is-active' : ''}" data-sidecar="normal">
                <span>法线通道 (Normal)</span><span>点击透视</span>
              </button>
              <button class="subtray-row" data-toggle-shadow="${l.id}">
                <span>地面接触阴影</span>
                <span>${l.shadowVisible !== false ? '已开启' : '已关闭'}</span>
              </button>
            </div>`;
        } else if (l.expanded && l.kind === 'ai') {
          subtray = `
            <div class="layer-subtray">
              <button class="subtray-row" data-toggle-shadow="${l.id}">
                <span>地面反光与接触影</span>
                <span>${l.shadowVisible !== false ? '已开启' : '已关闭'}</span>
              </button>
              <div class="subtray-row" style="cursor:default">
                <span>联动前景长枪保护</span>
                <span style="color:var(--ok)">实时同步</span>
              </div>
            </div>`;
        } else if (l.expanded && l.kind === 'fx') {
          subtray = `
            <div class="layer-subtray">
              <button class="subtray-row" data-fx-slot="body">
                <span>特效本体（光束与粒子）</span>
                <span>${l.bodyVisible !== false ? '显示' : '隐藏'}</span>
              </button>
              <button class="subtray-row" data-fx-slot="light">
                <span>环境局部反光</span>
                <span>${l.lightVisible !== false ? '显示' : '隐藏'}</span>
              </button>
            </div>`;
        }

        return `
          <div class="layer-item ${selected ? 'is-selected' : ''} ${!l.visible ? 'is-hidden' : ''}" data-layer-id="${l.id}">
            <div class="layer-main">
              <div class="layer-thumb">${thumbHtml}</div>
              <div class="layer-info">
                <div class="layer-name-row">
                  <span class="layer-name" title="${l.name}">${l.name}</span>
                  ${chip}
                </div>
                <div class="layer-sub">${l.subText}</div>
              </div>
              <button class="layer-eye" data-eye-layer="${l.id}" title="${l.visible ? '隐藏图层' : '显示图层'}">
                ${ico(l.visible ? 'eye' : 'eye-off', 16)}
              </button>
            </div>
            ${subtray}
          </div>
        `;
      })
      .join('');

    // 图层行交互绑定
    listEl.querySelectorAll('.layer-main').forEach((row) => {
      row.onclick = (ev) => {
        if (ev.target.closest('button')) return;
        const id = row.parentElement.dataset.layerId;
        state.selectedLayerId = id;
        renderLayersAndProps();
      };
    });
    listEl.querySelectorAll('[data-eye-layer]').forEach((btn) => {
      btn.onclick = () => {
        const l = state.layers.find((x) => x.id === btn.dataset.eyeLayer);
        if (l) {
          l.visible = !l.visible;
          renderAll();
        }
      };
    });
    listEl.querySelectorAll('[data-expand-layer]').forEach((btn) => {
      btn.onclick = () => {
        const l = state.layers.find((x) => x.id === btn.dataset.expandLayer);
        if (l) {
          l.expanded = !l.expanded;
          renderLayersAndProps();
        }
      };
    });
    listEl.querySelectorAll('[data-refuse-layer]').forEach((btn) => {
      btn.onclick = () => {
        const l = state.layers.find((x) => x.id === btn.dataset.refuseLayer);
        if (l) {
          l.needsRefuse = false;
          l.subText = 'AI 植入 · 新位置光影已重新融合';
          state.alert = null;
          showToast('已按新位置完成局部地面光影重融');
          renderAll();
        }
      };
    });
    listEl.querySelectorAll('[data-sidecar]').forEach((btn) => {
      btn.onclick = () => {
        const v = btn.dataset.sidecar;
        state.sidecarPreview = v === 'none' ? null : v;
        state.viewMode = '2d';
        if (state.sidecarPreview) {
          state.alert = {
            tone: 'info',
            text: `正在透视 3D 随行通道：${v === 'depth' ? '深度图 (Depth)' : '法线图 (Normal)'}`,
            actionLabel: '返回正常画面',
            onAction: () => {
              state.sidecarPreview = null;
              state.alert = null;
              renderAll();
            },
          };
        } else {
          state.alert = null;
        }
        renderAll();
      };
    });
    listEl.querySelectorAll('[data-toggle-shadow]').forEach((btn) => {
      btn.onclick = () => {
        const l = state.layers.find((x) => x.id === btn.dataset.toggleShadow);
        if (l) {
          l.shadowVisible = l.shadowVisible === false;
          renderAll();
        }
      };
    });
    listEl.querySelectorAll('[data-fx-slot]').forEach((btn) => {
      btn.onclick = () => {
        const l = state.layers.find((x) => x.id === 'fx-energy');
        if (!l) return;
        if (btn.dataset.fxSlot === 'body') l.bodyVisible = l.bodyVisible === false;
        else l.lightVisible = l.lightVisible === false;
        renderAll();
      };
    });

    // 右下选中图层属性（克制、清晰、只给真正有用的控件）
    const sel = state.layers.find((l) => l.id === state.selectedLayerId) || state.layers[0];
    if (!sel) return;
    const headingEl = $('props-heading');
    headingEl.textContent = `属性 · ${sel.name}`;
    headingEl.title = sel.name;
    headingEl.style.overflow = 'hidden';
    headingEl.style.textOverflow = 'ellipsis';
    headingEl.style.whiteSpace = 'nowrap';

    const curBlend = BLEND_OPTIONS.find((b) => b.value === sel.blendMode)?.label || '正常';
    let extraHtml = '';

    if (sel.kind === '3d') {
      extraHtml = `
        <div class="prop-group">
          <div class="prop-label-row"><span>前景景深虚化</span><strong class="mono">${state.prop3d.dofBlur.toFixed(1)} px</strong></div>
          <input type="range" id="prop-dof-slider" min="0" max="10" step="0.5" value="${state.prop3d.dofBlur}" />
        </div>
        <button class="btn btn-surface" id="btn-prop-edit-3d" style="width:100%">
          ${ico('box', 15)} 回到 3D 调整位置与景深
        </button>
      `;
    } else if (sel.kind === 'ai') {
      extraHtml = `
        <div style="display:flex;gap:8px">
          <button class="btn btn-surface btn-sm" id="btn-prop-switch-cand" style="flex:1">切换/拼合候选</button>
          <button class="btn btn-surface btn-sm" id="btn-prop-move-ai" style="flex:1">移动位置</button>
        </div>
      `;
    } else if (sel.kind === 'base') {
      extraHtml = `
        <div class="prop-group">
          <div class="prop-label-row">
            <span>五官与长枪自动保护</span>
            <strong style="color:var(--ok)">${state.mask.protectEnabled ? '已开启' : '已关闭'}</strong>
          </div>
          <span style="font-size:12px;color:var(--fg-3)">开启后，AI 生成仅改写选区空地，人物面部与前景长枪像素 0 漂移。</span>
        </div>
      `;
    }

    $('props-body').innerHTML = `
      <div class="prop-group">
        <div class="prop-label-row">
          <span>不透明度</span>
          <strong class="mono">${sel.opacity}%</strong>
        </div>
        <input type="range" id="prop-opacity" min="0" max="100" value="${sel.opacity}" />
      </div>
      <div class="prop-group">
        <div class="prop-label-row"><span>混合模式</span></div>
        <div class="dk-select">
          <button class="dk-select-trigger" id="btn-blend-select" aria-haspopup="listbox">
            <span>${curBlend}</span>
            ${ico('chevron-down', 14)}
          </button>
        </div>
      </div>
      ${extraHtml}
    `;

    $('prop-opacity').oninput = (ev) => {
      sel.opacity = Number(ev.target.value);
      renderCanvasOnly();
      const strong = $('props-body').querySelector('strong.mono');
      if (strong) strong.textContent = `${sel.opacity}%`;
    };
    $('btn-blend-select').onclick = (ev) => openBlendSelectMenu(sel, ev.currentTarget);
    if ($('prop-dof-slider')) {
      $('prop-dof-slider').oninput = (ev) => {
        state.prop3d.dofBlur = Number(ev.target.value);
        renderCanvasOnly();
        renderLayersAndProps();
      };
    }
    if ($('btn-prop-edit-3d')) $('btn-prop-edit-3d').onclick = enter3DMode;
    if ($('btn-prop-switch-cand')) {
      $('btn-prop-switch-cand').onclick = () => {
        state.viewMode = '2d';
        state.stage = 'review';
        renderAll();
      };
    }
    if ($('btn-prop-move-ai')) {
      $('btn-prop-move-ai').onclick = () => {
        state.activeTool = 'move';
        showToast('已在画布切换到移动工具，直接拖动右侧街灯/邦布试试看');
        renderAll();
      };
    }
  }

  function renderAgentPanel() {
    const feed = $('agent-feed');
    feed.innerHTML = state.chat
      .map((m, idx) => {
        let extra = '';
        if (m.quick) {
          extra = `
            <div class="chat-quick-actions">
              <button class="chat-quick-btn" data-ai-quick="full">
                <span>一键帮我做完整张漫展半合成</span>
                ${ico('play', 13)}
              </button>
              <button class="chat-quick-btn" data-ai-quick="right">
                <span>只在右侧加蓝白路牌和邦布</span>
                ${ico('play', 13)}
              </button>
              <button class="chat-quick-btn" data-ai-quick="3d">
                <span>帮我在左下放个虚焦 3D 反光锥</span>
                ${ico('play', 13)}
              </button>
            </div>
          `;
        }
        if (m.actionButtons) {
          extra += `<div style="display:flex;gap:6px;flex-wrap:wrap">${m.actionButtons
            .map((ab, j) => `<button class="btn btn-surface btn-sm" data-chat-act="${idx}:${j}">${ab.label}</button>`)
            .join('')}</div>`;
        }
        return `<div class="chat-msg ${m.role === 'ai' ? 'is-ai' : 'is-user'}"><div>${m.text}</div>${extra}</div>`;
      })
      .join('');

    feed.querySelectorAll('[data-ai-quick]').forEach((btn) => {
      btn.onclick = () => {
        const k = btn.dataset.aiQuick;
        if (k === 'full') runAiAutopilot(true);
        else if (k === 'right') runAiAutopilot(false);
        else if (k === '3d') {
          place3DPropToCanvas();
          state.chat.push({ role: 'ai', text: '已为你放好左下虚焦 3D 反光锥！你可以在右侧图层点「3D ▾」检查深度图，或切顶栏「3D 道具」拖位置。' });
          renderAgentPanel();
        }
      };
    });
    feed.querySelectorAll('[data-chat-act]').forEach((btn) => {
      btn.onclick = () => {
        const [mi, ai] = btn.dataset.chatAct.split(':').map(Number);
        state.chat[mi]?.actionButtons?.[ai]?.fn();
      };
    });
    feed.scrollTop = feed.scrollHeight;
  }

  function renderStageOverlays() {
    $('photo-frame').hidden = state.emptyDoc;
    $('empty-stage-card').hidden = !state.emptyDoc;
    $('prop3d-hint').hidden = state.emptyDoc || state.viewMode !== '3d';

    // 柔和顶部画布提示条（仅在特殊事件出现）
    const alertEl = $('stage-alert');
    if (state.alert && !state.emptyDoc) {
      alertEl.hidden = false;
      alertEl.className = `stage-alert is-${state.alert.tone || 'info'}`;
      alertEl.innerHTML = `<span>${state.alert.text}</span>`;
      if (state.alert.actionLabel) {
        const b = document.createElement('button');
        b.className = 'btn btn-surface btn-sm';
        b.textContent = state.alert.actionLabel;
        b.onclick = state.alert.onAction;
        alertEl.appendChild(b);
      }
      const x = document.createElement('button');
      x.className = 'btn-icon btn-icon-sm';
      x.innerHTML = ico('x', 14);
      x.onclick = () => {
        state.alert = null;
        renderStageOverlays();
      };
      alertEl.appendChild(x);
    } else {
      alertEl.hidden = true;
    }

    // 卷帘对比
    const showWipe = state.compare.enabled && state.viewMode === '2d' && !state.emptyDoc;
    $('wipe-handle').hidden = !showWipe;
    $('wipe-tag-left').hidden = !showWipe;
    $('wipe-tag-right').hidden = !showWipe;
    if (showWipe) {
      $('wipe-handle').style.left = `${state.compare.ratio * 100}%`;
    }

    // 0 图层空画布模板卡
    if (state.emptyDoc) {
      $('preset-cards').innerHTML = STARTER_PRESETS.map(
        (p) => `<button class="preset-card" data-preset="${p.id}"><strong>${p.title}</strong><span>${p.desc}</span></button>`
      ).join('');
      $('preset-cards').querySelectorAll('[data-preset]').forEach((btn) => {
        btn.onclick = () => {
          const id = btn.dataset.preset;
          resetToCleanStart();
          if (id === 'fg-bokeh') enter3DMode();
          else if (id === 'wrap-fx') addEnergyFxLayer();
          else if (id === 'prop-insert') selectRightZonePreset();
          else renderAll();
        };
      });
    }

    // 光标语义
    if (state.viewMode === '3d') mainCanvas.style.cursor = 'grab';
    else if (state.stage === 'review' && state.aiResult.compBrushActive) mainCanvas.style.cursor = 'crosshair';
    else if (state.activeTool === 'move') mainCanvas.style.cursor = 'move';
    else mainCanvas.style.cursor = 'crosshair';
  }

  function renderCanvasOnly() {
    if (!state.emptyDoc) {
      E.renderViewport(mainCanvas, state);
    }
  }

  function renderAll() {
    syncLayoutTier();
    renderTopAndStepper();
    renderToolRail();
    renderContextBar();
    renderStageOverlays();
    renderActionDock();
    renderLayersAndProps();
    renderAgentPanel();
    renderCanvasOnly();
  }

  /* ------------------------------------------------------------------------
     弹出菜单（全自定义暗房样式，零原生 <select>）
     ------------------------------------------------------------------------ */
  function positionPopover(pop, anchorEl, preferAbove = false) {
    const r = anchorEl.getBoundingClientRect();
    const pw = pop.offsetWidth || 250;
    const ph = pop.offsetHeight || 220;
    let left = Math.max(10, Math.min(window.innerWidth - pw - 10, r.left));
    let top = preferAbove ? r.top - ph - 8 : r.bottom + 8;
    if (top < 10) top = r.bottom + 8;
    if (top + ph > window.innerHeight - 10) top = Math.max(10, r.top - ph - 8);
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  }

  function openBlendSelectMenu(layer, anchor) {
    if (state.openPopover === 'blend') {
      closePopover();
      return;
    }
    closePopover();
    state.openPopover = 'blend';
    const menu = document.createElement('div');
    menu.className = 'dk-select-menu';
    menu.setAttribute('role', 'listbox');
    menu.innerHTML = BLEND_OPTIONS.map(
      (o) => `<button class="dk-select-opt" role="option" aria-selected="${layer.blendMode === o.value}" data-val="${o.value}">
        <span>${o.label}</span>
        ${layer.blendMode === o.value ? ico('check', 14) : ''}
      </button>`
    ).join('');
    portalRoot.appendChild(menu);
    positionPopover(menu, anchor, true);
    menu.querySelectorAll('[data-val]').forEach((b) => {
      b.onclick = () => {
        layer.blendMode = b.dataset.val;
        closePopover();
        renderAll();
      };
    });
  }

  function openRefIntentPopover(refId, anchor) {
    const ref = state.references.find((r) => r.id === refId);
    if (!ref) return;
    if (state.openPopover === `ref:${refId}`) {
      closePopover();
      return;
    }
    closePopover();
    state.openPopover = `ref:${refId}`;
    const pop = document.createElement('div');
    pop.className = 'popover';
    pop.style.width = '286px';
    pop.innerHTML = `
      <div class="popover-title">参考图用法 · ${ref.name}</div>
      ${INTENT_CHOICES.map(
        (c) => `<button class="popover-item ${ref.intent === c.value ? 'is-active' : ''}" data-intent="${c.value}">
          <div>
            <div>${c.value}</div>
            <div style="font-size:11.5px;color:var(--fg-3)">${c.desc}</div>
          </div>
          ${ref.intent === c.value ? ico('check', 14) : ''}
        </button>`
      ).join('')}
      <div class="popover-sep"></div>
      <button class="popover-item" id="pop-toggle-egress">
        <span>允许随任务上传至云端生成</span>
        <strong style="color:${ref.egress ? 'var(--ok)' : 'var(--warning)'}">${ref.egress ? '已允许' : '仅本地'}</strong>
      </button>
    `;
    portalRoot.appendChild(pop);
    positionPopover(pop, anchor, true);
    pop.querySelectorAll('[data-intent]').forEach((b) => {
      b.onclick = () => {
        ref.intent = b.dataset.intent;
        closePopover();
        renderActionDock();
      };
    });
    pop.querySelector('#pop-toggle-egress').onclick = () => {
      ref.egress = !ref.egress;
      closePopover();
      renderActionDock();
    };
  }

  function openInspectMenu(anchor) {
    if (state.openPopover === 'inspect') {
      closePopover();
      return;
    }
    closePopover();
    state.openPopover = 'inspect';
    anchor.setAttribute('aria-expanded', 'true');
    const pop = document.createElement('div');
    pop.className = 'popover';
    const items = [
      { id: 'rgb', label: '正常全彩视图 (RGB)', key: '⌥⇧C' },
      { id: 'ruby', label: '红罩蒙版检视', key: '⌥⇧M' },
      { id: 'a', label: '黑白 Alpha 蒙版', key: '⌥⇧A' },
      { id: 'r', label: '红通道 (R)', key: '⌥⇧R' },
      { id: 'g', label: '绿通道 (G)', key: '⌥⇧G' },
      { id: 'b', label: '蓝通道 (B)', key: '⌥⇧B' },
    ];
    pop.innerHTML = `
      <div class="popover-title">专业视觉通道检查（按需开启）</div>
      ${items
        .map(
          (it) => `<button class="popover-item ${state.inspect === it.id && !state.sidecarPreview ? 'is-active' : ''}" data-ins="${it.id}">
            <span>${it.label}</span>
            <span class="mono" style="font-size:11.5px;color:var(--fg-3)">${it.key}</span>
          </button>`
        )
        .join('')}
      <div class="popover-sep"></div>
      <button class="popover-item ${state.loupe.enabled ? 'is-active' : ''}" id="pop-toggle-loupe">
        <span>100% 跟随放大镜</span>
        <span class="mono" style="font-size:11.5px;color:var(--fg-3)">⌥⇧L</span>
      </button>
    `;
    portalRoot.appendChild(pop);
    positionPopover(pop, anchor, false);
    pop.querySelectorAll('[data-ins]').forEach((b) => {
      b.onclick = () => {
        state.inspect = b.dataset.ins;
        state.sidecarPreview = null;
        closePopover();
        renderAll();
      };
    });
    pop.querySelector('#pop-toggle-loupe').onclick = () => {
      state.loupe.enabled = !state.loupe.enabled;
      if (!state.loupe.enabled) loupeRing.hidden = true;
      closePopover();
      renderAll();
    };
  }

  function openDemoMenu(anchor) {
    if (state.openPopover === 'demo') {
      closePopover();
      return;
    }
    closePopover();
    state.openPopover = 'demo';
    anchor.setAttribute('aria-expanded', 'true');
    const pop = document.createElement('div');
    pop.className = 'popover';
    pop.style.width = '296px';
    pop.innerHTML = `
      <div class="popover-title">体验与评审剧本（平时收纳，不打扰日常画面）</div>
      <button class="popover-item" data-demo="clean"><span>标准创作流程（从干净原片走完 4 步）</span></button>
      <button class="popover-item" data-demo="finished"><span>直接看完整成品（AI 植入 + 3D 虚焦前景）</span></button>
      <button class="popover-item" data-demo="empty"><span>0 图层空画布 · 5 项官方起盘模板</span></button>
      <div class="popover-sep"></div>
      <div class="popover-title">边界护栏与专业特性演练</div>
      <button class="popover-item" data-demo="safety"><span>Cosplay 审核误杀 · 0 扣费局部裁片逃生</span></button>
      <button class="popover-item" data-demo="shift"><span>移动植入物体 · 触发地面光影重融提醒</span></button>
      <button class="popover-item" data-demo="depth"><span>展开 3D 随行通道 · 透视深度图 (Depth)</span></button>
      <button class="popover-item" data-demo="fx"><span>复合特效层 · 独立开关环境反光</span></button>
      <div class="popover-sep"></div>
      <div class="popover-title">桌面宽度自适应检查</div>
      <div style="display:flex;gap:4px;padding:4px 8px 6px">
        ${['full', '1440', '1280', '1024']
          .map(
            (w) =>
              `<button class="btn btn-sm ${state.widthMode === w ? 'btn-primary' : 'btn-surface'}" style="flex:1" data-simw="${w}">${
                w === 'full' ? '全宽' : w
              }</button>`
          )
          .join('')}
      </div>
    `;
    portalRoot.appendChild(pop);
    positionPopover(pop, anchor, true);

    pop.querySelectorAll('[data-demo]').forEach((b) => {
      b.onclick = () => {
        const d = b.dataset.demo;
        closePopover();
        if (d === 'clean') {
          resetToCleanStart();
          showToast('已恢复到干净原片，从第 1 步开始体验');
        } else if (d === 'finished') {
          loadCompletedShowcase();
          showToast('已加载完整合成成品，可点顶栏「对比原片」查看前后对比');
        } else if (d === 'empty') {
          resetToCleanStart();
          state.demoName = '空画布起盘模板';
          state.emptyDoc = true;
          renderAll();
        } else if (d === 'safety') {
          resetToCleanStart();
          state.demoName = '审核误杀零扣费逃生';
          E.applyPresetRightZone();
          E.applyPresetSpearProtection();
          state.mask.hasSelection = true;
          state.stage = 'safety';
          renderAll();
        } else if (d === 'shift') {
          loadCompletedShowcase();
          state.demoName = '移位光影重融提醒';
          const aiL = state.layers.find((l) => l.id === 'ai-insert');
          if (aiL) {
            aiL.offsetX = -32;
            aiL.needsRefuse = true;
            aiL.subText = '位置已变动 · 建议重融地面反光';
            state.selectedLayerId = 'ai-insert';
          }
          state.alert = {
            tone: 'warning',
            text: '「右侧街灯与邦布」位置已移动，原地面接触影已偏离',
            actionLabel: '一键原位重融',
            onAction: () => {
              if (aiL) {
                aiL.needsRefuse = false;
                aiL.subText = 'AI 植入 · 新位置光影已重新融合';
              }
              state.alert = null;
              showToast('已完成新位置地面光影重融');
              renderAll();
            },
          };
          renderAll();
        } else if (d === 'depth') {
          loadCompletedShowcase();
          state.demoName = '3D 随行深度通道';
          const p3 = state.layers.find((l) => l.id === 'fg-3d-cone');
          if (p3) p3.expanded = true;
          state.selectedLayerId = 'fg-3d-cone';
          state.sidecarPreview = 'depth';
          state.alert = {
            tone: 'info',
            text: '正在透视 3D 随行通道：深度图 (Depth) — 单图层随行携带，不污染图层面板',
            actionLabel: '返回正常画面',
            onAction: () => {
              state.sidecarPreview = null;
              state.alert = null;
              renderAll();
            },
          };
          renderAll();
        } else if (d === 'fx') {
          loadCompletedShowcase();
          state.demoName = '复合特效双子槽';
          addEnergyFxLayer();
        }
      };
    });

    pop.querySelectorAll('[data-simw]').forEach((b) => {
      b.onclick = () => {
        state.widthMode = b.dataset.simw;
        closePopover();
        renderAll();
      };
    });
  }

  function addSampleReference() {
    const missing = REF_LIBRARY.find((lib) => !state.references.some((r) => r.id === lib.id));
    if (missing) {
      state.references.push({ ...missing });
      showToast(`已添加参考图「${missing.name}」`, {
        label: '改为普通图层',
        onClick: () => showToast('已撤回参考栏并置入为普通图层'),
      });
    } else {
      state.references.push({
        id: `ref-extra-${Date.now()}`,
        name: '剪贴板截图.png',
        thumb: 'assets/ref-mascot.jpg',
        intent: '提取道具主体',
        egress: true,
      });
      showToast('已从剪贴板放入参考栏', {
        label: '改为普通图层',
        onClick: () => {
          state.references.pop();
          renderActionDock();
          showToast('已改为普通图层置入');
        },
      });
    }
    renderActionDock();
  }

  function escapeHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  }

  /* ------------------------------------------------------------------------
     画布真实指针交互：涂选区 / 保护前景 / 拼合画笔 / 拖动 AI 层 / 拖动 3D 反光锥 / 拉帘 / 放大镜
     ------------------------------------------------------------------------ */
  function canvasCoords(ev) {
    const r = mainCanvas.getBoundingClientRect();
    return {
      x: ((ev.clientX - r.left) / r.width) * E.W,
      y: ((ev.clientY - r.top) / r.height) * E.H,
      localX: ev.clientX - r.left,
      localY: ev.clientY - r.top,
    };
  }

  function bindEvents() {
    // 顶栏按钮
    $('btn-mode-2d').onclick = () => {
      state.viewMode = '2d';
      renderAll();
    };
    $('btn-mode-3d').onclick = enter3DMode;
    $('btn-compare').onclick = () => {
      state.viewMode = '2d';
      state.compare.enabled = !state.compare.enabled;
      renderAll();
    };
    $('btn-toggle-agent').onclick = () => {
      state.agentOpen = !state.agentOpen;
      renderAll();
    };
    $('btn-close-agent').onclick = () => {
      state.agentOpen = false;
      renderAll();
    };
    $('btn-narrow-restore').onclick = () => {
      state.agentOpen = false;
      state.dockOpen = true;
      renderAll();
    };
    $('btn-ai-autopilot').onclick = () => runAiAutopilot(true);
    $('btn-inspect-menu').onclick = (ev) => openInspectMenu(ev.currentTarget);
    $('btn-demo-menu').onclick = (ev) => openDemoMenu(ev.currentTarget);
    $('btn-add-fx-layer').onclick = addEnergyFxLayer;
    $('btn-reset-demo').onclick = () => {
      resetToCleanStart();
      showToast('已重置到干净原片，可重新从第 1 步体验');
    };
    $('btn-back').onclick = () => showToast('返回项目创意画布（原型演示入口）');

    // 撤销 / 重做
    $('btn-undo').onclick = () => {
      if (!state.history.length) return;
      const prev = state.history.pop();
      state.redoStack.push({
        stage: state.stage,
        viewMode: state.viewMode,
        layers: JSON.parse(JSON.stringify(state.layers)),
        prop3d: { ...state.prop3d },
        aiResult: { ...state.aiResult },
        mask: { ...state.mask },
      });
      restoreSnapshot(prev);
      showToast(`已撤销：${prev.label}`);
    };
    $('btn-redo').onclick = () => {
      if (!state.redoStack.length) return;
      const next = state.redoStack.pop();
      restoreSnapshot(next);
    };

    // 导出弹窗
    $('btn-export').onclick = openExportModal;
    $('btn-close-export').onclick = closeExportModal;
    $('btn-export-back').onclick = closeExportModal;
    $('export-modal-backdrop').onclick = (ev) => {
      if (ev.target === $('export-modal-backdrop')) closeExportModal();
    };
    $('export-format-seg').querySelectorAll('[data-fmt]').forEach((b) => {
      b.onclick = () => {
        state.exportFmt = b.dataset.fmt;
        $('export-format-seg')
          .querySelectorAll('[data-fmt]')
          .forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.fmt === state.exportFmt)));
      };
    });
    $('btn-download-final').onclick = () => {
      const url = E.exportFinalDataURL(state, state.exportFmt);
      const a = document.createElement('a');
      a.href = url;
      a.download = `漫展半合成-成片.${state.exportFmt === 'jpeg' ? 'jpg' : 'png'}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      closeExportModal();
      showToast('已下载合成成片并保存可二次编辑工程');
    };

    // AI 助手自定义发送
    function sendChat() {
      const input = $('agent-input');
      const txt = input.value.trim();
      if (!txt) return;
      input.value = '';
      if (/3d|前景|反光锥|景深/i.test(txt)) {
        state.chat.push({ role: 'user', text: txt });
        place3DPropToCanvas();
        state.chat.push({ role: 'ai', text: '已为你放置柔和虚焦的 3D 前景反光锥，可切「3D 道具」拖位置或直接导出。' });
        renderAll();
      } else if (/导出|下载/i.test(txt)) {
        state.chat.push({ role: 'user', text: txt });
        openExportModal();
      } else {
        runAiAutopilot(false);
      }
    }
    $('agent-send').onclick = sendChat;
    $('agent-input').onkeydown = (ev) => {
      if (ev.key === 'Enter') sendChat();
    };

    // 卷帘拖动
    let draggingWipe = false;
    $('wipe-handle').onpointerdown = (ev) => {
      draggingWipe = true;
      ev.currentTarget.setPointerCapture(ev.pointerId);
    };
    $('wipe-handle').onpointermove = (ev) => {
      if (!draggingWipe) return;
      const r = photoFrame.getBoundingClientRect();
      state.compare.ratio = Math.max(0.05, Math.min(0.95, (ev.clientX - r.left) / r.width));
      $('wipe-handle').style.left = `${state.compare.ratio * 100}%`;
      renderCanvasOnly();
    };
    $('wipe-handle').onpointerup = () => {
      draggingWipe = false;
    };

    // 主画布手绘与拖拽
    let dragMode = null; // 'mask' | 'protect' | 'erase' | 'comp' | 'move-ai' | 'drag-3d'
    let lastPt = null;
    let moveStartOffset = null;

    mainCanvas.onpointerdown = (ev) => {
      if (state.emptyDoc) return;
      const pt = canvasCoords(ev);
      lastPt = pt;
      mainCanvas.setPointerCapture(ev.pointerId);

      // 3D 视口：直接拖拽前景反光锥
      if (state.viewMode === '3d') {
        if (E.hitTest3DCone(pt.x, pt.y, state.prop3d)) {
          dragMode = 'drag-3d';
          mainCanvas.style.cursor = 'grabbing';
        }
        return;
      }

      // 审核态局部拼合画笔
      if (state.stage === 'review' && state.aiResult.compBrushActive) {
        dragMode = 'comp';
        state.aiResult.preview = 'blend';
        E.paintCompBlend(pt.x, pt.y, pt.x + 0.5, pt.y + 0.5, state.aiResult.compBrushRadius, state.aiResult.compPaintTarget);
        renderCanvasOnly();
        return;
      }

      // 移动工具：拖动 AI 植入层并触发诚实的「光影重融提醒」
      if (state.activeTool === 'move') {
        const aiL = state.layers.find((l) => l.id === 'ai-insert');
        if (aiL && state.selectedLayerId === 'ai-insert') {
          dragMode = 'move-ai';
          moveStartOffset = { x: aiL.offsetX, y: aiL.offsetY, sx: pt.x, sy: pt.y };
        }
        return;
      }

      // 橡皮擦
      if (state.activeTool === 'eraser') {
        dragMode = 'erase';
        E.eraseMaskStroke(pt.x, pt.y, pt.x + 0.5, pt.y + 0.5, state.mask.brushRadius);
        renderCanvasOnly();
        return;
      }

      // 保护前景笔
      if (state.activeTool === 'select-protect') {
        dragMode = 'protect';
        state.mask.protectEnabled = true;
        state.mask.showOverlay = true;
        E.paintMaskStroke(pt.x, pt.y, pt.x + 0.5, pt.y + 0.5, state.mask.brushRadius * 0.65, 'protect');
        renderCanvasOnly();
        return;
      }

      // 默认：涂抹添加选区（如果触碰面部硬保护区则温和拦截并闪现轮廓环）
      if (state.mask.protectEnabled && E.isPointInFaceZone(pt.x, pt.y)) {
        state.faceGuardFlash = true;
        state.alert = {
          tone: 'danger',
          text: '已拦截：人物五官处于默认保护区，不会修改面部与眼妆',
          actionLabel: '知道了',
          onAction: () => {
            state.alert = null;
            state.faceGuardFlash = false;
            renderAll();
          },
        };
        renderAll();
        return;
      }

      dragMode = 'mask';
      state.mask.showOverlay = true;
      E.paintMaskStroke(pt.x, pt.y, pt.x + 0.5, pt.y + 0.5, state.mask.brushRadius, 'add');
      state.mask.hasSelection = true;
      renderCanvasOnly();
    };

    mainCanvas.onpointermove = (ev) => {
      const pt = canvasCoords(ev);
      if (state.loupe.enabled && !state.emptyDoc) {
        loupeRing.hidden = false;
        loupeRing.style.left = `${pt.localX}px`;
        loupeRing.style.top = `${pt.localY}px`;
        E.renderLoupe(loupeCanvas, mainCanvas, pt.x, pt.y);
      }

      if (!dragMode || !lastPt) return;

      if (dragMode === 'drag-3d') {
        state.prop3d.x = Math.max(40, Math.min(E.W - 40, state.prop3d.x + (pt.x - lastPt.x)));
        state.prop3d.y = Math.max(120, Math.min(E.H - 40, state.prop3d.y + (pt.y - lastPt.y)));
        lastPt = pt;
        renderCanvasOnly();
      } else if (dragMode === 'comp') {
        E.paintCompBlend(lastPt.x, lastPt.y, pt.x, pt.y, state.aiResult.compBrushRadius, state.aiResult.compPaintTarget);
        lastPt = pt;
        renderCanvasOnly();
      } else if (dragMode === 'move-ai') {
        const aiL = state.layers.find((l) => l.id === 'ai-insert');
        if (aiL && moveStartOffset) {
          aiL.offsetX = Math.round(moveStartOffset.x + (pt.x - moveStartOffset.sx));
          aiL.offsetY = Math.round(moveStartOffset.y + (pt.y - moveStartOffset.sy));
          renderCanvasOnly();
        }
      } else if (dragMode === 'mask') {
        if (state.mask.protectEnabled && E.isPointInFaceZone(pt.x, pt.y)) {
          lastPt = pt;
          return;
        }
        E.paintMaskStroke(lastPt.x, lastPt.y, pt.x, pt.y, state.mask.brushRadius, 'add');
        lastPt = pt;
        renderCanvasOnly();
      } else if (dragMode === 'protect') {
        E.paintMaskStroke(lastPt.x, lastPt.y, pt.x, pt.y, state.mask.brushRadius * 0.65, 'protect');
        lastPt = pt;
        renderCanvasOnly();
      } else if (dragMode === 'erase') {
        E.eraseMaskStroke(lastPt.x, lastPt.y, pt.x, pt.y, state.mask.brushRadius);
        lastPt = pt;
        renderCanvasOnly();
      }
    };

    mainCanvas.onpointerup = () => {
      if (dragMode === 'mask' && state.stage === 'select' && E.hasAnyMask()) {
        state.stage = 'compose';
        renderAll();
      } else if (dragMode === 'move-ai') {
        const aiL = state.layers.find((l) => l.id === 'ai-insert');
        if (aiL && (Math.abs(aiL.offsetX) > 10 || Math.abs(aiL.offsetY) > 10)) {
          aiL.needsRefuse = true;
          aiL.subText = '位置已变动 · 建议重融地面反光';
          state.alert = {
            tone: 'warning',
            text: `「${aiL.name}」已移动，原地面反光已错位`,
            actionLabel: '一键原位重融',
            onAction: () => {
              aiL.needsRefuse = false;
              aiL.subText = 'AI 植入 · 新位置光影已重新融合';
              state.alert = null;
              showToast('已完成新位置光影重融');
              renderAll();
            },
          };
          renderAll();
        }
      } else if (dragMode === 'drag-3d') {
        mainCanvas.style.cursor = 'grab';
      }
      dragMode = null;
      lastPt = null;
      moveStartOffset = null;
    };

    mainCanvas.onpointerleave = () => {
      loupeRing.hidden = true;
    };

    // 点击空白关闭弹层
    document.addEventListener('pointerdown', (ev) => {
      if (!state.openPopover) return;
      if (
        ev.target.closest('.popover') ||
        ev.target.closest('.dk-select-menu') ||
        ev.target.closest('#btn-inspect-menu') ||
        ev.target.closest('#btn-demo-menu') ||
        ev.target.closest('#btn-blend-select') ||
        ev.target.closest('.ref-pill')
      ) {
        return;
      }
      closePopover();
    });

    // 零冲突物理键（Alt+Shift+<Key>）+ 剪贴板粘贴路由 + 单键工具
    document.addEventListener('keydown', (ev) => {
      const inInput = ev.target && (ev.target.tagName === 'INPUT' || ev.target.tagName === 'TEXTAREA');
      if (ev.key === 'Escape') {
        if (state.exportModalOpen) closeExportModal();
        else if (state.openPopover) closePopover();
        else if (state.inspect !== 'rgb' || state.sidecarPreview) {
          state.inspect = 'rgb';
          state.sidecarPreview = null;
          state.alert = null;
          renderAll();
        }
        return;
      }
      if (inInput) return;

      // ⌘V / Ctrl+V 零摩擦贴入参考栏
      if ((ev.metaKey || ev.ctrlKey) && ev.code === 'KeyV') {
        ev.preventDefault();
        if (state.stage === 'compose') {
          addSampleReference();
        } else {
          showToast('已作为普通图层置入剪贴板图片');
        }
        return;
      }

      // Alt+Shift 物理组合键（避让全部既有工具单键）
      if (ev.altKey && ev.shiftKey) {
        const map = { KeyC: 'rgb', KeyR: 'r', KeyG: 'g', KeyB: 'b', KeyA: 'a', KeyM: 'ruby' };
        if (map[ev.code]) {
          ev.preventDefault();
          state.inspect = state.inspect === map[ev.code] ? 'rgb' : map[ev.code];
          state.sidecarPreview = null;
          renderAll();
          return;
        }
        if (ev.code === 'KeyD') {
          ev.preventDefault();
          state.viewMode = state.viewMode === '2d' ? '3d' : '2d';
          renderAll();
          return;
        }
        if (ev.code === 'KeyW') {
          ev.preventDefault();
          state.compare.enabled = !state.compare.enabled;
          renderAll();
          return;
        }
        if (ev.code === 'KeyL') {
          ev.preventDefault();
          state.loupe.enabled = !state.loupe.enabled;
          if (!state.loupe.enabled) loupeRing.hidden = true;
          renderAll();
          return;
        }
      }

      // 常用单键工具
      if (!ev.metaKey && !ev.ctrlKey && !ev.altKey) {
        if (ev.code === 'KeyV') { state.activeTool = 'move'; renderAll(); }
        else if (ev.code === 'KeyL') { state.activeTool = 'select-add'; renderAll(); }
        else if (ev.code === 'KeyP') { state.activeTool = 'select-protect'; renderAll(); }
        else if (ev.code === 'KeyE') { state.activeTool = 'eraser'; renderAll(); }
      }
    });

    window.addEventListener('resize', syncLayoutTier);
  }

  /* ------------------------------------------------------------------------
     启动初始化
     ------------------------------------------------------------------------ */
  hydrateStaticIcons();
  bindEvents();
  E.applyPresetSpearProtection();
  E.initAssets(() => {
    renderAll();
  });
  renderAll();
})();
