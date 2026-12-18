/* ==========================================================================
   Eurika Refined Interactive Prototype Engine
   - Preserves production React UX logic (Home, Projects, Assets, Canvas, CRM, Account)
   - Infuses Kettu motion & micro-interaction craft (gliding hover fill, asymmetric
     segmented thumb, atomic View Transition theme switch, FLIP lightbox, magnetic ports,
     stacked floor-avoiding toasts, window-blur pause hygiene).
   ========================================================================== */
(() => {
  'use strict';

  const $ = (s, ctx = document) => ctx.querySelector(s);
  const all = (s, ctx = document) => Array.from(ctx.querySelectorAll(s));
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const root = document.documentElement;
  const body = document.body;

  /* ---------- Inline Lucide SVG Helpers ---------- */
  const SVG = {
    star: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"/></svg>',
    heart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>',
    zoom: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6"/><path d="m21 3-7 7"/><path d="m3 21 7-7"/><path d="M9 21H3v-6"/></svg>',
    ellipsis: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>',
    x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="pop-check" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
    chevDown: '<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>',
    arrowUpLeft: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17V7h10"/><path d="M17 17 7 7"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="M12 5v14"/></svg>',
    folder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>',
    layers: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z"/><path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12"/><path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17"/></svg>',
    inbox: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>',
    clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 6v6h4"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 11v6"/><path d="M14 11v6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>',
    blend: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="9" r="7"/><circle cx="15" cy="15" r="7"/></svg>',
    box: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg>',
    image: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>',
    type: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v16"/><path d="M4 7V5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v2"/><path d="M9 20h6"/></svg>',
    film: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M7 3v18"/><path d="M3 7.5h4"/><path d="M3 12h18"/><path d="M3 16.5h4"/><path d="M17 3v18"/><path d="M17 7.5h4"/><path d="M17 16.5h4"/></svg>',
    pencil: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/></svg>',
    library: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m16 6 4 14"/><path d="M12 6v14"/><path d="M8 8v12"/><path d="M4 4v16"/></svg>',
    download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/></svg>',
    sliders: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="21" x2="14" y1="4" y2="4"/><line x1="10" x2="3" y1="4" y2="4"/><line x1="21" x2="12" y1="12" y2="12"/><line x1="8" x2="3" y1="12" y2="12"/><line x1="21" x2="16" y1="20" y2="20"/><line x1="12" x2="3" y1="20" y2="20"/><line x1="14" x2="14" y1="2" y2="6"/><line x1="8" x2="8" y1="10" y2="14"/><line x1="16" x2="16" y1="18" y2="22"/></svg>',
    wand: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 4V2"/><path d="M15 16v-2"/><path d="M8 9h2"/><path d="M20 9h2"/><path d="M17.8 11.8 19 13"/><path d="M15 9h.01"/><path d="M17.8 6.2 19 5"/><path d="m3 21 9-9"/><path d="M12.2 6.2 11 5"/></svg>',
    copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>',
    panelRightClose: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M15 3v18"/><path d="m8 9 3 3-3 3"/></svg>',
    globe: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/></svg>',
    play: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>',
    contact: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 18a2 2 0 0 0-2-2H9a2 2 0 0 0-2 2"/><rect width="18" height="18" x="3" y="4" rx="2"/><circle cx="12" cy="10" r="2"/><line x1="8" x2="8" y1="2" y2="4"/><line x1="16" x2="16" y1="2" y2="4"/></svg>',
    audioLines: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 10v3"/><path d="M6 6v11"/><path d="M10 3v18"/><path d="M14 8v7"/><path d="M18 5v13"/><path d="M22 10v3"/></svg>',
    maximize: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6"/><path d="m21 3-7 7"/><path d="m3 21 7-7"/><path d="M9 21H3v-6"/></svg>',
    minimize: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 14h6v6"/><path d="m10 14-7 7"/><path d="M20 10h-6V4"/><path d="m14 10 7-7"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>'
  };

  /* ---------- Application State ---------- */
  const state = {
    signed: false,
    persona: 'returning', // 'returning' | 'new'
    registrationOpen: true,
    egressGranted: false,
    egressLibraryAccess: true,
    app: 'creative', // 'creative' | 'crm'
    view: 'home',    // 'home' | 'projects' | 'assets' | 'agents' | 'account' | 'crm'
    crmSection: 'dashboard',
    accountSourceApp: 'creative',
    prevFold: false,
    sampleSet: 0,
    draftRefs: [],
    selectedSkill: '',
    selectedModel: '识图模型',
    reasoningEffort: '中',
    projTab: 'active',
    projSort: 'edited_desc',
    assetView: 'all', // 'all' | 'unclassified' | 'favorites' | 'recent' | 'trash' | 'builtin-mat' | 'builtin-model' | 'g:...'
    assetKind: 'all',
    assetSort: 'recent',
    trashRetention: '30',
    assetLayout: 'masonry',
    assetFilters: { color: '', colorHex: '', shape: '', rating: '', tags: [], tagMode: 'any' },
    selectedAssetIds: new Set([4]),
    lastAssetAnchor: 4,
    inspectorOpen: true,
    // Canvas state
    canvasOpen: false,
    preCanvasView: 'projects',
    currentProjId: 0,
    canvasSelectedIds: new Set(['n1']),
    selectedWireId: null,
    handMode: false,
    tempHand: false,
    minimapOn: false,
    drawerOpen: false,
    drawerTab: 'outline',
    drawerWide: false,
    drawerQuery: { view: 'all', kind: 'all', q: '', sort: 'recent', color: '', colorHex: '', shape: '', rating: '', tags: [], tagMode: 'any' },
    drawerSelectedIds: new Set(),
    drawerAnchor: null,
    outlineQuery: '',
    outlineTypes: new Set(),
    outlineRenamingId: null,
    agentOpen: false,
    agentTokensUsed: 18400,
    agentTokensLimit: 128000,
    npMode: 'prompt', // 'prompt' | 'versions'
    zoom: 1,
    dx: 0,
    dy: 0,
    saveTimer: null
  };

  /* ---------- Seeded Authentic Data ---------- */
  const WORKS = [
    { name: '风吹麦浪', type: '动态人像', src: 'media/still7.jpg', prompt: '在风吹过的草地上拍一组人像。让宽大的白衬衫先动起来，人物回头时再对焦。帮我安排三个机位。' },
    { name: '漂浮', type: '产品摄影', src: 'media/still8.jpg', prompt: '在泳池里拍一瓶琥珀色香水，想保留阳光穿过水面时的折射。帮我设计布光和入水瞬间的构图。' },
    { name: '午后放映', type: '影像分镜', src: 'media/still9.jpg', prompt: '两个人骑车穿过树影和浅黄的墙面。请用四个连续镜头表现一个夏日午后，不加对白。' },
    { name: '柔软的引力', type: '时装大片', src: 'media/still10.jpg', prompt: '用透明浅蓝褶纱包住模特侧脸，在屋顶自然光下拍一组时装照。想让衣料像雕塑，帮我整理拍摄方向。' },
    { name: '海风来信', type: '动态人像', src: 'media/still11.jpg', prompt: '请帮我安排一组海边的逆风人像。白衬衫被吹起时，让人物跑出画面，最后只剩下海。' },
    { name: '浮光', type: '产品摄影', src: 'media/still12.jpg', prompt: '从水下仰拍一瓶刚落入泳池的香水，想看到气泡和玻璃表面的折射。请帮我梳理拍摄要点。' },
    { name: '夏日过场', type: '影像分镜', src: 'media/still13.jpg', prompt: '跟拍一位穿红色骑行服的人穿过林间弯道。请给我一组有速度变化的镜头，保留树影的拖动感。' },
    { name: '花的侧面', type: '创意静物', src: 'media/still14.jpg', prompt: '用暖色柔光拍一朵马蹄莲，只拍花瓣弯折的部分。试试三个特写构图，让它看起来像半透明的雕塑。' }
  ];

  const SKILLS = [
    { slug: 'reference-direction', label: '参考整理与创作方向', sub: '归纳参考图光线、构图与色温，输出可执行方向' },
    { slug: 'shot-breakdown', label: '分镜与机位拆解', sub: '把想法拆成 4–6 个景别连续的拍摄镜头' },
    { slug: 'lighting-recipe', label: '棚拍与自然光布光方案', sub: '结合主光、轮廓光与柔光媒介给出布光图说明' }
  ];

  const MODELS = [
    { name: '识图模型', sub: '默认理解参考图光线与构图', reasoning: true },
    { name: '自动选择', sub: '按任务复杂度自动匹配模型', reasoning: true },
    { name: '快速草稿模型', sub: '低延迟构思与文字整理', reasoning: false }
  ];

  // Production 12 darkroom color swatches (appearance.ts)
  const DARKROOM_SWATCHES = [
    { name: '暖橙', hex: '#d98a42', family: '暖色' },
    { name: '绯红', hex: '#c8574c', family: '暖色' },
    { name: '琥珀黄', hex: '#dfb958', family: '暖色' },
    { name: '草木绿', hex: '#779855', family: '冷色' },
    { name: '青蓝', hex: '#549eb0', family: '冷色' },
    { name: '海蓝', hex: '#5c7fa8', family: '冷色' },
    { name: '灰紫', hex: '#857aa3', family: '冷色' },
    { name: '浅粉', hex: '#d6a4aa', family: '暖色' },
    { name: '胡桃棕', hex: '#8c6a4a', family: '暖色' },
    { name: '纸白', hex: '#e6e8ea', family: '冷色' },
    { name: '中性灰', hex: '#888b92', family: '冷色' },
    { name: '炭黑', hex: '#2f3238', family: '冷色' }
  ];

  let groups = [
    { id: 'g-portrait', name: '人像' },
    { id: 'g-location', name: '场地' },
    { id: 'g-product', name: '产品' }
  ];

  const allTags = [
    { name: '海边', color: '#549eb0' },
    { name: '动作', color: '#779855' },
    { name: '时装', color: '#857aa3' },
    { name: '自然光', color: '#dfb958' },
    { name: '静物', color: '#d98a42' },
    { name: '棚拍', color: '#888b92' }
  ];

  const ASSET_KIND_LABEL = {
    image: '图片',
    character: '角色卡',
    hdri: 'HDRI',
    pose: '姿态',
    text: '文字',
    link: '链接',
    audio: '音频'
  };
  const isVisualAsset = a => ['image', 'character', 'hdri', 'pose', 'model', 'material'].includes(a.kind);
  // Production assetPlacement.ts: HDRI, pose, model, material are 3D-scene only.
  const isCanvasPlaceable = a => !['model', 'material', 'pose', 'hdri'].includes(a.kind) && !a.deleted;

  function audioBarsFor(id, count = 28) {
    let h = 2166136261 ^ (Number(id) * 2654435761);
    return Array.from({ length: count }, () => {
      h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0;
      return 0.22 + ((h % 1000) / 1000) * 0.78;
    });
  }

  function renderTileFaceHTML(a, square = false) {
    if (a.kind === 'character') {
      const viewsCount = a.views?.length || 1;
      const ratioStyle = square ? 'aspect-ratio:1' : 'aspect-ratio:0.86';
      return `<img alt="${esc(a.name)}" src="${a.src}" style="${ratioStyle}" draggable="false">` +
        `<span class="tile-kind-pill">${SVG.contact}<span>${!a.deleted && viewsCount > 1 ? `角色卡 · ${viewsCount}图` : '角色卡'}</span></span>`;
    }
    if (isVisualAsset(a)) {
      const ratioStyle = square ? 'aspect-ratio:1' : `aspect-ratio:${a.ratio || 1}`;
      const pill = a.kind === 'hdri'
        ? '<span class="tile-kind-pill">HDRI</span>'
        : a.kind === 'pose'
          ? '<span class="tile-kind-pill">姿态</span>'
          : '';
      return `<img alt="${esc(a.name)}" src="${a.src}" style="${ratioStyle}" draggable="false">${pill}`;
    }
    if (a.kind === 'audio') {
      const bars = audioBarsFor(a.id).map(v => `<i style="height:${Math.round(v * 100)}%"></i>`).join('');
      return `<div class="tile-face-card tile-face-audio">` +
        `<span class="audio-wave" aria-hidden="true">${bars}</span>` +
        `<span class="audio-row"><span class="audio-play-dot" aria-hidden="true">${SVG.play}</span><b>${esc(a.name)}</b><small>${esc(a.duration || '0:30')}</small></span>` +
        `</div>`;
    }
    if (a.kind === 'link') {
      return `<div class="tile-face-card tile-face-link">` +
        `<b>${esc(a.name)}</b>` +
        `<small>${SVG.globe}<span>${esc(a.domain || a.url || '')}</span></small>` +
        `</div>`;
    }
    return `<div class="tile-face-card tile-face-text">` +
      `<b>${esc(a.name)}</b>` +
      `<p>${esc(a.body || a.desc || '')}</p>` +
      `</div>`;
  }

  const assets = [
    { id: 0, name: '风吹麦浪', kind: 'image', src: 'media/still7.jpg', ratio: 1.38, w: 1264, h: 916, sizeBytes: '3.6 MB', shape: '横幅', tone: '冷色', swatch: '草木绿', stars: 5, tags: ['动作', '自然光'], group: 'g-portrait', fav: false, deleted: false, desc: '用侧逆光，等风吹起衣摆', palette: ['#c8d8b0', '#7e9a54', '#e8ede4', '#4e6338', '#9eb4c4'], order: 4, added: '昨天' },
    { id: 1, name: '漂浮', kind: 'image', src: 'media/still8.jpg', ratio: 0.95, w: 1080, h: 1136, sizeBytes: '2.9 MB', shape: '方形', tone: '暖色', swatch: '暖橙', stars: 4.5, tags: ['自然光'], group: 'g-product', fav: false, deleted: false, desc: '水面折射的琥珀光影', palette: ['#d48332', '#64a8b8', '#e6c592', '#2f6573', '#9fd0d6'], order: 1, added: '4 天前' },
    { id: 2, name: '午后放映', kind: 'image', src: 'media/still9.jpg', ratio: 1.40, w: 1264, h: 902, sizeBytes: '4.1 MB', shape: '横幅', tone: '暖色', swatch: '琥珀黄', stars: 3.5, tags: ['自然光'], group: 'g-location', fav: false, deleted: false, desc: '浅黄墙面与树影节奏', palette: ['#e3c89d', '#9e8462', '#52463a', '#c9b496', '#333b42'], order: 6, added: '2 天前' },
    { id: 3, name: '柔软的引力', kind: 'image', src: 'media/still10.jpg', ratio: 0.82, w: 980, h: 1196, sizeBytes: '3.2 MB', shape: '竖幅', tone: '冷色', swatch: '青蓝', stars: 5, tags: ['时装'], group: 'g-portrait', fav: true, deleted: false, desc: '透明浅蓝褶纱包裹侧脸', palette: ['#a9cfe0', '#d8c2b2', '#6a8a9c', '#e6eff2', '#53453f'], order: 9, added: '2 小时前' },
    { id: 4, name: '海风来信', kind: 'image', src: 'media/still11.jpg', ratio: 1.34, w: 1200, h: 896, sizeBytes: '3.4 MB', shape: '横幅', tone: '冷色', swatch: '海蓝', stars: 4, tags: ['海边'], group: 'g-portrait', fav: true, deleted: false, desc: '逆光下的白衬衫与远海', palette: ['#d6e3eb', '#7498ae', '#e9eae7', '#354b5c', '#a2b2b8'], order: 10, added: '1 小时前' },
    { id: 5, name: '浮光', kind: 'image', src: 'media/still12.jpg', ratio: 0.85, w: 960, h: 1128, sizeBytes: '2.7 MB', shape: '竖幅', tone: '冷色', swatch: '青蓝', stars: 3, tags: ['自然光'], group: 'g-product', fav: false, deleted: false, desc: '入水瞬间气泡与折射', palette: ['#c77f2b', '#4d9eb2', '#c8e4ea', '#255a68', '#8d5d2b'], order: 5, added: '3 天前' },
    { id: 6, name: '夏日过场', kind: 'image', src: 'media/still13.jpg', ratio: 1.25, w: 1200, h: 960, sizeBytes: '3.1 MB', shape: '横幅', tone: '冷色', swatch: '绯红', stars: 4, tags: ['动作'], group: '', fav: false, deleted: false, desc: '林间弯道跟拍拖影', palette: ['#7a9949', '#c9533f', '#42592c', '#b7c78f', '#2e3829'], order: 2, added: '5 天前' },
    { id: 7, name: '花的侧面', kind: 'image', src: 'media/still14.jpg', ratio: 1.05, w: 1080, h: 1028, sizeBytes: '2.8 MB', shape: '方形', tone: '暖色', swatch: '暖橙', stars: 5, tags: ['静物'], group: 'g-product', fav: true, deleted: false, desc: '半透明马蹄莲暖光特写', palette: ['#f0d8a8', '#e5a468', '#c68149', '#f6ecd3', '#9d6b3f'], order: 7, added: '昨天' },
    { id: 8, name: '棚拍柔光箱 HDRI', kind: 'hdri', src: 'media/builtin/studio_softbox_1.webp', ratio: 1.77, w: 4096, h: 2048, sizeBytes: '18.4 MB', shape: '横幅', tone: '冷色', swatch: '纸白', stars: 4, tags: ['棚拍'], group: 'g-location', fav: false, deleted: false, desc: '中性双柔光箱棚拍环境光（3D 场景可用）', palette: ['#e6e8ea', '#888b92', '#2f3238', '#c4c7ce', '#565a63'], order: 8, added: '昨天', extraSpecs: [['投影', '等距圆柱 32-bit EXR'], ['用途', '3D 场景环境光']] },
    { id: 9, name: '晨光草地 HDRI', kind: 'hdri', src: 'media/builtin/spruit_sunrise_1.webp', ratio: 1.77, w: 4096, h: 2048, sizeBytes: '21.2 MB', shape: '横幅', tone: '暖色', swatch: '琥珀黄', stars: 4.5, tags: ['自然光'], group: 'g-location', fav: false, deleted: false, desc: '低角度暖色日出环境全景图', palette: ['#e6c592', '#8aa3b8', '#68794d', '#d99a54', '#394638'], order: 3, added: '3 天前', extraSpecs: [['投影', '等距圆柱 32-bit EXR'], ['用途', '3D 场景环境光']] },
    { id: 10, name: '自然站姿参考', kind: 'pose', src: 'media/builtin/natural_stand_1.webp', ratio: 0.78, w: 1024, h: 1312, sizeBytes: '640 KB', shape: '竖幅', tone: '冷色', swatch: '中性灰', stars: 4, tags: ['动作'], group: 'g-portrait', fav: false, deleted: false, desc: '放松重心单侧偏移站姿骨架', palette: ['#888b92', '#505259', '#c4c6cc', '#2c2e33', '#9fa2aa'], order: 11, added: '35 分钟前', extraSpecs: [['骨架', '标准人形 · 54 骨骼'], ['用途', '3D 场景角色姿态']] },
    { id: 11, name: '回眸姿态参考', kind: 'pose', src: 'media/builtin/look_back_1.webp', ratio: 0.78, w: 1024, h: 1312, sizeBytes: '680 KB', shape: '竖幅', tone: '冷色', swatch: '中性灰', stars: 5, tags: ['动作'], group: 'g-portrait', fav: true, deleted: false, desc: '动态肩线扭转与回头视线姿态', palette: ['#888b92', '#4c4e56', '#d0d2d8', '#2a2c31', '#a6a9b2'], order: 12, added: '12 分钟前', extraSpecs: [['骨架', '标准人形 · 54 骨骼'], ['用途', '3D 场景角色姿态']] },
    {
      id: 12, name: '许知夏 · 晨风造型', kind: 'character', src: 'media/still10.jpg', ratio: 0.86, w: 1024, h: 1190, sizeBytes: '2.4 MB', shape: '竖幅', tone: '冷色', swatch: '青蓝', stars: 5, tags: ['时装', '自然光'], group: 'g-portrait', fav: true, deleted: false,
      identity: '原创 · 2026 春夏人像',
      appearance: '齐肩深棕微卷发，浅蓝半透明褶纱连衣裙，清冷自然妆容；侧逆光下发丝与衣摆轻扬，避免厚重妆面。',
      views: [
        { label: '正面 · 封面', src: 'media/still10.jpg', note: '棚内柔光基准面' },
        { label: '逆光外景', src: 'media/still11.jpg', note: '海岸白墙自然光' },
        { label: '动态跟拍', src: 'media/still7.jpg', note: '风中衣摆动态参考' }
      ],
      desc: '锁定客户外观与服装褶纱质感，用于跨机位角色一致性参考', palette: ['#a9cfe0', '#d8c2b2', '#6a8a9c', '#e6eff2', '#53453f'], order: 16, added: '30 分钟前'
    },
    {
      id: 13, name: '海边逆风提示词模板', kind: 'text', src: '', ratio: 1.5, w: 0, h: 0, sizeBytes: '1.2 KB', shape: '', tone: '', swatch: '', stars: 4, tags: ['海边', '自然光'], group: 'g-portrait', fav: false, deleted: false,
      body: '35mm 低机位广角，海岸浅灰白墙留白占画面三分之一；主体背向海风，浅蓝薄纱向画面右侧舒展，保留冷调高光与轻微胶片颗粒，避免高饱和夕阳滤镜。',
      desc: '常用于海边动态人像起稿，可直接拖入画布作为文字卡片', palette: [], order: 15, added: '2 小时前'
    },
    {
      id: 14, name: '自然光色温与柔光布衰减参考', kind: 'link', src: '', ratio: 1.6, w: 0, h: 0, sizeBytes: '外部链接', shape: '', tone: '', swatch: '', stars: 4.5, tags: ['自然光', '棚拍'], group: 'g-location', fav: false, deleted: false,
      url: 'https://lighting.eurika.studio/guides/natural-backlight-diffuser', domain: 'lighting.eurika.studio',
      desc: '户外逆光与 1/2 柔光布衰减对照表，适合外景开拍前速查', palette: [], order: 14, added: '昨天'
    },
    {
      id: 15, name: '海浪与风声环境采样', kind: 'audio', src: '', ratio: 1.8, w: 0, h: 0, sizeBytes: '7.6 MB', duration: '0:42', shape: '', tone: '', swatch: '', stars: 4, tags: ['海边'], group: 'g-location', fav: false, deleted: false,
      desc: '外景分镜剪辑与氛围配乐底噪参考，48kHz / 24-bit WAV', palette: [], order: 13, added: '3 天前', extraSpecs: [['采样率', '48 kHz · 24-bit WAV'], ['时长', '0:42']]
    }
  ];
  let nextAssetId = 16;

  const BUILTIN_MATERIALS = [
    { id: 'bm1', name: '拉丝铝板', src: 'media/builtin/brushed_aluminium_1.webp', meta: '金属 · 0.5m · CC0' },
    { id: 'bm2', name: '橡木饰面', src: 'media/builtin/oak_veneer_01_1.webp', meta: '木材 · 1.2m · CC0' },
    { id: 'bm3', name: '浅灰大理石', src: 'media/builtin/marble_01_1.webp', meta: '石材 · 1.0m · CC0' },
    { id: 'bm4', name: '复古棕皮革', src: 'media/builtin/brown_leather_1.webp', meta: '皮革 · 0.4m · CC0' },
    { id: 'bm5', name: '磨砂水泥地', src: 'media/builtin/concrete_floor_worn_001_1.webp', meta: '建筑 · 2.0m · CC0' },
    { id: 'bm6', name: '抛光黄铜', src: 'media/builtin/polished_brass_1.webp', meta: '金属 · 0.5m · CC0' }
  ];

  const BUILTIN_MODELS = [
    { id: 'bmod1', name: '女性标准素体（绑骨）', src: 'media/builtin/body_female_1.webp', meta: 'GLB · 168cm · 姿态兼容' },
    { id: 'bmod2', name: '男性标准素体（绑骨）', src: 'media/builtin/body_male_1.webp', meta: 'GLB · 178cm · 姿态兼容' }
  ];

  const projects = [
    { id: 0, name: '风的形状', arch: false, running: true, waiting: false, time: '刚刚编辑', thumb: 'media/still11.jpg', preset: 'wind' },
    { id: 1, name: '雪山婚纱 · 二稿', arch: false, running: false, waiting: true, time: '12 分钟前编辑', thumb: 'media/still10.jpg', preset: 'wedding' },
    { id: 2, name: '春季 Lookbook', arch: false, running: true, waiting: true, time: '1 小时前编辑', thumb: 'media/still7.jpg', preset: 'lookbook' },
    { id: 3, name: '毕业照 · 光影练习', arch: false, running: false, waiting: false, time: '昨天编辑', thumb: '', preset: 'blank' },
    { id: 4, name: '午后放映', arch: false, running: false, waiting: false, time: '3 天前编辑', thumb: 'media/still9.jpg', preset: 'gallery' },
    { id: 5, name: '漂浮 · 香氛静物', arch: false, running: false, waiting: false, time: '12月8日编辑', thumb: 'media/still8.jpg', preset: 'perfume' },
    { id: 6, name: '花的侧面', arch: false, running: false, waiting: false, time: '12月3日编辑', thumb: 'media/still14.jpg', preset: 'flower' },
    { id: 7, name: '冬日样片', arch: true, running: false, waiting: false, time: '11月7日编辑', thumb: 'media/still12.jpg', preset: 'gallery' }
  ];
  let nextProjId = 8;

  // Strict production state rule: wait > run > ''
  const projectState = p => (p.waiting ? 'wait' : p.running ? 'run' : '');

  /* ---------- Canvas Per-Project State Factory ---------- */
  const boardMap = new Map();
  let nextNodeUid = 100;

  function makeBoardPreset(proj) {
    const p = proj.preset;
    if (p === 'blank') {
      return { nodes: [], wires: [], undo: [], redo: [], chat: [] };
    }
    if (p === 'wind') {
      return {
        nodes: [
          { id: 'n0', kind: 'image', title: '场地', x: 180, y: 150, w: 236, h: 338, src: 'media/still1.jpg', prompt: '', model: '识图生图', ratio: '3:4', quality: '2K', versions: [{ id: 'v1', src: 'media/still1.jpg', label: '原图', primary: true }], previewVer: 'v1' },
          { id: 'n1', kind: 'image', title: '光影', x: 508, y: 174, w: 456, h: 258, src: 'media/still2.jpg', prompt: '保留 @场地 的海岸低角度冷调，让浅蓝褶纱随逆风扬起，主光留在侧逆轮廓。', model: '识图生图', ratio: '16:9', quality: '2K', versions: [{ id: 'v1', src: 'media/still2.jpg', label: 'v1 · 主版本', primary: true }, { id: 'v2', src: 'media/still11.jpg', label: 'v2 · 备选', primary: false }], previewVer: 'v1' },
          { id: 'n2', kind: 'image', title: '定调', x: 1054, y: 132, w: 232, h: 344, src: 'media/still3.jpg', prompt: '', model: '识图生图', ratio: '3:4', quality: '2K', versions: [{ id: 'v1', src: 'media/still3.jpg', label: '原图', primary: true }], previewVer: 'v1' },
          { id: 'n3', kind: 'text', title: '拍摄想法', x: 180, y: 562, w: 256, h: 146, text: '等风把薄纱吹起来，先拍全身，再切到逆光侧脸特写。' },
          { id: 'n4', kind: 'image', title: '剪影', x: 1054, y: 548, w: 178, h: 252, src: 'media/still4.jpg', prompt: '', model: '识图生图', ratio: '3:4', quality: '2K', versions: [{ id: 'v1', src: 'media/still4.jpg', label: '原图', primary: true }], previewVer: 'v1' }
        ],
        wires: [
          { id: 'w1', from: 'n0', to: 'n1' },
          { id: 'w2', from: 'n1', to: 'n2' }
        ],
        undo: [], redo: [],
        chat: [
          { role: 'user', text: '帮我对照 @场地 和 @光影，给今天下午的海边外景整理三个优先机位。' },
          { role: 'ai', think: '已读取画布上 4 张参考图与 1 张文字卡（拍摄想法）。主色偏向冷灰蓝与低饱和暖白，建议保持逆光轮廓并压缩景深。', text: '建议按风力由弱到强安排三个机位：\n1. 全身低机位（35mm）：借海岸白墙做前景留白，等薄纱被风吹起瞬间连拍；\n2. 侧逆光半身（85mm）：锁定面部高光边缘，压低背景曝光半档；\n3. 逆光剪影收尾（50mm）：人物跑出画面右侧，只留风势与海平线。' }
        ]
      };
    }
    if (p === 'wedding') {
      return {
        nodes: [
          { id: 'n0', kind: 'text', title: '客户偏好', x: 240, y: 210, w: 280, h: 162, text: '许知夏偏好清冷空气感，不要高饱和夕阳滤镜；裙摆尽量轻盈。' },
          { id: 'n1', kind: 'image', title: '织物参考', x: 610, y: 175, w: 280, h: 356, src: 'media/still10.jpg', prompt: '', model: '识图生图', ratio: '3:4', quality: '2K', versions: [{ id: 'v1', src: 'media/still10.jpg', label: '原图', primary: true }], previewVer: 'v1' }
        ],
        wires: [{ id: 'w1', from: 'n0', to: 'n1' }],
        undo: [], redo: [], chat: []
      };
    }
    const idx = proj.id % WORKS.length;
    const wA = WORKS[idx];
    const wB = WORKS[(idx + 2) % WORKS.length];
    return {
      nodes: [
        { id: 'n0', kind: 'image', title: wA.name, x: 260, y: 200, w: 320, h: 240, src: wA.src, prompt: '', model: '识图生图', ratio: '4:3', quality: '2K', versions: [{ id: 'v1', src: wA.src, label: '原图', primary: true }], previewVer: 'v1' },
        { id: 'n1', kind: 'image', title: wB.name, x: 690, y: 240, w: 300, h: 280, src: wB.src, prompt: '', model: '识图生图', ratio: '1:1', quality: '2K', versions: [{ id: 'v1', src: wB.src, label: '原图', primary: true }], previewVer: 'v1' },
        { id: 'n2', kind: 'text', title: '备注', x: 260, y: 500, w: 260, h: 132, text: wA.prompt }
      ],
      wires: [{ id: 'w1', from: 'n0', to: 'n1' }],
      undo: [], redo: [], chat: []
    };
  }

  function getBoard(projId) {
    if (!boardMap.has(projId)) {
      const proj = projects.find(p => p.id === projId) || projects[0];
      boardMap.set(projId, makeBoardPreset(proj));
    }
    return boardMap.get(projId);
  }

  /* ========================================================================
     1. KETTU MOTION PRIMITIVES (GlideFill, Asymmetric Segmented, ViewTransition)
     ======================================================================== */
  function attachGlideFill(scope, selector, opts = {}) {
    if (!scope) return;
    const ensurePill = () => {
      let pill = scope.querySelector(':scope > .glide-fill');
      if (!pill) {
        pill = document.createElement('span');
        pill.className = 'glide-fill';
        pill.setAttribute('aria-hidden', 'true');
        scope.prepend(pill);
      }
      return pill;
    };
    ensurePill();
    const moveTo = el => {
      if (!el || el.disabled) {
        scope.classList.remove('glide-on');
        return;
      }
      const pill = ensurePill();
      let top, left, width, height;
      if (el.offsetParent === scope) {
        top = el.offsetTop;
        left = el.offsetLeft;
        width = el.offsetWidth;
        height = el.offsetHeight;
      } else {
        const sr = scope.getBoundingClientRect();
        const er = el.getBoundingClientRect();
        top = er.top - sr.top + scope.scrollTop;
        left = er.left - sr.left + scope.scrollLeft;
        width = er.width;
        height = er.height;
      }
      pill.style.width = width + 'px';
      pill.style.height = height + 'px';
      pill.style.transform = `translate3d(${left}px, ${top}px, 0)`;
      pill.classList.toggle('is-danger', el.classList.contains('danger'));
      // Suppress hover pill over already-active nav rows (Kettu restraint), but keep gliding inside popovers
      const isSelected = !opts.keepOnActive && (el.classList.contains('current') || el.classList.contains('active'));
      scope.classList.toggle('glide-on', !isSelected);
    };
    scope.addEventListener('pointerover', e => {
      const item = e.target.closest(selector);
      if (item && scope.contains(item)) {
        item.setAttribute('data-glide-item', '');
        moveTo(item);
      }
    });
    scope.addEventListener('focusin', e => {
      const item = e.target.closest(selector);
      if (item && scope.contains(item)) {
        item.setAttribute('data-glide-item', '');
        moveTo(item);
      }
    });
    scope.addEventListener('pointerleave', () => scope.classList.remove('glide-on'));
    scope.addEventListener('focusout', e => {
      if (!scope.contains(e.relatedTarget)) scope.classList.remove('glide-on');
    });
  }

  function syncSegmented(seg, instant = false) {
    if (!seg) return;
    const thumb = seg.querySelector('.seg-thumb');
    const btns = all('.seg-btn', seg);
    const activeIdx = Math.max(0, btns.findIndex(b => b.classList.contains('active')));
    const activeBtn = btns[activeIdx];
    if (!thumb || !activeBtn || !seg.offsetWidth) return;

    const prevIdx = Number(seg.dataset.prevIdx ?? activeIdx);
    if (!instant && prevIdx !== activeIdx) {
      seg.dataset.dir = activeIdx > prevIdx ? 'right' : 'left';
      seg.setAttribute('data-ready', '');
    } else if (instant) {
      seg.removeAttribute('data-ready');
    }
    seg.dataset.prevIdx = String(activeIdx);

    const left = activeBtn.offsetLeft;
    const right = Math.max(2, seg.clientWidth - (activeBtn.offsetLeft + activeBtn.offsetWidth));
    thumb.style.left = left + 'px';
    thumb.style.right = right + 'px';

    if (instant) {
      requestAnimationFrame(() => seg.setAttribute('data-ready', ''));
    }
  }

  function bindSegmentedPress(seg) {
    if (!seg) return;
    seg.addEventListener('pointerdown', () => seg.classList.add('pressing'));
    const up = () => seg.classList.remove('pressing');
    seg.addEventListener('pointerup', up);
    seg.addEventListener('pointercancel', up);
    seg.addEventListener('pointerleave', up);
  }

  function syncAllSegmented(instant = true) {
    all('.seg-control').forEach(seg => syncSegmented(seg, instant));
  }
  all('.seg-control').forEach(bindSegmentedPress);

  /* ---------- Atomic View-Transition Theme Switching ---------- */
  function setThemeDOM(val) {
    root.dataset.theme = val;
    const label = val === 'dark' ? '切换到浅色' : '切换到深色';
    all('.theme-btn').forEach(b => {
      b.setAttribute('aria-label', label);
      b.dataset.tip = label;
      b.title = label;
    });
    const acctSeg = $('#acctThemeSeg');
    if (acctSeg) {
      all('.seg-btn', acctSeg).forEach(b => {
        const on = b.dataset.themeVal === val;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', String(on));
      });
      syncSegmented(acctSeg, false);
    }
    try { localStorage.setItem('eurika-refined-theme', val); } catch {}
  }

  function toggleTheme(targetVal) {
    const next = targetVal || (root.dataset.theme === 'dark' ? 'light' : 'dark');
    if (root.dataset.theme === next) return;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const run = () => {
      root.classList.add('switching');
      setThemeDOM(next);
      requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('switching')));
    };
    if (!reduced && typeof document.startViewTransition === 'function') {
      document.startViewTransition(run);
    } else {
      run();
    }
  }

  let initTheme = 'dark';
  try {
    if (localStorage.getItem('eurika-refined-theme') === 'light') initTheme = 'light';
  } catch {}
  setThemeDOM(initTheme);
  all('.theme-btn').forEach(b => { b.onclick = () => toggleTheme(); });

  /* ---------- Window Blur Power Hygiene (Kettu rule) ---------- */
  const syncWindowBlur = () => {
    const blurred = document.hidden || !document.hasFocus();
    if (blurred) root.setAttribute('data-window-blurred', '');
    else root.removeAttribute('data-window-blurred');
  };
  window.addEventListener('blur', syncWindowBlur);
  window.addEventListener('focus', syncWindowBlur);
  document.addEventListener('visibilitychange', syncWindowBlur);

  /* ---------- Stacked Toasts with Floor Avoidance ---------- */
  const toastStack = $('#toastStack');
  function syncToastFloor() {
    let floor = 24;
    if (!$('#batchBar').hidden) floor = 78;
    else if (state.canvasOpen) floor = innerWidth < 690 ? 66 : 24;
    toastStack.style.setProperty('--toast-floor', floor + 'px');
  }

  function showToast(msg, opts = {}) {
    const item = document.createElement('div');
    item.className = 'toast-item';
    const text = document.createElement('span');
    text.textContent = msg;
    item.append(text);
    const dismiss = () => {
      if (item.classList.contains('leaving')) return;
      item.classList.add('leaving');
      setTimeout(() => item.remove(), 170);
    };
    if (opts.actionLabel && opts.onAction) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = opts.actionLabel;
      btn.onclick = () => { dismiss(); opts.onAction(); };
      item.append(btn);
    }
    toastStack.append(item);
    while (toastStack.children.length > 3) toastStack.firstElementChild.remove();
    syncToastFloor();
    setTimeout(dismiss, opts.duration || (opts.onAction ? 6000 : 2600));
  }

  /* ---------- Popover Menu Engine (Corner-Unfold + GlideFill + Keyboard) ---------- */
  const popover = $('#popover');
  let popAnchor = null;
  attachGlideFill(popover, '.pop-item', { keepOnActive: true });

  function closePopover(restoreFocus = false) {
    if (popover.hidden) return;
    const prev = popAnchor;
    popover.hidden = true;
    popover.classList.remove('glide-on');
    if (prev) prev.setAttribute('aria-expanded', 'false');
    popAnchor = null;
    if (restoreFocus && prev && prev.isConnected) prev.focus();
  }

  function openPopover(anchor, items, opts = {}) {
    if (!popover.hidden && popAnchor === anchor) {
      closePopover();
      return;
    }
    closePopover();
    popover.innerHTML = '<span class="glide-fill" aria-hidden="true"></span>';
    popAnchor = anchor;
    if (anchor) anchor.setAttribute('aria-expanded', 'true');

    if (opts.customNode) {
      popover.append(opts.customNode);
    } else {
      for (const it of items) {
        if (it === 'sep') {
          const s = document.createElement('span');
          s.className = 'pop-sep';
          s.setAttribute('role', 'separator');
          popover.append(s);
          continue;
        }
        if (it.heading) {
          const h = document.createElement('div');
          h.className = 'pop-head';
          h.textContent = it.heading;
          popover.append(h);
          continue;
        }
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'pop-item' + (it.danger ? ' danger' : '') + (it.checked ? ' is-checked' : '');
        b.setAttribute('role', opts.listbox ? 'option' : 'menuitem');
        if (opts.listbox) b.setAttribute('aria-selected', String(Boolean(it.checked)));
        b.disabled = Boolean(it.disabled || !it.action);
        if (it.icon) {
          const ico = document.createElement('span');
          ico.className = 'pop-lead-ico';
          ico.innerHTML = it.icon;
          b.append(ico);
        }
        const w = document.createElement('span');
        w.style.flex = '1';
        w.textContent = it.label;
        if (it.sub) {
          const sub = document.createElement('span');
          sub.className = 'pop-sub';
          sub.textContent = it.sub;
          w.append(sub);
        }
        b.append(w);
        if (it.checked) b.insertAdjacentHTML('beforeend', SVG.check);
        b.onclick = () => {
          if (!opts.keepOpen) closePopover();
          it.action?.();
        };
        popover.append(b);
      }
    }

    popover.setAttribute('role', opts.listbox ? 'listbox' : 'menu');
    popover.hidden = false;
    popover.scrollTop = 0;
    const pw = popover.offsetWidth || 200;
    const ph = popover.offsetHeight || 160;
    let left = 12;
    let top = 12;
    if (opts.point) {
      left = Math.max(8, Math.min(innerWidth - pw - 8, opts.point.x));
      top = Math.max(8, Math.min(innerHeight - ph - 8, opts.point.y));
      popover.style.setProperty('--pop-ox', 'left');
      popover.style.setProperty('--pop-oy', 'top');
    } else if (anchor) {
      const r = anchor.getBoundingClientRect();
      const alignStart = opts.align === 'start';
      left = alignStart
        ? Math.max(8, Math.min(innerWidth - pw - 8, r.left))
        : Math.max(8, Math.min(innerWidth - pw - 8, r.right - pw));
      const fitsBelow = r.bottom + 6 + ph <= innerHeight - 8;
      top = opts.preferTop || !fitsBelow
        ? Math.max(8, r.top - ph - 6)
        : r.bottom + 6;
      popover.style.setProperty('--pop-ox', alignStart ? 'left' : 'right');
      popover.style.setProperty('--pop-oy', (opts.preferTop || !fitsBelow) ? 'bottom' : 'top');
    }
    popover.style.left = left + 'px';
    popover.style.top = top + 'px';

    if (!opts.noAutoFocus) {
      const targetItem = popover.querySelector('.pop-item.is-checked:not(:disabled)')
        || popover.querySelector('.pop-item:not(:disabled)');
      if (targetItem) targetItem.focus();
    }
  }

  popover.addEventListener('keydown', e => {
    const items = all('.pop-item:not(:disabled)', popover);
    if (!items.length) return;
    const idx = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); items[(idx + 1) % items.length].focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); items[(idx - 1 + items.length) % items.length].focus(); }
    else if (e.key === 'Home') { e.preventDefault(); items[0].focus(); }
    else if (e.key === 'End') { e.preventDefault(); items[items.length - 1].focus(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePopover(true); }
  });

  document.addEventListener('pointerdown', e => {
    if (popover.hidden) return;
    if (e.target.closest('#popover')) return;
    if (popAnchor && popAnchor.contains(e.target)) return;
    closePopover();
  });

  /* ---------- Dialog Helpers ---------- */
  const signinDialog = $('#signinDialog');
  const confirmDialog = $('#confirmDialog');
  const dlgReturnFocus = new WeakMap();

  function openDialog(dlg, focusEl) {
    dlgReturnFocus.set(dlg, document.activeElement);
    if (!dlg.open) dlg.showModal();
    if (focusEl) requestAnimationFrame(() => focusEl.focus());
  }

  [signinDialog, confirmDialog].forEach(dlg => {
    dlg.addEventListener('click', e => {
      if (e.target !== dlg || e.detail === 0) return;
      const r = dlg.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dlg.close();
    });
    dlg.addEventListener('close', () => {
      if (dlg === signinDialog && !state.signed && location.hash === '#login') setHash('');
      const prev = dlgReturnFocus.get(dlg);
      dlgReturnFocus.delete(dlg);
      if (prev && prev.isConnected && !prev.closest('[hidden]') && typeof prev.focus === 'function') prev.focus();
    });
  });

  function openConfirm({ title, bodyHTML, primaryLabel, onPrimary, secondaryLabel = '取消', onSecondary, dangerSolid = false }) {
    $('#confirmTitle').textContent = title;
    $('#confirmBody').innerHTML = bodyHTML;
    const acts = $('#confirmActions');
    acts.replaceChildren();
    if (secondaryLabel) {
      const sec = document.createElement('button');
      sec.type = 'button';
      sec.className = 'secondary-btn';
      sec.textContent = secondaryLabel;
      sec.onclick = () => { confirmDialog.close(); onSecondary?.(); };
      acts.append(sec);
    }
    const pri = document.createElement('button');
    pri.type = 'button';
    pri.className = 'primary-btn' + (dangerSolid ? ' danger-solid' : '');
    pri.textContent = primaryLabel;
    pri.onclick = () => {
      dlgReturnFocus.delete(confirmDialog);
      confirmDialog.close();
      onPrimary?.();
    };
    acts.append(pri);
    openDialog(confirmDialog, pri);
  }
  $('#confirmCloseBtn').onclick = () => confirmDialog.close();

  /* ---------- Unified AssetViewer & FLIP Lightbox (Production AssetViewer + AssetInfoPanel + Kettu FLIP) ---------- */
  const lightbox = $('#lightbox');
  const viewerShell = $('#viewerShell');
  const lbAmbient = $('#lbAmbient');
  const lbImg = $('#lbImg');
  const lbRich = $('#lbRich');
  const lbMeta = $('#lbMeta');
  const lbCaption = $('#lbCaption');
  const lbStars = $('#lbStars');
  const lbPrevBtn = $('#lbPrevBtn');
  const lbNextBtn = $('#lbNextBtn');
  const lbResetZoom = $('#lbResetZoom');
  const lbInfoToggle = $('#lbInfoToggle');
  const lbInfoPanel = $('#lbInfoPanel');

  const lbState = {
    open: false,
    list: [],
    idx: 0,
    charSlide: 0,
    zoom: 1,
    tx: 0,
    ty: 0,
    originEl: null,
    drag: null,
    panelOpen: true,
    onPlace: null,
    audioPlaying: false
  };

  function syncAssetSurfaces(keepInspectorFocus = true) {
    if (state.view === 'assets') renderAssets(keepInspectorFocus);
    if (state.canvasOpen && state.drawerOpen && state.drawerTab === 'assets') renderCanvasDrawer();
    if (state.view === 'home') renderHome();
  }

  function syncLbTransform() {
    lbImg.style.transform = `translate3d(${lbState.tx}px, ${lbState.ty}px, 0) scale(${lbState.zoom})`;
    lbImg.style.cursor = lbState.zoom > 1 ? 'grab' : 'zoom-in';
    if (lbState.zoom > 1.02) {
      lbResetZoom.hidden = false;
      lbResetZoom.textContent = `${Math.round(lbState.zoom * 100)}% · 还原`;
    } else {
      lbResetZoom.hidden = true;
    }
  }

  function renderViewerInfoPanel(item, asset) {
    const hasInfo = Boolean(asset || item.builtinSpec);
    lbInfoToggle.hidden = !hasInfo;
    const showPanel = hasInfo && lbState.panelOpen;
    lbInfoPanel.hidden = !showPanel;
    viewerShell.classList.toggle('has-panel', showPanel);
    viewerShell.classList.toggle('bare-stage', !hasInfo);
    lbInfoToggle.setAttribute('aria-pressed', String(showPanel));
    if (!showPanel) return;

    lbInfoPanel.replaceChildren();
    const scroll = document.createElement('div');
    scroll.className = 'vp-scroll';
    const foot = document.createElement('div');
    foot.className = 'vp-foot';

    // Read-only Builtin Material / Model info panel
    if (!asset && item.builtinSpec) {
      scroll.innerHTML =
        `<span class="vp-kind">${esc(item.builtinSpec.kindLabel)} · 只读内置库</span>` +
        `<div class="vp-title-static">${esc(item.title)}</div>` +
        `<dl class="ins-props"><dt>参数</dt><dd>${esc(item.meta || '')}</dd><dt>适用场景</dt><dd>3D 场景编辑器</dd><dt>来源</dt><dd>Eurika 内置库</dd></dl>`;
      foot.innerHTML = '<div class="vp-foot-note">内置资源仅在 3D 场景中按槽位或素体选用，不可直接修改或删除。</div>';
      lbInfoPanel.append(scroll, foot);
      return;
    }

    const a = asset;
    const ro = a.deleted;
    const kindText = ASSET_KIND_LABEL[a.kind] || '图片';
    const dimsText = a.w && a.h ? ` · ${a.w}×${a.h}` : '';
    const durText = a.duration ? ` · ${a.duration}` : '';
    const trashText = ro ? ' · 在回收站' : '';
    const gName = groups.find(g => g.id === a.group)?.name || '未归类';

    let extraRows = '';
    if (a.extraSpecs) {
      extraRows += a.extraSpecs.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
    }
    if (a.shape) extraRows += `<dt>画幅</dt><dd>${esc(a.shape)}</dd>`;
    if (a.sizeBytes) extraRows += `<dt>大小</dt><dd>${esc(a.sizeBytes)}</dd>`;
    extraRows += `<dt>添加于</dt><dd>${esc(a.added)}</dd>`;

    let characterBlock = '';
    if (a.kind === 'character') {
      characterBlock =
        `<div class="ins-label"><span>外貌描述</span></div>` +
        `<div class="vp-appearance">${esc(a.appearance || a.desc)}${a.identity ? `<div style="margin-top:5px;font-size:11px;color:var(--mute)">${esc(a.identity)}</div>` : ''}</div>` +
        (a.views?.length ? `<div class="ins-label"><span>参考图 (${a.views.length})</span></div><div class="vp-char-thumbs" id="vpCharThumbs"></div>` : '');
    }

    const paletteBlock = a.palette?.length
      ? `<div class="ins-label"><span>主色调</span></div><div class="swatches" id="vpSwatches"></div>`
      : '';

    scroll.innerHTML =
      `<span class="vp-kind">${esc(kindText + dimsText + durText + trashText)}</span>` +
      (a.kind === 'character'
        ? `<div class="vp-title-static">${esc(a.name)}</div>`
        : `<input class="vp-title" id="vpTitleIn" aria-label="标题" maxlength="200"${ro ? ' disabled' : ''}>`) +
      `<div class="ins-rate-row">${renderStarsHTML(a.stars, true)}` +
      `<button type="button" class="fav-pill${a.fav ? ' is-fav' : ''}" id="vpFavBtn" aria-pressed="${a.fav}"${ro ? ' disabled' : ''}>${SVG.heart}<span>${a.fav ? '已收藏' : '最爱'}</span></button></div>` +
      `<dl class="ins-props">${extraRows}</dl>` +
      characterBlock +
      paletteBlock +
      `<div class="ins-label"><span>分组</span></div><div class="ins-chips" id="vpGroups"></div>` +
      `<div class="ins-label"><span>标签</span></div><div class="ins-chips" id="vpTags"></div>` +
      `<div class="ins-label"><label for="vpDesc">备注</label><span class="tabular" id="vpDescLen">${(a.desc || '').length} / 1000</span></div>` +
      `<textarea class="ins-desc" id="vpDesc" maxlength="1000" placeholder="记录拍摄思路、光线或用途…"${ro ? ' disabled' : ''}></textarea>`;

    lbInfoPanel.append(scroll, foot);

    const titleIn = $('#vpTitleIn', scroll);
    if (titleIn) {
      titleIn.value = a.name;
      const saveTitle = () => {
        const clean = titleIn.value.trim();
        if (clean && clean !== a.name) {
          a.name = clean;
          item.title = clean;
          lbCaption.textContent = clean;
          syncAssetSurfaces(true);
        } else titleIn.value = a.name;
      };
      titleIn.addEventListener('keydown', e => {
        if (e.isComposing) return;
        if (e.key === 'Enter') { e.preventDefault(); titleIn.blur(); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); titleIn.value = a.name; titleIn.blur(); }
      });
      titleIn.addEventListener('blur', saveTitle);
    }

    all('.ins-rate-row [data-star]', scroll).forEach(b => {
      b.disabled = ro;
      b.onclick = () => {
        const v = Number(b.dataset.star);
        a.stars = a.stars === v ? 0 : v;
        renderLbItem();
        syncAssetSurfaces(true);
        showToast(a.stars ? `已评为 ${a.stars} 星` : '已清除评分');
      };
    });

    const favBtn = $('#vpFavBtn', scroll);
    favBtn.onclick = () => {
      a.fav = !a.fav;
      renderLbItem();
      syncAssetSurfaces(true);
      showToast(a.fav ? `已加入最爱：「${a.name}」` : `已取消最爱：「${a.name}」`);
    };

    if (a.kind === 'character' && a.views?.length) {
      const thHost = $('#vpCharThumbs', scroll);
      a.views.forEach((vw, vi) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'vp-char-thumb' + (lbState.charSlide === vi ? ' active' : '');
        btn.innerHTML = `<img alt="${esc(vw.label)}" src="${vw.src}"><span>${esc(vw.label)}</span>`;
        btn.onclick = () => { lbState.charSlide = vi; renderLbItem(); };
        thHost.append(btn);
      });
    }

    if (a.palette?.length) {
      const swHost = $('#vpSwatches', scroll);
      a.palette.forEach(hex => {
        const b = document.createElement('button');
        b.type = 'button';
        b.style.background = hex;
        b.title = `主色 ${hex}`;
        b.onclick = () => showToast(`已复制色值 ${hex}`);
        swHost.append(b);
      });
    }

    const gBtn = document.createElement('button');
    gBtn.type = 'button';
    gBtn.className = 'soft-chip sm';
    gBtn.disabled = ro;
    gBtn.setAttribute('aria-haspopup', 'menu');
    gBtn.innerHTML = `${SVG.folder}<span>${esc(gName)}</span>${SVG.chevDown}`;
    gBtn.onclick = e => {
      openPopover(e.currentTarget, [
        { label: '未归类', checked: !a.group, action: () => { a.group = ''; renderLbItem(); syncAssetSurfaces(true); } },
        ...groups.map(g => ({
          label: g.name, checked: a.group === g.id,
          action: () => { a.group = g.id; renderLbItem(); syncAssetSurfaces(true); showToast(`已归入「${g.name}」`); }
        }))
      ]);
    };
    $('#vpGroups', scroll).append(gBtn);

    const tWrap = $('#vpTags', scroll);
    a.tags.forEach(t => {
      const sp = document.createElement('span');
      sp.className = 'ins-tag';
      const label = document.createElement('span');
      label.textContent = t;
      label.style.padding = '0 3px';
      sp.append(label);
      if (!ro) {
        const rm = document.createElement('button');
        rm.type = 'button'; rm.className = 'tag-x'; rm.innerHTML = SVG.x;
        rm.setAttribute('aria-label', '移除标签：' + t);
        rm.onclick = () => { a.tags = a.tags.filter(x => x !== t); renderLbItem(); syncAssetSurfaces(true); };
        sp.append(rm);
      }
      tWrap.append(sp);
    });
    if (!ro) {
      const addT = document.createElement('button');
      addT.type = 'button'; addT.className = 'soft-chip sm';
      addT.setAttribute('aria-haspopup', 'menu');
      addT.innerHTML = `${SVG.plus}<span>标签</span>`;
      addT.onclick = e => {
        openPopover(e.currentTarget, allTags.map(t => ({
          label: t.name, checked: a.tags.includes(t.name),
          action: () => {
            if (a.tags.includes(t.name)) a.tags = a.tags.filter(x => x !== t.name);
            else a.tags.push(t.name);
            renderLbItem();
            syncAssetSurfaces(true);
          }
        })));
      };
      tWrap.append(addT);
    }

    const descEl = $('#vpDesc', scroll);
    descEl.value = a.desc || '';
    descEl.oninput = () => {
      a.desc = descEl.value;
      $('#vpDescLen', scroll).textContent = `${a.desc.length} / 1000`;
      syncAssetSurfaces(true);
    };

    // Footer actions (Production AssetInfoPanel.tsx parity!)
    if (ro) {
      const resBtn = document.createElement('button');
      resBtn.type = 'button'; resBtn.className = 'primary'; resBtn.textContent = '恢复素材';
      resBtn.onclick = () => { a.deleted = false; renderLbItem(); syncAssetSurfaces(true); showToast(`已恢复「${a.name}」`); };
      const purgeBtn = document.createElement('button');
      purgeBtn.type = 'button'; purgeBtn.className = 'danger'; purgeBtn.textContent = '永久删除';
      purgeBtn.onclick = () => {
        openConfirm({
          title: `永久删除「${a.name}」？`,
          bodyHTML: '<p>永久删除后将无法恢复，请确认不再需要此素材。</p>',
          primaryLabel: '永久删除',
          dangerSolid: true,
          onPrimary: () => {
            const idx = assets.indexOf(a);
            if (idx >= 0) assets.splice(idx, 1);
            closeLightbox();
            syncAssetSurfaces(false);
            showToast(`已永久删除「${a.name}」`);
          }
        });
      };
      foot.append(resBtn, purgeBtn);
    } else {
      const placeable = isCanvasPlaceable(a);
      if (lbState.onPlace) {
        if (placeable) {
          const placeBtn = document.createElement('button');
          placeBtn.type = 'button'; placeBtn.className = 'primary';
          placeBtn.innerHTML = `${SVG.plus}<span>放入画布</span>`;
          placeBtn.onclick = () => {
            const cb = lbState.onPlace;
            closeLightbox();
            cb(a);
          };
          foot.append(placeBtn);
        } else {
          const note = document.createElement('div');
          note.className = 'vp-foot-note';
          note.textContent = a.kind === 'pose'
            ? '姿态只能用到 3D 场景里的带骨骼角色上，不支持直接放入 2D 画布。'
            : 'HDRI 环境光用于 3D 场景灯光，不支持作为 2D 画布节点放置。';
          foot.append(note);
        }
      }
      if (placeable) {
        const projBtn = document.createElement('button');
        projBtn.type = 'button';
        if (!lbState.onPlace) projBtn.className = 'primary';
        projBtn.textContent = '放入项目…';
        projBtn.onclick = e => {
          openPopover(e.currentTarget, projects.filter(p => !p.arch).slice(0, 5).map(p => ({
            label: p.name,
            action: () => {
              placeAssetsIntoBoard(getBoard(p.id), [a], { x: 420, y: 240 });
              showToast(`已将「${a.name}」放入项目「${p.name}」`, {
                actionLabel: '打开画布',
                onAction: () => { closeLightbox(); openCanvas(p.id); }
              });
            }
          })), { preferTop: true });
        };
        foot.append(projBtn);
      }
      const trashBtn = document.createElement('button');
      trashBtn.type = 'button'; trashBtn.className = 'danger'; trashBtn.textContent = '移到回收站';
      trashBtn.onclick = () => {
        a.deleted = true;
        renderLbItem();
        syncAssetSurfaces(true);
        showToast(`已移入回收站「${a.name}」`, {
          actionLabel: '撤销',
          onAction: () => { a.deleted = false; if (lbState.open) renderLbItem(); syncAssetSurfaces(true); }
        });
      };
      foot.append(trashBtn);
    }
  }

  function renderLbItem() {
    const item = lbState.list[lbState.idx];
    if (!item) return;
    lbState.zoom = 1; lbState.tx = 0; lbState.ty = 0; lbState.audioPlaying = false;
    const asset = typeof item.assetId === 'number' ? assets.find(x => x.id === item.assetId) : null;

    let displaySrc = item.src || '';
    let slideNote = '';
    if (asset?.kind === 'character' && asset.views?.length) {
      const si = Math.max(0, Math.min(asset.views.length - 1, lbState.charSlide));
      lbState.charSlide = si;
      displaySrc = asset.views[si].src;
      slideNote = ` · 图 ${si + 1}/${asset.views.length}（${asset.views[si].label}）`;
    }

    const showImage = Boolean(displaySrc) && (!asset || isVisualAsset(asset));
    lbImg.hidden = !showImage;
    lbRich.hidden = showImage;

    if (showImage) {
      lbImg.src = displaySrc;
      lbImg.alt = item.title || '大图预览';
      lbAmbient.style.backgroundImage = `url("${displaySrc}")`;
      lbAmbient.classList.add('on');
    } else {
      lbAmbient.classList.remove('on');
      lbAmbient.style.backgroundImage = '';
      if (asset?.kind === 'text') {
        lbRich.innerHTML = `<h3>${esc(asset.name)}</h3><p>${esc(asset.body || asset.desc)}</p>`;
      } else if (asset?.kind === 'link') {
        lbRich.innerHTML =
          `<div class="vr-domain">${SVG.globe}<span>${esc(asset.domain || '')}</span></div>` +
          `<h3>${esc(asset.name)}</h3>` +
          `<p>${esc(asset.desc || '')}</p>` +
          `<div class="vr-url">${esc(asset.url || '')}</div>` +
          `<button type="button" class="primary-btn compact" id="vrCopyUrl">复制链接地址</button>`;
        $('#vrCopyUrl', lbRich).onclick = () => showToast(`已复制链接：${asset.domain}`);
      } else if (asset?.kind === 'audio') {
        const bars = audioBarsFor(asset.id, 40).map((v, bi) => `<i style="height:${Math.round(v * 100)}%" data-bar="${bi}"></i>`).join('');
        lbRich.innerHTML =
          `<div class="vr-audio-stage">` +
          `<div class="vr-domain">${SVG.audioLines}<span>音频素材 · ${esc(asset.duration || '0:42')}</span></div>` +
          `<h3>${esc(asset.name)}</h3>` +
          `<div class="audio-wave" id="vrAudioWave">${bars}</div>` +
          `<div class="row-g"><button type="button" class="primary-btn compact" id="vrAudioPlay">${SVG.play}<span>试听采样</span></button><span style="color:#9c9ca6;font-size:12px">${esc(asset.desc || '')}</span></div>` +
          `</div>`;
        $('#vrAudioPlay', lbRich).onclick = e => {
          lbState.audioPlaying = !lbState.audioPlaying;
          e.currentTarget.querySelector('span').textContent = lbState.audioPlaying ? '暂停试听' : '试听采样';
          all('#vrAudioWave i', lbRich).forEach((el, idx) => el.classList.toggle('lit', lbState.audioPlaying && idx < 18));
        };
      }
    }

    const baseMeta = lbState.list.length > 1
      ? `${lbState.idx + 1} / ${lbState.list.length}${item.meta ? ' · ' + item.meta : ''}`
      : (item.meta || item.title || '');
    lbMeta.textContent = baseMeta + slideNote;
    lbCaption.textContent = asset?.kind === 'character' && asset.views?.[lbState.charSlide]?.note
      ? `${item.title} — ${asset.views[lbState.charSlide].note}`
      : (item.title || '');
    lbCaption.hidden = !lbCaption.textContent || (!lbInfoPanel.hidden && showImage);

    const hasCharStep = asset?.kind === 'character' && (asset.views?.length || 0) > 1;
    lbPrevBtn.hidden = lbState.list.length <= 1 && !hasCharStep;
    lbNextBtn.hidden = lbState.list.length <= 1 && !hasCharStep;

    // Show top quick stars only when info panel is collapsed (avoid duplicating stars in right panel)
    if (asset && !asset.deleted && !lbState.panelOpen) {
      lbStars.hidden = false;
      lbStars.innerHTML = [1, 2, 3, 4, 5].map(v =>
        `<button type="button" data-lb-star="${v}" class="${v <= Math.ceil(asset.stars) ? 'lit' : ''}" aria-label="评为 ${v} 星">${SVG.star}</button>`
      ).join('');
      all('[data-lb-star]', lbStars).forEach(b => {
        b.onclick = () => {
          const v = Number(b.dataset.lbStar);
          asset.stars = asset.stars === v ? 0 : v;
          renderLbItem();
          syncAssetSurfaces(true);
          showToast(asset.stars ? `已评为 ${asset.stars} 星` : '已清除评分');
        };
      });
    } else {
      lbStars.hidden = true;
    }

    renderViewerInfoPanel(item, asset);
    syncLbTransform();
  }

  function openLightbox(items, startIdx = 0, sourceImgEl = null, opts = {}) {
    lbState.list = Array.isArray(items) ? items : [items];
    lbState.idx = Math.max(0, Math.min(lbState.list.length - 1, startIdx));
    lbState.charSlide = 0;
    lbState.originEl = sourceImgEl;
    lbState.onPlace = opts.onPlace || null;
    const first = lbState.list[lbState.idx];
    const hasInfo = Boolean(first && (typeof first.assetId === 'number' || first.builtinSpec));
    lbState.panelOpen = opts.showInfo ?? hasInfo;
    lbState.open = true;
    renderLbItem();

    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    lightbox.hidden = false;

    if (!reduced && !lbImg.hidden && sourceImgEl && sourceImgEl.isConnected) {
      const from = sourceImgEl.getBoundingClientRect();
      lbImg.style.transition = 'none';
      requestAnimationFrame(() => {
        const to = lbImg.getBoundingClientRect();
        if (to.width > 0 && from.width > 0) {
          const s = Math.max(from.width / to.width, from.height / to.height);
          const dx = (from.left + from.width / 2) - (to.left + to.width / 2);
          const dy = (from.top + from.height / 2) - (to.top + to.height / 2);
          lbImg.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${s})`;
          lightbox.getBoundingClientRect();
          lightbox.classList.add('open');
          lbImg.style.transition = 'transform 300ms var(--ease-out-quart)';
          lbImg.style.transform = 'translate3d(0, 0, 0) scale(1)';
          setTimeout(() => { lbImg.style.transition = ''; }, 320);
        } else {
          lightbox.classList.add('open');
        }
      });
    } else {
      requestAnimationFrame(() => lightbox.classList.add('open'));
    }
    $('#lbCloseBtn').focus();
  }

  function closeLightbox() {
    if (!lbState.open) return;
    lbState.open = false;
    closePopover();
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    lightbox.classList.remove('open');
    const srcEl = lbState.originEl;
    if (!reduced && !lbImg.hidden && lbState.zoom === 1 && srcEl && srcEl.isConnected && viewerShell.classList.contains('bare-stage')) {
      const from = lbImg.getBoundingClientRect();
      const to = srcEl.getBoundingClientRect();
      if (from.width > 0 && to.width > 0) {
        const s = Math.max(to.width / from.width, to.height / from.height);
        const dx = (to.left + to.width / 2) - (from.left + from.width / 2);
        const dy = (to.top + to.height / 2) - (from.top + from.height / 2);
        lbImg.style.transition = 'transform 220ms var(--ease-out-quart), opacity 220ms var(--ease-standard)';
        lbImg.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${s})`;
        lbImg.style.opacity = '0.2';
        setTimeout(() => {
          lightbox.hidden = true;
          lbImg.style.transition = '';
          lbImg.style.transform = '';
          lbImg.style.opacity = '';
        }, 220);
        return;
      }
    }
    setTimeout(() => { lightbox.hidden = true; }, reduced ? 0 : 180);
  }

  function stepLightbox(dir) {
    const cur = lbState.list[lbState.idx];
    const asset = cur && typeof cur.assetId === 'number' ? assets.find(x => x.id === cur.assetId) : null;
    if (asset?.kind === 'character' && asset.views?.length > 1) {
      const nextSlide = lbState.charSlide + dir;
      if (nextSlide >= 0 && nextSlide < asset.views.length) {
        lbState.charSlide = nextSlide;
        renderLbItem();
        return;
      }
      if (lbState.list.length <= 1) {
        lbState.charSlide = (nextSlide + asset.views.length) % asset.views.length;
        renderLbItem();
        return;
      }
    }
    if (lbState.list.length <= 1) return;
    lbState.idx = (lbState.idx + dir + lbState.list.length) % lbState.list.length;
    lbState.charSlide = 0;
    lbState.originEl = null;
    renderLbItem();
  }

  $('#lbCloseBtn').onclick = closeLightbox;
  $('#lbBackdrop').onclick = closeLightbox;
  lbInfoToggle.onclick = () => {
    lbState.panelOpen = !lbState.panelOpen;
    renderLbItem();
  };
  lbPrevBtn.onclick = () => stepLightbox(-1);
  lbNextBtn.onclick = () => stepLightbox(1);
  lbResetZoom.onclick = () => { lbState.zoom = 1; lbState.tx = 0; lbState.ty = 0; syncLbTransform(); };
  lbImg.addEventListener('wheel', e => {
    e.preventDefault();
    lbState.zoom = Math.max(1, Math.min(4, lbState.zoom * Math.exp(-e.deltaY * 0.0016)));
    if (lbState.zoom === 1) { lbState.tx = 0; lbState.ty = 0; }
    syncLbTransform();
  }, { passive: false });
  lbImg.addEventListener('pointerdown', e => {
    if (lbState.zoom <= 1) return;
    lbImg.setPointerCapture(e.pointerId);
    lbState.drag = { x: e.clientX, y: e.clientY, tx: lbState.tx, ty: lbState.ty };
  });
  lbImg.addEventListener('pointermove', e => {
    if (!lbState.drag) return;
    lbState.tx = lbState.drag.tx + (e.clientX - lbState.drag.x);
    lbState.ty = lbState.drag.ty + (e.clientY - lbState.drag.y);
    syncLbTransform();
  });
  lbImg.addEventListener('pointerup', () => { lbState.drag = null; });

  /* ========================================================================
     2. SIDEBAR, COLLAPSED FIXED TOOLTIP & DUAL-SYSTEM NAVIGATION
     ======================================================================== */
  attachGlideFill($('#creativeNavList'), '.nav-item');
  attachGlideFill($('#recentList'), '.recent-item');
  attachGlideFill($('#crmNavList'), '.nav-item');
  attachGlideFill($('#libTreeList'), '.tree-item');
  attachGlideFill($('#outlineList'), '.outline-item');
  attachGlideFill($('#drawerTreeList'), '.tree-item');

  const sideTooltip = $('#sideTooltip');
  let tipShowTimer = null;
  let tipHideTimer = null;

  function showSideTip(target) {
    if (!body.classList.contains('fold') || innerWidth <= 800) return;
    const text = target.dataset.tip;
    if (!text) return;
    clearTimeout(tipHideTimer);
    clearTimeout(tipShowTimer);
    tipShowTimer = setTimeout(() => {
      sideTooltip.textContent = text;
      sideTooltip.hidden = false;
      const sideR = $('#sidebar').getBoundingClientRect();
      const itemR = target.getBoundingClientRect();
      sideTooltip.style.left = (sideR.right + 10) + 'px';
      sideTooltip.style.top = (itemR.top + itemR.height / 2 - sideTooltip.offsetHeight / 2) + 'px';
    }, 110);
  }
  function hideSideTip() {
    clearTimeout(tipShowTimer);
    clearTimeout(tipHideTimer);
    tipHideTimer = setTimeout(() => { sideTooltip.hidden = true; }, 140);
  }
  $('#sidebar').addEventListener('pointerover', e => {
    const t = e.target.closest('[data-tip]');
    if (t) showSideTip(t);
  });
  $('#sidebar').addEventListener('pointerout', e => {
    if (!e.relatedTarget || !e.relatedTarget.closest?.('[data-tip]')) hideSideTip();
  });

  function syncFoldAria() {
    const folded = body.classList.contains('fold');
    const btn = $('#foldBtn');
    btn.setAttribute('aria-expanded', String(!folded));
    btn.setAttribute('aria-label', folded ? '展开侧栏' : '收起侧栏');
    btn.dataset.tip = folded ? '展开侧栏' : '收起侧栏';
    if (!folded) sideTooltip.hidden = true;
  }

  function closeMobileNav(restore = false) {
    const was = body.classList.contains('nav-open');
    body.classList.remove('nav-open');
    $('#mobileMenuBtn').setAttribute('aria-expanded', 'false');
    if (restore && was && innerWidth <= 800) $('#mobileMenuBtn').focus();
  }

  $('#mobileMenuBtn').onclick = () => {
    body.classList.add('nav-open');
    $('#mobileMenuBtn').setAttribute('aria-expanded', 'true');
    $('#foldBtn').focus();
  };
  $('#navShade').onclick = () => closeMobileNav(true);
  $('#foldBtn').onclick = () => {
    if (innerWidth <= 800) closeMobileNav(true);
    else {
      body.classList.toggle('fold');
      syncFoldAria();
      setTimeout(() => syncAllSegmented(true), 330);
    }
  };
  syncFoldAria();

  function setHash(h) {
    try {
      const url = h ? '#' + h : location.pathname + location.search;
      if ((h && location.hash !== '#' + h) || (!h && location.hash)) history.replaceState(null, '', url);
    } catch {}
  }

  function switchApp(appName) {
    state.app = appName;
    body.dataset.app = appName;
    const isCrm = appName === 'crm';
    $('#creativeNav').hidden = isCrm;
    $('#crmNav').hidden = !isCrm;
    $('#crmBadge').hidden = !isCrm;
    $('#mobileCrmBadge').hidden = !isCrm;
    $('#systemBridgeLabel').textContent = isCrm ? '返回创意空间' : 'CRM 经营台';
    $('#systemBridgeBtn').dataset.tip = isCrm ? '返回创意空间' : 'CRM 经营台';
    $('#brandHomeBtn').setAttribute('aria-label', isCrm ? '返回经营仪表盘' : '返回创意首页');
  }

  function navigate(view, opts = {}) {
    closeMobileNav();
    closePopover();
    if (state.canvasOpen) closeCanvas(false);

    const prevView = state.view;
    if (prevView !== view) {
      if (prevView === 'assets') {
        body.classList.toggle('fold', state.prevFold);
        syncFoldAria();
      }
      if (view === 'assets') {
        state.prevFold = body.classList.contains('fold');
        body.classList.toggle('fold', innerWidth > 800);
        syncFoldAria();
        state.inspectorOpen = innerWidth > 1260;
      }
    }

    if (view === 'crm') switchApp('crm');
    else if (view !== 'account') switchApp('creative');

    state.view = view;
    body.dataset.view = view;

    const panes = { home: '#homeView', projects: '#projectsView', assets: '#assetsView', agents: '#agentsView', account: '#accountView', crm: '#crmView' };
    Object.entries(panes).forEach(([k, sel]) => { $(sel).hidden = k !== view; });

    all('#creativeNavList .nav-item').forEach(btn => {
      const on = state.app === 'creative' && btn.dataset.nav === view;
      btn.classList.toggle('current', on);
      if (on) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });

    if (view === 'home') renderHome();
    if (view === 'projects') renderProjects();
    if (view === 'assets') renderAssets();
    if (view === 'account') renderAccountCenter();

    if (!opts.skipHash && state.signed) setHash(view);
    requestAnimationFrame(() => syncAllSegmented(true));
    syncToastFloor();
    window.scrollTo(0, 0);
  }

  // Brand click returns to active app's own home (strict dual-system separation)
  const handleBrandClick = () => {
    if (state.app === 'crm') {
      state.crmSection = 'dashboard';
      $('#crmHeading').textContent = '经营仪表盘';
      navigate('crm');
    } else {
      navigate('home');
      if (state.view === 'home') $('#homeInput').focus();
    }
  };
  $('#brandHomeBtn').onclick = handleBrandClick;
  $('#mobileBrandBtn').onclick = handleBrandClick;

  $('#systemBridgeBtn').onclick = () => {
    if (state.app === 'crm') {
      navigate('home');
      showToast('已切换到创意空间');
    } else {
      requireAuth('CRM 经营台', () => {
        navigate('crm');
        showToast('已进入 CRM 经营台（共用当前账号会话）');
      });
    }
  };
  $('#crmBackCreativeBtn').onclick = () => { navigate('home'); showToast('已回到创意空间'); };

  all('#crmNavList .nav-item').forEach(btn => {
    btn.onclick = () => {
      all('#crmNavList .nav-item').forEach(x => { x.classList.remove('current'); x.removeAttribute('aria-current'); });
      btn.classList.add('current');
      btn.setAttribute('aria-current', 'page');
      state.crmSection = btn.dataset.crm;
      $('#crmHeading').textContent = btn.querySelector('.side-label').textContent;
      if (state.view !== 'crm') navigate('crm');
    };
  });

  /* ========================================================================
     3. AUTH, EGRESS CONSENT & UNIFIED ACCOUNT MENU
     ======================================================================== */
  let pendingAuthCallback = null;

  function syncAuthUI() {
    body.classList.toggle('signed', state.signed);
    $('#sideAvatar').hidden = !state.signed;
    $('#sideAcctLabel').textContent = state.signed ? '林一' : '登录';
    $('#sideAccountBtn').dataset.tip = state.signed ? '账号菜单（林一）' : '登录';
    $('#mobileAccountBtn').textContent = state.signed ? '林一' : '登录';
    $('#recentWrap').hidden = !state.signed || state.persona === 'new';
    renderHome();
  }

  function requireAuth(destLabel, onAuthed) {
    closeMobileNav();
    if (state.signed) {
      onAuthed();
      return;
    }
    const hasDraft = Boolean($('#homeInput').value.trim() || state.draftRefs.length);
    $('#signinDesc').textContent = destLabel
      ? `登录后将直接前往「${destLabel}」，无需重复跳转。`
      : hasDraft
        ? '你的草稿与参考图已保留在当前页；登录后将回到草稿区，由你再次确认才发送。'
        : '登录演示账号即可查看最近项目、资产库、画布与 CRM 经营台。';
    $('#signinRegRow').hidden = !state.registrationOpen;
    $('#signinHint').textContent = state.registrationOpen
      ? '演示账号 · 按 Enter 直接登录，取消后保留底层草稿'
      : '当前已模拟「自助注册关闭」状态 · 已有账号仍可正常登录';
    $('#signinHint').classList.remove('ping');

    pendingAuthCallback = () => {
      state.signed = true;
      dlgReturnFocus.delete(signinDialog);
      signinDialog.close();
      syncAuthUI();
      if (location.hash === '#login') setHash('home');
      onAuthed();
    };
    openDialog(signinDialog, $('#signinSubmitBtn'));
  }

  $('#signinForm').addEventListener('submit', e => {
    e.preventDefault();
    pendingAuthCallback?.();
  });
  $('#signinCloseBtn').onclick = () => signinDialog.close();
  all('[data-auth-link]').forEach(b => {
    b.onclick = () => {
      const h = $('#signinHint');
      h.textContent = `「${b.dataset.authLink}」流程不在离线评审原型内，可直接点击上方「模拟登录」。`;
      h.classList.remove('ping');
      void h.offsetWidth;
      h.classList.add('ping');
    };
  });

  function openAccountMenu(anchor) {
    if (!state.signed) {
      requireAuth('', () => {
        const hasDraft = Boolean($('#homeInput').value.trim() || state.draftRefs.length);
        showToast(hasDraft ? '已登录为林一，草稿已保留，确认后再发送' : '已登录为林一');
        $('#homeInput').focus();
      });
      return;
    }
    openPopover(anchor, [
      { heading: '林一 · studio@example.com' },
      { label: '账号中心', sub: '个人资料、安全与外发设置', action: () => { state.accountSourceApp = state.app; navigate('account'); } },
      { label: state.app === 'crm' ? '切换到创意空间' : '切换到 CRM 经营台', action: () => $('#systemBridgeBtn').click() },
      'sep',
      { heading: '设计评审状态切换' },
      { label: '回访账号（有项目与资产）', checked: state.persona === 'returning', action: () => { state.persona = 'returning'; syncAuthUI(); showToast('已切换为回访账号视图'); } },
      { label: '新账号空态（保留公开示例）', checked: state.persona === 'new', action: () => { state.persona = 'new'; syncAuthUI(); showToast('已切换为新账号空态'); } },
      { label: '模拟「自助注册开放」', checked: state.registrationOpen, action: () => { state.registrationOpen = !state.registrationOpen; showToast(state.registrationOpen ? '已开启自助注册入口' : '已模拟关闭自助注册'); } },
      'sep',
      { label: root.dataset.theme === 'dark' ? '切换到浅色主题' : '切换到深色主题', action: () => toggleTheme() },
      { label: '退出登录', danger: true, action: confirmLogout }
    ], { align: 'start', preferTop: anchor === $('#sideAccountBtn') });
  }

  $('#sideAccountBtn').onclick = e => openAccountMenu(e.currentTarget);
  $('#mobileAccountBtn').onclick = e => openAccountMenu(e.currentTarget);

  function confirmLogout() {
    openConfirm({
      title: '退出登录？',
      bodyHTML: '<p>退出后会清空当前未发送的创作草稿，并返回创意空间访客首页。再次访问受保护页面需要重新登录。</p>',
      primaryLabel: '退出登录',
      dangerSolid: true,
      onPrimary: () => {
        if (state.canvasOpen) closeCanvas(false);
        state.signed = false;
        state.persona = 'returning';
        $('#homeInput').value = '';
        state.draftRefs = [];
        state.selectedSkill = '';
        state.selectedModel = '识图模型';
        syncComposer();
        switchApp('creative');
        navigate('home', { skipHash: true });
        setHash('');
        syncAuthUI();
        showToast('已退出登录，草稿已清空');
      }
    });
  }

  /* ---------- Production Account-Level Egress Notice (EgressNotice.tsx) ---------- */
  function ensureEgressConsent(onConfirmed) {
    if (state.egressGranted) {
      onConfirmed();
      return;
    }
    openConfirm({
      title: '发送前说明',
      bodyHTML:
        '<p>发送后，你的创作想法、所选技能与附带的参考图将发送至所选 AI 模型服务进行处理。</p>' +
        '<p>在本次离线设计评审原型中，不会真正外发数据、调用外部接口或产生费用；确认后将为你创建演示项目并打开画布与创作助手。</p>' +
        '<label class="egress-check"><input type="checkbox" id="egressLibBox" ' + (state.egressLibraryAccess ? 'checked' : '') + '><span>允许创作助手在需要时检索我的资产库</span></label>',
      primaryLabel: '同意并继续',
      secondaryLabel: '暂不发送',
      onPrimary: () => {
        const box = $('#egressLibBox');
        state.egressLibraryAccess = box ? box.checked : true;
        state.egressGranted = true;
        renderAccountCenter();
        onConfirmed();
      }
    });
  }

  function renderAccountCenter() {
    $('#accountBackLabel').textContent = state.accountSourceApp === 'crm' ? '返回 CRM 经营台' : '返回创意空间';
    $('#egressStatusText').textContent = state.egressGranted
      ? `已确认外发说明 · 助手检索资产库：${state.egressLibraryAccess ? '已允许' : '已关闭'}`
      : '尚未确认外发说明，首次发送创作请求前会进行明确提示。';
    setThemeDOM(root.dataset.theme);
  }

  $('#accountBackBtn').onclick = () => navigate(state.accountSourceApp === 'crm' ? 'crm' : 'home');
  $('#acctLogoutBtn').onclick = confirmLogout;
  $('#manageEgressBtn').onclick = () => {
    if (!state.egressGranted) {
      ensureEgressConsent(() => showToast('已确认外发说明'));
    } else {
      openConfirm({
        title: '外发说明与授权状态',
        bodyHTML:
          '<p>当前账号已确认 AI 外发说明（策略版本 v1）。可随时切换素材库检索权限或撤回同意。</p>' +
          '<label class="egress-check"><input type="checkbox" id="egressToggleBox" ' + (state.egressLibraryAccess ? 'checked' : '') + '><span>允许创作助手检索我的资产库</span></label>',
        primaryLabel: '保存设置',
        secondaryLabel: '撤回同意',
        onPrimary: () => {
          state.egressLibraryAccess = Boolean($('#egressToggleBox')?.checked);
          renderAccountCenter();
          showToast('已更新外发授权设置');
        },
        onSecondary: () => {
          state.egressGranted = false;
          renderAccountCenter();
          showToast('已撤回 AI 外发同意，下次发送前将重新确认');
        }
      });
    }
  };

  all('#acctThemeSeg .seg-btn').forEach(b => {
    b.onclick = () => toggleTheme(b.dataset.themeVal);
  });

  /* ========================================================================
     4. CREATIVE HOME, REAL NODE-MINIATURE COVERS & COMPOSER
     ======================================================================== */
  const homeInput = $('#homeInput');

  function timeGreeting() {
    const h = new Date().getHours();
    if (h < 6) return '夜深了';
    if (h < 11) return '早上好';
    if (h < 13) return '中午好';
    if (h < 18) return '下午好';
    return '晚上好';
  }

  // Real 16:10 node-miniature cover renderer (Production ProjectCover.tsx parity)
  function renderProjectCoverHTML(proj) {
    const b = getBoard(proj.id);
    const st = projectState(proj);
    const badge = st === 'wait'
      ? '<em class="pc-badge">等你确认</em>'
      : st === 'run'
        ? '<em class="pc-badge run">运行中</em>'
        : '';

    if (!b.nodes.length) {
      return `<span class="card-frame mini-cover"><span>空白画布</span>${badge}</span>`;
    }

    const minX = Math.min(...b.nodes.map(n => n.x));
    const minY = Math.min(...b.nodes.map(n => n.y));
    const maxX = Math.max(...b.nodes.map(n => n.x + n.w));
    const maxY = Math.max(...b.nodes.map(n => n.y + n.h));
    const spanX = Math.max(400, maxX - minX);
    const spanY = Math.max(260, maxY - minY);
    const pad = 10;
    const scale = Math.min((100 - pad * 2) / spanX, (100 - pad * 2) / spanY);
    const offX = (100 - spanX * scale) / 2;
    const offY = (100 - spanY * scale) / 2;

    const mapNode = n => ({
      l: offX + (n.x - minX) * scale,
      t: offY + (n.y - minY) * scale,
      w: Math.max(10, n.w * scale),
      h: Math.max(10, n.h * scale)
    });

    const posMap = new Map(b.nodes.map(n => [n.id, mapNode(n)]));
    const wirePaths = b.wires.map(w => {
      const a = posMap.get(w.from);
      const c = posMap.get(w.to);
      if (!a || !c) return '';
      const x1 = a.l + a.w, y1 = a.t + a.h / 2;
      const x2 = c.l, y2 = c.t + c.h / 2;
      const mx = Math.max(6, Math.abs(x2 - x1) * 0.45);
      return `<path d="M${x1} ${y1} C${x1 + mx} ${y1},${x2 - mx} ${y2},${x2} ${y2}" fill="none" stroke="var(--wire)" stroke-width="1.2" vector-effect="non-scaling-stroke"/>`;
    }).join('');

    const nodeHTML = b.nodes.slice(0, 6).map(n => {
      const m = posMap.get(n.id);
      if (n.kind === 'text') {
        return `<span class="mini-node txt" style="left:${m.l}%;top:${m.t}%;width:${m.w}%;height:${m.h}%"><i></i><i></i><i></i></span>`;
      }
      const src = n.src ? `<img alt="" src="${n.src}">` : '';
      return `<span class="mini-node" style="left:${m.l}%;top:${m.t}%;width:${m.w}%;height:${m.h}%">${src}</span>`;
    }).join('');

    return `<span class="card-frame mini-cover"><span class="mini-inner"><svg class="mini-wires" viewBox="0 0 100 100" preserveAspectRatio="none">${wirePaths}</svg>${nodeHTML}</span>${badge}</span>`;
  }

  function resizeHomeInput() {
    homeInput.style.height = 'auto';
    homeInput.style.height = Math.min(180, Math.max(58, homeInput.scrollHeight)) + 'px';
  }

  function syncComposer() {
    const tagsHost = $('#composerTags');
    tagsHost.replaceChildren();
    if (state.selectedSkill) {
      const sk = document.createElement('span');
      sk.className = 'skill-tag';
      sk.innerHTML = `${SVG.wand}<span>${esc(state.selectedSkill)}</span>`;
      const x = document.createElement('button');
      x.type = 'button';
      x.setAttribute('aria-label', '移除技能');
      x.innerHTML = SVG.x;
      x.onclick = () => { state.selectedSkill = ''; syncComposer(); };
      sk.append(x);
      tagsHost.append(sk);
    }
    for (const ref of state.draftRefs) {
      const chip = document.createElement('span');
      chip.className = 'draft-ref';
      chip.innerHTML = `<img alt="" src="${ref.src}"><span>${esc(ref.name)}</span>`;
      const x = document.createElement('button');
      x.type = 'button';
      x.setAttribute('aria-label', '移除参考图：' + ref.name);
      x.innerHTML = SVG.x;
      x.onclick = () => {
        state.draftRefs = state.draftRefs.filter(r => r.src !== ref.src);
        syncComposer();
      };
      chip.append(x);
      tagsHost.append(chip);
    }
    tagsHost.hidden = tagsHost.children.length === 0;
    resizeHomeInput();

    const hasContent = Boolean(homeInput.value.trim() || state.draftRefs.length);
    $('#homeSendBtn').disabled = !hasContent;

    const skillBtn = $('#skillBtn');
    skillBtn.classList.toggle('on', Boolean(state.selectedSkill));
    skillBtn.querySelector('span').textContent = state.selectedSkill ? '已选技能' : '技能';

    const modelObj = MODELS.find(m => m.name === state.selectedModel) || MODELS[0];
    $('#modelBtn span').textContent = modelObj.name;
    $('#effortBtn').hidden = !modelObj.reasoning;
    $('#effortBtn span').innerHTML = `<i class="effort-prefix" style="font-style:normal">思考：</i>${esc(state.reasoningEffort)}`;
  }

  function addDraftRef(item) {
    if (state.draftRefs.some(r => r.src === item.src)) {
      showToast('这张参考图已经添加过');
      return;
    }
    if (state.draftRefs.length >= 6) {
      showToast('最多添加 6 张参考图');
      return;
    }
    state.draftRefs.push({ name: item.name, src: item.src });
    syncComposer();
    homeInput.focus();
  }

  homeInput.addEventListener('input', () => {
    all('.sample-card.selected').forEach(x => x.classList.remove('selected'));
    syncComposer();
    // Production "/" slash skill picker
    if (homeInput.value === '/') {
      openPopover(homeInput, SKILLS.map(sk => ({
        label: '/' + sk.label,
        sub: sk.sub,
        checked: state.selectedSkill === sk.label,
        action: () => {
          state.selectedSkill = sk.label;
          homeInput.value = '';
          syncComposer();
          homeInput.focus();
        }
      })), { align: 'start', noAutoFocus: false });
    }
  });

  homeInput.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229) return;
    if (!e.shiftKey && e.key === 'Enter') {
      e.preventDefault();
      $('#homeSendBtn').click();
    }
  });

  // Composer drag-and-drop visual cue
  const homeComposer = $('#homeComposer');
  homeComposer.addEventListener('dragover', e => { e.preventDefault(); homeComposer.classList.add('drag-over'); $('#composerDropMask').hidden = false; });
  homeComposer.addEventListener('dragleave', e => { if (!homeComposer.contains(e.relatedTarget)) { homeComposer.classList.remove('drag-over'); $('#composerDropMask').hidden = true; } });
  homeComposer.addEventListener('drop', e => {
    e.preventDefault();
    homeComposer.classList.remove('drag-over');
    $('#composerDropMask').hidden = true;
    addDraftRef({ name: '柔纱动态', src: 'media/still2.jpg' });
    showToast('已以演示参考图模拟拖放加入');
  });

  $('#addRefBtn').onclick = e => {
    const picks = [
      { name: '海岸白屋', src: 'media/still1.jpg' },
      { name: '柔纱动态', src: 'media/still2.jpg' },
      { name: '暖光马蹄莲', src: 'media/still14.jpg' }
    ];
    openPopover(e.currentTarget, [
      { heading: '从示例快速添加参考图' },
      ...picks.map(p => ({
        label: p.name,
        checked: state.draftRefs.some(r => r.src === p.src),
        action: () => {
          if (state.draftRefs.some(r => r.src === p.src)) state.draftRefs = state.draftRefs.filter(r => r.src !== p.src);
          else addDraftRef(p);
          syncComposer();
        }
      })),
      'sep',
      { label: '从资产库选择', action: () => requireAuth('资产库', () => navigate('assets')) },
      { label: '上传本地文件', sub: '离线评审原型暂不上传真实文件', disabled: true }
    ], { align: 'start' });
  };

  $('#skillBtn').onclick = e => {
    openPopover(e.currentTarget, [
      ...SKILLS.map(sk => ({
        label: sk.label,
        sub: sk.sub,
        checked: state.selectedSkill === sk.label,
        action: () => { state.selectedSkill = sk.label; syncComposer(); homeInput.focus(); }
      })),
      'sep',
      { label: '不指定技能', checked: !state.selectedSkill, action: () => { state.selectedSkill = ''; syncComposer(); } }
    ], { align: 'start' });
  };

  $('#modelBtn').onclick = e => {
    openPopover(e.currentTarget, MODELS.map(m => ({
      label: m.name,
      sub: m.sub,
      checked: state.selectedModel === m.name,
      action: () => { state.selectedModel = m.name; syncComposer(); }
    })), { align: 'start' });
  };

  $('#effortBtn').onclick = e => {
    openPopover(e.currentTarget, ['低', '中', '高'].map(lv => ({
      label: '思考强度：' + lv,
      checked: state.reasoningEffort === lv,
      action: () => { state.reasoningEffort = lv; syncComposer(); }
    })), { align: 'start' });
  };

  function fillDraft(text, cardEl, skill = '') {
    const apply = () => {
      homeInput.value = text;
      if (skill) state.selectedSkill = skill;
      syncComposer();
      all('.sample-card.selected').forEach(x => x.classList.remove('selected'));
      cardEl?.classList.add('selected');
      homeInput.focus();
    };
    if (homeInput.value.trim() && homeInput.value.trim() !== text.trim()) {
      openConfirm({
        title: '替换当前想法？',
        bodyHTML: '<p>你已经写了一段想法。替换后原有文字将被覆盖，选择「保留原文」可继续编辑。</p>',
        primaryLabel: '替换草稿',
        secondaryLabel: '保留原文',
        onPrimary: apply
      });
    } else {
      apply();
    }
  }

  $('#quickDirectionBtn').onclick = () => fillDraft('从参考图里找出共同的光线、构图和色彩，整理成一份拍摄方向。', null, '参考整理与创作方向');

  $('#homeSendBtn').onclick = () => {
    if ($('#homeSendBtn').disabled) return;
    const text = homeInput.value.trim();
    if (!state.signed) {
      requireAuth('', () => {
        showToast('已登录为林一，草稿已保留，请确认无误后再发送');
        homeInput.focus();
      });
      return;
    }
    ensureEgressConsent(() => {
      // Production startProject behavior: auto-title from first 30 code points, create project, open canvas + openAgent!
      const firstLine = (text.split('\n').find(l => l.trim()) || '灵感新项目').trim();
      const cps = Array.from(firstLine);
      const title = cps.length > 20 ? cps.slice(0, 20).join('') + '…' : firstLine;
      const proj = {
        id: nextProjId++,
        name: title,
        arch: false,
        running: false,
        waiting: true,
        time: '刚刚编辑',
        thumb: state.draftRefs[0]?.src || '',
        preset: 'blank'
      };
      const board = { nodes: [], wires: [], undo: [], redo: [], chat: [] };
      state.draftRefs.forEach((ref, idx) => {
        board.nodes.push({
          id: 'n' + (++nextNodeUid),
          kind: 'image',
          title: ref.name,
          x: 240 + idx * 290,
          y: 220,
          w: 256,
          h: 320,
          src: ref.src,
          prompt: '',
          model: '识图生图',
          ratio: '3:4',
          quality: '2K',
          versions: [{ id: 'v1', src: ref.src, label: '参考原图', primary: true }],
          previewVer: 'v1'
        });
      });
      if (text) {
        board.nodes.push({
          id: 'n' + (++nextNodeUid),
          kind: 'text',
          title: '初始想法',
          x: 240,
          y: state.draftRefs.length ? 590 : 280,
          w: 320,
          h: 150,
          text
        });
      }
      const skillPrefix = state.selectedSkill ? `（技能：${state.selectedSkill}）` : '';
      board.chat.push(
        { role: 'user', text: (text || '基于附带参考图整理方向') + skillPrefix },
        {
          role: 'ai',
          think: `已为你新建项目「${title}」，并将草稿与 ${state.draftRefs.length} 张参考图落到画布上。离线原型不会调用外部模型或产生计费。`,
          text: '已把你的初始想法放到画布上，你可以直接拖动节点、连线建立参考关系，或继续在这里告诉我希望推进的机位与光影方向。'
        }
      );
      boardMap.set(proj.id, board);
      projects.unshift(proj);
      homeInput.value = '';
      state.draftRefs = [];
      state.selectedSkill = '';
      syncComposer();
      renderHome();
      openCanvas(proj.id, { openAgent: true });
      showToast(`已创建项目「${proj.name}」并展开创作助手`);
    });
  };

  all('[data-go]').forEach(btn => {
    btn.onclick = () => {
      const dest = btn.dataset.go;
      requireAuth(dest, () => {
        if (dest === '项目' || dest === '全部项目') navigate('projects');
        else if (dest === '资产库') navigate('assets');
        else if (dest === '外部助手') navigate('agents');
        else if (dest === '新建项目' || dest === '空白画布') createBlankProject();
      });
    };
  });
  $('[data-nav="home"]').onclick = () => {
    if (state.view === 'home' && state.app === 'creative') { closeMobileNav(); homeInput.focus(); }
    else navigate('home');
  };

  function renderHome() {
    const activeProjs = state.persona === 'new' ? [] : projects.filter(p => !p.arch);
    const runCount = activeProjs.filter(p => p.running && !p.waiting).length;
    const waitCount = activeProjs.filter(p => p.waiting).length;

    const greet = $('#homeGreet');
    greet.hidden = !state.signed;
    if (state.signed) {
      const parts = [];
      if (runCount) parts.push(`${runCount} 个项目在运行`);
      if (waitCount) parts.push(`${waitCount} 个等你确认`);
      greet.textContent = `${timeGreeting()}，林一${parts.length ? ' · ' + parts.join('，') : ''}`;
    }

    // Sidebar Recent List (max 5, strict wait > run 7px static dot)
    const rList = $('#recentList');
    rList.innerHTML = '<span class="glide-fill" aria-hidden="true"></span>';
    $('#recentWrap').hidden = !state.signed || !activeProjs.length;
    activeProjs.slice(0, 5).forEach(proj => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'recent-item';
      b.dataset.tip = proj.name;
      const st = projectState(proj);
      const dot = st ? `<i class="side-status-dot${st === 'run' ? ' run' : ''}" aria-label="${st === 'wait' ? '等你确认' : '运行中'}"></i>` : '';
      const img = proj.thumb ? `<img class="recent-thumb" alt="" src="${proj.thumb}">` : '<i class="recent-thumb blank" aria-hidden="true"></i>';
      b.innerHTML = `<span class="recent-thumb-wrap">${img}${dot}</span><span class="side-label">${esc(proj.name)}</span>`;
      b.onclick = () => openCanvas(proj.id);
      rList.append(b);
    });

    // Home Returning vs New Account vs Guest sections
    const showPersonal = state.signed;
    const showRecentAssets = state.signed && state.persona !== 'new';
    const showGallery = !state.signed || state.persona === 'new';

    $('#personalSection').hidden = !showPersonal;
    $('#recentAssetsSection').hidden = !showRecentAssets;
    $('#gallerySection').hidden = !showGallery;

    if (showPersonal) {
      const grid = $('#homeProjectsGrid');
      grid.replaceChildren();
      if (!activeProjs.length) {
        grid.innerHTML = '<div class="empty-state"><strong>还没有项目</strong><span>写下上面的想法，或从空白画布和下方公开示例开始。</span><div class="empty-actions"><button type="button" class="primary-btn compact" id="homeEmptyNewBtn">新建空白画布</button></div></div>';
        $('#homeEmptyNewBtn').onclick = createBlankProject;
      } else {
        activeProjs.slice(0, 4).forEach((proj, idx) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'sample-card stagger-item';
          btn.style.setProperty('--i', String(idx));
          btn.innerHTML = renderProjectCoverHTML(proj) + `<span class="card-caption">${esc(proj.name)}<small>${esc(proj.time)}</small></span>`;
          btn.onclick = () => openCanvas(proj.id);
          grid.append(btn);
        });
      }
    }

    if (showRecentAssets) {
      const strip = $('#homeAssetsStrip');
      strip.replaceChildren();
      const recents = assets.filter(a => !a.deleted && a.kind === 'image').sort((a, b) => b.order - a.order).slice(0, 8);
      recents.forEach(a => {
        const card = document.createElement('div');
        card.className = 'strip-tile';
        card.tabIndex = 0;
        card.setAttribute('role', 'button');
        card.setAttribute('aria-label', '查看资产：' + a.name);
        card.innerHTML = `<img alt="${esc(a.name)}" src="${a.src}"><button type="button" class="strip-ref-btn" aria-label="添加 ${esc(a.name)} 为参考图">+ 参考</button>`;
        card.onclick = e => {
          if (e.target.closest('.strip-ref-btn')) return;
          state.assetView = 'all';
          state.assetKind = 'all';
          clearAssetFilters(false);
          state.selectedAssetIds = new Set([a.id]);
          state.lastAssetAnchor = a.id;
          navigate('assets');
          state.inspectorOpen = true;
          renderAssets();
        };
        card.querySelector('.strip-ref-btn').onclick = e => {
          e.stopPropagation();
          addDraftRef({ name: a.name, src: a.src });
          showToast(`已将「${a.name}」加入上方参考图`);
        };
        strip.append(card);
      });
    }

    if (showGallery) {
      const gGrid = $('#galleryGrid');
      gGrid.replaceChildren();
      const slice = state.sampleSet ? WORKS.slice(4, 8) : WORKS.slice(0, 4);
      slice.forEach((w, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'sample-card stagger-item' + (homeInput.value.trim() === w.prompt ? ' selected' : '');
        btn.style.setProperty('--i', String(idx));
        btn.innerHTML =
          `<span class="card-frame"><img alt="${esc(w.name)}" src="${w.src}"><span class="use-fab">${SVG.arrowUpLeft}</span></span>` +
          `<span class="card-caption">${esc(w.name)}<small>${esc(w.type)}</small></span>`;
        btn.onclick = () => fillDraft(w.prompt, btn);
        gGrid.append(btn);
      });
    }
  }

  $('#swapGalleryBtn').onclick = e => {
    const btn = e.currentTarget;
    btn.classList.remove('spinning');
    void btn.offsetWidth;
    btn.classList.add('spinning');
    state.sampleSet = 1 - state.sampleSet;
    renderHome();
  };

  /* ========================================================================
     5. PROJECTS PAGE (Inline Rename + IME Guard + Undo Archive)
     ======================================================================== */
  function createBlankProject() {
    let name = '未命名项目';
    let n = 2;
    while (projects.some(p => p.name === name)) name = `未命名项目 ${n++}`;
    const proj = { id: nextProjId++, name, arch: false, running: false, waiting: false, time: '刚刚编辑', thumb: '', preset: 'blank' };
    projects.unshift(proj);
    if (state.persona === 'new') state.persona = 'returning';
    renderHome();
    if (state.view === 'projects') renderProjects();
    openCanvas(proj.id);
    showToast(`已新建空白项目「${proj.name}」`);
  }

  function renderProjects() {
    const grid = $('#projectsGrid');
    grid.replaceChildren();
    const q = $('#projSearch').value.trim();
    $('#projSearchClear').hidden = !q;
    const ql = q.toLowerCase();
    const isArch = state.projTab === 'archived';
    let list = projects.filter(p => p.arch === isArch && p.name.toLowerCase().includes(ql));
    const sortVal = state.projSort;
    if (sortVal === 'edited_asc') list = [...list].reverse();
    else if (sortVal === 'name') list = [...list].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));

    if (!list.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      if (q) {
        empty.innerHTML = `<strong>没有名称包含「${esc(q)}」的项目</strong><div class="empty-actions"><button type="button" class="soft-chip" id="clearProjSearchEmpty">清除搜索</button></div>`;
        grid.append(empty);
        $('#clearProjSearchEmpty').onclick = () => { $('#projSearch').value = ''; renderProjects(); $('#projSearch').focus(); };
      } else if (isArch) {
        empty.innerHTML = '<strong>还没有归档的项目</strong><span>归档后项目会留在这里，随时可以恢复。</span>';
        grid.append(empty);
      } else {
        empty.innerHTML = '<strong>还没有项目</strong><div class="empty-actions"><button type="button" class="primary-btn compact" id="emptyNewProjBtn">新建项目</button></div>';
        grid.append(empty);
        $('#emptyNewProjBtn').onclick = createBlankProject;
      }
      renderHome();
      return;
    }

    list.forEach((proj, idx) => {
      const card = document.createElement('article');
      card.className = 'proj-card stagger-item';
      card.style.setProperty('--i', String(idx));

      const coverBtn = document.createElement('button');
      coverBtn.type = 'button';
      coverBtn.className = 'proj-cover-btn';
      coverBtn.setAttribute('aria-label', '打开项目：' + proj.name);
      coverBtn.innerHTML = renderProjectCoverHTML(proj);
      coverBtn.onclick = () => openCanvas(proj.id);

      const foot = document.createElement('div');
      foot.className = 'proj-foot';
      const meta = document.createElement('div');
      meta.className = 'proj-meta';
      const titleEl = document.createElement('span');
      titleEl.className = 'proj-title';
      titleEl.textContent = proj.name;
      titleEl.title = proj.name;
      const timeEl = document.createElement('small');
      timeEl.textContent = (proj.arch ? '已归档 · ' : '') + proj.time;
      meta.append(titleEl, timeEl);

      const menuBtn = document.createElement('button');
      menuBtn.type = 'button';
      menuBtn.className = 'icon-btn sm proj-menu-btn';
      menuBtn.setAttribute('aria-label', '项目操作：' + proj.name);
      menuBtn.setAttribute('aria-haspopup', 'menu');
      menuBtn.setAttribute('aria-expanded', 'false');
      menuBtn.innerHTML = SVG.ellipsis;

      const startRename = () => {
        const input = document.createElement('input');
        input.className = 'inline-rename';
        input.maxLength = 200;
        input.value = proj.name;
        input.setAttribute('aria-label', '重命名项目');
        titleEl.replaceWith(input);
        let settled = false;
        const commit = val => {
          if (settled) return;
          settled = true;
          const clean = val.trim();
          if (clean && clean !== proj.name) {
            proj.name = clean;
            proj.time = '刚刚编辑';
            showToast(`已重命名为「${clean}」`);
          }
          renderProjects();
        };
        input.addEventListener('keydown', e => {
          if (e.isComposing) return;
          if (e.key === 'Enter') { e.preventDefault(); commit(input.value); }
          else if (e.key === 'Escape') { e.preventDefault(); commit(proj.name); }
        });
        input.addEventListener('blur', () => commit(input.value));
        input.focus();
        input.select();
      };

      const toggleArchive = (undoing = false) => {
        proj.arch = !proj.arch;
        renderProjects();
        if (undoing) showToast(`已撤销，保留「${proj.name}」`);
        else showToast(`${proj.arch ? '已归档' : '已恢复'}「${proj.name}」`, { actionLabel: '撤销', onAction: () => toggleArchive(true) });
      };

      menuBtn.onclick = e => {
        const items = [{ label: '打开', action: () => openCanvas(proj.id) }];
        if (proj.arch) {
          items.push({ label: '恢复', action: () => toggleArchive() });
        } else {
          items.push({ label: '重命名', action: startRename });
          items.push('sep');
          // Production guard: check running directly (even if badge says wait)
          items.push(proj.running
            ? { label: '归档', sub: '有任务在运行，结束后可归档', disabled: true }
            : { label: '归档', action: () => toggleArchive() });
        }
        openPopover(e.currentTarget, items);
      };

      foot.append(meta, menuBtn);
      card.append(coverBtn, foot);
      grid.append(card);
    });
    renderHome();
  }

  all('#projTabSeg .seg-btn').forEach(btn => {
    btn.onclick = () => {
      state.projTab = btn.dataset.val;
      all('#projTabSeg .seg-btn').forEach(b => {
        const on = b === btn;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', String(on));
      });
      syncSegmented($('#projTabSeg'), false);
      renderProjects();
    };
  });
  $('#projSearch').oninput = renderProjects;
  $('#projSearchClear').onclick = () => { $('#projSearch').value = ''; renderProjects(); $('#projSearch').focus(); };
  $('#projSearch').addEventListener('keydown', e => { if (e.key === 'Escape' && $('#projSearch').value) { e.preventDefault(); $('#projSearch').value = ''; renderProjects(); } });
  const PROJ_SORT_OPTS = [
    { value: 'edited_desc', label: '最近编辑' },
    { value: 'edited_asc', label: '最早编辑' },
    { value: 'name', label: '名称' }
  ];
  $('#projSort').onclick = e => {
    openPopover(e.currentTarget, PROJ_SORT_OPTS.map(o => ({
      label: o.label,
      checked: state.projSort === o.value,
      action: () => {
        state.projSort = o.value;
        $('#projSort .picker-label').textContent = o.label;
        renderProjects();
      }
    })), { listbox: true, align: 'end' });
  };
  $('#projNewBtn').onclick = createBlankProject;

  /* ========================================================================
     6. ASSET LIBRARY (Multi-Select, Marquee, BatchBar, Builtins, 12-Color, Drag)
     ======================================================================== */
  const FIXED_VIEWS = [
    { id: 'all', label: '全部', icon: SVG.layers },
    { id: 'unclassified', label: '未归类', icon: SVG.inbox },
    { id: 'favorites', label: '最爱', icon: SVG.heart },
    { id: 'recent', label: '最近添加', icon: SVG.clock },
    { id: 'trash', label: '回收站', icon: SVG.trash }
  ];

  function matchesAssetView(a, v) {
    if (v === 'trash') return a.deleted;
    if (a.deleted) return false;
    if (v === 'all') return true;
    if (v === 'unclassified') return !a.group;
    if (v === 'favorites') return a.fav;
    if (v === 'recent') return a.order >= 7;
    if (v.startsWith('g:')) return a.group === v.slice(2);
    return true;
  }

  function isBuiltinView() {
    return state.assetView === 'builtin-mat' || state.assetView === 'builtin-model';
  }

  function filterAssetList({ view, kind, q, sort, filters, ignoreKind = false }) {
    const kw = (q || '').trim().toLowerCase();
    const f = filters;
    let list = assets.filter(a => {
      if (!matchesAssetView(a, view)) return false;
      if (!ignoreKind && kind !== 'all' && a.kind !== kind) return false;
      if (kw) {
        const gName = groups.find(g => g.id === a.group)?.name || '未归类';
        const hay = [a.name, a.desc, a.body, a.domain, a.url, a.identity, a.appearance, gName, ...a.tags].filter(Boolean).join(' ').toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      if (f.color && a.swatch !== f.color && a.tone !== f.color) return false;
      if (f.shape && a.shape !== f.shape) return false;
      if (f.rating) {
        if (f.rating === 'unrated' && a.stars > 0) return false;
        if (f.rating !== 'unrated' && a.stars < Number(f.rating)) return false;
      }
      if (f.tags.length) {
        if (f.tagMode === 'all' ? !f.tags.every(t => a.tags.includes(t)) : !f.tags.some(t => a.tags.includes(t))) return false;
      }
      return true;
    });
    list.sort((a, b) => b.order - a.order);
    if (sort === 'oldest') list.reverse();
    else if (sort === 'name') list.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    else if (sort === 'rating') list.sort((a, b) => b.stars - a.stars || b.order - a.order);
    return list;
  }

  function getFilteredAssets(ignoreKind = false) {
    return filterAssetList({
      view: state.assetView,
      kind: state.assetKind,
      q: $('#assetSearch').value,
      sort: state.assetSort,
      filters: state.assetFilters,
      ignoreKind
    });
  }

  function clearAssetFilters(redraw = true) {
    state.assetKind = 'all';
    state.assetFilters = { color: '', colorHex: '', shape: '', rating: '', tags: [], tagMode: 'any' };
    $('#assetSearch').value = '';
    if (redraw) renderAssets();
  }

  function selectAssetView(v) {
    state.assetView = v;
    state.selectedAssetIds.clear();
    clearAssetFilters(false);
    if (!isBuiltinView()) {
      const list = getFilteredAssets(false);
      if (list.length) state.selectedAssetIds.add(list[0].id);
    }
    renderAssets();
  }

  function renderStarsHTML(score, editable = false) {
    return '<div class="stars">' + [1, 2, 3, 4, 5].map(v => {
      const lit = score >= v - 0.5;
      return editable
        ? `<button type="button" data-star="${v}" class="${lit ? 'lit' : ''}" aria-label="评为 ${v} 星" aria-pressed="${lit}">${SVG.star}</button>`
        : `<span class="${lit ? 'lit' : ''}">${SVG.star}</span>`;
    }).join('') + '</div>';
  }

  function renderLibraryTree() {
    const fixedHost = $('#libTreeFixed');
    fixedHost.replaceChildren();
    FIXED_VIEWS.forEach(v => {
      const cnt = assets.filter(a => matchesAssetView(a, v.id)).length;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tree-item' + (state.assetView === v.id ? ' active' : '');
      b.innerHTML = `${v.icon}<span>${v.label}</span><span class="tree-cnt">${cnt || (v.id === 'all' ? '0' : '')}</span>`;
      b.onclick = () => selectAssetView(v.id);
      fixedHost.append(b);
    });

    const biHost = $('#libTreeBuiltin');
    biHost.replaceChildren();
    [
      { id: 'builtin-mat', label: '内置材质', icon: SVG.blend, cnt: BUILTIN_MATERIALS.length },
      { id: 'builtin-model', label: '内置模型', icon: SVG.box, cnt: BUILTIN_MODELS.length }
    ].forEach(bi => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tree-item' + (state.assetView === bi.id ? ' active' : '');
      b.innerHTML = `${bi.icon}<span>${bi.label}</span><span class="tree-cnt">${bi.cnt}</span>`;
      b.onclick = () => selectAssetView(bi.id);
      biHost.append(b);
    });

    const gHost = $('#libTreeGroups');
    gHost.replaceChildren();
    groups.forEach(g => {
      const vid = 'g:' + g.id;
      const cnt = assets.filter(a => matchesAssetView(a, vid)).length;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tree-item' + (state.assetView === vid ? ' active' : '');
      b.dataset.dropGroup = g.id;
      b.innerHTML = `${SVG.folder}<span>${esc(g.name)}</span><span class="tree-cnt">${cnt || ''}</span>`;
      b.onclick = () => selectAssetView(vid);
      // Production Drag-to-Group support!
      b.addEventListener('dragover', e => { e.preventDefault(); b.classList.add('drop-target'); });
      b.addEventListener('dragleave', () => b.classList.remove('drop-target'));
      b.addEventListener('drop', e => {
        e.preventDefault();
        b.classList.remove('drop-target');
        const raw = e.dataTransfer.getData('text/eurika-assets');
        if (!raw) return;
        const ids = raw.split(',').map(Number).filter(n => !Number.isNaN(n));
        ids.forEach(id => { const item = assets.find(x => x.id === id); if (item) item.group = g.id; });
        renderAssets();
        showToast(`已将 ${ids.length} 项归入「${g.name}」`);
      });
      gHost.append(b);
    });

    const tHost = $('#libTreeTags');
    tHost.replaceChildren();
    allTags.forEach(t => {
      const cnt = assets.filter(a => !a.deleted && a.tags.includes(t.name)).length;
      const active = state.assetFilters.tags.includes(t.name);
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tree-item' + (active ? ' active' : '');
      b.innerHTML = `<i class="tag-dot" style="background:${t.color}"></i><span>${esc(t.name)}</span><span class="tree-cnt">${cnt || ''}</span>`;
      b.onclick = () => {
        if (isBuiltinView()) state.assetView = 'all';
        if (active) state.assetFilters.tags = state.assetFilters.tags.filter(x => x !== t.name);
        else state.assetFilters.tags.push(t.name);
        renderAssets();
      };
      tHost.append(b);
    });

    // Mobile custom view picker label sync
    const curViewLabel = FIXED_VIEWS.find(v => v.id === state.assetView)?.label
      || (state.assetView === 'builtin-mat' ? '内置材质' : state.assetView === 'builtin-model' ? '内置模型' : null)
      || groups.find(g => 'g:' + g.id === state.assetView)?.name
      || '全部';
    $('#mobileAssetViewSelect .picker-label').textContent = curViewLabel;

    const activeTotal = assets.filter(a => !a.deleted).length;
    $('#quotaSummary').textContent = `${activeTotal} 项 · 已用 ${activeTotal * 16} MB / 20 GB`;
  }

  $('#mobileAssetViewSelect').onclick = e => {
    const items = [
      ...FIXED_VIEWS.map(v => ({
        label: v.label, icon: v.icon, checked: state.assetView === v.id,
        action: () => selectAssetView(v.id)
      })),
      'sep',
      { heading: '内置库' },
      { label: '内置材质', icon: SVG.blend, checked: state.assetView === 'builtin-mat', action: () => selectAssetView('builtin-mat') },
      { label: '内置模型', icon: SVG.box, checked: state.assetView === 'builtin-model', action: () => selectAssetView('builtin-model') },
      ...(groups.length ? ['sep', { heading: '分组' }, ...groups.map(g => ({
        label: g.name, icon: SVG.folder, checked: state.assetView === 'g:' + g.id,
        action: () => selectAssetView('g:' + g.id)
      }))] : [])
    ];
    openPopover(e.currentTarget, items, { listbox: true, align: 'end' });
  };
  $('#addGroupBtn').onclick = () => {
    const gHost = $('#libTreeGroups');
    if (gHost.querySelector('.inline-rename')) return;
    const input = document.createElement('input');
    input.className = 'inline-rename';
    input.placeholder = '输入分组名称…';
    input.maxLength = 40;
    gHost.prepend(input);
    let done = false;
    const commit = val => {
      if (done) return; done = true;
      const name = val.trim();
      input.remove();
      if (name && !groups.some(g => g.name === name)) {
        groups.push({ id: 'g-' + Date.now(), name });
        renderLibraryTree();
        showToast(`已新建分组「${name}」`);
      }
    };
    input.addEventListener('keydown', e => {
      if (e.isComposing) return;
      if (e.key === 'Enter') { e.preventDefault(); commit(input.value); }
      else if (e.key === 'Escape') { e.preventDefault(); commit(''); }
    });
    input.addEventListener('blur', () => commit(input.value));
    input.focus();
  };

  function renderActiveFilterPills() {
    const host = $('#activePills');
    host.replaceChildren();
    const f = state.assetFilters;
    const q = $('#assetSearch').value.trim();
    const add = (label, onRemove, hex = '') => {
      const sp = document.createElement('span');
      sp.className = 'filter-pill';
      if (hex) sp.innerHTML = `<i class="swatch-dot" style="background:${hex}"></i>`;
      const tx = document.createElement('span');
      tx.textContent = label;
      const x = document.createElement('button');
      x.type = 'button';
      x.setAttribute('aria-label', '移除条件：' + label);
      x.innerHTML = SVG.x;
      x.onclick = onRemove;
      sp.append(tx, x);
      host.append(sp);
    };
    if (state.assetKind !== 'all') {
      const kn = ASSET_KIND_LABEL[state.assetKind] || state.assetKind;
      add('类型：' + kn, () => { state.assetKind = 'all'; renderAssets(); });
    }
    if (f.color) add('颜色：' + f.color, () => { f.color = ''; f.colorHex = ''; renderAssets(); }, f.colorHex);
    if (f.shape) add('画幅：' + f.shape, () => { f.shape = ''; renderAssets(); });
    if (f.rating) add('评分：' + (f.rating === 'unrated' ? '未评分' : `${f.rating} 星以上`), () => { f.rating = ''; renderAssets(); });
    f.tags.forEach(t => add('标签：' + t, () => { f.tags = f.tags.filter(x => x !== t); renderAssets(); }));
    if (f.tags.length > 1) {
      const modeBtn = document.createElement('button');
      modeBtn.type = 'button';
      modeBtn.className = 'filter-chip';
      modeBtn.textContent = f.tagMode === 'all' ? '同时满足' : '满足任一';
      modeBtn.onclick = () => { f.tagMode = f.tagMode === 'all' ? 'any' : 'all'; renderAssets(); };
      host.append(modeBtn);
    }
    if (q) add(`“${q}”`, () => { $('#assetSearch').value = ''; renderAssets(); });

    const any = host.children.length > 0;
    host.hidden = !any;
    if (any) {
      const clr = document.createElement('button');
      clr.type = 'button';
      clr.className = 'link-btn';
      clr.textContent = '清除全部';
      clr.onclick = () => clearAssetFilters(true);
      host.append(clr);
    }
    return any;
  }

  function renderBatchBar() {
    const bar = $('#batchBar');
    const selected = assets.filter(a => state.selectedAssetIds.has(a.id));
    if (isBuiltinView() || selected.length < 2) {
      bar.hidden = true;
      syncToastFloor();
      return;
    }
    bar.hidden = false;
    $('#batchCount').textContent = `已选 ${selected.length} 项`;
    const host = $('#batchActions');
    host.replaceChildren();
    const inTrash = state.assetView === 'trash';

    const addBtn = (label, onClick, danger = false) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      if (danger) b.className = 'danger';
      b.onclick = onClick;
      host.append(b);
    };

    if (inTrash) {
      addBtn('恢复', () => {
        selected.forEach(a => { a.deleted = false; });
        state.selectedAssetIds.clear();
        renderAssets();
        showToast(`已恢复 ${selected.length} 项素材`);
      });
      addBtn('永久删除', () => {
        openConfirm({
          title: `永久删除 ${selected.length} 项素材？`,
          bodyHTML: '<p>永久删除后将无法恢复，请确认不再需要这些素材。</p>',
          primaryLabel: '永久删除',
          dangerSolid: true,
          onPrimary: () => {
            selected.forEach(a => {
              const i = assets.indexOf(a);
              if (i >= 0) assets.splice(i, 1);
            });
            state.selectedAssetIds.clear();
            renderAssets();
            showToast(`已永久删除 ${selected.length} 项素材`);
          }
        });
      }, true);
    } else {
      addBtn('归入分组', e => {
        openPopover(e.currentTarget, [
          { label: '未归类', action: () => { selected.forEach(a => { a.group = ''; }); renderAssets(); showToast(`已将 ${selected.length} 项设为未归类`); } },
          ...groups.map(g => ({
            label: g.name,
            action: () => { selected.forEach(a => { a.group = g.id; }); renderAssets(); showToast(`已将 ${selected.length} 项归入「${g.name}」`); }
          }))
        ], { preferTop: true, align: 'start' });
      });
      addBtn('打标签', e => {
        openPopover(e.currentTarget, allTags.map(t => ({
          label: t.name,
          checked: selected.every(a => a.tags.includes(t.name)),
          action: () => {
            const allHave = selected.every(a => a.tags.includes(t.name));
            selected.forEach(a => {
              if (allHave) a.tags = a.tags.filter(x => x !== t.name);
              else if (!a.tags.includes(t.name)) a.tags.push(t.name);
            });
            renderAssets(true);
          }
        })), { preferTop: true, align: 'start' });
      });
      addBtn('评分', e => {
        openPopover(e.currentTarget, [5, 4, 3, 2, 1, 0].map(v => ({
          label: v ? `统一评为 ${v} 星` : '清除评分',
          action: () => { selected.forEach(a => { a.stars = v; }); renderAssets(true); showToast(v ? `已将 ${selected.length} 项评为 ${v} 星` : '已清除所选评分'); }
        })), { preferTop: true, align: 'start' });
      });
      const allFav = selected.every(a => a.fav);
      addBtn(allFav ? '取消最爱' : '加入最爱', () => {
        selected.forEach(a => { a.fav = !allFav; });
        renderAssets(true);
        showToast(allFav ? `已将 ${selected.length} 项移出最爱` : `已将 ${selected.length} 项加入最爱`);
      });
      addBtn('移入回收站', () => {
        const snapshot = [...selected];
        snapshot.forEach(a => { a.deleted = true; });
        state.selectedAssetIds.clear();
        renderAssets();
        showToast(`已将 ${snapshot.length} 项移入回收站`, {
          actionLabel: '撤销',
          onAction: () => { snapshot.forEach(a => { a.deleted = false; }); renderAssets(); }
        });
      }, true);
    }
    syncToastFloor();
  }
  $('#batchClearBtn').onclick = () => { state.selectedAssetIds.clear(); renderAssets(true); };

  function renderInspector() {
    const shell = $('#assetsView');
    const ins = $('#libInspector');
    const hide = isBuiltinView() || !state.inspectorOpen;
    shell.classList.toggle('hide-ins', hide);
    const toggleBtn = $('#toggleInsBtn');
    toggleBtn.classList.toggle('active', !hide);
    toggleBtn.setAttribute('aria-pressed', String(!hide));
    toggleBtn.hidden = isBuiltinView();
    if (isBuiltinView()) return;

    const selected = assets.filter(a => state.selectedAssetIds.has(a.id));
    ins.innerHTML = `<div class="ins-head"><span>检查器</span><button type="button" class="icon-btn xs" id="closeInsBtn" aria-label="收起检查器" title="收起检查器">${SVG.panelRightClose}</button></div>`;
    $('#closeInsBtn').onclick = () => { state.inspectorOpen = false; renderInspector(); };

    if (!selected.length) {
      ins.insertAdjacentHTML('beforeend',
        '<div class="ins-empty"><strong>未选中素材</strong>' +
        '<p>点选查看并编辑详情；⌘/Ctrl 或 Shift 点击、在空白处拖拽可框选多项。</p>' +
        '<p style="margin-top:8px">快捷键：1–5 评分 · 0 清除 · ⌘A 全选 · / 搜索 · Esc 取消选中</p>' +
        '<p style="margin-top:6px">可将任意卡片直接拖拽到左侧分组归类。</p></div>');
      return;
    }

    // Multi-Select Inspector (Production 3-card fan + .partial tags!)
    if (selected.length > 1) {
      const fanImgs = selected.filter(a => a.src).slice(0, 3);
      const fan = fanImgs.length
        ? fanImgs.map(a => `<img alt="" src="${a.src}">`).join('')
        : `<div class="tile-face-card" style="width:100%;height:100%;place-content:center;text-align:center"><b>${selected.length} 项素材</b></div>`;
      const sameScore = selected.every(a => a.stars === selected[0].stars) ? selected[0].stars : 0;
      const presentTags = allTags.filter(t => selected.some(a => a.tags.includes(t.name)));
      ins.insertAdjacentHTML('beforeend',
        `<div class="multi-stack">${fan}</div>` +
        `<div style="font-size:15px;font-weight:550;color:var(--ink-strong);margin-bottom:4px">已选 ${selected.length} 项</div>` +
        `<div class="ins-label"><span>批量评分${sameScore ? '' : '（各不相同，点选后统一）'}</span></div>` +
        `<div class="ins-rate-row">${renderStarsHTML(sameScore, true)}</div>` +
        `<div class="ins-label"><span>标签（半透明表示仅部分素材拥有）</span></div>` +
        `<div class="ins-chips" id="multiTagChips"></div>`
      );
      all('.ins-rate-row [data-star]', ins).forEach(b => {
        b.onclick = () => {
          const v = Number(b.dataset.star);
          selected.forEach(a => { a.stars = sameScore === v ? 0 : v; });
          renderAssets(true);
        };
      });
      const wrap = $('#multiTagChips');
      presentTags.forEach(t => {
        const allHave = selected.every(a => a.tags.includes(t.name));
        const sp = document.createElement('span');
        sp.className = 'ins-tag' + (allHave ? '' : ' partial');
        const go = document.createElement('button');
        go.type = 'button'; go.className = 'tag-go'; go.textContent = t.name;
        go.title = allHave ? '已全部拥有' : '点击为其余选中项补齐此标签';
        go.onclick = () => {
          if (!allHave) {
            selected.forEach(a => { if (!a.tags.includes(t.name)) a.tags.push(t.name); });
            renderAssets(true);
            showToast(`已为全部 ${selected.length} 项补齐标签「${t.name}」`);
          }
        };
        const rm = document.createElement('button');
        rm.type = 'button'; rm.className = 'tag-x'; rm.innerHTML = SVG.x;
        rm.setAttribute('aria-label', '从全部选中项移除标签：' + t.name);
        rm.onclick = () => {
          selected.forEach(a => { a.tags = a.tags.filter(x => x !== t.name); });
          renderAssets(true);
        };
        sp.append(go, rm);
        wrap.append(sp);
      });
      return;
    }

    // Single Selection Inspector
    const a = selected[0];
    const ro = a.deleted;
    const gName = groups.find(g => g.id === a.group)?.name || '未归类';
    const kindLabel = ASSET_KIND_LABEL[a.kind] || '图片';
    const previewMarkup = isVisualAsset(a)
      ? `<img id="insPreviewImg" alt="${esc(a.name)}" src="${a.src}">`
      : `<div id="insPreviewImg" style="cursor:pointer">${renderTileFaceHTML(a, false)}</div>`;
    const dimRow = a.w && a.h
      ? `<dt>尺寸</dt><dd>${a.w} × ${a.h}${a.shape ? ' · ' + a.shape : ''}</dd>`
      : (a.duration ? `<dt>时长</dt><dd>${esc(a.duration)}</dd>` : (a.domain ? `<dt>域名</dt><dd>${esc(a.domain)}</dd>` : ''));

    ins.insertAdjacentHTML('beforeend',
      `<div class="ins-preview">${previewMarkup}</div>` +
      `<input class="ins-title" id="insTitleInput" aria-label="标题" maxlength="200"${ro ? ' disabled' : ''}>` +
      `<div class="ins-rate-row">${renderStarsHTML(a.stars, true)}` +
      `<button type="button" class="fav-pill${a.fav ? ' is-fav' : ''}" id="insFavBtn" aria-pressed="${a.fav}"${ro ? ' disabled' : ''}>${SVG.heart}<span>${a.fav ? '已收藏' : '最爱'}</span></button></div>` +
      `<div class="ins-label"><label for="insDescArea">备注</label><span class="tabular" id="insDescLen">${(a.desc || '').length} / 1000</span></div>` +
      `<textarea class="ins-desc" id="insDescArea" maxlength="1000" placeholder="记录拍摄思路、光线或用途…"${ro ? ' disabled' : ''}></textarea>` +
      (a.palette?.length ? `<div class="ins-label"><span>主色 · 点击按相近色筛选</span></div><div class="swatches" id="insSwatches"></div>` : '') +
      `<div class="ins-label"><span>分组</span></div><div class="ins-chips" id="insGroupChips"></div>` +
      `<div class="ins-label"><span>标签</span></div><div class="ins-chips" id="insTagChips"></div>` +
      `<dl class="ins-props"><dt>类型</dt><dd>${kindLabel}</dd>${dimRow}${a.sizeBytes ? `<dt>大小</dt><dd>${esc(a.sizeBytes)}</dd>` : ''}<dt>添加于</dt><dd>${esc(a.added)}</dd></dl>` +
      `<div class="ins-actions" id="insActions"></div>`
    );

    const prevImg = $('#insPreviewImg');
    prevImg.onclick = () => openAssetLightbox(a.id, prevImg);

    const titleIn = $('#insTitleInput');
    titleIn.value = a.name;
    const saveTitle = () => {
      const c = titleIn.value.trim();
      if (c && c !== a.name) {
        a.name = c;
        const tile = $(`.asset-tile[data-id="${a.id}"] .tile-meta > span`);
        if (tile) tile.textContent = c;
        renderHome();
      } else titleIn.value = a.name;
    };
    titleIn.addEventListener('keydown', e => {
      if (e.isComposing) return;
      if (e.key === 'Enter') { e.preventDefault(); titleIn.blur(); }
      else if (e.key === 'Escape') { e.preventDefault(); titleIn.value = a.name; titleIn.blur(); }
    });
    titleIn.addEventListener('blur', saveTitle);

    const descEl = $('#insDescArea');
    descEl.value = a.desc;
    descEl.oninput = () => { a.desc = descEl.value; $('#insDescLen').textContent = `${a.desc.length} / 1000`; };

    all('.ins-rate-row [data-star]', ins).forEach(b => {
      b.disabled = ro;
      b.onclick = () => {
        const v = Number(b.dataset.star);
        a.stars = a.stars === v ? 0 : v;
        renderAssets(true);
      };
    });

    $('#insFavBtn').onclick = () => {
      a.fav = !a.fav;
      renderAssets(true);
      if (state.assetView === 'favorites' && !a.fav) {
        showToast(`已将「${a.name}」移出最爱`, { actionLabel: '撤销', onAction: () => { a.fav = true; renderAssets(); } });
      }
    };

    const swHost = $('#insSwatches');
    if (swHost && a.palette?.length) {
      a.palette.forEach(hex => {
        const b = document.createElement('button');
        b.type = 'button';
        b.style.background = hex;
        b.title = `按相近颜色筛选（${a.swatch}）`;
        b.onclick = () => {
          state.assetFilters.color = a.swatch;
          state.assetFilters.colorHex = hex;
          renderAssets();
        };
        swHost.append(b);
      });
    }

    const gBtn = document.createElement('button');
    gBtn.type = 'button';
    gBtn.className = 'soft-chip sm';
    gBtn.disabled = ro;
    gBtn.setAttribute('aria-haspopup', 'menu');
    gBtn.innerHTML = `${SVG.folder}<span>${esc(gName)}</span>${SVG.chevDown}`;
    gBtn.onclick = e => {
      openPopover(e.currentTarget, [
        { label: '未归类', checked: !a.group, action: () => { a.group = ''; renderAssets(); } },
        ...groups.map(g => ({
          label: g.name,
          checked: a.group === g.id,
          action: () => { a.group = g.id; renderAssets(); showToast(`已归入「${g.name}」`); }
        }))
      ]);
    };
    $('#insGroupChips').append(gBtn);

    const tWrap = $('#insTagChips');
    a.tags.forEach(t => {
      const sp = document.createElement('span');
      sp.className = 'ins-tag';
      const go = document.createElement('button');
      go.type = 'button'; go.className = 'tag-go'; go.textContent = t;
      go.onclick = () => {
        if (!state.assetFilters.tags.includes(t)) state.assetFilters.tags.push(t);
        renderAssets();
      };
      sp.append(go);
      if (!ro) {
        const rm = document.createElement('button');
        rm.type = 'button'; rm.className = 'tag-x'; rm.innerHTML = SVG.x;
        rm.setAttribute('aria-label', '移除标签：' + t);
        rm.onclick = () => { a.tags = a.tags.filter(x => x !== t); renderAssets(true); };
        sp.append(rm);
      }
      tWrap.append(sp);
    });
    if (!ro) {
      const addT = document.createElement('button');
      addT.type = 'button'; addT.className = 'soft-chip sm';
      addT.setAttribute('aria-haspopup', 'menu');
      addT.innerHTML = `${SVG.plus}<span>标签</span>`;
      addT.onclick = e => {
        openPopover(e.currentTarget, allTags.map(t => ({
          label: t.name,
          checked: a.tags.includes(t.name),
          action: () => {
            if (a.tags.includes(t.name)) a.tags = a.tags.filter(x => x !== t.name);
            else a.tags.push(t.name);
            renderAssets(true);
          }
        })));
      };
      tWrap.append(addT);
    }

    const acts = $('#insActions');
    const viewBtn = document.createElement('button');
    viewBtn.type = 'button'; viewBtn.textContent = '查看大图';
    viewBtn.onclick = () => openAssetLightbox(a.id, prevImg);
    acts.append(viewBtn);

    if (!ro && isCanvasPlaceable(a)) {
      const putBtn = document.createElement('button');
      putBtn.type = 'button'; putBtn.textContent = '放入项目…';
      putBtn.onclick = e => {
        openPopover(e.currentTarget, projects.filter(p => !p.arch).slice(0, 5).map(p => ({
          label: p.name,
          action: () => {
            placeAssetsIntoBoard(getBoard(p.id), [a], { x: 420, y: 240 });
            showToast(`已将「${a.name}」放入项目「${p.name}」`, { actionLabel: '打开画布', onAction: () => openCanvas(p.id) });
          }
        })), { preferTop: true });
      };
      acts.append(putBtn);
    }

    const trBtn = document.createElement('button');
    trBtn.type = 'button';
    if (ro) {
      trBtn.textContent = '恢复素材';
      trBtn.onclick = () => { a.deleted = false; state.selectedAssetIds.clear(); renderAssets(); showToast(`已恢复「${a.name}」`); };
    } else {
      trBtn.className = 'danger'; trBtn.textContent = '移入回收站';
      trBtn.onclick = () => {
        a.deleted = true;
        state.selectedAssetIds.delete(a.id);
        renderAssets();
        showToast(`已移入回收站「${a.name}」`, { actionLabel: '撤销', onAction: () => { a.deleted = false; state.selectedAssetIds = new Set([a.id]); renderAssets(); } });
      };
    }
    acts.append(trBtn);
  }

  function assetMetaLine(x) {
    const k = ASSET_KIND_LABEL[x.kind] || '图片';
    if (x.w && x.h) return `${k} · ${x.w} × ${x.h}${x.shape ? ' · ' + x.shape : ''}`;
    if (x.duration) return `${k} · ${x.duration}`;
    if (x.domain) return `${k} · ${x.domain}`;
    return k;
  }

  function openAssetLightbox(assetId, sourceImgEl, customList = null, opts = {}) {
    const list = customList || getFilteredAssets(false);
    const idx = Math.max(0, list.findIndex(x => x.id === assetId));
    openLightbox(list.map(x => ({
      assetId: x.id,
      src: x.src,
      title: x.name,
      meta: assetMetaLine(x)
    })), idx, sourceImgEl, { showInfo: true, ...opts });
  }

  function renderAssets(keepInspectorFocus = false) {
    renderLibraryTree();
    const builtin = isBuiltinView();
    const inTrash = state.assetView === 'trash';

    $('#trashBar').hidden = !inTrash;
    $('#assetKindBar').hidden = builtin;
    $('#assetFilterBar').hidden = builtin;
    $('#activePills').hidden = builtin;

    const wall = $('#assetWall');
    wall.replaceChildren();
    wall.classList.toggle('is-grid', state.assetLayout === 'grid');

    if (builtin) {
      const items = state.assetView === 'builtin-mat' ? BUILTIN_MATERIALS : BUILTIN_MODELS;
      const vLabel = state.assetView === 'builtin-mat' ? '内置材质' : '内置模型';
      $('#assetViewHeading .view-name').textContent = vLabel;
      $('#assetViewCount').textContent = `${items.length} 项 · 只读内置库`;
      items.forEach((it, idx) => {
        const tile = document.createElement('div');
        tile.className = 'asset-tile stagger-item';
        tile.style.setProperty('--i', String(idx));
        tile.tabIndex = 0;
        tile.innerHTML = `<div class="tile-media"><img alt="${esc(it.name)}" src="${it.src}" style="aspect-ratio:1"><button type="button" class="tile-zoom" aria-label="查看大图">${SVG.zoom}</button></div><div class="tile-meta"><span>${esc(it.name)}</span><span style="color:var(--mute);font-size:11px">${esc(it.meta)}</span></div>`;
        const openIt = () => openLightbox(items.map(x => ({
          src: x.src,
          title: x.name,
          meta: x.meta,
          builtinSpec: { kindLabel: vLabel }
        })), idx, tile.querySelector('img'), { showInfo: true });
        tile.onclick = openIt;
        wall.append(tile);
      });
      renderBatchBar();
      renderInspector();
      return;
    }

    const baseList = getFilteredAssets(true);
    const list = getFilteredAssets(false);
    const hasFilters = renderActiveFilterPills();
    $('#assetSearchClear').hidden = !$('#assetSearch').value.trim();

    const viewLabel = FIXED_VIEWS.find(v => v.id === state.assetView)?.label
      || groups.find(g => 'g:' + g.id === state.assetView)?.name
      || '全部';
    $('#assetViewHeading .view-name').textContent = viewLabel;
    $('#assetViewCount').textContent = `${list.length} 项`;

    // Sync kind segmented counts dynamically
    const counts = {
      all: baseList.length,
      image: baseList.filter(a => a.kind === 'image').length,
      character: baseList.filter(a => a.kind === 'character').length,
      hdri: baseList.filter(a => a.kind === 'hdri').length,
      pose: baseList.filter(a => a.kind === 'pose').length,
      text: baseList.filter(a => a.kind === 'text').length,
      link: baseList.filter(a => a.kind === 'link').length,
      audio: baseList.filter(a => a.kind === 'audio').length
    };
    all('#kindSeg .seg-btn').forEach(b => {
      const k = b.dataset.kind;
      const on = state.assetKind === k;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
      b.querySelector('em').textContent = String(counts[k] ?? 0);
    });
    syncSegmented($('#kindSeg'), true);

    // Adaptive color/shape filters (production rule: hidden for hdri/pose/character/text/link/audio)
    const hideVisualFlts = ['hdri', 'pose', 'character', 'text', 'link', 'audio'].includes(state.assetKind);
    $('[data-flt="color"]').hidden = hideVisualFlts;
    $('[data-flt="shape"]').hidden = hideVisualFlts;

    // Sync filter chip labels
    const flt = state.assetFilters;
    $('[data-flt="color"]').classList.toggle('on', Boolean(flt.color));
    $('[data-flt="color"] span').textContent = flt.color || '颜色';
    $('[data-flt="shape"]').classList.toggle('on', Boolean(flt.shape));
    $('[data-flt="shape"] span').textContent = flt.shape || '画幅';
    $('[data-flt="rating"]').classList.toggle('on', Boolean(flt.rating));
    $('[data-flt="rating"] span').textContent = flt.rating ? (flt.rating === 'unrated' ? '未评分' : `${flt.rating}星+`) : '评分';
    $('[data-flt="tag"]').classList.toggle('on', flt.tags.length > 0);
    $('[data-flt="tag"] span').textContent = flt.tags.length ? `标签 (${flt.tags.length})` : '标签';

    // Prune selections not in current visible list
    const visibleIds = new Set(list.map(x => x.id));
    for (const id of [...state.selectedAssetIds]) {
      if (!visibleIds.has(id)) state.selectedAssetIds.delete(id);
    }
    wall.classList.toggle('multi-active', state.selectedAssetIds.size > 1);

    if (!list.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      if (hasFilters) {
        empty.innerHTML = `<strong>没有符合条件的素材</strong><span>放宽筛选条件，或到「全部」中查找。</span><div class="empty-actions"><button type="button" class="soft-chip" id="clrFltEmpty">清除条件</button>${state.assetView !== 'all' ? '<button type="button" class="soft-chip" id="widenAllEmpty">在全部里查找</button>' : ''}</div>`;
        wall.append(empty);
        $('#clrFltEmpty').onclick = () => clearAssetFilters(true);
        const w = $('#widenAllEmpty');
        if (w) w.onclick = () => selectAssetView('all');
      } else if (inTrash) {
        empty.innerHTML = '<strong>回收站是空的</strong><span>移入回收站的素材会暂时留在这里，随时可以恢复。</span>';
        wall.append(empty);
      } else {
        empty.innerHTML = '<strong>这里还没有素材</strong><span>可以在其他视图中将素材拖拽到左侧分组，或通过检查器归类。</span>';
        wall.append(empty);
      }
    } else {
      list.forEach((a, idx) => {
        const chosen = state.selectedAssetIds.has(a.id);
        const tile = document.createElement('div');
        tile.className = 'asset-tile' + (chosen ? ' chosen' : '');
        tile.dataset.id = String(a.id);
        tile.draggable = !inTrash;
        tile.tabIndex = 0;
        tile.setAttribute('role', 'button');
        tile.setAttribute('aria-pressed', String(chosen));
        tile.setAttribute('aria-label', a.name);

        const favTag = a.fav && !a.deleted ? `<span class="tile-badge" aria-label="最爱">${SVG.heart}</span>` : '';
        const trashTag = a.deleted ? '<span class="tile-badge">剩 29 天</span>' : '';
        const visual = isVisualAsset(a);

        tile.innerHTML =
          `<div class="tile-media">` +
            renderTileFaceHTML(a, state.assetLayout === 'grid') +
            `<button type="button" class="tile-check" aria-label="多选：${esc(a.name)}">${SVG.check}</button>` +
            `<button type="button" class="tile-zoom" aria-label="查看详情：${esc(a.name)}" title="查看详情">${SVG.zoom}</button>` +
            `<div class="tile-badges">${favTag}${trashTag}</div>` +
          `</div>` +
          (visual
            ? `<div class="tile-meta"><div><span>${esc(a.name)}</span>${a.identity ? `<span class="tile-identity">${esc(a.identity)}</span>` : ''}</div>${renderStarsHTML(a.stars, false)}</div>`
            : (a.stars ? `<div class="tile-meta"><span></span>${renderStarsHTML(a.stars, false)}</div>` : ''));

        tile.addEventListener('dragstart', e => {
          const ids = state.selectedAssetIds.has(a.id) ? [...state.selectedAssetIds] : [a.id];
          e.dataTransfer.setData('text/eurika-assets', ids.join(','));
          e.dataTransfer.effectAllowed = 'move';
        });

        tile.querySelector('.tile-zoom').onclick = e => {
          e.stopPropagation();
          openAssetLightbox(a.id, tile.querySelector('img'));
        };

        const toggleSelect = (additive, range) => {
          if (range && state.lastAssetAnchor !== null) {
            const ids = list.map(x => x.id);
            const i1 = ids.indexOf(state.lastAssetAnchor);
            const i2 = ids.indexOf(a.id);
            if (i1 >= 0 && i2 >= 0) {
              const [lo, hi] = i1 < i2 ? [i1, i2] : [i2, i1];
              if (!additive) state.selectedAssetIds.clear();
              for (let k = lo; k <= hi; k++) state.selectedAssetIds.add(ids[k]);
            }
          } else if (additive) {
            if (state.selectedAssetIds.has(a.id)) state.selectedAssetIds.delete(a.id);
            else state.selectedAssetIds.add(a.id);
            state.lastAssetAnchor = a.id;
          } else {
            state.selectedAssetIds = new Set([a.id]);
            state.lastAssetAnchor = a.id;
            if (innerWidth <= 1260) state.inspectorOpen = true;
          }
          renderAssets();
        };

        tile.querySelector('.tile-check').onclick = e => { e.stopPropagation(); toggleSelect(true, false); };
        tile.onclick = e => toggleSelect(e.metaKey || e.ctrlKey, e.shiftKey);
        tile.ondblclick = () => openAssetLightbox(a.id, tile.querySelector('img'));
        tile.onkeydown = e => {
          if (e.target !== tile) return;
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openAssetLightbox(a.id, tile.querySelector('img')); }
        };
        wall.append(tile);
      });
    }

    renderBatchBar();
    if (!keepInspectorFocus || !$('#libInspector').contains(document.activeElement)) {
      renderInspector();
    } else {
      // Update inspector gently without stealing input focus
      renderInspector();
    }
  }

  // Asset Marquee Rubber-Band Selection (>6px deadzone, production parity!)
  const wallStage = $('#wallStage');
  const assetMarquee = $('#assetMarquee');
  let assetMarqueeDrag = null;
  let suppressWallClick = false;

  wallStage.addEventListener('pointerdown', e => {
    if (e.button !== 0 || isBuiltinView()) return;
    if (e.target.closest('.asset-tile, button, input, .empty-state')) return;
    const rect = wallStage.getBoundingClientRect();
    assetMarqueeDrag = {
      sx: e.clientX, sy: e.clientY,
      ox: e.clientX - rect.left, oy: e.clientY - rect.top,
      additive: e.metaKey || e.ctrlKey,
      base: new Set(state.selectedAssetIds),
      active: false
    };
  });
  window.addEventListener('pointermove', e => {
    if (!assetMarqueeDrag) return;
    const dx = e.clientX - assetMarqueeDrag.sx;
    const dy = e.clientY - assetMarqueeDrag.sy;
    if (!assetMarqueeDrag.active) {
      if (Math.abs(dx) + Math.abs(dy) < 6) return;
      assetMarqueeDrag.active = true;
      assetMarquee.hidden = false;
    }
    const sr = wallStage.getBoundingClientRect();
    const cx = e.clientX - sr.left;
    const cy = e.clientY - sr.top;
    const x1 = Math.min(assetMarqueeDrag.ox, cx);
    const y1 = Math.min(assetMarqueeDrag.oy, cy);
    const w = Math.abs(cx - assetMarqueeDrag.ox);
    const h = Math.abs(cy - assetMarqueeDrag.oy);
    assetMarquee.style.left = x1 + 'px';
    assetMarquee.style.top = y1 + 'px';
    assetMarquee.style.width = w + 'px';
    assetMarquee.style.height = h + 'px';

    const mr = assetMarquee.getBoundingClientRect();
    const next = assetMarqueeDrag.additive ? new Set(assetMarqueeDrag.base) : new Set();
    all('.asset-tile', wallStage).forEach(tile => {
      const tr = tile.getBoundingClientRect();
      const hit = !(tr.right < mr.left || tr.left > mr.right || tr.bottom < mr.top || tr.top > mr.bottom);
      if (hit) next.add(Number(tile.dataset.id));
    });
    state.selectedAssetIds = next;
    all('.asset-tile', wallStage).forEach(tile => {
      const on = next.has(Number(tile.dataset.id));
      tile.classList.toggle('chosen', on);
      tile.setAttribute('aria-pressed', String(on));
    });
    $('#assetWall').classList.toggle('multi-active', next.size > 1);
  });
  window.addEventListener('pointerup', () => {
    if (!assetMarqueeDrag) return;
    if (assetMarqueeDrag.active) {
      suppressWallClick = true;
      assetMarquee.hidden = true;
      renderBatchBar();
      renderInspector();
    }
    assetMarqueeDrag = null;
  });
  wallStage.addEventListener('click', e => {
    if (suppressWallClick) { suppressWallClick = false; return; }
    if (e.target.closest('.asset-tile, button, input, .empty-state')) return;
    if (state.selectedAssetIds.size) {
      state.selectedAssetIds.clear();
      renderAssets();
    }
  });

  // Asset Toolbar Bindings
  all('#kindSeg .seg-btn').forEach(b => {
    b.onclick = () => {
      state.assetKind = b.dataset.kind;
      all('#kindSeg .seg-btn').forEach(x => x.classList.toggle('active', x === b));
      syncSegmented($('#kindSeg'), false);
      renderAssets();
    };
  });
  all('#layoutSeg .seg-btn').forEach(b => {
    b.onclick = () => {
      state.assetLayout = b.dataset.layout;
      all('#layoutSeg .seg-btn').forEach(x => {
        const on = x === b;
        x.classList.toggle('active', on);
        x.setAttribute('aria-pressed', String(on));
      });
      syncSegmented($('#layoutSeg'), false);
      renderAssets();
    };
  });
  $('#toggleInsBtn').onclick = () => { state.inspectorOpen = !state.inspectorOpen; renderInspector(); };
  $('#insShade').onclick = () => { state.inspectorOpen = false; renderInspector(); };
  $('#assetSearch').oninput = () => renderAssets();
  $('#assetSearchClear').onclick = () => { $('#assetSearch').value = ''; renderAssets(); $('#assetSearch').focus(); };
  $('#assetSearch').addEventListener('keydown', e => {
    if (e.key === 'Escape' && $('#assetSearch').value) { e.preventDefault(); e.stopPropagation(); $('#assetSearch').value = ''; renderAssets(); }
  });
  const ASSET_SORT_OPTS = [
    { value: 'recent', label: '最近添加' },
    { value: 'oldest', label: '最早添加' },
    { value: 'name', label: '名称' },
    { value: 'rating', label: '评分' }
  ];
  $('#assetSort').onclick = e => {
    openPopover(e.currentTarget, ASSET_SORT_OPTS.map(o => ({
      label: o.label,
      checked: state.assetSort === o.value,
      action: () => {
        state.assetSort = o.value;
        $('#assetSort .picker-label').textContent = o.label;
        renderAssets();
      }
    })), { listbox: true, align: 'end' });
  };
  $('#wallDensity').oninput = e => { $('#assetWall').style.setProperty('--cols', String(7 - Number(e.target.value))); };

  // Filter Dropdowns (12-swatch darkroom palette, aspect, rating, tags)
  $('[data-flt="color"]').onclick = e => {
    const box = document.createElement('div');
    box.innerHTML = '<div class="pop-head">按主色相近筛选（12 色暗房色盘）</div><div class="pop-swatches"></div>';
    const grid = box.querySelector('.pop-swatches');
    DARKROOM_SWATCHES.forEach(sw => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'pop-swatch' + (state.assetFilters.color === sw.name ? ' active' : '');
      b.style.background = sw.hex;
      b.title = sw.name;
      b.setAttribute('aria-label', sw.name);
      b.onclick = () => {
        state.assetFilters.color = state.assetFilters.color === sw.name ? '' : sw.name;
        state.assetFilters.colorHex = state.assetFilters.color ? sw.hex : '';
        closePopover();
        renderAssets();
      };
      grid.append(b);
    });
    if (state.assetFilters.color) {
      const clr = document.createElement('button');
      clr.type = 'button'; clr.className = 'pop-item'; clr.textContent = '清除颜色筛选';
      clr.onclick = () => { state.assetFilters.color = ''; state.assetFilters.colorHex = ''; closePopover(); renderAssets(); };
      box.append(clr);
    }
    openPopover(e.currentTarget, [], { align: 'start', customNode: box, noAutoFocus: true });
  };

  $('[data-flt="shape"]').onclick = e => {
    openPopover(e.currentTarget, [
      { label: '不限画幅', checked: !state.assetFilters.shape, action: () => { state.assetFilters.shape = ''; renderAssets(); } },
      ...['横幅', '竖幅', '方形'].map(s => ({
        label: s, checked: state.assetFilters.shape === s,
        action: () => { state.assetFilters.shape = state.assetFilters.shape === s ? '' : s; renderAssets(); }
      }))
    ], { align: 'start' });
  };

  $('[data-flt="rating"]').onclick = e => {
    openPopover(e.currentTarget, [
      { label: '不限评分', checked: !state.assetFilters.rating, action: () => { state.assetFilters.rating = ''; renderAssets(); } },
      { label: '5 星', checked: state.assetFilters.rating === '5', action: () => { state.assetFilters.rating = '5'; renderAssets(); } },
      { label: '4.5 星以上', checked: state.assetFilters.rating === '4.5', action: () => { state.assetFilters.rating = '4.5'; renderAssets(); } },
      { label: '4 星以上', checked: state.assetFilters.rating === '4', action: () => { state.assetFilters.rating = '4'; renderAssets(); } },
      { label: '3 星以上', checked: state.assetFilters.rating === '3', action: () => { state.assetFilters.rating = '3'; renderAssets(); } },
      { label: '未评分', checked: state.assetFilters.rating === 'unrated', action: () => { state.assetFilters.rating = 'unrated'; renderAssets(); } }
    ], { align: 'start' });
  };

  $('[data-flt="tag"]').onclick = e => {
    openPopover(e.currentTarget, [
      ...allTags.map(t => ({
        label: t.name,
        checked: state.assetFilters.tags.includes(t.name),
        action: () => {
          if (state.assetFilters.tags.includes(t.name)) state.assetFilters.tags = state.assetFilters.tags.filter(x => x !== t.name);
          else state.assetFilters.tags.push(t.name);
          renderAssets();
        }
      })),
      'sep',
      { label: '同时满足（AND）', checked: state.assetFilters.tagMode === 'all', action: () => { state.assetFilters.tagMode = 'all'; renderAssets(); } },
      { label: '满足任一（OR）', checked: state.assetFilters.tagMode === 'any', action: () => { state.assetFilters.tagMode = 'any'; renderAssets(); } }
    ], { align: 'start' });
  };

  $('#emptyTrashBtn').onclick = () => {
    const trashed = assets.filter(a => a.deleted);
    if (!trashed.length) { showToast('回收站已经是空的'); return; }
    openConfirm({
      title: `清空回收站里的 ${trashed.length} 项素材？`,
      bodyHTML: '<p>清空后这些素材会被永久删除，无法撤销或恢复。</p>',
      primaryLabel: '永久清空',
      dangerSolid: true,
      onPrimary: () => {
        for (let i = assets.length - 1; i >= 0; i--) if (assets[i].deleted) assets.splice(i, 1);
        state.selectedAssetIds.clear();
        renderAssets();
        showToast('已清空回收站');
      }
    });
  };
  const TRASH_RETENTION_OPTS = [
    { value: '7', label: '7 天' },
    { value: '30', label: '30 天' },
    { value: '90', label: '90 天' },
    { value: 'never', label: '不自动清除' }
  ];
  $('#trashRetention').onclick = e => {
    openPopover(e.currentTarget, TRASH_RETENTION_OPTS.map(o => ({
      label: o.label,
      checked: state.trashRetention === o.value,
      action: () => {
        state.trashRetention = o.value;
        $('#trashRetention .picker-label').textContent = o.label;
        showToast(`已将回收站自动清理设为：${o.label}`);
      }
    })), { listbox: true, align: 'end' });
  };
  $('#newCharBtn').onclick = () => showToast('新建角色卡 · 离线评审原型仅展示入口');
  $('#assetImportBtn').onclick = e => {
    openPopover(e.currentTarget, [
      { label: '上传文件', sub: '支持图片 / 视频 / 音频 / HDRI', action: () => showToast('演示模式：请拖入或直接点击现有素材体验检查器与分组') },
      { label: '导入 3D 模型', sub: '支持 GLB / VRM', action: () => showToast('导入 3D 模型 · 离线原型仅展示入口') },
      { label: '添加链接', sub: '⌘V 可直接粘贴网址', action: () => showToast('添加链接 · 离线原型仅展示入口') },
      { label: '新建文字素材', action: () => showToast('新建文字 · 离线原型仅展示入口') }
    ], { align: 'start' });
  };

  /* ========================================================================
     7. CANVAS EDITOR (Magnetic Ports, Free Wires, Marquee, Resize, Versions, Agent)
     ======================================================================== */
  const canvasRoot = $('#canvasRoot');
  const canvasStage = $('#canvasStage');
  const canvasNodesEl = $('#canvasNodes');
  const canvasWiresEl = $('#canvasWires');
  const wireCutBtn = $('#wireCutBtn');
  const nodeToolbar = $('#nodeToolbar');
  const nodePrompt = $('#nodePrompt');
  const canvasMobileSheet = $('#canvasMobileSheet');
  const canvasMarquee = $('#canvasMarquee');

  let editingTextNodeId = null;
  let canvasDrag = null;
  let wireDrag = null; // { fromId, x, y, snapNodeId }

  function markBoardDirty() {
    const b = getBoard(state.currentProjId);
    const proj = projects.find(p => p.id === state.currentProjId);
    if (proj) proj.time = '刚刚编辑';
    const ss = $('#saveStatus');
    ss.hidden = false;
    ss.textContent = '保存中…';
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(() => { ss.textContent = '已保存'; }, 550);
    // Keep project cover miniature live-synced
    if (proj && b.nodes.some(n => n.kind === 'image' && n.src)) {
      proj.thumb = b.nodes.find(n => n.kind === 'image' && n.src).src;
    }
  }

  function pushHistory(board) {
    board.undo.push({
      nodes: JSON.parse(JSON.stringify(board.nodes)),
      wires: JSON.parse(JSON.stringify(board.wires))
    });
    if (board.undo.length > 40) board.undo.shift();
    board.redo = [];
    markBoardDirty();
  }

  function undoBoard() {
    const b = getBoard(state.currentProjId);
    if (!b.undo.length) return;
    b.redo.push({ nodes: JSON.parse(JSON.stringify(b.nodes)), wires: JSON.parse(JSON.stringify(b.wires)) });
    const prev = b.undo.pop();
    b.nodes = prev.nodes;
    b.wires = prev.wires;
    renderCanvas();
    showToast('已撤销');
  }

  function redoBoard() {
    const b = getBoard(state.currentProjId);
    if (!b.redo.length) return;
    b.undo.push({ nodes: JSON.parse(JSON.stringify(b.nodes)), wires: JSON.parse(JSON.stringify(b.wires)) });
    const next = b.redo.pop();
    b.nodes = next.nodes;
    b.wires = next.wires;
    renderCanvas();
    showToast('已重做');
  }

  function screenToWorld(cx, cy) {
    return {
      x: 720 + (cx - innerWidth / 2 - state.dx) / state.zoom,
      y: 450 + (cy - innerHeight / 2 - state.dy) / state.zoom
    };
  }

  function worldToScreen(wx, wy) {
    return {
      x: innerWidth / 2 + state.dx + (wx - 720) * state.zoom,
      y: innerHeight / 2 + state.dy + (wy - 450) * state.zoom
    };
  }

  function syncBoardChrome() {
    const b = getBoard(state.currentProjId);
    const activeHand = state.handMode || state.tempHand;
    $('#undoBtn').disabled = b.undo.length === 0;
    $('#redoBtn').disabled = b.redo.length === 0;
    $('#toolSelectBtn').classList.toggle('active', !activeHand);
    $('#toolSelectBtn').setAttribute('aria-pressed', String(!activeHand));
    $('#toolHandBtn').classList.toggle('active', activeHand);
    $('#toolHandBtn').setAttribute('aria-pressed', String(activeHand));
    canvasRoot.classList.toggle('is-panning', activeHand);
    $('#minimapBtn').classList.toggle('active', state.minimapOn);
    $('#minimapBtn').setAttribute('aria-pressed', String(state.minimapOn));
    $('#minimap').hidden = !state.minimapOn;
    $('#toolTreeBtn').classList.toggle('active', state.drawerOpen && state.drawerTab === 'outline');
    $('#toolLibBtn').classList.toggle('active', state.drawerOpen && state.drawerTab === 'assets');
    $('#leftDrawer').hidden = !state.drawerOpen;
    const isAssetsTab = state.drawerTab === 'assets';
    $('#leftDrawer').classList.toggle('wide', state.drawerWide && isAssetsTab);
    $('#drawerImportBtn').hidden = !isAssetsTab;
    $('#drawerWidthBtn').hidden = !isAssetsTab;
    $('#drawerWidthBtn').innerHTML = state.drawerWide ? SVG.minimize : SVG.maximize;
    $('#drawerWidthBtn').title = state.drawerWide ? '收窄抽屉' : '加宽并显示资料库';
    $('#drawerWidthBtn').setAttribute('aria-label', state.drawerWide ? '收窄资产库' : '加宽资产库');
    $('#agentPanel').hidden = !state.agentOpen;
    $('#chatLauncher').hidden = state.agentOpen;

    const proj = projects.find(p => p.id === state.currentProjId);
    const st = proj ? projectState(proj) : '';
    const dot = $('#agentLaunchDot');
    dot.hidden = !st;
    dot.classList.toggle('run', st === 'run');
  }

  function renderWires() {
    const b = getBoard(state.currentProjId);
    canvasWiresEl.replaceChildren();
    const ns = 'http://www.w3.org/2000/svg';
    let cutPos = null;

    b.wires.forEach(w => {
      const a = b.nodes.find(n => n.id === w.from);
      const c = b.nodes.find(n => n.id === w.to);
      if (!a || !c) return;
      const x1 = a.x + a.w, y1 = a.y + a.h / 2;
      const x2 = c.x, y2 = c.y + c.h / 2;
      const mid = Math.max(44, Math.abs(x2 - x1) * 0.45);
      const d = `M${x1} ${y1} C${x1 + mid} ${y1},${x2 - mid} ${y2},${x2} ${y2}`;
      const isActive = state.canvasSelectedIds.has(a.id) || state.canvasSelectedIds.has(c.id) || state.selectedWireId === w.id;

      const hit = document.createElementNS(ns, 'path');
      hit.setAttribute('d', d);
      hit.setAttribute('class', 'wire-hit');
      hit.onclick = e => {
        e.stopPropagation();
        state.selectedWireId = state.selectedWireId === w.id ? null : w.id;
        renderWires();
      };
      hit.ondblclick = e => {
        e.stopPropagation();
        removeWire(w.id);
      };

      const line = document.createElementNS(ns, 'path');
      line.setAttribute('d', d);
      line.setAttribute('class', 'wire-line' + (isActive ? ' active' : ''));
      canvasWiresEl.append(hit, line);

      if (isActive) {
        const flow = document.createElementNS(ns, 'path');
        flow.setAttribute('d', d);
        flow.setAttribute('class', 'wire-flow');
        canvasWiresEl.append(flow);
      }

      if (state.selectedWireId === w.id) {
        cutPos = { x: (x1 + x2) / 2, y: (y1 + y2) / 2, id: w.id };
      }
    });

    if (wireDrag) {
      const a = b.nodes.find(n => n.id === wireDrag.fromId);
      if (a) {
        const x1 = a.x + a.w, y1 = a.y + a.h / 2;
        const target = wireDrag.snapNodeId ? b.nodes.find(n => n.id === wireDrag.snapNodeId) : null;
        const x2 = target ? target.x : wireDrag.x;
        const y2 = target ? target.y + target.h / 2 : wireDrag.y;
        const mid = Math.max(40, Math.abs(x2 - x1) * 0.45);
        const draft = document.createElementNS(ns, 'path');
        draft.setAttribute('d', `M${x1} ${y1} C${x1 + mid} ${y1},${x2 - mid} ${y2},${x2} ${y2}`);
        draft.setAttribute('class', 'wire-line draft');
        canvasWiresEl.append(draft);
      }
    }

    if (cutPos) {
      wireCutBtn.hidden = false;
      wireCutBtn.style.left = cutPos.x + 'px';
      wireCutBtn.style.top = cutPos.y + 'px';
      wireCutBtn.style.transform = `translate(-50%, -50%) scale(${1 / Math.max(0.35, state.zoom)})`;
      wireCutBtn.onclick = e => { e.stopPropagation(); removeWire(cutPos.id); };
    } else {
      wireCutBtn.hidden = true;
    }
  }

  function removeWire(wireId) {
    const b = getBoard(state.currentProjId);
    const idx = b.wires.findIndex(w => w.id === wireId);
    if (idx < 0) return;
    pushHistory(b);
    b.wires.splice(idx, 1);
    state.selectedWireId = null;
    renderCanvas();
    showToast('已断开连线，⌘/Ctrl+Z 可撤销', { actionLabel: '撤销', onAction: undoBoard });
  }

  function renderMinimap() {
    if (!state.minimapOn || innerWidth < 690) return;
    const b = getBoard(state.currentProjId);
    const host = $('#mmNodes');
    host.replaceChildren();
    const mw = 168, mh = 98;
    const sx = mw / 1440, sy = mh / 900;
    b.nodes.forEach(n => {
      const d = document.createElement('div');
      d.className = 'mm-node' + (state.canvasSelectedIds.has(n.id) ? ' pick' : '');
      d.style.left = Math.max(0, Math.min(mw - 6, n.x * sx)) + 'px';
      d.style.top = Math.max(0, Math.min(mh - 6, n.y * sy)) + 'px';
      d.style.width = Math.max(8, n.w * sx) + 'px';
      d.style.height = Math.max(6, n.h * sy) + 'px';
      host.append(d);
    });
    const vw = (innerWidth / state.zoom) * sx;
    const vh = (innerHeight / state.zoom) * sy;
    const vx = (720 - state.dx / state.zoom - innerWidth / (2 * state.zoom)) * sx;
    const vy = (450 - state.dy / state.zoom - innerHeight / (2 * state.zoom)) * sy;
    const box = $('#mmView');
    box.style.left = Math.max(2, Math.min(176, 8 + vx)) + 'px';
    box.style.top = Math.max(2, Math.min(106, 8 + vy)) + 'px';
    box.style.width = Math.max(16, Math.min(176, vw)) + 'px';
    box.style.height = Math.max(12, Math.min(106, vh)) + 'px';
  }

  function positionCanvasSelectionUI() {
    const b = getBoard(state.currentProjId);
    const selected = b.nodes.filter(n => state.canvasSelectedIds.has(n.id));
    if (!selected.length || editingTextNodeId || innerWidth < 690) return;

    if (selected.length > 1) {
      const minX = Math.min(...selected.map(n => n.x));
      const maxX = Math.max(...selected.map(n => n.x + n.w));
      const minY = Math.min(...selected.map(n => n.y));
      const pt = worldToScreen((minX + maxX) / 2, minY);
      nodeToolbar.style.left = Math.max(160, Math.min(innerWidth - 160, pt.x)) + 'px';
      nodeToolbar.style.top = Math.max(66, pt.y - 68) + 'px';
      return;
    }

    const nd = selected[0];
    const isText = nd.kind === 'text';
    const topCenter = worldToScreen(nd.x + nd.w / 2, nd.y);
    const botCenter = worldToScreen(nd.x + nd.w / 2, nd.y + nd.h);
    const leftInset = state.drawerOpen ? (state.drawerWide ? 600 : 395) : 72;
    const rightInset = state.agentOpen ? 408 : 20;
    const clampedX = Math.max(leftInset + 220, Math.min(innerWidth - rightInset - 220, topCenter.x));
    nodeToolbar.style.left = clampedX + 'px';
    nodeToolbar.style.top = Math.max(66, topCenter.y - 68) + 'px';
    if (!isText) {
      const pw = Math.min(468, innerWidth - leftInset - rightInset);
      nodePrompt.style.width = pw + 'px';
      const px = Math.max(leftInset, Math.min(innerWidth - rightInset - pw, botCenter.x - pw / 2));
      const py = Math.min(innerHeight - 230, Math.max(topCenter.y + 40, botCenter.y + 14));
      nodePrompt.style.left = px + 'px';
      nodePrompt.style.top = py + 'px';
    }
  }

  function renderCanvasSelectionUI() {
    const b = getBoard(state.currentProjId);
    const selected = b.nodes.filter(n => state.canvasSelectedIds.has(n.id));
    const mobile = innerWidth < 690;

    if (!selected.length || editingTextNodeId) {
      nodeToolbar.hidden = true;
      nodePrompt.hidden = true;
      canvasMobileSheet.hidden = true;
      return;
    }

    nodeToolbar.hidden = false;
    nodeToolbar.replaceChildren();

    if (selected.length > 1) {
      // Production Multi-Select Top Floating Toolbar!
      nodePrompt.hidden = true;
      nodeToolbar.innerHTML =
        `<span class="tb-count tabular">已选 ${selected.length} 项</span>` +
        `<span class="bar-sep"></span>` +
        `<button type="button" id="tbMergeRef">${SVG.wand}<span>合并为参考生成</span></button>` +
        `<button type="button" id="tbDupMulti">${SVG.copy}<span>复制</span></button>` +
        `<button type="button" class="danger" id="tbDelMulti">${SVG.trash}<span>删除</span></button>`;
      $('#tbMergeRef').onclick = () => {
        pushHistory(b);
        const maxX = Math.max(...selected.map(n => n.x + n.w));
        const avgY = selected.reduce((s, n) => s + n.y, 0) / selected.length;
        const id = 'n' + (++nextNodeUid);
        const mentions = selected.map(n => '@' + n.title).join(' ');
        b.nodes.push({
          id, kind: 'image', title: '融合生成', x: maxX + 110, y: avgY, w: 340, h: 240, src: '',
          prompt: `结合 ${mentions} 的氛围与光线生成新方案`, model: '识图生图', ratio: '16:9', quality: '2K', versions: [], previewVer: ''
        });
        selected.forEach(n => b.wires.push({ id: 'w' + (++nextNodeUid), from: n.id, to: id }));
        state.canvasSelectedIds = new Set([id]);
        renderCanvas();
        showToast('已创建融合参考节点并建立连线');
      };
      $('#tbDupMulti').onclick = duplicateSelectedNodes;
      $('#tbDelMulti').onclick = deleteSelectedNodes;

      const minX = Math.min(...selected.map(n => n.x));
      const maxX = Math.max(...selected.map(n => n.x + n.w));
      const minY = Math.min(...selected.map(n => n.y));
      if (mobile) {
        canvasMobileSheet.hidden = false;
        canvasMobileSheet.append(nodeToolbar);
      } else {
        canvasMobileSheet.hidden = true;
        canvasRoot.append(nodeToolbar);
        const pt = worldToScreen((minX + maxX) / 2, minY);
        nodeToolbar.style.left = Math.max(160, Math.min(innerWidth - 160, pt.x)) + 'px';
        nodeToolbar.style.top = Math.max(66, pt.y - 68) + 'px';
      }
      return;
    }

    // Solo Node Toolbar & Bottom Generation Panel
    const nd = selected[0];
    const isText = nd.kind === 'text';

    if (isText) {
      nodePrompt.hidden = true;
      nodeToolbar.innerHTML =
        `<button type="button" id="tbEditTxt">${SVG.pencil}<span>编辑文字</span></button>` +
        `<button type="button" id="tbTxtToImg">${SVG.image}<span>生成图片</span></button>` +
        `<span class="bar-sep"></span>` +
        `<button type="button" id="tbMoreNode" aria-haspopup="menu" aria-label="更多操作">${SVG.ellipsis}</button>`;
      $('#tbEditTxt').onclick = () => startInlineTextEdit(nd.id);
      $('#tbTxtToImg').onclick = () => spawnConnectedNode(nd.id, 'image', nd.text);
    } else {
      nodeToolbar.innerHTML =
        `<button type="button" id="tbGenVid">${SVG.film}<span>生成视频</span></button>` +
        `<button type="button" id="tbImgEdit" aria-haspopup="menu">${SVG.sliders}<span>图片编辑</span>${SVG.chevDown}</button>` +
        `<span class="bar-sep"></span>` +
        `<button type="button" id="tbFullImg" title="全屏查看 (Space)" aria-label="全屏查看"${nd.src ? '' : ' disabled'}>${SVG.zoom}</button>` +
        `<button type="button" id="tbSaveLib" title="存入资产库" aria-label="存入资产库"${nd.src ? '' : ' disabled'}>${SVG.library}</button>` +
        `<button type="button" id="tbDownImg" title="下载" aria-label="下载"${nd.src ? '' : ' disabled'}>${SVG.download}</button>` +
        `<button type="button" id="tbMoreNode" aria-haspopup="menu" aria-label="更多操作">${SVG.ellipsis}</button>`;

      $('#tbGenVid').onclick = () => showToast('生成视频 · 离线原型仅展示入口');
      $('#tbImgEdit').onclick = e => {
        openPopover(e.currentTarget, [
          { label: '裁切构图', sub: '保留原图非破坏性裁切', action: () => showToast('裁切模式 · 离线原型仅展示入口') },
          { label: '导出压缩', sub: '调整画质与分辨率', action: () => showToast('图片压缩 · 离线原型仅展示入口') },
          'sep',
          { label: '在图像编辑器中精修', sub: '进入分层绘画与局部重绘', action: () => showToast('分层图像编辑器（I5）· 离线原型仅展示入口') }
        ], { align: 'start' });
      };
      $('#tbFullImg').onclick = () => {
        const imgEl = $(`.c-node[data-id="${nd.id}"] img`);
        openLightbox({ src: nd.src, title: nd.title, meta: `${Math.round(nd.w * 3)} × ${Math.round(nd.h * 3)}` }, 0, imgEl);
      };
      $('#tbSaveLib').onclick = () => saveNodeToLibrary(nd);
      $('#tbDownImg').onclick = () => showToast('下载 · 离线原型仅展示入口');

      // Bottom Generation Panel
      nodePrompt.hidden = false;
      renderNodePromptPanel(nd, b);
    }

    $('#tbMoreNode').onclick = e => {
      openPopover(e.currentTarget, [
        { label: '居中显示此节点', action: () => focusNode(nd.id) },
        { label: '复制节点 (⌘D)', action: duplicateSelectedNodes },
        'sep',
        { label: '删除节点 (⌫)', danger: true, action: deleteSelectedNodes }
      ]);
    };

    if (mobile) {
      canvasMobileSheet.hidden = false;
      canvasMobileSheet.append(nodeToolbar);
      if (!isText) canvasMobileSheet.append(nodePrompt);
    } else {
      canvasMobileSheet.hidden = true;
      canvasRoot.append(nodeToolbar);
      canvasRoot.append(nodePrompt);
      const topCenter = worldToScreen(nd.x + nd.w / 2, nd.y);
      const botCenter = worldToScreen(nd.x + nd.w / 2, nd.y + nd.h);
      const leftInset = state.drawerOpen ? (state.drawerWide ? 600 : 395) : 72;
      const rightInset = state.agentOpen ? 408 : 20;
      const clampedX = Math.max(leftInset + 220, Math.min(innerWidth - rightInset - 220, topCenter.x));
      nodeToolbar.style.left = clampedX + 'px';
      nodeToolbar.style.top = Math.max(66, topCenter.y - 68) + 'px';
      if (!isText) {
        const pw = Math.min(468, innerWidth - leftInset - rightInset);
        nodePrompt.style.width = pw + 'px';
        const px = Math.max(leftInset, Math.min(innerWidth - rightInset - pw, botCenter.x - pw / 2));
        const py = Math.min(innerHeight - 230, Math.max(topCenter.y + 40, botCenter.y + 14));
        nodePrompt.style.left = px + 'px';
        nodePrompt.style.top = py + 'px';
      }
    }
  }

  function renderNodePromptPanel(nd, board) {
    const verCount = nd.versions?.length || 0;
    $('#npStatus').textContent = nd.running ? '正在演示生成…' : verCount > 1 ? `已生成 · 共 ${verCount} 版` : nd.src ? '已就绪' : '尚未生成';
    $('#npVerLabel').textContent = state.npMode === 'versions' ? '返回提示词' : `作品版本${verCount ? ' · ' + verCount : ''}`;
    $('#npVerToggle').classList.toggle('on', state.npMode === 'versions');
    $('#npPromptBody').hidden = state.npMode === 'versions';
    $('#npVersionsBody').hidden = state.npMode !== 'versions';

    if (state.npMode === 'versions') {
      const listEl = $('#npVersionsList');
      listEl.replaceChildren();
      const curVer = nd.versions.find(v => v.id === nd.previewVer);
      $('#verPreviewBanner').hidden = !curVer || curVer.primary;
      $('#verPinPrimaryBtn').onclick = () => {
        nd.versions.forEach(v => { v.primary = v.id === nd.previewVer; });
        markBoardDirty();
        renderNodePromptPanel(nd, board);
        showToast('已设为主版本，下游节点将同步使用此版本');
      };
      if (!verCount) {
        listEl.innerHTML = '<span style="font-size:12px;color:var(--mute);padding:8px 2px">当前节点尚无历史作品版本。输入提示词生成后将自动保留版本。</span>';
      } else {
        nd.versions.forEach(v => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'ver-card' + (nd.previewVer === v.id ? ' active' : '');
          btn.innerHTML = `<img alt="" src="${v.src}"><span>${esc(v.label)}${v.primary ? '<em>主</em>' : ''}</span>`;
          btn.onclick = () => {
            nd.previewVer = v.id;
            nd.src = v.src;
            renderCanvas();
          };
          listEl.append(btn);
        });
      }
      return;
    }

    // Connected Upstream References Bar
    const refsHost = $('#npRefs');
    refsHost.replaceChildren();
    const addBtn = document.createElement('button');
    addBtn.type = 'button'; addBtn.className = 'np-chip';
    addBtn.setAttribute('aria-haspopup', 'menu');
    addBtn.innerHTML = `${SVG.plus}<span>参考</span>`;
    addBtn.onclick = e => {
      const candidates = board.nodes.filter(x => x.id !== nd.id && !board.wires.some(w => w.from === x.id && w.to === nd.id));
      openPopover(e.currentTarget, candidates.length
        ? candidates.map(c => ({
            label: `连接「${c.title}」`,
            action: () => { pushHistory(board); board.wires.push({ id: 'w' + (++nextNodeUid), from: c.id, to: nd.id }); renderCanvas(); }
          }))
        : [{ label: '画布上没有可新增连接的节点', disabled: true }], { preferTop: true, align: 'start' });
    };
    refsHost.append(addBtn);

    const incoming = board.wires.filter(w => w.to === nd.id);
    incoming.forEach((w, idx) => {
      const up = board.nodes.find(n => n.id === w.from);
      if (!up) return;
      const wrap = document.createElement('span');
      wrap.className = 'np-ref-wrap';
      const go = document.createElement('button');
      go.type = 'button'; go.className = 'np-ref-go';
      go.innerHTML = (up.src ? `<img alt="" src="${up.src}">` : '') + `<span>图${idx + 1} ${esc(up.title)}</span>`;
      go.title = '点击定位到上游参考节点';
      go.onclick = () => { state.canvasSelectedIds = new Set([up.id]); renderCanvas(); focusNode(up.id); };
      const rm = document.createElement('button');
      rm.type = 'button'; rm.className = 'np-ref-x'; rm.innerHTML = SVG.x;
      rm.setAttribute('aria-label', '断开参考：' + up.title);
      rm.onclick = () => removeWire(w.id);
      wrap.append(go, rm);
      refsHost.append(wrap);
    });

    const atBtn = document.createElement('button');
    atBtn.type = 'button'; atBtn.className = 'np-chip'; atBtn.textContent = '@';
    atBtn.title = '插入已连接参考引用';
    atBtn.onclick = () => {
      const ta = $('#npTextarea');
      const firstUp = incoming[0] ? board.nodes.find(n => n.id === incoming[0].from) : null;
      const tok = firstUp ? `@${firstUp.title} ` : '@参考 ';
      const s = ta.selectionStart ?? ta.value.length;
      ta.value = ta.value.slice(0, s) + tok + ta.value.slice(s);
      nd.prompt = ta.value;
      ta.focus();
      ta.setSelectionRange(s + tok.length, s + tok.length);
      $('#npGoBtn').disabled = !ta.value.trim();
    };
    refsHost.append(atBtn);

    const ta = $('#npTextarea');
    if (ta.value !== (nd.prompt || '')) ta.value = nd.prompt || '';
    $('#npModelBtn span').textContent = nd.model || '识图生图';
    $('#npParamsLabel').textContent = `${nd.ratio || '16:9'} · ${nd.quality || '2K'}`;
    $('#npGoBtn').disabled = !ta.value.trim() || Boolean(nd.running);
  }

  $('#npVerToggle').onclick = () => {
    state.npMode = state.npMode === 'versions' ? 'prompt' : 'versions';
    renderCanvasSelectionUI();
  };
  $('#npTextarea').oninput = e => {
    const nd = getSoloSelectedNode();
    if (nd) { nd.prompt = e.target.value; $('#npGoBtn').disabled = !e.target.value.trim(); }
  };
  $('#npModelBtn').onclick = e => {
    const nd = getSoloSelectedNode();
    if (!nd) return;
    openPopover(e.currentTarget, ['识图生图', '自然光人像模型', '自动选择'].map(m => ({
      label: m, checked: nd.model === m,
      action: () => { nd.model = m; markBoardDirty(); renderCanvasSelectionUI(); }
    })), { preferTop: true, align: 'start' });
  };
  $('#npParamsBtn').onclick = e => {
    const nd = getSoloSelectedNode();
    if (!nd) return;
    openPopover(e.currentTarget, [
      { heading: '画幅比例' },
      ...['16:9', '3:4', '1:1', '自适应'].map(r => ({
        label: '画幅 ' + r, checked: nd.ratio === r,
        action: () => {
          nd.ratio = r;
          if (!nd.src) {
            if (r === '3:4') { nd.w = 240; nd.h = 320; }
            else if (r === '1:1') { nd.w = 280; nd.h = 280; }
            else { nd.w = 360; nd.h = 220; }
          }
          markBoardDirty();
          renderCanvas();
        }
      })),
      'sep',
      { heading: '输出清晰度' },
      ...['2K', '4K'].map(q => ({
        label: q, checked: nd.quality === q,
        action: () => { nd.quality = q; renderCanvasSelectionUI(); }
      }))
    ], { preferTop: true, align: 'start' });
  };
  $('#npGoBtn').onclick = () => {
    const nd = getSoloSelectedNode();
    if (!nd || nd.running) return;
    nd.running = true;
    renderCanvas();
    showToast('演示生成中（离线原型不会产生费用）');
    setTimeout(() => {
      nd.running = false;
      const sampleSrc = WORKS[Math.floor(Math.random() * WORKS.length)].src;
      const vid = 'v' + ((nd.versions?.length || 0) + 1);
      nd.versions = nd.versions || [];
      nd.versions.forEach(v => { v.primary = false; });
      nd.versions.push({ id: vid, src: sampleSrc, label: `${vid} · 演示生成`, primary: true });
      nd.previewVer = vid;
      nd.src = sampleSrc;
      markBoardDirty();
      renderCanvas();
      showToast(`已生成演示版本 ${vid}，可在「作品版本」对比切换`);
    }, 900);
  };

  function getSoloSelectedNode() {
    if (state.canvasSelectedIds.size !== 1) return null;
    const id = [...state.canvasSelectedIds][0];
    return getBoard(state.currentProjId).nodes.find(n => n.id === id) || null;
  }

  function saveNodeToLibrary(nd) {
    if (!nd.src) return;
    const existing = assets.find(a => !a.deleted && a.src === nd.src);
    if (existing) { showToast(`「${existing.name}」已在资产库中`); return; }
    const ratio = Number((nd.w / Math.max(1, nd.h)).toFixed(2));
    const maxOrder = assets.reduce((m, x) => Math.max(m, x.order), 0);
    assets.push({
      id: nextAssetId++, name: `${nd.title} · 画布存入`, kind: 'image', src: nd.src,
      ratio, w: Math.round(nd.w * 3), h: Math.round(nd.h * 3),
      shape: ratio > 1.12 ? '横幅' : ratio < 0.9 ? '竖幅' : '方形',
      tone: '冷色', swatch: '海蓝', stars: 4, tags: ['自然光'], group: '', fav: false, deleted: false,
      desc: `来自画布「${$('#canvasProjName').textContent}」`,
      palette: ['#d6e3eb', '#7498ae', '#e9eae7', '#354b5c', '#a2b2b8'], order: maxOrder + 1, added: '刚刚'
    });
    renderHome();
    showToast(`已存入资产库「${nd.title} · 画布存入」`);
  }

  function spawnConnectedNode(fromId, kind, initText = '', dropWorld = null) {
    const b = getBoard(state.currentProjId);
    const up = b.nodes.find(n => n.id === fromId);
    pushHistory(b);
    const id = 'n' + (++nextNodeUid);
    const x = dropWorld ? dropWorld.x : (up ? up.x + up.w + 110 : 560);
    const y = dropWorld ? dropWorld.y - 120 : (up ? up.y : 280);
    if (kind === 'text') {
      b.nodes.push({ id, kind: 'text', title: '拍摄想法', x, y, w: 260, h: 146, text: initText || '双击输入想法…' });
    } else {
      b.nodes.push({ id, kind: 'image', title: '新画面节点', x, y, w: 320, h: 220, src: '', prompt: initText, model: '识图生图', ratio: '16:9', quality: '2K', versions: [], previewVer: '' });
    }
    if (up) b.wires.push({ id: 'w' + (++nextNodeUid), from: up.id, to: id });
    state.canvasSelectedIds = new Set([id]);
    renderCanvas();
    if (kind === 'text') startInlineTextEdit(id);
  }

  function duplicateSelectedNodes() {
    const b = getBoard(state.currentProjId);
    const sel = b.nodes.filter(n => state.canvasSelectedIds.has(n.id));
    if (!sel.length) return;
    pushHistory(b);
    const nextSel = new Set();
    sel.forEach(n => {
      const clone = JSON.parse(JSON.stringify(n));
      clone.id = 'n' + (++nextNodeUid);
      clone.x += 40;
      clone.y += 40;
      clone.title = n.title + ' 副本';
      b.nodes.push(clone);
      nextSel.add(clone.id);
    });
    state.canvasSelectedIds = nextSel;
    renderCanvas();
    showToast(`已复制 ${sel.length} 个节点`);
  }

  function deleteSelectedNodes() {
    const b = getBoard(state.currentProjId);
    if (!state.canvasSelectedIds.size) return;
    pushHistory(b);
    b.nodes = b.nodes.filter(n => !state.canvasSelectedIds.has(n.id));
    b.wires = b.wires.filter(w => !state.canvasSelectedIds.has(w.from) && !state.canvasSelectedIds.has(w.to));
    const cnt = state.canvasSelectedIds.size;
    state.canvasSelectedIds.clear();
    renderCanvas();
    showToast(`已删除 ${cnt} 个节点`, { actionLabel: '撤销', onAction: undoBoard });
  }

  function startInlineTextEdit(nodeId) {
    const b = getBoard(state.currentProjId);
    const nd = b.nodes.find(n => n.id === nodeId && n.kind === 'text');
    if (!nd) return;
    editingTextNodeId = nodeId;
    state.canvasSelectedIds = new Set([nodeId]);
    renderCanvas();
    const ta = $(`.c-node[data-id="${nodeId}"] .c-text-edit`);
    if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
  }

  function finishInlineTextEdit() {
    if (!editingTextNodeId) return;
    const id = editingTextNodeId;
    editingTextNodeId = null;
    const ta = $(`.c-node[data-id="${id}"] .c-text-edit`);
    const b = getBoard(state.currentProjId);
    const nd = b.nodes.find(n => n.id === id);
    if (ta && nd) {
      nd.text = ta.value.trim() || '双击编辑文字…';
      markBoardDirty();
    }
    renderCanvas();
  }

  function startInlineNodeTitleRename(nodeId) {
    const b = getBoard(state.currentProjId);
    const nd = b.nodes.find(n => n.id === nodeId);
    const head = $(`.c-node[data-id="${nodeId}"] .c-node-title`);
    if (!nd || !head) return;
    const input = document.createElement('input');
    input.className = 'c-node-title-edit';
    input.value = nd.title;
    input.maxLength = 60;
    head.replaceWith(input);
    let done = false;
    const commit = val => {
      if (done) return; done = true;
      const clean = val.trim();
      if (clean && clean !== nd.title) { nd.title = clean; markBoardDirty(); }
      renderCanvas();
    };
    input.addEventListener('pointerdown', e => e.stopPropagation());
    input.addEventListener('keydown', e => {
      if (e.isComposing) return;
      if (e.key === 'Enter') { e.preventDefault(); commit(input.value); }
      else if (e.key === 'Escape') { e.preventDefault(); commit(nd.title); }
    });
    input.addEventListener('blur', () => commit(input.value));
    input.focus(); input.select();
  }

  function renderCanvasNodes() {
    const b = getBoard(state.currentProjId);
    $('#blankCanvasHint').hidden = b.nodes.length > 0;
    canvasNodesEl.replaceChildren();
    const soloId = state.canvasSelectedIds.size === 1 ? [...state.canvasSelectedIds][0] : null;

    b.nodes.forEach(nd => {
      const el = document.createElement('div');
      const picked = state.canvasSelectedIds.has(nd.id);
      el.className = 'c-node'
        + (nd.kind === 'text' ? ' is-text' : '')
        + (picked ? ' pick' : '')
        + (soloId === nd.id ? ' solo-pick' : '')
        + (nd.running ? ' running' : '')
        + (wireDrag?.snapNodeId === nd.id ? ' snap-target' : '');
      el.dataset.id = nd.id;
      el.style.left = nd.x + 'px';
      el.style.top = nd.y + 'px';
      el.style.width = nd.w + 'px';
      el.style.height = nd.h + 'px';

      const icon = nd.kind === 'text' ? SVG.type : SVG.image;
      const metaText = nd.kind === 'image' && nd.versions?.length > 1 ? `v${nd.versions.length}` : '';

      let bodyHTML = '';
      if (nd.kind === 'text') {
        bodyHTML = editingTextNodeId === nd.id
          ? `<textarea class="c-text-edit" aria-label="编辑文字节点">${esc(nd.text)}</textarea>`
          : `<div class="c-text-body">${esc(nd.text)}</div>`;
      } else if (nd.src) {
        bodyHTML = `<img alt="${esc(nd.title)}" src="${nd.src}" draggable="false">`;
      } else {
        bodyHTML = `<div class="c-empty-body">${SVG.image}<span>${nd.ratio || '16:9'} · 选中后输入提示词生成</span></div>`;
      }

      el.innerHTML =
        `<div class="c-node-head"><span class="c-node-title">${icon}<span>${esc(nd.title)}</span></span><span class="c-node-meta tabular">${metaText}</span></div>` +
        `<div class="c-node-card">${bodyHTML}</div>` +
        `<button type="button" class="c-port in" data-port="in" title="输入参考端口" aria-label="输入参考端口">${SVG.plus}</button>` +
        `<button type="button" class="c-port out" data-port="out" title="拖出建立连线" aria-label="输出参考端口">${SVG.plus}</button>` +
        `<div class="c-resize-handle" data-resize="1" title="拖拽调整尺寸"></div>`;

      el.querySelector('.c-node-title').ondblclick = e => { e.stopPropagation(); startInlineNodeTitleRename(nd.id); };

      if (editingTextNodeId === nd.id) {
        const ta = el.querySelector('.c-text-edit');
        ta.addEventListener('pointerdown', e => e.stopPropagation());
        ta.addEventListener('keydown', e => {
          if (e.key === 'Escape' || ((e.metaKey || e.ctrlKey) && e.key === 'Enter')) { e.preventDefault(); e.stopPropagation(); finishInlineTextEdit(); }
        });
        ta.addEventListener('blur', finishInlineTextEdit);
      } else {
        el.ondblclick = e => {
          if (e.target.closest('.c-node-head, .c-port, .c-resize-handle')) return;
          if (nd.kind === 'text') startInlineTextEdit(nd.id);
          else if (nd.src) openLightbox({ src: nd.src, title: nd.title, meta: `${Math.round(nd.w * 3)} × ${Math.round(nd.h * 3)}` }, 0, el.querySelector('img'));
          else $('#npTextarea').focus();
        };
      }

      // Free Drag-to-Connect from Output Port!
      el.querySelector('.c-port.out').addEventListener('pointerdown', e => {
        e.stopPropagation();
        const pt = screenToWorld(e.clientX, e.clientY);
        wireDrag = { fromId: nd.id, x: pt.x, y: pt.y, snapNodeId: null };
        canvasRoot.setPointerCapture(e.pointerId);
        renderWires();
      });
      el.querySelector('.c-port.in').onclick = e => {
        e.stopPropagation();
        showToast('可从任意节点右侧输出端口拖出连线至此节点');
      };

      // Proportional Node Resize Handle
      el.querySelector('.c-resize-handle').addEventListener('pointerdown', e => {
        e.stopPropagation();
        pushHistory(b);
        canvasRoot.setPointerCapture(e.pointerId);
        canvasDrag = { type: 'resize', node: nd, sx: e.clientX, sy: e.clientY, ow: nd.w, oh: nd.h, aspect: nd.w / nd.h };
      });

      canvasNodesEl.append(el);
    });
  }

  /* ---------- Canvas Asset Placement & Context Menu (Production LibraryDrawer + assetPlacement parity) ---------- */
  function placeAssetsIntoBoard(board, list, origin) {
    const valid = list.filter(a => !a.deleted);
    if (!valid.length) return { placed: [], skippedPose: false, skippedHdri: false };
    const skippedPose = valid.some(a => a.kind === 'pose');
    const skippedHdri = valid.some(a => a.kind === 'hdri');
    const placeable = valid.filter(isCanvasPlaceable);
    const placed = [];
    const base = origin || { x: 420, y: 240 };

    placeable.forEach((a, i) => {
      const id = 'n' + (++nextNodeUid);
      const ox = Math.round(base.x + i * 40);
      const oy = Math.round(base.y + i * 28);
      if (a.kind === 'text' || a.kind === 'link' || a.kind === 'audio') {
        const bodyText = a.kind === 'text'
          ? (a.body || a.desc || '')
          : a.kind === 'link'
            ? `${a.domain || ''}\n${a.url || ''}\n${a.desc || ''}`.trim()
            : `音频 · ${a.duration || '0:30'}\n${a.desc || ''}`.trim();
        board.nodes.push({
          id, kind: 'text', title: a.name,
          x: ox, y: oy, w: 268, h: 156, text: bodyText
        });
      } else {
        const w = 264;
        const h = Math.round(w / Math.max(0.62, Math.min(1.6, a.ratio || 1)));
        board.nodes.push({
          id, kind: 'image', title: a.name,
          x: ox, y: oy, w, h, src: a.src,
          prompt: a.appearance || '',
          model: '识图生图', ratio: a.shape === '横幅' ? '16:9' : a.shape === '方形' ? '1:1' : '3:4', quality: '2K',
          versions: [{ id: 'v1', src: a.src, label: a.kind === 'character' ? '角色卡 · 封面' : '来自资产库', primary: true }],
          previewVer: 'v1'
        });
      }
      placed.push(id);
    });
    return { placed, skippedPose, skippedHdri };
  }

  function placeAssetsOnCurrentCanvas(list, worldOrigin = null) {
    const b = getBoard(state.currentProjId);
    const valid = list.filter(a => !a.deleted);
    if (!valid.length) return;
    const placeable = valid.filter(isCanvasPlaceable);
    if (!placeable.length) {
      if (valid.some(a => a.kind === 'pose')) showToast('姿态只能用到 3D 场景里的带骨骼角色上');
      else showToast('HDRI 环境光用于 3D 场景灯光，不支持作为画布节点放置');
      return;
    }
    pushHistory(b);
    const center = worldOrigin || screenToWorld(
      innerWidth / 2 + (state.drawerOpen ? (state.drawerWide ? 180 : 90) : 0),
      innerHeight / 2
    );
    const origin = { x: center.x - 132, y: center.y - 120 };
    const { placed, skippedPose, skippedHdri } = placeAssetsIntoBoard(b, valid, origin);
    if (placed.length) {
      state.canvasSelectedIds = new Set(placed);
      state.drawerSelectedIds.clear();
      renderCanvas();
      const firstTitle = placeable[0].name;
      const skipNote = skippedPose || skippedHdri ? '（已自动跳过仅 3D 场景素材）' : '';
      showToast(placed.length === 1
        ? `已将「${firstTitle}」放入画布${skipNote}`
        : `已将 ${placed.length} 项素材放入画布${skipNote}`);
    }
  }

  function openAssetContextMenu(anchorEl, assetList, opts = {}) {
    const { point, fromDrawer = false } = opts;
    if (!assetList.length) return;
    const allTrash = assetList.every(a => a.deleted);
    const popOpts = point ? { point } : { preferTop: true, align: 'start' };

    if (allTrash) {
      openPopover(anchorEl, [
        { label: '恢复素材', action: () => {
          assetList.forEach(a => { a.deleted = false; });
          state.drawerSelectedIds.clear();
          syncAssetSurfaces(true);
          showToast(`已恢复 ${assetList.length} 项素材`);
        }},
        { label: '永久删除', danger: true, action: () => {
          openConfirm({
            title: `永久删除 ${assetList.length} 项素材？`,
            bodyHTML: '<p>永久删除后将无法恢复，请确认不再需要这些素材。</p>',
            primaryLabel: '永久删除',
            dangerSolid: true,
            onPrimary: () => {
              assetList.forEach(a => { const i = assets.indexOf(a); if (i >= 0) assets.splice(i, 1); });
              state.drawerSelectedIds.clear();
              syncAssetSurfaces(false);
              showToast(`已永久删除 ${assetList.length} 项素材`);
            }
          });
        }}
      ], popOpts);
      return;
    }

    const activeList = assetList.filter(a => !a.deleted);
    const placeableCount = activeList.filter(isCanvasPlaceable).length;
    const allFav = activeList.every(a => a.fav);
    const items = [];

    if (fromDrawer && placeableCount > 0) {
      items.push({
        label: activeList.length > 1 ? `放入画布 (${placeableCount})` : '放入画布',
        action: () => placeAssetsOnCurrentCanvas(activeList)
      });
    }
    if (activeList.length === 1) {
      items.push({
        label: '查看详情与信息',
        action: () => openDrawerAssetViewer(activeList[0].id, null)
      });
    }
    if (items.length) items.push('sep');

    items.push(
      { label: '评分…', action: () => {
        openPopover(anchorEl, [5, 4, 3, 2, 1, 0].map(v => ({
          label: v ? `评为 ${v} 星` : '清除评分',
          checked: activeList.every(a => a.stars === v),
          action: () => {
            activeList.forEach(a => { a.stars = v; });
            syncAssetSurfaces(true);
            showToast(v ? `已评为 ${v} 星` : '已清除评分');
          }
        })), popOpts);
      }},
      { label: '归入分组…', action: () => {
        openPopover(anchorEl, [
          { label: '未归类', checked: activeList.every(a => !a.group), action: () => { activeList.forEach(a => { a.group = ''; }); syncAssetSurfaces(true); } },
          ...groups.map(g => ({
            label: g.name, checked: activeList.every(a => a.group === g.id),
            action: () => { activeList.forEach(a => { a.group = g.id; }); syncAssetSurfaces(true); showToast(`已归入「${g.name}」`); }
          }))
        ], popOpts);
      }},
      { label: '打标签…', action: () => {
        openPopover(anchorEl, allTags.map(t => ({
          label: t.name, checked: activeList.every(a => a.tags.includes(t.name)),
          action: () => {
            const hasAll = activeList.every(a => a.tags.includes(t.name));
            activeList.forEach(a => {
              if (hasAll) a.tags = a.tags.filter(x => x !== t.name);
              else if (!a.tags.includes(t.name)) a.tags.push(t.name);
            });
            syncAssetSurfaces(true);
          }
        })), popOpts);
      }},
      { label: allFav ? '取消最爱' : '加入最爱', action: () => {
        activeList.forEach(a => { a.fav = !allFav; });
        syncAssetSurfaces(true);
        showToast(allFav ? '已取消最爱' : '已加入最爱');
      }},
      'sep',
      { label: '移到回收站', danger: true, action: () => {
        const snap = [...activeList];
        snap.forEach(a => { a.deleted = true; state.drawerSelectedIds.delete(a.id); });
        syncAssetSurfaces(true);
        showToast(`已将 ${snap.length} 项移入回收站`, {
          actionLabel: '撤销',
          onAction: () => { snap.forEach(a => { a.deleted = false; }); syncAssetSurfaces(true); }
        });
      }}
    );
    openPopover(anchorEl, items, popOpts);
  }

  function getDrawerFilteredAssets(ignoreKind = false) {
    const dq = state.drawerQuery;
    return filterAssetList({
      view: dq.view,
      kind: dq.kind,
      q: dq.q,
      sort: dq.sort,
      filters: dq,
      ignoreKind
    });
  }

  function clearDrawerFilters(redraw = true) {
    Object.assign(state.drawerQuery, { kind: 'all', q: '', color: '', colorHex: '', shape: '', rating: '', tags: [], tagMode: 'any' });
    $('#drawerAssetSearch').value = '';
    if (redraw) renderCanvasDrawer();
  }

  function selectDrawerView(v) {
    state.drawerQuery.view = v;
    state.drawerSelectedIds.clear();
    state.drawerAnchor = null;
    clearDrawerFilters(false);
    renderCanvasDrawer();
  }

  function openDrawerAssetViewer(assetId, sourceImgEl) {
    const list = getDrawerFilteredAssets(false);
    openAssetLightbox(assetId, sourceImgEl, list.length ? list : assets.filter(a => a.id === assetId), {
      showInfo: true,
      onPlace: asset => placeAssetsOnCurrentCanvas([asset])
    });
  }

  function renderOutlinePane() {
    const b = getBoard(state.currentProjId);
    const listEl = $('#outlineList');
    const q = state.outlineQuery.trim().toLowerCase();
    $('#outlineSearchClear').hidden = !q;
    $('#outlineFilterBtn').classList.toggle('active', state.outlineTypes.size > 0);

    // Keep glide-fill intact
    const glide = listEl.querySelector(':scope > .glide-fill');
    listEl.replaceChildren();
    if (glide) listEl.append(glide);

    const filtered = b.nodes.filter(n => {
      if (state.outlineTypes.size && !state.outlineTypes.has(n.kind)) return false;
      if (q && !n.title.toLowerCase().includes(q) && !(n.text || '').toLowerCase().includes(q)) return false;
      return true;
    });
    const filtering = Boolean(q || state.outlineTypes.size);

    if (!filtered.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.style.padding = '36px 10px';
      empty.innerHTML = filtering
        ? '<strong>没有匹配的节点</strong><span>清空搜索或类型筛选以查看全部节点。</span><div class="empty-actions"><button type="button" class="soft-chip xs" id="clrOutlineFlt">清除筛选</button></div>'
        : '<strong>画布上还没有节点</strong><span>点击左侧「+」添加文字卡片或从「资产」标签拖入素材。</span>';
      listEl.append(empty);
      const clr = $('#clrOutlineFlt', empty);
      if (clr) clr.onclick = () => { state.outlineQuery = ''; state.outlineTypes.clear(); $('#outlineSearch').value = ''; renderOutlinePane(); };
    } else {
      filtered.forEach(n => {
        const selected = state.canvasSelectedIds.has(n.id);
        const row = document.createElement('div');
        row.className = 'outline-item' + (selected ? ' active' : '');
        row.setAttribute('role', 'treeitem');
        row.setAttribute('aria-selected', String(selected));
        row.tabIndex = 0;
        row.dataset.node = n.id;

        const thumbHTML = n.kind === 'image' && n.src
          ? `<span class="outline-thumb"><img alt="" src="${n.src}"></span>`
          : `<span class="outline-thumb">${n.kind === 'text' ? SVG.type : SVG.image}</span>`;
        const statusHTML = n.running
          ? '<span class="status-dot run" title="生成中"></span>'
          : `<span class="outline-kind-tag">${n.kind === 'text' ? '文字' : '图片'}</span>`;

        if (state.outlineRenamingId === n.id) {
          row.innerHTML = `${thumbHTML}<input class="outline-rename" aria-label="重命名节点" maxlength="60">${statusHTML}`;
          const inp = row.querySelector('.outline-rename');
          inp.value = n.title;
          let done = false;
          const commit = val => {
            if (done) return; done = true;
            const clean = val.trim();
            state.outlineRenamingId = null;
            if (clean && clean !== n.title) { n.title = clean; markBoardDirty(); }
            renderCanvas();
          };
          inp.addEventListener('click', e => e.stopPropagation());
          inp.addEventListener('keydown', e => {
            if (e.isComposing) return;
            if (e.key === 'Enter') { e.preventDefault(); commit(inp.value); }
            else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); commit(n.title); }
          });
          inp.addEventListener('blur', () => commit(inp.value));
          requestAnimationFrame(() => { inp.focus(); inp.select(); });
        } else {
          row.innerHTML = `${thumbHTML}<span class="outline-name" title="${esc(n.title)}">${esc(n.title)}</span>${statusHTML}`;
          const nameSpan = row.querySelector('.outline-name');
          nameSpan.ondblclick = e => {
            e.stopPropagation();
            state.outlineRenamingId = n.id;
            renderOutlinePane();
          };
        }

        row.onclick = e => {
          if (state.outlineRenamingId === n.id) return;
          if (e.metaKey || e.ctrlKey) {
            if (state.canvasSelectedIds.has(n.id)) state.canvasSelectedIds.delete(n.id);
            else state.canvasSelectedIds.add(n.id);
            renderCanvas();
          } else if (e.shiftKey && state.canvasSelectedIds.size) {
            const ids = filtered.map(x => x.id);
            const firstId = [...state.canvasSelectedIds][0];
            const i1 = ids.indexOf(firstId);
            const i2 = ids.indexOf(n.id);
            if (i1 >= 0 && i2 >= 0) {
              const [lo, hi] = i1 < i2 ? [i1, i2] : [i2, i1];
              state.canvasSelectedIds = new Set(ids.slice(lo, hi + 1));
              renderCanvas();
            }
          } else {
            state.canvasSelectedIds = new Set([n.id]);
            renderCanvas();
            focusNode(n.id);
            if (innerWidth < 690) { state.drawerOpen = false; renderCanvas(); }
          }
        };
        listEl.append(row);
      });
    }

    $('#outlineFoot').innerHTML = `<span>双击名称重命名</span><span class="tabular">${filtering
      ? `${filtered.length} / 共 ${b.nodes.length} 节点`
      : `共 ${b.nodes.length} 节点`}</span>`;
  }

  function renderDrawerLibraryTree() {
    const dq = state.drawerQuery;
    const vHost = $('#drawerTreeViews');
    vHost.replaceChildren();
    FIXED_VIEWS.forEach(v => {
      const cnt = assets.filter(a => matchesAssetView(a, v.id)).length;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tree-item' + (dq.view === v.id ? ' active' : '');
      b.innerHTML = `${v.icon}<span>${v.label}</span><span class="tree-cnt">${cnt || (v.id === 'all' ? '0' : '')}</span>`;
      b.onclick = () => selectDrawerView(v.id);
      vHost.append(b);
    });

    const gHost = $('#drawerTreeGroups');
    gHost.replaceChildren();
    groups.forEach(g => {
      const vid = 'g:' + g.id;
      const cnt = assets.filter(a => matchesAssetView(a, vid)).length;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tree-item' + (dq.view === vid ? ' active' : '');
      b.innerHTML = `${SVG.folder}<span>${esc(g.name)}</span><span class="tree-cnt">${cnt || ''}</span>`;
      b.onclick = () => selectDrawerView(vid);
      // Support dropping drawer cards onto group in wide mode!
      b.addEventListener('dragover', e => { e.preventDefault(); b.classList.add('drop-target'); });
      b.addEventListener('dragleave', () => b.classList.remove('drop-target'));
      b.addEventListener('drop', e => {
        e.preventDefault();
        b.classList.remove('drop-target');
        const raw = e.dataTransfer.getData('text/eurika-drawer-assets');
        if (!raw) return;
        const ids = raw.split(',').map(Number).filter(n => !Number.isNaN(n));
        ids.forEach(id => { const item = assets.find(x => x.id === id); if (item) item.group = g.id; });
        syncAssetSurfaces(true);
        showToast(`已将 ${ids.length} 项归入「${g.name}」`);
      });
      gHost.append(b);
    });

    const tHost = $('#drawerTreeTags');
    tHost.replaceChildren();
    allTags.forEach(t => {
      const cnt = assets.filter(a => !a.deleted && a.tags.includes(t.name)).length;
      const active = dq.tags.includes(t.name);
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tree-item' + (active ? ' active' : '');
      b.innerHTML = `<i class="tag-dot" style="background:${t.color}"></i><span>${esc(t.name)}</span><span class="tree-cnt">${cnt || ''}</span>`;
      b.onclick = () => {
        if (active) dq.tags = dq.tags.filter(x => x !== t.name);
        else dq.tags.push(t.name);
        renderCanvasDrawer();
      };
      tHost.append(b);
    });
  }

  function renderDrawerAssetsFooter() {
    const foot = $('#drawerAssetsFoot');
    foot.replaceChildren();
    const inTrash = state.drawerQuery.view === 'trash';
    const selected = assets.filter(a => state.drawerSelectedIds.has(a.id) && (inTrash ? a.deleted : !a.deleted));

    if (!selected.length) {
      foot.innerHTML = '<div class="drawer-foot-hint">拖进画布放置 · 双击查看详情 · ⌘ 点击多选</div>';
      return;
    }

    // Single selection: show compact glanceable asset info summary right above actions!
    if (selected.length === 1) {
      const a = selected[0];
      const gName = groups.find(g => g.id === a.group)?.name || '未归类';
      const detailParts = [
        ASSET_KIND_LABEL[a.kind] || '图片',
        a.w && a.h ? `${a.w}×${a.h}` : (a.duration || a.domain || ''),
        gName,
        a.tags.length ? a.tags.join('·') : ''
      ].filter(Boolean);
      const preview = document.createElement('div');
      preview.className = 'drawer-sel-preview';
      preview.innerHTML =
        `<div class="drawer-sel-meta">` +
          `<strong>${esc(a.name)}</strong>` +
          `<span title="${esc(a.desc || detailParts.join(' · '))}">${esc(detailParts.join(' · '))}${a.desc ? ' — ' + esc(a.desc) : ''}</span>` +
        `</div>`;
      foot.append(preview);
    }

    const bar = document.createElement('div');
    bar.className = 'drawer-foot-bar';

    if (inTrash) {
      bar.innerHTML = `<span class="drawer-foot-count">已选 ${selected.length} 项</span>`;
      const resBtn = document.createElement('button');
      resBtn.type = 'button'; resBtn.className = 'drawer-foot-btn primary'; resBtn.textContent = '恢复';
      resBtn.onclick = () => {
        selected.forEach(a => { a.deleted = false; });
        state.drawerSelectedIds.clear();
        syncAssetSurfaces(true);
        showToast(`已恢复 ${selected.length} 项素材`);
      };
      const purgeBtn = document.createElement('button');
      purgeBtn.type = 'button'; purgeBtn.className = 'drawer-foot-btn danger'; purgeBtn.textContent = '删除';
      purgeBtn.onclick = e => openAssetContextMenu(e.currentTarget, selected, { fromDrawer: true });
      const clrBtn = document.createElement('button');
      clrBtn.type = 'button'; clrBtn.className = 'icon-btn xs'; clrBtn.innerHTML = SVG.x;
      clrBtn.setAttribute('aria-label', '取消选择');
      clrBtn.onclick = () => { state.drawerSelectedIds.clear(); renderCanvasDrawer(); };
      bar.append(resBtn, purgeBtn, clrBtn);
      foot.append(bar);
      return;
    }

    const placeable = selected.filter(isCanvasPlaceable);
    if (selected.length > 1) {
      const cnt = document.createElement('span');
      cnt.className = 'drawer-foot-count';
      cnt.textContent = `已选 ${selected.length} 项`;
      bar.append(cnt);
    } else {
      const infoBtn = document.createElement('button');
      infoBtn.type = 'button'; infoBtn.className = 'drawer-foot-btn';
      infoBtn.innerHTML = `${SVG.info}<span>详情</span>`;
      infoBtn.onclick = () => {
        const cardImg = $(`#drawerAssetWall .drawer-tile[data-id="${selected[0].id}"] img`);
        openDrawerAssetViewer(selected[0].id, cardImg);
      };
      bar.append(infoBtn);
    }

    const orgBtn = document.createElement('button');
    orgBtn.type = 'button'; orgBtn.className = 'drawer-foot-btn';
    orgBtn.setAttribute('aria-haspopup', 'menu');
    orgBtn.textContent = '整理…';
    orgBtn.onclick = e => openAssetContextMenu(e.currentTarget, selected, { fromDrawer: true });
    bar.append(orgBtn);

    if (placeable.length > 0) {
      const putBtn = document.createElement('button');
      putBtn.type = 'button'; putBtn.className = 'drawer-foot-btn primary';
      putBtn.style.marginLeft = selected.length === 1 ? 'auto' : '0';
      putBtn.textContent = selected.length > 1 ? `放入画布 (${placeable.length})` : '放入画布';
      putBtn.onclick = () => placeAssetsOnCurrentCanvas(selected);
      bar.append(putBtn);
    } else {
      const note = document.createElement('span');
      note.className = 'drawer-3d-note';
      note.style.marginLeft = selected.length === 1 ? 'auto' : '0';
      note.textContent = '仅 3D 场景可用';
      bar.append(note);
    }

    const clrBtn = document.createElement('button');
    clrBtn.type = 'button'; clrBtn.className = 'icon-btn xs'; clrBtn.innerHTML = SVG.x;
    clrBtn.setAttribute('aria-label', '取消选择');
    clrBtn.onclick = () => { state.drawerSelectedIds.clear(); renderCanvasDrawer(); };
    bar.append(clrBtn);
    foot.append(bar);
  }

  function renderDrawerAssetsPane() {
    const dq = state.drawerQuery;
    const wide = state.drawerWide && innerWidth >= 690;
    $('#drawerLibTree').hidden = !wide;
    $('#drawerViewSelect').hidden = wide;
    $('#drawerWideTitle').hidden = !wide;
    if (wide) renderDrawerLibraryTree();

    const viewLabel = FIXED_VIEWS.find(v => v.id === dq.view)?.label
      || groups.find(g => 'g:' + g.id === dq.view)?.name
      || '全部';
    $('#drawerWideTitle').textContent = viewLabel;

    // Sync narrow view/group & sort custom pickers
    $('#drawerViewSelect .picker-label').textContent = viewLabel;
    $('#drawerSortSelect .picker-label').textContent = ASSET_SORT_OPTS.find(o => o.value === dq.sort)?.label || '最近添加';
    if ($('#drawerAssetSearch').value !== dq.q) $('#drawerAssetSearch').value = dq.q;
    $('#drawerSearchClear').hidden = !dq.q.trim();

    const baseList = getDrawerFilteredAssets(true);
    const list = getDrawerFilteredAssets(false);
    $('#drawerAssetCount').textContent = `${list.length} 项`;

    // Kind pills with dynamic counts (show non-empty kinds + active kind, production parity!)
    const kindRow = $('#drawerKindRow');
    kindRow.replaceChildren();
    const kindOrder = ['all', 'image', 'character', 'hdri', 'pose', 'text', 'link', 'audio'];
    kindOrder.forEach(k => {
      const cnt = k === 'all' ? baseList.length : baseList.filter(a => a.kind === k).length;
      if (k !== 'all' && cnt === 0 && dq.kind !== k) return;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dk-pill' + (dq.kind === k ? ' active' : '');
      btn.setAttribute('aria-pressed', String(dq.kind === k));
      btn.innerHTML = `<span>${k === 'all' ? '全部' : ASSET_KIND_LABEL[k]}</span><em class="tabular">${cnt}</em>`;
      btn.onclick = () => {
        dq.kind = k;
        if (['character', 'pose', 'hdri', 'text', 'link', 'audio'].includes(k)) {
          dq.color = ''; dq.colorHex = ''; dq.shape = '';
        }
        renderCanvasDrawer();
      };
      kindRow.append(btn);
    });

    // Facet filter chips
    const hideVisualFlts = ['character', 'pose', 'hdri', 'text', 'link', 'audio'].includes(dq.kind);
    $('[data-dflt="color"]').hidden = hideVisualFlts;
    $('[data-dflt="shape"]').hidden = hideVisualFlts;
    $('[data-dflt="color"]').classList.toggle('on', Boolean(dq.color));
    $('[data-dflt="color"] span').textContent = dq.color || '颜色';
    $('[data-dflt="shape"]').classList.toggle('on', Boolean(dq.shape));
    $('[data-dflt="shape"] span').textContent = dq.shape || '画幅';
    $('[data-dflt="rating"]').classList.toggle('on', Boolean(dq.rating));
    $('[data-dflt="rating"] span').textContent = dq.rating ? (dq.rating === 'unrated' ? '未评分' : `${dq.rating}星+`) : '评分';
    $('[data-dflt="tag"]').classList.toggle('on', dq.tags.length > 0);
    $('[data-dflt="tag"] span').textContent = dq.tags.length ? `标签 · ${dq.tags.length}` : '标签';

    // Active filter pills
    const pillsHost = $('#drawerActivePills');
    pillsHost.replaceChildren();
    const addPill = (label, onRemove, hex = '') => {
      const sp = document.createElement('span');
      sp.className = 'filter-pill apill';
      if (hex) sp.innerHTML = `<i class="swatch-dot" style="background:${hex}"></i>`;
      const tx = document.createElement('span'); tx.textContent = label;
      const x = document.createElement('button'); x.type = 'button'; x.innerHTML = SVG.x;
      x.setAttribute('aria-label', '移除条件：' + label);
      x.onclick = onRemove;
      sp.append(tx, x);
      pillsHost.append(sp);
    };
    if (dq.color) addPill(dq.color, () => { dq.color = ''; dq.colorHex = ''; renderCanvasDrawer(); }, dq.colorHex);
    if (dq.shape) addPill(dq.shape, () => { dq.shape = ''; renderCanvasDrawer(); });
    if (dq.rating) addPill(dq.rating === 'unrated' ? '未评分' : `${dq.rating}星+`, () => { dq.rating = ''; renderCanvasDrawer(); });
    dq.tags.forEach(t => addPill(t, () => { dq.tags = dq.tags.filter(x => x !== t); renderCanvasDrawer(); }));
    if (dq.tags.length > 1) {
      const modeBtn = document.createElement('button');
      modeBtn.type = 'button'; modeBtn.className = 'filter-chip';
      modeBtn.textContent = dq.tagMode === 'all' ? '同时满足' : '满足任一';
      modeBtn.onclick = () => { dq.tagMode = dq.tagMode === 'all' ? 'any' : 'all'; renderCanvasDrawer(); };
      pillsHost.append(modeBtn);
    }
    if (dq.q.trim()) addPill(`“${dq.q.trim()}”`, () => { dq.q = ''; $('#drawerAssetSearch').value = ''; renderCanvasDrawer(); });
    const hasFilters = pillsHost.children.length > 0 || dq.kind !== 'all';
    pillsHost.hidden = pillsHost.children.length === 0;
    if (!pillsHost.hidden) {
      const clr = document.createElement('button');
      clr.type = 'button'; clr.className = 'link-btn'; clr.style.fontSize = '11px'; clr.textContent = '清除全部';
      clr.onclick = () => clearDrawerFilters(true);
      pillsHost.append(clr);
    }

    // Prune invisible selections
    const visibleIds = new Set(list.map(x => x.id));
    for (const id of [...state.drawerSelectedIds]) {
      if (!visibleIds.has(id)) state.drawerSelectedIds.delete(id);
    }

    // Balanced Masonry (2 cols narrow / 3 cols wide, production LibraryTiles.tsx parity!)
    const wall = $('#drawerAssetWall');
    wall.replaceChildren();
    wall.classList.toggle('multi-active', state.drawerSelectedIds.size > 1);

    if (!list.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.style.padding = '36px 8px';
      empty.style.width = '100%';
      empty.innerHTML = hasFilters
        ? `<strong>没有符合条件的素材</strong><span>放宽筛选条件，或到「全部」中查找。</span><div class="empty-actions"><button type="button" class="soft-chip xs" id="drawerClrEmpty">清除条件</button>${dq.view !== 'all' ? '<button type="button" class="soft-chip xs" id="drawerWidenEmpty">全部里查找</button>' : ''}</div>`
        : (dq.view === 'trash' ? '<strong>回收站是空的</strong>' : '<strong>这里还没有素材</strong><span>点击右上角「导入」添加参考素材。</span>');
      wall.append(empty);
      const c1 = $('#drawerClrEmpty', empty);
      if (c1) c1.onclick = () => clearDrawerFilters(true);
      const c2 = $('#drawerWidenEmpty', empty);
      if (c2) c2.onclick = () => selectDrawerView('all');
      renderDrawerAssetsFooter();
      return;
    }

    const colCount = wide ? 3 : 2;
    const cols = Array.from({ length: colCount }, () => {
      const col = document.createElement('div');
      col.className = 'drawer-masonry-col';
      return col;
    });
    const heights = Array(colCount).fill(0);

    const toggleSelect = (a, additive, range) => {
      if (range && state.drawerAnchor !== null) {
        const ids = list.map(x => x.id);
        const i1 = ids.indexOf(state.drawerAnchor);
        const i2 = ids.indexOf(a.id);
        if (i1 >= 0 && i2 >= 0) {
          const [lo, hi] = i1 < i2 ? [i1, i2] : [i2, i1];
          if (!additive) state.drawerSelectedIds.clear();
          for (let k = lo; k <= hi; k++) state.drawerSelectedIds.add(ids[k]);
        }
      } else if (additive) {
        if (state.drawerSelectedIds.has(a.id)) state.drawerSelectedIds.delete(a.id);
        else state.drawerSelectedIds.add(a.id);
        state.drawerAnchor = a.id;
      } else {
        state.drawerSelectedIds = new Set([a.id]);
        state.drawerAnchor = a.id;
      }
      renderCanvasDrawer();
    };

    list.forEach(a => {
      const chosen = state.drawerSelectedIds.has(a.id);
      const visual = isVisualAsset(a);
      const favTag = a.fav && !a.deleted ? `<span class="tile-badge" aria-label="最爱">${SVG.heart}</span>` : '';
      const trashTag = a.deleted ? '<span class="tile-badge">剩 29 天</span>' : '';

      const subParts = [];
      if (a.kind === 'character' && a.identity) {
        subParts.push(a.identity);
      } else if (a.kind === 'hdri' || a.kind === 'pose') {
        if (a.w && a.h) subParts.push(`${a.w}×${a.h}`);
        subParts.push('仅 3D 场景');
      } else if (visual) {
        if (a.w && a.h) subParts.push(`${a.w}×${a.h}`);
        if (a.tags.length) subParts.push(a.tags.slice(0, 2).join(' · '));
      } else {
        if (a.tags.length) subParts.push(a.tags.slice(0, 2).join(' · '));
        if (a.added) subParts.push(a.added);
      }

      const tile = document.createElement('div');
      tile.className = 'drawer-tile' + (chosen ? ' chosen' : '');
      tile.dataset.id = String(a.id);
      tile.draggable = !a.deleted;
      tile.tabIndex = 0;
      tile.setAttribute('role', 'button');
      tile.setAttribute('aria-pressed', String(chosen));
      tile.setAttribute('aria-label', `${a.name}（单击选中查看摘要，双击查看完整详情，拖进画布放置）`);

      tile.innerHTML =
        `<div class="drawer-tile-media">` +
          renderTileFaceHTML(a, false) +
          `<button type="button" class="tile-check" aria-label="多选：${esc(a.name)}">${SVG.check}</button>` +
          `<button type="button" class="tile-zoom" aria-label="查看详情：${esc(a.name)}" title="查看详情与信息">${SVG.zoom}</button>` +
          `<div class="tile-badges">${favTag}${trashTag}</div>` +
        `</div>` +
        `<div class="drawer-tile-info">` +
          (visual
            ? `<div class="drawer-tile-row"><span class="drawer-tile-title" title="${esc(a.name)}">${esc(a.name)}</span>${renderStarsHTML(a.stars, false)}</div>`
            : (a.stars ? `<div class="drawer-tile-row"><span class="drawer-tile-title">${ASSET_KIND_LABEL[a.kind]}</span>${renderStarsHTML(a.stars, false)}</div>` : '')) +
          (subParts.length ? `<div class="drawer-tile-sub" title="${esc(subParts.join(' · '))}">${esc(subParts.join(' · '))}</div>` : '') +
        `</div>`;

      // Single-click ONLY selects (never accidentally adds to canvas!)
      tile.querySelector('.tile-check').onclick = e => { e.stopPropagation(); toggleSelect(a, true, false); };
      tile.querySelector('.tile-zoom').onclick = e => {
        e.stopPropagation();
        openDrawerAssetViewer(a.id, tile.querySelector('img'));
      };
      tile.onclick = e => toggleSelect(a, e.metaKey || e.ctrlKey, e.shiftKey);
      tile.ondblclick = e => {
        if (e.target.closest('button')) return;
        openDrawerAssetViewer(a.id, tile.querySelector('img'));
      };
      tile.onkeydown = e => {
        if (e.target !== tile) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          state.drawerSelectedIds = new Set([a.id]);
          openDrawerAssetViewer(a.id, tile.querySelector('img'));
        }
      };
      tile.oncontextmenu = e => {
        e.preventDefault();
        const selList = state.drawerSelectedIds.has(a.id)
          ? assets.filter(x => state.drawerSelectedIds.has(x.id))
          : [a];
        if (!state.drawerSelectedIds.has(a.id)) {
          state.drawerSelectedIds = new Set([a.id]);
          renderCanvasDrawer();
        }
        openAssetContextMenu(null, selList, { point: { x: e.clientX, y: e.clientY }, fromDrawer: true });
      };

      // Drag card to Canvas (or to Wide-Mode Group)
      tile.addEventListener('dragstart', e => {
        const dragIds = state.drawerSelectedIds.has(a.id) && state.drawerSelectedIds.size > 1
          ? [...state.drawerSelectedIds]
          : [a.id];
        e.dataTransfer.setData('text/eurika-drawer-assets', dragIds.join(','));
        e.dataTransfer.effectAllowed = 'copy';
        if (dragIds.length > 1) {
          const ghost = document.createElement('div');
          ghost.className = 'drag-multi-ghost';
          ghost.textContent = `放入 ${dragIds.length} 项素材`;
          document.body.append(ghost);
          e.dataTransfer.setDragImage(ghost, 24, 14);
          setTimeout(() => ghost.remove(), 0);
        }
      });

      const colIdx = heights.indexOf(Math.min(...heights));
      cols[colIdx].append(tile);
      heights[colIdx] += (visual ? (1 / Math.max(0.55, a.ratio || 1)) : 0.72) + 0.34;
    });

    cols.forEach(c => wall.append(c));
    renderDrawerAssetsFooter();
  }

  function renderCanvasDrawer() {
    if (!state.drawerOpen) return;
    $('#drawerOutlinePane').hidden = state.drawerTab !== 'outline';
    $('#drawerAssetsPane').hidden = state.drawerTab !== 'assets';
    all('#drawerTabSeg .seg-btn').forEach(btn => {
      const on = btn.dataset.tab === state.drawerTab;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', String(on));
    });
    syncSegmented($('#drawerTabSeg'), true);

    if (state.drawerTab === 'outline') renderOutlinePane();
    else renderDrawerAssetsPane();
  }

  // Drawer Outline Search & Type Filter Bindings
  $('#outlineSearch').oninput = e => { state.outlineQuery = e.target.value; renderOutlinePane(); };
  $('#outlineSearchClear').onclick = () => { state.outlineQuery = ''; $('#outlineSearch').value = ''; renderOutlinePane(); $('#outlineSearch').focus(); };
  $('#outlineFilterBtn').onclick = e => {
    const opts = [
      { key: 'image', label: '图片节点' },
      { key: 'text', label: '文字卡片' }
    ];
    openPopover(e.currentTarget, [
      ...opts.map(o => ({
        label: o.label,
        checked: state.outlineTypes.has(o.key),
        action: () => {
          if (state.outlineTypes.has(o.key)) state.outlineTypes.delete(o.key);
          else state.outlineTypes.add(o.key);
          renderOutlinePane();
        }
      })),
      'sep',
      { label: '显示全部类型', disabled: !state.outlineTypes.size, action: () => { state.outlineTypes.clear(); renderOutlinePane(); } }
    ], { align: 'end' });
  };

  // Drawer Assets Search / Sort / View / Filter / Import Bindings
  $('#drawerViewSelect').onclick = e => {
    const dq = state.drawerQuery;
    const items = [
      ...FIXED_VIEWS.map(v => ({
        label: v.label, icon: v.icon, checked: dq.view === v.id,
        action: () => selectDrawerView(v.id)
      })),
      ...(groups.length ? ['sep', { heading: '分组' }, ...groups.map(g => ({
        label: g.name, icon: SVG.folder, checked: dq.view === 'g:' + g.id,
        action: () => selectDrawerView('g:' + g.id)
      }))] : [])
    ];
    openPopover(e.currentTarget, items, { listbox: true, align: 'start' });
  };
  $('#drawerSortSelect').onclick = e => {
    const dq = state.drawerQuery;
    openPopover(e.currentTarget, ASSET_SORT_OPTS.map(o => ({
      label: o.label,
      checked: dq.sort === o.value,
      action: () => {
        dq.sort = o.value;
        renderCanvasDrawer();
      }
    })), { listbox: true, align: 'end' });
  };
  $('#drawerAssetSearch').oninput = e => { state.drawerQuery.q = e.target.value; renderCanvasDrawer(); };
  $('#drawerSearchClear').onclick = () => { state.drawerQuery.q = ''; $('#drawerAssetSearch').value = ''; renderCanvasDrawer(); $('#drawerAssetSearch').focus(); };
  $('#drawerAssetSearch').addEventListener('keydown', e => {
    if (e.key === 'Escape' && state.drawerQuery.q) { e.preventDefault(); e.stopPropagation(); state.drawerQuery.q = ''; $('#drawerAssetSearch').value = ''; renderCanvasDrawer(); }
  });
  $('#drawerImportBtn').onclick = () => {
    const id = nextAssetId++;
    const targetGroup = state.drawerQuery.view.startsWith('g:') ? state.drawerQuery.view.slice(2) : '';
    const sample = WORKS[id % WORKS.length];
    assets.push({
      id, name: `${sample.name} · 新导入`, kind: 'image', src: sample.src,
      ratio: 1.25, w: 1280, h: 1024, sizeBytes: '3.1 MB', shape: '横幅',
      tone: '冷色', swatch: '青蓝', stars: 0, tags: ['自然光'],
      group: targetGroup, fav: false, deleted: false,
      desc: '在画布抽屉中快速导入的参考素材',
      palette: ['#a9cfe0', '#7498ae', '#e9eae7', '#354b5c', '#53453f'],
      order: id + 10, added: '刚刚'
    });
    if (!targetGroup && state.drawerQuery.view !== 'all' && state.drawerQuery.view !== 'recent') state.drawerQuery.view = 'all';
    state.drawerSelectedIds = new Set([id]);
    syncAssetSurfaces(true);
    showToast(`已导入素材「${sample.name} · 新导入」`);
  };

  $('[data-dflt="color"]').onclick = e => {
    const dq = state.drawerQuery;
    const box = document.createElement('div');
    box.innerHTML = '<div class="pop-head">按主色相近筛选（12 色暗房色盘）</div><div class="pop-swatches"></div>';
    const grid = box.querySelector('.pop-swatches');
    DARKROOM_SWATCHES.forEach(sw => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'pop-swatch' + (dq.color === sw.name ? ' active' : '');
      b.style.background = sw.hex;
      b.title = sw.name;
      b.onclick = () => {
        dq.color = dq.color === sw.name ? '' : sw.name;
        dq.colorHex = dq.color ? sw.hex : '';
        closePopover();
        renderCanvasDrawer();
      };
      grid.append(b);
    });
    if (dq.color) {
      const clr = document.createElement('button');
      clr.type = 'button'; clr.className = 'pop-item'; clr.textContent = '清除颜色筛选';
      clr.onclick = () => { dq.color = ''; dq.colorHex = ''; closePopover(); renderCanvasDrawer(); };
      box.append(clr);
    }
    openPopover(e.currentTarget, [], { align: 'start', customNode: box, noAutoFocus: true });
  };
  $('[data-dflt="shape"]').onclick = e => {
    const dq = state.drawerQuery;
    openPopover(e.currentTarget, [
      { label: '不限画幅', checked: !dq.shape, action: () => { dq.shape = ''; renderCanvasDrawer(); } },
      ...['横幅', '竖幅', '方形'].map(s => ({
        label: s, checked: dq.shape === s,
        action: () => { dq.shape = dq.shape === s ? '' : s; renderCanvasDrawer(); }
      }))
    ], { align: 'start' });
  };
  $('[data-dflt="rating"]').onclick = e => {
    const dq = state.drawerQuery;
    openPopover(e.currentTarget, [
      { label: '不限评分', checked: !dq.rating, action: () => { dq.rating = ''; renderCanvasDrawer(); } },
      { label: '5 星', checked: dq.rating === '5', action: () => { dq.rating = '5'; renderCanvasDrawer(); } },
      { label: '4.5 星以上', checked: dq.rating === '4.5', action: () => { dq.rating = '4.5'; renderCanvasDrawer(); } },
      { label: '4 星以上', checked: dq.rating === '4', action: () => { dq.rating = '4'; renderCanvasDrawer(); } },
      { label: '3 星以上', checked: dq.rating === '3', action: () => { dq.rating = '3'; renderCanvasDrawer(); } },
      { label: '未评分', checked: dq.rating === 'unrated', action: () => { dq.rating = 'unrated'; renderCanvasDrawer(); } }
    ], { align: 'start' });
  };
  $('[data-dflt="tag"]').onclick = e => {
    const dq = state.drawerQuery;
    openPopover(e.currentTarget, [
      ...allTags.map(t => ({
        label: t.name, checked: dq.tags.includes(t.name),
        action: () => {
          if (dq.tags.includes(t.name)) dq.tags = dq.tags.filter(x => x !== t.name);
          else dq.tags.push(t.name);
          renderCanvasDrawer();
        }
      })),
      ...(dq.tags.length > 1 ? ['sep', {
        label: `切换条件：当前${dq.tagMode === 'all' ? '同时满足' : '满足任一'}`,
        action: () => { dq.tagMode = dq.tagMode === 'all' ? 'any' : 'all'; renderCanvasDrawer(); }
      }] : []),
      ...(dq.tags.length ? ['sep', { label: '清除已选标签', action: () => { dq.tags = []; renderCanvasDrawer(); } }] : [])
    ], { align: 'start' });
  };

  // Drawer Rubber-Band Marquee Selection (>6px deadzone, production parity!)
  const drawerWallStage = $('#drawerWallStage');
  const drawerMarquee = $('#drawerMarquee');
  let drawerMarqueeDrag = null;
  let suppressDrawerClick = false;

  drawerWallStage.addEventListener('pointerdown', e => {
    if (e.button !== 0 || e.target.closest('.drawer-tile, button, input, .empty-state')) return;
    const rect = drawerWallStage.getBoundingClientRect();
    drawerMarqueeDrag = {
      sx: e.clientX, sy: e.clientY,
      ox: e.clientX - rect.left, oy: e.clientY - rect.top + drawerWallStage.scrollTop,
      additive: e.metaKey || e.ctrlKey,
      base: new Set(state.drawerSelectedIds),
      active: false
    };
  });
  window.addEventListener('pointermove', e => {
    if (!drawerMarqueeDrag) return;
    const dx = e.clientX - drawerMarqueeDrag.sx;
    const dy = e.clientY - drawerMarqueeDrag.sy;
    if (!drawerMarqueeDrag.active) {
      if (Math.abs(dx) + Math.abs(dy) < 6) return;
      drawerMarqueeDrag.active = true;
      drawerMarquee.hidden = false;
    }
    const sr = drawerWallStage.getBoundingClientRect();
    const cx = e.clientX - sr.left;
    const cy = e.clientY - sr.top + drawerWallStage.scrollTop;
    drawerMarquee.style.left = Math.min(drawerMarqueeDrag.ox, cx) + 'px';
    drawerMarquee.style.top = Math.min(drawerMarqueeDrag.oy, cy) + 'px';
    drawerMarquee.style.width = Math.abs(cx - drawerMarqueeDrag.ox) + 'px';
    drawerMarquee.style.height = Math.abs(cy - drawerMarqueeDrag.oy) + 'px';

    const mr = drawerMarquee.getBoundingClientRect();
    const next = drawerMarqueeDrag.additive ? new Set(drawerMarqueeDrag.base) : new Set();
    all('.drawer-tile', drawerWallStage).forEach(tile => {
      const tr = tile.getBoundingClientRect();
      if (!(tr.right < mr.left || tr.left > mr.right || tr.bottom < mr.top || tr.top > mr.bottom)) {
        next.add(Number(tile.dataset.id));
      }
    });
    state.drawerSelectedIds = next;
    all('.drawer-tile', drawerWallStage).forEach(tile => {
      const on = next.has(Number(tile.dataset.id));
      tile.classList.toggle('chosen', on);
      tile.setAttribute('aria-pressed', String(on));
    });
    $('#drawerAssetWall').classList.toggle('multi-active', next.size > 1);
  });
  window.addEventListener('pointerup', () => {
    if (!drawerMarqueeDrag) return;
    if (drawerMarqueeDrag.active) {
      suppressDrawerClick = true;
      drawerMarquee.hidden = true;
      renderDrawerAssetsFooter();
    }
    drawerMarqueeDrag = null;
  });
  drawerWallStage.addEventListener('click', e => {
    if (suppressDrawerClick) { suppressDrawerClick = false; return; }
    if (e.target.closest('.drawer-tile, button, input, .empty-state')) return;
    if (state.drawerSelectedIds.size) {
      state.drawerSelectedIds.clear();
      renderCanvasDrawer();
    }
  });

  // Canvas Drag-and-Drop Receiver for Assets dragged from LibraryDrawer!
  canvasRoot.addEventListener('dragover', e => {
    if (!e.dataTransfer.types.includes('text/eurika-drawer-assets')) return;
    if (e.target.closest('.left-drawer')) {
      canvasRoot.classList.remove('is-asset-drop');
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    canvasRoot.classList.add('is-asset-drop');
  });
  canvasRoot.addEventListener('dragleave', e => {
    if (!canvasRoot.contains(e.relatedTarget) || e.relatedTarget?.closest?.('.left-drawer')) {
      canvasRoot.classList.remove('is-asset-drop');
    }
  });
  canvasRoot.addEventListener('drop', e => {
    canvasRoot.classList.remove('is-asset-drop');
    if (e.target.closest('.left-drawer')) return;
    const raw = e.dataTransfer.getData('text/eurika-drawer-assets');
    if (!raw) return;
    e.preventDefault();
    const ids = raw.split(',').map(Number).filter(n => !Number.isNaN(n));
    const list = ids.map(id => assets.find(a => a.id === id)).filter(Boolean);
    if (list.length) {
      placeAssetsOnCurrentCanvas(list, screenToWorld(e.clientX, e.clientY));
    }
  });

  function renderAgentPanel() {
    if (!state.agentOpen) return;
    const b = getBoard(state.currentProjId);
    const scroll = $('#agentScroll');
    scroll.replaceChildren();

    if (!b.chat.length) {
      scroll.innerHTML =
        '<div class="agent-empty"><h3>让创作助手陪你把想法落到画布上</h3>' +
        '<p>助手会读取当前画布节点与参考关系，输入 @ 可精准引用节点。首次发送前会确认外发说明。</p>' +
        '<div class="starter-grid">' +
        '<button type="button" class="starter-btn" data-st="读一读当前画布，帮我理清下一步拍摄重点">读一读当前画布，帮我理清下一步拍摄重点</button>' +
        '<button type="button" class="starter-btn" data-st="为这次拍摄写一份包含 3 个机位的轻量方案">为这次拍摄写一份包含 3 个机位的轻量方案</button>' +
        '<button type="button" class="starter-btn" data-st="优化画布里选中图片节点的提示词与光线描述">优化画布里选中图片节点的提示词与光线描述</button>' +
        '</div></div>';
      all('[data-st]', scroll).forEach(btn => {
        btn.onclick = () => {
          $('#agentInput').value = btn.dataset.st;
          $('#agentSendBtn').disabled = false;
          $('#agentInput').focus();
        };
      });
    } else {
      b.chat.forEach(m => {
        if (m.role === 'user') {
          const d = document.createElement('div');
          d.className = 'msg-user';
          d.textContent = m.text;
          scroll.append(d);
        } else {
          if (m.think) {
            const det = document.createElement('details');
            det.className = 'msg-think';
            det.innerHTML = `<summary>已思考 · 1.2s</summary><p>${esc(m.think)}</p>`;
            scroll.append(det);
          }
          const ai = document.createElement('div');
          ai.className = 'msg-ai';
          ai.innerHTML = esc(m.text).replace(/\n/g, '<br>');
          scroll.append(ai);
        }
      });
      scroll.scrollTop = scroll.scrollHeight;
    }

    // Production auto-attach selected canvas images above agent input
    const selImgs = b.nodes.filter(n => state.canvasSelectedIds.has(n.id) && n.kind === 'image' && n.src);
    const refHost = $('#agentAutoRefs');
    refHost.replaceChildren();
    refHost.hidden = !selImgs.length;
    if (selImgs.length) {
      selImgs.slice(0, 3).forEach(n => {
        const chip = document.createElement('span');
        chip.className = 'draft-ref';
        chip.innerHTML = `<img alt="" src="${n.src}"><span>已附上：${esc(n.title)}</span>`;
        refHost.append(chip);
      });
    }

    // Context Ring (18px SVG arc)
    const pct = Math.min(1, state.agentTokensUsed / state.agentTokensLimit);
    const circ = 47.12;
    const fill = $('#ctxRingFill');
    fill.style.strokeDashoffset = String(circ * (1 - pct));
    fill.classList.toggle('warm', pct >= 0.6);
  }

  function renderCanvas() {
    if (!state.canvasOpen) return;
    canvasStage.style.transform = `translate(-50%,-50%) translate(${state.dx}px,${state.dy}px) scale(${state.zoom})`;
    $('#zoomResetBtn').textContent = Math.round(state.zoom * 100) + '%';
    syncBoardChrome();
    renderCanvasNodes();
    renderWires();
    renderCanvasSelectionUI();
    renderCanvasDrawer();
    renderAgentPanel();
    renderMinimap();
  }

  function fitCanvas() {
    const b = getBoard(state.currentProjId);
    if (!b.nodes.length) { state.zoom = 1; state.dx = 0; state.dy = 0; renderCanvas(); return; }
    const padX = innerWidth < 690 ? 44 : 180;
    const padY = innerWidth < 690 ? 220 : 180;
    const minX = Math.min(...b.nodes.map(n => n.x));
    const minY = Math.min(...b.nodes.map(n => n.y - 36));
    const maxX = Math.max(...b.nodes.map(n => n.x + n.w));
    const maxY = Math.max(...b.nodes.map(n => n.y + n.h + 150));
    state.zoom = Math.max(0.25, Math.min(1.1, Math.min((innerWidth - padX) / Math.max(360, maxX - minX), (innerHeight - padY) / Math.max(260, maxY - minY))));
    state.dx = (720 - (minX + maxX) / 2) * state.zoom;
    state.dy = (450 - (minY + maxY) / 2) * state.zoom;
    renderCanvas();
  }

  function focusNode(nodeId) {
    const b = getBoard(state.currentProjId);
    const nd = b.nodes.find(n => n.id === nodeId);
    if (!nd) return;
    state.dx = (720 - (nd.x + nd.w / 2)) * state.zoom;
    state.dy = (450 - (nd.y + nd.h / 2)) * state.zoom - (nd.kind !== 'text' ? 36 : 0);
    renderCanvas();
  }

  function openCanvas(projId, opts = {}) {
    const proj = projects.find(p => p.id === projId) || projects[0];
    state.currentProjId = proj.id;
    if (!state.canvasOpen) state.preCanvasView = state.view;
    closeMobileNav();
    closePopover();
    finishInlineTextEdit();
    state.canvasOpen = true;
    state.handMode = false;
    state.tempHand = false;
    state.selectedWireId = null;
    state.npMode = 'prompt';
    state.drawerOpen = false;
    state.agentOpen = Boolean(opts.openAgent);
    $('#saveStatus').hidden = true;
    $('#canvasProjName').textContent = proj.name;
    canvasRoot.hidden = false;

    const b = getBoard(proj.id);
    const def = b.nodes.find(n => n.id === 'n1') || b.nodes[0];
    state.canvasSelectedIds = def ? new Set([def.id]) : new Set();

    if (!opts.skipHash && state.signed) setHash('canvas');
    fitCanvas();
    syncToastFloor();
  }

  function closeCanvas(updateHash = true) {
    finishInlineTextEdit();
    state.canvasOpen = false;
    canvasRoot.hidden = true;
    closePopover();
    if (state.view === 'home') renderHome();
    if (state.view === 'projects') renderProjects();
    if (updateHash && state.signed) setHash(state.preCanvasView || state.view || 'home');
    syncToastFloor();
  }

  // Canvas Magnetic Port Pull (Production magneticPorts.ts physics: 48px pull radius!)
  canvasRoot.addEventListener('pointermove', e => {
    if (canvasDrag || wireDrag || state.handMode || state.tempHand || innerWidth < 690) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    all('.c-port', canvasNodesEl).forEach(port => {
      const r = port.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const dist = Math.hypot(e.clientX - cx, e.clientY - cy);
      if (dist < 48) {
        const pull = Math.min(0.32, 12 / Math.max(16, dist));
        port.classList.add('near');
        port.style.transform = `translate3d(${((e.clientX - cx) * pull).toFixed(1)}px, ${((e.clientY - cy) * pull).toFixed(1)}px, 0)`;
      } else if (port.classList.contains('near')) {
        port.classList.remove('near');
        port.style.transform = '';
      }
    });
  });

  // Canvas Pointer Down / Move / Up (4px drag deadzone, Marquee select, Free wire snap, Resize)
  canvasRoot.addEventListener('pointerdown', e => {
    if (e.target.closest('.canvas-pill, .canvas-panel, .left-drawer, .agent-panel, .minimap, .wire-cut-btn, .c-port, .c-resize-handle, .c-text-edit, .c-node-title-edit, .canvas-mobile-sheet')) return;
    finishInlineTextEdit();
    closePopover();
    const b = getBoard(state.currentProjId);
    const activeHand = state.handMode || state.tempHand || e.button === 1;
    const hitNodeEl = activeHand ? null : e.target.closest('.c-node');

    if (hitNodeEl) {
      const id = hitNodeEl.dataset.id;
      if (e.metaKey || e.ctrlKey || e.shiftKey) {
        if (state.canvasSelectedIds.has(id)) state.canvasSelectedIds.delete(id);
        else state.canvasSelectedIds.add(id);
      } else if (!state.canvasSelectedIds.has(id)) {
        state.canvasSelectedIds = new Set([id]);
      }
      state.selectedWireId = null;
      state.npMode = 'prompt';
      renderCanvas();

      const movers = b.nodes.filter(n => state.canvasSelectedIds.has(n.id)).map(n => ({ n, ox: n.x, oy: n.y }));
      canvasDrag = { type: 'nodes', sx: e.clientX, sy: e.clientY, movers, moved: false };
      return;
    }

    if (activeHand) {
      canvasRoot.setPointerCapture(e.pointerId);
      canvasDrag = { type: 'pan', sx: e.clientX, sy: e.clientY, odx: state.dx, ody: state.dy, moved: false };
    } else if (e.button === 0) {
      // Blank drag in Select mode: Marquee Multi-Select (or click clears selection)
      canvasRoot.setPointerCapture(e.pointerId);
      canvasDrag = { type: 'marquee', sx: e.clientX, sy: e.clientY, moved: false };
    }
  });

  canvasRoot.addEventListener('pointermove', e => {
    const b = getBoard(state.currentProjId);
    if (wireDrag) {
      const pt = screenToWorld(e.clientX, e.clientY);
      wireDrag.x = pt.x; wireDrag.y = pt.y;
      // 18px screen-space snap halo (production parity!)
      const halo = 18 / state.zoom;
      let snap = null;
      for (const n of b.nodes) {
        if (n.id === wireDrag.fromId) continue;
        if (pt.x >= n.x - halo && pt.x <= n.x + n.w + halo && pt.y >= n.y - halo && pt.y <= n.y + n.h + halo) {
          snap = n.id;
          break;
        }
      }
      if (wireDrag.snapNodeId !== snap) {
        wireDrag.snapNodeId = snap;
        all('.c-node', canvasNodesEl).forEach(el => el.classList.toggle('snap-target', el.dataset.id === snap));
      }
      renderWires();
      return;
    }

    if (!canvasDrag) return;
    const mx = e.clientX - canvasDrag.sx;
    const my = e.clientY - canvasDrag.sy;

    if (canvasDrag.type === 'resize') {
      const nw = Math.max(150, Math.round(canvasDrag.ow + mx / state.zoom));
      const nh = canvasDrag.node.kind === 'text'
        ? Math.max(96, Math.round(canvasDrag.oh + my / state.zoom))
        : Math.max(110, Math.round(nw / canvasDrag.aspect));
      canvasDrag.node.w = nw;
      canvasDrag.node.h = nh;
      const el = $(`.c-node[data-id="${canvasDrag.node.id}"]`);
      if (el) {
        el.style.width = nw + 'px'; el.style.height = nh + 'px';
        let pill = el.querySelector('.c-size-pill');
        if (!pill) { pill = document.createElement('span'); pill.className = 'c-size-pill'; el.querySelector('.c-node-card').append(pill); }
        pill.textContent = `${nw} × ${nh}`;
      }
      renderWires();
      renderCanvasSelectionUI();
      return;
    }

    if (!canvasDrag.moved) {
      if (Math.hypot(mx, my) < 4) return;
      canvasDrag.moved = true;
      if (canvasDrag.type === 'nodes') {
        pushHistory(b);
        canvasRoot.setPointerCapture(e.pointerId);
      }
      if (canvasDrag.type === 'pan' || canvasDrag.type === 'nodes') canvasRoot.classList.add('is-dragging');
      if (canvasDrag.type === 'marquee') canvasMarquee.hidden = false;
    }

    if (canvasDrag.type === 'nodes') {
      canvasDrag.movers.forEach(m => {
        m.n.x = Math.round(m.ox + mx / state.zoom);
        m.n.y = Math.round(m.oy + my / state.zoom);
        const el = $(`.c-node[data-id="${m.n.id}"]`);
        if (el) { el.style.left = m.n.x + 'px'; el.style.top = m.n.y + 'px'; }
      });
      nodeToolbar.hidden = true;
      nodePrompt.hidden = true;
      renderWires();
      renderMinimap();
    } else if (canvasDrag.type === 'pan') {
      state.dx = canvasDrag.odx + mx;
      state.dy = canvasDrag.ody + my;
      applyCanvasViewport();
    } else if (canvasDrag.type === 'marquee') {
      const x = Math.min(canvasDrag.sx, e.clientX);
      const y = Math.min(canvasDrag.sy, e.clientY);
      const w = Math.abs(mx);
      const h = Math.abs(my);
      canvasMarquee.style.left = x + 'px';
      canvasMarquee.style.top = y + 'px';
      canvasMarquee.style.width = w + 'px';
      canvasMarquee.style.height = h + 'px';
      const mr = { left: x, top: y, right: x + w, bottom: y + h };
      const next = new Set();
      all('.c-node', canvasNodesEl).forEach(el => {
        const r = el.getBoundingClientRect();
        if (!(r.right < mr.left || r.left > mr.right || r.bottom < mr.top || r.top > mr.bottom)) next.add(el.dataset.id);
      });
      state.canvasSelectedIds = next;
      all('.c-node', canvasNodesEl).forEach(el => el.classList.toggle('pick', next.has(el.dataset.id)));
    }
  });

  function finishCanvasPointer(e) {
    const b = getBoard(state.currentProjId);
    if (wireDrag) {
      const wd = wireDrag;
      wireDrag = null;
      if (e && canvasRoot.hasPointerCapture(e.pointerId)) try { canvasRoot.releasePointerCapture(e.pointerId); } catch {}
      if (wd.snapNodeId) {
        const exists = b.wires.some(w => w.from === wd.fromId && w.to === wd.snapNodeId);
        if (!exists) {
          pushHistory(b);
          b.wires.push({ id: 'w' + (++nextNodeUid), from: wd.fromId, to: wd.snapNodeId });
          showToast('已建立参考连线');
        }
        renderCanvas();
      } else {
        // Production drop-to-create downstream menu!
        renderWires();
        openPopover(null, [
          { heading: '在此处生成下游节点' },
          { label: '新建图像节点并连线', action: () => spawnConnectedNode(wd.fromId, 'image', '', { x: wd.x, y: wd.y }) },
          { label: '新建文字卡片并连线', action: () => spawnConnectedNode(wd.fromId, 'text', '', { x: wd.x, y: wd.y }) }
        ], { point: { x: e.clientX, y: e.clientY } });
      }
      return;
    }

    if (!canvasDrag) return;
    if (e && canvasRoot.hasPointerCapture(e.pointerId)) try { canvasRoot.releasePointerCapture(e.pointerId); } catch {}
    canvasRoot.classList.remove('is-dragging');
    const cd = canvasDrag;
    canvasDrag = null;

    if (cd.type === 'resize') {
      all('.c-size-pill', canvasNodesEl).forEach(p => p.remove());
      markBoardDirty();
      renderCanvas();
    } else if (cd.type === 'nodes') {
      renderCanvas();
    } else if (cd.type === 'marquee') {
      canvasMarquee.hidden = true;
      if (!cd.moved) {
        state.canvasSelectedIds.clear();
        state.selectedWireId = null;
      }
      renderCanvas();
    }
  }
  canvasRoot.addEventListener('pointerup', finishCanvasPointer);
  canvasRoot.addEventListener('pointercancel', finishCanvasPointer);

  const CANVAS_MIN_ZOOM = 0.1;
  const CANVAS_MAX_ZOOM = 4;

  function applyCanvasViewport() {
    canvasStage.style.transform = `translate(-50%,-50%) translate(${state.dx}px,${state.dy}px) scale(${state.zoom})`;
    $('#zoomResetBtn').textContent = Math.round(state.zoom * 100) + '%';
    if (!wireCutBtn.hidden) {
      wireCutBtn.style.transform = `translate(-50%, -50%) scale(${1 / Math.max(0.35, state.zoom)})`;
    }
    positionCanvasSelectionUI();
    renderMinimap();
  }

  canvasRoot.addEventListener('wheel', e => {
    if (e.target.closest('textarea, .left-drawer, .agent-panel, .node-prompt, #popover')) return;
    e.preventDefault();
    if (!popover.hidden) closePopover();
    all('.c-port.near', canvasNodesEl).forEach(port => {
      port.classList.remove('near');
      port.style.transform = '';
    });

    const unit = e.deltaMode === 1 ? 20 : e.deltaMode === 2 ? innerHeight * 0.8 : 1;
    const rawX = e.deltaX * unit;
    const rawY = e.deltaY * unit;

    // Production CanvasView.tsx parity:
    // panOnScroll (Free) + zoomOnScroll={false} + zoomActivationKeyCode={['Control', 'Meta']} + trackpad pinch (ctrlKey)
    if (e.metaKey || e.ctrlKey) {
      const isPinch = e.ctrlKey && !e.metaKey && e.deltaMode === 0 && Math.abs(e.deltaY) < 40;
      const factor = isPinch ? 0.008 : 0.002;
      const step = Math.max(-0.45, Math.min(0.45, -rawY * factor));
      const nextZ = Math.max(CANVAS_MIN_ZOOM, Math.min(CANVAS_MAX_ZOOM, state.zoom * Math.exp(step)));
      const cx = e.clientX - innerWidth / 2;
      const cy = e.clientY - innerHeight / 2;
      const ratio = nextZ / state.zoom;
      state.dx = cx - (cx - state.dx) * ratio;
      state.dy = cy - (cy - state.dy) * ratio;
      state.zoom = nextZ;
    } else {
      const panX = e.shiftKey && rawX === 0 ? rawY : rawX;
      const panY = e.shiftKey && rawX === 0 ? 0 : rawY;
      state.dx -= panX;
      state.dy -= panY;
    }
    applyCanvasViewport();
  }, { passive: false });

  // Canvas Chrome Buttons
  $('#canvasBackBtn').onclick = () => closeCanvas(true);
  $('#boardMenuBtn').onclick = e => {
    const proj = projects.find(p => p.id === state.currentProjId);
    openPopover(e.currentTarget, [
      { label: '重命名项目', action: () => {
        openConfirm({
          title: '重命名项目',
          bodyHTML: `<input class="ro-input" id="boardRenameIn" style="cursor:text;color:var(--ink-strong);margin:4px 0 0" value="${esc(proj.name)}" maxlength="200">`,
          primaryLabel: '保存名称',
          onPrimary: () => {
            const v = $('#boardRenameIn')?.value.trim();
            if (v && v !== proj.name) {
              proj.name = v;
              $('#canvasProjName').textContent = v;
              renderHome();
              showToast(`已重命名为「${v}」`);
            }
          }
        });
        setTimeout(() => { const i = $('#boardRenameIn'); if (i) { i.focus(); i.select(); } }, 40);
      }},
      { label: '返回全部项目', action: () => { closeCanvas(false); navigate('projects'); } },
      { label: '返回创意首页', action: () => { closeCanvas(false); navigate('home'); } }
    ], { align: 'start' });
  };

  $('#toolAddBtn').onclick = e => {
    const b = getBoard(state.currentProjId);
    openPopover(e.currentTarget, [
      { label: '添加文字卡片 (T)', action: () => spawnConnectedNode(null, 'text', '', screenToWorld(innerWidth / 2 - 120, innerHeight / 2)) },
      { label: '添加空白图像节点 (I)', action: () => spawnConnectedNode(null, 'image', '', screenToWorld(innerWidth / 2 - 150, innerHeight / 2)) },
      { label: '从资产库放入图片', action: () => { state.drawerOpen = true; state.drawerTab = 'assets'; renderCanvas(); } },
      ...(!b.nodes.length ? ['sep', { label: '载入示例画布节点', action: () => {
        const sample = makeBoardPreset({ id: 0, preset: 'wind' });
        b.nodes = sample.nodes; b.wires = sample.wires;
        state.canvasSelectedIds = new Set(['n1']);
        fitCanvas();
        showToast('已载入示例节点');
      }}] : [])
    ], { align: 'start' });
  };
  $('#toolSelectBtn').onclick = () => { state.handMode = false; syncBoardChrome(); };
  $('#toolHandBtn').onclick = () => { state.handMode = true; syncBoardChrome(); };
  $('#toolTreeBtn').onclick = () => {
    if (state.drawerOpen && state.drawerTab === 'outline') state.drawerOpen = false;
    else { state.drawerOpen = true; state.drawerTab = 'outline'; }
    renderCanvas();
  };
  $('#toolLibBtn').onclick = () => {
    if (state.drawerOpen && state.drawerTab === 'assets') state.drawerOpen = false;
    else { state.drawerOpen = true; state.drawerTab = 'assets'; }
    renderCanvas();
  };
  $('#drawerCloseBtn').onclick = () => { state.drawerOpen = false; renderCanvas(); };
  $('#drawerWidthBtn').onclick = () => { state.drawerWide = !state.drawerWide; renderCanvas(); };
  all('#drawerTabSeg .seg-btn').forEach(btn => {
    btn.onclick = () => {
      state.drawerTab = btn.dataset.tab;
      all('#drawerTabSeg .seg-btn').forEach(x => x.classList.toggle('active', x === btn));
      syncSegmented($('#drawerTabSeg'), false);
      renderCanvas();
    };
  });

  $('#toolHelpBtn').onclick = () => {
    openConfirm({
      title: '画布快捷键与交互',
      bodyHTML:
        '<p>· <strong>平移画布</strong>：滚轮 / 双指滑动（Shift+滚轮横向）、中键拖动、<strong>H</strong> 或未选中时按住 <strong>空格</strong> 拖动</p>' +
        '<p>· <strong>缩放画布</strong>：<strong>⌘（Mac）/ Ctrl（Windows）+ 滚轮</strong>（或双指捏合） · <strong>0 / ⇧1</strong> 适应画布 · <strong>⌘0</strong> 重置 100% · <strong>+ / -</strong> 缩放</p>' +
        '<p>· <strong>选择与预览</strong>：<strong>V</strong> 选择（空白拖拽框选多节点） · <strong>选中图片按空格</strong> FLIP 全屏预览 · <strong>双击文字节点</strong> 就地编辑 · <strong>双击标题</strong> 重命名</p>' +
        '<p>· <strong>参考连线</strong>：悬停节点端口磁吸牵引，拖出建立参考连线；<strong>双击连线</strong> 断开</p>' +
        '<p>· <strong>编辑快捷键</strong>：<strong>⌘/Ctrl+Z</strong> 撤销 · <strong>⇧⌘Z</strong> 重做 · <strong>⌘D</strong> 复制 · <strong>Delete</strong> 删除 · <strong>方向键</strong> 微调 1px（Shift 10px）</p>',
      primaryLabel: '知道了',
      secondaryLabel: ''
    });
  };

  $('#undoBtn').onclick = undoBoard;
  $('#redoBtn').onclick = redoBoard;
  $('#zoomOutBtn').onclick = () => { state.zoom = Math.max(CANVAS_MIN_ZOOM, state.zoom * 0.85); renderCanvas(); };
  $('#zoomResetBtn').onclick = () => { state.zoom = 1; state.dx = 0; state.dy = 0; renderCanvas(); };
  $('#zoomInBtn').onclick = () => { state.zoom = Math.min(CANVAS_MAX_ZOOM, state.zoom * 1.18); renderCanvas(); };
  $('#zoomFitBtn').onclick = fitCanvas;
  $('#minimapBtn').onclick = () => { state.minimapOn = !state.minimapOn; renderCanvas(); };

  // Creative Assistant Bindings
  $('#openAgentBtn').onclick = () => { state.agentOpen = true; renderCanvas(); $('#agentInput').focus(); };
  $('#agentCloseBtn').onclick = () => { state.agentOpen = false; renderCanvas(); };
  $('#agentNewChatBtn').onclick = () => {
    const b = getBoard(state.currentProjId);
    b.chat = [];
    state.agentTokensUsed = 6200;
    renderAgentPanel();
    showToast('已开始新对话');
  };
  $('#agentMoreBtn').onclick = e => {
    openPopover(e.currentTarget, [
      { label: '外发说明与授权状态', action: () => $('#manageEgressBtn').click() },
      { label: '压缩上下文 (/compact)', action: () => {
        state.agentTokensUsed = Math.max(4200, Math.round(state.agentTokensUsed * 0.38));
        renderAgentPanel();
        showToast('已压缩对话上下文（约节省 62% token）');
      }}
    ]);
  };
  $('#agentContextBtn').onclick = e => {
    const pct = Math.round((state.agentTokensUsed / state.agentTokensLimit) * 100);
    openPopover(e.currentTarget, [
      { heading: `上下文占用 · ${pct}% (${(state.agentTokensUsed / 1000).toFixed(1)}k / 128k)` },
      { label: '系统指令与工具', sub: '约 6.2k token', disabled: true },
      { label: '画布节点与参考图', sub: `约 ${((state.agentTokensUsed - 6200) / 1000).toFixed(1)}k token`, disabled: true },
      'sep',
      { label: '立即压缩上下文', action: () => {
        state.agentTokensUsed = Math.max(4200, Math.round(state.agentTokensUsed * 0.4));
        renderAgentPanel();
        showToast('上下文已压缩');
      }}
    ], { preferTop: true, align: 'start' });
  };
  $('#agentAtBtn').onclick = e => {
    const b = getBoard(state.currentProjId);
    openPopover(e.currentTarget, b.nodes.length
      ? b.nodes.map(n => ({
          label: '@' + n.title,
          action: () => {
            const ta = $('#agentInput');
            ta.value += (ta.value && !ta.value.endsWith(' ') ? ' ' : '') + '@' + n.title + ' ';
            $('#agentSendBtn').disabled = !ta.value.trim();
            ta.focus();
          }
        }))
      : [{ label: '当前画布还没有节点', disabled: true }], { preferTop: true, align: 'start' });
  };
  $('#agentInput').oninput = e => { $('#agentSendBtn').disabled = !e.target.value.trim(); };
  $('#agentInput').addEventListener('keydown', e => {
    if (e.isComposing) return;
    if (!e.shiftKey && e.key === 'Enter') { e.preventDefault(); $('#agentForm').requestSubmit(); }
  });
  $('#agentForm').onsubmit = e => {
    e.preventDefault();
    const ta = $('#agentInput');
    const txt = ta.value.trim();
    if (!txt) return;
    ensureEgressConsent(() => {
      const b = getBoard(state.currentProjId);
      b.chat.push(
        { role: 'user', text: txt },
        {
          role: 'ai',
          think: '已读取画布选中节点与连线关系。本演示为离线设计评审，未调用真实外部模型。',
          text: `收到你的方向「${txt.slice(0, 28)}${txt.length > 28 ? '…' : ''}」。建议先锁定主光源角度，再通过节点输出口连线派生出 2 组构图备选进行版本对比。`
        }
      );
      state.agentTokensUsed = Math.min(state.agentTokensLimit - 4000, state.agentTokensUsed + 9400);
      ta.value = '';
      $('#agentSendBtn').disabled = true;
      renderAgentPanel();
    });
  };

  /* ========================================================================
     8. GLOBAL KEYBOARD SHORTCUT MATRIX (Production Parity)
     ======================================================================== */
  const inEditable = t => Boolean(t && t.closest && t.closest('input, textarea, select, [contenteditable="true"]'));

  document.addEventListener('keydown', e => {
    if (e.isComposing || e.defaultPrevented) return;
    if (lbState.open) {
      if (e.key === 'Escape') {
        if (!popover.hidden) { e.preventDefault(); closePopover(true); return; }
        e.preventDefault(); closeLightbox();
        return;
      }
      if (inEditable(e.target)) return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); stepLightbox(-1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); stepLightbox(1); }
      else if (/^[0-5]$/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const cur = lbState.list[lbState.idx];
        if (cur && typeof cur.assetId === 'number') {
          const a = assets.find(x => x.id === cur.assetId && !x.deleted);
          if (a) { a.stars = Number(e.key); renderLbItem(); syncAssetSurfaces(true); showToast(a.stars ? `已评为 ${a.stars} 星` : '已清除评分'); }
        }
      }
      return;
    }

    const dlgOpen = signinDialog.open || confirmDialog.open;
    if (e.key === 'Escape') {
      if (!popover.hidden) { closePopover(true); return; }
      if (dlgOpen) return;
      if (body.classList.contains('nav-open')) { closeMobileNav(true); return; }
      if (state.canvasOpen) {
        if (editingTextNodeId) { finishInlineTextEdit(); return; }
        if (state.drawerOpen) {
          if (state.drawerTab === 'assets' && state.drawerSelectedIds.size) {
            state.drawerSelectedIds.clear();
            renderCanvasDrawer();
            return;
          }
          state.drawerOpen = false;
          renderCanvas();
          return;
        }
        if (state.selectedWireId) { state.selectedWireId = null; renderWires(); return; }
        if (state.canvasSelectedIds.size) { state.canvasSelectedIds.clear(); renderCanvas(); return; }
      }
      if (state.view === 'assets' && state.selectedAssetIds.size) {
        state.selectedAssetIds.clear();
        renderAssets();
      }
      return;
    }

    if (dlgOpen || inEditable(e.target)) return;

    // Canvas Drawer Assets shortcuts when focus is inside #leftDrawer (Production LibraryDrawer parity!)
    if (state.canvasOpen && state.drawerOpen && state.drawerTab === 'assets' && e.target.closest?.('#leftDrawer')) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        state.drawerSelectedIds = new Set(getDrawerFilteredAssets(false).map(a => a.id));
        renderCanvasDrawer();
        return;
      }
      if (!e.metaKey && !e.ctrlKey && !e.altKey && /^[0-5]$/.test(e.key) && state.drawerSelectedIds.size) {
        e.preventDefault();
        const v = Number(e.key);
        let changed = 0;
        assets.forEach(a => { if (state.drawerSelectedIds.has(a.id) && !a.deleted) { a.stars = v; changed++; } });
        if (changed) {
          syncAssetSurfaces(true);
          showToast(v ? `已评为 ${v} 星${changed > 1 ? `（${changed} 项）` : ''}` : '已清除评分');
        }
        return;
      }
    }

    // Canvas shortcuts
    if (state.canvasOpen) {
      const k = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && k === 'z') { e.preventDefault(); e.shiftKey ? redoBoard() : undoBoard(); return; }
      if ((e.metaKey || e.ctrlKey) && k === 'y') { e.preventDefault(); redoBoard(); return; }
      if ((e.metaKey || e.ctrlKey) && k === 'd') { e.preventDefault(); duplicateSelectedNodes(); return; }
      if ((e.metaKey || e.ctrlKey) && k === 'a') {
        e.preventDefault();
        state.canvasSelectedIds = new Set(getBoard(state.currentProjId).nodes.map(n => n.id));
        renderCanvas();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && ['0', '-', '=', '+'].includes(e.key)) {
        e.preventDefault();
        if (e.key === '0') $('#zoomResetBtn').click();
        else if (e.key === '-') $('#zoomOutBtn').click();
        else $('#zoomInBtn').click();
        return;
      }
      if (e.shiftKey && e.code === 'Digit1') { e.preventDefault(); fitCanvas(); return; }
      if (e.code === 'Space' && !e.repeat) {
        const solo = getSoloSelectedNode();
        if (solo && solo.kind === 'image' && solo.src) {
          e.preventDefault();
          $('#tbFullImg')?.click();
          return;
        }
        if (!state.canvasSelectedIds.size) {
          e.preventDefault();
          state.tempHand = true;
          syncBoardChrome();
          return;
        }
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (state.selectedWireId) { e.preventDefault(); removeWire(state.selectedWireId); return; }
        if (state.canvasSelectedIds.size) { e.preventDefault(); deleteSelectedNodes(); return; }
      }
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key) && state.canvasSelectedIds.size) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const b = getBoard(state.currentProjId);
        b.nodes.filter(n => state.canvasSelectedIds.has(n.id)).forEach(n => {
          if (e.key === 'ArrowLeft') n.x -= step;
          if (e.key === 'ArrowRight') n.x += step;
          if (e.key === 'ArrowUp') n.y -= step;
          if (e.key === 'ArrowDown') n.y += step;
        });
        markBoardDirty();
        renderCanvas();
        return;
      }
      if (!e.metaKey && !e.ctrlKey && !e.altKey) {
        if (k === 'v') { state.handMode = false; syncBoardChrome(); }
        else if (k === 'h') { state.handMode = true; syncBoardChrome(); }
        else if (k === 't') spawnConnectedNode(null, 'text', '', screenToWorld(innerWidth / 2 - 120, innerHeight / 2));
        else if (k === 'i') spawnConnectedNode(null, 'image', '', screenToWorld(innerWidth / 2 - 150, innerHeight / 2));
        else if (k === '0') { e.preventDefault(); fitCanvas(); }
        else if (k === '=' || k === '+') $('#zoomInBtn').click();
        else if (k === '-') $('#zoomOutBtn').click();
        else if (e.key === '?') $('#toolHelpBtn').click();
      }
      return;
    }

    // Asset Library shortcuts
    if (state.view === 'assets' && !isBuiltinView()) {
      if (e.key === '/' && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        $('#assetSearch').focus();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        state.selectedAssetIds = new Set(getFilteredAssets(false).map(a => a.id));
        renderAssets();
      } else if (/^[0-5]$/.test(e.key) && !e.metaKey && !e.ctrlKey && state.selectedAssetIds.size) {
        const v = Number(e.key);
        let changed = 0;
        assets.forEach(a => { if (state.selectedAssetIds.has(a.id) && !a.deleted) { a.stars = v; changed++; } });
        if (changed) {
          renderAssets(true);
          showToast(v ? `已评为 ${v} 星${changed > 1 ? `（${changed} 项）` : ''}` : '已清除评分');
        }
      }
    }
  });

  document.addEventListener('keyup', e => {
    if (e.code === 'Space' && state.tempHand) {
      state.tempHand = false;
      syncBoardChrome();
    }
  });

  window.addEventListener('resize', () => {
    syncAllSegmented(true);
    if (state.canvasOpen) renderCanvas();
    if (state.view === 'assets' && innerWidth <= 1260 && state.inspectorOpen) {
      state.inspectorOpen = false;
      renderInspector();
    }
  });

  /* ---------- Hash Routing & Boot ---------- */
  function applyRoute() {
    const h = location.hash;
    if (['#home', '#projects', '#assets', '#agents', '#account', '#crm', '#canvas'].includes(h)) {
      if (signinDialog.open) signinDialog.close();
      state.signed = true;
      syncAuthUI();
      if (h === '#canvas') {
        navigate('projects', { skipHash: true });
        openCanvas(0, { skipHash: true });
      } else {
        navigate(h.slice(1), { skipHash: true });
      }
      return;
    }
    if (h === '#login') {
      state.signed = false;
      navigate('home', { skipHash: true });
      syncAuthUI();
      if (!homeInput.value.trim()) {
        homeInput.value = '等风把薄纱吹起来，先拍全身，再切到逆光侧脸特写。';
        syncComposer();
      }
      requireAuth('', () => { showToast('已登录为林一，草稿已保留，确认后再发送'); homeInput.focus(); });
      return;
    }
    if (signinDialog.open) signinDialog.close();
    state.signed = false;
    navigate('home', { skipHash: true });
    syncAuthUI();
    syncComposer();
  }

  window.addEventListener('hashchange', applyRoute);
  applyRoute();
})();
