/* ==========================================================================
   cg-composite M0-A 本地高保真可交互暗房原型 · 主交互与状态机控制器
   严格遵循 ui-designer 规格：零原生 <select>、e.code 物理热键防撞、
   1440/1280/1024 三档桌面宽度协议、10 态完整状态矩阵。
   ========================================================================== */

(function () {
  const R = window.VfxRenderer;

  /* ------------------------------------------------------------------------
     常量：11 项既有工具（严禁新增第 12 槽）与 5 个官方轻量引导起盘模板
     ------------------------------------------------------------------------ */
  const TOOLS = [
    { id: 'move', key: 'V', label: '移动', icon: '↖' },
    { id: 'marquee', key: 'M', label: '选框', icon: '⬚' },
    { id: 'lasso', key: 'L', label: '多段合成轨迹 / 自由套索 (⇧L)', icon: '〰', group: true },
    { id: 'crop', key: 'C', label: '裁切', icon: '⌗' },
    { id: 'eyedropper', key: 'I', label: '吸管', icon: '⌖' },
    { id: 'brush', key: 'B', label: '画笔手修', icon: '✎' },
    { id: 'eraser', key: 'E', label: '橡皮擦', icon: '⌫' },
    { id: 'fill', key: 'G', label: '渐变/油漆桶', icon: '▤' },
    { id: 'dodge', key: 'O', label: '加深/减淡', icon: '◐' },
    { id: 'hand', key: 'H', label: '抓手', icon: '✋' },
    { id: 'zoom', key: 'Z', label: '缩放', icon: '⊕' },
  ];

  const STARTER_PRESETS = [
    { id: 'prop-insert', name: '道具精准植入', desc: '双层蒙版 + Holdout 切边 + 参考托盘', action: 'normal' },
    { id: 'wrap-fx', name: '绕体轻度能量特效', desc: '多段断开轨迹 + 复合 FX 本体/局部光双子槽', action: 'fx' },
    { id: '3d-realize', name: '3D 粗模写实化', desc: '直启 3D 2D 叠底 + 通道 A 结构参考送托盘', action: 'light3d-a' },
    { id: 'fg-bokeh', name: '前景浅景深夹帧', desc: '3D 通道 B 浅景深 DOF + 影体分离一键落图', action: 'light3d-b' },
    { id: 'quick-bg', name: '自由换景快速融图', desc: '原片保护组 + 背景融合选区 + 诚实白盒回填', action: 'review' },
  ];

  const REF_INTENT_OPTIONS = [
    { value: 'extract', label: '提取道具主体', sub: '过滤截图杂物与边框' },
    { value: 'photo-retex', label: '按实拍质感重绘', sub: '匹配现场光影与材质' },
    { value: 'geom-only', label: '仅借几何结构', sub: '保留构图与轮廓骨架' },
    { value: 'mat-match', label: '材质对齐画布', sub: '同步展馆冷暖与颗粒' },
  ];

  /* ------------------------------------------------------------------------
     核心应用状态
     ------------------------------------------------------------------------ */
  const state = {
    scenario: 'normal',
    widthMode: 'full', // full | 1440 | 1280 | 1024
    tier: 'wide',
    docRev: 14,
    emptyDoc: false,
    viewMode: '2d', // '2d' | '3d'
    activeTool: 'lasso',
    lassoSub: 'multi-track', // 'multi-track' | 'free-lasso'
    dockOpen: true,
    agentOpen: true,
    lastOpenedPanel: 'agent',
    selectedLayerId: 'layer-ai-prop',
    linkedHighlightGroup: null,
    activeSidecarPreview: null, // null | 'depth' | 'normal' | 'id'
    diagnostic: 'rgb', // rgb | r | g | b | a | ruby
    wipe: { enabled: false, ratio: 0.56 },
    loupe: { enabled: false, x: 380, y: 240, visible: false },
    hudCollapsed: false,
    hudMode: 'compose', // compose | queue | review | safety | unknown
    templateHint: null,
    pasteUndoBanner: false,
    protectionConflict: false,
    driftMode: false,
    driftOverlay: false,
    lateBanner: null,
    shiftBanner: false,
    bakedMoveWarn: false,
    adoptedSource: 'c1',
    manualPaintStrokes: [],

    mask: {
      subTool: 'core', // 'core' | 'ring' | 'holdout'
      ringWidth: 28,
      autoClipForeground: true,
      showOverlay: true,
      segments: [
        {
          id: 'seg-1',
          name: '段 1 · 路牌与灯柱（枪杆后）',
          visible: true,
          width: 92,
          points: [
            { x: 545, y: 152 },
            { x: 625, y: 150 },
            { x: 636, y: 270 },
            { x: 636, y: 392 },
          ],
        },
        {
          id: 'seg-2',
          name: '段 2 · 地面邦布落位',
          visible: true,
          width: 82,
          points: [
            { x: 525, y: 384 },
            { x: 562, y: 388 },
            { x: 590, y: 400 },
          ],
        },
      ],
      ringStrokes: [
        {
          points: [
            { x: 494, y: 428 },
            { x: 616, y: 432 },
          ],
          width: 34,
        },
      ],
      holdoutStrokes: [],
    },

    references: [
      {
        id: 'ref-1',
        name: '邦布粗框截图.png',
        color: '#2b303a',
        accent: '#e5b842',
        intent: 'extract',
        role: '主体',
        strength: '优先',
        target: '当前选区',
        cropScope: '局部框选',
        egress: '已允许外发',
        conflict: false,
      },
      {
        id: 'ref-2',
        name: '蓝白街灯路牌.jpg',
        color: '#255da8',
        accent: '#9cd8ff',
        intent: 'photo-retex',
        role: '材质',
        strength: '必保',
        target: '段 1 · 路牌与灯柱',
        cropScope: '整图',
        egress: '已允许外发',
        conflict: false,
      },
    ],
    openRefPopoverId: null,
    promptText: '保留展馆黑顶射灯与前景长枪遮挡，右侧落地蓝白街灯路牌与地面邦布，带自然冷蓝接触反光',
    batchN: 2,
    localCropGuard: false,

    queue: {
      running: false,
      c1Ready: false,
      c2Ready: false,
      progress: 0,
      timer1: null,
      timer2: null,
      baseRev: 14,
    },

    review: {
      activeCandidate: 'c1', // 'orig' | 'c1' | 'c2' | 'comp'
      compBrushActive: false,
      compSource: 'c1',
      compScope: 'body', // 'body' | 'full'
      brushRadius: 26,
      usedSources: new Set(['c2']),
      lineageLocked: false,
    },

    safetyCropRect: { x: 492, y: 44, w: 196, h: 406 },

    light3d: {
      showPlate: true,
      plateOpacity: 55,
      plateOrder: 'back', // 'back' | 'front'
      focalMm: '50',
      exifKnown: false,
      channel: 'B', // 'A-ref' | 'A-strict' | 'B'
      shadowSplit: true,
      dofEnabled: true,
      fStop: '1.8',
      dofBlurPx: 5,
      edgeBg: 'plate', // 'plate' | 'black' | 'white'
      propX: 98,
      propY: 408,
      camShiftX: 0,
    },

    layers: [
      {
        id: 'layer-3d-fg',
        name: '前景虚焦反光锥（通道B）',
        visible: true,
        dagType: 'sidecar',
        backfill: 'deterministic',
        sidecarOpen: false,
        shadowVisible: true,
        meta: '36×24mm · 50mm · DOF f/1.8 · Premult',
      },
      {
        id: 'layer-graph-group',
        name: '暗顶收口光学组',
        visible: true,
        dagType: 'graph-group',
        backfill: 'deterministic',
        params: { vignette: 35 },
      },
      {
        id: 'layer-fx',
        name: '绕枪蓝光能量环',
        visible: true,
        dagType: 'fx-dual',
        backfill: 'deterministic',
        fxBodyOn: true,
        fxLightOn: true,
        parametricSource: true,
        linkedGroup: 'subject-matte-1',
      },
      {
        id: 'layer-ai-prop',
        name: '右侧街灯与邦布（AI-1）',
        visible: true,
        dagType: 'linked',
        linkedGroup: 'subject-matte-1',
        backfill: 'deterministic',
        parametricSource: true,
        offsetX: 0,
        offsetY: 0,
        agentActive: false,
      },
      {
        id: 'layer-est-shadow',
        name: '地面接触反光融合',
        visible: true,
        indented: true,
        dagType: null,
        backfill: 'estimated',
        shifted: false,
        linkedParentId: 'layer-ai-prop',
      },
      {
        id: 'layer-baked',
        name: '左下旧摊位擦除补片',
        visible: true,
        dagType: null,
        backfill: 'baked',
      },
      {
        id: 'layer-plate',
        name: '暗顶长枪场照原片（硬锁）',
        visible: true,
        dagType: 'linked',
        linkedGroup: 'subject-matte-1',
        backfill: 'deterministic',
        isPlate: true,
      },
    ],

    agentMessages: [
      {
        role: 'agent',
        title: '已同步画布上下文与 5 级保护栈',
        body: '已读取你的多段轨迹选区（2 段）、自动枪杆 Holdout 切边与眼妆 L2 像素硬锁；默认走 RunningHub 官方稳定渠道经济档（N=2 串行流式）。',
        actions: [
          { label: '发起经济档 N=2 生成', cmd: 'run-queue' },
          { label: '触发安全误杀逃生演示', cmd: 'demo-safety' },
        ],
      },
    ],
  };

  /* ------------------------------------------------------------------------
     DOM 快捷索引
     ------------------------------------------------------------------------ */
  const el = {
    workbench: document.getElementById('workbench'),
    canvas: document.getElementById('main-canvas'),
    canvasFrame: document.getElementById('canvas-frame'),
    loupe: document.getElementById('loupe'),
    loupeCanvas: document.getElementById('loupe-canvas'),
    wipeDivider: document.getElementById('wipe-divider'),
    wipeLabelLeft: document.getElementById('wipe-label-left'),
    wipeLabelRight: document.getElementById('wipe-label-right'),
    toolRail: document.getElementById('tool-rail'),
    optionsbar: document.getElementById('optionsbar'),
    vpTopLeft: document.getElementById('vp-top-left'),
    vpBanners: document.getElementById('vp-banners'),
    compHudAnchor: document.getElementById('comp-hud-anchor'),
    propsTitle: document.getElementById('props-title'),
    propsSub: document.getElementById('props-sub'),
    propsBody: document.getElementById('props-body'),
    layerList: document.getElementById('layer-list'),
    rightDock: document.getElementById('right-dock'),
    agentPanel: document.getElementById('agent-panel'),
    agentFeed: document.getElementById('agent-feed'),
    agentInput: document.getElementById('agent-input'),
    emptyCard: document.getElementById('empty-card'),
    emptyPresetGrid: document.getElementById('empty-preset-grid'),
    btnExport: document.getElementById('btn-export'),
    btnToggleAgent: document.getElementById('btn-toggle-agent'),
    btnCollapsedDock: document.getElementById('btn-collapsed-dock'),
    btnCollapsedAgent: document.getElementById('btn-collapsed-agent'),
    mode2d: document.getElementById('mode-2d'),
    mode3d: document.getElementById('mode-3d'),
    saveText: document.getElementById('save-text'),
    saveDot: document.getElementById('save-dot'),
    statusVpWidth: document.getElementById('status-vp-width'),
    statusToolHint: document.getElementById('status-tool-hint'),
    statusCursor: document.getElementById('status-cursor'),
    portalRoot: document.getElementById('portal-root'),
    toast: document.getElementById('toast'),
  };

  /* ------------------------------------------------------------------------
     自定义 DarkroomSelect（零原生 <select>）
     ------------------------------------------------------------------------ */
  let openMenuCleanup = null;
  function closePortalMenus() {
    if (openMenuCleanup) {
      openMenuCleanup();
      openMenuCleanup = null;
    }
    el.portalRoot.innerHTML = '';
  }

  function createDarkroomSelect({ value, options, onChange, title }) {
    const wrap = document.createElement('div');
    wrap.className = 'dr-select';
    const current = options.find((o) => o.value === value) || options[0];
    const btn = document.createElement('button');
    btn.className = 'dr-select-btn';
    btn.type = 'button';
    if (title) btn.title = title;
    btn.innerHTML = `<span>${current.label}</span><span style="color:var(--fg-3);font-size:10px">▾</span>`;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const wasOpen = wrap.classList.contains('open');
      closePortalMenus();
      if (wasOpen) return;
      wrap.classList.add('open');
      const rect = btn.getBoundingClientRect();
      const menu = document.createElement('div');
      menu.className = 'dr-select-menu';
      menu.setAttribute('role', 'listbox');
      options.forEach((opt) => {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'dr-select-item';
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', String(opt.value === value));
        item.innerHTML = `<span>${opt.label}</span>${opt.sub ? `<span class="dr-select-sub">${opt.sub}</span>` : ''}`;
        item.addEventListener('click', (ev) => {
          ev.stopPropagation();
          closePortalMenus();
          onChange(opt.value);
        });
        menu.appendChild(item);
      });
      el.portalRoot.appendChild(menu);
      const mRect = menu.getBoundingClientRect();
      const top = rect.bottom + 4 + mRect.height > window.innerHeight
        ? Math.max(8, rect.top - mRect.height - 4)
        : rect.bottom + 4;
      const left = Math.min(window.innerWidth - mRect.width - 8, Math.max(8, rect.left));
      menu.style.top = `${top}px`;
      menu.style.left = `${left}px`;
      const onDocClick = () => closePortalMenus();
      document.addEventListener('click', onDocClick, { once: true });
      openMenuCleanup = () => {
        wrap.classList.remove('open');
        document.removeEventListener('click', onDocClick);
      };
    });
    wrap.appendChild(btn);
    return wrap;
  }

  let toastTimer = null;
  function showToast(msg) {
    el.toast.textContent = msg;
    el.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.toast.hidden = true;
    }, 3200);
  }

  /* ------------------------------------------------------------------------
     三档桌面宽度布局仲裁（对齐 frontend/src/creative-image/ui/layout.ts）
     ------------------------------------------------------------------------ */
  function syncLayout() {
    let effW = window.innerWidth;
    if (state.widthMode !== 'full') {
      effW = Number(state.widthMode);
      el.workbench.style.width = `${effW}px`;
      el.workbench.classList.add('sim-frame');
    } else {
      el.workbench.style.width = '100%';
      el.workbench.classList.remove('sim-frame');
    }

    const tier = effW >= 1440 ? 'wide' : effW >= 1200 ? 'medium' : 'narrow';
    state.tier = tier;
    el.workbench.dataset.tier = tier;

    let showDock = state.dockOpen;
    let showAgent = state.agentOpen;
    if (tier === 'narrow' && showDock && showAgent) {
      // 1024px 窄屏三方互斥：后打开者胜出，保留 36px 左轨，确保视口 >= 628px
      if (state.lastOpenedPanel === 'agent') showDock = false;
      else showAgent = false;
    }

    el.rightDock.hidden = !showDock;
    el.agentPanel.hidden = !showAgent;
    el.btnCollapsedDock.hidden = !(tier === 'narrow' && state.dockOpen && !showDock);
    el.btnCollapsedAgent.hidden = !(tier === 'narrow' && state.agentOpen && !showAgent);
    el.btnToggleAgent.setAttribute('aria-pressed', String(showAgent));

    const railW = tier === 'wide' ? 40 : 36;
    const dockW = showDock ? (tier === 'wide' ? 312 : tier === 'medium' ? 256 : 280) : 0;
    const agentW = showAgent ? (tier === 'wide' ? 392 : tier === 'medium' ? 368 : 360) : 0;
    const vpW = Math.max(520, effW - railW - dockW - agentW);
    el.statusVpWidth.textContent = `视口 ${vpW}px (${tier})`;
  }

  /* ------------------------------------------------------------------------
     渲染 11 工具轨
     ------------------------------------------------------------------------ */
  function renderToolRail() {
    el.toolRail.innerHTML = '';
    TOOLS.forEach((t) => {
      const btn = document.createElement('button');
      btn.className = 'tool-btn';
      btn.setAttribute('aria-pressed', String(state.activeTool === t.id));
      const label = t.id === 'lasso'
        ? (state.lassoSub === 'multi-track' ? '多段合成轨迹 (L / ⇧L 切换套索)' : '自由套索 (L / ⇧L 切换合成轨迹)')
        : `${t.label} (${t.key})`;
      btn.title = label;
      btn.innerHTML = `<span>${t.icon}</span>${t.group ? '<span class="tool-group-dot"></span>' : ''}`;
      btn.addEventListener('click', () => {
        if (t.id === 'lasso' && state.activeTool === 'lasso') {
          state.lassoSub = state.lassoSub === 'multi-track' ? 'free-lasso' : 'multi-track';
          showToast(state.lassoSub === 'multi-track' ? '已切至：多段合成轨迹（参数化双层蒙版）' : '已切至：自由套索');
        } else {
          state.activeTool = t.id;
        }
        renderAll();
      });
      el.toolRail.appendChild(btn);
    });
    const sw = document.createElement('div');
    sw.className = 'swatch-box';
    sw.title = '前/背景色 (D 默认 / X 互换)';
    sw.innerHTML = '<span class="swatch-fg"></span><span class="swatch-bg"></span>';
    el.toolRail.appendChild(sw);
  }

  /* ------------------------------------------------------------------------
     渲染 36px 动态选项栏（2D 双层蒙版 / Comping Brush / 轻度 3D）
     ------------------------------------------------------------------------ */
  function renderOptionsBar() {
    el.optionsbar.innerHTML = '';

    if (state.viewMode === '3d') {
      const l3 = state.light3d;
      const left = document.createElement('div');
      left.className = 'opt-group';

      const plateCheck = document.createElement('label');
      plateCheck.className = 'opt-check';
      plateCheck.title = '仅本机临时叠底校准，绝不污染共享 3D 场景 (⌥⇧O)';
      plateCheck.innerHTML = `<input type="checkbox" ${l3.showPlate ? 'checked' : ''}/><span>2D 照片叠底</span>`;
      plateCheck.querySelector('input').addEventListener('change', (e) => {
        l3.showPlate = e.target.checked;
        renderCanvas();
      });
      left.appendChild(plateCheck);

      const opWrap = document.createElement('div');
      opWrap.className = 'opt-slider-wrap';
      opWrap.innerHTML = `<span class="opt-label">透明度</span><input class="darkroom-range" type="range" min="0" max="100" value="${l3.plateOpacity}" /><span class="val-pill mono">${l3.plateOpacity}%</span>`;
      opWrap.querySelector('input').addEventListener('input', (e) => {
        l3.plateOpacity = Number(e.target.value);
        opWrap.querySelector('.val-pill').textContent = `${l3.plateOpacity}%`;
        renderCanvas();
      });
      left.appendChild(opWrap);

      const orderSeg = document.createElement('div');
      orderSeg.className = 'seg';
      orderSeg.innerHTML = `
        <button class="seg-btn" data-o="back" aria-pressed="${l3.plateOrder === 'back'}">叠后</button>
        <button class="seg-btn" data-o="front" aria-pressed="${l3.plateOrder === 'front'}">叠前</button>
      `;
      orderSeg.querySelectorAll('button').forEach((b) => {
        b.addEventListener('click', () => {
          l3.plateOrder = b.dataset.o;
          renderAll();
        });
      });
      left.appendChild(orderSeg);

      left.appendChild(createDarkroomSelect({
        value: l3.focalMm,
        title: '缺失 EXIF 时支持手选镜头焦段或按估计值继续',
        options: [
          { value: '35', label: '焦距 35mm', sub: '广角半合成' },
          { value: '50', label: l3.exifKnown ? 'EXIF 50mm' : '估计 50mm (无EXIF)', sub: '漫展场照常见' },
          { value: '85', label: '焦距 85mm', sub: '人像浅景深' },
        ],
        onChange: (v) => {
          l3.focalMm = v;
          l3.exifKnown = true;
          renderAll();
        },
      }));

      const right = document.createElement('div');
      right.className = 'opt-group';
      right.appendChild(createDarkroomSelect({
        value: l3.channel,
        title: '选择轻度 3D 辅助双通道',
        options: [
          { value: 'A-ref', label: '通道 A · 结构参考', sub: '粗模+深度喂 NB3' },
          { value: 'A-strict', label: '通道 A · 商业严保', sub: 'Logo/商品严格保底' },
          { value: 'B', label: '通道 B · 3D 透明单件', sub: '直落图像层 + 浅景深' },
        ],
        onChange: (v) => {
          l3.channel = v;
          renderAll();
        },
      }));

      if (l3.channel === 'B') {
        const shChk = document.createElement('label');
        shChk.className = 'opt-check';
        shChk.innerHTML = `<input type="checkbox" ${l3.shadowSplit ? 'checked' : ''}/><span>影体分离</span>`;
        shChk.querySelector('input').addEventListener('change', (e) => {
          l3.shadowSplit = e.target.checked;
          showToast(l3.shadowSplit ? '透明单件与简易影独立可开关' : '取消分离：落图将明标为「烘焙简易影」');
          renderCanvas();
        });
        right.appendChild(shChk);

        const dofChk = document.createElement('label');
        dofChk.className = 'opt-check';
        dofChk.title = '直接复用 creative-scene 相机景深，不私造冲突 2D 滤镜';
        dofChk.innerHTML = `<input type="checkbox" ${l3.dofEnabled ? 'checked' : ''}/><span>浅景深 DOF</span>`;
        dofChk.querySelector('input').addEventListener('change', (e) => {
          l3.dofEnabled = e.target.checked;
          renderAll();
        });
        right.appendChild(dofChk);
      }

      const cta = document.createElement('button');
      cta.className = 'btn btn-primary';
      cta.style.height = '24px';
      cta.textContent = l3.channel === 'B' ? '落图回图像文档' : '送入参考托盘';
      cta.addEventListener('click', handleLight3DCommit);
      right.appendChild(cta);

      el.optionsbar.append(left, right);
      return;
    }

    // 2D 态：若 Comping Brush 激活，选项栏临时展示笔尖参数与拼装范围
    if (state.hudMode === 'review' && state.review.compBrushActive) {
      const left = document.createElement('div');
      left.className = 'opt-group';
      left.innerHTML = `<span class="opt-label" style="color:var(--fg)">Comping Brush 拼装笔刷</span>`;
      const sizeWrap = document.createElement('div');
      sizeWrap.className = 'opt-slider-wrap';
      sizeWrap.innerHTML = `<span class="opt-label">笔尖</span><input class="darkroom-range" type="range" min="10" max="64" value="${state.review.brushRadius}"/><span class="val-pill mono">${state.review.brushRadius}px</span>`;
      sizeWrap.querySelector('input').addEventListener('input', (e) => {
        state.review.brushRadius = Number(e.target.value);
        sizeWrap.querySelector('.val-pill').textContent = `${state.review.brushRadius}px`;
      });
      left.appendChild(sizeWrap);

      const scopeSeg = document.createElement('div');
      scopeSeg.className = 'seg';
      scopeSeg.innerHTML = `
        <button class="seg-btn" data-s="body" aria-pressed="${state.review.compScope === 'body'}">仅刷入主体外观</button>
        <button class="seg-btn" data-s="full" aria-pressed="${state.review.compScope === 'full'}">刷入完整局部融合</button>
      `;
      scopeSeg.querySelectorAll('button').forEach((b) => {
        b.addEventListener('click', () => {
          state.review.compScope = b.dataset.s;
          renderOptionsBar();
        });
      });
      left.appendChild(scopeSeg);

      const right = document.createElement('div');
      right.className = 'opt-group';
      right.innerHTML = `<span class="opt-label">当前取样源：<strong style="color:var(--fg)">${labelCand(state.review.compSource)}</strong> · 在选区涂抹即可非破坏拼装（快捷键 <kbd>[</kbd> <kbd>]</kbd> / <kbd>⌥⇧F</kbd>）</span>`;
      el.optionsbar.append(left, right);
      return;
    }

    // 2D 默认态：双层语义蒙版 + Holdout 切边选项栏
    const left = document.createElement('div');
    left.className = 'opt-group';

    const subSeg = document.createElement('div');
    subSeg.className = 'seg';
    subSeg.innerHTML = `
      <button class="seg-btn" data-sub="core" aria-pressed="${state.mask.subTool === 'core'}" title="核心物体引导区 (⌥⇧1)">核心引导区</button>
      <button class="seg-btn" data-sub="ring" aria-pressed="${state.mask.subTool === 'ring'}" title="增补融合外环/长影区 (⌥⇧2)">融合外环</button>
      <button class="seg-btn" data-sub="holdout" aria-pressed="${state.mask.subTool === 'holdout'}" title="前景遮挡切边，严禁融合环溢入前景 (⌥⇧H / ⌥⇧3)">前景切边 Holdout</button>
    `;
    subSeg.querySelectorAll('button').forEach((b) => {
      b.addEventListener('click', () => {
        state.mask.subTool = b.dataset.sub;
        state.activeTool = 'lasso';
        renderAll();
      });
    });
    left.appendChild(subSeg);

    const ringWrap = document.createElement('div');
    ringWrap.className = 'opt-slider-wrap';
    ringWrap.innerHTML = `<span class="opt-label">外环宽度</span><input class="darkroom-range" type="range" min="0" max="160" value="${state.mask.ringWidth}" /><span class="val-pill mono">${state.mask.ringWidth}px</span>`;
    ringWrap.querySelector('input').addEventListener('input', (e) => {
      state.mask.ringWidth = Number(e.target.value);
      ringWrap.querySelector('.val-pill').textContent = `${state.mask.ringWidth}px`;
      R.rebuildDualMask(state);
      renderCanvas();
    });
    left.appendChild(ringWrap);

    const clipChk = document.createElement('label');
    clipChk.className = 'opt-check';
    clipChk.innerHTML = `<input type="checkbox" ${state.mask.autoClipForeground ? 'checked' : ''}/><span>自动裁切前景枪杆与眼妆硬锁</span>`;
    clipChk.querySelector('input').addEventListener('change', (e) => {
      state.mask.autoClipForeground = e.target.checked;
      R.rebuildDualMask(state);
      renderCanvas();
    });
    left.appendChild(clipChk);

    const right = document.createElement('div');
    right.className = 'opt-group';

    const tintBtn = document.createElement('button');
    tintBtn.className = 'btn btn-ghost';
    tintBtn.style.height = '24px';
    tintBtn.setAttribute('aria-pressed', String(state.mask.showOverlay));
    tintBtn.title = '生成前叠色预览 (⌥⇧V)';
    tintBtn.textContent = '叠色预览 ⌥⇧V';
    tintBtn.addEventListener('click', () => {
      state.mask.showOverlay = !state.mask.showOverlay;
      renderAll();
    });
    right.appendChild(tintBtn);

    el.optionsbar.append(left, right);
  }

  /* ------------------------------------------------------------------------
     渲染视口左上图例 / 3D 边缘快检 + 视口内联横幅
     ------------------------------------------------------------------------ */
  function renderViewportOverlays() {
    el.vpTopLeft.innerHTML = '';
    if (state.viewMode === '3d' && state.light3d.channel === 'B') {
      const bar = document.createElement('div');
      bar.className = 'vp-pill';
      bar.innerHTML = `<span>通道 B 边缘快检：</span>`;
      const seg = document.createElement('div');
      seg.className = 'seg';
      [['plate', '原图'], ['black', '黑底'], ['white', '白底']].forEach(([val, lbl]) => {
        const b = document.createElement('button');
        b.className = 'seg-btn';
        b.setAttribute('aria-pressed', String(state.light3d.edgeBg === val));
        b.textContent = lbl;
        b.addEventListener('click', () => {
          state.light3d.edgeBg = val;
          renderAll();
        });
        seg.appendChild(b);
      });
      bar.appendChild(seg);
      el.vpTopLeft.appendChild(bar);
    } else if (state.viewMode === '2d' && state.mask.showOverlay && state.hudMode !== 'review' && !state.emptyDoc) {
      const leg = document.createElement('div');
      leg.className = 'vp-pill';
      leg.innerHTML = `
        <span><i class="legend-swatch" style="background:rgba(130,198,224,0.65)"></i>核心引导区</span>
        <span><i class="legend-swatch" style="background:rgba(215,191,152,0.65)"></i>融合外环 (${state.mask.ringWidth}px)</span>
        <span><i class="legend-swatch" style="background:#cf6b67"></i>Holdout/硬锁禁区</span>
      `;
      el.vpTopLeft.appendChild(leg);
    }

    if (state.activeSidecarPreview) {
      const exitBtn = document.createElement('button');
      exitBtn.className = 'vp-pill';
      exitBtn.style.cursor = 'pointer';
      exitBtn.innerHTML = `<span>正在透视 Raw 随行通道：<strong>${state.activeSidecarPreview.toUpperCase()}</strong></span><span style="color:var(--fg)">退出透视 ×</span>`;
      exitBtn.addEventListener('click', () => {
        state.activeSidecarPreview = null;
        renderAll();
      });
      el.vpTopLeft.appendChild(exitBtn);
    }

    // 视口横幅
    el.vpBanners.innerHTML = '';

    if (state.protectionConflict) {
      const b = document.createElement('div');
      b.className = 'vp-banner danger';
      b.innerHTML = `
        <div><strong style="color:var(--danger)">命中 2 级保护裁决（不可借换模板/换模型绕过）</strong>：融合外环或轨迹侵入「眼妆像素硬锁区」，已阻断提交。</div>
        <div class="vp-banner-actions">
          <button class="btn btn-primary" style="height:24px" id="act-clip-conflict">自动按硬锁裁切外环</button>
          <button class="btn btn-danger-outline" style="height:24px" id="act-relax-conflict">仅本次显式放宽</button>
        </div>
      `;
      b.querySelector('#act-clip-conflict').addEventListener('click', () => {
        state.protectionConflict = false;
        state.mask.autoClipForeground = true;
        R.rebuildDualMask(state);
        showToast('已按 L2 硬锁自动裁切融合外环，像素硬锁区保持 0 差异');
        renderAll();
      });
      b.querySelector('#act-relax-conflict').addEventListener('click', () => {
        state.protectionConflict = false;
        showToast('已记录单次显式放宽授权（写入本次不可变任务快照）');
        renderAll();
      });
      el.vpBanners.appendChild(b);
    }

    if (state.lateBanner) {
      const b = document.createElement('div');
      b.className = 'vp-banner warning';
      b.innerHTML = `
        <div><strong style="color:var(--warning)">迟到候选已到达（基于 ${state.lateBanner.baseRev}，当前 r${state.docRev}）</strong>：已存入原目标候选池，未覆写你的新笔触。</div>
        <div class="vp-banner-actions">
          <button class="btn btn-surface" style="height:24px" id="act-late-rerun">以最新画面重跑</button>
          <button class="btn btn-ghost" style="height:24px" id="act-late-dismiss">忽略</button>
        </div>
      `;
      b.querySelector('#act-late-rerun').addEventListener('click', () => {
        state.lateBanner = null;
        startRunningHubQueue();
      });
      b.querySelector('#act-late-dismiss').addEventListener('click', () => {
        state.lateBanner = null;
        renderAll();
      });
      el.vpBanners.appendChild(b);
    }

    if (state.shiftBanner) {
      const b = document.createElement('div');
      b.className = 'vp-banner warning';
      b.innerHTML = `
        <div><strong style="color:var(--warning)">主物体已移位</strong>：关联子层「估计融合」不再匹配当前光位（诚实标示，不冒充物理 3D 影）。</div>
        <div class="vp-banner-actions">
          <button class="btn btn-primary" style="height:24px" id="act-shift-reblend">一键原位重融</button>
          <button class="btn btn-surface" style="height:24px" id="act-shift-hide">暂时隐藏</button>
          <button class="btn btn-ghost" style="height:24px" id="act-shift-keep">保留手修</button>
        </div>
      `;
      b.querySelector('#act-shift-reblend').addEventListener('click', () => {
        const sh = state.layers.find((l) => l.id === 'layer-est-shadow');
        if (sh) sh.shifted = false;
        const prop = state.layers.find((l) => l.id === 'layer-ai-prop');
        if (prop) { prop.offsetX = 0; prop.offsetY = 0; }
        state.shiftBanner = false;
        showToast('已按新位置重融低频估计接触影，保留主体与手修');
        renderAll();
      });
      b.querySelector('#act-shift-hide').addEventListener('click', () => {
        const sh = state.layers.find((l) => l.id === 'layer-est-shadow');
        if (sh) sh.visible = false;
        state.shiftBanner = false;
        renderAll();
      });
      b.querySelector('#act-shift-keep').addEventListener('click', () => {
        state.shiftBanner = false;
        renderAll();
      });
      el.vpBanners.appendChild(b);
    }

    if (state.bakedMoveWarn) {
      const b = document.createElement('div');
      b.className = 'vp-banner';
      b.innerHTML = `
        <div><strong>烘焙局部补片不支持独立移位</strong>：该层未含完整底层原板，仅支持调色与融合蒙版精修。</div>
        <div class="vp-banner-actions">
          <button class="btn btn-surface" style="height:24px" id="act-baked-ok">知道了</button>
        </div>
      `;
      b.querySelector('#act-baked-ok').addEventListener('click', () => {
        state.bakedMoveWarn = false;
        renderAll();
      });
      el.vpBanners.appendChild(b);
    }

    if (state.pasteUndoBanner) {
      const b = document.createElement('div');
      b.className = 'vp-banner';
      b.innerHTML = `
        <div>已将剪贴板截图置入<strong>参考托盘</strong>（默认不打断画布）</div>
        <div class="vp-banner-actions">
          <button class="btn btn-surface" style="height:24px" id="act-paste-to-layer">改为置入图层</button>
        </div>
      `;
      b.querySelector('#act-paste-to-layer').addEventListener('click', () => {
        state.references.pop();
        state.pasteUndoBanner = false;
        showToast('已改为常规置入新像素图层');
        renderAll();
      });
      el.vpBanners.appendChild(b);
    }

    if (state.templateHint) {
      const b = document.createElement('div');
      b.className = 'vp-banner';
      b.innerHTML = `
        <div>轻量模板「${state.templateHint}」已非破坏追加标准图层：1 选区/切边 → 2 贴参考 → 3 流式生成，随时可跳步</div>
        <button class="btn-icon" style="width:22px;height:22px" id="act-close-hint">×</button>
      `;
      b.querySelector('#act-close-hint').addEventListener('click', () => {
        state.templateHint = null;
        renderAll();
      });
      el.vpBanners.appendChild(b);
    }
  }

  /* ------------------------------------------------------------------------
     渲染底部居中非模态浮条 (.cc-comp-hud)：参考托盘 / 流式队列 / 拼装审核 / 安全逃生
     ------------------------------------------------------------------------ */
  function renderCompHud() {
    el.compHudAnchor.innerHTML = '';
    if (state.emptyDoc || state.viewMode === '3d') return;

    if (state.hudCollapsed) {
      const mini = document.createElement('button');
      mini.className = 'comp-hud-mini';
      const dot = state.queue.running ? '<span class="cand-dot run"></span>' : '<span class="cand-dot ok"></span>';
      mini.innerHTML = `${dot}<span>AI 合成与参考托盘（${state.references.length}/6）</span><span style="color:var(--fg-3)">展开 ▴</span>`;
      mini.addEventListener('click', () => {
        state.hudCollapsed = false;
        renderCompHud();
      });
      el.compHudAnchor.appendChild(mini);
      return;
    }

    const hud = document.createElement('div');
    hud.className = 'comp-hud';

    // 1) Cosplay 安全审核误杀零扣费逃生态
    if (state.hudMode === 'safety') {
      const card = document.createElement('div');
      card.className = 'safety-card';
      card.innerHTML = `
        <div class="safety-head">
          <div style="display:flex;align-items:center;gap:8px">
            <strong style="color:var(--danger)">安全审核误杀（RunningHub CONTENT_SAFETY_REJECTED）</strong>
            <span class="zero-charge-pill">0 扣费确认</span>
          </div>
          <button class="btn-icon" style="width:22px;height:22px" id="safety-close" title="返回托盘">×</button>
        </div>
        <div style="font-size:11.5px;color:var(--fg-2)">
          检测到合法 Cosplay 冷兵器/战损装束触发上游整图误杀，本次未计费。画布已框出建议的「局部去上下文裁片」（仅送右侧路牌与地面区，剔除人物全身上下文）。
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
          <button class="btn btn-primary" id="safety-retry-crop">局部去上下文裁片重试</button>
          <button class="btn btn-surface" id="safety-go-3d">切 3D 通道 B 透明件</button>
          <button class="btn btn-ghost" id="safety-deterministic">转纯确定性工具</button>
        </div>
      `;
      card.querySelector('#safety-close').addEventListener('click', () => {
        state.hudMode = 'compose';
        renderAll();
      });
      card.querySelector('#safety-retry-crop').addEventListener('click', () => {
        state.localCropGuard = true;
        showToast('已按局部去上下文裁片重试（剔除敏感上下文）');
        startRunningHubQueue();
      });
      card.querySelector('#safety-go-3d').addEventListener('click', () => {
        state.viewMode = '3d';
        state.light3d.channel = 'B';
        renderAll();
      });
      card.querySelector('#safety-deterministic').addEventListener('click', () => {
        state.hudMode = 'compose';
        state.activeTool = 'brush';
        showToast('已保留选区与参考，切回纯本地确定性修图');
        renderAll();
      });
      hud.appendChild(card);
      el.compHudAnchor.appendChild(hud);
      return;
    }

    // 2) RunningHub 串行流式队列态 / 原地多候选审核 + Comping Brush 态
    if (state.hudMode === 'queue' || state.hudMode === 'review') {
      if (state.queue.running) {
        const prog = document.createElement('div');
        prog.className = 'comp-hud-progress';
        prog.innerHTML = `<div class="comp-hud-progress-bar" style="width:${state.queue.progress}%"></div>`;
        hud.appendChild(prog);
      }

      const top = document.createElement('div');
      top.className = 'hud-review-top';
      const leftChips = document.createElement('div');
      leftChips.style.cssText = 'display:flex;align-items:center;gap:5px;flex-wrap:wrap';

      const prevBtn = document.createElement('button');
      prevBtn.className = 'btn-icon';
      prevBtn.style.cssText = 'width:22px;height:22px';
      prevBtn.textContent = '‹';
      prevBtn.title = '上一候选 (,)';
      prevBtn.addEventListener('click', () => cycleCandidate(-1));
      leftChips.appendChild(prevBtn);

      const candidates = [
        { id: 'orig', label: '原片', ready: true },
        { id: 'c1', label: '候选 1', ready: state.hudMode === 'review' || state.queue.c1Ready, dot: (state.hudMode === 'review' || state.queue.c1Ready) ? 'ok' : 'run' },
        { id: 'c2', label: state.queue.running && !state.queue.c2Ready ? '候选 2 · 串行队列中' : '候选 2', ready: state.hudMode === 'review' || state.queue.c2Ready, dot: (state.hudMode === 'review' || state.queue.c2Ready) ? 'ok' : 'run' },
      ];
      if (state.review.lineageLocked || state.review.activeCandidate === 'comp') {
        candidates.push({ id: 'comp', label: '拼装稿', ready: true, dot: 'ok' });
      }

      candidates.forEach((c) => {
        const chip = document.createElement('button');
        chip.className = 'cand-chip';
        chip.disabled = !c.ready;
        chip.setAttribute('aria-pressed', String(state.review.activeCandidate === c.id));
        const lockTag = state.review.lineageLocked && state.review.usedSources.has(c.id) ? ' 🔒' : '';
        chip.innerHTML = `${c.dot ? `<span class="cand-dot ${c.dot}"></span>` : ''}<span>${c.label}${lockTag}</span>`;
        chip.addEventListener('click', () => {
          state.review.activeCandidate = c.id;
          renderAll();
        });
        leftChips.appendChild(chip);
      });

      const nextBtn = document.createElement('button');
      nextBtn.className = 'btn-icon';
      nextBtn.style.cssText = 'width:22px;height:22px';
      nextBtn.textContent = '›';
      nextBtn.title = '下一候选 (.)';
      nextBtn.addEventListener('click', () => cycleCandidate(1));
      leftChips.appendChild(nextBtn);

      const rightInfo = document.createElement('div');
      rightInfo.style.cssText = 'display:flex;align-items:center;gap:6px';
      if (state.queue.running) {
        rightInfo.innerHTML = `<span style="font-size:11px;color:var(--run)">RunningHub 并发=1 串行逐张回传 · 费用待账单核对</span>`;
        const stopBtn = document.createElement('button');
        stopBtn.className = 'btn btn-surface';
        stopBtn.style.height = '22px';
        stopBtn.textContent = '停止剩余任务';
        stopBtn.addEventListener('click', stopRunningHubQueue);
        rightInfo.appendChild(stopBtn);
      } else {
        rightInfo.innerHTML = `<span style="font-size:10.5px;color:var(--fg-3)">预计回填：AI-1 前景 + 估计融合影</span>`;
        const foldBtn = document.createElement('button');
        foldBtn.className = 'btn-icon';
        foldBtn.style.cssText = 'width:22px;height:22px';
        foldBtn.title = '收折为左下 32px 迷你胶囊';
        foldBtn.textContent = '▾';
        foldBtn.addEventListener('click', () => { state.hudCollapsed = true; renderCompHud(); });
        rightInfo.appendChild(foldBtn);
      }
      top.append(leftChips, rightInfo);
      hud.appendChild(top);

      // 漂移拒拼警告行（场景 8）
      if (state.driftMode) {
        const driftRow = document.createElement('div');
        driftRow.style.cssText = 'padding:6px 8px;border-bottom:1px solid var(--line);display:flex;align-items:center;justify-content:space-between;gap:8px;background:var(--warning-soft);font-size:11px;color:var(--warning)';
        driftRow.innerHTML = `
          <span>候选 2 与基准存在轮廓漂移（Δ 18.4px），已禁用 Comping Brush 直接拼装以防边缘重影。</span>
          <span style="display:inline-flex;gap:5px;flex:none">
            <button class="btn btn-warning-outline" style="height:22px" id="act-drift-overlay">${state.driftOverlay ? '关闭 50% 叠图' : '50% 轮廓叠图核对'}</button>
            <button class="btn btn-surface" style="height:22px" id="act-drift-clear">回同基准重跑</button>
          </span>
        `;
        driftRow.querySelector('#act-drift-overlay').addEventListener('click', () => {
          state.driftOverlay = !state.driftOverlay;
          renderAll();
        });
        driftRow.querySelector('#act-drift-clear').addEventListener('click', () => {
          state.driftMode = false;
          state.driftOverlay = false;
          showToast('已回到同输入修订同基准审核态，拼装笔刷恢复可用');
          renderAll();
        });
        hud.appendChild(driftRow);
      }

      // 下行：同基准 Comping Brush + 多源血缘 + 采用并白盒回填
      const bottom = document.createElement('div');
      bottom.className = 'hud-review-bottom';
      const brushGroup = document.createElement('div');
      brushGroup.style.cssText = 'display:flex;align-items:center;gap:5px;flex-wrap:wrap';

      const cbBtn = document.createElement('button');
      cbBtn.className = 'btn btn-surface';
      cbBtn.style.height = '24px';
      cbBtn.disabled = state.driftMode;
      cbBtn.setAttribute('aria-pressed', String(state.review.compBrushActive && !state.driftMode));
      cbBtn.title = '同基准非破坏拼装笔刷 (⌥⇧P)：把候选 1 的局部优点直接刷进候选 2';
      cbBtn.textContent = state.review.compBrushActive && !state.driftMode ? '✓ 拼装笔刷中' : '拼装笔刷 ⌥⇧P';
      cbBtn.addEventListener('click', () => {
        if (state.driftMode) return;
        state.review.compBrushActive = !state.review.compBrushActive;
        if (state.review.compBrushActive) {
          state.review.activeCandidate = 'comp';
          showToast('拼装笔刷已激活：直接在选区涂抹，即可把候选 1 的局部刷进候选 2');
        }
        renderAll();
      });
      brushGroup.appendChild(cbBtn);

      if (state.review.compBrushActive && !state.driftMode) {
        [['c1', '刷入候选1'], ['c2', '刷入候选2'], ['orig', '刷回原片']].forEach(([sid, slbl]) => {
          const sb = document.createElement('button');
          sb.className = 'cand-chip';
          sb.setAttribute('aria-pressed', String(state.review.compSource === sid));
          sb.textContent = slbl;
          sb.addEventListener('click', () => {
            state.review.compSource = sid;
            renderAll();
          });
          brushGroup.appendChild(sb);
        });
      }

      if (state.review.lineageLocked) {
        const lin = document.createElement('span');
        lin.className = 'lineage-pill';
        lin.textContent = '血缘：候选 1 + 候选 2（清理自动保护源）';
        brushGroup.appendChild(lin);
      }

      const actGroup = document.createElement('div');
      actGroup.style.cssText = 'display:flex;align-items:center;gap:5px';
      const backMaskBtn = document.createElement('button');
      backMaskBtn.className = 'btn btn-ghost';
      backMaskBtn.style.height = '24px';
      backMaskBtn.textContent = '调蒙版重跑';
      backMaskBtn.addEventListener('click', () => {
        state.hudMode = 'compose';
        state.review.compBrushActive = false;
        state.mask.showOverlay = true;
        renderAll();
      });

      const adoptBtn = document.createElement('button');
      adoptBtn.className = 'btn btn-primary';
      adoptBtn.style.height = '24px';
      adoptBtn.textContent = '采用并白盒回填';
      adoptBtn.addEventListener('click', () => {
        state.adoptedSource = state.review.activeCandidate === 'c2' ? 'c2' : 'c1';
        state.hudMode = 'compose';
        state.review.compBrushActive = false;
        state.mask.showOverlay = false;
        state.docRev += 1;
        showToast('已白盒回填为「AI-1 独立前景 + 低频估计融合影」，已写入不可变任务快照');
        renderAll();
      });
      actGroup.append(backMaskBtn, adoptBtn);

      bottom.append(brushGroup, actGroup);
      hud.appendChild(bottom);
      el.compHudAnchor.appendChild(hud);
      return;
    }

    // 3) 默认 compose 态：零摩擦参考托盘 + 执行行
    const tray = document.createElement('div');
    tray.className = 'ref-tray-row';

    state.references.forEach((ref) => {
      const card = document.createElement('div');
      card.className = `ref-card${ref.conflict ? ' conflict' : ''}${ref.egress === '待授权' ? ' blocked' : ''}`;
      const dotCls = ref.egress === '待授权' ? 'danger' : ref.conflict ? 'warn' : '';
      const intentObj = REF_INTENT_OPTIONS.find((o) => o.value === ref.intent) || REF_INTENT_OPTIONS[0];
      card.innerHTML = `
        <div class="ref-thumb" style="background:linear-gradient(135deg, ${ref.color}, ${ref.accent})"></div>
        <div class="ref-meta">
          <div class="ref-tag-btn" title="${ref.name} · 点击配置五项参考/外发语义">${intentObj.label} ▾</div>
          <div class="ref-status"><span class="ref-status-dot ${dotCls}"></span><span>${ref.egress === '待授权' ? '待授权外发' : ref.cropScope}</span></div>
        </div>
      `;
      card.addEventListener('click', (e) => {
        e.stopPropagation();
        state.openRefPopoverId = state.openRefPopoverId === ref.id ? null : ref.id;
        renderCompHud();
      });
      tray.appendChild(card);
    });

    if (state.references.length < 6) {
      const addSlot = document.createElement('button');
      addSlot.className = 'ref-add-slot';
      addSlot.title = '支持剪贴板 ⌘V 直接粘贴含杂物粗框截图（最多 6 张）';
      addSlot.textContent = '+ ⌘V 贴粗框截图';
      addSlot.addEventListener('click', simulatePasteReference);
      tray.appendChild(addSlot);
    }

    const foldBtn = document.createElement('button');
    foldBtn.className = 'btn-icon';
    foldBtn.style.cssText = 'width:24px;height:24px;margin-left:auto;flex:none';
    foldBtn.title = '收折浮条至左下 32px 迷你胶囊';
    foldBtn.textContent = '▾';
    foldBtn.addEventListener('click', () => {
      state.hudCollapsed = true;
      state.openRefPopoverId = null;
      renderCompHud();
    });
    tray.appendChild(foldBtn);
    hud.appendChild(tray);

    // 最小五项参考/外发语义弹层
    if (state.openRefPopoverId) {
      const ref = state.references.find((r) => r.id === state.openRefPopoverId);
      if (ref) {
        const pop = document.createElement('div');
        pop.className = 'ref-popover';
        pop.innerHTML = `
          <div style="display:flex;justify-content:space-between;align-items:center">
            <strong style="font-size:12px">${ref.name} · 参考与外发语义</strong>
            <button class="btn-icon" style="width:20px;height:20px" id="pop-ref-close">×</button>
          </div>
          <div class="ref-pop-crop" title="可在杂物粗框截图中直接框选有效道具">
            <div style="position:absolute;inset:0;background:linear-gradient(135deg,#1d2028,${ref.color});opacity:.8"></div>
            <div style="position:absolute;top:6px;left:8px;font-size:10px;color:var(--fg-3)">截图边框/杂物区（自动过滤）</div>
            <div class="ref-crop-box"></div>
          </div>
        `;
        pop.querySelector('#pop-ref-close').addEventListener('click', () => {
          state.openRefPopoverId = null;
          renderCompHud();
        });

        const r1 = document.createElement('div');
        r1.className = 'ref-pop-row';
        r1.innerHTML = `<span class="opt-label">一键意图标签</span>`;
        r1.appendChild(createDarkroomSelect({
          value: ref.intent,
          options: REF_INTENT_OPTIONS,
          onChange: (v) => { ref.intent = v; renderCompHud(); },
        }));
        pop.appendChild(r1);

        const r2 = document.createElement('div');
        r2.className = 'ref-pop-row';
        r2.innerHTML = `<span class="opt-label">角色 / 约束强度</span>`;
        const strSeg = document.createElement('div');
        strSeg.className = 'seg';
        ['必保', '优先', '灵感'].forEach((s) => {
          const b = document.createElement('button');
          b.className = 'seg-btn';
          b.setAttribute('aria-pressed', String(ref.strength === s));
          b.textContent = s;
          b.addEventListener('click', () => { ref.strength = s; renderCompHud(); });
          strSeg.appendChild(b);
        });
        r2.appendChild(strSeg);
        pop.appendChild(r2);

        const r3 = document.createElement('div');
        r3.className = 'ref-pop-row';
        r3.innerHTML = `<span class="opt-label">外发状态</span>`;
        const egBtn = document.createElement('button');
        egBtn.className = ref.egress === '待授权' ? 'btn btn-danger-outline' : 'btn btn-surface';
        egBtn.style.height = '22px';
        egBtn.textContent = ref.egress === '待授权' ? '待授权 · 点击确认外发' : `${ref.egress}（切待授权测阻断）`;
        egBtn.addEventListener('click', () => {
          ref.egress = ref.egress === '待授权' ? '已允许外发' : '待授权';
          renderCompHud();
        });
        r3.appendChild(egBtn);
        pop.appendChild(r3);

        hud.appendChild(pop);
      }
    }

    // 执行行（RunningHub 经济档 N=2，严禁虚标未经 P4 实证的思考档）
    const exec = document.createElement('div');
    exec.className = 'hud-exec-row';

    const input = document.createElement('input');
    input.className = 'hud-input';
    input.value = state.promptText;
    input.placeholder = '描述植入意图（可留空，直接靠参考托盘标签驱动）…';
    input.addEventListener('input', (e) => { state.promptText = e.target.value; });
    exec.appendChild(input);

    exec.appendChild(createDarkroomSelect({
      value: String(state.batchN),
      title: 'RunningHub 官方稳定渠道 · 并发=1 串行流式；不虚标未实证思考档',
      options: [
        { value: '1', label: 'RunningHub · N=1', sub: '单张快验' },
        { value: '2', label: 'RunningHub · 经济 N=2', sub: '默认串行先出先看' },
        { value: '4', label: 'RunningHub · N=4 升档', sub: '需确认耗材' },
      ],
      onChange: (v) => { state.batchN = Number(v); renderCompHud(); },
    }));

    const hasBlockedRef = state.references.some((r) => r.egress === '待授权');
    const genBtn = document.createElement('button');
    genBtn.className = 'btn btn-primary';
    genBtn.disabled = state.protectionConflict || hasBlockedRef;
    genBtn.title = state.protectionConflict
      ? '命中 2 级像素硬锁保护，请先处理冲突'
      : hasBlockedRef ? '命中 1 级外发权限，请先在参考卡确认外发' : '发起 RunningHub 串行流式生成';
    genBtn.textContent = '生成候选';
    genBtn.addEventListener('click', startRunningHubQueue);
    exec.appendChild(genBtn);

    hud.appendChild(exec);
    el.compHudAnchor.appendChild(hud);
  }

  /* ------------------------------------------------------------------------
     渲染右侧属性面板 + 4 类实时 DAG 载体图层坞
     ------------------------------------------------------------------------ */
  function renderProperties() {
    el.propsBody.innerHTML = '';

    if (state.viewMode === '3d') {
      const l3 = state.light3d;
      el.propsTitle.textContent = '属性 · 轻度 3D 辅助相机';
      el.propsSub.textContent = 'creative-scene';
      const card = document.createElement('div');
      card.className = 'prop-card';
      card.innerHTML = `
        <div class="prop-row"><span class="opt-label">传感器规格</span><span class="mono">36 × 24 mm 全画幅</span></div>
        <div class="prop-row"><span class="opt-label">物理焦距</span><span class="mono">${l3.focalMm} mm (${l3.exifKnown ? '已校' : '无EXIF估计'})</span></div>
        <div class="prop-row"><span class="opt-label">视口提示</span><span style="color:var(--fg-2)">画布直接拖拽移动 3D 物件</span></div>
      `;
      el.propsBody.appendChild(card);

      if (l3.channel === 'B') {
        const dofCard = document.createElement('div');
        dofCard.className = 'prop-card';
        dofCard.innerHTML = `
          <div class="prop-row"><strong>通道 B · 相机浅景深 (DOF)</strong><span class="mono">f/${l3.fStop}</span></div>
          <div class="prop-row">
            <span class="opt-label">前景虚化强度</span>
            <input class="darkroom-range" type="range" min="0" max="12" value="${l3.dofBlurPx}" />
          </div>
          <div style="font-size:10.5px;color:var(--fg-3)">复用 3D 相机景深输出透明前景件（不私造冲突 2D 滤镜），落图持久化传感器/焦距/景深元数据。</div>
        `;
        dofCard.querySelector('input').addEventListener('input', (e) => {
          l3.dofBlurPx = Number(e.target.value);
          l3.fStop = (1.4 + (12 - l3.dofBlurPx) * 0.45).toFixed(1);
          dofCard.querySelector('.mono').textContent = `f/${l3.fStop}`;
          renderCanvas();
        });
        el.propsBody.appendChild(dofCard);
      }
      return;
    }

    const sel = state.layers.find((l) => l.id === state.selectedLayerId);
    if (sel && sel.dagType === 'graph-group') {
      el.propsTitle.textContent = '属性 · 复合图谱组';
      el.propsSub.textContent = '100% 确定性滑杆';
      const card = document.createElement('div');
      card.className = 'prop-card';
      card.innerHTML = `
        <div class="prop-row"><span class="opt-label">暗顶压暗收口（0 抽卡）</span><span class="mono">${sel.params.vignette}%</span></div>
        <input class="darkroom-range" style="width:100%" type="range" min="0" max="100" value="${sel.params.vignette}" />
        <div style="font-size:10.5px;color:var(--fg-3)">双击图层坞「图谱组」查看 Phase 2 完整节点图谱演进说明。</div>
      `;
      card.querySelector('input').addEventListener('input', (e) => {
        sel.params.vignette = Number(e.target.value);
        card.querySelector('.mono').textContent = `${sel.params.vignette}%`;
        renderCanvas();
      });
      el.propsBody.appendChild(card);
      return;
    }

    // 默认属性：参数化双层蒙版轨迹段 + 5 级保护摘要
    el.propsTitle.textContent = '属性 · 参数化双层蒙版';
    el.propsSub.textContent = `${state.mask.segments.length} 条轨迹段`;

    const segCard = document.createElement('div');
    segCard.className = 'prop-card';
    segCard.innerHTML = `<div class="prop-row"><strong>多段矢量轨迹源</strong><span style="font-size:10.5px;color:var(--fg-3)">支持调宽重跑</span></div>`;
    state.mask.segments.forEach((seg) => {
      const row = document.createElement('div');
      row.className = 'seg-item-row';
      row.innerHTML = `<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${seg.name}</span><button class="btn-icon" style="width:20px;height:20px" title="显示/隐藏该轨迹段">${seg.visible ? '👁' : '◌'}</button>`;
      row.querySelector('button').addEventListener('click', () => {
        seg.visible = !seg.visible;
        R.rebuildDualMask(state);
        renderAll();
      });
      segCard.appendChild(row);
    });
    el.propsBody.appendChild(segCard);

    const protCard = document.createElement('div');
    protCard.className = 'prop-card';
    protCard.innerHTML = `
      <div class="prop-row"><strong>5 级保护裁决栈（实时生效）</strong><span class="micro-badge"><i class="micro-dot"></i>正常</span></div>
      <div style="font-size:11px;color:var(--fg-2);line-height:1.5">
        L1 外发权限（${state.references.filter((r) => r.egress === '已允许外发').length}/${state.references.length}）<br/>
        L2 像素硬锁：眼妆区 + 前景长枪 Holdout<br/>
        L3 身份/妆色保护：附着主体局部坐标
      </div>
    `;
    el.propsBody.appendChild(protCard);
  }

  function renderLayers() {
    el.layerList.innerHTML = '';
    if (state.emptyDoc) {
      el.layerList.innerHTML = `<div style="padding:16px 10px;color:var(--fg-3);font-size:11.5px;text-align:center">0 图层 · 在中央卡片置入原片或选用起盘模板</div>`;
      return;
    }

    state.layers.forEach((layer) => {
      const wrap = document.createElement('div');
      wrap.className = 'layer-wrap';

      const row = document.createElement('div');
      const isSel = state.selectedLayerId === layer.id;
      const isLinkedHi = state.linkedHighlightGroup && layer.linkedGroup === state.linkedHighlightGroup;
      row.className = `layer-row${isSel ? ' selected' : ''}${isLinkedHi ? ' linked-highlight' : ''}${layer.agentActive ? ' agent-active' : ''}${layer.indented ? ' indented' : ''}`;

      // 显隐眼标
      const eye = document.createElement('button');
      eye.className = `layer-eye${layer.visible ? '' : ' off'}`;
      eye.textContent = layer.visible ? '👁' : '◌';
      eye.title = '切换图层显隐';
      eye.addEventListener('click', (e) => {
        e.stopPropagation();
        layer.visible = !layer.visible;
        renderAll();
      });

      // 缩略图 + DAG 载体 1（链条角标）
      const thumb = document.createElement('div');
      thumb.className = 'layer-thumb';
      thumb.innerHTML = layer.dagType === 'graph-group' ? '❖'
        : layer.dagType === 'sidecar' ? '◫'
        : layer.dagType === 'fx-dual' ? '✦'
        : layer.backfill === 'estimated' ? '◐'
        : layer.backfill === 'baked' ? '▧'
        : '▣';

      if (layer.linkedGroup) {
        const corner = document.createElement('button');
        corner.className = 'dag-link-corner';
        corner.title = '引用联动对象（A23）：点击高亮全部共享发丝/主体蒙版的下游分支';
        corner.textContent = '🔗';
        corner.addEventListener('click', (e) => {
          e.stopPropagation();
          state.linkedHighlightGroup = state.linkedHighlightGroup === layer.linkedGroup ? null : layer.linkedGroup;
          openLinkedDependencyPopover(corner, layer);
          renderLayers();
        });
        thumb.appendChild(corner);
      }

      // 名称与克制双槽微标（每行至多 1 DAG 徽章 + 1 白盒微标）
      const info = document.createElement('div');
      info.className = 'layer-info';
      const top = document.createElement('div');
      top.className = 'layer-top';
      top.innerHTML = `<span class="layer-name" title="${layer.name}">${layer.name}</span>`;

      if (layer.dagType === 'sidecar') {
        const sb = document.createElement('button');
        sb.className = 'micro-badge clickable';
        sb.innerHTML = `<span class="full-label">3D·4通道 ${layer.sidecarOpen ? '▴' : '▾'}</span><span class="short-label">3D·4 ${layer.sidecarOpen ? '▴' : '▾'}</span>`;
        sb.title = '随行数据通道包：严禁摊满图层栈，点击展开 Beauty / 简易影 / Depth / Normal / ID';
        sb.addEventListener('click', (e) => {
          e.stopPropagation();
          layer.sidecarOpen = !layer.sidecarOpen;
          renderLayers();
        });
        top.appendChild(sb);
      } else if (layer.dagType === 'graph-group') {
        top.innerHTML += `<span class="micro-badge">图谱组</span>`;
      } else if (layer.agentActive) {
        top.innerHTML += `<span class="micro-badge run">助手编辑中</span>`;
      }

      const sub = document.createElement('div');
      sub.className = 'layer-sub';

      if (layer.dagType === 'fx-dual') {
        const b1 = document.createElement('button');
        b1.className = 'fx-slot-btn';
        b1.setAttribute('aria-pressed', String(layer.fxBodyOn));
        b1.textContent = '本体 👁';
        b1.addEventListener('click', (e) => { e.stopPropagation(); layer.fxBodyOn = !layer.fxBodyOn; renderAll(); });

        const b2 = document.createElement('button');
        b2.className = 'fx-slot-btn';
        b2.setAttribute('aria-pressed', String(layer.fxLightOn));
        b2.title = 'Q1 局部交互光独立开关：关掉后保留特效本体，不扩及整脸';
        b2.textContent = '局部光 👁';
        b2.addEventListener('click', (e) => { e.stopPropagation(); layer.fxLightOn = !layer.fxLightOn; renderAll(); });
        sub.append(b1, b2);
      } else if (layer.backfill === 'deterministic') {
        sub.innerHTML = `<span class="micro-badge"><i class="micro-dot"></i><span class="full-label">独立确定性</span><span class="short-label">确定性</span></span>`;
      } else if (layer.backfill === 'estimated') {
        const eb = document.createElement('button');
        eb.className = layer.shifted ? 'micro-badge warning clickable' : 'micro-badge dashed';
        eb.innerHTML = layer.shifted
          ? `<span class="full-label">移位需重融</span><span class="short-label">需重融</span>`
          : `<span class="full-label">估计融合</span><span class="short-label">估融</span>`;
        eb.title = layer.shifted ? '点击触发一键原位重融' : '低频估计融合贡献，严禁冒充物理 3D Shadow';
        if (layer.shifted) {
          eb.addEventListener('click', (e) => {
            e.stopPropagation();
            state.shiftBanner = true;
            renderViewportOverlays();
          });
        }
        sub.appendChild(eb);
      } else if (layer.backfill === 'baked') {
        sub.innerHTML = `<span class="micro-badge muted"><span class="full-label">烘焙补片 · 禁移位</span><span class="short-label">烘焙</span></span>`;
      }

      if (layer.parametricSource) {
        const ps = document.createElement('button');
        ps.className = 'micro-badge clickable';
        ps.textContent = '参数源';
        ps.title = '重开双层蒙版矢量轨迹与融合外环调宽重跑';
        ps.addEventListener('click', (e) => {
          e.stopPropagation();
          state.hudMode = 'compose';
          state.mask.showOverlay = true;
          state.activeTool = 'lasso';
          showToast('已重开参数化双层蒙版源，可直接拖调外环宽度重跑');
          renderAll();
        });
        sub.appendChild(ps);
      }

      info.append(top, sub);
      row.append(eye, thumb, info);
      row.addEventListener('click', () => {
        state.selectedLayerId = layer.id;
        renderAll();
      });
      if (layer.dagType === 'graph-group') {
        row.addEventListener('dblclick', () => {
          showToast('完整可视化节点图谱视图将于 Phase 2 (P2-Suite) 开放，当前可在上方属性栏直接拉确定性滑杆');
        });
      }
      wrap.appendChild(row);

      // 3D 随行通道行内折叠子托盘（不摊满图层栈）
      if (layer.dagType === 'sidecar' && layer.sidecarOpen) {
        const tray = document.createElement('div');
        tray.className = 'sidecar-tray';
        tray.innerHTML = `<div style="font-size:10px;color:var(--fg-3);margin-bottom:2px">${layer.meta}</div>`;

        const shRow = document.createElement('div');
        shRow.className = 'sidecar-row';
        shRow.innerHTML = `<span>简易接触影（独立开关）</span><button class="micro-badge clickable">${layer.shadowVisible ? '开' : '关'}</button>`;
        shRow.querySelector('button').addEventListener('click', () => {
          layer.shadowVisible = !layer.shadowVisible;
          renderAll();
        });
        tray.appendChild(shRow);

        [['depth', 'Depth (Raw 隔离)'], ['normal', 'Normal (Raw 隔离)'], ['id', 'Object ID (Raw)']].forEach(([cid, clbl]) => {
          const r = document.createElement('div');
          r.className = 'sidecar-row';
          const active = state.activeSidecarPreview === cid;
          r.innerHTML = `<span>${clbl}</span><button class="micro-badge clickable">${active ? '透视中' : '视口透视'}</button>`;
          r.querySelector('button').addEventListener('click', () => {
            state.activeSidecarPreview = active ? null : cid;
            renderAll();
          });
          tray.appendChild(r);
        });
        wrap.appendChild(tray);
      }

      el.layerList.appendChild(wrap);
    });
  }

  function openLinkedDependencyPopover(anchorEl, layer) {
    closePortalMenus();
    if (!state.linkedHighlightGroup) return;
    const rect = anchorEl.getBoundingClientRect();
    const pop = document.createElement('div');
    pop.className = 'popover-card';
    const members = state.layers.filter((l) => l.linkedGroup === layer.linkedGroup);
    pop.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center">
        <strong style="font-size:12px">🔗 共享主体蒙版引用联动（A23）</strong>
        <button class="btn-icon" style="width:20px;height:20px" id="dep-close">×</button>
      </div>
      <div style="font-size:11px;color:var(--fg-2)">源蒙版 <span class="mono">ref_id: matte_coser_v2</span> 正同时驱动以下 ${members.length} 个下游分支，修一缕发丝全部同步更新：</div>
      <div style="display:flex;flex-direction:column;gap:4px">
        ${members.map((m) => `<div class="seg-item-row"><span>${m.name}</span><span class="micro-badge">实时联动</span></div>`).join('')}
      </div>
      <div style="display:flex;gap:6px;justify-content:flex-end;margin-top:4px">
        <button class="btn btn-surface" style="height:24px" id="dep-jump">跳至源蒙版</button>
      </div>
    `;
    pop.querySelector('#dep-close').addEventListener('click', () => {
      state.linkedHighlightGroup = null;
      closePortalMenus();
      renderLayers();
    });
    pop.querySelector('#dep-jump').addEventListener('click', () => {
      state.selectedLayerId = 'layer-plate';
      state.linkedHighlightGroup = null;
      closePortalMenus();
      showToast('已定位至源蒙版层：暗顶长枪场照原片');
      renderAll();
    });
    el.portalRoot.appendChild(pop);
    const pRect = pop.getBoundingClientRect();
    pop.style.left = `${Math.max(12, rect.left - pRect.width - 12)}px`;
    pop.style.top = `${Math.min(window.innerHeight - pRect.height - 12, Math.max(48, rect.top - 20))}px`;
  }

  /* ------------------------------------------------------------------------
     渲染共享创作助手面板（与直操同源）
     ------------------------------------------------------------------------ */
  function renderAgentPanel() {
    el.agentFeed.innerHTML = '';
    state.agentMessages.forEach((m) => {
      const card = document.createElement('div');
      card.className = `agent-card${m.active ? ' active' : ''}`;
      card.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center">
          <strong>${m.title}</strong>
          ${m.active ? '<span class="micro-badge run">运行中</span>' : ''}
        </div>
        <div style="color:var(--fg-2);line-height:1.5">${m.body}</div>
      `;
      if (m.actions && m.actions.length) {
        const list = document.createElement('div');
        list.className = 'agent-quick-list';
        m.actions.forEach((a) => {
          const b = document.createElement('button');
          b.className = 'btn btn-surface';
          b.style.height = '24px';
          b.textContent = a.label;
          b.addEventListener('click', () => runAgentCommand(a.cmd));
          list.appendChild(b);
        });
        card.appendChild(list);
      }
      el.agentFeed.appendChild(card);
    });
  }

  function runAgentCommand(cmd) {
    if (cmd === 'run-queue') {
      startRunningHubQueue();
    } else if (cmd === 'demo-safety') {
      applyScenario('safety');
    } else if (cmd === 'undo-agent') {
      const prop = state.layers.find((l) => l.id === 'layer-ai-prop');
      if (prop) prop.agentActive = false;
      showToast('已独立撤销助手本轮改动，保留你的全部手修笔触');
      renderAll();
    }
  }

  /* ------------------------------------------------------------------------
     RunningHub 串行流式队列（诚实并发=1，默认经济档 N=2）
     ------------------------------------------------------------------------ */
  function startRunningHubQueue() {
    if (state.protectionConflict) {
      showToast('命中 2 级保护裁决，无法发起生成');
      return;
    }
    stopQueueTimers();
    state.hudMode = 'queue';
    state.hudCollapsed = false;
    state.queue.running = true;
    state.queue.c1Ready = false;
    state.queue.c2Ready = false;
    state.queue.progress = 18;
    state.queue.baseRev = state.docRev;
    state.review.activeCandidate = 'orig';
    state.mask.showOverlay = false;

    const prop = state.layers.find((l) => l.id === 'layer-ai-prop');
    if (prop) prop.agentActive = true;
    renderAll();

    // 模拟 RunningHub 串行流式：1.1s 首张就绪立刻可看可刷，2.6s 第二张到达
    state.queue.timer1 = setTimeout(() => {
      state.queue.c1Ready = true;
      state.queue.progress = 55;
      state.review.activeCandidate = 'c1';
      showToast('候选 1 已就绪（可在选区原地预览或拉 A/B 卷帘，候选 2 串行排队中）');
      renderAll();
    }, 1100);

    state.queue.timer2 = setTimeout(() => {
      state.queue.c2Ready = true;
      state.queue.running = false;
      state.queue.progress = 100;
      if (prop) prop.agentActive = false;
      if (state.docRev > state.queue.baseRev) {
        state.lateBanner = { baseRev: `r${state.queue.baseRev}` };
        state.hudMode = 'compose';
      } else {
        state.hudMode = 'review';
      }
      renderAll();
    }, 2600);
  }

  function stopRunningHubQueue() {
    stopQueueTimers();
    state.queue.running = false;
    const prop = state.layers.find((l) => l.id === 'layer-ai-prop');
    if (prop) prop.agentActive = false;
    if (state.queue.c1Ready) {
      state.hudMode = 'review';
      showToast('已停止剩余排队任务，保留已就绪的候选 1');
    } else {
      state.hudMode = 'compose';
      showToast('已取消队列任务，原片与手修保持完整');
    }
    renderAll();
  }

  function stopQueueTimers() {
    clearTimeout(state.queue.timer1);
    clearTimeout(state.queue.timer2);
  }

  function simulatePasteReference() {
    if (state.references.length >= 6) {
      showToast('参考托盘已达 M0-A 建议上限（6 张）');
      return;
    }
    const idx = state.references.length + 1;
    state.references.push({
      id: `ref-${Date.now()}`,
      name: `剪贴板粗框截图_${idx}.png`,
      color: '#344156',
      accent: '#78b4e8',
      intent: 'extract',
      role: '主体',
      strength: '优先',
      target: '当前选区',
      cropScope: '局部框选',
      egress: '已允许外发',
      conflict: false,
    });
    state.pasteUndoBanner = true;
    setTimeout(() => {
      state.pasteUndoBanner = false;
      renderViewportOverlays();
    }, 3400);
    renderAll();
  }

  function handleLight3DCommit() {
    const l3 = state.light3d;
    if (l3.channel === 'B') {
      const fg = state.layers.find((l) => l.id === 'layer-3d-fg');
      if (fg) {
        fg.visible = true;
        fg.shadowVisible = l3.shadowSplit;
        fg.meta = `36×24mm · ${l3.focalMm}mm · ${l3.dofEnabled ? `DOF f/${l3.fStop}` : 'DOF 关'} · ${l3.shadowSplit ? '影体分离' : '烘焙简易影'}`;
      }
      state.viewMode = '2d';
      state.selectedLayerId = 'layer-3d-fg';
      showToast('已通过通道 B 落入图像文档（附带随行通道包与真实世界相机元数据）');
      renderAll();
    } else {
      if (state.references.length < 6) {
        state.references.push({
          id: `ref-3d-${Date.now()}`,
          name: l3.channel === 'A-strict' ? '3D商品严保深度.png' : '3D粗模结构参考.png',
          color: '#465266',
          accent: '#c8d6ea',
          intent: 'geom-only',
          role: '结构',
          strength: l3.channel === 'A-strict' ? '必保' : '优先',
          target: '当前选区',
          cropScope: '整图',
          egress: '已允许外发',
          conflict: false,
        });
      }
      state.viewMode = '2d';
      state.hudMode = 'compose';
      state.hudCollapsed = false;
      showToast(l3.channel === 'A-strict' ? '已按「商业严保」送入参考托盘（锁商品结构与 Logo）' : '已将 3D 粗模与深度图送入参考托盘');
      renderAll();
    }
  }

  function cycleCandidate(dir) {
    const order = ['orig', 'c1', 'c2'];
    if (state.review.lineageLocked) order.push('comp');
    const idx = order.indexOf(state.review.activeCandidate);
    state.review.activeCandidate = order[(idx + dir + order.length) % order.length];
    renderAll();
  }

  function labelCand(id) {
    return id === 'c1' ? '候选 1' : id === 'c2' ? '候选 2' : id === 'comp' ? '拼装稿' : '原片';
  }

  /* ------------------------------------------------------------------------
     10 态完整交互矩阵一键切换（同时支持自然手操触发）
     ------------------------------------------------------------------------ */
  function applyScenario(id) {
    stopQueueTimers();
    state.scenario = id;
    state.emptyDoc = false;
    state.viewMode = '2d';
    state.protectionConflict = false;
    state.driftMode = false;
    state.driftOverlay = false;
    state.lateBanner = null;
    state.shiftBanner = false;
    state.bakedMoveWarn = false;
    state.hudCollapsed = false;
    state.wipe.enabled = false;
    state.diagnostic = 'rgb';
    state.activeSidecarPreview = null;
    state.review.compBrushActive = false;
    state.queue.running = false;
    const prop = state.layers.find((l) => l.id === 'layer-ai-prop');
    const sh = state.layers.find((l) => l.id === 'layer-est-shadow');
    if (prop) { prop.agentActive = false; prop.offsetX = 0; prop.offsetY = 0; }
    if (sh) { sh.shifted = false; sh.visible = true; }

    document.querySelectorAll('.proto-chip').forEach((c) => {
      c.setAttribute('aria-pressed', String(c.dataset.scenario === id));
    });

    if (id === 'normal') {
      state.hudMode = 'compose';
      state.mask.showOverlay = true;
      state.activeTool = 'lasso';
    } else if (id === 'empty') {
      state.emptyDoc = true;
      state.hudMode = 'compose';
    } else if (id === 'queue') {
      state.hudMode = 'queue';
      state.queue.running = true;
      state.queue.c1Ready = true;
      state.queue.c2Ready = false;
      state.queue.progress = 56;
      state.review.activeCandidate = 'c1';
      state.mask.showOverlay = false;
      if (prop) prop.agentActive = true;
    } else if (id === 'review') {
      state.hudMode = 'review';
      state.queue.c1Ready = true;
      state.queue.c2Ready = true;
      state.review.activeCandidate = 'comp';
      state.review.compBrushActive = true;
      state.review.compSource = 'c1';
      state.review.lineageLocked = true;
      state.review.usedSources = new Set(['c1', 'c2']);
      state.wipe.enabled = true;
      state.wipe.ratio = 0.56;
      state.mask.showOverlay = false;
      // 预涂一笔示例拼装，创作者仍可继续自由涂抹
      R.paintCompMask(554, 378, 42, 'c1', 'body');
    } else if (id === 'protection') {
      state.hudMode = 'compose';
      state.mask.showOverlay = true;
      state.protectionConflict = true;
    } else if (id === 'safety') {
      state.hudMode = 'safety';
      state.mask.showOverlay = false;
    } else if (id === 'late') {
      state.hudMode = 'compose';
      state.mask.showOverlay = false;
      state.docRev = 15;
      state.manualPaintStrokes = [
        { points: [{ x: 185, y: 220 }, { x: 218, y: 205 }, { x: 248, y: 214 }], width: 5, color: '#f3d49b' },
      ];
      state.lateBanner = { baseRev: 'r12' };
    } else if (id === 'drift') {
      state.hudMode = 'review';
      state.queue.c1Ready = true;
      state.queue.c2Ready = true;
      state.review.activeCandidate = 'c2';
      state.driftMode = true;
      state.driftOverlay = true;
      state.mask.showOverlay = false;
    } else if (id === 'shift') {
      state.hudMode = 'compose';
      state.mask.showOverlay = false;
      state.activeTool = 'move';
      state.selectedLayerId = 'layer-ai-prop';
      if (prop) { prop.offsetX = -34; prop.offsetY = -12; }
      if (sh) sh.shifted = true;
      state.shiftBanner = true;
    } else if (id === 'light3d') {
      state.viewMode = '3d';
      state.light3d.channel = 'B';
      state.light3d.showPlate = true;
      state.light3d.dofEnabled = true;
    }

    renderAll();
  }

  /* ------------------------------------------------------------------------
     画布真实交互（绘制多段轨迹 / Holdout 切边 / Comping Brush / 移动 V / 3D 拖拽 / 放大镜）
     ------------------------------------------------------------------------ */
  let pointerState = null;

  function canvasPoint(e) {
    const rect = el.canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * R.W,
      y: ((e.clientY - rect.top) / rect.height) * R.H,
    };
  }

  el.canvas.addEventListener('pointerdown', (e) => {
    if (state.emptyDoc) return;
    const pt = canvasPoint(e);
    el.canvas.setPointerCapture(e.pointerId);

    if (state.viewMode === '3d') {
      pointerState = { kind: 'drag-3d', startX: pt.x, startY: pt.y, origX: state.light3d.propX, origY: state.light3d.propY };
      return;
    }

    if (state.hudMode === 'safety') {
      const r = state.safetyCropRect;
      if (pt.x >= r.x && pt.x <= r.x + r.w && pt.y >= r.y && pt.y <= r.y + r.h) {
        pointerState = { kind: 'drag-safety', startX: pt.x, startY: pt.y, origX: r.x, origY: r.y };
        return;
      }
    }

    if (state.hudMode === 'review' && state.review.compBrushActive && !state.driftMode) {
      pointerState = { kind: 'comp-brush' };
      state.review.activeCandidate = 'comp';
      state.review.usedSources.add(state.review.compSource);
      if (state.review.usedSources.size >= 2) state.review.lineageLocked = true;
      R.paintCompMask(pt.x, pt.y, state.review.brushRadius, state.review.compSource, state.review.compScope);
      renderAll();
      return;
    }

    if (state.activeTool === 'move') {
      const sel = state.layers.find((l) => l.id === state.selectedLayerId);
      if (sel && sel.backfill === 'baked') {
        state.bakedMoveWarn = true;
        renderViewportOverlays();
        return;
      }
      if (sel && sel.id === 'layer-ai-prop') {
        pointerState = { kind: 'move-prop', startX: pt.x, startY: pt.y, origX: sel.offsetX, origY: sel.offsetY };
        return;
      }
    }

    if (state.activeTool === 'brush') {
      const stroke = { points: [pt], width: 5, color: '#f3d49b' };
      state.manualPaintStrokes.push(stroke);
      state.docRev += 1;
      pointerState = { kind: 'manual-paint', stroke };
      renderCanvas();
      el.saveText.textContent = `r${state.docRev} · 已保存`;
      return;
    }

    // 默认在 2D 合成态：绘制多段双层蒙版（核心区 / 融合外环 / Holdout 前景切边）
    if (state.mask.subTool === 'core') {
      const seg = { id: `seg-${Date.now()}`, name: `段 ${state.mask.segments.length + 1} · 手绘轨迹`, visible: true, width: 52, points: [pt] };
      state.mask.segments.push(seg);
      state.mask.showOverlay = true;
      pointerState = { kind: 'mask-stroke', stroke: seg };
    } else if (state.mask.subTool === 'ring') {
      const st = { points: [pt], width: 34 };
      state.mask.ringStrokes.push(st);
      state.mask.showOverlay = true;
      pointerState = { kind: 'mask-stroke', stroke: st };
    } else {
      const st = { points: [pt], width: 22 };
      state.mask.holdoutStrokes.push(st);
      state.mask.showOverlay = true;
      pointerState = { kind: 'mask-stroke', stroke: st };
    }
  });

  el.canvas.addEventListener('pointermove', (e) => {
    const pt = canvasPoint(e);
    el.statusCursor.textContent = `X ${Math.round(pt.x)} · Y ${Math.round(pt.y)}`;

    if (state.loupe.enabled && !state.emptyDoc) {
      const rect = el.canvasFrame.getBoundingClientRect();
      el.loupe.hidden = false;
      el.loupe.style.left = `${Math.min(rect.width - 182, Math.max(6, e.clientX - rect.left + 16))}px`;
      el.loupe.style.top = `${Math.min(rect.height - 182, Math.max(6, e.clientY - rect.top - 88))}px`;
      R.drawLoupe(el.canvas, el.loupeCanvas, pt.x, pt.y);
    }

    if (!pointerState) return;
    if (pointerState.kind === 'drag-3d') {
      state.light3d.propX = Math.max(40, Math.min(R.W - 40, pointerState.origX + (pt.x - pointerState.startX)));
      state.light3d.propY = Math.max(80, Math.min(R.H - 60, pointerState.origY + (pt.y - pointerState.startY)));
      renderCanvas();
    } else if (pointerState.kind === 'drag-safety') {
      state.safetyCropRect.x = Math.max(10, Math.min(R.W - state.safetyCropRect.w - 10, pointerState.origX + (pt.x - pointerState.startX)));
      state.safetyCropRect.y = Math.max(28, Math.min(R.H - state.safetyCropRect.h - 10, pointerState.origY + (pt.y - pointerState.startY)));
      renderCanvas();
    } else if (pointerState.kind === 'comp-brush') {
      R.paintCompMask(pt.x, pt.y, state.review.brushRadius, state.review.compSource, state.review.compScope);
      renderCanvas();
    } else if (pointerState.kind === 'move-prop') {
      const prop = state.layers.find((l) => l.id === 'layer-ai-prop');
      const sh = state.layers.find((l) => l.id === 'layer-est-shadow');
      if (prop) {
        prop.offsetX = Math.round(pointerState.origX + (pt.x - pointerState.startX));
        prop.offsetY = Math.round(pointerState.origY + (pt.y - pointerState.startY));
        if (Math.hypot(prop.offsetX, prop.offsetY) > 6 && sh) {
          sh.shifted = true;
          state.shiftBanner = true;
        }
        renderAll();
      }
    } else if (pointerState.kind === 'manual-paint') {
      pointerState.stroke.points.push(pt);
      renderCanvas();
    } else if (pointerState.kind === 'mask-stroke') {
      pointerState.stroke.points.push(pt);
      // 检查是否侵入眼妆硬锁保护区
      const r = R.EYE_PROTECT_RECT;
      if (state.mask.subTool !== 'holdout' && pt.x > r.x && pt.x < r.x + r.w && pt.y > r.y && pt.y < r.y + r.h) {
        state.protectionConflict = true;
      }
      R.rebuildDualMask(state);
      renderCanvas();
    }
  });

  el.canvas.addEventListener('pointerup', () => {
    if (pointerState) {
      pointerState = null;
      renderAll();
    }
  });

  el.canvas.addEventListener('pointerleave', () => {
    if (state.loupe.enabled) el.loupe.hidden = true;
  });

  // A/B 卷帘拖拽
  let draggingWipe = false;
  el.wipeDivider.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    draggingWipe = true;
    el.wipeDivider.setPointerCapture(e.pointerId);
  });
  el.wipeDivider.addEventListener('pointermove', (e) => {
    if (!draggingWipe) return;
    const rect = el.canvasFrame.getBoundingClientRect();
    state.wipe.ratio = Math.max(0.08, Math.min(0.92, (e.clientX - rect.left) / rect.width));
    syncWipeUI();
    renderCanvas();
  });
  el.wipeDivider.addEventListener('pointerup', () => { draggingWipe = false; });

  function syncWipeUI() {
    el.wipeDivider.hidden = !state.wipe.enabled || state.emptyDoc || state.viewMode === '3d';
    el.wipeDivider.style.left = `${(state.wipe.ratio * 100).toFixed(1)}%`;
    el.wipeLabelRight.textContent = labelCand(state.review.activeCandidate);
    document.getElementById('btn-wipe-toggle').setAttribute('aria-pressed', String(state.wipe.enabled));
  }

  /* ------------------------------------------------------------------------
     主渲染汇总
     ------------------------------------------------------------------------ */
  function renderCanvas() {
    el.canvasFrame.classList.toggle('mode-move', state.activeTool === 'move');
    el.canvasFrame.classList.toggle('mode-forbidden', state.driftMode && state.hudMode === 'review');
    if (state.viewMode === '3d') R.renderLight3D(el.canvas, state);
    else R.render2D(el.canvas, state);
  }

  function renderAll() {
    syncLayout();
    el.mode2d.setAttribute('aria-pressed', String(state.viewMode === '2d'));
    el.mode3d.setAttribute('aria-pressed', String(state.viewMode === '3d'));
    el.emptyCard.hidden = !state.emptyDoc;
    el.btnExport.disabled = state.emptyDoc;
    el.saveText.textContent = `r${state.docRev} · 已保存`;

    document.querySelectorAll('.diag-btn[data-diag]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.diag === state.diagnostic));
    });
    document.getElementById('btn-loupe-toggle').setAttribute('aria-pressed', String(state.loupe.enabled));
    if (!state.loupe.enabled) el.loupe.hidden = true;

    el.statusToolHint.textContent = state.viewMode === '3d'
      ? '轻度 3D 视口：拖动 3D 道具对准 2D 叠底，调浅景深后一键落图'
      : state.hudMode === 'review' && state.review.compBrushActive
        ? 'Comping Brush：在选区涂抹将取样候选局部非破坏刷入拼装稿'
        : state.activeTool === 'move'
          ? '移动工具 (V)：拖动「AI-1 独立前景」即可实时验证估计融合影移位失效重融'
          : '多段合成轨迹：拖画核心区/融合环，切 Holdout 擦除前景枪杆/手指';

    renderToolRail();
    renderOptionsBar();
    renderViewportOverlays();
    renderCompHud();
    renderProperties();
    renderLayers();
    renderAgentPanel();
    syncWipeUI();
    renderCanvas();
  }

  /* ------------------------------------------------------------------------
     顶栏、弹层与零冲突物理键 (e.code) 绑定
     ------------------------------------------------------------------------ */
  function bindStaticEvents() {
    // 10 态场景快切
    document.getElementById('proto-scenarios').addEventListener('click', (e) => {
      const btn = e.target.closest('.proto-chip');
      if (btn) applyScenario(btn.dataset.scenario);
    });

    // 1440 / 1280 / 1024 桌面宽度模拟
    document.querySelectorAll('.proto-width-btn').forEach((b) => {
      b.addEventListener('click', () => {
        state.widthMode = b.dataset.width;
        document.querySelectorAll('.proto-width-btn').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
        syncLayout();
      });
    });

    el.mode2d.addEventListener('click', () => { state.viewMode = '2d'; renderAll(); });
    el.mode3d.addEventListener('click', () => { state.viewMode = '3d'; renderAll(); });

    el.btnToggleAgent.addEventListener('click', () => {
      state.agentOpen = !state.agentOpen;
      if (state.agentOpen) state.lastOpenedPanel = 'agent';
      renderAll();
    });
    el.btnCollapsedDock.addEventListener('click', () => {
      state.dockOpen = true;
      state.lastOpenedPanel = 'dock';
      renderAll();
    });
    el.btnCollapsedAgent.addEventListener('click', () => {
      state.agentOpen = true;
      state.lastOpenedPanel = 'agent';
      renderAll();
    });

    // 诊断胶囊
    document.querySelectorAll('.diag-btn[data-diag]').forEach((b) => {
      b.addEventListener('click', () => {
        const d = b.dataset.diag;
        state.diagnostic = (state.diagnostic === d && d !== 'rgb') ? 'rgb' : d;
        renderAll();
      });
    });
    document.getElementById('btn-wipe-toggle').addEventListener('click', () => {
      state.wipe.enabled = !state.wipe.enabled;
      renderAll();
    });
    document.getElementById('btn-loupe-toggle').addEventListener('click', () => {
      state.loupe.enabled = !state.loupe.enabled;
      renderAll();
    });

    // 起盘模板弹层 & 空态模板网格
    const applyPreset = (p) => {
      closePortalMenus();
      state.emptyDoc = false;
      state.templateHint = p.name;
      if (p.action === 'light3d-a') { state.viewMode = '3d'; state.light3d.channel = 'A-ref'; }
      else if (p.action === 'light3d-b') { state.viewMode = '3d'; state.light3d.channel = 'B'; state.light3d.dofEnabled = true; }
      else if (p.action === 'review') { applyScenario('review'); state.templateHint = p.name; return; }
      else if (p.action === 'fx') { state.viewMode = '2d'; state.selectedLayerId = 'layer-fx'; }
      else { state.viewMode = '2d'; state.hudMode = 'compose'; state.mask.showOverlay = true; }
      showToast(`已非破坏追加轻量模板「${p.name}」（不覆盖既有图层与手修）`);
      renderAll();
    };

    STARTER_PRESETS.forEach((p) => {
      const chip = document.createElement('button');
      chip.className = 'preset-chip';
      chip.innerHTML = `<strong>${p.name}</strong><span>${p.desc}</span>`;
      chip.addEventListener('click', () => applyPreset(p));
      el.emptyPresetGrid.appendChild(chip);
    });

    document.getElementById('empty-load-photo').addEventListener('click', () => { state.emptyDoc = false; renderAll(); });
    document.getElementById('empty-new-layer').addEventListener('click', () => { state.emptyDoc = false; showToast('已新建空白透明图层'); renderAll(); });
    document.getElementById('empty-ask-agent').addEventListener('click', () => { state.emptyDoc = false; state.agentOpen = true; showToast('已唤起右侧共享助手起草底图'); renderAll(); });

    document.getElementById('btn-presets').addEventListener('click', (e) => {
      e.stopPropagation();
      closePortalMenus();
      const rect = e.currentTarget.getBoundingClientRect();
      const pop = document.createElement('div');
      pop.className = 'popover-card';
      pop.innerHTML = `<div style="font-size:11.5px;color:var(--fg-2)">官方轻量引导起盘模板（仅追加标准图层组，不覆盖既有手修）</div>`;
      STARTER_PRESETS.forEach((p) => {
        const b = document.createElement('button');
        b.className = 'preset-chip';
        b.innerHTML = `<strong>${p.name}</strong><span>${p.desc}</span>`;
        b.addEventListener('click', () => applyPreset(p));
        pop.appendChild(b);
      });
      el.portalRoot.appendChild(pop);
      pop.style.top = `${rect.bottom + 6}px`;
      pop.style.left = `${Math.max(12, rect.left - 40)}px`;
      document.addEventListener('click', closePortalMenus, { once: true });
    });

    // 快捷键速查弹层
    document.getElementById('btn-shortcuts').addEventListener('click', (e) => {
      e.stopPropagation();
      closePortalMenus();
      const pop = document.createElement('div');
      pop.className = 'popover-card';
      pop.style.width = '360px';
      pop.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center">
          <strong>零冲突物理键速查（避让编辑单键与 R/F/G/B/K）</strong>
          <button class="btn-icon" style="width:20px;height:20px" id="sc-close">×</button>
        </div>
        <div class="seg-item-row"><span>单通道 R / G / B / A / RGB</span><kbd>⌥⇧R / G / B / A / C</kbd></div>
        <div class="seg-item-row"><span>红罩 / A-B 卷帘 / 100% 放大镜</span><kbd>⌥⇧M / W / L</kbd></div>
        <div class="seg-item-row"><span>多段合成轨迹循环</span><kbd>⇧L</kbd></div>
        <div class="seg-item-row"><span>叠色预览 / Holdout / 三子刷</span><kbd>⌥⇧V / H / 1..3</kbd></div>
        <div class="seg-item-row"><span>Comping Brush / 主体↔融合 / 翻页</span><kbd>⌥⇧P / F · , / .</kbd></div>
        <div class="seg-item-row"><span>2D 合成 ↔ 轻度 3D / 2D 叠底</span><kbd>⌥⇧D / O</kbd></div>
      `;
      pop.querySelector('#sc-close').addEventListener('click', closePortalMenus);
      el.portalRoot.appendChild(pop);
      pop.style.top = '82px';
      pop.style.right = '18px';
      document.addEventListener('click', closePortalMenus, { once: true });
    });

    document.getElementById('btn-export').addEventListener('click', () => {
      showToast('M0-A 轻交付：已导出平面成片回画布，并保留平台原生可返工工程（8K PSD/PSB 归 M0-B 包 5）');
    });

    document.getElementById('agent-send').addEventListener('click', () => {
      const text = el.agentInput.value.trim();
      if (!text) return;
      el.agentInput.value = '';
      state.agentMessages.unshift({
        role: 'agent',
        title: `已受理指令（遵循 5 级保护与经济档 N=${state.batchN}）`,
        body: `「${text}」——已复用当前选区与参考托盘，准备发起 RunningHub 串行生成；完成后可逐项撤销，不覆盖你的手修。`,
        active: true,
        actions: [
          { label: '立即执行生成', cmd: 'run-queue' },
          { label: '撤销助手改动', cmd: 'undo-agent' },
        ],
      });
      renderAgentPanel();
    });

    // 全局零冲突物理键 (e.code) 分发
    window.addEventListener('keydown', (e) => {
      const tag = e.target && e.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || e.isComposing) return;

      if (e.code === 'Escape') {
        closePortalMenus();
        state.diagnostic = 'rgb';
        state.loupe.enabled = false;
        state.openRefPopoverId = null;
        renderAll();
        return;
      }

      // Cmd/Ctrl+V 剪贴板粘贴双目标路由
      if ((e.metaKey || e.ctrlKey) && e.code === 'KeyV') {
        e.preventDefault();
        if (!state.hudCollapsed && state.viewMode === '2d') simulatePasteReference();
        else showToast('浮条已收起：按常规置入新像素图层');
        return;
      }

      // Shift+L 多段合成轨迹工具组循环
      if (e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && e.code === 'KeyL') {
        state.activeTool = 'lasso';
        state.lassoSub = state.lassoSub === 'multi-track' ? 'free-lasso' : 'multi-track';
        showToast(state.lassoSub === 'multi-track' ? '工具组切换：多段合成轨迹' : '工具组切换：自由套索');
        renderAll();
        return;
      }

      // 全局零冲突 Alt+Shift+<e.code>
      if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey) {
        const mapDiag = { KeyR: 'r', KeyG: 'g', KeyB: 'b', KeyA: 'a', KeyM: 'ruby', KeyC: 'rgb' };
        if (mapDiag[e.code]) {
          e.preventDefault();
          const target = mapDiag[e.code];
          state.diagnostic = (state.diagnostic === target && target !== 'rgb') ? 'rgb' : target;
          renderAll();
          return;
        }
        if (e.code === 'KeyW') { e.preventDefault(); state.wipe.enabled = !state.wipe.enabled; renderAll(); return; }
        if (e.code === 'KeyL') { e.preventDefault(); state.loupe.enabled = !state.loupe.enabled; renderAll(); return; }
        if (e.code === 'KeyV') { e.preventDefault(); state.mask.showOverlay = !state.mask.showOverlay; renderAll(); return; }
        if (e.code === 'KeyH') { e.preventDefault(); state.mask.subTool = state.mask.subTool === 'holdout' ? 'core' : 'holdout'; renderAll(); return; }
        if (e.code === 'Digit1') { e.preventDefault(); state.mask.subTool = 'core'; renderAll(); return; }
        if (e.code === 'Digit2') { e.preventDefault(); state.mask.subTool = 'ring'; renderAll(); return; }
        if (e.code === 'Digit3') { e.preventDefault(); state.mask.subTool = 'holdout'; renderAll(); return; }
        if (e.code === 'KeyP' && state.hudMode === 'review' && !state.driftMode) {
          e.preventDefault();
          state.review.compBrushActive = !state.review.compBrushActive;
          if (state.review.compBrushActive) state.review.activeCandidate = 'comp';
          renderAll();
          return;
        }
        if (e.code === 'KeyF' && state.review.compBrushActive) {
          e.preventDefault();
          state.review.compScope = state.review.compScope === 'body' ? 'full' : 'body';
          renderAll();
          return;
        }
        if (e.code === 'KeyD') { e.preventDefault(); state.viewMode = state.viewMode === '2d' ? '3d' : '2d'; renderAll(); return; }
        if (e.code === 'KeyO' && state.viewMode === '3d') { e.preventDefault(); state.light3d.showPlate = !state.light3d.showPlate; renderAll(); return; }
      }

      // 候选审核态 , / . 翻页
      if (!e.altKey && !e.ctrlKey && !e.metaKey && state.viewMode === '2d' && state.hudMode === 'review') {
        if (e.code === 'Comma') { cycleCandidate(-1); return; }
        if (e.code === 'Period') { cycleCandidate(1); return; }
      }

      // 既有单键：V 移动 / L 套索 / B 画笔 / [ ] 调 Comping Brush 笔尖
      if (!e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        if (e.code === 'KeyV') { state.activeTool = 'move'; renderAll(); }
        else if (e.code === 'KeyL') { state.activeTool = 'lasso'; renderAll(); }
        else if (e.code === 'KeyB') { state.activeTool = 'brush'; renderAll(); }
        else if (e.code === 'BracketLeft') { state.review.brushRadius = Math.max(10, state.review.brushRadius - 4); renderOptionsBar(); }
        else if (e.code === 'BracketRight') { state.review.brushRadius = Math.min(64, state.review.brushRadius + 4); renderOptionsBar(); }
      }
    });

    window.addEventListener('resize', syncLayout);
  }

  /* ------------------------------------------------------------------------
     初始化启动
     ------------------------------------------------------------------------ */
  R.buildBasePlates();
  R.rebuildDualMask(state);
  bindStaticEvents();
  renderAll();
})();
