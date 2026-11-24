// 3D 场景编辑器 · AI-Native × Blender 交互原型 v1（零外部依赖 ES Module）
// 已对齐旧 3D 编辑器全部核心交互优点（Blender 左选/框选/中键导航、资产拖拽与右键、大纲锁定与菜单、Tab 按住甩选轮盘）

// ── 1. 内联精简图标库（对齐 Lucide 1.75px 线宽） ─────────────────────────
const ICONS = {
  'arrow-left': '<path d="M19 12H5m6 6-6-6 6-6"/>',
  box: '<path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3zm0 9 8-4.5M12 12v9m0-9L4 7.5"/>',
  'panel-left': '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  sidebar: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M10 4v16M10 11H3"/>',
  sliders: '<path d="M4 21v-7m0-4V3m8 18v-9m0-4V3m8 18v-5m0-4V3M1 14h6m2-6h6m2 8h6"/>',
  undo: '<path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-15-6.7L3 13"/>',
  redo: '<path d="M21 7v6h-6"/><path d="M3 17a9 9 0 0 1 15-6.7L21 13"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5m4-1v5l3 2"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4m4-5 5 5 5-5m-5 5V3"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4m14-7-5-5-5 5m5-5v12"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3m.1 4h.01"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  'chevron-down': '<path d="m6 9 6 6 6-6"/>',
  'chevron-left': '<path d="m15 18-6-6 6-6"/>',
  'chevron-right': '<path d="m9 18 6-6-6-6"/>',
  video: '<rect x="2" y="6" width="14" height="12" rx="2"/><path d="m16 10 6-3v10l-6-3"/>',
  layers: '<path d="m12 2 9 5-9 5-9-5 9-5zm-9 10 9 5 9-5M3 17l9 5 9-5"/>',
  film: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M7 4v16M17 4v16M2 12h20"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  grid3: '<rect x="3" y="3" width="5" height="5" rx=".8"/><rect x="9.5" y="3" width="5" height="5" rx=".8"/><rect x="16" y="3" width="5" height="5" rx=".8"/><rect x="3" y="9.5" width="5" height="5" rx=".8"/><rect x="9.5" y="9.5" width="5" height="5" rx=".8"/><rect x="16" y="9.5" width="5" height="5" rx=".8"/><rect x="3" y="16" width="5" height="5" rx=".8"/><rect x="9.5" y="16" width="5" height="5" rx=".8"/><rect x="16" y="16" width="5" height="5" rx=".8"/>',
  person: '<circle cx="12" cy="5" r="2.5"/><path d="m7 10 5 1 5-1m-5 1v5l-3 5m3-5 3 5"/>',
  'skip-back': '<path d="M19 20 9 12l10-8v16zM5 19V5"/>',
  'skip-forward': '<path d="m5 4 10 8-10 8V4zm14 1v14"/>',
  play: '<polygon points="6 4 20 12 6 20 6 4" fill="currentColor" stroke="none"/>',
  pause: '<rect x="6" y="4" width="4" height="16" fill="currentColor" stroke="none"/><rect x="14" y="4" width="4" height="16" fill="currentColor" stroke="none"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>',
  'eye-off': '<path d="M17.9 17.9A10.1 10.1 0 0 1 12 19c-6.5 0-10-7-10-7a18.5 18.5 0 0 1 5.1-5.9M9.9 4.2A9.1 9.1 0 0 1 12 5c6.5 0 10 7 10 7a18.5 18.5 0 0 1-2.2 3.2M2 2l20 20"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  unlock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.6-1.7"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4m11.4-11.4 1.4-1.4"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  camera: '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/>',
  lightbulb: '<path d="M9 18h6m-5 4h4M12 2a7 7 0 0 0-4 12.7c.7.6 1 1.3 1 2.3h6c0-1 .3-1.7 1-2.3A7 7 0 0 0 12 2z"/>',
  bone: '<path d="M17 10c.7-.7 1.7-1 2.5-.5a2.5 2.5 0 0 1-.5 4.4c.7.7 1 1.7.5 2.5a2.5 2.5 0 0 1-4.4-.5L9 9.8a2.5 2.5 0 0 1-4.4.5 2.5 2.5 0 0 1 .5-4.4 2.5 2.5 0 0 1 4.4-.5l.3.3L16 12"/>',
  palette: '<circle cx="12" cy="12" r="9"/><circle cx="8.5" cy="10" r="1.2" fill="currentColor"/><circle cx="12" cy="7.5" r="1.2" fill="currentColor"/><circle cx="15.5" cy="10" r="1.2" fill="currentColor"/><path d="M15 15.5a2 2 0 0 1-2 2h-1"/>',
  boxselect: '<path d="M4 8V5a1 1 0 0 1 1-1h3m8 0h3a1 1 0 0 1 1 1v3m0 8v3a1 1 0 0 1-1 1h-3m-8 0H5a1 1 0 0 1-1-1v-3" stroke-dasharray="2 1"/>',
  pointer: '<path d="m4 4 6.5 16 2.5-6.5L19.5 11 4 4z"/>',
  move: '<path d="M5 9l-3 3 3 3M9 5l3-3 3 3m0 14-3 3-3-3M19 9l3 3-3 3M2 12h20M12 2v20"/>',
  rotate: '<path d="M21 12a9 9 0 1 1-2.6-6.4M21 3v6h-6"/>',
  scale: '<path d="M21 3h-6m6 0v6m0-6-7 7M3 21h6m-6 0v-6m0 6 7-7"/>',
  hand: '<path d="M18 11V6a2 2 0 0 0-4 0v4m0-5a2 2 0 0 0-4 0v5m0-4a2 2 0 0 0-4 0v8a6 6 0 0 0 12 0v-3a2 2 0 0 0-2-2z"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  flip: '<path d="M12 3v18M8 7 3 12l5 5m8-10 5 5-5 5"/>',
  reset: '<path d="M3 12a9 9 0 1 0 9-9 9.7 9.7 0 0 0-6.7 2.7L3 8m0-5v5h5"/>',
  trash: '<path d="M3 6h18m-2 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  faces: '<path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3z"/><polygon points="12 12 20 7.5 12 3 4 7.5" fill="currentColor" opacity="0.28"/>',
  ext: '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6m4-3h6v6m-11 5L21 3"/>',
};

function iconSVG(name) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ICONS.box}</svg>`;
}

function hydrateStaticIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach((el) => {
    el.innerHTML = iconSVG(el.dataset.icon);
  });
}

// ── 2. 插值与求值引擎（与设计契约完全同构：5 档插值 + 自由关键帧） ────────
const INTERP_META = {
  constant: { label: '阶跃 Constant', short: '阶跃', cls: 'is-constant' },
  linear: { label: '线性 Linear', short: '线性', cls: '' },
  ease_in: { label: '缓入 Ease In', short: '缓入', cls: 'is-ease' },
  ease_out: { label: '缓出 Ease Out', short: '缓出', cls: 'is-ease' },
  ease_in_out: { label: '缓入缓出 Ease In-Out', short: '缓动', cls: 'is-ease' },
};

function easeRatio(t, interp) {
  if (interp === 'constant') return 0;
  if (interp === 'ease_in') return t * t * t;
  if (interp === 'ease_out') return 1 - Math.pow(1 - t, 3);
  if (interp === 'ease_in_out') return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  return t;
}

function lerpHex(a, b, r) {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  const out = pa.map((v, i) => Math.round(v + (pb[i] - v) * r).toString(16).padStart(2, '0'));
  return `#${out.join('')}`;
}

function evalChannel(keys, frame, fallback, isColor = false) {
  if (!keys || keys.length === 0) return fallback;
  const sorted = [...keys].sort((a, b) => a.frame - b.frame);
  if (frame <= sorted[0].frame) return sorted[0].value;
  if (frame >= sorted[sorted.length - 1].frame) return sorted[sorted.length - 1].value;
  for (let i = 0; i < sorted.length - 1; i++) {
    const L = sorted[i];
    const R = sorted[i + 1];
    if (frame === L.frame) return L.value;
    if (frame > L.frame && frame < R.frame) {
      if (L.interp === 'constant') return L.value;
      const t = (frame - L.frame) / (R.frame - L.frame);
      const r = easeRatio(t, L.interp || 'linear');
      if (isColor) return lerpHex(L.value, R.value, r);
      if (Array.isArray(L.value)) return L.value.map((v, idx) => +(v + (R.value[idx] - v) * r).toFixed(2));
      return +(L.value + (R.value - L.value) * r).toFixed(2);
    }
  }
  return sorted[sorted.length - 1].value;
}

// ── 3. 示例场景与状态（红叶庭院 · Cosplay 分镜场景） ─────────────────────
const BONE_LABELS = {
  hips: '骨盆',
  spine: '脊柱',
  head: '头部',
  leftUpperArm: '左上臂',
  leftLowerArm: '左前臂',
  rightUpperArm: '右上臂',
  rightLowerArm: '右前臂',
};

const POSE_PRESETS = [
  { id: 'idle', name: '自然站姿', tag: '站姿', group: 'stand', rigType: 'humanoid', rigLabel: '标准人形', pose: { leftUpperArm: [0, 0, -14], leftLowerArm: [0, 0, -8], rightUpperArm: [0, 0, 14], rightLowerArm: [0, 0, 8], head: [0, 0, 0], spine: [0, 0, 0], hipsPos: [0, 0, 0] } },
  { id: 'draw', name: '抬臂拔剑', tag: '武打', group: 'action', rigType: 'humanoid', rigLabel: '标准人形', pose: { leftUpperArm: [0, 0, 68], leftLowerArm: [0, 0, 52], rightUpperArm: [0, 0, -25], rightLowerArm: [0, 0, -35], head: [0, -18, 6], spine: [0, -10, 4], hipsPos: [0, -0.04, 0] } },
  { id: 'lookback', name: '回眸看镜', tag: '特写', group: 'stand', rigType: 'humanoid', rigLabel: '标准人形', pose: { leftUpperArm: [0, 0, -20], leftLowerArm: [0, 0, 38], rightUpperArm: [0, 0, 26], rightLowerArm: [0, 0, 12], head: [5, 36, -8], spine: [0, 18, 0], hipsPos: [0, 0, 0] } },
  { id: 'hip', name: '优雅叉腰', tag: '站姿', group: 'stand', rigType: 'humanoid', rigLabel: '标准人形', pose: { leftUpperArm: [0, 0, 38], leftLowerArm: [0, 0, -78], rightUpperArm: [0, 0, 10], rightLowerArm: [0, 0, 18], head: [0, -8, -6], spine: [0, 0, -6], hipsPos: [0.05, 0, 0] } },
  { id: 'shield', name: '举手遮阳', tag: '动态', group: 'action', rigType: 'humanoid', rigLabel: '标准人形', pose: { leftUpperArm: [0, 0, 112], leftLowerArm: [0, 0, -88], rightUpperArm: [0, 0, 18], rightLowerArm: [0, 0, 12], head: [-10, 12, 5], spine: [-6, 0, 0], hipsPos: [0, 0, 0] } },
  { id: 'crouch', name: '轻蹲起势', tag: '武打', group: 'action', rigType: 'humanoid', rigLabel: '标准人形', pose: { leftUpperArm: [0, 0, 45], leftLowerArm: [0, 0, 25], rightUpperArm: [0, 0, -52], rightLowerArm: [0, 0, -18], head: [10, -10, 0], spine: [14, 0, 0], hipsPos: [0, -0.22, 0] } },
];

const ASSET_CATALOG = [
  { id: 'a1', cat: 'mannequin', source: 'builtin', kind: 'model', shape: 'mannequin', name: '女素体 · 标准人形', meta: '内置 CC0 · 55 骨骼', fact: '参考点脚底 · 1.68m · 带完整人形骨架', color: '#d8b7a2' },
  { id: 'a2', cat: 'mannequin', source: 'builtin', kind: 'model', shape: 'mannequin', name: '男素体 · 标准人形', meta: '内置 CC0 · 55 骨骼', fact: '参考点脚底 · 1.78m · 带完整人形骨架', color: '#c4a691' },
  { id: 'a3', cat: 'model', source: 'mine', kind: 'model', shape: 'umbrella', name: '和风红伞', meta: 'GLB 资产 · 8.2k 面', fact: '参考点伞柄底 · 1.1m · 2 个材质槽', color: '#b53f3a' },
  { id: 'a4', cat: 'model', source: 'mine', kind: 'model', shape: 'katana', name: '太刀 · 刀鞘', meta: 'GLB 资产 · 4.1k 面', fact: '参考点中心 · 1.05m · 3 个材质槽', color: '#586070' },
  { id: 'a5', cat: 'model', source: 'mine', kind: 'model', shape: 'bonsai', name: '红枫盆景', meta: '代码模型 · 3 参数', fact: '参考点盆底 · 0.9m · 2 个材质槽', color: '#c95b38' },
  { id: 'a6', cat: 'material_mine', source: 'mine', kind: 'material', name: '绯红织锦绸', meta: '我的材质 · 糙度 0.34', fact: '基础色 #9c2f33 · 粗糙度 0.34 · 金属度 0.08', color: '#9c2f33', rough: 0.34, metal: 0.08 },
  { id: 'a7', cat: 'material_builtin', source: 'builtin', kind: 'material', name: '青苔花岗岩', meta: '内置贴图 · 1.2m 三平面', fact: '真实照片贴图 · 粗糙度 0.86 · 金属度 0.00', color: '#5b635a', rough: 0.86, metal: 0.0 },
  { id: 'a8', cat: 'material_mine', source: 'mine', kind: 'material', name: '锻打暗金', meta: '我的材质 · 金属度 0.92', fact: '基础色 #c49d56 · 粗糙度 0.24 · 金属度 0.92', color: '#c49d56', rough: 0.24, metal: 0.92 },
  { id: 'a9', cat: 'material_builtin', source: 'builtin', kind: 'material', name: '磨砂暖纸灯', meta: '内置材质 · 柔光暖白', fact: '基础色 #f2d39c · 粗糙度 0.72 · 金属度 0.00', color: '#f2d39c', rough: 0.72, metal: 0.0 },
  { id: 'a10', cat: 'material_builtin', source: 'builtin', kind: 'material', name: '枯山水砂纹', meta: '内置贴图 · 2m UV', fact: '真实照片贴图 · 粗糙度 0.90 · 金属度 0.00', color: '#8f8b82', rough: 0.9, metal: 0.0 },
];

const DEFAULT_ORBIT = { yaw: 0.44, pitch: 0.3, dist: 6.0, target: [0, 0.9, 0] };

// ── 2.5 视口导航设备识别与手势映射（1:1 对齐真实项目 input/navigation.ts） ───
const NAV_PREF_KEY = 'creative-scene:navigation-device';
const WHEEL_LINE_HEIGHT = 16;
const WHEEL_PAGE_HEIGHT = 800;
const TRACKPAD_ORBIT_SPEED = 0.004;

function readNavPreference() {
  try {
    const v = window.localStorage?.getItem(NAV_PREF_KEY);
    return v === 'mouse' || v === 'trackpad' ? v : 'auto';
  } catch {
    return 'auto';
  }
}

function writeNavPreference(p) {
  try {
    if (p === 'auto') window.localStorage?.removeItem(NAV_PREF_KEY);
    else window.localStorage?.setItem(NAV_PREF_KEY, p);
  } catch {
    // 无持久化存储时仅本次会话有效
  }
}

function wheelPixels(e) {
  const k = e.deltaMode === 1 ? WHEEL_LINE_HEIGHT : e.deltaMode === 2 ? WHEEL_PAGE_HEIGHT : 1;
  return { dx: e.deltaX * k, dy: e.deltaY * k };
}

// 从最近滚轮采样中推测设备：触控板常带横向位移、小数像素或连续小步长；鼠标滚轮常为行模式或固定大格步进；捏合(ctrlKey)不参与判断
function classifyWheel(samples) {
  const recent = samples.filter((s) => !s.ctrlKey).slice(-8);
  if (!recent.length) return null;
  if (recent.some((s) => s.deltaMode !== 0)) return 'mouse';
  if (recent.some((s) => Math.abs(s.deltaX) > 0.5)) return 'trackpad';
  if (recent.some((s) => !Number.isInteger(s.deltaY))) return 'trackpad';
  const steps = recent.map((s) => Math.abs(s.deltaY)).filter((v) => v > 0);
  if (steps.length >= 3 && steps.every((v) => v < 10)) return 'trackpad';
  if (steps.length >= 2 && steps.every((v) => v >= 50 && v === steps[0])) return 'mouse';
  return null;
}

function resolveNavDevice() {
  if (state.navDevice !== 'auto') return state.navDevice;
  return state.navGuessed ?? 'mouse';
}

function wheelAction(sample, device) {
  const { dx, dy } = wheelPixels(sample);
  if (sample.ctrlKey || sample.metaKey) return { kind: 'dolly', amount: dy };
  if (device === 'mouse') return sample.shiftKey ? { kind: 'pan', dx: 0, dy } : { kind: 'dolly', amount: dy };
  return sample.shiftKey ? { kind: 'pan', dx, dy } : { kind: 'orbit', dx, dy };
}

function setNavDevice(pref) {
  state.navDevice = pref;
  writeNavPreference(pref);
  renderStatusBar();
  const label =
    pref === 'auto'
      ? `自动（当前推测：${state.navGuessed === 'trackpad' ? '触控板' : '鼠标'}）`
      : pref === 'trackpad'
        ? '触控板（双指环绕 · Shift+双指平移 · 捏合缩放）'
        : '鼠标（滚轮缩放 · 中键/Alt+左键环绕）';
  toast(`导航设备已设为：${label}`);
}

function buildNavDeviceMenuItems() {
  const guessed = state.navGuessed === 'trackpad' ? '触控板' : '鼠标';
  return [
    { label: '导航设备', header: true },
    {
      label: `自动（当前推测：${guessed}）`,
      sub: '按滚轮/双指特征自动识别，支持手动锁定',
      checked: state.navDevice === 'auto',
      run: () => setNavDevice('auto'),
    },
    {
      label: '鼠标',
      sub: '滚轮推拉 · 中键或 Alt+左键环绕 · Shift+中键平移',
      checked: state.navDevice === 'mouse',
      run: () => setNavDevice('mouse'),
    },
    {
      label: '触控板',
      sub: '双指滑动环绕 · Shift+双指平移 · 双指捏合缩放',
      checked: state.navDevice === 'trackpad',
      run: () => setNavDevice('trackpad'),
    },
  ];
}

function defaultPose() {
  return {
    hipsPos: [0, 0, 0],
    spine: [0, 0, 0],
    head: [0, 0, 0],
    leftUpperArm: [0, 0, -14],
    leftLowerArm: [0, 0, -8],
    rightUpperArm: [0, 0, 14],
    rightLowerArm: [0, 0, 8],
  };
}

function createInitialState() {
  return {
    mode: 'object', // 'object' | 'pose' | 'face'
    tool: 'box', // object: 'box'|'tweak'|'move'|'rotate'|'scale'; pose: 'select'|'fk'|'ik'|'hips'; face: 'face_pick'|'face_box'
    shading: 'rendered', // 'wire' | 'clay' | 'material' | 'rendered'
    overlays: true,
    cameraView: false,
    showTPanel: true,
    showLeft: true,
    showNPanel: false,
    agentOpen: true,
    bottomTab: 'timeline', // 'timeline' | 'assets' | 'poses'
    bottomMinimized: false,
    dopeExpanded: true,
    selectedOnly: false,
    channelSearch: '',
    assetCat: 'all',
    assetSearch: '',
    assetSize: 'small', // 'small' | 'large'
    selectedAssets: new Set(),
    assetAnchor: null,
    recentAssetIds: ['a3', 'a1'],
    poseCat: 'all',
    selectedPoseId: null,
    outlinerSearch: '',
    outlinerAnchor: 'hero',
    propsTab: 'object', // render | output | world | object | data | pose | material
    selectedObjIds: new Set(['hero']),
    activeObjId: 'hero',
    activeBone: 'leftUpperArm',
    selectedBones: new Set(['leftUpperArm']),
    activeMatSlot: 0,
    openMatSections: new Set(['base']),
    clipboardMaterial: null,
    selectedFaces: new Set([1]), // lantern faces: 0=柱身, 1=灯窗, 2=屋檐
    // 时间线状态
    frame: 0,
    startFrame: 0,
    endFrame: 80,
    fps: 24,
    zoom: 5.5, // px per frame
    autoKey: true,
    playing: false,
    linkShotKeys: true,
    followCamera: true,
    selectedKeys: new Set(), // `${channelId}@${frame}`
    collapsedGroups: new Set(),
    mutedChannels: new Set(),
    dirty: {},
    baseline: {}, // 当前帧无通道属性首次被手改前的原始基础值（chId -> origBaseValue），供同帧打帧分镜隔离
    stashedDrafts: {}, // 按帧索引的多帧草稿暂存池：{ [frame]: { [chId]: value } }，不同帧/属性互不覆盖
    compareBefore: null, // 同机位改前对比：{ msgIdx, channels, baseValues }
    agentHits: new Set(),
    focusedChannelId: null, // 多帧/分级定位时在摄影表高亮的通道 ID
    docRev: 1, // 模拟文档递增修订号（与后端 run_changes 单元修订链同构）
    unitHistory: {}, // unitKey -> { rev, actor: 'user'|'agent', runId, detail }
    agentRunSeq: 0,
    exportShotIds: new Set(['shot_1', 'shot_2', 'shot_3']), // 输出与导出勾选的分镜 ID 集合
    // 场景数据
    render: {
      engine: 'realtime_gi',
      resolution: '2k',
      transparent_background: false,
      exposure_mode: 'ambient',
      exposure_ev: 0.2,
      gi_world_trace: true,
      gi_bvh_refit: true,
      wb_shadows: true,
      wb_taa: true,
    },
    world: {
      sky_kind: 'physical',
      sun_elevation: 36,
      sun_azimuth: 138,
      ambient_intensity: 0.45,
      ambient_color: '#8ca8d6',
      fog_enabled: true,
      fog_near: 14,
      fog_color: '#1e212b',
    },
    objects: [
      {
        id: 'hero',
        name: '女素体 · 主角',
        kind: 'model_instance',
        shape: 'mannequin',
        rigged: true,
        rigType: 'humanoid',
        rigLabel: '标准人形 · 55 骨骼',
        visible: true,
        locked: false,
        pos: [0, 0, 0],
        rot: [0, 12, 0],
        scale: [1, 1, 1],
        pose: defaultPose(),
        materials: [
          {
            slot: '服装主布料',
            presetId: 'principled@1',
            preset: '原理化 BSDF · 绯红织锦绸',
            color: '#a83c40',
            rough: 0.36,
            metal: 0.08,
            params: { color: '#a83c40', roughness: 0.36, metalness: 0.08, sheen: 0.42, sheen_roughness: 0.55, sheen_color: '#f2b8ba' },
            maps: { base_color: { id: 'tex_silk', name: '绯红织锦暗纹.png', swatch: 'linear-gradient(135deg,#a83c40,#691f24)' } },
            mapping: { kind: 'triplanar', size_m: 0.4, repeat: [2, 2], rotation_deg: 0, normal_strength: 1.0 },
          },
          { slot: '皮肤', presetId: 'principled@1', preset: '原理化 BSDF · 素体皮肤', color: '#ddbda8', rough: 0.55, metal: 0.0, params: { color: '#ddbda8', roughness: 0.55, metalness: 0.0, sheen: 0.12 } },
          { slot: '饰品金属', presetId: 'principled@1', preset: '原理化 BSDF · 锻打暗金', color: '#c49d56', rough: 0.25, metal: 0.88, params: { color: '#c49d56', roughness: 0.25, metalness: 0.88, anisotropy: 0.35, clearcoat: 0.2 } },
        ],
      },
      {
        id: 'fox_pet',
        name: '庭院白狐 · 伴宠',
        kind: 'model_instance',
        shape: 'fox',
        rigged: true,
        rigType: 'quadruped',
        rigLabel: '四足骨架 · 28 骨骼',
        visible: true,
        locked: false,
        pos: [1.35, 0, -0.32],
        rot: [0, -28, 0],
        scale: [1, 1, 1],
        materials: [
          { slot: '白狐皮毛', preset: '柔光绒毛', color: '#e6dfd7', rough: 0.78, metal: 0.0 },
          { slot: '赤色耳尖', preset: '绯红织锦绸', color: '#b84b44', rough: 0.55, metal: 0.0 },
        ],
      },
      {
        id: 'lantern',
        name: '庭院石灯笼',
        kind: 'primitive',
        shape: 'lantern',
        rigged: false,
        visible: true,
        locked: false,
        pos: [-1.7, 0, -0.6],
        rot: [0, 24, 0],
        scale: [1, 1, 1],
        materials: [
          { slot: '灯身石材', presetId: 'stone@1', preset: '程序化 · 岩石', color: '#6b7068', rough: 0.84, metal: 0.0, params: { color: '#6b7068', scale: 1.2, roughness: 0.84, metalness: 0.0 } },
          { slot: '内芯灯纸', presetId: 'principled@1', preset: '原理化 BSDF · 暖纸灯', color: '#f2cf8d', rough: 0.7, metal: 0.0, params: { color: '#f2cf8d', roughness: 0.7, metalness: 0.0, emissive: '#ffbe68', emissive_intensity: 2.4 } },
        ],
      },
      {
        id: 'cam_main',
        name: '主摄像机',
        kind: 'camera',
        rigged: false,
        visible: true,
        locked: false,
        pos: [-0.25, 1.35, 2.7],
        rot: [-4, 4, 0],
        scale: [1, 1, 1],
        camera: { focal_mm: 35, f_stop: 2.8, focus: 4.0, dof: true, aspect: '3:2' },
      },
      {
        id: 'cam_side',
        name: '侧写摄像机',
        kind: 'camera',
        rigged: false,
        visible: true,
        locked: false,
        pos: [2.15, 1.4, 1.5],
        rot: [-3, 46, 0],
        scale: [1, 1, 1],
        camera: { focal_mm: 85, f_stop: 1.8, focus: 3.4, dof: true, aspect: '3:2' },
      },
      {
        id: 'light_rim',
        name: '逆光轮廓灯',
        kind: 'light',
        rigged: false,
        visible: true,
        locked: false,
        pos: [1.8, 2.35, -1.6],
        rot: [-35, 145, 0],
        scale: [1, 1, 1],
        light: { type: 'spot', intensity: 420, color: '#ffbe78', angle: 42, penumbra: 0.35, distance: 12 },
      },
    ],
    shots: [
      { id: 'shot_1', name: '镜头 1 · 全景', frame: 0, cameraId: 'cam_main' },
      { id: 'shot_2', name: '镜头 2 · 抬臂', frame: 30, cameraId: 'cam_main' },
      { id: 'shot_3', name: '镜头 3 · 特写', frame: 60, cameraId: 'cam_side' },
    ],
    channels: [
      {
        id: 'hero:pose.leftUpperArm',
        ownerId: 'hero',
        group: '女素体 · 主角',
        label: '骨骼 · 左上臂旋转',
        kind: 'vec3',
        keys: [
          { frame: 0, value: [0, 0, -14], interp: 'ease_in_out' },
          { frame: 15, value: [0, 0, 26], interp: 'ease_in_out' },
          { frame: 30, value: [0, 0, 74], interp: 'ease_out' },
          { frame: 60, value: [0, 0, 108], interp: 'linear' },
        ],
      },
      {
        id: 'hero:pose.leftLowerArm',
        ownerId: 'hero',
        group: '女素体 · 主角',
        label: '骨骼 · 左前臂旋转',
        kind: 'vec3',
        keys: [
          { frame: 0, value: [0, 0, -8], interp: 'ease_in_out' },
          { frame: 30, value: [0, 0, 48], interp: 'ease_in_out' },
          { frame: 60, value: [0, 0, -78], interp: 'linear' },
        ],
      },
      {
        id: 'hero:pose.head',
        ownerId: 'hero',
        group: '女素体 · 主角',
        label: '骨骼 · 头部旋转',
        kind: 'vec3',
        keys: [
          { frame: 0, value: [0, 0, 0], interp: 'linear' },
          { frame: 30, value: [0, -16, 5], interp: 'ease_in_out' },
          { frame: 60, value: [6, 30, -6], interp: 'linear' },
        ],
      },
      {
        id: 'cam_main:camera.focal_mm',
        ownerId: 'cam_main',
        group: '主摄像机',
        label: '镜头焦距 (mm)',
        kind: 'number',
        keys: [
          { frame: 0, value: 35, interp: 'ease_in_out' },
          { frame: 30, value: 58, interp: 'constant' },
        ],
      },
      {
        id: 'light_rim:light.intensity',
        ownerId: 'light_rim',
        group: '逆光轮廓灯',
        label: '灯光强度 (cd)',
        kind: 'number',
        keys: [
          { frame: 0, value: 320, interp: 'linear' },
          { frame: 30, value: 520, interp: 'ease_in_out' },
          { frame: 60, value: 680, interp: 'linear' },
        ],
      },
      {
        id: 'light_rim:light.color',
        ownerId: 'light_rim',
        group: '逆光轮廓灯',
        label: '灯光颜色',
        kind: 'color',
        keys: [
          { frame: 0, value: '#9ec5ff', interp: 'linear' },
          { frame: 30, value: '#ffb56b', interp: 'ease_in_out' },
          { frame: 60, value: '#ff7b47', interp: 'linear' },
        ],
      },
      {
        id: 'scene:world.sun_elevation',
        ownerId: 'scene',
        group: '世界环境与曝光',
        label: '太阳高度 (°)',
        kind: 'number',
        keys: [
          { frame: 0, value: 42, interp: 'ease_in_out' },
          { frame: 60, value: 10, interp: 'linear' },
        ],
      },
      {
        id: 'scene:render.exposure_ev',
        ownerId: 'scene',
        group: '世界环境与曝光',
        label: '全局曝光 (EV)',
        kind: 'number',
        keys: [
          { frame: 0, value: 0.2, interp: 'linear' },
          { frame: 60, value: -0.6, interp: 'linear' },
        ],
      },
    ],
    orbit: { yaw: DEFAULT_ORBIT.yaw, pitch: DEFAULT_ORBIT.pitch, dist: DEFAULT_ORBIT.dist, target: [...DEFAULT_ORBIT.target] },
    navDevice: readNavPreference(), // 'auto' | 'mouse' | 'trackpad'
    navGuessed: null, // 'mouse' | 'trackpad' | null
    agentMessages: [
      {
        role: 'assistant',
        text: '已载入「红叶庭院」3 个分镜。视口已对齐 Blender 习惯并支持触控板优化（双指环绕 / Shift+双指平移 / 捏合缩放，可在「视图」菜单或右下角状态栏切换自动/触控板/鼠标）。',
        changes: [],
      },
    ],
    clipboardPose: null,
  };
}

let state = createInitialState();
const undoStack = [];
const redoStack = [];
let dsScroll = { left: 0, top: 0 };
let draggedAsset = null; // HTML5 拖拽资产状态
let draggedPose = null; // HTML5 拖拽姿态状态 { preset, mirror }
let dropPreview = null; // { kind: 'model'|'material'|'pose', asset?, preset?, mirror?, pos?, targetObjId?, ok?, message?, label? }
let modalTransform = null; // { kind: 'grab'|'rotate'|'scale', axis: null|'x'|'y'|'z', objId, startX, startY, origPos, origRot, origScale }
let popupAnchorEl = null;

function isHumanoidRig(obj) {
  return !!(obj?.rigged && (obj.rigType || 'humanoid') === 'humanoid');
}

function checkPoseCompatibility(obj, preset) {
  if (!obj) return { ok: false, reason: 'none', short: '未命中物件', message: '请把姿态拖到具体的带骨骼角色上' };
  if (obj.locked) return { ok: false, reason: 'locked', short: '已锁定', message: `「${obj.name}」已锁定，请先在大纲解锁后再套用姿态` };
  if (!obj.rigged) return { ok: false, reason: 'no_rig', short: '不带骨骼', message: `「${obj.name}」不带骨骼，无法套用姿态` };
  const needType = preset?.rigType || 'humanoid';
  const objType = obj.rigType || 'humanoid';
  if (objType !== needType) {
    return {
      ok: false,
      reason: 'rig_mismatch',
      short: `骨骼不适配（${obj.rigLabel || objType}）`,
      message: `「${obj.name}」骨骼不适配（${obj.rigLabel || objType}），姿态「${preset?.name || ''}」需要「${preset?.rigLabel || '标准人形'}」骨骼`,
    };
  }
  return { ok: true, reason: 'ok', short: obj.rigLabel || '标准人形', message: `松开将姿态「${preset?.name || ''}」套用到「${obj.name}」` };
}

// 1×1 透明图：彻底隐藏浏览器默认的整张资产卡片拖影，仿 Blender 只保留视口内半透明 3D 虚影模型
const EMPTY_DRAG_IMG = new Image();
EMPTY_DRAG_IMG.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

function updateDragPill(clientX, clientY, visible) {
  const pill = document.getElementById('drag-pill');
  if (!pill) return;
  if (!visible || (!draggedAsset && !draggedPose)) {
    pill.hidden = true;
    return;
  }
  if (draggedPose) {
    const p = draggedPose.preset;
    pill.innerHTML = `<span class="i" style="width:12px;height:12px;color:var(--run)">${iconSVG('person')}</span><span>姿态 · ${p.name}${draggedPose.mirror ? '（镜像）' : ''}</span>`;
  } else {
    pill.innerHTML =
      draggedAsset.kind === 'material'
        ? `<span class="dp-swatch" style="background:${draggedAsset.color}"></span><span>${draggedAsset.name}</span>`
        : `<span class="i" style="width:12px;height:12px;color:var(--run)">${iconSVG(draggedAsset.cat === 'mannequin' ? 'person' : 'box')}</span><span>${draggedAsset.name}</span>`;
  }
  pill.style.left = `${Math.min(window.innerWidth - 180, clientX + 16)}px`;
  pill.style.top = `${Math.min(window.innerHeight - 34, clientY + 16)}px`;
  pill.hidden = false;
}

function snapshotScene() {
  return JSON.stringify({
    render: state.render,
    world: state.world,
    objects: state.objects,
    shots: state.shots,
    channels: state.channels,
    frame: state.frame,
    activeObjId: state.activeObjId,
    selectedObjIds: [...state.selectedObjIds],
    docRev: state.docRev,
    unitHistory: state.unitHistory,
    exportShotIds: [...state.exportShotIds],
  });
}

function applySnapshot(raw) {
  const snap = JSON.parse(raw);
  state.render = snap.render;
  state.world = snap.world;
  state.objects = snap.objects;
  state.shots = snap.shots;
  state.channels = snap.channels;
  state.frame = snap.frame;
  state.activeObjId = snap.activeObjId;
  state.selectedObjIds = new Set(snap.selectedObjIds || []);
  state.docRev = snap.docRev ?? state.docRev;
  state.unitHistory = snap.unitHistory ? JSON.parse(JSON.stringify(snap.unitHistory)) : {};
  state.exportShotIds = new Set(snap.exportShotIds || state.shots.map((s) => s.id));
  state.dirty = {};
  state.baseline = {};
  state.stashedDrafts = {};
  state.compareBefore = null;
  state.selectedKeys.clear();
}

function pushUndo() {
  undoStack.push(snapshotScene());
  if (undoStack.length > 50) undoStack.shift();
  redoStack.length = 0;
  updateUndoButtons();
}

function undo() {
  if (!undoStack.length) return toast('没有可撤销的操作');
  redoStack.push(snapshotScene());
  applySnapshot(undoStack.pop());
  toast('已撤销上一步修改');
  renderAll();
}

function redo() {
  if (!redoStack.length) return toast('没有可重做的操作');
  undoStack.push(snapshotScene());
  applySnapshot(redoStack.pop());
  toast('已重做修改');
  renderAll();
}

function updateUndoButtons() {
  const u = document.getElementById('btn-undo');
  const r = document.getElementById('btn-redo');
  if (u) u.disabled = undoStack.length === 0;
  if (r) r.disabled = redoStack.length === 0;
}

// ── 4. 通道读写与求值工具 ────────────────────────────────────────────────
function getObj(id) {
  return state.objects.find((o) => o.id === id);
}

function getChannel(chId) {
  return state.channels.find((c) => c.id === chId);
}

function selectObjects(ids, activeId) {
  const valid = ids.filter((id) => getObj(id));
  state.selectedObjIds = new Set(valid);
  state.activeObjId = activeId && state.selectedObjIds.has(activeId) ? activeId : (valid[valid.length - 1] ?? null);
  const obj = getObj(state.activeObjId);
  if (state.mode === 'pose' && !isHumanoidRig(obj)) state.mode = 'object';
  if (state.mode === 'face' && obj?.kind !== 'primitive') state.mode = 'object';
  if (!obj) {
    if (!['render', 'output', 'world'].includes(state.propsTab)) state.propsTab = 'render';
  } else if (obj.kind === 'camera' || obj.kind === 'light') {
    if (state.propsTab === 'pose' || state.propsTab === 'material') state.propsTab = 'data';
  } else if (isHumanoidRig(obj) && state.mode === 'pose') {
    state.propsTab = 'pose';
  } else if (state.propsTab === 'pose' && !obj.rigged) {
    state.propsTab = 'object';
  } else if (state.propsTab === 'material' && !obj.materials) {
    state.propsTab = 'object';
  }
}

function getBaseValue(chId) {
  const [ownerId, prop] = chId.split(':');
  if (ownerId === 'scene') {
    if (prop === 'world.sun_elevation') return state.world.sun_elevation;
    if (prop === 'world.sun_azimuth') return state.world.sun_azimuth;
    if (prop === 'world.ambient_intensity') return state.world.ambient_intensity;
    if (prop === 'world.fog_near') return state.world.fog_near;
    if (prop === 'render.exposure_ev') return state.render.exposure_ev;
  }
  const obj = getObj(ownerId);
  if (!obj) return 0;
  if (prop === 'transform.pos') return obj.pos;
  if (prop === 'transform.rot') return obj.rot;
  if (prop === 'transform.scale') return obj.scale;
  if (prop.startsWith('pose.')) return obj.pose?.[prop.slice(5)] ?? [0, 0, 0];
  if (prop.startsWith('camera.')) return obj.camera?.[prop.slice(7)];
  if (prop.startsWith('light.')) return obj.light?.[prop.slice(6)];
  return 0;
}

function defaultValueFor(chId) {
  const [, prop] = chId.split(':');
  if (prop === 'transform.pos') return [0, 0, 0];
  if (prop === 'transform.rot') return [0, 0, 0];
  if (prop === 'transform.scale') return [1, 1, 1];
  if (prop.startsWith('pose.')) return [0, 0, 0];
  if (prop === 'camera.focal_mm') return 35;
  if (prop === 'camera.f_stop') return 2.8;
  if (prop === 'camera.focus') return 4.0;
  if (prop === 'light.intensity') return 420;
  if (prop === 'light.color') return '#ffbe78';
  if (prop === 'light.angle') return 42;
  if (prop === 'light.penumbra') return 0.35;
  if (prop === 'world.sun_elevation') return 36;
  if (prop === 'world.sun_azimuth') return 138;
  if (prop === 'world.fog_near') return 14;
  if (prop === 'render.exposure_ev') return 0;
  return 0;
}

function setBaseValue(chId, value) {
  const [ownerId, prop] = chId.split(':');
  if (ownerId === 'scene') {
    if (prop === 'world.sun_elevation') state.world.sun_elevation = value;
    else if (prop === 'world.sun_azimuth') state.world.sun_azimuth = value;
    else if (prop === 'world.ambient_intensity') state.world.ambient_intensity = value;
    else if (prop === 'world.fog_near') state.world.fog_near = value;
    else if (prop === 'render.exposure_ev') state.render.exposure_ev = value;
    return;
  }
  const obj = getObj(ownerId);
  if (!obj) return;
  if (prop === 'transform.pos') obj.pos = value;
  else if (prop === 'transform.rot') obj.rot = value;
  else if (prop === 'transform.scale') obj.scale = value;
  else if (prop.startsWith('pose.') && obj.pose) obj.pose[prop.slice(5)] = value;
  else if (prop.startsWith('camera.') && obj.camera) obj.camera[prop.slice(7)] = value;
  else if (prop.startsWith('light.') && obj.light) obj.light[prop.slice(6)] = value;
}

function cloneVal(v) {
  return Array.isArray(v) ? [...v] : v;
}

// 与后端 design.md U2 完全同构的并发单元映射
function unitOfChannel(chId) {
  const [ownerId, prop = ''] = String(chId).split(':');
  if (ownerId === 'scene') {
    if (prop.startsWith('render.')) return 'render';
    return 'environment';
  }
  if (prop.startsWith('transform.') || prop === 'visible') return `object:${ownerId}`;
  return `object:${ownerId}:content`;
}

function recordUnitMutation(chIds, { actor = 'user', runId = null, detail = '后续修改' } = {}) {
  const units = [...new Set((chIds || []).filter(Boolean).map((id) => (id.includes(':') ? unitOfChannel(id) : id)))];
  if (!units.length) return state.docRev;
  state.docRev += 1;
  for (const u of units) {
    state.unitHistory[u] = { rev: state.docRev, actor, runId, detail };
  }
  return state.docRev;
}

function hasDraftForUnits(units) {
  const set = new Set(units || []);
  for (const chId of Object.keys(state.dirty)) {
    if (set.has(unitOfChannel(chId))) return state.frame;
  }
  for (const [fStr, vals] of Object.entries(state.stashedDrafts || {})) {
    for (const chId of Object.keys(vals || {})) {
      if (set.has(unitOfChannel(chId))) return Number(fStr);
    }
  }
  return null;
}

// 动态评估某条 AI 改动是否已被后续操作冲突（含删帧/移帧/改值/后续另一轮助手写入/未记录草稿）
function conflictForAgentChange(msg, change) {
  if (!msg || !change || change.restored) return null;
  const units = change.units?.length ? change.units : [...new Set((change.channels || []).map(unitOfChannel))];
  const afterRev = change.afterRev ?? msg.afterRev ?? 0;
  for (const u of units) {
    const h = state.unitHistory[u];
    if (h && h.rev > afterRev && (!msg.runId || h.runId !== msg.runId)) {
      return {
        actor: h.actor,
        reason: h.actor === 'agent' ? 'changed_by_agent' : 'changed_by_user',
        detail: h.detail || (h.actor === 'agent' ? '被后续助手写入修改' : '被手动编辑修改'),
      };
    }
  }
  const draftFrame = hasDraftForUnits(units);
  if (draftFrame !== null) {
    return {
      actor: 'user',
      reason: 'unkeyed_draft',
      detail: `第 ${draftFrame}f 存在未记录的手工草稿`,
    };
  }
  return null;
}

function evalStoredAt(chId, frame) {
  const ch = getChannel(chId);
  const base = getBaseValue(chId);
  if (!ch || state.mutedChannels.has(chId) || ch.keys.length === 0) return base;
  return evalChannel(ch.keys, frame, base, ch.kind === 'color');
}

function evalAt(chId, frame = state.frame) {
  if (state.compareBefore) {
    const cbCh = state.compareBefore.channels.find((c) => c.id === chId);
    const cbBase = chId in state.compareBefore.baseValues ? state.compareBefore.baseValues[chId] : getBaseValue(chId);
    if (!cbCh || state.mutedChannels.has(chId) || cbCh.keys.length === 0) return cbBase;
    return evalChannel(cbCh.keys, frame, cbBase, cbCh.kind === 'color');
  }
  if (frame === state.frame && chId in state.dirty) return state.dirty[chId];
  return evalStoredAt(chId, frame);
}

function valsEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

// 「只改当前分镜」分镜隔离保护：写入目标分镜帧后，对所有其他已命名分镜核对求值，
// 凡会被首尾外推或区间插值波及的分镜自动锚定其修改前求值，确保其余分镜 100% 不变。
// 当无通道首次打帧且传入 beforeOverride（或存在 state.baseline）时，先将基础值还原为修改前原值。
function upsertShotIsolatedKey(chId, shotFrame, value, meta, interp = 'ease_in_out', beforeOverride = undefined) {
  const otherShots = state.shots.filter((s) => s.frame !== shotFrame);
  const hadKeys = !!(getChannel(chId)?.keys?.length);
  const beforeByFrame = new Map();
  if (!hadKeys && beforeOverride !== undefined) {
    setBaseValue(chId, cloneVal(beforeOverride));
    for (const s of otherShots) beforeByFrame.set(s.frame, cloneVal(beforeOverride));
  } else {
    for (const s of otherShots) beforeByFrame.set(s.frame, cloneVal(evalStoredAt(chId, s.frame)));
  }
  upsertKey(chId, shotFrame, value, meta, interp);
  delete state.baseline[chId];
  const ch = getChannel(chId);
  if (!ch || otherShots.length === 0) return 0;
  let anchored = 0;
  const byDist = [...otherShots].sort((a, b) => Math.abs(a.frame - shotFrame) - Math.abs(b.frame - shotFrame));
  for (let pass = 0; pass < 2; pass++) {
    let changed = false;
    for (const s of byDist) {
      const want = beforeByFrame.get(s.frame);
      const now = evalStoredAt(chId, s.frame);
      if (!valsEqual(now, want)) {
        upsertKey(chId, s.frame, want, meta, 'linear');
        anchored++;
        changed = true;
      }
    }
    if (!changed) break;
  }
  return anchored;
}

function keyStateOf(chId) {
  if (chId in state.dirty) return 'dirty';
  const ch = getChannel(chId);
  if (!ch || ch.keys.length === 0) return 'none';
  return ch.keys.some((k) => k.frame === state.frame) ? 'key' : 'animated';
}

function ensureChannel(chId, meta) {
  let ch = getChannel(chId);
  if (ch) return ch;
  const [ownerId] = chId.split(':');
  const obj = getObj(ownerId);
  ch = {
    id: chId,
    ownerId,
    group: ownerId === 'scene' ? '世界环境与曝光' : obj?.name || ownerId,
    label: meta.label,
    kind: meta.kind || 'number',
    keys: [],
  };
  state.channels.push(ch);
  return ch;
}

function upsertKey(chId, frame, value, meta, interp = 'ease_in_out') {
  const ch = ensureChannel(chId, meta);
  const existing = ch.keys.find((k) => k.frame === frame);
  const cloned = cloneVal(value);
  if (existing) {
    existing.value = cloned;
  } else {
    ch.keys.push({ frame, value: cloned, interp });
    ch.keys.sort((a, b) => a.frame - b.frame);
  }
  if (frame === state.frame) delete state.dirty[chId];
  if (state.stashedDrafts[frame]) {
    delete state.stashedDrafts[frame][chId];
    if (Object.keys(state.stashedDrafts[frame]).length === 0) delete state.stashedDrafts[frame];
  }
}

function removeKeyAtCurrent(chId, label) {
  const ch = getChannel(chId);
  if (!ch || !ch.keys.some((k) => k.frame === state.frame)) return false;
  pushUndo();
  const curVal = evalAt(chId);
  ch.keys = ch.keys.filter((k) => k.frame !== state.frame);
  if (ch.keys.length === 0) {
    setBaseValue(chId, curVal);
    state.channels = state.channels.filter((c) => c.id !== chId);
  }
  recordUnitMutation([chId], { actor: 'user', detail: `手动删除第 ${state.frame}f「${label}」关键帧` });
  toast(`已删除第 ${state.frame} 帧「${label}」关键帧（自由关键帧，无 P8 报错）`);
  renderAll();
  return true;
}

function clearWholeChannel(chId, label) {
  const ch = getChannel(chId);
  if (!ch) return;
  pushUndo();
  setBaseValue(chId, evalAt(chId));
  delete state.dirty[chId];
  delete state.baseline[chId];
  for (const fStr of Object.keys(state.stashedDrafts)) {
    delete state.stashedDrafts[fStr][chId];
    if (Object.keys(state.stashedDrafts[fStr]).length === 0) delete state.stashedDrafts[fStr];
  }
  state.channels = state.channels.filter((c) => c.id !== chId);
  recordUnitMutation([chId], { actor: 'user', detail: `手动清除「${label}」整条动画通道` });
  toast(`已清除「${label}」整条动画通道并保留当前帧数值`);
  renderAll();
}

function insertKeyAtCurrent(chId, meta) {
  pushUndo();
  const hadChannel = !!(getChannel(chId)?.keys?.length);
  const hasShots = state.shots.length > 0;
  const val = cloneVal(evalAt(chId));
  if (!hadChannel && hasShots) {
    const before = chId in state.baseline ? state.baseline[chId] : undefined;
    const anchored = upsertShotIsolatedKey(chId, state.frame, val, meta, 'ease_in_out', before);
    recordUnitMutation([chId], { actor: 'user', detail: `在第 ${state.frame}f 首次记录「${meta.label}」关键帧` });
    toast(`已在第 ${state.frame} 帧插入「${meta.label}」关键帧${anchored ? `（已保持其余 ${anchored} 个分镜原值）` : ''}`);
  } else {
    upsertKey(chId, state.frame, val, meta);
    recordUnitMutation([chId], { actor: 'user', detail: `在第 ${state.frame}f 记录「${meta.label}」关键帧` });
    toast(`已在第 ${state.frame} 帧插入「${meta.label}」关键帧`);
  }
  renderAll();
}

function toggleKeyAtCurrent(chId, meta) {
  const ks = keyStateOf(chId);
  if (ks === 'key') {
    removeKeyAtCurrent(chId, meta.label);
  } else {
    insertKeyAtCurrent(chId, meta);
  }
}

function editAnimatable(chId, nextValue, meta, opts = {}) {
  state.compareBefore = null;
  const ch = getChannel(chId);
  const hasKeys = !!(ch && ch.keys.length > 0);
  const hasShots = state.shots.length > 0;
  if (!hasKeys) {
    if (state.autoKey && hasShots) {
      const before = chId in state.baseline ? state.baseline[chId] : cloneVal(getBaseValue(chId));
      const anchored = upsertShotIsolatedKey(chId, state.frame, nextValue, meta, 'ease_in_out', before);
      recordUnitMutation([chId], { actor: 'user', detail: `在第 ${state.frame}f 自动记录「${meta.label}」关键帧` });
      if (!opts.keepPropsDOM && anchored > 0) {
        toast(`已在第 ${state.frame} 帧自动记录「${meta.label}」（其余 ${anchored} 个分镜保持原值）`);
      }
    } else {
      if (hasShots && !(chId in state.baseline)) {
        state.baseline[chId] = cloneVal(getBaseValue(chId));
      }
      setBaseValue(chId, cloneVal(nextValue));
      recordUnitMutation([chId], { actor: 'user', detail: `手动修改「${meta.label}」基础值` });
    }
  } else if (state.autoKey) {
    upsertKey(chId, state.frame, nextValue, meta);
    recordUnitMutation([chId], { actor: 'user', detail: `在第 ${state.frame}f 修改「${meta.label}」关键帧` });
  } else {
    state.dirty[chId] = cloneVal(nextValue);
  }
  flashSaving();
  renderViewport();
  if (!opts.keepPropsDOM) renderProperties();
  if (!opts.keepNPanelDOM) renderNPanel();
  renderAgent();
  renderDopeSheet();
  renderStatusBar();
}

function stashCurrentDirty() {
  const keys = Object.keys(state.dirty);
  if (keys.length === 0) return false;
  const bucket = state.stashedDrafts[state.frame] || {};
  for (const k of keys) bucket[k] = cloneVal(state.dirty[k]);
  state.stashedDrafts[state.frame] = bucket;
  state.dirty = {};
  return true;
}

function restoreDraftForFrame(frame) {
  const bucket = state.stashedDrafts[frame];
  if (!bucket) return 0;
  const keys = Object.keys(bucket);
  if (keys.length === 0) {
    delete state.stashedDrafts[frame];
    return 0;
  }
  for (const k of keys) state.dirty[k] = cloneVal(bucket[k]);
  delete state.stashedDrafts[frame];
  return keys.length;
}

function stashedFrameEntries() {
  return Object.entries(state.stashedDrafts || {})
    .map(([f, vals]) => [Number(f), vals])
    .filter(([, vals]) => vals && Object.keys(vals).length > 0)
    .sort((a, b) => a[0] - b[0]);
}

function commitDraftAtFrame(sf) {
  const values = state.stashedDrafts[sf];
  if (!values || !Object.keys(values).length) return 0;
  const chIds = Object.keys(values);
  for (const [chId, val] of Object.entries(values)) {
    const ch = getChannel(chId);
    upsertKey(chId, sf, val, { label: ch?.label || chId, kind: ch?.kind || 'number' });
  }
  delete state.stashedDrafts[sf];
  recordUnitMutation(chIds, { actor: 'user', detail: `记录第 ${sf}f 暂存草稿为关键帧` });
  return chIds.length;
}

function setFrame(f) {
  const clamped = Math.max(0, Math.min(240, Math.round(f)));
  if (clamped !== state.frame) {
    stashCurrentDirty();
    state.baseline = {};
    state.frame = clamped;
    const restoredCount = restoreDraftForFrame(clamped);
    if (restoredCount > 0) toast(`已回到第 ${clamped} 帧并无损还原 ${restoredCount} 项未记录修改`);
  }
  renderAll();
}

function activeShotAt(frame = state.frame) {
  return state.shots.find((s) => s.frame === frame) || null;
}

function boundCameraForFrame(frame = state.frame) {
  const sorted = [...state.shots].sort((a, b) => a.frame - b.frame);
  let camId = 'cam_main';
  for (const s of sorted) {
    if (s.frame <= frame && s.cameraId) camId = s.cameraId;
  }
  return getObj(camId) || state.objects.find((o) => o.kind === 'camera') || { id: 'cam_main', name: '主摄像机', camera: { focal_mm: 35, f_stop: 2.8 } };
}

// ── 5. 模式切换 ───────────────────────────────────────────────────────────
function availableModesFor(obj) {
  if (!obj || obj.locked) return [{ id: 'object', label: '物体模式' }];
  const list = [{ id: 'object', label: '物体模式' }];
  if (isHumanoidRig(obj)) list.push({ id: 'pose', label: '姿态模式' });
  if (obj.kind === 'primitive') list.push({ id: 'face', label: '面编辑' });
  return list;
}

function setMode(next) {
  let obj = getObj(state.activeObjId);
  if (next === 'pose') {
    if (!isHumanoidRig(obj)) {
      if (obj?.rigged && !isHumanoidRig(obj)) {
        return toast(`「${obj.name}」为${obj.rigLabel || '非人形骨架'}，当前原型姿态模式仅演示标准人形骨架`, 'warn');
      }
      const rigged = state.objects.find((o) => isHumanoidRig(o) && !o.locked);
      if (rigged) {
        selectObjects([rigged.id], rigged.id);
        obj = rigged;
      } else {
        return toast('场景里没有可编辑的标准人形骨骼角色', 'warn');
      }
    } else if (obj.locked) {
      return toast('当前角色已锁定，请先在大纲解锁', 'warn');
    }
  }
  if (next === 'face') {
    if (obj?.kind !== 'primitive') {
      const prim = state.objects.find((o) => o.kind === 'primitive' && !o.locked);
      if (prim && !obj) {
        selectObjects([prim.id], prim.id);
        obj = prim;
      } else {
        return toast('带骨骼角色不支持面编辑，请先选中石灯笼等基础体');
      }
    } else if (obj.locked) {
      return toast('当前物件已锁定，请先在大纲解锁');
    }
  }
  state.mode = next;
  if (next === 'pose') {
    state.tool = 'ik';
    state.propsTab = 'pose';
  } else if (next === 'face') {
    state.tool = 'face_pick';
    state.propsTab = 'material';
  } else {
    state.tool = 'box';
    if (state.propsTab === 'pose') state.propsTab = 'object';
  }
  toast(`已切换至「${modeName(next)}」`);
  renderAll();
}

function modeName(m) {
  return m === 'pose' ? '姿态模式' : m === 'face' ? '面编辑' : '物体模式';
}

// ── 6. Toast & 保存状态提示 ──────────────────────────────────────────────
let toastTimer = null;
function toast(msg, tone = 'info') {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.toggle('is-warn', tone === 'warn');
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, tone === 'warn' ? 3200 : 2400);
}

let saveTimer = null;
function flashSaving() {
  const pill = document.getElementById('save-pill');
  const txt = document.getElementById('save-text');
  pill.classList.add('is-dirty');
  txt.textContent = '保存中…';
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    pill.classList.remove('is-dirty');
    txt.textContent = '已自动保存';
  }, 450);
}

// ── 7. 物件常用动作（吸收旧 3D 编辑器全部菜单/快捷键能力） ────────────────
function activeRiggedId() {
  const o = getObj(state.activeObjId);
  if (isHumanoidRig(o)) return o.id;
  return state.objects.find((x) => isHumanoidRig(x))?.id || 'hero';
}

function movableSelectedIds() {
  return [...state.selectedObjIds].filter((id) => {
    const o = getObj(id);
    return o && !o.locked;
  });
}

function duplicateSelectedObjects() {
  const ids = [...state.selectedObjIds];
  if (!ids.length) return toast('请先选中物件');
  pushUndo();
  const added = [];
  ids.forEach((id, i) => {
    const src = getObj(id);
    if (!src) return;
    const copy = JSON.parse(JSON.stringify(src));
    copy.id = `obj_${Date.now()}_${i}`;
    copy.name = `${src.name} 副本`;
    copy.locked = false;
    const p = evalAt(`${src.id}:transform.pos`);
    copy.pos = [+(p[0] + 0.65).toFixed(2), p[1], +(p[2] + 0.35).toFixed(2)];
    state.objects.push(copy);
    added.push(copy.id);
  });
  selectObjects(added, added[added.length - 1]);
  toast(`已复制 ${added.length} 个物件`);
  renderAll();
}

function deleteObjects(ids, confirmFirst = false, at) {
  const unlocked = ids.filter((id) => {
    const o = getObj(id);
    return o && !o.locked;
  });
  if (!unlocked.length) return toast(ids.length ? '选中的物件已锁定，先在大纲解锁' : '请先选中物件');
  if (confirmFirst) {
    const pt = at || lastPointer;
    showPopup(pt.x, pt.y, [
      { label: `确认删除 ${unlocked.length} 个物件`, sc: 'Enter', run: () => deleteObjects(unlocked, false) },
    ]);
    return;
  }
  pushUndo();
  const rm = new Set(unlocked);
  state.objects = state.objects.filter((o) => !rm.has(o.id));
  state.channels = state.channels.filter((c) => !rm.has(c.ownerId));
  selectObjects([], null);
  toast(`已删除 ${unlocked.length} 个物件`);
  renderAll();
}

function setVisibility(mode) {
  pushUndo();
  if (mode === 'hide') {
    if (!state.selectedObjIds.size) return toast('请先选中物件');
    state.objects.forEach((o) => { if (state.selectedObjIds.has(o.id)) o.visible = false; });
    toast('已隐藏选中物件（Alt+H 全部显示）');
  } else if (mode === 'hide-unselected') {
    if (!state.selectedObjIds.size) return toast('请先选中物件');
    state.objects.forEach((o) => { if (!state.selectedObjIds.has(o.id)) o.visible = false; });
    toast('已隐藏未选物件（Alt+H 全部显示）');
  } else {
    state.objects.forEach((o) => { o.visible = true; });
    toast('已显示全部物件');
  }
  renderAll();
}

function clearTransform(what) {
  const ids = movableSelectedIds();
  if (!ids.length) return toast(state.selectedObjIds.size ? '锁定的物件不能变换，先在大纲解锁' : '请先选中物件');
  pushUndo();
  const prop = what === 'pos' ? 'transform.pos' : what === 'rot' ? 'transform.rot' : 'transform.scale';
  const val = what === 'scale' ? [1, 1, 1] : [0, 0, 0];
  const lbl = what === 'pos' ? '位置' : what === 'rot' ? '旋转' : '缩放';
  ids.forEach((id) => editAnimatable(`${id}:${prop}`, [...val], { label: lbl, kind: 'vec3' }, { keepPropsDOM: true, keepNPanelDOM: true }));
  toast(`已清除 ${ids.length} 个物件的${lbl}`);
  renderAll();
}

function copyMaterialsToSelected() {
  const src = getObj(state.activeObjId);
  if (!src?.materials?.length || state.selectedObjIds.size < 2) return toast('请先多选带材质的物件（最后选中作为源）');
  pushUndo();
  let count = 0;
  for (const id of state.selectedObjIds) {
    if (id === src.id) continue;
    const dst = getObj(id);
    if (!dst?.materials?.length || dst.locked) continue;
    dst.materials = dst.materials.map((m, idx) => {
      const from = src.materials[idx] || src.materials[0];
      return { ...m, preset: from.preset, color: from.color, rough: from.rough, metal: from.metal };
    });
    count++;
  }
  toast(count ? `已将「${src.name}」的材质复制到 ${count} 个物件` : '选中的其他物件没有可用材质槽');
  renderAll();
}

function onlyInCurrentShot() {
  const shot = activeShotAt();
  if (!shot) return toast('请先跳到一个分镜帧再设置「只在当前分镜显示」');
  const ids = [...state.selectedObjIds];
  if (!ids.length) return toast('请先选中物件');
  toast(`已为 ${ids.length} 个物件写入可见性关键帧：仅在「${shot.name}」显示`);
}

function openRenamePopup(objId, x, y) {
  const obj = getObj(objId);
  if (!obj) return;
  closeOverlays();
  const root = document.getElementById('modal-root');
  const box = document.createElement('div');
  box.className = 'rename-popup';
  box.style.left = `${Math.max(8, Math.min(x, window.innerWidth - 232))}px`;
  box.style.top = `${Math.max(8, Math.min(y, window.innerHeight - 48))}px`;
  box.innerHTML = `<input type="text" maxlength="80" value="${escapeAttr(obj.name)}" aria-label="重命名物件" />`;
  root.appendChild(box);
  const inp = box.querySelector('input');
  inp.focus();
  inp.select();
  const commit = (save) => {
    if (save) {
      const next = inp.value.trim();
      if (next && next !== obj.name) {
        pushUndo();
        obj.name = next;
        state.channels.filter((c) => c.ownerId === obj.id).forEach((c) => { c.group = next; });
        toast(`已重命名为「${next}」`);
        renderAll();
      }
    }
    box.remove();
  };
  inp.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') commit(true);
    else if (e.key === 'Escape') commit(false);
  });
  inp.addEventListener('blur', () => commit(true));
}

function escapeAttr(s) {
  return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

function frameView(ids) {
  state.cameraView = false;
  if (!ids || !ids.length) {
    state.orbit = { yaw: DEFAULT_ORBIT.yaw, pitch: DEFAULT_ORBIT.pitch, dist: DEFAULT_ORBIT.dist, target: [...DEFAULT_ORBIT.target] };
    renderAll();
    return;
  }
  let sx = 0, sy = 0, sz = 0, n = 0;
  ids.forEach((id) => {
    const o = getObj(id);
    if (!o) return;
    const p = evalAt(`${o.id}:transform.pos`);
    sx += p[0]; sy += p[1] + (o.rigged ? 0.92 : o.kind === 'primitive' ? 0.6 : 0); sz += p[2];
    n++;
  });
  if (n) {
    state.orbit.target = [+(sx / n).toFixed(2), +(sy / n).toFixed(2), +(sz / n).toFixed(2)];
    state.orbit.dist = ids.length === 1 ? 4.2 : 5.6;
  }
  renderAll();
}

function setPresetView(name) {
  state.cameraView = false;
  if (name === 'front') { state.orbit.yaw = 0; state.orbit.pitch = 0.05; }
  else if (name === 'back') { state.orbit.yaw = Math.PI; state.orbit.pitch = 0.05; }
  else if (name === 'right') { state.orbit.yaw = Math.PI / 2; state.orbit.pitch = 0.05; }
  else if (name === 'left') { state.orbit.yaw = -Math.PI / 2; state.orbit.pitch = 0.05; }
  else if (name === 'top') { state.orbit.yaw = 0; state.orbit.pitch = 1.44; }
  else if (name === 'home') { frameView([]); return; }
  toast(`已切换到${({ front: '前视', back: '后视', right: '右视', left: '左视', top: '顶视' })[name] || '默认'}视角`);
  renderAll();
}

// ── 8. 渲染：T-Panel、大纲、Blender 竖排属性栏、N-Panel ───────────────────
function renderTPanel() {
  const el = document.getElementById('tpanel');
  el.classList.toggle('is-collapsed', !state.showTPanel);
  const toolsByMode = {
    object: [
      { id: 'box', icon: 'boxselect', title: '框选 (W 切换框选/调整) · 左键拖动框选物件' },
      { id: 'tweak', icon: 'pointer', title: '调整 (W 切换) · 左键直接拖动物件' },
      { id: 'move', icon: 'move', title: '移动 (G) · 拖动位移' },
      { id: 'rotate', icon: 'rotate', title: '旋转 (R) · 拖动旋转' },
      { id: 'scale', icon: 'scale', title: '缩放 (S) · 拖动缩放' },
    ],
    pose: [
      { id: 'select', icon: 'pointer', title: '选骨骼（左键单击 / Shift 加选）' },
      { id: 'fk', icon: 'rotate', title: 'FK 骨骼旋转 (R)' },
      { id: 'ik', icon: 'hand', title: 'IK 拖动肢体（直接拖手腕圆点）' },
      { id: 'hips', icon: 'move', title: '骨盆位移 (G)' },
      'sep',
      { act: 'copy', icon: 'copy', title: '复制选中骨骼姿态 (⌘C)' },
      { act: 'mirror', icon: 'flip', title: '镜像粘贴到对侧 (⇧⌘V)' },
      { act: 'reset', icon: 'reset', title: '清除选中骨骼旋转 (Alt+R)' },
    ],
    face: [
      { id: 'face_pick', icon: 'faces', title: '单击选面片（Shift 加选）' },
      { id: 'face_box', icon: 'boxselect', title: '框选可见面' },
    ],
  };

  const items = toolsByMode[state.mode];
  el.innerHTML = items
    .map((it) => {
      if (it === 'sep') return '<div class="tpanel-sep"></div>';
      const active = it.id && state.tool === it.id ? 'is-active' : '';
      return `<button class="tpanel-btn ${active}" data-tool="${it.id || ''}" data-act="${it.act || ''}" title="${it.title}"><span class="i">${iconSVG(it.icon)}</span></button>`;
    })
    .join('');

  el.querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.tool) {
        state.tool = btn.dataset.tool;
        renderTPanel();
        renderStatusBar();
      } else if (btn.dataset.act) {
        runPoseAction(btn.dataset.act);
      }
    });
  });
}

function runPoseAction(act) {
  const rigId = activeRiggedId();
  const rig = getObj(rigId);
  if (!rig) return;
  if (act === 'copy') {
    state.clipboardPose = {
      bone: state.activeBone,
      val: [...evalAt(`${rigId}:pose.${state.activeBone}`)],
    };
    toast(`已复制「${BONE_LABELS[state.activeBone]}」姿态`);
  } else if (act === 'paste') {
    if (!state.clipboardPose) return toast('剪贴板里没有姿态：先选中骨骼按 ⌘C');
    pushUndo();
    editAnimatable(`${rigId}:pose.${state.activeBone}`, [...state.clipboardPose.val], { label: `骨骼 · ${BONE_LABELS[state.activeBone]}旋转`, kind: 'vec3' });
    toast(`已粘贴姿态到「${BONE_LABELS[state.activeBone]}」`);
    renderAll();
  } else if (act === 'mirror') {
    const mirrorMap = {
      leftUpperArm: 'rightUpperArm',
      rightUpperArm: 'leftUpperArm',
      leftLowerArm: 'rightLowerArm',
      rightLowerArm: 'leftLowerArm',
    };
    const src = state.clipboardPose?.bone || state.activeBone;
    const dst = mirrorMap[src];
    if (!dst) return toast('请先选中或复制左/右手臂骨骼再镜像粘贴');
    pushUndo();
    const val = state.clipboardPose ? state.clipboardPose.val : evalAt(`${rigId}:pose.${src}`);
    const mirrored = [val[0], -val[1], -val[2]];
    editAnimatable(`${rigId}:pose.${dst}`, mirrored, { label: `骨骼 · ${BONE_LABELS[dst]}旋转`, kind: 'vec3' });
    state.activeBone = dst;
    state.selectedBones = new Set([dst]);
    toast(`已镜像粘贴到「${BONE_LABELS[dst]}」`);
    renderAll();
  } else if (act === 'reset') {
    pushUndo();
    editAnimatable(`${rigId}:pose.${state.activeBone}`, [0, 0, 0], { label: `骨骼 · ${BONE_LABELS[state.activeBone]}旋转`, kind: 'vec3' });
    toast(`已清除「${BONE_LABELS[state.activeBone]}」旋转（回到静止姿势）`);
    renderAll();
  } else if (act === 'reset-hips') {
    pushUndo();
    editAnimatable(`${rigId}:pose.hipsPos`, [0, 0, 0], { label: '骨骼 · 骨盆位移', kind: 'vec3' });
    toast('已清除骨盆位移');
    renderAll();
  }
}

function renderOutliner() {
  const el = document.getElementById('outliner-list');
  const q = state.outlinerSearch.trim().toLowerCase();
  const objIcon = (o) =>
    o.kind === 'camera' ? 'camera' : o.kind === 'light' ? 'lightbulb' : isHumanoidRig(o) ? 'person' : o.rigged ? 'bone' : 'box';
  const curCam = boundCameraForFrame();
  const rows = state.objects.filter((o) => !q || o.name.toLowerCase().includes(q));
  const order = rows.map((o) => o.id);
  el.innerHTML = `
    <div class="outliner-group"><span class="i" style="width:12px;height:12px">${iconSVG('chevron-down')}</span>场景集合 · 红叶庭院 (${state.objects.length})</div>
    ${rows
      .map((o) => {
        const selected = state.selectedObjIds.has(o.id);
        const active = o.id === state.activeObjId;
        const hasAnim = state.channels.some((c) => c.ownerId === o.id && c.keys.length > 0);
        const agentHit = state.agentHits.has(o.id);
        return `
          <div class="outliner-row ${selected ? 'is-selected' : ''} ${active ? 'is-active' : ''} ${!o.visible ? 'is-hidden' : ''} ${o.locked ? 'is-locked' : ''} ${agentHit ? 'is-agent-hit' : ''}" data-oid="${o.id}" title="单击选中 · ⌘/Shift 多选 · 双击重命名 · 右键菜单">
            <span class="i" style="width:14px;height:14px;color:${active ? 'var(--fg)' : 'var(--fg-3)'}">${iconSVG(objIcon(o))}</span>
            <span class="outliner-name">${o.name}</span>
            <span class="outliner-badges">
              ${agentHit ? '<span class="agent-tag">助手</span>' : ''}
              ${o.id === curCam?.id ? '<span class="cam-active-pill">当前镜</span>' : ''}
              ${hasAnim ? '<span class="anim-dot" title="包含关键帧通道"></span>' : ''}
            </span>
            <button class="row-eye ${o.visible ? '' : 'is-off'}" data-eye="${o.id}" title="${o.visible ? '隐藏 (H)' : '显示'}">
              <span class="i" style="width:13px;height:13px">${iconSVG(o.visible ? 'eye' : 'eye-off')}</span>
            </button>
            <button class="row-lock ${o.locked ? 'is-locked' : ''}" data-lock="${o.id}" title="${o.locked ? '解锁物件' : '锁定物件（防止误选误移）'}">
              <span class="i" style="width:12px;height:12px">${iconSVG(o.locked ? 'lock' : 'unlock')}</span>
            </button>
          </div>
        `;
      })
      .join('')}
  `;

  el.querySelectorAll('.outliner-row').forEach((row) => {
    const oid = row.dataset.oid;
    row.addEventListener('click', (e) => {
      if (e.target.closest('[data-eye], [data-lock]')) return;
      if (e.shiftKey && state.outlinerAnchor && order.includes(state.outlinerAnchor)) {
        const a = order.indexOf(state.outlinerAnchor);
        const b = order.indexOf(oid);
        const slice = order.slice(Math.min(a, b), Math.max(a, b) + 1);
        selectObjects([...new Set([...state.selectedObjIds, ...slice])], oid);
      } else if (e.metaKey || e.ctrlKey) {
        const next = new Set(state.selectedObjIds);
        if (next.has(oid)) next.delete(oid);
        else next.add(oid);
        selectObjects([...next], next.has(oid) ? oid : [...next].pop() ?? null);
        state.outlinerAnchor = oid;
      } else {
        selectObjects([oid], oid);
        state.outlinerAnchor = oid;
        const o = getObj(oid);
        if (o.kind === 'camera' || o.kind === 'light') state.propsTab = 'data';
      }
      renderAll();
    });
    row.addEventListener('dblclick', (e) => {
      if (e.target.closest('[data-eye], [data-lock]')) return;
      const r = row.getBoundingClientRect();
      openRenamePopup(oid, r.left + 20, r.top);
    });
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!state.selectedObjIds.has(oid)) {
        selectObjects([oid], oid);
        renderAll();
      }
      openObjectContextMenu(e.clientX, e.clientY);
    });
    // 接收来自姿态架的拖拽：在大纲行上也能精准套用姿态或校验不适配提示
    row.addEventListener('dragover', (e) => {
      if (!draggedPose) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      const target = getObj(oid);
      const chk = checkPoseCompatibility(target, draggedPose.preset);
      row.classList.toggle('is-drop-ok', chk.ok);
      row.classList.toggle('is-drop-bad', !chk.ok);
      updateDragPill(e.clientX, e.clientY, true);
      const hintEl = document.getElementById('vp-drop-hint');
      if (hintEl) {
        hintEl.textContent = chk.ok ? chk.message : `无法套用：${chk.message}`;
        hintEl.classList.toggle('is-error', !chk.ok);
        hintEl.hidden = false;
      }
    });
    row.addEventListener('dragleave', () => {
      row.classList.remove('is-drop-ok', 'is-drop-bad');
    });
    row.addEventListener('drop', (e) => {
      if (!draggedPose) return;
      e.preventDefault();
      e.stopPropagation();
      const { preset, mirror } = draggedPose;
      const useMirror = mirror || e.altKey;
      draggedPose = null;
      dropPreview = null;
      row.classList.remove('is-drop-ok', 'is-drop-bad');
      document.querySelectorAll('.shelf-card.is-dragging').forEach((n) => n.classList.remove('is-dragging'));
      updateDragPill(0, 0, false);
      const hintEl = document.getElementById('vp-drop-hint');
      if (hintEl) { hintEl.hidden = true; hintEl.classList.remove('is-error'); }
      const target = getObj(oid);
      const chk = checkPoseCompatibility(target, preset);
      if (!chk.ok) {
        toast(chk.message, 'warn');
        renderViewport();
        return;
      }
      applyPosePresetToObject(preset, oid, useMirror);
    });
  });

  el.querySelectorAll('[data-eye]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const o = getObj(btn.dataset.eye);
      if (!o) return;
      pushUndo();
      o.visible = !o.visible;
      renderAll();
    });
  });

  el.querySelectorAll('[data-lock]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const o = getObj(btn.dataset.lock);
      if (!o) return;
      pushUndo();
      o.locked = !o.locked;
      toast(o.locked ? `已锁定「${o.name}」` : `已解锁「${o.name}」`);
      renderAll();
    });
  });
}

function renderPropsRail() {
  const rail = document.getElementById('props-rail');
  const obj = getObj(state.activeObjId);
  const dataIcon = obj?.kind === 'camera' ? 'camera' : obj?.kind === 'light' ? 'lightbulb' : 'sliders';
  const dataLabel = obj?.kind === 'camera' ? '摄像机光学数据' : obj?.kind === 'light' ? '灯光数据' : '模型与几何数据';

  const tabs = [
    { id: 'render', icon: 'sun', title: '渲染设置（引擎 / GI / 曝光）', global: true },
    { id: 'output', icon: 'download', title: '输出与导出（分辨率 / 透明背景）', global: true },
    { id: 'world', icon: 'globe', title: '世界环境（天空 / 太阳 / 雾）', global: true, dot: state.agentHits.has('scene') },
    'sep',
    { id: 'object', icon: 'box', title: '物件属性（变换 / 可见性）', disabled: !obj },
    { id: 'data', icon: dataIcon, title: dataLabel, disabled: !obj, dot: state.agentHits.has(obj?.id) && (obj?.kind === 'light' || obj?.kind === 'camera') },
    { id: 'pose', icon: 'bone', title: '骨骼姿态（仅带骨架模型）', disabled: !obj?.rigged, dot: state.agentHits.has(obj?.id) && obj?.rigged },
    { id: 'material', icon: 'palette', title: '独立材质面板（槽位 / 拖入材质 / 参数）', disabled: !obj?.materials },
  ];

  const curTab = tabs.find((t) => t !== 'sep' && t.id === state.propsTab);
  if (curTab?.disabled) state.propsTab = obj ? 'object' : 'render';

  rail.innerHTML = tabs
    .map((t) => {
      if (t === 'sep') return '<div class="props-tab-sep"></div>';
      const active = state.propsTab === t.id ? 'is-active' : '';
      return `<button class="props-tab ${active}" data-tab="${t.id}" ${t.disabled ? 'disabled' : ''} title="${t.title}">
        <span class="i">${iconSVG(t.icon)}</span>
        ${t.dot ? '<span class="tab-dot"></span>' : ''}
      </button>`;
    })
    .join('');

  rail.querySelectorAll('.props-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.propsTab = btn.dataset.tab;
      renderPropsRail();
      renderProperties();
    });
  });
}

function kfDiamondHTML(chId, label, kind = 'number') {
  const ks = keyStateOf(chId);
  const tips = {
    none: '点击插入关键帧（右键更多动画操作）',
    key: '本帧已有关键帧（点击删除）',
    animated: '有动画通道、本帧为插值（点击插入关键帧）',
    dirty: '已修改未记录（点击写入关键帧）',
  };
  return `<button class="kf-btn" data-kf="${ks}" data-kf-ch="${chId}" data-kf-label="${label}" data-kf-kind="${kind}" title="${tips[ks]}"><span class="diamond"></span></button>`;
}

function numFieldHTML({ chId, idx, axis, value, min, max, step = 1, unit = '', label, kind = 'number' }) {
  const shown = typeof value === 'number' ? Number(value.toFixed(2)) : value;
  return `<label class="num-input" data-scrub-ch="${chId}" data-scrub-idx="${idx ?? ''}" data-scrub-min="${min ?? -999}" data-scrub-max="${max ?? 999}" data-scrub-step="${step}" data-scrub-label="${label}" data-scrub-kind="${kind}" title="左右拖动微调（按住 Shift 精细），点击输入数值，右键关键帧菜单">
    ${axis ? `<span class="axis ${axis}">${axis.toUpperCase()}</span>` : ''}
    <input type="number" step="${step}" value="${shown}" />
    ${unit ? `<span class="unit">${unit}</span>` : ''}
  </label>`;
}

function customSelectHTML({ id, value, options, disabled = false, ariaLabel = '', title = '', cls = '' }) {
  const cur = options.find((o) => o.value === value) || options[0];
  return `<button type="button" class="prop-select-btn${cls ? ` ${cls}` : ''}" id="${id}" data-value="${escapeAttr(value)}" aria-haspopup="listbox" aria-expanded="false"${ariaLabel ? ` aria-label="${escapeAttr(ariaLabel)}"` : ''}${title ? ` title="${escapeAttr(title)}"` : ''}${disabled ? ' disabled' : ''}>
    <span class="prop-select-val">${cur?.label || ''}</span>
    <span class="i prop-select-chev">${iconSVG('chevron-down')}</span>
  </button>`;
}

function bindCustomSelect(container, id, { header, options, currentValue, onChange, minWidth = 208 }) {
  const btn = container.querySelector(`#${id}`);
  if (!btn || btn.disabled) return;
  const open = () => {
    const r = btn.getBoundingClientRect();
    const items = [
      ...(header ? [{ label: header, header: true }] : []),
      ...options.map((opt) => ({
        label: opt.label,
        sub: opt.sub,
        hint: opt.hint,
        disabled: !!opt.disabled,
        checked: opt.value === currentValue,
        active: opt.value === currentValue,
        run: () => onChange(opt.value),
      })),
    ];
    showPopup(r.left, r.bottom + 4, items, btn, { minWidth: Math.max(Math.round(r.width), minWidth) });
  };
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    open();
  });
  btn.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      open();
    }
  });
}

const RENDER_ENGINE_OPTIONS = [
  { value: 'realtime_gi', label: '实时 GI（Realtime GI）', sub: '世界空间反射与反弹光 · 默认引擎' },
  { value: 'workbench', label: '工作台（Workbench）', sub: '高帧率低显存 · 适合快速摆景与粗排' },
  { value: 'path_tracing', label: '路径追踪 · 规划中', disabled: true, hint: '离线高质量光追，后续版本开放' },
];

const EXP_MODE_OPTIONS = [
  { value: 'ambient', label: '环境测光（自动）', sub: '随物理天空太阳高度自动平滑调光' },
  { value: 'manual', label: '手动曝光（EV100）', sub: '锁定曝光基准，适合精确棚拍控光' },
];

const SKY_KIND_OPTIONS = [
  { value: 'physical', label: '物理天空', sub: '真实大气散射与太阳高度角联动光照' },
  { value: 'procedural', label: '程序化天空', sub: '轻量渐变天穹，可自由调节天顶色' },
  { value: 'color', label: '纯色背景', sub: '极简影棚纯色底，不参与天空光照' },
];

// 完整材质目录（对齐真实后端 backend/internal/creativescene/materials.json 与 TextureFields.tsx）
const PRINCIPLED_DEFAULTS = {
  color: '#cccccc',
  metalness: 0,
  roughness: 0.5,
  ior: 1.5,
  opacity: 1,
  specular_intensity: 1,
  specular_color: '#ffffff',
  transmission: 0,
  thickness: 0,
  clearcoat: 0,
  clearcoat_roughness: 0,
  sheen: 0,
  sheen_roughness: 1,
  sheen_color: '#ffffff',
  emissive: '#000000',
  emissive_intensity: 1,
  anisotropy: 0,
  anisotropy_rotation: 0,
  iridescence: 0,
  iridescence_thickness: 400,
  vertex_color: false,
};

const PRINCIPLED_GROUPS = [
  {
    id: 'base',
    label: '基础表面',
    fields: [
      { key: 'color', label: '基础色', type: 'color' },
      { key: 'metalness', label: '金属度', type: 'number', min: 0, max: 1, step: 0.01 },
      { key: 'roughness', label: '糙度', type: 'number', min: 0, max: 1, step: 0.01 },
      { key: 'ior', label: 'IOR', type: 'number', min: 1, max: 2.333, step: 0.01 },
      { key: 'opacity', label: 'Alpha', type: 'number', min: 0, max: 1, step: 0.01 },
    ],
  },
  {
    id: 'specular',
    label: '高光 Specular',
    fields: [
      { key: 'specular_intensity', label: '高光', type: 'number', min: 0, max: 1, step: 0.01 },
      { key: 'specular_color', label: '高光色', type: 'color' },
    ],
  },
  {
    id: 'transmission',
    label: '透射 Transmission',
    fields: [
      { key: 'transmission', label: '透射', type: 'number', min: 0, max: 1, step: 0.01 },
      { key: 'thickness', label: '厚度', type: 'number', min: 0, max: 10, step: 0.05, unit: 'm' },
    ],
  },
  {
    id: 'clearcoat',
    label: '涂层 Clearcoat',
    fields: [
      { key: 'clearcoat', label: '涂层', type: 'number', min: 0, max: 1, step: 0.01 },
      { key: 'clearcoat_roughness', label: '涂层糙度', type: 'number', min: 0, max: 1, step: 0.01 },
    ],
  },
  {
    id: 'sheen',
    label: '光泽 Sheen（布料）',
    fields: [
      { key: 'sheen', label: '光泽', type: 'number', min: 0, max: 1, step: 0.01 },
      { key: 'sheen_roughness', label: '光泽糙度', type: 'number', min: 0, max: 1, step: 0.01 },
      { key: 'sheen_color', label: '光泽色', type: 'color' },
    ],
  },
  {
    id: 'emission',
    label: '自发光 Emission',
    fields: [
      { key: 'emissive', label: '自发光色', type: 'color' },
      { key: 'emissive_intensity', label: '自发光强度', type: 'number', min: 0, max: 100, step: 0.2 },
    ],
  },
  {
    id: 'advanced',
    label: '各向异性与薄膜',
    fields: [
      { key: 'anisotropy', label: '各向异性', type: 'number', min: 0, max: 1, step: 0.01 },
      { key: 'anisotropy_rotation', label: '各向异性旋转', type: 'number', min: -180, max: 180, step: 1, unit: '°' },
      { key: 'iridescence', label: '薄膜', type: 'number', min: 0, max: 1, step: 0.01 },
      { key: 'iridescence_thickness', label: '薄膜厚度', type: 'number', min: 0, max: 1200, step: 10, unit: 'nm' },
      { key: 'vertex_color', label: '顶点色', type: 'boolean' },
    ],
  },
];

const PATTERN_PRESETS = {
  'fabric@1': {
    label: '布料',
    sub: '程序化织物经纬纹理',
    fields: [
      { key: 'color', label: '色调', type: 'color', def: '#6e2b2b' },
      { key: 'scale', label: '纹理尺寸', type: 'number', min: 0.002, max: 0.1, step: 0.002, unit: 'm', def: 0.01 },
      { key: 'roughness', label: '糙度', type: 'number', min: 0, max: 1, step: 0.01, def: 0.92 },
      { key: 'metalness', label: '金属度', type: 'number', min: 0, max: 1, step: 0.01, def: 0 },
    ],
  },
  'stone@1': {
    label: '岩石',
    sub: '程序化天然石面噪声',
    fields: [
      { key: 'color', label: '色调', type: 'color', def: '#7d776d' },
      { key: 'scale', label: '纹理尺寸', type: 'number', min: 0.05, max: 10, step: 0.05, unit: 'm', def: 1 },
      { key: 'roughness', label: '糙度', type: 'number', min: 0, max: 1, step: 0.01, def: 0.9 },
      { key: 'metalness', label: '金属度', type: 'number', min: 0, max: 1, step: 0.01, def: 0 },
    ],
  },
  'stone_brick@1': {
    label: '石砖',
    sub: '程序化砌砖与灰缝',
    fields: [
      { key: 'color', label: '色调', type: 'color', def: '#8f8676' },
      { key: 'brick_size', label: '砖块尺寸', type: 'number', min: 0.05, max: 2, step: 0.02, unit: 'm', def: 0.3 },
      { key: 'mortar_color', label: '灰缝颜色', type: 'color', def: '#bdb5a6' },
      { key: 'roughness', label: '糙度', type: 'number', min: 0, max: 1, step: 0.01, def: 0.85 },
      { key: 'metalness', label: '金属度', type: 'number', min: 0, max: 1, step: 0.01, def: 0 },
    ],
  },
  'wood@1': {
    label: '木纹',
    sub: '程序化年轮与木纤维',
    fields: [
      { key: 'color', label: '色调', type: 'color', def: '#8a5a36' },
      { key: 'scale', label: '纹理尺寸', type: 'number', min: 0.05, max: 5, step: 0.05, unit: 'm', def: 0.5 },
      { key: 'roughness', label: '糙度', type: 'number', min: 0, max: 1, step: 0.01, def: 0.6 },
      { key: 'metalness', label: '金属度', type: 'number', min: 0, max: 1, step: 0.01, def: 0 },
    ],
  },
  'marble@1': {
    label: '大理石',
    sub: '程序化脉络石纹',
    fields: [
      { key: 'color', label: '色调', type: 'color', def: '#e8e4dc' },
      { key: 'vein_color', label: '纹路颜色', type: 'color', def: '#8c8780' },
      { key: 'scale', label: '纹理尺寸', type: 'number', min: 0.05, max: 10, step: 0.05, unit: 'm', def: 0.8 },
      { key: 'roughness', label: '糙度', type: 'number', min: 0, max: 1, step: 0.01, def: 0.25 },
      { key: 'metalness', label: '金属度', type: 'number', min: 0, max: 1, step: 0.01, def: 0 },
    ],
  },
  'metal@1': {
    label: '做旧金属',
    sub: '程序化锈蚀与划痕',
    fields: [
      { key: 'color', label: '色调', type: 'color', def: '#8c8f93' },
      { key: 'rust', label: '锈蚀程度', type: 'number', min: 0, max: 1, step: 0.02, def: 0.3 },
      { key: 'roughness', label: '糙度', type: 'number', min: 0, max: 1, step: 0.01, def: 0.45 },
      { key: 'metalness', label: '金属度', type: 'number', min: 0, max: 1, step: 0.01, def: 1 },
    ],
  },
  'emissive@1': {
    label: '自发光',
    sub: '纯光源灯面材质',
    fields: [
      { key: 'color', label: '色调', type: 'color', def: '#ffd9a0' },
      { key: 'strength', label: '发光强度', type: 'number', min: 0, max: 100, step: 0.5, def: 5 },
    ],
  },
};

const MATERIAL_PRESET_OPTIONS = [
  { value: 'principled@1', label: '原理化 BSDF', sub: '完整 21 项物理 PBR 参数 + 6 通道贴图' },
  ...Object.entries(PATTERN_PRESETS).map(([id, spec]) => ({ value: id, label: `程序化 · ${spec.label}`, sub: spec.sub })),
];

const TEXTURE_SLOTS = [
  { key: 'base_color', label: '基础色', hasChannel: false },
  { key: 'normal', label: '法线', hasChannel: false },
  { key: 'roughness', label: '粗糙度', hasChannel: true },
  { key: 'metalness', label: '金属度', hasChannel: true },
  { key: 'ao', label: '环境遮蔽 AO', hasChannel: true },
  { key: 'emissive', label: '自发光', hasChannel: false },
];

const DEMO_TEXTURES = [
  { id: 'tex_silk', name: '绯红织锦暗纹.png', sub: '2048×2048 · 漫反射贴图', swatch: 'linear-gradient(135deg,#a83c40,#691f24)' },
  { id: 'tex_fabric_n', name: '织物经纬_Normal.png', sub: '2048×2048 · 切线空间法线', swatch: 'linear-gradient(135deg,#8088ff,#5f64c8)' },
  { id: 'tex_orm', name: '拉丝金属_ORM.png', sub: '2048×2048 · R=AO G=糙度 B=金属', swatch: 'linear-gradient(135deg,#5aa37e,#3d5c8c)' },
  { id: 'tex_moss', name: '青苔花岗岩.png', sub: '2048×2048 · 实拍石面贴图', swatch: 'linear-gradient(135deg,#5d6b56,#3b403c)' },
  { id: 'tex_paper', name: '和纸纤维纹.png', sub: '1024×1024 · 柔光透射纹理', swatch: 'linear-gradient(135deg,#f2d8a7,#c4a775)' },
];

const MAPPING_KIND_OPTIONS = [
  { value: 'triplanar', label: '三平面投影', sub: '无 UV 模型也零拉伸，按米平铺' },
  { value: 'uv', label: '模型 UV', sub: '沿用网格 UV 坐标，按 U/V 重复' },
];

const ALPHA_MODE_OPTIONS = [
  { value: 'opaque', label: '不透明', sub: '标准实心表面（最快）' },
  { value: 'clip', label: '透明裁切', sub: '按阈值镂空树叶 / 蕾丝 / 栅格' },
  { value: 'blend', label: '半透明混合', sub: '柔顺半透纱质 / 玻璃效果' },
];

const CHANNEL_OPTIONS = ['r', 'g', 'b', 'a'].map((c) => ({ value: c, label: c.toUpperCase() }));

function ensureMaterialSlot(m) {
  if (!m) return null;
  if (!m.presetId) m.presetId = 'principled@1';
  if (!m.params) m.params = {};
  if (m.presetId === 'principled@1') {
    if (m.params.color === undefined) m.params.color = m.color || PRINCIPLED_DEFAULTS.color;
    if (m.params.roughness === undefined) m.params.roughness = m.rough ?? PRINCIPLED_DEFAULTS.roughness;
    if (m.params.metalness === undefined) m.params.metalness = m.metal ?? PRINCIPLED_DEFAULTS.metalness;
    Object.entries(PRINCIPLED_DEFAULTS).forEach(([k, v]) => {
      if (m.params[k] === undefined) m.params[k] = v;
    });
  } else if (PATTERN_PRESETS[m.presetId]) {
    PATTERN_PRESETS[m.presetId].fields.forEach((f) => {
      if (m.params[f.key] === undefined) {
        if (f.key === 'color' && m.color) m.params[f.key] = m.color;
        else if (f.key === 'roughness' && m.rough !== undefined) m.params[f.key] = m.rough;
        else if (f.key === 'metalness' && m.metal !== undefined) m.params[f.key] = m.metal;
        else m.params[f.key] = f.def;
      }
    });
  }
  if (!m.maps) m.maps = {};
  if (!m.mapping) m.mapping = { kind: 'triplanar', size_m: 1.0, repeat: [1, 1], rotation_deg: 0, normal_strength: 1.0 };
  if (!m.alpha_mode) m.alpha_mode = 'opaque';
  if (m.alpha_cutoff === undefined) m.alpha_cutoff = 0.5;
  m.color = m.params.color || m.color || '#cccccc';
  if (m.params.roughness !== undefined) m.rough = m.params.roughness;
  if (m.params.metalness !== undefined) m.metal = m.params.metalness;
  return m;
}

function matFieldHTML(field, val) {
  if (field.type === 'color') {
    return `<div class="prop-row no-kf">
      <span class="prop-label">${field.label}</span>
      <label class="prop-color-wrap">
        <input type="color" data-mat-color="${field.key}" value="${val}" />
        <span data-mat-color-hex="${field.key}">${val}</span>
      </label>
    </div>`;
  }
  if (field.type === 'boolean') {
    return `<div class="prop-row no-kf">
      <span class="prop-label">${field.label}</span>
      <label style="display:flex;align-items:center;gap:6px;font-size:11.5px;color:var(--fg-2);cursor:pointer">
        <input type="checkbox" data-mat-bool="${field.key}" ${val ? 'checked' : ''} /> 启用网格顶点色
      </label>
    </div>`;
  }
  const num = Number(val ?? 0);
  const digits = field.step >= 1 ? 0 : field.step >= 0.1 ? 1 : field.step >= 0.01 ? 2 : 3;
  const shown = `${num.toFixed(digits)}${field.unit || ''}`;
  return `<div class="prop-row no-kf">
    <span class="prop-label">${field.label}</span>
    <div class="prop-range-wrap">
      <input type="range" data-mat-num="${field.key}" data-mat-digits="${digits}" data-mat-unit="${field.unit || ''}" min="${field.min}" max="${field.max}" step="${field.step}" value="${num}" />
      <span class="prop-range-val" data-mat-val="${field.key}">${shown}</span>
    </div>
  </div>`;
}

function groupActivitySummary(group, params) {
  if (group.id === 'base') return `${params.roughness.toFixed(2)} / ${params.metalness.toFixed(2)}`;
  if (group.id === 'specular') {
    const active = params.specular_intensity !== 1 || params.specular_color.toLowerCase() !== '#ffffff';
    return active ? { active: true, text: `${params.specular_intensity.toFixed(2)}` } : { active: false, text: '' };
  }
  if (group.id === 'transmission') {
    return params.transmission > 0 ? { active: true, text: `${params.transmission.toFixed(2)}` } : { active: false, text: '' };
  }
  if (group.id === 'clearcoat') {
    return params.clearcoat > 0 ? { active: true, text: `${params.clearcoat.toFixed(2)}` } : { active: false, text: '' };
  }
  if (group.id === 'sheen') {
    return params.sheen > 0 ? { active: true, text: `${params.sheen.toFixed(2)}` } : { active: false, text: '' };
  }
  if (group.id === 'emission') {
    const active = params.emissive.toLowerCase() !== '#000000' && params.emissive_intensity > 0;
    return active ? { active: true, text: `×${params.emissive_intensity.toFixed(1)}` } : { active: false, text: '' };
  }
  if (group.id === 'advanced') {
    const active = params.anisotropy > 0 || params.iridescence > 0 || !!params.vertex_color;
    return active ? { active: true, text: '已启用' } : { active: false, text: '' };
  }
  return { active: false, text: '' };
}

function renderProperties() {
  const body = document.getElementById('props-body');
  const prevScrollTop = body.scrollTop;
  const obj = getObj(state.activeObjId);
  const tab = state.propsTab;

  if (tab === 'render') {
    const ev = evalAt('scene:render.exposure_ev');
    const isGI = state.render.engine === 'realtime_gi';
    const isPhys = state.world.sky_kind === 'physical';
    const enginePanelHTML = isGI
      ? `<div class="prop-card">
          <div class="prop-card-title"><span>实时 GI 设置</span><small style="color:var(--ok)">WebGPU 追踪就绪</small></div>
          <div class="prop-row no-kf">
            <span class="prop-label">屏幕外追踪</span>
            <label style="display:flex;align-items:center;gap:6px;font-size:11.5px;color:var(--fg-2)">
              <input type="checkbox" id="chk-gi-trace" ${state.render.gi_world_trace ? 'checked' : ''} /> 世界空间反射与反弹光
            </label>
          </div>
          <div class="prop-row no-kf">
            <span class="prop-label">骨架更新</span>
            <label style="display:flex;align-items:center;gap:6px;font-size:11.5px;color:var(--fg-2)">
              <input type="checkbox" id="chk-gi-refit" ${state.render.gi_bvh_refit ? 'checked' : ''} /> 拖动骨骼实时 Refit
            </label>
          </div>
          <p class="prop-hint">${state.render.gi_world_trace ? '画面外的物体也会出现在反射里并把光反弹进画面；正交视图按工作台显示。' : '仅计算画面可见表面（屏幕空间），可降低显存开销。'}</p>
        </div>`
      : `<div class="prop-card">
          <div class="prop-card-title"><span>工作台设置</span><small>轻量光栅化</small></div>
          <div class="prop-row no-kf">
            <span class="prop-label">实时阴影</span>
            <label style="display:flex;align-items:center;gap:6px;font-size:11.5px;color:var(--fg-2)">
              <input type="checkbox" id="chk-wb-shadows" ${state.render.wb_shadows ? 'checked' : ''} /> 显示方向光/聚光阴影
            </label>
          </div>
          <div class="prop-row no-kf">
            <span class="prop-label">抗锯齿</span>
            <label style="display:flex;align-items:center;gap:6px;font-size:11.5px;color:var(--fg-2)">
              <input type="checkbox" id="chk-wb-taa" ${state.render.wb_taa ? 'checked' : ''} /> 启用边缘抗锯齿
            </label>
          </div>
          <p class="prop-hint">不启用屏幕外光照追踪，帧率最高、显存占用最低，适合高速摆景与粗排分镜。</p>
        </div>`;

    body.innerHTML = `
      <div class="props-header"><h3><span class="i">${iconSVG('sun')}</span>渲染设置</h3><small>全局</small></div>
      <div class="prop-card">
        <div class="prop-card-title"><span>渲染器</span><small style="color:var(--ok)">WebGPU</small></div>
        <div class="prop-row no-kf">
          <span class="prop-label">渲染引擎</span>
          ${customSelectHTML({ id: 'sel-engine', value: state.render.engine, options: RENDER_ENGINE_OPTIONS, ariaLabel: '渲染引擎' })}
        </div>
      </div>
      ${enginePanelHTML}
      <div class="prop-card">
        <div class="prop-card-title"><span>曝光与测光</span><small>支持关键帧</small></div>
        <div class="prop-row no-kf">
          <span class="prop-label">默认曝光</span>
          ${customSelectHTML({
            id: 'sel-exp-mode',
            value: state.render.exposure_mode,
            options: EXP_MODE_OPTIONS,
            disabled: !isPhys,
            ariaLabel: '默认曝光模式',
            title: isPhys ? '选择物理天空曝光测光方式' : '仅在「世界环境 → 物理天空」模式下可切换',
          })}
        </div>
        <div class="prop-row" data-kf="${keyStateOf('scene:render.exposure_ev')}" data-prop-ch="scene:render.exposure_ev" data-prop-label="全局曝光 (EV)" data-prop-kind="number">
          <span class="prop-label">曝光补偿</span>
          ${numFieldHTML({ chId: 'scene:render.exposure_ev', value: ev, min: -4, max: 4, step: 0.1, unit: 'EV', label: '全局曝光 (EV)' })}
          ${kfDiamondHTML('scene:render.exposure_ev', '全局曝光 (EV)', 'number')}
        </div>
      </div>
    `;
  } else if (tab === 'output') {
    const validShotIds = new Set(state.shots.map((s) => s.id));
    for (const id of [...state.exportShotIds]) {
      if (!validShotIds.has(id)) state.exportShotIds.delete(id);
    }
    const selectedShots = state.shots.filter((s) => state.exportShotIds.has(s.id));
    const curShot = activeShotAt(state.frame);
    const cams = state.objects.filter((o) => o.kind === 'camera');
    let exportBtnLabel;
    if (selectedShots.length === 0) exportBtnLabel = '请至少勾选 1 个分镜';
    else if (selectedShots.length === 1) exportBtnLabel = `导出「${selectedShots[0].name}」到画布`;
    else if (selectedShots.length === state.shots.length) exportBtnLabel = `导出全部 ${selectedShots.length} 个分镜到画布`;
    else exportBtnLabel = `导出已选 ${selectedShots.length} 个分镜到画布`;
    body.innerHTML = `
      <div class="props-header"><h3><span class="i">${iconSVG('download')}</span>输出与导出</h3><small>静态分镜出图</small></div>
      <div class="prop-card">
        <div class="prop-card-title"><span>输出分辨率</span></div>
        <div class="seg" data-seg="resolution">
          ${['1k', '2k', '4k', '8k']
            .map((r) => `<button data-val="${r}" aria-pressed="${state.render.resolution === r}">${r.toUpperCase()}</button>`)
            .join('')}
        </div>
        <div class="prop-row no-kf" style="margin-top:4px">
          <span class="prop-label">透明背景</span>
          <label style="display:flex;align-items:center;gap:6px;font-size:11.5px;color:var(--fg-2)">
            <input type="checkbox" id="chk-transparent" ${state.render.transparent_background ? 'checked' : ''} /> 导出无损透明 PNG
          </label>
        </div>
      </div>
      <div class="prop-card">
        <div class="prop-card-title">
          <span>导出分镜范围</span>
          <span style="display:inline-flex;gap:4px">
            <button type="button" class="btn-mini-link" id="btn-export-all-shots">全选</button>
            <button type="button" class="btn-mini-link" id="btn-export-cur-shot" ${curShot ? '' : 'disabled title="当前帧不在分镜上"'}>仅当前镜</button>
          </span>
        </div>
        <div class="export-shot-list">
          ${state.shots
            .map((s) => {
              const checked = state.exportShotIds.has(s.id);
              const isCur = s.frame === state.frame;
              const camName = getObj(s.cameraId)?.name || '未绑定';
              return `<div class="export-shot-row ${checked ? 'is-checked' : ''} ${isCur ? 'is-current' : ''}">
                <div class="export-shot-top">
                  <input type="checkbox" data-export-chk="${s.id}" ${checked ? 'checked' : ''} aria-label="勾选导出 ${s.name}" />
                  <button type="button" class="export-shot-main" data-export-jump="${s.id}" title="跳到第 ${s.frame} 帧并进入绑定机位预览">
                    <span class="export-shot-name">${s.name}</span>
                    <span class="export-shot-meta">${s.frame}f</span>
                  </button>
                </div>
                <div class="export-shot-sub">
                  <button type="button" class="export-shot-cam" data-export-cam="${s.id}" title="切换「${s.name}」的绑定摄像机"${cams.length < 2 ? ' disabled' : ''}>${camName}${cams.length > 1 ? ' ▾' : ''}</button>
                  <button type="button" class="export-shot-only" data-export-only="${s.id}" title="仅勾选导出此分镜">仅此镜</button>
                </div>
              </div>`;
            })
            .join('')}
        </div>
        <button class="btn btn-primary" style="margin-top:6px" id="btn-prop-export" ${selectedShots.length === 0 ? 'disabled' : ''}>${exportBtnLabel}</button>
      </div>
    `;
  } else if (tab === 'world') {
    const sunEl = evalAt('scene:world.sun_elevation');
    const sunAz = evalAt('scene:world.sun_azimuth');
    const fogNear = evalAt('scene:world.fog_near');
    body.innerHTML = `
      <div class="props-header"><h3><span class="i">${iconSVG('globe')}</span>世界环境</h3><small>场景级动画</small></div>
      <div class="prop-card">
        <div class="prop-card-title"><span>天空与太阳</span><small>独立脱离物件栏</small></div>
        <div class="prop-row no-kf">
          <span class="prop-label">天空类型</span>
          ${customSelectHTML({ id: 'sel-sky', value: state.world.sky_kind, options: SKY_KIND_OPTIONS, ariaLabel: '天空类型' })}
        </div>
        <div class="prop-row" data-kf="${keyStateOf('scene:world.sun_elevation')}" data-prop-ch="scene:world.sun_elevation" data-prop-label="太阳高度 (°)" data-prop-kind="number">
          <span class="prop-label">太阳高度</span>
          ${numFieldHTML({ chId: 'scene:world.sun_elevation', value: sunEl, min: -5, max: 85, step: 1, unit: '°', label: '太阳高度 (°)' })}
          ${kfDiamondHTML('scene:world.sun_elevation', '太阳高度 (°)', 'number')}
        </div>
        <div class="prop-row" data-kf="${keyStateOf('scene:world.sun_azimuth')}" data-prop-ch="scene:world.sun_azimuth" data-prop-label="太阳方位 (°)" data-prop-kind="number">
          <span class="prop-label">太阳方位</span>
          ${numFieldHTML({ chId: 'scene:world.sun_azimuth', value: sunAz, min: 0, max: 360, step: 2, unit: '°', label: '太阳方位 (°)' })}
          ${kfDiamondHTML('scene:world.sun_azimuth', '太阳方位 (°)', 'number')}
        </div>
      </div>
      <div class="prop-card">
        <div class="prop-card-title"><span>大气雾</span></div>
        <div class="prop-row" data-kf="${keyStateOf('scene:world.fog_near')}" data-prop-ch="scene:world.fog_near" data-prop-label="雾起始距离 (m)" data-prop-kind="number">
          <span class="prop-label">起始距离</span>
          ${numFieldHTML({ chId: 'scene:world.fog_near', value: fogNear, min: 1, max: 80, step: 0.5, unit: 'm', label: '雾起始距离 (m)' })}
          ${kfDiamondHTML('scene:world.fog_near', '雾起始距离 (m)', 'number')}
        </div>
      </div>
    `;
  } else if (!obj) {
    body.innerHTML = `
      <div class="props-header"><h3><span class="i">${iconSVG('box')}</span>物件属性</h3><small>未选中</small></div>
      <div class="prop-card">
        <p class="prop-hint">未选中任何物件。左键点击视口物件或左侧大纲即可检视其属性；也可切换到上方「渲染 / 输出 / 世界」全局页签。</p>
      </div>
    `;
  } else if (tab === 'object') {
    const pos = evalAt(`${obj.id}:transform.pos`);
    const rot = evalAt(`${obj.id}:transform.rot`);
    const scale = evalAt(`${obj.id}:transform.scale`);
    body.innerHTML = `
      <div class="props-header">
        <h3><span class="i">${iconSVG('box')}</span>物件属性</h3>
        <small>${state.selectedObjIds.size > 1 ? `已选 ${state.selectedObjIds.size} 个 · ` : ''}${obj.name}</small>
      </div>
      <div class="prop-card">
        <div class="prop-card-title"><span>变换 Transform</span><small>${obj.locked ? '已锁定' : '左右拖拽调值'}</small></div>
        <div class="prop-row is-vec3" data-kf="${keyStateOf(`${obj.id}:transform.pos`)}" data-prop-ch="${obj.id}:transform.pos" data-prop-label="位置" data-prop-kind="vec3">
          <div class="prop-vec3-head"><span class="prop-label">位置 (m)</span>${kfDiamondHTML(`${obj.id}:transform.pos`, '位置', 'vec3')}</div>
          <div class="prop-vec3">
            ${['x', 'y', 'z'].map((ax, i) => numFieldHTML({ chId: `${obj.id}:transform.pos`, idx: i, axis: ax, value: pos[i], step: 0.1, label: '位置', kind: 'vec3' })).join('')}
          </div>
        </div>
        <div class="prop-row is-vec3" data-kf="${keyStateOf(`${obj.id}:transform.rot`)}" data-prop-ch="${obj.id}:transform.rot" data-prop-label="旋转" data-prop-kind="vec3">
          <div class="prop-vec3-head"><span class="prop-label">旋转 (°)</span>${kfDiamondHTML(`${obj.id}:transform.rot`, '旋转', 'vec3')}</div>
          <div class="prop-vec3">
            ${['x', 'y', 'z'].map((ax, i) => numFieldHTML({ chId: `${obj.id}:transform.rot`, idx: i, axis: ax, value: rot[i], step: 2, label: '旋转', kind: 'vec3' })).join('')}
          </div>
        </div>
        <div class="prop-row is-vec3" data-kf="${keyStateOf(`${obj.id}:transform.scale`)}" data-prop-ch="${obj.id}:transform.scale" data-prop-label="缩放" data-prop-kind="vec3">
          <div class="prop-vec3-head"><span class="prop-label">缩放</span>${kfDiamondHTML(`${obj.id}:transform.scale`, '缩放', 'vec3')}</div>
          <div class="prop-vec3">
            ${['x', 'y', 'z'].map((ax, i) => numFieldHTML({ chId: `${obj.id}:transform.scale`, idx: i, axis: ax, value: scale[i], min: 0.1, max: 5, step: 0.05, label: '缩放', kind: 'vec3' })).join('')}
          </div>
        </div>
      </div>
      <div class="prop-card">
        <div class="prop-card-title"><span>快捷操作</span></div>
        <div class="prop-actions">
          ${isHumanoidRig(obj) ? `<button class="btn btn-sm" id="btn-jump-pose">进入姿态模式 (Tab)</button>` : ''}
          ${obj.kind === 'primitive' ? `<button class="btn btn-sm" id="btn-jump-face">进入面编辑 (Tab)</button>` : ''}
          ${obj.materials ? `<button class="btn btn-sm" id="btn-jump-mat">打开材质面板 →</button>` : ''}
          <button class="btn btn-sm" id="btn-rename-obj">重命名 (F2)</button>
        </div>
      </div>
    `;
  } else if (tab === 'data') {
    if (obj.kind === 'camera') {
      const focal = evalAt(`${obj.id}:camera.focal_mm`);
      const fstop = evalAt(`${obj.id}:camera.f_stop`);
      const focus = evalAt(`${obj.id}:camera.focus`);
      body.innerHTML = `
        <div class="props-header"><h3><span class="i">${iconSVG('camera')}</span>摄像机数据</h3><small>${obj.name}</small></div>
        <div class="prop-card">
          <div class="prop-card-title"><span>光学与景深</span><small>支持关键帧</small></div>
          <div class="prop-row" data-kf="${keyStateOf(`${obj.id}:camera.focal_mm`)}" data-prop-ch="${obj.id}:camera.focal_mm" data-prop-label="镜头焦距 (mm)" data-prop-kind="number">
            <span class="prop-label">焦距</span>
            ${numFieldHTML({ chId: `${obj.id}:camera.focal_mm`, value: focal, min: 14, max: 200, step: 1, unit: 'mm', label: '镜头焦距 (mm)' })}
            ${kfDiamondHTML(`${obj.id}:camera.focal_mm`, '镜头焦距 (mm)', 'number')}
          </div>
          <div class="prop-row" data-kf="${keyStateOf(`${obj.id}:camera.f_stop`)}" data-prop-ch="${obj.id}:camera.f_stop" data-prop-label="光圈" data-prop-kind="number">
            <span class="prop-label">光圈</span>
            ${numFieldHTML({ chId: `${obj.id}:camera.f_stop`, value: fstop, min: 1.2, max: 22, step: 0.2, unit: 'f/', label: '光圈' })}
            ${kfDiamondHTML(`${obj.id}:camera.f_stop`, '光圈', 'number')}
          </div>
          <div class="prop-row" data-kf="${keyStateOf(`${obj.id}:camera.focus`)}" data-prop-ch="${obj.id}:camera.focus" data-prop-label="对焦距离 (m)" data-prop-kind="number">
            <span class="prop-label">对焦距离</span>
            ${numFieldHTML({ chId: `${obj.id}:camera.focus`, value: focus, min: 0.5, max: 30, step: 0.1, unit: 'm', label: '对焦距离 (m)' })}
            ${kfDiamondHTML(`${obj.id}:camera.focus`, '对焦距离 (m)', 'number')}
          </div>
          <div class="prop-actions" style="margin-top:2px">
            <button class="btn btn-sm" id="btn-cam-align">对齐当前视角 (⌘⌥0)</button>
            <button class="btn btn-sm" id="btn-cam-enter">进入此相机视图 (0)</button>
          </div>
        </div>
      `;
    } else if (obj.kind === 'light') {
      const intensity = evalAt(`${obj.id}:light.intensity`);
      const color = evalAt(`${obj.id}:light.color`);
      const angle = evalAt(`${obj.id}:light.angle`);
      const penumbra = evalAt(`${obj.id}:light.penumbra`);
      body.innerHTML = `
        <div class="props-header"><h3><span class="i">${iconSVG('lightbulb')}</span>灯光数据</h3><small>${obj.name}</small></div>
        <div class="prop-card">
          <div class="prop-card-title"><span>光束与色温</span><small>本期新增动画通道</small></div>
          <div class="prop-row" data-kf="${keyStateOf(`${obj.id}:light.intensity`)}" data-prop-ch="${obj.id}:light.intensity" data-prop-label="灯光强度 (cd)" data-prop-kind="number">
            <span class="prop-label">强度</span>
            ${numFieldHTML({ chId: `${obj.id}:light.intensity`, value: intensity, min: 0, max: 1000, step: 20, unit: 'cd', label: '灯光强度 (cd)' })}
            ${kfDiamondHTML(`${obj.id}:light.intensity`, '灯光强度 (cd)', 'number')}
          </div>
          <div class="prop-row" data-kf="${keyStateOf(`${obj.id}:light.color`)}" data-prop-ch="${obj.id}:light.color" data-prop-label="灯光颜色" data-prop-kind="color">
            <span class="prop-label">颜色</span>
            <label class="prop-color-wrap">
              <input type="color" data-color-ch="${obj.id}:light.color" data-color-label="灯光颜色" value="${color}" />
              <span data-color-hex>${color}</span>
            </label>
            ${kfDiamondHTML(`${obj.id}:light.color`, '灯光颜色', 'color')}
          </div>
          <div class="prop-row" data-kf="${keyStateOf(`${obj.id}:light.angle`)}" data-prop-ch="${obj.id}:light.angle" data-prop-label="光锥角 (°)" data-prop-kind="number">
            <span class="prop-label">光锥角</span>
            ${numFieldHTML({ chId: `${obj.id}:light.angle`, value: angle, min: 5, max: 120, step: 1, unit: '°', label: '光锥角 (°)' })}
            ${kfDiamondHTML(`${obj.id}:light.angle`, '光锥角 (°)', 'number')}
          </div>
          <div class="prop-row" data-kf="${keyStateOf(`${obj.id}:light.penumbra`)}" data-prop-ch="${obj.id}:light.penumbra" data-prop-label="灯光柔化" data-prop-kind="number">
            <span class="prop-label">柔化边缘</span>
            ${numFieldHTML({ chId: `${obj.id}:light.penumbra`, value: penumbra, min: 0, max: 1, step: 0.05, label: '灯光柔化' })}
            ${kfDiamondHTML(`${obj.id}:light.penumbra`, '灯光柔化', 'number')}
          </div>
        </div>
      `;
    } else {
      body.innerHTML = `
        <div class="props-header"><h3><span class="i">${iconSVG('sliders')}</span>模型与骨架数据</h3><small>${obj.name}</small></div>
        <div class="prop-card">
          <div class="prop-card-title"><span>资产与骨架来源</span></div>
          <p class="prop-hint">${
            isHumanoidRig(obj)
              ? `内置标准人形素体（${obj.rigLabel || '55 骨骼'} · 兼容人形姿态库与男女素体互换）。`
              : obj.rigged
                ? `带非标准骨架模型（${obj.rigLabel || obj.rigType} · 不兼容标准人形姿态预设）。`
                : '无骨骼的基础体 / 道具模型，支持材质槽与面分配。'
          }</p>
          <div class="prop-actions">
            ${isHumanoidRig(obj) ? '<button class="btn btn-sm" id="btn-swap-body">互换男/女素体</button>' : ''}
            <button class="btn btn-sm" id="btn-open-assets">替换模型…</button>
            <button class="btn btn-sm" id="btn-save-asset">存入资产库…</button>
          </div>
        </div>
      `;
    }
  } else if (tab === 'pose' && obj.rigged && !isHumanoidRig(obj)) {
    body.innerHTML = `
      <div class="props-header"><h3><span class="i">${iconSVG('bone')}</span>骨骼姿态</h3><small>${obj.name}</small></div>
      <div class="prop-card">
        <div class="prop-card-title"><span>骨架类型：${obj.rigLabel || obj.rigType}</span></div>
        <p class="prop-hint">该模型携带非人形骨架，不适配姿态架中的「标准人形」姿态预设；拖拽人形姿态到该物件时会触发不适配提示。</p>
      </div>
    `;
  } else if (tab === 'pose' && isHumanoidRig(obj)) {
    const chId = `${obj.id}:pose.${state.activeBone}`;
    const val = evalAt(chId);
    const hipsPos = evalAt(`${obj.id}:pose.hipsPos`);
    body.innerHTML = `
      <div class="props-header">
        <h3><span class="i">${iconSVG('bone')}</span>骨骼姿态</h3>
        <button class="btn btn-sm" id="btn-enter-pose">${state.mode === 'pose' ? '退出姿态' : '进姿态模式'}</button>
      </div>
      <div class="prop-card">
        <div class="prop-card-title"><span>选择骨骼（点选或视口直选）</span></div>
        <div class="bone-pill-list">
          ${Object.entries(BONE_LABELS)
            .filter(([k]) => k !== 'hips')
            .map(([k, lbl]) => {
              const hasKey = keyStateOf(`${obj.id}:pose.${k}`) !== 'none';
              return `<button class="bone-pill ${state.activeBone === k ? 'is-active' : ''}" data-bone="${k}">${lbl}${hasKey ? '<span class="bdot"></span>' : ''}</button>`;
            })
            .join('')}
        </div>
      </div>
      <div class="prop-card">
        <div class="prop-card-title"><span>${BONE_LABELS[state.activeBone]} · 旋转（可编辑）</span><small>不再只读</small></div>
        <div class="prop-row is-vec3" data-kf="${keyStateOf(chId)}" data-prop-ch="${chId}" data-prop-label="骨骼 · ${BONE_LABELS[state.activeBone]}旋转" data-prop-kind="vec3">
          <div class="prop-vec3-head"><span class="prop-label">欧拉角 (°)</span>${kfDiamondHTML(chId, `骨骼 · ${BONE_LABELS[state.activeBone]}旋转`, 'vec3')}</div>
          <div class="prop-vec3">
            ${['x', 'y', 'z'].map((ax, i) => numFieldHTML({ chId, idx: i, axis: ax, value: val[i], min: -180, max: 180, step: 2, label: `骨骼 · ${BONE_LABELS[state.activeBone]}旋转`, kind: 'vec3' })).join('')}
          </div>
        </div>
        <div class="prop-row is-vec3" data-kf="${keyStateOf(`${obj.id}:pose.hipsPos`)}" data-prop-ch="${obj.id}:pose.hipsPos" data-prop-label="骨骼 · 骨盆位移" data-prop-kind="vec3">
          <div class="prop-vec3-head"><span class="prop-label">骨盆位移 (m)</span>${kfDiamondHTML(`${obj.id}:pose.hipsPos`, '骨骼 · 骨盆位移', 'vec3')}</div>
          <div class="prop-vec3">
            ${['x', 'y', 'z'].map((ax, i) => numFieldHTML({ chId: `${obj.id}:pose.hipsPos`, idx: i, axis: ax, value: hipsPos[i], min: -1, max: 1, step: 0.02, label: '骨骼 · 骨盆位移', kind: 'vec3' })).join('')}
          </div>
        </div>
      </div>
      <div class="prop-card">
        <div class="prop-card-title"><span>姿态快捷动作</span></div>
        <div class="prop-actions">
          <button class="btn btn-sm" data-pose-act="copy">复制 (⌘C)</button>
          <button class="btn btn-sm" data-pose-act="mirror">镜像粘贴 (⇧⌘V)</button>
          <button class="btn btn-sm" data-pose-act="reset">清除旋转 (Alt+R)</button>
          <button class="btn btn-sm" id="btn-open-poseshelf">打开底部姿态架 →</button>
        </div>
      </div>
    `;
  } else if (tab === 'material' && obj.materials) {
    const slotIdx = Math.min(state.activeMatSlot, obj.materials.length - 1);
    state.activeMatSlot = Math.max(0, slotIdx);
    const slot = ensureMaterialSlot(obj.materials[state.activeMatSlot]);
    const isPrincipled = slot.presetId === 'principled@1';
    const patternSpec = !isPrincipled ? PATTERN_PRESETS[slot.presetId] : null;
    const boundTexCount = Object.values(slot.maps || {}).filter(Boolean).length;

    const texSectionOpen = state.openMatSections.has('textures');
    const texSectionHTML = `
      <div class="mat-acc ${texSectionOpen ? 'is-open' : ''}" data-mat-acc="textures">
        <button type="button" class="mat-acc-head" data-mat-acc-toggle="textures" aria-expanded="${texSectionOpen}">
          <span class="i mat-acc-chev">${iconSVG('chevron-down')}</span>
          <span>贴图与映射（6 通道 PBR）</span>
          ${boundTexCount > 0 || slot.alpha_mode !== 'opaque' ? '<span class="mat-acc-dot" title="已配置贴图或透明模式"></span>' : ''}
          <span class="mat-acc-sum">${boundTexCount ? `${boundTexCount} 贴图` : slot.alpha_mode !== 'opaque' ? '透明' : ''}</span>
        </button>
        ${
          texSectionOpen
            ? `<div class="mat-acc-body">
                ${TEXTURE_SLOTS.map((ts) => {
                  const bound = slot.maps?.[ts.key];
                  return `<div class="mat-tex-row">
                    <span class="mat-tex-thumb" style="${bound ? `background:${bound.swatch}` : ''}">${bound ? '' : '无'}</span>
                    <div class="mat-tex-info">
                      <strong>${ts.label}</strong>
                      <small>${bound ? bound.name : '未绑定贴图'}</small>
                    </div>
                    <div class="mat-tex-actions">
                      ${
                        bound && ts.hasChannel
                          ? customSelectHTML({
                              id: `sel-tex-ch-${ts.key}`,
                              value: bound.channel || 'r',
                              options: CHANNEL_OPTIONS,
                              ariaLabel: `${ts.label}通道`,
                              cls: 'mat-ch-btn',
                            })
                          : ''
                      }
                      <button type="button" class="btn btn-sm" data-tex-pick="${ts.key}">${bound ? '替换' : '选择'}</button>
                      ${bound ? `<button type="button" class="btn btn-sm" data-tex-clear="${ts.key}" title="清除贴图">×</button>` : ''}
                    </div>
                  </div>`;
                }).join('')}
                <div class="mat-sub-sep"></div>
                <div class="prop-row no-kf">
                  <span class="prop-label">映射方式</span>
                  ${customSelectHTML({ id: 'sel-mat-mapkind', value: slot.mapping.kind, options: MAPPING_KIND_OPTIONS, ariaLabel: '贴图映射方式' })}
                </div>
                ${
                  slot.mapping.kind === 'uv'
                    ? `<div class="prop-row no-kf">
                         <span class="prop-label">重复 U</span>
                         <div class="prop-range-wrap">
                           <input type="range" data-map-num="repeat0" min="0.1" max="10" step="0.1" value="${slot.mapping.repeat[0]}" />
                           <span class="prop-range-val" data-map-val="repeat0">${Number(slot.mapping.repeat[0]).toFixed(1)}</span>
                         </div>
                       </div>
                       <div class="prop-row no-kf">
                         <span class="prop-label">重复 V</span>
                         <div class="prop-range-wrap">
                           <input type="range" data-map-num="repeat1" min="0.1" max="10" step="0.1" value="${slot.mapping.repeat[1]}" />
                           <span class="prop-range-val" data-map-val="repeat1">${Number(slot.mapping.repeat[1]).toFixed(1)}</span>
                         </div>
                       </div>`
                    : `<div class="prop-row no-kf">
                         <span class="prop-label">尺寸 (m)</span>
                         <div class="prop-range-wrap">
                           <input type="range" data-map-num="size_m" min="0.05" max="10" step="0.05" value="${slot.mapping.size_m}" />
                           <span class="prop-range-val" data-map-val="size_m">${Number(slot.mapping.size_m).toFixed(2)}m</span>
                         </div>
                       </div>`
                }
                <div class="prop-row no-kf">
                  <span class="prop-label">旋转 (°)</span>
                  <div class="prop-range-wrap">
                    <input type="range" data-map-num="rotation_deg" min="0" max="360" step="1" value="${slot.mapping.rotation_deg}" />
                    <span class="prop-range-val" data-map-val="rotation_deg">${Math.round(slot.mapping.rotation_deg)}°</span>
                  </div>
                </div>
                <div class="prop-row no-kf">
                  <span class="prop-label">法线强度</span>
                  <div class="prop-range-wrap">
                    <input type="range" data-map-num="normal_strength" min="0" max="4" step="0.1" value="${slot.mapping.normal_strength}" />
                    <span class="prop-range-val" data-map-val="normal_strength">${Number(slot.mapping.normal_strength).toFixed(1)}</span>
                  </div>
                </div>
                <div class="mat-sub-sep"></div>
                <div class="prop-row no-kf">
                  <span class="prop-label">透明方式</span>
                  ${customSelectHTML({ id: 'sel-mat-alpha', value: slot.alpha_mode, options: ALPHA_MODE_OPTIONS, ariaLabel: '透明方式' })}
                </div>
                ${
                  slot.alpha_mode === 'clip'
                    ? `<div class="prop-row no-kf">
                         <span class="prop-label">裁切阈值</span>
                         <div class="prop-range-wrap">
                           <input type="range" data-map-num="alpha_cutoff" min="0" max="1" step="0.02" value="${slot.alpha_cutoff}" />
                           <span class="prop-range-val" data-map-val="alpha_cutoff">${Number(slot.alpha_cutoff).toFixed(2)}</span>
                         </div>
                       </div>`
                    : ''
                }
              </div>`
            : ''
        }
      </div>
    `;

    const groupsHTML = isPrincipled
      ? PRINCIPLED_GROUPS.map((g, gi) => {
          const open = state.openMatSections.has(g.id);
          const sum = groupActivitySummary(g, slot.params);
          const isBase = g.id === 'base';
          const badge = !isBase && sum.active ? '<span class="mat-acc-dot" title="已启用非默认参数"></span>' : '';
          const sumText = isBase ? sum : sum.text;
          const cardHTML = `<div class="mat-acc ${open ? 'is-open' : ''}" data-mat-acc="${g.id}">
            <button type="button" class="mat-acc-head" data-mat-acc-toggle="${g.id}" aria-expanded="${open}">
              <span class="i mat-acc-chev">${iconSVG('chevron-down')}</span>
              <span>${g.label}</span>
              ${badge}
              <span class="mat-acc-sum">${sumText}</span>
            </button>
            ${open ? `<div class="mat-acc-body">${g.fields.map((f) => matFieldHTML(f, slot.params[f.key])).join('')}</div>` : ''}
          </div>`;
          return gi === 0 ? cardHTML + texSectionHTML : cardHTML;
        }).join('')
      : `<div class="prop-card">
          <div class="prop-card-title"><span>程序化参数 · ${patternSpec?.label || slot.presetId}</span></div>
          ${(patternSpec?.fields || []).map((f) => matFieldHTML(f, slot.params[f.key])).join('')}
          <p class="prop-hint">程序化材质开箱即用；如需自定义 6 通道 PBR 贴图或完整 21 项物理光学参数，可一键转为原理化 BSDF。</p>
          <button type="button" class="btn btn-sm" id="btn-mat-to-principled">转为原理化 BSDF（保留色调/糙度/金属度）</button>
        </div>`;

    body.innerHTML = `
      <div class="props-header"><h3><span class="i">${iconSVG('palette')}</span>独立材质面板</h3><small>${obj.materials.length} 槽位</small></div>
      <div class="prop-card">
        <div class="prop-card-title">
          <span>材质槽（支持拖入材质资产）</span>
          ${state.mode === 'face' ? '<button type="button" class="btn btn-sm" id="btn-add-mat-slot" style="height:20px;padding:0 6px">+ 新槽位</button>' : ''}
        </div>
        ${obj.materials
          .map((m, i) => {
            ensureMaterialSlot(m);
            return `<div class="mat-slot ${i === state.activeMatSlot ? 'is-active' : ''}" data-slot="${i}" title="单击选中槽位，或把资产库材质直接拖到此处">
              <span class="mat-swatch" style="background:${m.color}"></span>
              <span class="mat-meta"><strong>${m.slot}</strong><small>${m.preset}</small></span>
            </div>`;
          })
          .join('')}
        ${state.mode === 'face' ? `<button class="btn btn-primary btn-sm" id="btn-assign-faces" style="margin-top:2px">将选中 ${state.selectedFaces.size} 个面指定到此槽位</button>` : ''}
        <div class="prop-actions" style="margin-top:2px">
          <button type="button" class="btn btn-sm" id="btn-mat-copy" title="复制当前槽位材质到剪贴板">复制</button>
          <button type="button" class="btn btn-sm" id="btn-mat-paste" ${!state.clipboardMaterial ? 'disabled' : ''} title="将已复制的材质粘贴到当前槽位">粘贴</button>
          <button type="button" class="btn btn-sm" id="btn-pick-mat-asset">资产库…</button>
          <button type="button" class="btn btn-sm" id="btn-save-mat">存为资产…</button>
        </div>
      </div>
      <div class="prop-card">
        <div class="prop-card-title"><span>着色器类型 · ${slot.slot}</span><small>${isPrincipled ? '21 参数' : '程序化'}</small></div>
        <div class="prop-row no-kf">
          <span class="prop-label">材质类型</span>
          ${customSelectHTML({ id: 'sel-mat-preset', value: slot.presetId, options: MATERIAL_PRESET_OPTIONS, ariaLabel: '材质着色器类型' })}
        </div>
      </div>
      ${groupsHTML}
      <p class="prop-hint" style="padding:2px 4px">基于现有后端结构化「原理化 BSDF + PBR 贴图」模型；Blender 式任意节点图编辑器规划为后续独立 Epic。</p>
    `;
  }

  bindPropertyHandlers(body);
  body.scrollTop = prevScrollTop;
}

function bindPropertyHandlers(container) {
  // 内联关键帧菱形按钮
  container.querySelectorAll('.kf-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      toggleKeyAtCurrent(btn.dataset.kfCh, { label: btn.dataset.kfLabel, kind: btn.dataset.kfKind });
    });
  });

  // 字段级右键菜单（对齐 Blender & 旧 3D 编辑器：插帧 / 删帧 / 清通道 / 复位）
  container.querySelectorAll('[data-prop-ch]').forEach((row) => {
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const chId = row.dataset.propCh;
      const label = row.dataset.propLabel;
      const kind = row.dataset.propKind || 'number';
      const ks = keyStateOf(chId);
      const hasCh = !!getChannel(chId);
      showPopup(e.clientX, e.clientY, [
        { label: `属性动画 · ${label}`, header: true },
        { label: ks === 'key' ? '替换本帧关键帧' : '插入关键帧', sc: 'I', run: () => insertKeyAtCurrent(chId, { label, kind }) },
        { label: '删除本帧关键帧', sc: 'Alt+I', disabled: ks !== 'key', run: () => removeKeyAtCurrent(chId, label) },
        'sep',
        { label: '清除整条动画通道', disabled: !hasCh, run: () => clearWholeChannel(chId, label) },
        { label: '重置为默认值', run: () => { pushUndo(); editAnimatable(chId, defaultValueFor(chId), { label, kind }); toast(`已将「${label}」重置为默认值`); } },
      ]);
    });
  });

  // Blender 风格数值框：点击输入 + 左右拖拽微调
  container.querySelectorAll('.num-input').forEach((wrap) => {
    const input = wrap.querySelector('input');
    const chId = wrap.dataset.scrubCh;
    const idx = wrap.dataset.scrubIdx === '' ? null : Number(wrap.dataset.scrubIdx);
    const min = Number(wrap.dataset.scrubMin);
    const max = Number(wrap.dataset.scrubMax);
    const step = Number(wrap.dataset.scrubStep) || 1;
    const meta = { label: wrap.dataset.scrubLabel, kind: wrap.dataset.scrubKind };

    const applyNum = (raw, keepDOM = false) => {
      const clamped = Math.max(min, Math.min(max, Number(raw)));
      if (!Number.isFinite(clamped)) return;
      if (idx === null) {
        editAnimatable(chId, +clamped.toFixed(2), meta, { keepPropsDOM: keepDOM, keepNPanelDOM: keepDOM });
      } else {
        const cur = [...evalAt(chId)];
        cur[idx] = +clamped.toFixed(2);
        editAnimatable(chId, cur, meta, { keepPropsDOM: keepDOM, keepNPanelDOM: keepDOM });
      }
    };

    input.addEventListener('change', () => {
      pushUndo();
      applyNum(input.value, false);
    });

    wrap.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || document.activeElement === input) return;
      const startX = e.clientX;
      const startVal = Number(input.value);
      let dragged = false;
      const onMove = (ev) => {
        const dx = ev.clientX - startX;
        if (!dragged && Math.abs(dx) < 4) return;
        if (!dragged) {
          dragged = true;
          pushUndo();
        }
        const factor = ev.shiftKey ? 0.1 : 1;
        const next = Math.max(min, Math.min(max, startVal + Math.round(dx / 3) * step * factor));
        input.value = String(+next.toFixed(2));
        applyNum(next, true);
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        if (dragged) { renderProperties(); renderNPanel(); }
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
  });

  // 颜色关键帧输入（拖动选色时不重建 DOM，避免原生颜色选择器闪退）
  container.querySelectorAll('[data-color-ch]').forEach((inp) => {
    let pushed = false;
    inp.addEventListener('input', () => {
      if (!pushed) { pushUndo(); pushed = true; }
      const chId = inp.dataset.colorCh;
      editAnimatable(chId, inp.value, { label: inp.dataset.colorLabel, kind: 'color' }, { keepPropsDOM: true });
      const hex = inp.closest('.prop-color-wrap')?.querySelector('[data-color-hex]');
      if (hex) hex.textContent = inp.value;
      const row = inp.closest('.prop-row');
      if (row) {
        const ks = keyStateOf(chId);
        row.dataset.kf = ks;
        const kfBtn = row.querySelector('.kf-btn');
        if (kfBtn) kfBtn.dataset.kf = ks;
      }
    });
    inp.addEventListener('change', () => { pushed = false; renderProperties(); });
  });

  // 渲染器与曝光自定义暗房下拉（仿 Blender：切换引擎立即展示对应专属配置）
  bindCustomSelect(container, 'sel-engine', {
    header: '选择渲染引擎',
    options: RENDER_ENGINE_OPTIONS,
    currentValue: state.render.engine,
    onChange: (val) => {
      if (val === state.render.engine) return;
      pushUndo();
      state.render.engine = val;
      flashSaving();
      toast(`渲染引擎已切换为「${val === 'realtime_gi' ? '实时 GI' : '工作台'}」`);
      renderProperties();
      renderViewport();
    },
  });
  bindCustomSelect(container, 'sel-exp-mode', {
    header: '物理天空曝光模式',
    options: EXP_MODE_OPTIONS,
    currentValue: state.render.exposure_mode,
    onChange: (val) => {
      if (val === state.render.exposure_mode) return;
      pushUndo();
      state.render.exposure_mode = val;
      flashSaving();
      renderProperties();
    },
  });
  container.querySelector('#chk-gi-trace')?.addEventListener('change', (e) => {
    pushUndo();
    state.render.gi_world_trace = e.target.checked;
    flashSaving();
    renderProperties();
    renderViewport();
  });
  container.querySelector('#chk-gi-refit')?.addEventListener('change', (e) => {
    pushUndo();
    state.render.gi_bvh_refit = e.target.checked;
    flashSaving();
  });
  container.querySelector('#chk-wb-shadows')?.addEventListener('change', (e) => {
    pushUndo();
    state.render.wb_shadows = e.target.checked;
    flashSaving();
    renderViewport();
  });
  container.querySelector('#chk-wb-taa')?.addEventListener('change', (e) => {
    pushUndo();
    state.render.wb_taa = e.target.checked;
    flashSaving();
  });

  // 分辨率分段
  container.querySelectorAll('[data-seg] button').forEach((btn) => {
    btn.addEventListener('click', () => {
      pushUndo();
      const seg = btn.closest('[data-seg]').dataset.seg;
      state.render[seg] = btn.dataset.val;
      flashSaving();
      renderProperties();
      renderViewport();
    });
  });

  container.querySelector('#chk-transparent')?.addEventListener('change', (e) => {
    pushUndo();
    state.render.transparent_background = e.target.checked;
    renderViewport();
  });
  bindCustomSelect(container, 'sel-sky', {
    header: '选择天空类型',
    options: SKY_KIND_OPTIONS,
    currentValue: state.world.sky_kind,
    onChange: (val) => {
      if (val === state.world.sky_kind) return;
      pushUndo();
      state.world.sky_kind = val;
      flashSaving();
      renderProperties();
      renderViewport();
    },
  });
  container.querySelector('#btn-export-all-shots')?.addEventListener('click', () => {
    state.exportShotIds = new Set(state.shots.map((s) => s.id));
    renderProperties();
  });
  container.querySelector('#btn-export-cur-shot')?.addEventListener('click', () => {
    const cur = activeShotAt(state.frame);
    if (!cur) return toast('当前帧未命中任何分镜');
    state.exportShotIds = new Set([cur.id]);
    renderProperties();
    toast(`已设为仅导出「${cur.name}」`);
  });
  container.querySelectorAll('[data-export-chk]').forEach((chk) => {
    chk.addEventListener('change', () => {
      const id = chk.dataset.exportChk;
      if (chk.checked) state.exportShotIds.add(id);
      else state.exportShotIds.delete(id);
      renderProperties();
    });
  });
  container.querySelectorAll('[data-export-jump]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const s = state.shots.find((x) => x.id === btn.dataset.exportJump);
      if (!s) return;
      stopPlay();
      state.cameraView = true;
      setFrame(s.frame);
      toast(`已切至「${s.name}」绑定机位（${getObj(s.cameraId)?.name || '默认镜头'}）预览`);
    });
  });
  container.querySelectorAll('[data-export-only]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const s = state.shots.find((x) => x.id === btn.dataset.exportOnly);
      if (!s) return;
      state.exportShotIds = new Set([s.id]);
      renderProperties();
      toast(`已设为仅导出「${s.name}」`);
    });
  });
  container.querySelectorAll('[data-export-cam]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const s = state.shots.find((x) => x.id === btn.dataset.exportCam);
      const cams = state.objects.filter((o) => o.kind === 'camera');
      if (!s || cams.length < 2) return;
      if (popupAnchorEl === btn) {
        closeOverlays();
        return;
      }
      const r = btn.getBoundingClientRect();
      showPopup(r.left, r.bottom + 4, [
        { label: `为「${s.name}」绑定摄像机`, header: true },
        ...cams.map((c) => ({
          label: `${c.name} (${Math.round(evalAt(`${c.id}:camera.focal_mm`, s.frame))}mm)`,
          checked: c.id === s.cameraId,
          active: c.id === s.cameraId,
          run: () => {
            pushUndo();
            s.cameraId = c.id;
            recordUnitMutation(['timeline'], { actor: 'user', detail: `将「${s.name}」改绑至${c.name}` });
            toast(`「${s.name}」已绑定「${c.name}」`);
            renderAll();
          },
        })),
      ], btn);
    });
  });
  container.querySelector('#btn-prop-export')?.addEventListener('click', () => {
    const picked = state.shots.filter((s) => state.exportShotIds.has(s.id));
    if (!picked.length) return toast('请先勾选至少 1 个分镜', 'warn');
    const draftCount = Object.keys(state.dirty).length + stashedFrameEntries().reduce((sum, [, vals]) => sum + Object.keys(vals).length, 0);
    const names = picked.map((s) => `${s.name}(${s.frame}f·${getObj(s.cameraId)?.name || '默认'})`).join('、');
    const res = state.render.resolution.toUpperCase();
    const draftNote = draftCount > 0 ? '（提示：有未记录草稿未纳入，可先在状态栏记录关键帧）' : '';
    toast(`已导出 ${picked.length} 镜 [${res}] 到画布：${names}${draftNote}`);
  });
  container.querySelector('#btn-jump-pose')?.addEventListener('click', () => setMode('pose'));
  container.querySelector('#btn-jump-face')?.addEventListener('click', () => setMode('face'));
  container.querySelector('#btn-jump-mat')?.addEventListener('click', () => { state.propsTab = 'material'; renderPropsRail(); renderProperties(); });
  container.querySelector('#btn-rename-obj')?.addEventListener('click', (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    openRenamePopup(state.activeObjId, r.left, r.bottom + 4);
  });
  container.querySelector('#btn-cam-align')?.addEventListener('click', () => toast('已将当前摄像机对齐至视口视角'));
  container.querySelector('#btn-cam-enter')?.addEventListener('click', () => { state.cameraView = true; renderAll(); });
  container.querySelector('#btn-enter-pose')?.addEventListener('click', () => setMode(state.mode === 'pose' ? 'object' : 'pose'));
  container.querySelectorAll('[data-bone]').forEach((b) => {
    b.addEventListener('click', () => {
      state.activeBone = b.dataset.bone;
      state.selectedBones = new Set([b.dataset.bone]);
      renderProperties();
      renderNPanel();
      renderViewport();
      renderStatusBar();
    });
  });
  container.querySelectorAll('[data-pose-act]').forEach((b) => b.addEventListener('click', () => runPoseAction(b.dataset.poseAct)));
  container.querySelector('#btn-open-poseshelf')?.addEventListener('click', () => {
    state.bottomTab = 'poses';
    state.bottomMinimized = false;
    renderBottom();
  });
  container.querySelector('#btn-open-assets')?.addEventListener('click', () => {
    state.bottomTab = 'assets';
    state.assetCat = 'model';
    state.bottomMinimized = false;
    renderBottom();
  });
  container.querySelector('#btn-save-asset')?.addEventListener('click', () => toast(`原型提示：将「${getObj(state.activeObjId)?.name}」存入个人模型资产库`));
  container.querySelector('#btn-swap-body')?.addEventListener('click', () => {
    const obj = getObj(state.activeObjId);
    if (!obj?.rigged) return;
    pushUndo();
    obj.name = obj.name.includes('女素体') ? obj.name.replace('女素体', '男素体') : obj.name.replace('男素体', '女素体');
    state.channels.filter((c) => c.ownerId === obj.id).forEach((c) => { c.group = obj.name; });
    toast(`已切换为「${obj.name}」，全部标准骨骼姿态与关键帧完整保留`);
    renderAll();
  });

  // 材质槽切换 + 接收拖拽材质资产（吸收旧 3D 编辑器 MaterialSlots 拖放体验！）
  const obj = getObj(state.activeObjId);
  container.querySelectorAll('.mat-slot').forEach((row) => {
    const idx = Number(row.dataset.slot);
    row.addEventListener('click', () => {
      state.activeMatSlot = idx;
      renderProperties();
    });
    row.addEventListener('dragover', (e) => {
      if (draggedAsset?.kind !== 'material') return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      row.classList.add('is-drop-target');
    });
    row.addEventListener('dragleave', () => row.classList.remove('is-drop-target'));
    row.addEventListener('drop', (e) => {
      row.classList.remove('is-drop-target');
      if (draggedAsset?.kind !== 'material' || !obj) return;
      e.preventDefault();
      const asset = draggedAsset;
      draggedAsset = null;
      dropPreview = null;
      updateDragPill(0, 0, false);
      document.querySelectorAll('.shelf-card.is-dragging').forEach((n) => n.classList.remove('is-dragging'));
      applyMaterialAssetToObject(asset, obj.id, idx);
    });
  });

  container.querySelector('#btn-assign-faces')?.addEventListener('click', () => {
    const slot = obj?.materials?.[state.activeMatSlot];
    if (!slot) return;
    toast(`已将选中的 ${state.selectedFaces.size} 个面片指定到槽位「${slot.slot}」`);
  });

  container.querySelector('#btn-add-mat-slot')?.addEventListener('click', () => {
    if (!obj?.materials) return;
    pushUndo();
    const idx = obj.materials.length + 1;
    obj.materials.push(ensureMaterialSlot({ slot: `自定义槽位 ${idx}`, presetId: 'principled@1', preset: '原理化 BSDF', color: '#a0a6b2', rough: 0.5, metal: 0 }));
    state.activeMatSlot = obj.materials.length - 1;
    toast(`已新建材质槽「自定义槽位 ${idx}」`);
    renderProperties();
  });

  if (obj?.materials) {
    const slot = ensureMaterialSlot(obj.materials[state.activeMatSlot] || obj.materials[0]);

    // 折叠分组手风琴开关
    container.querySelectorAll('[data-mat-acc-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.matAccToggle;
        if (state.openMatSections.has(id)) state.openMatSections.delete(id);
        else state.openMatSections.add(id);
        renderProperties();
      });
    });

    // 材质类型切换（原理化 BSDF / 程序化预设）
    bindCustomSelect(container, 'sel-mat-preset', {
      header: '选择着色器 / 程序化材质',
      options: MATERIAL_PRESET_OPTIONS,
      currentValue: slot.presetId,
      minWidth: 230,
      onChange: (nextId) => {
        if (nextId === slot.presetId) return;
        pushUndo();
        const prevColor = slot.params?.color || slot.color;
        const prevRough = slot.params?.roughness ?? slot.rough;
        const prevMetal = slot.params?.metalness ?? slot.metal;
        slot.presetId = nextId;
        slot.params = { color: prevColor };
        if (nextId === 'principled@1') {
          slot.preset = '原理化 BSDF';
          slot.params.roughness = prevRough;
          slot.params.metalness = prevMetal;
        } else {
          const spec = PATTERN_PRESETS[nextId];
          slot.preset = `程序化 · ${spec.label}`;
          spec.fields.forEach((f) => {
            if (f.key === 'color') slot.params.color = prevColor;
            else if (f.key === 'roughness') slot.params.roughness = prevRough;
            else if (f.key === 'metalness') slot.params.metalness = prevMetal;
            else slot.params[f.key] = f.def;
          });
        }
        ensureMaterialSlot(slot);
        flashSaving();
        toast(`材质槽「${slot.slot}」已切换为「${slot.preset}」`);
        renderProperties();
        renderViewport();
      },
    });

    // 复制 / 粘贴 / 转为原理化
    container.querySelector('#btn-mat-copy')?.addEventListener('click', () => {
      state.clipboardMaterial = JSON.parse(JSON.stringify({
        presetId: slot.presetId,
        preset: slot.preset,
        color: slot.color,
        rough: slot.rough,
        metal: slot.metal,
        params: slot.params,
        maps: slot.maps,
        mapping: slot.mapping,
        alpha_mode: slot.alpha_mode,
        alpha_cutoff: slot.alpha_cutoff,
      }));
      toast(`已复制槽位「${slot.slot}」的材质配置`);
      renderProperties();
    });
    container.querySelector('#btn-mat-paste')?.addEventListener('click', () => {
      if (!state.clipboardMaterial) return;
      pushUndo();
      const copied = JSON.parse(JSON.stringify(state.clipboardMaterial));
      Object.assign(slot, copied);
      ensureMaterialSlot(slot);
      flashSaving();
      toast(`已将材质粘贴到「${obj.name} · ${slot.slot}」`);
      renderProperties();
      renderViewport();
    });
    container.querySelector('#btn-mat-to-principled')?.addEventListener('click', () => {
      pushUndo();
      const keepColor = slot.params?.color || slot.color;
      const keepRough = slot.params?.roughness ?? slot.rough ?? 0.5;
      const keepMetal = slot.params?.metalness ?? slot.metal ?? 0;
      const keepEmissive = slot.presetId === 'emissive@1' ? keepColor : '#000000';
      const keepStrength = slot.presetId === 'emissive@1' ? (slot.params?.strength ?? 5) : 1;
      slot.presetId = 'principled@1';
      slot.preset = '原理化 BSDF';
      slot.params = { ...PRINCIPLED_DEFAULTS, color: keepColor, roughness: keepRough, metalness: keepMetal, emissive: keepEmissive, emissive_intensity: keepStrength };
      ensureMaterialSlot(slot);
      state.openMatSections.add('base');
      flashSaving();
      toast(`已将「${slot.slot}」转为原理化 BSDF，图案不保留，核心物理参数已承接`);
      renderProperties();
      renderViewport();
    });

    // 所有颜色字段（实时预览，拖动选色时不重建 DOM）
    container.querySelectorAll('[data-mat-color]').forEach((inp) => {
      const key = inp.dataset.matColor;
      let pushed = false;
      inp.addEventListener('input', (e) => {
        if (!pushed) { pushUndo(); pushed = true; }
        slot.params[key] = e.target.value;
        if (key === 'color') {
          slot.color = e.target.value;
          const sw = container.querySelector(`.mat-slot[data-slot="${state.activeMatSlot}"] .mat-swatch`);
          if (sw) sw.style.background = slot.color;
        }
        const hex = container.querySelector(`[data-mat-color-hex="${key}"]`);
        if (hex) hex.textContent = e.target.value;
        flashSaving();
        renderViewport();
      });
      inp.addEventListener('change', () => { pushed = false; renderProperties(); });
    });

    // 所有数值滑条（实时更新数值标签与 3D 视口，松手刷新分组摘要点）
    container.querySelectorAll('[data-mat-num]').forEach((inp) => {
      const key = inp.dataset.matNum;
      const digits = Number(inp.dataset.matDigits || 2);
      const unit = inp.dataset.matUnit || '';
      let pushed = false;
      inp.addEventListener('input', (e) => {
        if (!pushed) { pushUndo(); pushed = true; }
        const val = Number(e.target.value);
        slot.params[key] = val;
        if (key === 'roughness') slot.rough = val;
        if (key === 'metalness') slot.metal = val;
        const lbl = container.querySelector(`[data-mat-val="${key}"]`);
        if (lbl) lbl.textContent = `${val.toFixed(digits)}${unit}`;
        flashSaving();
        renderViewport();
      });
      inp.addEventListener('change', () => { pushed = false; renderProperties(); });
    });

    // 布尔开关（如顶点色）
    container.querySelectorAll('[data-mat-bool]').forEach((chk) => {
      const key = chk.dataset.matBool;
      chk.addEventListener('change', (e) => {
        pushUndo();
        slot.params[key] = e.target.checked;
        flashSaving();
        renderProperties();
      });
    });

    // 6 通道贴图选择 / 清除 / RGBA 通道选择
    container.querySelectorAll('[data-tex-pick]').forEach((btn) => {
      const texKey = btn.dataset.texPick;
      const ts = TEXTURE_SLOTS.find((x) => x.key === texKey);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const r = btn.getBoundingClientRect();
        showPopup(
          r.left - 120,
          r.bottom + 4,
          [
            { label: `选择「${ts?.label}」贴图（示例素材）`, header: true },
            ...DEMO_TEXTURES.map((t) => ({
              label: t.name,
              sub: t.sub,
              checked: slot.maps?.[texKey]?.id === t.id,
              run: () => {
                pushUndo();
                const defCh = texKey === 'roughness' ? 'g' : texKey === 'metalness' ? 'b' : 'r';
                slot.maps[texKey] = { ...t, ...(ts?.hasChannel ? { channel: slot.maps?.[texKey]?.channel || defCh } : {}) };
                flashSaving();
                toast(`已绑定${ts?.label}贴图「${t.name}」`);
                renderProperties();
                renderViewport();
              },
            })),
          ],
          btn,
          { minWidth: 232 }
        );
      });
    });
    container.querySelectorAll('[data-tex-clear]').forEach((btn) => {
      const texKey = btn.dataset.texClear;
      btn.addEventListener('click', () => {
        pushUndo();
        delete slot.maps[texKey];
        flashSaving();
        renderProperties();
        renderViewport();
      });
    });
    TEXTURE_SLOTS.filter((ts) => ts.hasChannel).forEach((ts) => {
      const bound = slot.maps?.[ts.key];
      if (!bound) return;
      bindCustomSelect(container, `sel-tex-ch-${ts.key}`, {
        header: `${ts.label}采样通道`,
        options: CHANNEL_OPTIONS,
        currentValue: bound.channel || 'r',
        minWidth: 118,
        onChange: (ch) => {
          pushUndo();
          bound.channel = ch;
          flashSaving();
          renderProperties();
        },
      });
    });

    // 映射方式 / 透明方式自定义暗房下拉与滑条
    bindCustomSelect(container, 'sel-mat-mapkind', {
      header: '贴图映射方式',
      options: MAPPING_KIND_OPTIONS,
      currentValue: slot.mapping.kind,
      minWidth: 224,
      onChange: (val) => {
        pushUndo();
        slot.mapping.kind = val;
        flashSaving();
        renderProperties();
      },
    });
    bindCustomSelect(container, 'sel-mat-alpha', {
      header: '透明渲染方式',
      options: ALPHA_MODE_OPTIONS,
      currentValue: slot.alpha_mode,
      minWidth: 224,
      onChange: (val) => {
        pushUndo();
        slot.alpha_mode = val;
        flashSaving();
        renderProperties();
        renderViewport();
      },
    });
    container.querySelectorAll('[data-map-num]').forEach((inp) => {
      const key = inp.dataset.mapNum;
      let pushed = false;
      inp.addEventListener('input', (e) => {
        if (!pushed) { pushUndo(); pushed = true; }
        const val = Number(e.target.value);
        if (key === 'repeat0') slot.mapping.repeat[0] = val;
        else if (key === 'repeat1') slot.mapping.repeat[1] = val;
        else if (key === 'alpha_cutoff') slot.alpha_cutoff = val;
        else slot.mapping[key] = val;
        const lbl = container.querySelector(`[data-map-val="${key}"]`);
        if (lbl) {
          lbl.textContent = key === 'size_m' ? `${val.toFixed(2)}m` : key === 'rotation_deg' ? `${Math.round(val)}°` : key === 'alpha_cutoff' ? val.toFixed(2) : val.toFixed(1);
        }
        flashSaving();
      });
      inp.addEventListener('change', () => { pushed = false; });
    });

    container.querySelector('#btn-pick-mat-asset')?.addEventListener('click', () => {
      state.bottomTab = 'assets';
      state.assetCat = 'material_builtin';
      state.bottomMinimized = false;
      renderBottom();
      toast('从底部资产浏览器拖动材质球到左侧材质槽或视口物件上（或右键套用）');
    });
    container.querySelector('#btn-save-mat')?.addEventListener('click', () => toast(`原型提示：将材质槽「${slot.slot}（${slot.preset}）」存为个人材质资产`));
  }
}

function renderNPanel() {
  const el = document.getElementById('npanel');
  el.hidden = !state.showNPanel;
  if (!state.showNPanel) return;
  const obj = getObj(state.activeObjId);
  if (!obj) {
    el.innerHTML = `<div class="npanel-head"><span>条目 · 未选中</span><button class="btn-icon" id="btn-close-n" style="width:20px;height:20px"><span class="i">${iconSVG('x')}</span></button></div><p class="prop-hint">左键选中场景物件后，此处浮出高频精调参数。</p>`;
    el.querySelector('#btn-close-n').addEventListener('click', () => { state.showNPanel = false; renderTopbar(); renderNPanel(); });
    return;
  }
  const isPose = state.mode === 'pose' && obj.rigged;
  const chId = isPose ? `${obj.id}:pose.${state.activeBone}` : `${obj.id}:transform.pos`;
  const val = evalAt(chId);
  el.innerHTML = `
    <div class="npanel-head">
      <span>${isPose ? `骨骼 · ${BONE_LABELS[state.activeBone]}` : `条目 · ${obj.name}`}</span>
      <button class="btn-icon" id="btn-close-n" style="width:20px;height:20px"><span class="i">${iconSVG('x')}</span></button>
    </div>
    <div class="prop-row is-vec3" data-kf="${keyStateOf(chId)}" data-prop-ch="${chId}" data-prop-label="${isPose ? `骨骼 · ${BONE_LABELS[state.activeBone]}旋转` : '位置'}" data-prop-kind="vec3">
      <div class="prop-vec3-head"><span class="prop-label">${isPose ? '旋转 (°)' : '位置 (m)'}</span>${kfDiamondHTML(chId, isPose ? `骨骼 · ${BONE_LABELS[state.activeBone]}旋转` : '位置', 'vec3')}</div>
      <div class="prop-vec3">
        ${['x', 'y', 'z'].map((ax, i) => numFieldHTML({ chId, idx: i, axis: ax, value: val[i], step: isPose ? 2 : 0.1, label: isPose ? `骨骼 · ${BONE_LABELS[state.activeBone]}旋转` : '位置', kind: 'vec3' })).join('')}
      </div>
    </div>
    <p class="prop-hint">N-Panel 按需浮出（按 N 切换），收起时把完整构图区留给视口。</p>
  `;
  el.querySelector('#btn-close-n').addEventListener('click', () => {
    state.showNPanel = false;
    renderTopbar();
    renderNPanel();
  });
  bindPropertyHandlers(el);
}

// ── 9. 视口 Header 上下文菜单 & 完整场景右键菜单 ─────────────────────────
function renderViewportHeader() {
  document.getElementById('app').dataset.mode = state.mode;
  document.getElementById('mode-label').textContent = modeName(state.mode);
  document.getElementById('btn-camview').setAttribute('aria-pressed', String(state.cameraView));
  document.getElementById('btn-overlay').setAttribute('aria-pressed', String(state.overlays));
  document.querySelectorAll('#shading-pills button').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.shading === state.shading));
  });

  const menusEl = document.getElementById('vp-menus');
  const menuList =
    state.mode === 'pose'
      ? [
          { id: 'select', label: '选择' },
          { id: 'pose', label: '姿态', ctx: true },
          { id: 'view', label: '视图' },
        ]
      : state.mode === 'face'
        ? [
            { id: 'select', label: '选择' },
            { id: 'face', label: '面', ctx: true },
            { id: 'view', label: '视图' },
          ]
        : [
            { id: 'add', label: '添加' },
            { id: 'select', label: '选择' },
            { id: 'object', label: '物件', ctx: true },
            { id: 'view', label: '视图' },
          ];

  menusEl.innerHTML = menuList
    .map((m) => `<button class="vp-menu-btn ${m.ctx ? 'is-context' : ''}" data-vmenu="${m.id}">${m.label}</button>`)
    .join('');

  menusEl.querySelectorAll('[data-vmenu]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const r = btn.getBoundingClientRect();
      openViewportMenu(btn.dataset.vmenu, r.left, r.bottom + 4, btn);
    });
  });
}

function buildAddMenuItems(atGround) {
  const pos = atGround || [+(state.orbit.target[0] + (Math.random() - 0.5) * 0.8).toFixed(2), 0, +(state.orbit.target[2] + (Math.random() - 0.5) * 0.8).toFixed(2)];
  return [
    { label: '基础体', header: true },
    { label: '立方体', run: () => spawnBuiltinPrimitive('cube', '立方体', '#7a808d', pos) },
    { label: '球体', run: () => spawnBuiltinPrimitive('sphere', '球体', '#8a919e', pos) },
    { label: '圆柱体', run: () => spawnBuiltinPrimitive('cylinder', '圆柱体', '#737985', pos) },
    'sep',
    { label: '从资产库添加…', sc: '⇧F1', run: () => { state.bottomTab = 'assets'; state.bottomMinimized = false; renderBottom(); } },
    { label: '导入 GLB 模型…', run: () => toast('原型提示：此处打开 GLB/VRM 模型导入弹窗') },
    { label: '素体', header: true },
    { label: '女素体 · 标准人形', run: () => placeModelAsset(ASSET_CATALOG[0], pos) },
    { label: '男素体 · 标准人形', run: () => placeModelAsset(ASSET_CATALOG[1], pos) },
    { label: '灯光与摄像机', header: true },
    { label: '聚光灯', run: () => spawnLight(pos) },
    { label: '摄像机', run: () => spawnCamera(pos) },
  ];
}

function buildObjectMenuItems() {
  const none = state.selectedObjIds.size === 0;
  const obj = getObj(state.activeObjId);
  const shot = activeShotAt();
  return [
    { label: '复制', sc: '⇧D', disabled: none, run: duplicateSelectedObjects },
    { label: '删除', sc: 'X', disabled: none, run: () => deleteObjects([...state.selectedObjIds], false) },
    'sep',
    { label: '隐藏', sc: 'H', disabled: none, run: () => setVisibility('hide') },
    { label: '隐藏未选', sc: '⇧H', disabled: none, run: () => setVisibility('hide-unselected') },
    { label: '全部显示', sc: 'Alt+H', run: () => setVisibility('reveal') },
    'sep',
    { label: '清除位置', sc: 'Alt+G', disabled: none, run: () => clearTransform('pos') },
    { label: '清除旋转', sc: 'Alt+R', disabled: none, run: () => clearTransform('rot') },
    { label: '清除缩放', sc: 'Alt+S', disabled: none, run: () => clearTransform('scale') },
    { label: '重命名', sc: 'F2', disabled: !obj, run: () => obj && openRenamePopup(obj.id, lastPointer.x, lastPointer.y) },
    { label: '复制材质到选中物件', disabled: !obj?.materials || state.selectedObjIds.size < 2, run: copyMaterialsToSelected },
    'sep',
    { label: '插入位置关键帧', sc: 'I', disabled: none, run: () => obj && toggleKeyAtCurrent(`${obj.id}:transform.pos`, { label: '位置', kind: 'vec3' }) },
    { label: '只在当前分镜显示', disabled: none || !shot, hint: shot ? undefined : '先在时间线跳到一个分镜', run: onlyInCurrentShot },
    'sep',
    ...(isHumanoidRig(obj) ? [{ label: '进入姿态模式', sc: 'Tab', run: () => setMode('pose') }] : []),
    ...(obj?.kind === 'primitive' ? [{ label: '进入面编辑', sc: 'Tab', run: () => setMode('face') }] : []),
    ...(obj?.materials ? [{ label: '打开独立材质面板', run: () => { state.propsTab = 'material'; renderPropsRail(); renderProperties(); } }] : []),
    { label: '聚焦选中', sc: '.', disabled: none, run: () => frameView([...state.selectedObjIds]) },
    { label: '存入资产库…', disabled: !obj || (obj.kind !== 'model_instance' && obj.kind !== 'primitive'), run: () => toast(`原型提示：将「${obj.name}」存入资产库`) },
  ];
}

function buildPoseMenuItems() {
  const rigId = activeRiggedId();
  return [
    { label: `姿态 · ${BONE_LABELS[state.activeBone]}`, header: true },
    { label: '为当前骨骼插帧', sc: 'I', run: () => toggleKeyAtCurrent(`${rigId}:pose.${state.activeBone}`, { label: `骨骼 · ${BONE_LABELS[state.activeBone]}旋转`, kind: 'vec3' }) },
    { label: '删除当前帧骨骼关键帧', sc: 'Alt+I', run: () => removeKeyAtCurrent(`${rigId}:pose.${state.activeBone}`, `骨骼 · ${BONE_LABELS[state.activeBone]}旋转`) || toast('该骨骼在当前帧没有关键帧') },
    'sep',
    { label: '复制骨骼姿态', sc: '⌘C', run: () => runPoseAction('copy') },
    { label: '粘贴骨骼姿态', sc: '⌘V', run: () => runPoseAction('paste') },
    { label: '镜像粘贴到对侧', sc: '⇧⌘V', run: () => runPoseAction('mirror') },
    'sep',
    { label: '清除选中骨骼旋转', sc: 'Alt+R', run: () => runPoseAction('reset') },
    { label: '清除骨盆位移', sc: 'Alt+G', run: () => runPoseAction('reset-hips') },
    'sep',
    { label: '返回物体模式', sc: 'Tab', run: () => setMode('object') },
  ];
}

function buildFaceMenuItems() {
  return [
    { label: '面编辑', header: true },
    { label: `指定选中 ${state.selectedFaces.size} 个面到当前材质槽`, disabled: !state.selectedFaces.size, run: () => toast(`已将选中的 ${state.selectedFaces.size} 个面片指定到当前材质槽`) },
    { label: '全选面片', sc: 'A', run: () => { state.selectedFaces = new Set([0, 1, 2]); renderViewport(); renderProperties(); } },
    { label: '取消全选', sc: 'Alt+A', run: () => { state.selectedFaces.clear(); renderViewport(); renderProperties(); } },
    'sep',
    { label: '返回物体模式', sc: 'Tab', run: () => setMode('object') },
  ];
}

function openObjectContextMenu(x, y) {
  showPopup(x, y, buildObjectMenuItems());
}

function openViewportMenu(kind, x, y, anchorEl = null, atGround = null) {
  const map = {
    add: buildAddMenuItems(atGround),
    select: [
      { label: '全选', sc: 'A', run: () => selectAllInMode() },
      { label: '取消全选', sc: 'Alt+A', run: () => deselectAllInMode() },
      ...(state.mode === 'object' ? [{ label: '反选', sc: '⌘I', run: () => invertSelectionInMode() }] : []),
    ],
    object: buildObjectMenuItems(),
    pose: buildPoseMenuItems(),
    face: buildFaceMenuItems(),
    view: [
      { label: '前视', sc: '1', run: () => setPresetView('front') },
      { label: '右视', sc: '3', run: () => setPresetView('right') },
      { label: '顶视', sc: '7', run: () => setPresetView('top') },
      { label: '相机视图', sc: '0', checked: state.cameraView, run: () => { state.cameraView = !state.cameraView; renderAll(); } },
      'sep',
      { label: '聚焦选中', sc: '.', disabled: !state.selectedObjIds.size, run: () => frameView([...state.selectedObjIds]) },
      { label: '显示全部 / 重置视角', sc: 'Home', run: () => setPresetView('home') },
      'sep',
      ...buildNavDeviceMenuItems(),
      'sep',
      { label: '显示左侧工具条', sc: 'T', checked: state.showTPanel, run: () => { state.showTPanel = !state.showTPanel; renderAll(); } },
      { label: '显示 N-Panel 精调', sc: 'N', checked: state.showNPanel, run: () => { state.showNPanel = !state.showNPanel; renderAll(); } },
    ],
  };
  showPopup(x, y, map[kind] || [], anchorEl);
}

function selectAllInMode() {
  if (state.mode === 'pose') {
    state.selectedBones = new Set(['spine', 'head', 'leftUpperArm', 'leftLowerArm', 'rightUpperArm', 'rightLowerArm']);
    toast('已全选全部骨骼');
  } else if (state.mode === 'face') {
    state.selectedFaces = new Set([0, 1, 2]);
    toast('已全选全部面片');
  } else {
    const ids = state.objects.filter((o) => o.visible && !o.locked).map((o) => o.id);
    selectObjects(ids, state.activeObjId && ids.includes(state.activeObjId) ? state.activeObjId : ids[0]);
    toast(`已全选 ${ids.length} 个物件`);
  }
  renderAll();
}

function deselectAllInMode() {
  if (state.mode === 'pose') state.selectedBones.clear();
  else if (state.mode === 'face') state.selectedFaces.clear();
  else selectObjects([], null);
  renderAll();
}

function invertSelectionInMode() {
  const next = state.objects.filter((o) => o.visible && !o.locked && !state.selectedObjIds.has(o.id)).map((o) => o.id);
  selectObjects(next, next[0] ?? null);
  renderAll();
}

// ── 10. 3D 视口渲染（真实右手系球面相机 + 全物件绘制 + 命中盒） ───────────
let boneScreenPts = [];
let objScreenHits = []; // [{ id, minX, minY, maxX, maxY, z }]
let faceScreenHits = []; // [{ idx, minX, minY, maxX, maxY }]
let gizmoHeads = []; // [{ label, dir, x, y, depth }]
let lastCamBasis = null;

function computeCameraBasis(w, h) {
  const camObj = boundCameraForFrame();
  const focal = evalAt(`${camObj.id}:camera.focal_mm`) || 35;
  const yaw = state.cameraView ? (camObj.id === 'cam_side' ? 0.65 : 0.08) : state.orbit.yaw;
  const pitch = state.cameraView ? 0.14 : state.orbit.pitch;
  const dist = state.cameraView ? 4.6 * (35 / focal) : state.orbit.dist;
  const target = state.cameraView ? [0, 0.96, 0] : state.orbit.target;
  const fovScale = Math.min(w, h) * 0.96 * (state.cameraView ? focal / 40 : 1);
  const cx = w * 0.5;
  const cy = h * 0.54;

  const cosY = Math.cos(yaw), sinY = Math.sin(yaw);
  const cosP = Math.cos(pitch), sinP = Math.sin(pitch);

  const camPos = [
    target[0] + dist * cosP * sinY,
    target[1] + dist * sinP,
    target[2] + dist * cosP * cosY,
  ];
  const forward = [-cosP * sinY, -sinP, -cosP * cosY];
  const right = [cosY, 0, -sinY];
  const up = [-sinP * sinY, cosP, -sinP * cosY];

  function proj(x, y, z) {
    const dx = x - camPos[0];
    const dy = y - camPos[1];
    const dz = z - camPos[2];
    const vx = dx * right[0] + dy * right[1] + dz * right[2];
    const vy = dx * up[0] + dy * up[1] + dz * up[2];
    const vz = dx * forward[0] + dy * forward[1] + dz * forward[2];
    const s = fovScale / Math.max(0.35, vz);
    return { x: cx + vx * s, y: cy - vy * s, s, z: vz, behind: vz < 0.25 };
  }

  function screenToGround(px, py) {
    const nx = (px - cx) / fovScale;
    const ny = (cy - py) / fovScale;
    const dx = forward[0] + nx * right[0] + ny * up[0];
    const dy = forward[1] + nx * right[1] + ny * up[1];
    const dz = forward[2] + nx * right[2] + ny * up[2];
    if (Math.abs(dy) < 1e-4) return [target[0], 0, target[2]];
    const t = -camPos[1] / dy;
    if (t > 0.2 && t < 45) {
      return [
        +Math.max(-6, Math.min(6, camPos[0] + dx * t)).toFixed(2),
        0,
        +Math.max(-6, Math.min(6, camPos[2] + dz * t)).toFixed(2),
      ];
    }
    return [target[0], 0, target[2]];
  }

  return { w, h, cx, cy, fovScale, camPos, forward, right, up, dist, target, camObj, focal, proj, screenToGround };
}

function rotateY(x, z, deg) {
  const r = (deg || 0) * (Math.PI / 180);
  const c = Math.cos(r), s = Math.sin(r);
  return [x * c + z * s, -x * s + z * c];
}

function renderViewport() {
  const canvas = document.getElementById('vp-canvas');
  const stage = document.getElementById('vp-stage');
  if (!canvas || !stage) return;
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(100, stage.clientWidth);
  const h = Math.max(100, stage.clientHeight);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.scale(dpr, dpr);

  const cam = computeCameraBasis(w, h);
  lastCamBasis = cam;
  const { proj, camObj, focal, right, up, forward } = cam;

  // 求值场景动态参数
  const sunEl = evalAt('scene:world.sun_elevation');
  const ev = evalAt('scene:render.exposure_ev');
  const rimObj = getObj('light_rim') || state.objects.find((o) => o.kind === 'light');
  const lightInt = rimObj ? evalAt(`${rimObj.id}:light.intensity`) : 420;
  const lightColor = rimObj ? evalAt(`${rimObj.id}:light.color`) : '#ffbe78';

  // 背景与天空
  if (state.shading === 'rendered' && state.render.transparent_background) {
    const sq = 16;
    for (let y = 0; y < h; y += sq) {
      for (let x = 0; x < w; x += sq) {
        ctx.fillStyle = ((x / sq + y / sq) & 1) === 0 ? '#24262b' : '#18191d';
        ctx.fillRect(x, y, sq, sq);
      }
    }
  } else if (state.shading === 'rendered') {
    const t = Math.max(0, Math.min(1, (sunEl - 5) / 55));
    const evBoost = Math.pow(2, ev * 0.28);
    const skyTop = lerpHex('#151324', '#1d2d4a', t);
    const skyMid = lerpHex('#66342b', '#4d6787', t);
    const horizonY = Math.max(0.18, Math.min(0.84, 0.54 + state.orbit.pitch * 0.42));
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, skyTop);
    g.addColorStop(Math.max(0.05, horizonY - 0.02), skyMid);
    g.addColorStop(Math.min(0.95, horizonY + 0.02), '#17171a');
    g.addColorStop(1, '#0e0e11');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    const sunY = h * Math.max(0.12, horizonY - 0.04 - t * 0.34);
    const sunX = w * 0.68;
    const rg = ctx.createRadialGradient(sunX, sunY, 4, sunX, sunY, 150 * evBoost);
    rg.addColorStop(0, t < 0.35 ? 'rgba(255,152,92,0.52)' : 'rgba(255,232,190,0.34)');
    rg.addColorStop(1, 'rgba(255,160,90,0)');
    ctx.fillStyle = rg;
    ctx.fillRect(0, 0, w, h);
  } else {
    ctx.fillStyle = state.shading === 'wire' ? '#101114' : '#18191d';
    ctx.fillRect(0, 0, w, h);
  }

  // 地面网格 + X/Z 轴
  if (state.overlays) {
    ctx.lineWidth = 1;
    for (let i = -5; i <= 5; i++) {
      const a = proj(i, 0, -5), b = proj(i, 0, 5);
      if (!a.behind && !b.behind) {
        ctx.strokeStyle = i === 0 ? 'rgba(97,175,239,0.55)' : 'rgba(255,255,255,0.06)';
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      }
      const c = proj(-5, 0, i), d = proj(5, 0, i);
      if (!c.behind && !d.behind) {
        ctx.strokeStyle = i === 0 ? 'rgba(224,108,117,0.55)' : 'rgba(255,255,255,0.06)';
        ctx.beginPath(); ctx.moveTo(c.x, c.y); ctx.lineTo(d.x, d.y); ctx.stroke();
      }
    }
  }

  // 按相机深度从远到近排序所有可见物件
  boneScreenPts = [];
  objScreenHits = [];
  faceScreenHits = [];

  const drawList = state.objects
    .filter((o) => o.visible)
    .map((o) => {
      const p = evalAt(`${o.id}:transform.pos`);
      const pr = proj(p[0], p[1] + 0.6, p[2]);
      return { o, p, depth: pr.z };
    })
    .sort((a, b) => b.depth - a.depth);

  for (const { o } of drawList) {
    if (o.kind === 'camera') {
      if (!state.overlays || (state.cameraView && camObj.id === o.id)) continue;
      drawCameraObject(ctx, o, proj, camObj.id === o.id);
    } else if (o.kind === 'light') {
      drawLightObject(ctx, o, proj, w, h);
    } else if (isHumanoidRig(o)) {
      drawMannequinObject(ctx, o, proj, lightColor, lightInt);
    } else {
      drawPropObject(ctx, o, proj);
    }
  }

  // Blender 风格半透明 3D 虚影模型预览（拖拽资产进入视口时替代遮挡视野的整张卡片）
  if (dropPreview?.kind === 'model' && dropPreview.pos && dropPreview.asset) {
    drawGhostModelPreview(ctx, dropPreview.asset, dropPreview.pos, proj);
  }

  // 相机视图取景框（3:2 画幅 + 三分线）
  if (state.cameraView) {
    const fw = Math.min(w - 48, (h - 48) * 1.5);
    const fh = fw / 1.5;
    const fx = (w - fw) / 2, fy = (h - fh) / 2;
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.48)';
    ctx.fillRect(0, 0, w, fy);
    ctx.fillRect(0, fy + fh, w, h - fy - fh);
    ctx.fillRect(0, fy, fx, fh);
    ctx.fillRect(fx + fw, fy, w - fx - fw, fh);
    ctx.strokeStyle = 'rgba(255,255,255,0.78)';
    ctx.lineWidth = 1;
    ctx.strokeRect(fx, fy, fw, fh);
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    for (let i = 1; i <= 2; i++) {
      ctx.beginPath(); ctx.moveTo(fx + (fw * i) / 3, fy); ctx.lineTo(fx + (fw * i) / 3, fy + fh); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(fx, fy + (fh * i) / 3); ctx.lineTo(fx + fw, fy + (fh * i) / 3); ctx.stroke();
    }
    ctx.fillStyle = '#ededee';
    ctx.font = '11px -apple-system, sans-serif';
    ctx.fillText(`${camObj.name} · ${Math.round(focal)}mm · f/${evalAt(`${camObj.id}:camera.f_stop`)}`, fx + 6, fy - 7);
    ctx.restore();
  }

  // 右上角可点击坐标轴 Gizmo（对齐旧 Viewport.tsx AxisGizmo 位置与交互）
  gizmoHeads = [];
  if (state.overlays) {
    const gx = w - 46, gy = 46;
    const rad = 26;
    const defs = [
      { dir: [1, 0, 0], c: '#e06c75', l: 'X', view: 'right' },
      { dir: [0, 1, 0], c: '#7ec67b', l: 'Y', view: 'top' },
      { dir: [0, 0, 1], c: '#61afef', l: 'Z', view: 'front' },
      { dir: [-1, 0, 0], c: 'rgba(224,108,117,0.45)', l: '', view: 'left' },
      { dir: [0, 0, -1], c: 'rgba(97,175,239,0.45)', l: '', view: 'back' },
    ];
    const items = defs.map((d) => {
      const vx = d.dir[0] * right[0] + d.dir[1] * right[1] + d.dir[2] * right[2];
      const vy = d.dir[0] * up[0] + d.dir[1] * up[1] + d.dir[2] * up[2];
      const vz = d.dir[0] * forward[0] + d.dir[1] * forward[1] + d.dir[2] * forward[2];
      return { ...d, x: gx + vx * rad, y: gy - vy * rad, depth: -vz };
    }).sort((a, b) => a.depth - b.depth);

    ctx.save();
    ctx.fillStyle = 'rgba(16,16,18,0.42)';
    ctx.beginPath(); ctx.arc(gx, gy, rad + 10, 0, Math.PI * 2); ctx.fill();
    items.forEach((ax) => {
      if (ax.l) {
        ctx.strokeStyle = ax.c; ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.moveTo(gx, gy); ctx.lineTo(ax.x, ax.y); ctx.stroke();
      }
      ctx.fillStyle = ax.c;
      ctx.beginPath(); ctx.arc(ax.x, ax.y, ax.l ? 7 : 4.5, 0, Math.PI * 2); ctx.fill();
      if (ax.l) {
        ctx.fillStyle = '#0b0b0c'; ctx.font = 'bold 9px monospace';
        ctx.fillText(ax.l, ax.x - 3, ax.y + 3);
      }
      gizmoHeads.push(ax);
    });
    ctx.restore();
  }

  ctx.restore();

  // 更新视口左上 HUD
  const hud = document.getElementById('vp-hud');
  const shot = activeShotAt();
  const modalChip = modalTransform
    ? `<span class="vp-chip is-agent"><strong>${modalTransform.kind === 'grab' ? '移动' : modalTransform.kind === 'rotate' ? '旋转' : '缩放'}</strong>${modalTransform.axis ? ` · 锁定 ${modalTransform.axis.toUpperCase()} 轴` : ''} · 左键确认 · 右键/Esc 取消</span>`
    : '';
  hud.innerHTML = `
    <span class="vp-chip ${state.mode === 'pose' ? 'is-pose' : ''}">
      <strong>${state.cameraView ? `相机视图 · ${camObj.name}` : '透视视图'}</strong>
      · 第 ${state.frame} 帧${shot ? `（${shot.name}）` : ' · 自由帧'}
    </span>
    ${state.compareBefore ? '<span class="vp-chip is-agent"><strong>改前画面对比中</strong> · 同机位同帧只读预览（点助手卡片「对比改前」切回）</span>' : ''}
    ${modalChip}
    ${state.mode === 'pose' ? '<span class="vp-chip is-pose">姿态模式：左键选骨骼 · 拖手腕圆点体验 IK · 中键环绕视角 · 右键姿态菜单</span>' : ''}
    ${state.mode === 'face' ? `<span class="vp-chip">面编辑：左键单击/框选面片（已选 ${state.selectedFaces.size} 面）· 左侧材质面板指定槽位</span>` : ''}
  `;
}

function drawCameraObject(ctx, o, proj, isCurrentCam) {
  const p = evalAt(`${o.id}:transform.pos`);
  const c = proj(p[0], p[1], p[2]);
  if (c.behind) return;
  const sel = state.selectedObjIds.has(o.id);
  const act = state.activeObjId === o.id;
  const isPoseBad = dropPreview?.kind === 'pose' && !dropPreview.ok && dropPreview.targetObjId === o.id;
  const col = isPoseBad ? '#e56565' : act ? '#e2a453' : sel ? '#f4f4f5' : isCurrentCam ? '#8fc4ff' : '#8d92a0';
  const sz = Math.max(10, 0.22 * c.s);
  ctx.save();
  ctx.strokeStyle = col;
  ctx.lineWidth = isPoseBad ? 2 : act ? 1.8 : 1.2;
  ctx.strokeRect(c.x - sz * 0.7, c.y - sz * 0.48, sz * 1.4, sz * 0.96);
  ctx.beginPath();
  ctx.moveTo(c.x - sz * 0.7, c.y - sz * 0.48);
  ctx.lineTo(c.x - sz * 1.15, c.y - sz * 0.78);
  ctx.lineTo(c.x - sz * 1.15, c.y + sz * 0.78);
  ctx.lineTo(c.x - sz * 0.7, c.y + sz * 0.48);
  ctx.stroke();
  if (isPoseBad) {
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(c.x - sz * 1.25, c.y - sz * 0.9, sz * 2.2, sz * 1.8);
    ctx.setLineDash([]);
  }
  ctx.fillStyle = col;
  ctx.font = '10px -apple-system, sans-serif';
  ctx.fillText(o.name, c.x - sz * 0.7, c.y - sz * 0.65);
  ctx.restore();
  objScreenHits.push({ id: o.id, minX: c.x - sz * 1.2, minY: c.y - sz * 0.85, maxX: c.x + sz * 0.9, maxY: c.y + sz * 0.85, z: c.z });
}

function drawLightObject(ctx, o, proj, w, h) {
  const rp = evalAt(`${o.id}:transform.pos`);
  const pLight = proj(rp[0], rp[1], rp[2]);
  const pTarget = proj(0, 1.25, 0);
  const lightInt = evalAt(`${o.id}:light.intensity`) ?? 420;
  const lightColor = evalAt(`${o.id}:light.color`) || '#ffbe78';
  if (state.shading === 'rendered') {
    const alpha = Math.min(0.42, (lightInt / 1600) * 0.38);
    const lg = ctx.createRadialGradient(pTarget.x + 18, pTarget.y - 10, 8, pTarget.x + 12, pTarget.y, 170);
    lg.addColorStop(0, hexAlpha(lightColor, alpha));
    lg.addColorStop(1, hexAlpha(lightColor, 0));
    ctx.fillStyle = lg;
    ctx.fillRect(0, 0, w, h);
  }
  if (state.overlays && !pLight.behind) {
    const sel = state.selectedObjIds.has(o.id);
    const act = state.activeObjId === o.id;
    const isPoseBad = dropPreview?.kind === 'pose' && !dropPreview.ok && dropPreview.targetObjId === o.id;
    ctx.save();
    ctx.strokeStyle = isPoseBad ? '#e56565' : act ? '#e2a453' : sel ? '#f4f4f5' : hexAlpha(lightColor, 0.7);
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = isPoseBad ? 2 : act ? 1.6 : 1;
    ctx.beginPath(); ctx.moveTo(pLight.x, pLight.y); ctx.lineTo(pTarget.x, pTarget.y); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = lightColor;
    ctx.beginPath(); ctx.arc(pLight.x, pLight.y, act ? 8.5 : 7, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = isPoseBad ? '#e56565' : act ? '#f4f4f5' : '#0b0b0c'; ctx.lineWidth = isPoseBad ? 2.2 : 1.6; ctx.stroke();
    if (isPoseBad) {
      ctx.setLineDash([3, 3]);
      ctx.strokeRect(pLight.x - 15, pLight.y - 15, 30, 30);
      ctx.setLineDash([]);
    }
    ctx.fillStyle = isPoseBad ? '#f4a3a3' : act ? '#e2a453' : '#a1a1a7';
    ctx.font = '10px -apple-system, sans-serif';
    ctx.fillText(o.name, pLight.x + 10, pLight.y + 3);
    ctx.restore();
    objScreenHits.push({ id: o.id, minX: pLight.x - 14, minY: pLight.y - 14, maxX: pLight.x + 14, maxY: pLight.y + 14, z: pLight.z });
  }
}

function drawGhostModelPreview(ctx, asset, pos, proj) {
  const [gx, gy, gz] = pos;
  const gp = proj(gx, gy + 0.01, gz);
  if (gp.behind) return;

  // 1. 地面接触对齐环 + 细十字准星（一眼看清落脚点坐标）
  const rX = Math.max(16, 0.38 * gp.s);
  const rY = Math.max(7, 0.14 * gp.s);
  ctx.save();
  ctx.strokeStyle = 'rgba(226, 164, 83, 0.85)';
  ctx.fillStyle = 'rgba(226, 164, 83, 0.12)';
  ctx.lineWidth = 1.4;
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  ctx.ellipse(gp.x, gp.y, rX, rY, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.setLineDash([]);
  // 地面十字
  const xL = proj(gx - 0.55, 0.01, gz), xR = proj(gx + 0.55, 0.01, gz);
  const zB = proj(gx, 0.01, gz - 0.55), zF = proj(gx, 0.01, gz + 0.55);
  ctx.strokeStyle = 'rgba(226, 164, 83, 0.45)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(xL.x, xL.y); ctx.lineTo(xR.x, xR.y);
  ctx.moveTo(zB.x, zB.y); ctx.lineTo(zF.x, zF.y);
  ctx.stroke();
  ctx.restore();

  // 2. 按真实比例绘制半透明虚化 3D 模型轮廓（与放入后的形态完全一致）
  const rigged = asset.cat === 'mannequin';
  const ghostObj = {
    id: '__ghost_preview__',
    name: asset.name,
    kind: 'model_instance',
    shape: asset.shape || 'cube',
    rigged,
    visible: true,
    locked: false,
    pos: [gx, gy, gz],
    rot: [0, 0, 0],
    scale: [1, 1, 1],
    ...(rigged ? { pose: defaultPose() } : {}),
    materials: [
      { slot: '主材质', preset: 'Ghost', color: asset.color || '#d8b7a2', rough: 0.5, metal: 0.0 },
      { slot: '次材质', preset: 'Ghost', color: asset.color || '#d8b7a2', rough: 0.5, metal: 0.0 },
    ],
  };

  ctx.save();
  ctx.globalAlpha = 0.46;
  if (rigged) {
    drawMannequinObject(ctx, ghostObj, proj, '#e2a453', 700, true);
  } else {
    drawPropObject(ctx, ghostObj, proj, true);
  }
  ctx.restore();

  // 3. 脚下极简坐标标注（不挡模型本体）
  ctx.save();
  ctx.fillStyle = 'rgba(226, 164, 83, 0.92)';
  ctx.font = '10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.fillText(`${asset.name} (${gx.toFixed(1)}, ${gz.toFixed(1)})`, gp.x, gp.y + rY + 13);
  ctx.restore();
}

function drawPropObject(ctx, o, proj, isGhost = false) {
  const lp = isGhost ? o.pos : evalAt(`${o.id}:transform.pos`);
  const lr = isGhost ? o.rot : evalAt(`${o.id}:transform.rot`);
  const ls = isGhost ? o.scale : evalAt(`${o.id}:transform.scale`);
  const sy = ls[1] || 1, sx = (ls[0] + ls[2]) * 0.5 || 1;
  const pBase = proj(lp[0], lp[1], lp[2]);
  const hUnit = o.shape === 'umbrella' ? 1.55 : o.shape === 'lantern' ? 1.25 : o.shape === 'katana' ? 1.15 : o.shape === 'fox' ? 0.72 : 0.9;
  const pTop = proj(lp[0], lp[1] + hUnit * sy, lp[2]);
  if (pBase.behind && pTop.behind) return;
  const bw = Math.max(12, 0.24 * sx * pBase.s);
  const isDropHit = !isGhost && dropPreview?.kind === 'material' && dropPreview.targetObjId === o.id;
  const isPoseBad = !isGhost && dropPreview?.kind === 'pose' && !dropPreview.ok && dropPreview.targetObjId === o.id;
  const previewMatCol = isDropHit && dropPreview.asset?.color ? dropPreview.asset.color : null;
  const col = previewMatCol || (state.shading === 'clay' ? '#8c8d94' : (o.materials?.[0]?.color || '#7c828f'));
  const col2 = state.shading === 'clay' ? '#b8b9c0' : (o.materials?.[1]?.color || '#d6b46c');
  const sel = !isGhost && state.selectedObjIds.has(o.id);
  const act = !isGhost && state.activeObjId === o.id;

  ctx.save();
  // 地面投影
  if (!isGhost && state.shading !== 'wire') {
    ctx.fillStyle = 'rgba(0,0,0,0.36)';
    ctx.beginPath(); ctx.ellipse(pBase.x, pBase.y, bw * 1.15, bw * 0.4, 0, 0, Math.PI * 2); ctx.fill();
  }

  let minX = pBase.x - bw * 1.3, maxX = pBase.x + bw * 1.3, minY = pTop.y - bw * 0.3, maxY = pBase.y + 4;

  if (o.shape === 'lantern') {
    const pillar = { x: pBase.x - bw * 0.6, y: pTop.y + bw * 1.1, w: bw * 1.2, h: Math.max(8, pBase.y - pTop.y - bw * 1.1) };
    const lamp = { x: pBase.x - bw * 0.85, y: pTop.y + bw * 0.35, w: bw * 1.7, h: bw * 0.8 };
    const roof = { x: pTop.x - bw * 1.4, y: pTop.y - bw * 0.2, w: bw * 2.8, h: bw * 0.62 };
    if (state.shading === 'wire') {
      ctx.strokeStyle = act ? '#e2a453' : '#8d92a0';
      ctx.strokeRect(pillar.x, pillar.y, pillar.w, pillar.h);
      ctx.strokeRect(lamp.x, lamp.y, lamp.w, lamp.h);
      ctx.strokeRect(roof.x, roof.y, roof.w, roof.h);
    } else {
      ctx.fillStyle = col; ctx.fillRect(pillar.x, pillar.y, pillar.w, pillar.h);
      ctx.fillStyle = col2; ctx.fillRect(lamp.x, lamp.y, lamp.w, lamp.h);
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.moveTo(pTop.x, pTop.y - bw * 0.2);
      ctx.lineTo(pTop.x + bw * 1.4, pTop.y + bw * 0.42);
      ctx.lineTo(pTop.x - bw * 1.4, pTop.y + bw * 0.42);
      ctx.closePath(); ctx.fill();
    }
    if (state.mode === 'face' && act) {
      const patches = [pillar, lamp, roof];
      patches.forEach((pt, idx) => {
        faceScreenHits.push({ idx, minX: pt.x, minY: pt.y, maxX: pt.x + pt.w, maxY: pt.y + pt.h });
        if (state.selectedFaces.has(idx)) {
          ctx.fillStyle = 'rgba(110,168,254,0.38)';
          ctx.strokeStyle = '#6ea8fe';
          ctx.lineWidth = 1.6;
          ctx.fillRect(pt.x, pt.y, pt.w, pt.h);
          ctx.strokeRect(pt.x, pt.y, pt.w, pt.h);
        }
      });
    }
    minX = pBase.x - bw * 1.45; maxX = pBase.x + bw * 1.45;
  } else if (o.shape === 'umbrella') {
    const mid = proj(lp[0], lp[1] + 1.12 * sy, lp[2]);
    ctx.strokeStyle = '#4a3d38'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(pBase.x, pBase.y); ctx.lineTo(pTop.x, pTop.y); ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(pTop.x, pTop.y);
    ctx.lineTo(mid.x + bw * 2.1, mid.y);
    ctx.lineTo(mid.x - bw * 2.1, mid.y);
    ctx.closePath();
    if (state.shading === 'wire') { ctx.strokeStyle = act ? '#e2a453' : '#9095a3'; ctx.lineWidth = 1.3; ctx.stroke(); }
    else { ctx.fillStyle = col; ctx.fill(); }
    minX = mid.x - bw * 2.1; maxX = mid.x + bw * 2.1;
  } else if (o.shape === 'katana') {
    const tip = proj(lp[0] + Math.cos((lr[1] || 0) * Math.PI / 180) * 0.45 * sx, lp[1] + 1.05 * sy, lp[2]);
    ctx.strokeStyle = state.shading === 'wire' ? '#e2a453' : col;
    ctx.lineWidth = 4;
    ctx.beginPath(); ctx.moveTo(pBase.x - bw * 0.4, pBase.y); ctx.lineTo(tip.x, tip.y); ctx.stroke();
    ctx.strokeStyle = '#c49d56'; ctx.lineWidth = 5;
    ctx.beginPath(); ctx.moveTo(pBase.x - bw * 0.7, pBase.y - 6); ctx.lineTo(pBase.x - bw * 0.1, pBase.y - 6); ctx.stroke();
    minX = Math.min(pBase.x, tip.x) - 14; maxX = Math.max(pBase.x, tip.x) + 14;
  } else if (o.shape === 'bonsai') {
    const potH = bw * 0.65;
    ctx.fillStyle = state.shading === 'wire' ? 'transparent' : '#3a3c42';
    ctx.strokeStyle = act ? '#e2a453' : '#7b808c';
    ctx.fillRect(pBase.x - bw, pBase.y - potH, bw * 2, potH);
    if (state.shading === 'wire') ctx.strokeRect(pBase.x - bw, pBase.y - potH, bw * 2, potH);
    ctx.strokeStyle = '#5c4638'; ctx.lineWidth = 3.5;
    ctx.beginPath(); ctx.moveTo(pBase.x, pBase.y - potH); ctx.lineTo(pTop.x + bw * 0.2, pTop.y + bw * 0.5); ctx.stroke();
    ctx.fillStyle = state.shading === 'wire' ? 'transparent' : col;
    ctx.beginPath(); ctx.arc(pTop.x, pTop.y + bw * 0.25, bw * 1.2, 0, Math.PI * 2);
    if (state.shading === 'wire') ctx.stroke(); else ctx.fill();
  } else if (o.shape === 'fox') {
    // 庭院坐姿白狐轮廓（四足骨架示例物件，可直观测试「骨骼不适配」提示）
    const pHead = proj(lp[0] - 0.14 * sx, lp[1] + 0.56 * sy, lp[2] + 0.06 * sx);
    const pBody = proj(lp[0] + 0.04 * sx, lp[1] + 0.28 * sy, lp[2]);
    const pTail = proj(lp[0] + 0.36 * sx, lp[1] + 0.34 * sy, lp[2] - 0.08 * sx);
    const bodyRx = bw * 1.08, bodyRy = bw * 0.78;
    const headR = bw * 0.56;
    if (state.shading === 'wire') {
      ctx.strokeStyle = act ? '#e2a453' : '#9aa0ae';
      ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.ellipse(pBody.x, pBody.y, bodyRx, bodyRy, -0.22, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.arc(pHead.x, pHead.y, headR, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.ellipse(pTail.x, pTail.y, bw * 0.85, bw * 0.36, -0.5, 0, Math.PI * 2); ctx.stroke();
    } else {
      // 翘起的绒尾
      ctx.fillStyle = col;
      ctx.beginPath(); ctx.ellipse(pTail.x, pTail.y, bw * 0.85, bw * 0.36, -0.5, 0, Math.PI * 2); ctx.fill();
      // 坐姿躯干
      ctx.beginPath(); ctx.ellipse(pBody.x, pBody.y, bodyRx, bodyRy, -0.22, 0, Math.PI * 2); ctx.fill();
      // 尖耳与头部
      ctx.fillStyle = col2;
      ctx.beginPath();
      ctx.moveTo(pHead.x - headR * 0.65, pHead.y - headR * 0.4);
      ctx.lineTo(pHead.x - headR * 0.82, pHead.y - headR * 1.65);
      ctx.lineTo(pHead.x - headR * 0.1, pHead.y - headR * 0.85);
      ctx.closePath(); ctx.fill();
      ctx.beginPath();
      ctx.moveTo(pHead.x + headR * 0.15, pHead.y - headR * 0.85);
      ctx.lineTo(pHead.x + headR * 0.72, pHead.y - headR * 1.6);
      ctx.lineTo(pHead.x + headR * 0.75, pHead.y - headR * 0.35);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = col;
      ctx.beginPath(); ctx.arc(pHead.x, pHead.y, headR, 0, Math.PI * 2); ctx.fill();
    }
    minX = Math.min(pHead.x - headR, pBody.x - bodyRx) - 4;
    maxX = Math.max(pTail.x + bw * 0.85, pBody.x + bodyRx) + 4;
    minY = pHead.y - headR * 1.7;
    maxY = pBase.y + 4;
  } else if (o.shape === 'sphere') {
    const r = bw * 1.15;
    const cy = (pBase.y + pTop.y) * 0.5;
    ctx.beginPath(); ctx.arc(pBase.x, cy, r, 0, Math.PI * 2);
    if (state.shading === 'wire') { ctx.strokeStyle = act ? '#e2a453' : '#9095a3'; ctx.lineWidth = 1.4; ctx.stroke(); }
    else { ctx.fillStyle = col; ctx.fill(); }
    minY = cy - r; maxY = cy + r;
  } else {
    // 立方体 / 圆柱体（按旋转 Y 投影前后顶底）
    const r = 0.36 * sx, ht = hUnit * sy;
    const corners = [[-r, -r], [r, -r], [r, r], [-r, r]].map(([cx, cz]) => rotateY(cx, cz, lr[1]));
    const bot = corners.map(([cx, cz]) => proj(lp[0] + cx, lp[1], lp[2] + cz));
    const top = corners.map(([cx, cz]) => proj(lp[0] + cx, lp[1] + ht, lp[2] + cz));
    const xs = [...bot, ...top].map((pt) => pt.x);
    const ys = [...bot, ...top].map((pt) => pt.y);
    minX = Math.min(...xs); maxX = Math.max(...xs); minY = Math.min(...ys); maxY = Math.max(...ys);
    if (state.shading !== 'wire') {
      ctx.fillStyle = col;
      ctx.fillRect(minX, minY, maxX - minX, maxY - minY);
    }
    ctx.strokeStyle = state.shading === 'wire' ? (act ? '#e2a453' : '#8d92a0') : 'rgba(255,255,255,0.16)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    for (let i = 0; i < 4; i++) {
      const n = (i + 1) % 4;
      ctx.moveTo(bot[i].x, bot[i].y); ctx.lineTo(bot[n].x, bot[n].y);
      ctx.moveTo(top[i].x, top[i].y); ctx.lineTo(top[n].x, top[n].y);
      ctx.moveTo(bot[i].x, bot[i].y); ctx.lineTo(top[i].x, top[i].y);
    }
    ctx.stroke();
  }

  if (isGhost) {
    ctx.strokeStyle = 'rgba(226,164,83,0.9)';
    ctx.lineWidth = 1.4;
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(minX - 2, minY - 2, maxX - minX + 4, maxY - minY + 4);
  } else if (isPoseBad) {
    ctx.strokeStyle = '#e56565';
    ctx.lineWidth = 2.2;
    ctx.setLineDash([5, 3]);
    ctx.strokeRect(minX - 4, minY - 4, maxX - minX + 8, maxY - minY + 8);
  } else if (isDropHit || ((sel || act) && state.mode === 'object' && state.overlays)) {
    ctx.strokeStyle = isDropHit ? '#e2a453' : act ? '#e2a453' : 'rgba(244,244,245,0.6)';
    ctx.lineWidth = isDropHit ? 2.2 : act ? 1.6 : 1.1;
    ctx.setLineDash(isDropHit || act ? [] : [4, 4]);
    ctx.strokeRect(minX - 3, minY - 3, maxX - minX + 6, maxY - minY + 6);
  }
  ctx.restore();

  if (!isGhost) {
    objScreenHits.push({ id: o.id, minX: minX - 4, minY: minY - 4, maxX: maxX + 4, maxY: maxY + 4, z: pBase.z });
  }
}

function resolvePresetPoseMap(preset, mirror = false) {
  const out = {};
  Object.entries(preset.pose).forEach(([k, val]) => {
    let targetKey = k;
    let outVal = [...val];
    if (mirror) {
      if (k === 'leftUpperArm') { targetKey = 'rightUpperArm'; outVal = [val[0], -val[1], -val[2]]; }
      else if (k === 'rightUpperArm') { targetKey = 'leftUpperArm'; outVal = [val[0], -val[1], -val[2]]; }
      else if (k === 'leftLowerArm') { targetKey = 'rightLowerArm'; outVal = [val[0], -val[1], -val[2]]; }
      else if (k === 'rightLowerArm') { targetKey = 'leftLowerArm'; outVal = [val[0], -val[1], -val[2]]; }
      else if (k === 'head' || k === 'spine') { outVal = [val[0], -val[1], -val[2]]; }
    }
    out[targetKey] = outVal;
  });
  return out;
}

function drawMannequinObject(ctx, o, proj, lightColor, lightInt, isGhost = false) {
  const hp = isGhost ? o.pos : evalAt(`${o.id}:transform.pos`);
  const hr = isGhost ? o.rot : evalAt(`${o.id}:transform.rot`);
  const hs = isGhost ? o.scale : evalAt(`${o.id}:transform.scale`);
  const sc = (hs[0] + hs[1] + hs[2]) / 3 || 1;
  const isPosePreview = !isGhost && dropPreview?.kind === 'pose' && dropPreview.ok && dropPreview.targetObjId === o.id;
  const isPoseBad = !isGhost && dropPreview?.kind === 'pose' && !dropPreview.ok && dropPreview.targetObjId === o.id;
  const previewPose = isPosePreview ? resolvePresetPoseMap(dropPreview.preset, dropPreview.mirror) : null;
  const poseVal = (k, fallback) => (isGhost ? fallback : (previewPose?.[k] ?? evalAt(`${o.id}:pose.${k}`) ?? fallback));
  const hipsOff = poseVal('hipsPos', [0, 0, 0]);
  const spineRot = poseVal('spine', [0, 0, 0]);
  const headRot = poseVal('head', [0, 0, 0]);
  const lua = poseVal('leftUpperArm', [0, 0, -14]);
  const lla = poseVal('leftLowerArm', [0, 0, -8]);
  const rua = poseVal('rightUpperArm', [0, 0, 14]);
  const rla = poseVal('rightLowerArm', [0, 0, 8]);

  const deg = Math.PI / 180;
  const toWorld = (lx, ly, lz) => {
    const [rx, rz] = rotateY(lx * sc, lz * sc, hr[1]);
    return [hp[0] + hipsOff[0] + rx, hp[1] + hipsOff[1] + ly * sc, hp[2] + hipsOff[2] + rz];
  };

  const spineTilt = (spineRot[2] || 0) * deg * 0.4;
  const hipsL = [0, 0.94, 0];
  const chestL = [Math.sin(spineTilt) * 0.44, 0.94 + Math.cos(spineTilt) * 0.44, 0];
  const neckL = [chestL[0], chestL[1] + 0.11, 0];
  const headL = [neckL[0] + Math.sin((headRot[2] || 0) * deg) * 0.16, neckL[1] + 0.17, Math.sin((headRot[1] || 0) * deg) * 0.06];

  const lShL = [chestL[0] + 0.2, chestL[1] - 0.04, 0];
  const luaAng = (lua[2] || 0) * deg;
  const lElbL = [lShL[0] + Math.cos(luaAng - Math.PI / 2) * 0.3, lShL[1] + Math.sin(luaAng - Math.PI / 2) * 0.3, Math.sin((lua[0] || 0) * deg) * 0.14];
  const llaAng = luaAng + (lla[2] || 0) * deg;
  const lWriL = [lElbL[0] + Math.cos(llaAng - Math.PI / 2) * 0.28, lElbL[1] + Math.sin(llaAng - Math.PI / 2) * 0.28, lElbL[2] + 0.06];

  const rShL = [chestL[0] - 0.2, chestL[1] - 0.04, 0];
  const ruaAng = (rua[2] || 0) * deg;
  const rElbL = [rShL[0] - Math.cos(-ruaAng - Math.PI / 2) * 0.3, rShL[1] + Math.sin(-ruaAng - Math.PI / 2) * 0.3, 0];
  const rlaAng = ruaAng + (rla[2] || 0) * deg;
  const rWriL = [rElbL[0] - Math.cos(-rlaAng - Math.PI / 2) * 0.28, rElbL[1] + Math.sin(-rlaAng - Math.PI / 2) * 0.28, 0];

  const lHipL = [0.11, 0.9, 0], lKneeL = [0.13, 0.46, 0.04], lFootL = [0.15, 0.02, 0];
  const rHipL = [-0.11, 0.9, 0], rKneeL = [-0.13, 0.46, 0.03], rFootL = [-0.15, 0.02, 0];

  const P = {
    hips: proj(...toWorld(...hipsL)), chest: proj(...toWorld(...chestL)), neck: proj(...toWorld(...neckL)), head: proj(...toWorld(...headL)),
    lSh: proj(...toWorld(...lShL)), lElb: proj(...toWorld(...lElbL)), lWri: proj(...toWorld(...lWriL)),
    rSh: proj(...toWorld(...rShL)), rElb: proj(...toWorld(...rElbL)), rWri: proj(...toWorld(...rWriL)),
    lHip: proj(...toWorld(...lHipL)), lKnee: proj(...toWorld(...lKneeL)), lFoot: proj(...toWorld(...lFootL)),
    rHip: proj(...toWorld(...rHipL)), rKnee: proj(...toWorld(...rKneeL)), rFoot: proj(...toWorld(...rFootL)),
  };
  if (P.hips.behind) return;

  const isDropHit = !isGhost && dropPreview?.kind === 'material' && dropPreview.targetObjId === o.id;
  const previewMatCol = isDropHit && dropPreview.asset?.color ? dropPreview.asset.color : null;
  const mat0 = o.materials?.[0];
  const mat0Alpha = mat0?.params ? Math.max(0.18, Math.min(1, (mat0.params.opacity ?? 1) * (1 - (mat0.params.transmission ?? 0) * 0.65))) : 1;
  const mat0EmitCol = mat0?.presetId === 'emissive@1' ? mat0.color : (mat0?.params?.emissive && mat0.params.emissive.toLowerCase() !== '#000000' && (mat0.params.emissive_intensity ?? 0) > 0 ? mat0.params.emissive : null);
  const clothCol = previewMatCol || (state.shading === 'clay' ? '#a6a7ae' : (mat0?.color || '#a83c40'));
  const skinCol = state.shading === 'clay' ? '#b8b9c2' : (o.materials?.[1]?.color || '#ddbda8');
  const rimGlow = isGhost || state.shading === 'rendered' ? (mat0EmitCol || lightColor) : null;
  const sel = !isGhost && state.selectedObjIds.has(o.id);
  const act = !isGhost && state.activeObjId === o.id;
  const agentPulse = !isGhost && state.agentHits.has(o.id);

  const drawLimb = (a, b, r, color) => {
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(4, r * sc * a.s);
    if (state.shading === 'wire') {
      ctx.strokeStyle = act ? '#e2a453' : '#9095a3';
      ctx.lineWidth = 1.4;
    } else {
      ctx.strokeStyle = color;
    }
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    if (rimGlow && state.shading === 'rendered') {
      ctx.strokeStyle = hexAlpha(rimGlow, Math.min(0.65, lightInt / 1500));
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(a.x + 2, a.y); ctx.lineTo(b.x + 2, b.y); ctx.stroke();
    }
    ctx.restore();
  };

  if (!isGhost && state.shading !== 'wire') {
    const sh = proj(hp[0] + hipsOff[0], 0.01, hp[2] + hipsOff[2]);
    ctx.fillStyle = 'rgba(0,0,0,0.42)';
    ctx.beginPath(); ctx.ellipse(sh.x, sh.y, 0.34 * sc * sh.s, 0.12 * sc * sh.s, 0, 0, Math.PI * 2); ctx.fill();
  }

  drawLimb(P.lHip, P.lKnee, 0.11, clothCol);
  drawLimb(P.lKnee, P.lFoot, 0.09, '#2b2c32');
  drawLimb(P.rHip, P.rKnee, 0.11, clothCol);
  drawLimb(P.rKnee, P.rFoot, 0.09, '#2b2c32');

  ctx.save();
  if (!isGhost && state.shading !== 'wire' && mat0Alpha < 0.99) ctx.globalAlpha = mat0Alpha;
  ctx.beginPath();
  ctx.moveTo(P.rSh.x, P.rSh.y);
  ctx.lineTo(P.lSh.x, P.lSh.y);
  ctx.lineTo(P.lHip.x + 4, P.lHip.y + 8);
  ctx.lineTo(P.rHip.x - 4, P.rHip.y + 8);
  ctx.closePath();
  if (state.shading === 'wire') {
    ctx.strokeStyle = act ? '#e2a453' : '#9095a3'; ctx.lineWidth = 1.4; ctx.stroke();
  } else {
    ctx.fillStyle = clothCol; ctx.fill();
    if (mat0EmitCol && state.shading === 'rendered') {
      ctx.shadowColor = mat0EmitCol;
      ctx.shadowBlur = Math.min(28, 6 + (mat0?.params?.emissive_intensity ?? mat0?.params?.strength ?? 1) * 2.5);
      ctx.strokeStyle = mat0EmitCol;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.shadowBlur = 0;
    } else if (rimGlow) {
      ctx.strokeStyle = hexAlpha(rimGlow, Math.min(0.75, lightInt / 1200)); ctx.lineWidth = 2.2; ctx.stroke();
    }
  }
  ctx.restore();

  drawLimb(P.lSh, P.lElb, 0.085, clothCol);
  drawLimb(P.lElb, P.lWri, 0.07, skinCol);
  drawLimb(P.rSh, P.rElb, 0.085, clothCol);
  drawLimb(P.rElb, P.rWri, 0.07, skinCol);

  const headR = Math.max(9, 0.13 * sc * P.head.s);
  ctx.save();
  ctx.beginPath(); ctx.arc(P.head.x, P.head.y, headR, 0, Math.PI * 2);
  if (state.shading === 'wire') { ctx.strokeStyle = act ? '#e2a453' : '#9095a3'; ctx.lineWidth = 1.4; ctx.stroke(); }
  else {
    ctx.fillStyle = skinCol; ctx.fill();
    if (rimGlow) { ctx.strokeStyle = hexAlpha(rimGlow, Math.min(0.8, lightInt / 1200)); ctx.lineWidth = 2; ctx.stroke(); }
  }
  ctx.restore();

  const xs = [P.rWri.x, P.rSh.x, P.rFoot.x, P.lWri.x, P.lSh.x, P.lFoot.x, P.head.x - headR, P.head.x + headR];
  const ys = [P.head.y - headR, P.lWri.y, P.rWri.y, P.lFoot.y, P.rFoot.y];
  const minX = Math.min(...xs) - 10, maxX = Math.max(...xs) + 10;
  const minY = Math.min(...ys) - 8, maxY = Math.max(...ys) + 8;

  if (isGhost) {
    ctx.save();
    ctx.strokeStyle = 'rgba(226,164,83,0.9)';
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1.4;
    ctx.strokeRect(minX, minY, maxX - minX, maxY - minY);
    ctx.restore();
    return;
  }

  if (isPoseBad) {
    ctx.save();
    ctx.strokeStyle = '#e56565';
    ctx.setLineDash([5, 3]);
    ctx.lineWidth = 2.2;
    ctx.strokeRect(minX, minY, maxX - minX, maxY - minY);
    ctx.restore();
  } else if (isPosePreview || isDropHit || agentPulse || ((sel || act) && state.mode === 'object' && state.overlays)) {
    ctx.save();
    ctx.strokeStyle = isPosePreview || isDropHit || agentPulse ? '#e2a453' : act ? '#e2a453' : 'rgba(244,244,245,0.55)';
    ctx.setLineDash(isPosePreview || isDropHit || agentPulse || act ? [] : [4, 4]);
    ctx.lineWidth = isPosePreview || isDropHit || agentPulse ? 2.2 : act ? 1.5 : 1.1;
    ctx.strokeRect(minX, minY, maxX - minX, maxY - minY);
    ctx.restore();
  }

  objScreenHits.push({ id: o.id, minX, minY, maxX, maxY, z: P.hips.z });

  if (state.mode === 'pose' && act && state.overlays) {
    const bones = [
      { id: 'spine', a: P.hips, b: P.chest },
      { id: 'head', a: P.neck, b: P.head },
      { id: 'leftUpperArm', a: P.lSh, b: P.lElb },
      { id: 'leftLowerArm', a: P.lElb, b: P.lWri, ikHandle: true },
      { id: 'rightUpperArm', a: P.rSh, b: P.rElb },
      { id: 'rightLowerArm', a: P.rElb, b: P.rWri, ikHandle: true },
    ];
    bones.forEach((bn) => {
      const isAct = state.activeBone === bn.id;
      const isSel = state.selectedBones.has(bn.id);
      const ks = keyStateOf(`${o.id}:pose.${bn.id}`);
      const col = isAct ? '#5bc4ff' : isSel ? '#9fd9ff' : ks === 'key' ? '#d6b43c' : ks === 'dirty' ? '#f28c28' : 'rgba(235,235,240,0.82)';
      const dx = bn.b.x - bn.a.x, dy = bn.b.y - bn.a.y;
      const len = Math.hypot(dx, dy) || 1;
      const nx = (-dy / len) * 6, ny = (dx / len) * 6;
      const mx = bn.a.x + dx * 0.25, my = bn.a.y + dy * 0.25;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(bn.a.x, bn.a.y);
      ctx.lineTo(mx + nx, my + ny);
      ctx.lineTo(bn.b.x, bn.b.y);
      ctx.lineTo(mx - nx, my - ny);
      ctx.closePath();
      ctx.fillStyle = isAct ? 'rgba(91,196,255,0.28)' : isSel ? 'rgba(91,196,255,0.16)' : 'rgba(20,20,24,0.45)';
      ctx.fill();
      ctx.strokeStyle = col;
      ctx.lineWidth = isAct ? 2 : 1.3;
      ctx.stroke();
      if (bn.ikHandle) {
        ctx.beginPath(); ctx.arc(bn.b.x, bn.b.y, isAct ? 7 : 5.5, 0, Math.PI * 2);
        ctx.fillStyle = isAct ? '#e2a453' : '#f4f4f5';
        ctx.fill();
        ctx.strokeStyle = '#0b0b0c'; ctx.lineWidth = 1.5; ctx.stroke();
      }
      ctx.restore();
      boneScreenPts.push({ ...bn, objId: o.id, midX: (bn.a.x + bn.b.x) / 2, midY: (bn.a.y + bn.b.y) / 2 });
    });
  }
}

function hitTestObjectAt(px, py) {
  // 前景优先（z 最小）
  const hits = objScreenHits
    .filter((h) => {
      const o = getObj(h.id);
      return o && o.visible && !o.locked && px >= h.minX && px <= h.maxX && py >= h.minY && py <= h.maxY;
    })
    .sort((a, b) => a.z - b.z);
  return hits[0]?.id ?? null;
}

function hexAlpha(hex, a) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r},${g},${b},${a})`;
}

// ── 11. 底部工作台：时间线/摄影表 + 资产浏览器 + 姿态架预留 ────────────────
function renderBottom() {
  const dock = document.getElementById('bottom-dock');
  const isTimeline = state.bottomTab === 'timeline';
  dock.classList.toggle('is-minimized', state.bottomMinimized);
  dock.classList.toggle('is-compact', state.bottomMinimized && !isTimeline);
  document.querySelectorAll('.bottom-tab').forEach((t) => {
    t.setAttribute('aria-selected', String(t.dataset.btab === state.bottomTab));
  });
  document.getElementById('transport').hidden = !isTimeline;
  ['btn-dope-mode', 'btn-link-shot', 'btn-follow-cam', 'btn-bottom-more', 'btn-new-shot'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.hidden = !isTimeline;
  });

  document.getElementById('btn-autokey').setAttribute('aria-pressed', String(state.autoKey));
  const playBtn = document.getElementById('btn-play');
  playBtn.setAttribute('aria-pressed', String(state.playing));
  playBtn.innerHTML = `<span class="i">${iconSVG(state.playing ? 'pause' : 'play')}</span>`;
  document.getElementById('input-frame').value = state.frame;
  document.getElementById('input-start').value = state.startFrame;
  document.getElementById('input-end').value = state.endFrame;
  document.getElementById('btn-dope-mode').setAttribute('aria-pressed', String(state.dopeExpanded));
  document.getElementById('btn-link-shot').setAttribute('aria-pressed', String(state.linkShotKeys));
  document.getElementById('btn-follow-cam').setAttribute('aria-pressed', String(state.followCamera));

  if (state.bottomMinimized) return;

  if (state.bottomTab === 'timeline') renderDopeSheet();
  else if (state.bottomTab === 'assets') renderAssetShelf();
  else renderPoseShelf();
}

function visibleChannelGroups() {
  const q = state.channelSearch.trim().toLowerCase();
  const list = state.channels.filter((c) => {
    if (state.selectedOnly && !state.selectedObjIds.has(c.ownerId) && c.ownerId !== 'scene') return false;
    if (q && !c.label.toLowerCase().includes(q) && !c.group.toLowerCase().includes(q)) return false;
    return true;
  });
  const byGroup = new Map();
  for (const ch of list) {
    if (!byGroup.has(ch.ownerId)) byGroup.set(ch.ownerId, { ownerId: ch.ownerId, name: ch.group, channels: [] });
    byGroup.get(ch.ownerId).channels.push(ch);
  }
  return [...byGroup.values()];
}

function renderDopeSheet() {
  if (state.bottomTab !== 'timeline' || state.bottomMinimized) return;
  const body = document.getElementById('bottom-body');

  // 保留搜索框原 DOM 节点（支持中文 IME 连续输入且绝不失焦/失效）
  const existingDsSearch = body.querySelector('#ds-search');
  const preserveDsFocus = document.activeElement === existingDsSearch
    ? { start: existingDsSearch.selectionStart, end: existingDsSearch.selectionEnd }
    : null;

  // 保存滚动位置
  const prevScroll = body.querySelector('#ds-grid-scroll');
  if (prevScroll) {
    dsScroll.left = prevScroll.scrollLeft;
    dsScroll.top = prevScroll.scrollTop;
  }

  const groups = visibleChannelGroups();
  const px = state.zoom;
  const maxFrame = Math.max(state.endFrame + 40, 120);
  const trackLeft = (f) => 20 + f * px;
  const totalW = trackLeft(maxFrame) + 60;
  const frameFromX = (x) => Math.max(0, Math.min(240, Math.round((x - 20) / px)));

  const rows = [];
  if (state.dopeExpanded) {
    for (const g of groups) {
      const collapsed = state.collapsedGroups.has(g.ownerId);
      rows.push({ kind: 'group', group: g, collapsed });
      if (!collapsed) {
        for (const ch of g.channels) rows.push({ kind: 'leaf', ch });
      }
    }
  } else {
    rows.push({ kind: 'summary', channels: groups.flatMap((g) => g.channels) });
  }

  const majorStep = px >= 10 ? 10 : 20;
  const ticks = [];
  for (let f = 0; f <= maxFrame; f += 5) {
    const isMajor = f % majorStep === 0;
    ticks.push(`<span class="ds-tick ${isMajor ? '' : 'is-minor'}" style="left:${trackLeft(f)}px">${isMajor ? f : ''}</span>`);
  }

  body.innerHTML = `
    <div class="dopesheet ${state.dopeExpanded ? '' : 'is-summary'}">
      <div class="ds-channels">
        <div class="ds-ch-head">
          <div class="ds-ch-tools">
            <input class="pane-search" id="ds-search" placeholder="筛选通道 / 骨骼…" value="${escapeAttr(state.channelSearch)}" />
            <button class="toggle-chip" id="ds-selonly" aria-pressed="${state.selectedOnly}" title="仅显示当前选中物件的通道" style="height:22px;padding:0 5px">选中</button>
          </div>
          <div style="display:flex;justify-content:space-between;font-size:10.5px;color:var(--fg-3)">
            <span>通道树（自由帧）</span>
            <span style="display:inline-flex;align-items:center;gap:4px">缩放 <input id="ds-zoom" class="prop-range" type="range" min="4" max="16" step="0.5" value="${state.zoom}" style="width:46px" /></span>
          </div>
        </div>
        <div class="ds-ch-list" id="ds-ch-list">
          ${rows
            .map((r) => {
              if (r.kind === 'group') {
                const hit = state.agentHits.has(r.group.ownerId);
                return `<div class="ds-ch-row is-group ${hit ? 'is-agent-hit' : ''}" data-group="${r.group.ownerId}">
                  <span class="i" style="width:12px;height:12px">${iconSVG(r.collapsed ? 'chevron-right' : 'chevron-down')}</span>
                  <span class="ds-ch-name">${r.group.name}</span>
                  ${hit ? '<span class="agent-tag">助手</span>' : ''}
                </div>`;
              }
              if (r.kind === 'leaf') {
                const muted = state.mutedChannels.has(r.ch.id);
                const hit = state.agentHits.has(r.ch.id);
                const focused = state.focusedChannelId === r.ch.id;
                return `<div class="ds-ch-row is-leaf ${hit ? 'is-agent-hit' : ''} ${focused ? 'is-focused' : ''}" data-chrow="${r.ch.id}" style="${muted ? 'opacity:0.45' : ''}">
                  <span class="ds-ch-name" title="${r.ch.label}">${r.ch.label}</span>
                  <span class="ds-ch-act">
                    <button data-mute="${r.ch.id}" title="${muted ? '取消静音' : '静音此通道'}"><span class="i" style="width:12px;height:12px">${iconSVG(muted ? 'eye-off' : 'eye')}</span></button>
                    <button data-clear-ch="${r.ch.id}" title="清除整条动画通道"><span class="i" style="width:12px;height:12px">${iconSVG('trash')}</span></button>
                  </span>
                </div>`;
              }
              return '';
            })
            .join('')}
        </div>
      </div>

      <div class="ds-tracks" id="ds-tracks">
        <div class="ds-ruler-wrap">
          <div class="ds-ruler" id="ds-ruler">
            <div class="ds-ruler-inner" id="ds-ruler-inner" style="width:${totalW}px">
              <div class="ds-range-shade" style="left:${trackLeft(state.startFrame)}px;width:${Math.max(4, (state.endFrame - state.startFrame) * px)}px"></div>
              ${ticks.join('')}
              <span class="playhead-cap" id="ds-playhead-cap" style="left:${trackLeft(state.frame)}px">${state.frame}</span>
            </div>
          </div>
          <div class="ds-markers" id="ds-markers">
            <div class="ds-markers-inner" id="ds-markers-inner" style="width:${totalW}px">
              ${state.shots
                .map((s) => `<button class="shot-pill ${s.frame === state.frame ? 'is-current' : ''}" data-shot="${s.id}" data-shot-frame="${s.frame}" style="left:${trackLeft(s.frame)}px" title="单击跳分镜 · 拖动改帧 · 右键重命名/复制/删除">
                  <span>${s.name}</span><span class="shot-cam">${s.frame}f</span>
                </button>`)
                .join('')}
            </div>
          </div>
        </div>

        <div class="ds-grid-scroll" id="ds-grid-scroll">
          <div class="ds-grid-inner" id="ds-grid-inner" style="width:${totalW}px">
            ${state.shots.map((s) => `<span class="ds-vguide is-shot" style="left:${trackLeft(s.frame)}px"></span>`).join('')}
            ${rows
              .map((r) => {
                if (r.kind === 'summary') {
                  const frameSet = new Set();
                  r.channels.forEach((c) => c.keys.forEach((k) => frameSet.add(k.frame)));
                  return `<div class="ds-track-row is-summary-row">
                    ${[...frameSet]
                      .map((f) => `<span class="kf-node is-summary" data-sum-frame="${f}" style="left:${trackLeft(f)}px" title="第 ${f} 帧汇总关键帧（点击跳帧）"></span>`)
                      .join('')}
                  </div>`;
                }
                if (r.kind === 'group') {
                  const frameSet = new Set();
                  r.group.channels.forEach((c) => c.keys.forEach((k) => frameSet.add(k.frame)));
                  return `<div class="ds-track-row is-group">
                    ${[...frameSet]
                      .map((f) => `<span class="kf-node is-summary" data-grp-owner="${r.group.ownerId}" data-grp-frame="${f}" style="left:${trackLeft(f)}px" title="${r.group.name} · 第 ${f} 帧（点击选中该组本帧全部关键帧）"></span>`)
                      .join('')}
                  </div>`;
                }
                const ch = r.ch;
                const sorted = [...ch.keys].sort((a, b) => a.frame - b.frame);
                const spans = [];
                for (let i = 0; i < sorted.length - 1; i++) {
                  const L = sorted[i], R = sorted[i + 1];
                  const isConst = L.interp === 'constant';
                  spans.push(`<span class="ds-span ${isConst ? 'is-constant' : ''}" style="left:${trackLeft(L.frame)}px;width:${Math.max(2, (R.frame - L.frame) * px)}px"></span>`);
                }
                const ghosts = state.shots
                  .filter((s) => !sorted.some((k) => k.frame === s.frame))
                  .map((s) => `<span class="kf-ghost-shot" style="left:${trackLeft(s.frame)}px" title="${s.name}（${s.frame}f）：此通道未钉死，由前后帧插值求值"></span>`);
                const nodes = sorted.map((k) => {
                  const keyId = `${ch.id}@${k.frame}`;
                  const sel = state.selectedKeys.has(keyId);
                  const im = INTERP_META[k.interp || 'linear'];
                  return `<span class="kf-node ${im.cls} ${sel ? 'is-selected' : ''}" data-kf-id="${keyId}" data-ch="${ch.id}" data-frame="${k.frame}" style="left:${trackLeft(k.frame)}px" title="${ch.label} @ ${k.frame}f · ${im.label}（拖动挪帧 · 按 T 或右键切插值 · X 删除）"></span>`;
                });
                return `<div class="ds-track-row" data-track-ch="${ch.id}">${spans.join('')}${ghosts.join('')}${nodes.join('')}</div>`;
              })
              .join('')}
            <span class="playhead-line" id="ds-playhead-line" style="left:${trackLeft(state.frame)}px"></span>
          </div>
        </div>
      </div>
    </div>
  `;

  // 恢复滚动位置与标尺同步
  const chList = body.querySelector('#ds-ch-list');
  const gridScroll = body.querySelector('#ds-grid-scroll');
  const rulerInner = body.querySelector('#ds-ruler-inner');
  const markersInner = body.querySelector('#ds-markers-inner');
  const syncHorizontal = (sl) => {
    dsScroll.left = sl;
    const tx = `translateX(${-sl}px)`;
    if (rulerInner) rulerInner.style.transform = tx;
    if (markersInner) markersInner.style.transform = tx;
  };
  if (chList && gridScroll) {
    gridScroll.scrollLeft = dsScroll.left;
    gridScroll.scrollTop = dsScroll.top;
    chList.scrollTop = dsScroll.top;
    syncHorizontal(gridScroll.scrollLeft);
    gridScroll.addEventListener('scroll', () => {
      dsScroll.top = gridScroll.scrollTop;
      chList.scrollTop = gridScroll.scrollTop;
      syncHorizontal(gridScroll.scrollLeft);
    });
    chList.addEventListener('scroll', () => {
      dsScroll.top = chList.scrollTop;
      gridScroll.scrollTop = chList.scrollTop;
    });
    // 中键拖拽平移时间轴 + Ctrl/Cmd 滚轮缩放
    gridScroll.addEventListener('pointerdown', (e) => {
      if (e.button !== 1) return;
      e.preventDefault();
      const sx = e.clientX, sy = e.clientY;
      const sl0 = gridScroll.scrollLeft, st0 = gridScroll.scrollTop;
      const onMove = (ev) => {
        gridScroll.scrollLeft = sl0 - (ev.clientX - sx);
        gridScroll.scrollTop = st0 - (ev.clientY - sy);
      };
      const onUp = () => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
    gridScroll.addEventListener('wheel', (e) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const { dy } = wheelPixels(e);
        state.zoom = Math.max(4, Math.min(16, +(state.zoom - dy * 0.015).toFixed(1)));
        renderDopeSheet();
      }
    }, { passive: false });
    // Safari 触控板双指捏合缩放时间轴
    let dsGestureScale = 1;
    gridScroll.addEventListener('gesturestart', (e) => {
      e.preventDefault();
      dsGestureScale = 1;
    });
    gridScroll.addEventListener('gesturechange', (e) => {
      e.preventDefault();
      const scale = e.scale || 1;
      const step = scale / dsGestureScale;
      dsGestureScale = scale;
      state.zoom = Math.max(4, Math.min(16, +(state.zoom * step).toFixed(1)));
      renderDopeSheet();
    });
  }

  // 复用原搜索框节点（不中断中文 IME）
  const freshDsSearch = body.querySelector('#ds-search');
  if (existingDsSearch && freshDsSearch) {
    freshDsSearch.replaceWith(existingDsSearch);
    if (existingDsSearch.value !== state.channelSearch) existingDsSearch.value = state.channelSearch;
    if (preserveDsFocus) {
      existingDsSearch.focus();
      existingDsSearch.setSelectionRange(preserveDsFocus.start, preserveDsFocus.end);
    }
  } else if (freshDsSearch) {
    freshDsSearch.addEventListener('input', (e) => {
      if (e.isComposing) return;
      state.channelSearch = e.target.value;
      renderDopeSheet();
    });
    freshDsSearch.addEventListener('compositionend', (e) => {
      state.channelSearch = e.target.value;
      renderDopeSheet();
    });
  }
  body.querySelector('#ds-selonly')?.addEventListener('click', () => { state.selectedOnly = !state.selectedOnly; renderDopeSheet(); });
  body.querySelector('#ds-zoom')?.addEventListener('input', (e) => { state.zoom = Number(e.target.value); renderDopeSheet(); });

  body.querySelectorAll('[data-group]').forEach((row) => {
    row.addEventListener('click', () => {
      const id = row.dataset.group;
      if (state.collapsedGroups.has(id)) state.collapsedGroups.delete(id);
      else state.collapsedGroups.add(id);
      renderDopeSheet();
    });
  });
  body.querySelectorAll('[data-mute]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.dataset.mute;
      if (state.mutedChannels.has(id)) state.mutedChannels.delete(id);
      else state.mutedChannels.add(id);
      renderAll();
    });
  });
  body.querySelectorAll('[data-clear-ch]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const ch = getChannel(btn.dataset.clearCh);
      if (ch) clearWholeChannel(ch.id, ch.label);
    });
  });

  // 标尺 Scrubbing（计入水平滚动偏移）
  const ruler = body.querySelector('#ds-ruler');
  ruler.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    stopPlay();
    const r = ruler.getBoundingClientRect();
    setFrame(frameFromX(e.clientX - r.left + dsScroll.left));
    const onMove = (ev) => setFrame(frameFromX(ev.clientX - r.left + dsScroll.left));
    const onUp = () => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });

  // 分镜标记
  body.querySelectorAll('.shot-pill').forEach((pill) => {
    const shotId = pill.dataset.shot;
    pill.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const shot = state.shots.find((s) => s.id === shotId);
      const cams = state.objects.filter((o) => o.kind === 'camera');
      showPopup(e.clientX, e.clientY, [
        { label: `分镜 · ${shot.name}`, header: true },
        { label: '跳转到此分镜', run: () => setFrame(shot.frame) },
        { label: '复制分镜到 +10f（定格当前态）', run: () => duplicateShot(shot) },
        {
          label: '重命名分镜',
          run: () => {
            const next = window.prompt('输入分镜名称：', shot.name);
            if (next && next.trim()) { pushUndo(); shot.name = next.trim(); renderAll(); }
          },
        },
        ...(cams.length > 1
          ? [
              {
                label: '切换绑定摄像机',
                run: () => {
                  const idx = cams.findIndex((c) => c.id === shot.cameraId);
                  shot.cameraId = cams[(idx + 1) % cams.length].id;
                  toast(`「${shot.name}」已改绑 ${getObj(shot.cameraId)?.name}`);
                  renderAll();
                },
              },
            ]
          : []),
        'sep',
        {
          label: '删除此分镜标记（保留关键帧）',
          run: () => {
            pushUndo();
            state.shots = state.shots.filter((s) => s.id !== shotId);
            state.exportShotIds.delete(shotId);
            recordUnitMutation(['timeline'], { actor: 'user', detail: `删除分镜「${shot.name}」` });
            toast('已删除分镜标记，所有关键帧保持完好');
            renderAll();
          },
        },
      ]);
    });
    pill.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      const shot = state.shots.find((s) => s.id === shotId);
      const startX = e.clientX;
      const origFrame = shot.frame;
      let moved = false;
      const movedChIds = new Set();
      const onMove = (ev) => {
        const dx = ev.clientX - startX;
        if (!moved && Math.abs(dx) < 4) return;
        if (!moved) { moved = true; pushUndo(); }
        const target = Math.max(0, Math.min(240, origFrame + Math.round(dx / px)));
        if (target === shot.frame || state.shots.some((s) => s.id !== shot.id && s.frame === target)) return;
        const prevFrame = shot.frame;
        shot.frame = target;
        if (state.linkShotKeys) {
          state.channels.forEach((ch) => {
            const k = ch.keys.find((x) => x.frame === prevFrame);
            if (k && !ch.keys.some((x) => x.frame === target)) {
              k.frame = target;
              ch.keys.sort((a, b) => a.frame - b.frame);
              movedChIds.add(ch.id);
            }
          });
        }
        state.frame = target;
        renderAll();
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        if (!moved) {
          stopPlay();
          setFrame(shot.frame);
          toast(`已跳至「${shot.name}」（绑定 ${getObj(shot.cameraId)?.name || '默认镜头'}）`);
        } else {
          if (movedChIds.size > 0) {
            recordUnitMutation([...movedChIds, 'timeline'], { actor: 'user', detail: `联动拖动分镜「${shot.name}」至第 ${shot.frame}f` });
          } else {
            recordUnitMutation(['timeline'], { actor: 'user', detail: `拖动分镜「${shot.name}」至第 ${shot.frame}f` });
          }
          renderAgent();
          toast(`「${shot.name}」已移至第 ${shot.frame} 帧（${state.linkShotKeys ? '已联动关键帧' : '仅移动分镜采样点'}）`);
        }
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
  });

  // 汇总菱形点击
  body.querySelectorAll('[data-sum-frame]').forEach((el) => {
    el.addEventListener('click', () => setFrame(Number(el.dataset.sumFrame)));
  });
  body.querySelectorAll('[data-grp-owner]').forEach((el) => {
    el.addEventListener('click', (e) => {
      const ownerId = el.dataset.grpOwner;
      const f = Number(el.dataset.grpFrame);
      if (!e.shiftKey) state.selectedKeys.clear();
      state.channels.filter((c) => c.ownerId === ownerId).forEach((c) => {
        if (c.keys.some((k) => k.frame === f)) state.selectedKeys.add(`${c.id}@${f}`);
      });
      renderDopeSheet();
    });
  });

  // 关键帧菱形：点选 / Shift 加选 / 水平拖动（无同通道多帧碰撞 Bug）/ 右键切插值
  body.querySelectorAll('[data-kf-id]').forEach((node) => {
    const keyId = node.dataset.kfId;
    node.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!state.selectedKeys.has(keyId)) {
        state.selectedKeys.clear();
        state.selectedKeys.add(keyId);
        renderDopeSheet();
      }
      openInterpMenu(e.clientX, e.clientY);
    });
    node.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      if (e.shiftKey) {
        if (state.selectedKeys.has(keyId)) state.selectedKeys.delete(keyId);
        else state.selectedKeys.add(keyId);
      } else if (!state.selectedKeys.has(keyId)) {
        state.selectedKeys.clear();
        state.selectedKeys.add(keyId);
      }
      renderDopeSheet();

      const startX = e.clientX;
      const snapItems = [...state.selectedKeys].map((id) => {
        const [cid, fStr] = id.split('@');
        const ch = getChannel(cid);
        const k = ch?.keys.find((x) => x.frame === Number(fStr));
        return { ch, k, orig: Number(fStr) };
      }).filter((x) => x.ch && x.k);
      const draggedSet = new Set(snapItems.map((x) => x.k));

      let moved = false;
      const onMove = (ev) => {
        const df = Math.round((ev.clientX - startX) / px);
        if (!moved && Math.abs(ev.clientX - startX) < 4) return;
        if (!moved) { moved = true; pushUndo(); }
        // 仅检查与未拖动关键帧的冲突，避免同通道多选拖动互撞
        const canShift = snapItems.every((it) => {
          const nf = Math.max(0, Math.min(240, it.orig + df));
          return !it.ch.keys.some((other) => !draggedSet.has(other) && other.frame === nf);
        });
        if (!canShift) return;
        state.selectedKeys.clear();
        for (const it of snapItems) {
          it.k.frame = Math.max(0, Math.min(240, it.orig + df));
          it.ch.keys.sort((a, b) => a.frame - b.frame);
          state.selectedKeys.add(`${it.ch.id}@${it.k.frame}`);
        }
        renderViewport();
        renderProperties();
        renderDopeSheet();
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        if (moved) {
          recordUnitMutation(snapItems.map((it) => it.ch.id), { actor: 'user', detail: '手动拖动调整关键帧位置' });
          renderAgent();
          toast('已自由挪动关键帧（无 P8 限制）');
        }
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
  });

  // 摄影表空白区：左键拖动实时框选关键帧 + 右键时间线菜单
  const gridInner = body.querySelector('#ds-grid-inner');
  gridInner.addEventListener('contextmenu', (e) => {
    if (e.target.closest('.kf-node')) return;
    e.preventDefault();
    e.stopPropagation();
    const obj = getObj(state.activeObjId);
    showPopup(e.clientX, e.clientY, [
      { label: '时间线 / 摄影表', header: true },
      { label: '在当前帧为选中物件插帧', sc: 'I', disabled: !obj, run: () => obj && toggleKeyAtCurrent(`${obj.id}:transform.pos`, { label: '位置', kind: 'vec3' }) },
      { label: '在当前帧新建分镜标记', run: () => document.getElementById('btn-new-shot').click() },
      'sep',
      { label: '全选所有关键帧', run: () => { state.selectedKeys.clear(); state.channels.forEach((c) => c.keys.forEach((k) => state.selectedKeys.add(`${c.id}@${k.frame}`))); renderDopeSheet(); } },
      { label: '取消选择关键帧', disabled: !state.selectedKeys.size, run: () => { state.selectedKeys.clear(); renderDopeSheet(); } },
      'sep',
      { label: state.collapsedGroups.size ? '展开全部通道组' : '折叠全部通道组', run: () => { if (state.collapsedGroups.size) state.collapsedGroups.clear(); else visibleChannelGroups().forEach((g) => state.collapsedGroups.add(g.ownerId)); renderDopeSheet(); } },
    ]);
  });

  gridInner.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('.kf-node')) return;
    const rect = gridInner.getBoundingClientRect();
    const x0 = e.clientX - rect.left;
    const y0 = e.clientY - rect.top;
    const baseKeys = e.shiftKey ? new Set(state.selectedKeys) : new Set();
    let moved = false;
    const box = document.createElement('div');
    box.className = 'ds-marquee';
    const onMove = (ev) => {
      const x1 = ev.clientX - rect.left;
      const y1 = ev.clientY - rect.top;
      if (!moved && Math.hypot(x1 - x0, y1 - y0) < 4) return;
      if (!moved) {
        moved = true;
        gridInner.appendChild(box);
      }
      const l = Math.min(x0, x1), t = Math.min(y0, y1);
      const w = Math.abs(x1 - x0), h = Math.abs(y1 - y0);
      box.style.left = `${l}px`; box.style.top = `${t}px`;
      box.style.width = `${w}px`; box.style.height = `${h}px`;
      const next = new Set(baseKeys);
      gridInner.querySelectorAll('[data-kf-id]').forEach((n) => {
        const nr = n.getBoundingClientRect();
        const nx = nr.left - rect.left + 5, ny = nr.top - rect.top + 5;
        if (nx >= l && nx <= l + w && ny >= t && ny <= t + h) next.add(n.dataset.kfId);
        n.classList.toggle('is-selected', next.has(n.dataset.kfId));
      });
      state.selectedKeys = next;
    };
    const onUp = () => {
      box.remove();
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (!moved && !e.shiftKey) {
        state.selectedKeys.clear();
        gridInner.querySelectorAll('[data-kf-id].is-selected').forEach((n) => n.classList.remove('is-selected'));
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });
}

function openInterpMenu(x, y) {
  if (!state.selectedKeys.size) return toast('请先在摄影表选中至少一个关键帧，再按 T 切换插值');
  const items = [
    { label: `关键帧插值（已选 ${state.selectedKeys.size} 帧 · T）`, header: true },
    ...Object.entries(INTERP_META).map(([id, m]) => ({
      label: m.label,
      run: () => setSelectedInterp(id),
    })),
    'sep',
    { label: '复制所选关键帧 (+5f)', sc: '⇧D', run: duplicateSelectedKeys },
    { label: '删除所选关键帧', sc: 'X', run: deleteSelectedKeys },
  ];
  showPopup(x, y, items);
}

function setSelectedInterp(interp) {
  pushUndo();
  let count = 0;
  const touched = [];
  for (const keyId of state.selectedKeys) {
    const [cid, fStr] = keyId.split('@');
    const k = getChannel(cid)?.keys.find((x) => x.frame === Number(fStr));
    if (k) { k.interp = interp; count++; touched.push(cid); }
  }
  if (touched.length) recordUnitMutation(touched, { actor: 'user', detail: `手动修改关键帧插值为「${INTERP_META[interp].short}」` });
  toast(`已将 ${count} 个关键帧设为「${INTERP_META[interp].label}」`);
  renderAll();
}

function deleteSelectedKeys() {
  if (!state.selectedKeys.size) return;
  pushUndo();
  let count = 0;
  const touched = [];
  const frames = new Set();
  for (const keyId of state.selectedKeys) {
    const [cid, fStr] = keyId.split('@');
    const fNum = Number(fStr);
    const ch = getChannel(cid);
    if (!ch) continue;
    const before = ch.keys.length;
    ch.keys = ch.keys.filter((k) => k.frame !== fNum);
    if (ch.keys.length < before) {
      count += before - ch.keys.length;
      touched.push(cid);
      frames.add(fNum);
    }
  }
  state.channels = state.channels.filter((c) => c.keys.length > 0);
  state.selectedKeys.clear();
  if (touched.length) {
    const fList = [...frames].sort((a, b) => a - b).map((f) => `${f}f`).join('/');
    recordUnitMutation(touched, { actor: 'user', detail: `手动删除第 ${fList} 关键帧` });
  }
  toast(`已删除 ${count} 个关键帧（自由删除，分镜标记保持完好）`);
  renderAll();
}

function duplicateSelectedKeys() {
  if (!state.selectedKeys.size) return;
  pushUndo();
  const nextSel = new Set();
  const touched = [];
  for (const keyId of state.selectedKeys) {
    const [cid, fStr] = keyId.split('@');
    const ch = getChannel(cid);
    const k = ch?.keys.find((x) => x.frame === Number(fStr));
    if (!k) continue;
    const nf = Math.min(240, k.frame + 5);
    if (!ch.keys.some((x) => x.frame === nf)) {
      ch.keys.push({ frame: nf, value: Array.isArray(k.value) ? [...k.value] : k.value, interp: k.interp });
      ch.keys.sort((a, b) => a.frame - b.frame);
      nextSel.add(`${cid}@${nf}`);
      touched.push(cid);
    }
  }
  state.selectedKeys = nextSel;
  if (touched.length) recordUnitMutation(touched, { actor: 'user', detail: '手动复制关键帧 (+5f)' });
  toast(`已复制 ${nextSel.size} 个关键帧到 +5f`);
  renderAll();
}

function duplicateShot(shot) {
  pushUndo();
  const nf = Math.max(...state.shots.map((s) => s.frame), state.frame) + 10;
  const newId = `shot_${Date.now()}`;
  state.shots.push({ id: newId, name: `${shot.name} 副本`, frame: nf, cameraId: shot.cameraId });
  state.exportShotIds.add(newId);
  const touched = ['timeline'];
  state.channels.forEach((ch) => {
    const v = evalAt(ch.id, shot.frame);
    ch.keys.push({ frame: nf, value: Array.isArray(v) ? [...v] : v, interp: 'ease_in_out' });
    ch.keys.sort((a, b) => a.frame - b.frame);
    touched.push(ch.id);
  });
  recordUnitMutation(touched, { actor: 'user', detail: `复制分镜到第 ${nf}f` });
  setFrame(nf);
  toast(`已复制分镜至第 ${nf} 帧并定格状态`);
}

// ── 12. 资产浏览器（完整继承旧 AssetPanel 优点：单击选中、多选框选、拖拽放入、右键菜单） ──
function filteredAssets() {
  const q = state.assetSearch.trim().toLowerCase();
  let list = ASSET_CATALOG;
  if (state.assetCat === 'recent') {
    list = state.recentAssetIds.map((id) => ASSET_CATALOG.find((a) => a.id === id)).filter(Boolean);
  } else if (state.assetCat !== 'all') {
    list = ASSET_CATALOG.filter((a) => a.cat === state.assetCat);
  }
  if (q) list = list.filter((a) => a.name.toLowerCase().includes(q) || a.meta.toLowerCase().includes(q));
  return list;
}

function renderAssetShelf() {
  const body = document.getElementById('bottom-body');
  const existingAssetSearch = body.querySelector('#asset-search');
  const preserveAssetFocus = document.activeElement === existingAssetSearch
    ? { start: existingAssetSearch.selectionStart, end: existingAssetSearch.selectionEnd }
    : null;

  const cats = [
    { id: 'all', label: '全部资产', count: ASSET_CATALOG.length },
    { id: 'recent', label: '最近使用', count: state.recentAssetIds.length },
    { id: 'mannequin', label: '内置素体', count: ASSET_CATALOG.filter((a) => a.cat === 'mannequin').length },
    { id: 'model', label: '我的模型', count: ASSET_CATALOG.filter((a) => a.cat === 'model').length },
    { id: 'material_builtin', label: '内置材质', count: ASSET_CATALOG.filter((a) => a.cat === 'material_builtin').length },
    { id: 'material_mine', label: '我的材质', count: ASSET_CATALOG.filter((a) => a.cat === 'material_mine').length },
  ];
  const list = filteredAssets();
  const order = list.map((a) => a.id);
  const selectedList = [...state.selectedAssets].map((id) => ASSET_CATALOG.find((a) => a.id === id)).filter(Boolean);
  const selectedModels = selectedList.filter((a) => a.kind === 'model');
  const single = selectedList.length === 1 ? selectedList[0] : null;

  const detailHTML = single
    ? single.kind === 'model'
      ? `<div class="shelf-detail-info"><strong>${single.name}</strong><small>${single.fact}</small></div>
         <div class="shelf-detail-actions">
           <button class="btn btn-primary btn-sm" id="btn-asset-place">放入场景</button>
           ${single.source === 'mine' ? '<button class="btn btn-sm" id="btn-asset-lib"><span class="i" style="width:12px;height:12px">' + iconSVG('ext') + '</span>资产库</button>' : ''}
         </div>`
      : `<div class="shelf-detail-info"><strong>${single.name}</strong><small>${single.fact} · 拖到视口物件或左侧材质槽使用</small></div>
         <div class="shelf-detail-actions">
           <button class="btn btn-sm" id="btn-asset-apply-mat">套用到当前槽位</button>
         </div>`
    : selectedList.length > 1
      ? `<div class="shelf-detail-info"><strong>已选 ${selectedList.length} 项资产</strong><small>${selectedModels.length ? `其中 ${selectedModels.length} 个模型可批量排成一行放入场景` : '材质请单独拖到物件或材质槽上'}</small></div>
         <div class="shelf-detail-actions">
           ${selectedModels.length ? `<button class="btn btn-primary btn-sm" id="btn-asset-place">放入 ${selectedModels.length} 个模型</button>` : ''}
           <button class="btn btn-sm" id="btn-asset-clear">取消选择</button>
         </div>`
      : `<div class="shelf-detail-info"><small>单击选中查看详情 · 拖到视口指定位置放置模型（或双击/右键放入）· 材质拖到物件或左侧材质槽 · 空白处拖动框选</small></div>`;

  body.innerHTML = `
    <div class="shelf-wrap">
      <nav class="shelf-nav">
        ${cats.map((c) => `<button data-acat="${c.id}" aria-selected="${state.assetCat === c.id}"><span>${c.label}</span><small>${c.count}</small></button>`).join('')}
      </nav>
      <div class="shelf-main">
        <div class="shelf-toolbar">
          <input class="pane-search" id="asset-search" placeholder="搜索素体、模型、材质…" value="${escapeAttr(state.assetSearch)}" style="width:180px;flex:none" />
          <button class="btn btn-sm" id="btn-import-glb" title="导入 GLB / VRM 模型到资产库"><span class="i" style="width:12px;height:12px">${iconSVG('upload')}</span>导入模型</button>
          <span class="prop-hint" style="flex:1">拖拽或右键放入场景 · ⌘/Shift 或空白拖动多选</span>
          <div class="seg" style="flex:none" role="group" aria-label="卡片大小">
            <button data-asize="small" aria-pressed="${state.assetSize === 'small'}" title="小卡片" style="width:26px;padding:0;display:grid;place-items:center"><span class="i" style="width:13px;height:13px">${iconSVG('grid3')}</span></button>
            <button data-asize="large" aria-pressed="${state.assetSize === 'large'}" title="大卡片" style="width:26px;padding:0;display:grid;place-items:center"><span class="i" style="width:13px;height:13px">${iconSVG('grid')}</span></button>
          </div>
        </div>
        <div class="shelf-grid-wrap" id="asset-grid-wrap">
          ${
            list.length
              ? `<div class="shelf-grid ${state.assetSize === 'large' ? 'is-large' : ''}">
                  ${list
                    .map((a) => {
                      const sel = state.selectedAssets.has(a.id);
                      const tip = a.kind === 'material' ? `${a.name} · 拖到视口物件或左侧材质槽（或右键套用）` : `${a.name} · 拖入视口放置，或双击/右键放入场景`;
                      return `<div class="shelf-card ${sel ? 'is-selected' : ''}" data-aid="${a.id}" tabindex="0" draggable="true" role="option" aria-selected="${sel}" title="${tip}">
                        <div class="shelf-thumb">
                          ${
                            a.kind === 'material'
                              ? `<span style="width:42px;height:42px;border-radius:50%;background:radial-gradient(circle at 32% 30%, #fff6, ${a.color} 58%, #000a)"></span>`
                              : `<span class="i" style="width:28px;height:28px;color:${a.color}">${iconSVG(a.cat === 'mannequin' ? 'person' : 'box')}</span>`
                          }
                        </div>
                        <strong>${a.name}</strong>
                        <small>${a.meta}</small>
                      </div>`;
                    })
                    .join('')}
                </div>`
              : `<div class="shelf-empty">没有符合条件的资产</div>`
          }
        </div>
        <div class="shelf-detail">${detailHTML}</div>
      </div>
    </div>
  `;

  const freshAssetSearch = body.querySelector('#asset-search');
  if (existingAssetSearch && freshAssetSearch) {
    freshAssetSearch.replaceWith(existingAssetSearch);
    if (existingAssetSearch.value !== state.assetSearch) existingAssetSearch.value = state.assetSearch;
    if (preserveAssetFocus) {
      existingAssetSearch.focus();
      existingAssetSearch.setSelectionRange(preserveAssetFocus.start, preserveAssetFocus.end);
    }
  } else if (freshAssetSearch) {
    freshAssetSearch.addEventListener('input', (e) => {
      if (e.isComposing) return;
      state.assetSearch = e.target.value;
      renderAssetShelf();
    });
    freshAssetSearch.addEventListener('compositionend', (e) => {
      state.assetSearch = e.target.value;
      renderAssetShelf();
    });
  }
  body.querySelectorAll('[data-acat]').forEach((b) => b.addEventListener('click', () => { state.assetCat = b.dataset.acat; state.selectedAssets.clear(); renderAssetShelf(); }));
  body.querySelectorAll('[data-asize]').forEach((b) => b.addEventListener('click', () => { state.assetSize = b.dataset.asize; renderAssetShelf(); }));
  body.querySelector('#btn-import-glb')?.addEventListener('click', () => toast('原型提示：此处弹出 GLB/VRM 模型导入窗口并自动加入资产库'));
  body.querySelector('#btn-asset-place')?.addEventListener('click', () => placeModelAssetsRow(selectedModels));
  body.querySelector('#btn-asset-apply-mat')?.addEventListener('click', () => single && applyMaterialAssetToActive(single));
  body.querySelector('#btn-asset-clear')?.addEventListener('click', () => { state.selectedAssets.clear(); renderAssetShelf(); });
  body.querySelector('#btn-asset-lib')?.addEventListener('click', () => single && toast(`原型提示：在新标签页的资产库中查看「${single.name}」`));

  // 卡片交互：单击仅选中（绝不直接放场景！），双击/Enter 放置模型，拖拽放入视口或材质槽，右键弹出菜单
  body.querySelectorAll('[data-aid]').forEach((card) => {
    const aid = card.dataset.aid;
    const asset = ASSET_CATALOG.find((x) => x.id === aid);

    card.addEventListener('click', (e) => {
      e.stopPropagation();
      if (e.shiftKey && state.assetAnchor && order.includes(state.assetAnchor)) {
        const a = order.indexOf(state.assetAnchor);
        const b = order.indexOf(aid);
        const slice = order.slice(Math.min(a, b), Math.max(a, b) + 1);
        slice.forEach((id) => state.selectedAssets.add(id));
      } else if (e.metaKey || e.ctrlKey) {
        if (state.selectedAssets.has(aid)) state.selectedAssets.delete(aid);
        else state.selectedAssets.add(aid);
        state.assetAnchor = aid;
      } else {
        state.selectedAssets = new Set([aid]);
        state.assetAnchor = aid;
      }
      renderAssetShelf();
    });

    card.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      if (asset.kind === 'model') placeModelAssetsRow([asset]);
      else toast('材质请拖到视口里的物件或左侧材质槽上（或右键套用）');
    });

    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        if (asset.kind === 'model') placeModelAssetsRow([asset]);
      } else if (e.key === 'Escape' && state.selectedAssets.size) {
        e.stopPropagation();
        state.selectedAssets.clear();
        renderAssetShelf();
      }
    });

    card.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!state.selectedAssets.has(aid)) {
        state.selectedAssets = new Set([aid]);
        state.assetAnchor = aid;
        renderAssetShelf();
      }
      const picked = [...state.selectedAssets].map((id) => ASSET_CATALOG.find((x) => x.id === id)).filter(Boolean);
      const models = picked.filter((x) => x.kind === 'model');
      if (asset.kind === 'material' && picked.length === 1) {
        const targetObj = getObj(state.activeObjId);
        const canApply = !!targetObj?.materials && !targetObj.locked;
        showPopup(e.clientX, e.clientY, [
          { label: `材质 · ${asset.name}`, header: true },
          {
            label: canApply ? `套用到「${targetObj.name}」当前槽位` : '套用到当前选中物件槽位',
            disabled: !canApply,
            hint: !targetObj?.materials ? '请先选中带材质的物件（如女素体或石灯笼）' : targetObj.locked ? '当前物件已锁定' : undefined,
            run: () => applyMaterialAssetToActive(asset),
          },
          ...(asset.source === 'mine' ? ['sep', { label: '在资产库中查看', run: () => toast(`原型提示：在资产库打开「${asset.name}」`) }] : []),
        ]);
      } else {
        showPopup(e.clientX, e.clientY, [
          { label: models.length > 1 ? `已选 ${models.length} 个模型` : `模型 · ${asset.name}`, header: true },
          {
            label: models.length > 1 ? `放入 ${models.length} 个模型到场景` : '放入场景（视口中心）',
            disabled: !models.length,
            run: () => placeModelAssetsRow(models),
          },
          ...(models.length === 1 && asset.cat === 'mannequin'
            ? [{ label: '放入场景并进入姿态模式', run: () => { placeModelAsset(asset); setMode('pose'); } }]
            : []),
          ...(picked.length === 1 && asset.source === 'mine'
            ? ['sep', { label: '在资产库中查看', run: () => toast(`原型提示：在资产库打开「${asset.name}」`) }]
            : []),
        ]);
      }
    });

    card.addEventListener('dragstart', (e) => {
      draggedAsset = asset;
      card.classList.add('is-dragging');
      e.dataTransfer.effectAllowed = 'copy';
      e.dataTransfer.setData('text/plain', asset.id);
      // 隐藏浏览器默认的整张 DOM 卡片拖影（避免遮挡 3D 视口视野），仿 Blender 改用半透明 3D 虚影模型
      if (e.dataTransfer.setDragImage) {
        e.dataTransfer.setDragImage(EMPTY_DRAG_IMG, 0, 0);
      }
      updateDragPill(e.clientX, e.clientY, true);
    });

    card.addEventListener('dragend', () => {
      card.classList.remove('is-dragging');
      draggedAsset = null;
      dropPreview = null;
      updateDragPill(0, 0, false);
      document.getElementById('vp-drop-hint').hidden = true;
      document.querySelectorAll('.mat-slot.is-drop-target').forEach((n) => n.classList.remove('is-drop-target'));
      renderViewport();
    });
  });

  // 网格空白处：单击取消选择，拖动框选多张资产卡（对齐旧 AssetPanel.tsx！）
  const gridWrap = body.querySelector('#asset-grid-wrap');
  gridWrap?.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('.shelf-card, button')) return;
    const x0 = e.clientX, y0 = e.clientY;
    const base = e.metaKey || e.ctrlKey ? new Set(state.selectedAssets) : new Set();
    let moved = false;
    const box = document.createElement('div');
    box.className = 'shelf-marquee';
    const onMove = (ev) => {
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
      if (!moved) { moved = true; document.body.appendChild(box); }
      const l = Math.min(x0, ev.clientX), r = Math.max(x0, ev.clientX);
      const t = Math.min(y0, ev.clientY), b = Math.max(y0, ev.clientY);
      box.style.left = `${l}px`; box.style.top = `${t}px`;
      box.style.width = `${r - l}px`; box.style.height = `${b - t}px`;
      const next = new Set(base);
      gridWrap.querySelectorAll('[data-aid]').forEach((c) => {
        const cr = c.getBoundingClientRect();
        if (cr.right >= l && cr.left <= r && cr.bottom >= t && cr.top <= b) next.add(c.dataset.aid);
        c.classList.toggle('is-selected', next.has(c.dataset.aid));
      });
      state.selectedAssets = next;
    };
    const onUp = () => {
      box.remove();
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (!moved && !e.metaKey && !e.ctrlKey) state.selectedAssets.clear();
      renderAssetShelf();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });
}

function recordRecentAsset(id) {
  state.recentAssetIds = [id, ...state.recentAssetIds.filter((x) => x !== id)].slice(0, 8);
}

function spawnBuiltinPrimitive(shape, label, color, pos) {
  pushUndo();
  const id = `obj_${Date.now()}`;
  state.objects.push({
    id,
    name: label,
    kind: 'primitive',
    shape,
    rigged: false,
    visible: true,
    locked: false,
    pos: [...pos],
    rot: [0, 0, 0],
    scale: [1, 1, 1],
    materials: [{ slot: '主材质', preset: 'Principled', color, rough: 0.5, metal: 0.05 }],
  });
  selectObjects([id], id);
  state.propsTab = 'object';
  toast(`已添加「${label}」到 (${pos[0]}, ${pos[2]})`);
  renderAll();
}

function spawnLight(pos) {
  pushUndo();
  const id = `light_${Date.now()}`;
  const n = state.objects.filter((o) => o.kind === 'light').length + 1;
  state.objects.push({
    id,
    name: `聚光灯 ${n}`,
    kind: 'light',
    rigged: false,
    visible: true,
    locked: false,
    pos: [pos[0], 2.2, pos[2]],
    rot: [-35, 0, 0],
    scale: [1, 1, 1],
    light: { type: 'spot', intensity: 500, color: '#ffe4c4', angle: 45, penumbra: 0.3, distance: 12 },
  });
  selectObjects([id], id);
  state.propsTab = 'data';
  toast(`已添加「聚光灯 ${n}」`);
  renderAll();
}

function spawnCamera(pos) {
  pushUndo();
  const id = `cam_${Date.now()}`;
  const n = state.objects.filter((o) => o.kind === 'camera').length + 1;
  state.objects.push({
    id,
    name: `摄像机 ${n}`,
    kind: 'camera',
    rigged: false,
    visible: true,
    locked: false,
    pos: [pos[0], 1.45, pos[2] + 1.5],
    rot: [0, 0, 0],
    scale: [1, 1, 1],
    camera: { focal_mm: 50, f_stop: 2.8, focus: 3.5, dof: true, aspect: '3:2' },
  });
  selectObjects([id], id);
  state.propsTab = 'data';
  toast(`已添加「摄像机 ${n}」`);
  renderAll();
}

function placeModelAsset(a, pos = null) {
  if (!a || a.kind !== 'model') return;
  pushUndo();
  const at = pos || [+(state.orbit.target[0] + 0.9).toFixed(2), 0, +(state.orbit.target[2] + 0.4).toFixed(2)];
  const id = `obj_${Date.now()}_${Math.floor(Math.random() * 100)}`;
  const rigged = a.cat === 'mannequin';
  state.objects.push({
    id,
    name: a.name,
    kind: 'model_instance',
    shape: a.shape || 'cube',
    rigged,
    ...(rigged ? { rigType: 'humanoid', rigLabel: '标准人形 · 55 骨骼' } : {}),
    visible: true,
    locked: false,
    pos: [...at],
    rot: [0, 0, 0],
    scale: [1, 1, 1],
    ...(rigged ? { pose: defaultPose() } : {}),
    materials: rigged
      ? [
          { slot: '服装主布料', preset: '素体默认布料', color: a.color, rough: 0.45, metal: 0.0 },
          { slot: '皮肤', preset: '内置素体皮肤', color: a.color, rough: 0.55, metal: 0.0 },
        ]
      : [{ slot: '主材质', preset: 'Principled', color: a.color, rough: 0.45, metal: 0.1 }],
  });
  recordRecentAsset(a.id);
  selectObjects([id], id);
  toast(`已将「${a.name}」放入场景 (${at[0]}, ${at[2]})`);
  renderAll();
}

function placeModelAssetsRow(models) {
  if (!models.length) return;
  pushUndo();
  const added = [];
  const startX = state.orbit.target[0] - (models.length - 1) * 0.55 + 0.85;
  models.forEach((a, i) => {
    const id = `obj_${Date.now()}_${i}`;
    const rigged = a.cat === 'mannequin';
    const at = [+(startX + i * 1.1).toFixed(2), 0, +(state.orbit.target[2] + 0.35).toFixed(2)];
    state.objects.push({
      id,
      name: a.name,
      kind: 'model_instance',
      shape: a.shape || 'cube',
      rigged,
      ...(rigged ? { rigType: 'humanoid', rigLabel: '标准人形 · 55 骨骼' } : {}),
      visible: true,
      locked: false,
      pos: at,
      rot: [0, 0, 0],
      scale: [1, 1, 1],
      ...(rigged ? { pose: defaultPose() } : {}),
      materials: [{ slot: '主材质', preset: 'Principled', color: a.color, rough: 0.45, metal: 0.1 }],
    });
    recordRecentAsset(a.id);
    added.push(id);
  });
  selectObjects(added, added[added.length - 1]);
  toast(models.length === 1 ? `已将「${models[0].name}」放入场景` : `已将 ${models.length} 个模型排成一行放入场景`);
  renderAll();
}

function applyMaterialAssetToObject(a, objId, slotIdx = 0) {
  const obj = getObj(objId);
  if (!obj?.materials?.length) return toast('目标物件没有材质槽');
  if (obj.locked) return toast(`「${obj.name}」已锁定，先在大纲解锁`);
  pushUndo();
  const idx = Math.max(0, Math.min(slotIdx, obj.materials.length - 1));
  const slot = ensureMaterialSlot(obj.materials[idx]);
  slot.presetId = 'principled@1';
  slot.preset = `原理化 BSDF · ${a.name}`;
  slot.color = a.color;
  slot.rough = a.rough ?? 0.5;
  slot.metal = a.metal ?? 0;
  slot.params = { ...PRINCIPLED_DEFAULTS, color: a.color, roughness: slot.rough, metalness: slot.metal };
  selectObjects([obj.id], obj.id);
  state.activeMatSlot = idx;
  state.propsTab = 'material';
  toast(`已将材质「${a.name}」套用到「${obj.name} · ${slot.slot}」`);
  renderAll();
}

function applyMaterialAssetToActive(a) {
  const obj = getObj(state.activeObjId);
  if (!obj?.materials?.length) return toast('请先选中带材质槽的物件（如女素体或石灯笼）');
  applyMaterialAssetToObject(a, obj.id, state.activeMatSlot);
}

// ── 13. 姿态架（子项 5 预留：拖拽到具体物件校验骨骼套用 + 带搜索的目标物件选框） ──
function applyPosePresetToObject(preset, targetObjId, mirror = false) {
  const target = getObj(targetObjId);
  const chk = checkPoseCompatibility(target, preset);
  if (!chk.ok) {
    toast(chk.message, 'warn');
    return false;
  }
  pushUndo();
  const poseMap = resolvePresetPoseMap(preset, mirror);
  const touched = [];
  const hasShots = state.shots.length > 0;
  Object.entries(poseMap).forEach(([targetKey, outVal]) => {
    const chId = `${target.id}:pose.${targetKey}`;
    const label = targetKey === 'hipsPos' ? '骨骼 · 骨盆位移' : `骨骼 · ${BONE_LABELS[targetKey] || targetKey}旋转`;
    const hasKeys = !!(getChannel(chId)?.keys?.length);
    if (!hasKeys) {
      if (state.autoKey && hasShots) {
        const before = chId in state.baseline ? state.baseline[chId] : cloneVal(getBaseValue(chId));
        upsertShotIsolatedKey(chId, state.frame, outVal, { label, kind: 'vec3' }, 'ease_in_out', before);
        touched.push(chId);
      } else {
        if (hasShots && !(chId in state.baseline)) state.baseline[chId] = cloneVal(getBaseValue(chId));
        setBaseValue(chId, cloneVal(outVal));
        touched.push(chId);
      }
    } else if (state.autoKey) {
      upsertKey(chId, state.frame, outVal, { label, kind: 'vec3' });
      touched.push(chId);
    } else {
      state.dirty[chId] = cloneVal(outVal);
    }
  });
  if (touched.length) recordUnitMutation(touched, { actor: 'user', detail: `套用姿态「${preset.name}」` });
  selectObjects([target.id], target.id);
  toast(`已${mirror ? '镜像' : ''}套用姿态「${preset.name}」到「${target.name}」${state.autoKey ? `（第 ${state.frame} 帧）` : ''}`);
  renderAll();
  return true;
}

// 点击「套用姿态…」/ 双击 / 右键时弹出带搜索的目标物件选框，绝不静默硬塞给场景中任意带骨骼物件
function openPoseTargetPicker(preset, initialMirror = false) {
  if (!preset) return;
  closeOverlays();
  const root = document.getElementById('modal-root');
  let query = '';
  let mirror = initialMirror;
  const activeObj = getObj(state.activeObjId);
  let pickedObjId = checkPoseCompatibility(activeObj, preset).ok ? activeObj.id : null;

  root.innerHTML = `
    <div class="modal-backdrop" id="pose-picker-bd">
      <div class="pose-picker-modal" role="dialog" aria-label="选择套用姿态的目标物件">
        <div class="shortcut-head">
          <h3 style="display:flex;align-items:center">
            套用姿态 · ${preset.name}
            <span class="pose-picker-sub">需要：${preset.rigLabel || '标准人形'}</span>
          </h3>
          <button class="btn-icon" id="btn-close-pose-picker" title="取消 (Esc)"><span class="i">${iconSVG('x')}</span></button>
        </div>
        <div class="pose-picker-controls">
          <input id="pose-target-search" class="pose-picker-search" placeholder="搜索场景物件名称…" aria-label="搜索可套用物件" />
          <label class="pose-picker-mirror" title="左右镜像翻转肢体与朝向">
            <input type="checkbox" id="pose-target-mirror" ${mirror ? 'checked' : ''} />
            <span>左右镜像</span>
          </label>
        </div>
        <div class="pose-picker-list" id="pose-target-list"></div>
        <div class="pose-picker-foot">
          <small>也可直接把姿态卡拖到视口或大纲物件上</small>
          <div class="pose-picker-foot-actions">
            <button class="btn btn-sm" id="btn-pose-picker-cancel">取消</button>
            <button class="btn btn-primary btn-sm" id="btn-pose-picker-confirm">套用姿态</button>
          </div>
        </div>
      </div>
    </div>
  `;

  const close = () => { root.innerHTML = ''; };
  const searchEl = root.querySelector('#pose-target-search');
  const mirrorEl = root.querySelector('#pose-target-mirror');
  const listEl = root.querySelector('#pose-target-list');
  const confirmBtn = root.querySelector('#btn-pose-picker-confirm');

  const getFiltered = () => {
    const q = query.trim().toLowerCase();
    const matched = state.objects.filter((o) => !q || o.name.toLowerCase().includes(q) || (o.rigLabel || '').toLowerCase().includes(q));
    const okList = [];
    const badList = [];
    matched.forEach((o) => {
      const chk = checkPoseCompatibility(o, preset);
      if (chk.ok) okList.push({ obj: o, chk });
      else badList.push({ obj: o, chk });
    });
    return { okList, badList };
  };

  const renderList = () => {
    const { okList, badList } = getFiltered();
    if (!okList.some((x) => x.obj.id === pickedObjId)) {
      pickedObjId = okList[0]?.obj.id ?? null;
    }
    const pickedObj = pickedObjId ? getObj(pickedObjId) : null;
    confirmBtn.disabled = !pickedObj;
    confirmBtn.textContent = pickedObj
      ? `${mirror ? '镜像套用' : '套用'}到「${pickedObj.name}」`
      : '无可用目标';

    const okHTML = okList.length
      ? okList
          .map(({ obj, chk }) => {
            const isPicked = obj.id === pickedObjId;
            const isCur = obj.id === state.activeObjId;
            return `<div class="pose-target-row ${isPicked ? 'is-active' : ''}" data-pick-oid="${obj.id}" role="option" aria-selected="${isPicked}">
              <span class="i" style="width:15px;height:15px;color:var(--run)">${iconSVG('person')}</span>
              <div class="pose-target-info">
                <span class="pose-target-name">${obj.name}${isCur ? '<span class="pose-target-badge is-cur">当前选中</span>' : ''}</span>
                <span class="pose-target-meta">${chk.short}</span>
              </div>
              <button class="btn btn-sm" data-quick-apply="${obj.id}" type="button">${mirror ? '镜像套用' : '套用'}</button>
            </div>`;
          })
          .join('')
      : `<div class="pose-picker-empty">${
          query.trim()
            ? `未找到匹配「${query.trim()}」的可套用物件`
            : `场景中暂无适配「${preset.rigLabel || '标准人形'}」骨骼的物件，可先从资产浏览器拖入素体模型`
        }</div>`;

    const badHTML = badList.length
      ? `<div class="pose-picker-sec"><span>不可套用物件（不带骨骼 / 骨骼不适配 / 已锁定）</span><span>${badList.length}</span></div>
         ${badList
           .map(({ obj, chk }) => {
             const ic = obj.kind === 'camera' ? 'camera' : obj.kind === 'light' ? 'lightbulb' : obj.rigged ? 'bone' : 'box';
             return `<div class="pose-target-row is-disabled" data-bad-oid="${obj.id}" title="${escapeAttr(chk.message)}">
               <span class="i" style="width:14px;height:14px">${iconSVG(ic)}</span>
               <div class="pose-target-info">
                 <span class="pose-target-name">${obj.name}</span>
               </div>
               <span class="pose-target-badge is-bad">${chk.short}</span>
             </div>`;
           })
           .join('')}`
      : '';

    listEl.innerHTML = `
      <div class="pose-picker-sec"><span>可套用物件</span><span>${okList.length}</span></div>
      ${okHTML}
      ${badHTML}
    `;

    listEl.querySelectorAll('[data-pick-oid]').forEach((row) => {
      const oid = row.dataset.pickOid;
      row.addEventListener('click', (e) => {
        if (e.target.closest('[data-quick-apply]')) return;
        pickedObjId = oid;
        renderList();
      });
      row.addEventListener('dblclick', () => {
        close();
        applyPosePresetToObject(preset, oid, mirror);
      });
    });
    listEl.querySelectorAll('[data-quick-apply]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const oid = btn.dataset.quickApply;
        close();
        applyPosePresetToObject(preset, oid, mirror);
      });
    });
    listEl.querySelectorAll('[data-bad-oid]').forEach((row) => {
      row.addEventListener('click', () => {
        const obj = getObj(row.dataset.badOid);
        const chk = checkPoseCompatibility(obj, preset);
        toast(chk.message, 'warn');
      });
    });
  };

  root.querySelector('#pose-picker-bd').addEventListener('click', (e) => {
    if (e.target.id === 'pose-picker-bd') close();
  });
  root.querySelector('#btn-close-pose-picker').addEventListener('click', close);
  root.querySelector('#btn-pose-picker-cancel').addEventListener('click', close);
  confirmBtn.addEventListener('click', () => {
    if (!pickedObjId) return;
    close();
    applyPosePresetToObject(preset, pickedObjId, mirror);
  });
  mirrorEl.addEventListener('change', (e) => {
    mirror = e.target.checked;
    renderList();
  });
  searchEl.addEventListener('input', (e) => {
    if (e.isComposing) return;
    query = e.target.value;
    renderList();
  });
  searchEl.addEventListener('compositionend', (e) => {
    query = e.target.value;
    renderList();
  });
  searchEl.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    const { okList } = getFiltered();
    if (e.key === 'ArrowDown' && okList.length) {
      e.preventDefault();
      const idx = okList.findIndex((x) => x.obj.id === pickedObjId);
      pickedObjId = okList[(idx + 1) % okList.length].obj.id;
      renderList();
    } else if (e.key === 'ArrowUp' && okList.length) {
      e.preventDefault();
      const idx = okList.findIndex((x) => x.obj.id === pickedObjId);
      pickedObjId = okList[(idx - 1 + okList.length) % okList.length].obj.id;
      renderList();
    } else if (e.key === 'Enter' && pickedObjId) {
      e.preventDefault();
      e.stopPropagation();
      close();
      applyPosePresetToObject(preset, pickedObjId, mirror);
    }
  });

  renderList();
  searchEl.focus();
}

function renderPoseShelf() {
  const body = document.getElementById('bottom-body');
  const cats = [
    { id: 'all', label: '全部姿态', count: POSE_PRESETS.length },
    { id: 'stand', label: '站姿 / 特写', count: POSE_PRESETS.filter((p) => p.group === 'stand').length },
    { id: 'action', label: '武打 / 动态', count: POSE_PRESETS.filter((p) => p.group === 'action').length },
  ];
  const list = state.poseCat === 'all' ? POSE_PRESETS : POSE_PRESETS.filter((p) => p.group === state.poseCat);
  const picked = POSE_PRESETS.find((p) => p.id === state.selectedPoseId);

  body.innerHTML = `
    <div class="shelf-wrap">
      <nav class="shelf-nav">
        ${cats.map((c) => `<button data-pcat="${c.id}" aria-selected="${state.poseCat === c.id}"><span>${c.label}</span><small>${c.count}</small></button>`).join('')}
      </nav>
      <div class="shelf-main">
        <div class="shelf-toolbar">
          <strong style="font-size:12px">姿态架槽位预览（为子项 5 scene-pose-library 预留）</strong>
          <span class="prop-hint">拖拽姿态卡到视口/大纲物件精确应用（不适配自动提示） · 点击「套用姿态…」可搜索选择目标</span>
        </div>
        <div class="shelf-grid-wrap">
          <div class="shelf-grid">
            ${list
              .map(
                (p) => `<div class="shelf-card ${state.selectedPoseId === p.id ? 'is-selected' : ''}" data-pose-id="${p.id}" draggable="true" tabindex="0" title="拖拽到视口或大纲物件套用（按住 Alt 镜像） · 单击选中 · 双击/右键打开目标选框">
                  <div class="shelf-thumb" style="background:linear-gradient(180deg,#1a1b20,#121316)">
                    <span class="i" style="width:28px;height:28px;color:var(--run)">${iconSVG('person')}</span>
                  </div>
                  <strong>${p.name}</strong>
                  <small>${p.tag} · ${p.rigLabel}</small>
                </div>`
              )
              .join('')}
          </div>
        </div>
        <div class="shelf-detail">
          ${
            picked
              ? `<div class="shelf-detail-info"><strong>${picked.name}</strong><small>${picked.tag} · 适配「${picked.rigLabel}」骨骼 · 拖拽到物件或点右侧搜索选择目标</small></div>
                 <div class="shelf-detail-actions">
                   <button class="btn btn-primary btn-sm" id="btn-pose-apply">套用姿态…</button>
                   <button class="btn btn-sm" id="btn-pose-mirror">镜像套用…</button>
                 </div>`
              : `<div class="shelf-detail-info"><small>拖拽姿态卡到 3D 视口或大纲的物件上套用（无骨骼或骨骼不适配会提示），或选中后点「套用姿态…」搜索选择</small></div>`
          }
        </div>
      </div>
    </div>
  `;

  body.querySelectorAll('[data-pcat]').forEach((b) => b.addEventListener('click', () => { state.poseCat = b.dataset.pcat; renderPoseShelf(); }));
  body.querySelector('#btn-pose-apply')?.addEventListener('click', () => picked && openPoseTargetPicker(picked, false));
  body.querySelector('#btn-pose-mirror')?.addEventListener('click', () => picked && openPoseTargetPicker(picked, true));

  body.querySelectorAll('[data-pose-id]').forEach((card) => {
    const preset = POSE_PRESETS.find((p) => p.id === card.dataset.poseId);
    card.addEventListener('click', () => {
      state.selectedPoseId = preset.id;
      renderPoseShelf();
    });
    card.addEventListener('dblclick', () => openPoseTargetPicker(preset, false));
    card.addEventListener('dragstart', (e) => {
      draggedPose = { preset, mirror: e.altKey };
      card.classList.add('is-dragging');
      e.dataTransfer.effectAllowed = 'copy';
      e.dataTransfer.setData('text/plain', `pose:${preset.id}`);
      if (e.dataTransfer.setDragImage) e.dataTransfer.setDragImage(EMPTY_DRAG_IMG, 0, 0);
      updateDragPill(e.clientX, e.clientY, true);
    });
    card.addEventListener('dragend', () => {
      draggedPose = null;
      dropPreview = null;
      card.classList.remove('is-dragging');
      document.querySelectorAll('.outliner-row.is-drop-ok, .outliner-row.is-drop-bad').forEach((n) => n.classList.remove('is-drop-ok', 'is-drop-bad'));
      updateDragPill(0, 0, false);
      const hintEl = document.getElementById('vp-drop-hint');
      if (hintEl) { hintEl.hidden = true; hintEl.classList.remove('is-error'); }
      renderViewport();
    });
    card.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      state.selectedPoseId = preset.id;
      renderPoseShelf();
      showPopup(e.clientX, e.clientY, [
        { label: `姿态 · ${preset.name}`, header: true },
        { label: '套用姿态（选择目标物件…）', run: () => openPoseTargetPicker(preset, false) },
        { label: '左右镜像套用（选择目标物件…）', run: () => openPoseTargetPicker(preset, true) },
      ]);
    });
  });
}

// ── 14. 右侧 AI-Native 助手面板与联动演示 ─────────────────────────────────
function snapshotChannelsAndBases(chIds) {
  const channels = JSON.parse(JSON.stringify(state.channels));
  const baseValues = {};
  for (const id of chIds) {
    const v = getBaseValue(id);
    baseValues[id] = Array.isArray(v) ? [...v] : v;
  }
  return { channels, baseValues };
}

function clearDraftsForChannel(chId) {
  delete state.dirty[chId];
  delete state.baseline[chId];
  for (const fStr of Object.keys(state.stashedDrafts || {})) {
    delete state.stashedDrafts[fStr][chId];
    if (Object.keys(state.stashedDrafts[fStr]).length === 0) delete state.stashedDrafts[fStr];
  }
}

function restoreSingleAgentChange(msgIdx, changeIdx) {
  const m = state.agentMessages[msgIdx];
  const c = m?.changes?.[changeIdx];
  if (!c || c.restored || !m.before) return;
  const conflict = conflictForAgentChange(m, c);
  if (conflict) {
    toast(`无法恢复「${c.shortName || c.label}」：${conflict.detail}`, 'warn');
    renderAgent();
    return;
  }
  pushUndo();
  state.compareBefore = null;
  for (const chId of c.channels || []) {
    const prevCh = m.before.channels.find((x) => x.id === chId);
    const curIdx = state.channels.findIndex((x) => x.id === chId);
    if (prevCh) {
      const cloned = JSON.parse(JSON.stringify(prevCh));
      if (curIdx >= 0) state.channels[curIdx] = cloned;
      else state.channels.push(cloned);
    } else if (curIdx >= 0) {
      state.channels.splice(curIdx, 1);
    }
    if (chId in m.before.baseValues) {
      const bv = m.before.baseValues[chId];
      setBaseValue(chId, cloneVal(bv));
    }
    clearDraftsForChannel(chId);
    state.agentHits.delete(chId);
  }
  c.restored = true;
  recordUnitMutation(c.channels || [], { actor: 'user', detail: `恢复「${c.shortName || c.label}」` });
  toast(`已局部恢复「${c.shortName || c.label}」，本轮其他改动保持不变`);
  renderAll();
}

function undoAllAgentChanges(msgIdx) {
  const m = state.agentMessages[msgIdx];
  if (!m?.changes?.length || !m.before) return;
  let restoredCount = 0;
  let skippedCount = 0;
  const restoredChannels = [];
  pushUndo();
  state.compareBefore = null;
  for (const c of m.changes) {
    if (c.restored) continue;
    if (conflictForAgentChange(m, c)) { skippedCount++; continue; }
    for (const chId of c.channels || []) {
      const prevCh = m.before.channels.find((x) => x.id === chId);
      const curIdx = state.channels.findIndex((x) => x.id === chId);
      if (prevCh) {
        const cloned = JSON.parse(JSON.stringify(prevCh));
        if (curIdx >= 0) state.channels[curIdx] = cloned;
        else state.channels.push(cloned);
      } else if (curIdx >= 0) {
        state.channels.splice(curIdx, 1);
      }
      if (chId in m.before.baseValues) {
        const bv = m.before.baseValues[chId];
        setBaseValue(chId, cloneVal(bv));
      }
      clearDraftsForChannel(chId);
      state.agentHits.delete(chId);
      restoredChannels.push(chId);
    }
    c.restored = true;
    restoredCount++;
  }
  if (restoredChannels.length) {
    recordUnitMutation(restoredChannels, { actor: 'user', detail: '撤销该轮未冲突的助手改动' });
  }
  if (restoredCount === 0 && skippedCount > 0) {
    toast('本轮全部改动之后均已被手动修改或被后续助手覆盖，未覆盖后续工作', 'warn');
  } else if (skippedCount > 0) {
    toast(`已撤销 ${restoredCount} 处未冲突的助手改动；${skippedCount} 处已有后续修改，已保留`);
  } else {
    toast(`已撤销本轮全部 ${restoredCount} 处助手改动`);
  }
  renderAll();
}

function focusAgentChangeTarget(c, explicitFrame = null) {
  // 分级定位：仅当 objId 指向具体物件时改变大纲选区；全局设置单元（objId=null）严格保留当前物件选区不变！
  if (c.objId && getObj(c.objId)) selectObjects([c.objId], c.objId);
  if (c.tab) state.propsTab = c.tab;
  if (c.bone) { state.activeBone = c.bone; state.selectedBones = new Set([c.bone]); }
  state.bottomTab = 'timeline';
  state.bottomMinimized = false;
  state.dopeExpanded = true;
  const primaryCh = c.channels?.[0] || null;
  if (primaryCh) {
    const ownerId = primaryCh.split(':')[0];
    state.collapsedGroups.delete(ownerId);
    state.focusedChannelId = primaryCh;
  }
  const hasExplicit = explicitFrame !== null && explicitFrame !== undefined;
  const hasUnique = c.frame !== undefined && c.frame !== null;
  if (hasExplicit) {
    setFrame(explicitFrame);
    toast(`已跳至第 ${explicitFrame}f 定位「${c.shortName || c.label}」${!c.objId ? '（全局设置，保持当前物件选区不变）' : ''}`);
  } else if (hasUnique) {
    setFrame(c.frame);
    toast(`已定位到助手修改：${c.label}${!c.objId ? '（全局设置，保持当前物件选区不变）' : ''}`);
  } else {
    // 多帧（L2/L3）或仅物件级证据：严格保留当前帧不盲猜跳帧，展开高亮对应通道
    renderAll();
    const frameHint = c.frames?.length ? `（涉及 ${c.frames.map((f) => `${f}f`).join('、')}，已保留当前第 ${state.frame}f，可点下方帧号直达）` : `（已保留当前第 ${state.frame}f）`;
    toast(`已定位到「${c.shortName || c.label}」${frameHint}${!c.objId ? ' · 选区不变' : ''}`);
  }
  requestAnimationFrame(() => {
    const row = primaryCh ? document.querySelector(`[data-chrow="${CSS.escape(primaryCh)}"]`) : null;
    row?.scrollIntoView({ block: 'nearest' });
  });
}

function renderAgent() {
  const dock = document.getElementById('agent-dock');
  dock.classList.toggle('is-closed', !state.agentOpen);
  document.getElementById('btn-agent').setAttribute('aria-pressed', String(state.agentOpen));

  const feed = document.getElementById('agent-feed');
  feed.innerHTML = state.agentMessages
    .map((m, mi) => {
      const conflicts = (m.changes || []).map((c) => conflictForAgentChange(m, c));
      const allBlockedOrRestored = (m.changes || []).every((c, idx) => c.restored || !!conflicts[idx]);
      return `<div class="agent-msg ${m.role === 'user' ? 'is-user' : ''}">
        <div>${m.text}</div>
        ${
          m.changes?.length
            ? `<div class="agent-changes">
                ${m.changes
                  .map((c, idx) => {
                    const conflict = conflicts[idx];
                    const isMultiFrame = Array.isArray(c.frames) && c.frames.length > 1 && (c.frame === null || c.frame === undefined);
                    const jumpBadge = c.frame !== undefined && c.frame !== null ? `跳至 ${c.frame}f →` : isMultiFrame ? '展开通道 →' : '定位 →';
                    const conflictBtnLabel =
                      conflict?.reason === 'changed_by_agent'
                        ? '后续已改'
                        : conflict?.reason === 'unkeyed_draft'
                          ? '有草稿'
                          : '已手改';
                    return `<div class="agent-change-entry">
                      <div class="agent-change-row">
                        <button class="agent-change-item" data-jump-msg="${mi}" data-jump-idx="${idx}">
                          <span>${c.label}</span><small>${jumpBadge}</small>
                        </button>
                        ${
                          m.before
                            ? c.restored
                              ? `<button class="agent-change-restore is-done" disabled>已恢复</button>`
                              : conflict
                                ? `<button class="agent-change-restore is-blocked" disabled title="不可直接恢复：${escapeAttr(conflict.detail)}">${conflictBtnLabel}</button>`
                                : `<button class="agent-change-restore" data-restore-msg="${mi}" data-restore-idx="${idx}" title="只恢复这一处，保留本轮其他改动">恢复</button>`
                            : ''
                        }
                      </div>
                      ${
                        isMultiFrame
                          ? `<div class="agent-frame-chips">
                              <span>可选跳转帧（保留当前帧不盲猜）：</span>
                              ${c.frames.map((f) => `<button type="button" class="agent-frame-chip" data-jump-msg="${mi}" data-jump-idx="${idx}" data-jump-frame="${f}">${f}f</button>`).join('')}
                            </div>`
                          : ''
                      }
                      ${
                        conflict
                          ? `<div class="agent-change-note">不可恢复：${conflict.detail}</div>`
                          : ''
                      }
                    </div>`;
                  })
                  .join('')}
              </div>
              ${
                m.before
                  ? `<div class="agent-run-actions">
                      <button class="btn-mini" data-compare-msg="${mi}" aria-pressed="${state.compareBefore?.msgIdx === mi ? 'true' : 'false'}">
                        ${state.compareBefore?.msgIdx === mi ? '切回改后画面' : '对比改前画面'}
                      </button>
                      <button class="btn-mini" data-undo-run="${mi}" ${allBlockedOrRestored ? 'disabled' : ''}>撤销本轮</button>
                    </div>`
                  : ''
              }`
            : ''
        }
      </div>`;
    })
    .join('');

  feed.querySelectorAll('.agent-change-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      const m = state.agentMessages[Number(btn.dataset.jumpMsg)];
      const c = m?.changes[Number(btn.dataset.jumpIdx)];
      if (c) focusAgentChangeTarget(c, null);
    });
  });

  feed.querySelectorAll('.agent-frame-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      const m = state.agentMessages[Number(btn.dataset.jumpMsg)];
      const c = m?.changes[Number(btn.dataset.jumpIdx)];
      if (c) focusAgentChangeTarget(c, Number(btn.dataset.jumpFrame));
    });
  });

  feed.querySelectorAll('[data-restore-msg]').forEach((btn) => {
    btn.addEventListener('click', () => {
      restoreSingleAgentChange(Number(btn.dataset.restoreMsg), Number(btn.dataset.restoreIdx));
    });
  });

  feed.querySelectorAll('[data-compare-msg]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mi = Number(btn.dataset.compareMsg);
      const m = state.agentMessages[mi];
      if (!m?.before) return;
      if (state.compareBefore?.msgIdx === mi) {
        state.compareBefore = null;
        toast('已切回当前改后画面');
      } else {
        state.compareBefore = { msgIdx: mi, channels: m.before.channels, baseValues: m.before.baseValues };
        toast('正在同机位对比改前画面（再点一次切回改后）');
      }
      renderAll();
    });
  });

  feed.querySelectorAll('[data-undo-run]').forEach((btn) => {
    btn.addEventListener('click', () => undoAllAgentChanges(Number(btn.dataset.undoRun)));
  });

  feed.scrollTop = feed.scrollHeight;
}

function runAgentDemo(kind, customPrompt) {
  state.compareBefore = null;
  if (kind === 'custom') {
    state.agentMessages.push({ role: 'user', text: customPrompt });
    state.agentMessages.push({
      role: 'assistant',
      text: '当前为静态交互原型（未接入真实 LLM）。请点击下方 3 个预设案例，完整体验「分镜隔离写入、同机位改前对比、单条局部恢复与冲突保护、多帧定位与自由帧无 P8 报错」交互闭环。',
    });
    renderAgent();
    return;
  }

  pushUndo();
  state.agentHits.clear();
  state.agentRunSeq += 1;
  const runId = `run_${state.agentRunSeq}`;
  const runLabel = `第 ${state.agentRunSeq} 轮助手`;

  if (kind === 'backlight') {
    const touched = ['light_rim:light.intensity', 'light_rim:light.color', 'hero:pose.leftUpperArm', 'scene:render.exposure_ev'];
    const before = snapshotChannelsAndBases(touched);
    state.agentMessages.push({ role: 'user', text: '只把分镜 2 改成暖色逆光剪影（860 cd），同时略抬主角左臂，镜头 1 和 3 保持原样。' });
    upsertShotIsolatedKey('light_rim:light.intensity', 30, 860, { label: '灯光强度 (cd)', kind: 'number' }, 'ease_in_out');
    upsertShotIsolatedKey('light_rim:light.color', 30, '#ff8e3c', { label: '灯光颜色', kind: 'color' }, 'ease_in_out');
    upsertShotIsolatedKey('hero:pose.leftUpperArm', 30, [0, 0, 118], { label: '骨骼 · 左上臂旋转', kind: 'vec3' }, 'ease_in_out');
    upsertShotIsolatedKey('scene:render.exposure_ev', 30, -0.6, { label: '全局曝光 (EV)', kind: 'number' }, 'ease_in_out');
    const afterRev = recordUnitMutation(touched, { actor: 'agent', runId, detail: `${runLabel}修改了第 30f 逆光与姿态` });
    ['light_rim', ...touched, 'hero', 'scene'].forEach((k) => state.agentHits.add(k));
    state.agentMessages.push({
      role: 'assistant',
      runId,
      afterRev,
      before,
      text: '已按「只改分镜 2」分镜隔离规则修改第 30 帧（镜头 1 与镜头 3 求值严格不变；聚光强度 860 cd 在合法上限 1000 cd 内）。你可以先「对比改前画面」，或点击单条「恢复」体验保留逆光灯、只撤回左臂：',
      changes: [
        { shortName: '逆光轮廓灯', label: '逆光轮廓灯 · 860 cd / #ff8e3c', frame: 30, objId: 'light_rim', tab: 'data', channels: ['light_rim:light.intensity', 'light_rim:light.color'], units: ['object:light_rim:content'], afterRev },
        { shortName: '主角左臂姿态', label: '女素体 · 左上臂抬高至 118°', frame: 30, objId: 'hero', tab: 'pose', bone: 'leftUpperArm', channels: ['hero:pose.leftUpperArm'], units: ['object:hero:content'], afterRev },
        { shortName: '全局曝光', label: '全局曝光 · 压暗至 -0.6 EV（全局）', frame: 30, objId: null, tab: 'render', channels: ['scene:render.exposure_ev'], units: ['render'], afterRev },
      ],
    });
    setFrame(30);
  } else if (kind === 'freekf') {
    const touched = ['hero:pose.leftUpperArm', 'light_rim:light.intensity'];
    const before = snapshotChannelsAndBases(touched);
    state.agentMessages.push({ role: 'user', text: '在第 45 帧插一帧过渡缓动关键帧，让抬臂和灯光在镜头 2 到镜头 3 之间有个停顿呼吸感。' });
    upsertKey('hero:pose.leftUpperArm', 45, [0, 0, 82], { label: '骨骼 · 左上臂旋转', kind: 'vec3' }, 'ease_in_out');
    upsertKey('light_rim:light.intensity', 45, 760, { label: '灯光强度 (cd)', kind: 'number' }, 'ease_in_out');
    const afterRev = recordUnitMutation(touched, { actor: 'agent', runId, detail: `${runLabel}在第 45f 新增过渡关键帧` });
    ['hero', 'hero:pose.leftUpperArm', 'light_rim', 'light_rim:light.intensity'].forEach((k) => state.agentHits.add(k));
    state.agentMessages.push({
      role: 'assistant',
      runId,
      afterRev,
      before,
      text: '已在自由帧 45f 插入缓入缓出关键帧（自由过渡作用域，无需新建分镜，也不受旧 P8 约束限制）。按 Space 即可预览呼吸感过渡：',
      changes: [
        { shortName: '主角左臂 45f', label: '女素体 · 左上臂 @ 45f (缓入缓出)', frame: 45, objId: 'hero', tab: 'pose', bone: 'leftUpperArm', channels: ['hero:pose.leftUpperArm'], units: ['object:hero:content'], afterRev },
        { shortName: '轮廓灯强度 45f', label: '逆光轮廓灯 · 760 cd @ 45f', frame: 45, objId: 'light_rim', tab: 'data', channels: ['light_rim:light.intensity'], units: ['object:light_rim:content'], afterRev },
      ],
    });
    setFrame(45);
  } else if (kind === 'sunset') {
    const touched = ['scene:world.sun_elevation'];
    const before = snapshotChannelsAndBases(touched);
    state.agentMessages.push({ role: 'user', text: '让世界环境的太阳从 0f 到 60f 渐落到低角度黄昏。' });
    upsertKey('scene:world.sun_elevation', 0, 48, { label: '太阳高度 (°)', kind: 'number' }, 'ease_in_out');
    upsertKey('scene:world.sun_elevation', 60, 6, { label: '太阳高度 (°)', kind: 'number' }, 'ease_in_out');
    const afterRev = recordUnitMutation(touched, { actor: 'agent', runId, detail: `${runLabel}修改了太阳高度 0f/60f 通道` });
    ['scene', 'scene:world.sun_elevation'].forEach((k) => state.agentHits.add(k));
    state.agentMessages.push({
      role: 'assistant',
      runId,
      afterRev,
      before,
      text: '已写入场景级「世界环境 · 太阳高度」通道（0f: 48° → 60f: 6°，缓入缓出）。本条涉及多个帧：点击条目主按钮将保留当前帧与物件选区、展开通道；点击下方 0f / 60f 按钮可直达对应帧：',
      changes: [
        {
          shortName: '太阳高度',
          label: '世界环境 · 太阳高度 48° → 6°（全局 · 多帧）',
          frame: null,
          frames: [0, 60],
          objId: null,
          tab: 'world',
          channels: ['scene:world.sun_elevation'],
          units: ['environment'],
          afterRev,
        },
      ],
    });
    state.propsTab = 'world';
    setFrame(60);
  }
}

// ── 15. 实时播放循环（24fps 轻量帧刷新 + 零丢稿草稿暂存保护） ──────────────────
let playRAF = null;
let lastTick = 0;

function togglePlay() {
  if (state.playing) stopPlay();
  else startPlay();
}

function updatePlaybackTick() {
  renderViewport();
  const inp = document.getElementById('input-frame');
  if (inp && document.activeElement !== inp) inp.value = state.frame;
  const px = state.zoom;
  const leftPx = `${20 + state.frame * px}px`;
  const cap = document.getElementById('ds-playhead-cap');
  const line = document.getElementById('ds-playhead-line');
  if (cap) { cap.style.left = leftPx; cap.textContent = String(state.frame); }
  if (line) line.style.left = leftPx;
  document.querySelectorAll('.shot-pill').forEach((p) => {
    p.classList.toggle('is-current', Number(p.dataset.shotFrame) === state.frame);
  });
}

function startPlay() {
  state.compareBefore = null;
  const srcFrame = state.frame;
  if (stashCurrentDirty()) {
    toast(`已暂存第 ${srcFrame} 帧未记录修改，暂停回到该帧将自动还原`);
  }
  state.baseline = {};
  state.playing = true;
  lastTick = performance.now();
  const playBtn = document.getElementById('btn-play');
  playBtn.setAttribute('aria-pressed', 'true');
  playBtn.innerHTML = `<span class="i">${iconSVG('pause')}</span>`;
  renderStatusBar();
  const loop = (now) => {
    if (!state.playing) return;
    const stepMs = 1000 / state.fps;
    if (now - lastTick >= stepMs) {
      const advance = Math.max(1, Math.floor((now - lastTick) / stepMs));
      lastTick = now;
      let next = state.frame + advance;
      if (next > state.endFrame) next = state.startFrame;
      state.frame = next;
      updatePlaybackTick();
    }
    playRAF = requestAnimationFrame(loop);
  };
  playRAF = requestAnimationFrame(loop);
}

function stopPlay() {
  if (!state.playing) return;
  state.playing = false;
  cancelAnimationFrame(playRAF);
  const restored = restoreDraftForFrame(state.frame);
  if (restored > 0) {
    toast(`已无损还原第 ${state.frame} 帧 ${restored} 项未记录的手工修改`);
  }
  renderAll();
}

// ── 16. 浮层菜单（捕获阶段点击外部必关 + 视口防溢出） & Tab 模式轮盘 ──────
function clearPopupAnchor() {
  if (popupAnchorEl) {
    popupAnchorEl.classList.remove('is-open');
    if (popupAnchorEl.hasAttribute('aria-expanded')) popupAnchorEl.setAttribute('aria-expanded', 'false');
    popupAnchorEl = null;
  }
}

function closeOverlays() {
  document.getElementById('popup-root').innerHTML = '';
  document.getElementById('wheel-root').innerHTML = '';
  document.getElementById('modal-root').innerHTML = '';
  clearPopupAnchor();
  wheelState = { phase: 'closed' };
}

function showPopup(x, y, items, anchorEl = null, opts = {}) {
  document.getElementById('popup-root').innerHTML = '';
  clearPopupAnchor();
  popupAnchorEl = anchorEl;
  if (anchorEl) {
    anchorEl.classList.add('is-open');
    if (anchorEl.hasAttribute('aria-expanded')) anchorEl.setAttribute('aria-expanded', 'true');
  }
  const root = document.getElementById('popup-root');
  const menu = document.createElement('div');
  menu.className = 'popup-menu';
  menu.setAttribute('role', 'menu');
  if (opts.minWidth) menu.style.minWidth = `${opts.minWidth}px`;
  items.forEach((it) => {
    if (it === 'sep') {
      const sep = document.createElement('div');
      sep.className = 'popup-sep';
      menu.appendChild(sep);
      return;
    }
    if (it.header) {
      const lbl = document.createElement('div');
      lbl.className = 'popup-label';
      lbl.textContent = it.label;
      menu.appendChild(lbl);
      return;
    }
    const b = document.createElement('button');
    b.className = `popup-item ${it.active ? 'is-active' : ''}`;
    b.setAttribute('role', 'menuitem');
    if (it.disabled) b.disabled = true;
    const checkHTML = it.checked !== undefined ? `<span class="check">${it.checked ? '●' : ''}</span>` : '';
    const subText = it.disabled && it.hint ? it.hint : (it.sub || '');
    const hintHTML = subText ? `<span class="item-hint">${subText}</span>` : '';
    b.innerHTML = `${checkHTML}<span class="item-text"><span>${it.label}</span>${hintHTML}</span>${it.sc ? `<span class="sc">${it.sc}</span>` : ''}`;
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      document.getElementById('popup-root').innerHTML = '';
      clearPopupAnchor();
      it.run?.();
    });
    menu.appendChild(b);
  });
  root.appendChild(menu);

  // 实测真实宽高后智能防溢出（底部空间不足时自动向上翻折）
  const r = menu.getBoundingClientRect();
  const left = Math.max(8, Math.min(x, window.innerWidth - r.width - 8));
  let top = y;
  if (y + r.height > window.innerHeight - 8) {
    top = Math.max(8, y - r.height);
  }
  top = Math.max(8, Math.min(top, window.innerHeight - r.height - 8));
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
}

// Tab 模式轮盘：完全对齐旧 modes.ts（左=物体、右=面编辑、上=姿态；按住甩选松开生效 / 轻按常亮）
let lastPointer = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
let wheelState = { phase: 'closed' }; // { phase: 'pressed'|'lit', cx, cy, at, modes, hover }
const WHEEL_DIRS = { object: { dx: -94, dy: 0 }, face: { dx: 94, dy: 0 }, pose: { dx: 0, dy: -74 } };

function pointedWheelMode(cx, cy, px, py, modes) {
  const dx = px - cx, dy = py - cy;
  if (Math.hypot(dx, dy) < 24) return null;
  const dir = Math.abs(dx) >= Math.abs(dy) ? (dx < 0 ? 'object' : 'face') : dy < 0 ? 'pose' : null;
  return modes.find((m) => m.id === dir)?.id ?? null;
}

function renderModeWheel() {
  const root = document.getElementById('wheel-root');
  if (wheelState.phase === 'closed') {
    root.innerHTML = '';
    return;
  }
  const { cx, cy, modes, hover } = wheelState;
  root.innerHTML = `
    <div class="wheel-backdrop">
      <div class="wheel-center" style="left:${cx}px;top:${cy}px">Tab</div>
      ${modes
        .map((m) => {
          const o = WHEEL_DIRS[m.id] || { dx: 0, dy: 74 };
          return `<button class="wheel-btn ${state.mode === m.id ? 'is-current' : ''} ${hover === m.id ? 'is-hover' : ''}" data-wmode="${m.id}" style="left:${cx + o.dx}px;top:${cy + o.dy}px">${m.label}</button>`;
        })
        .join('')}
    </div>
  `;
  const bd = root.querySelector('.wheel-backdrop');
  bd.addEventListener('pointermove', (e) => {
    const h = pointedWheelMode(cx, cy, e.clientX, e.clientY, modes);
    if (h !== wheelState.hover) {
      wheelState.hover = h;
      bd.querySelectorAll('[data-wmode]').forEach((b) => b.classList.toggle('is-hover', b.dataset.wmode === h));
    }
  });
  bd.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const b = e.target.closest('[data-wmode]');
    const picked = b?.dataset.wmode || pointedWheelMode(cx, cy, e.clientX, e.clientY, modes);
    closeOverlays();
    if (picked) setMode(picked);
  });
}

function handleTabDown() {
  if (wheelState.phase === 'lit') {
    closeOverlays();
    return;
  }
  if (wheelState.phase !== 'closed') return;
  closeOverlays();
  const obj = getObj(state.activeObjId);
  const modes = availableModesFor(obj);
  const cx = Math.max(130, Math.min(window.innerWidth - 130, lastPointer.x));
  const cy = Math.max(120, Math.min(window.innerHeight - 120, lastPointer.y));
  wheelState = { phase: 'pressed', cx, cy, at: performance.now(), modes, hover: null };
  renderModeWheel();
}

function handleTabUp() {
  if (wheelState.phase !== 'pressed') return;
  if (performance.now() - wheelState.at < 220) {
    wheelState.phase = 'lit';
  } else {
    const target = wheelState.hover;
    closeOverlays();
    if (target) setMode(target);
  }
}

// 快捷键速查弹窗（对齐旧 ShortcutSheet.tsx）
function openShortcutSheet() {
  const root = document.getElementById('modal-root');
  if (root.querySelector('.shortcut-modal')) { root.innerHTML = ''; return; }
  const groups = [
    {
      title: '视口导航（鼠标 & 触控板）',
      rows: [
        ['环绕视角（鼠标）', '中键拖动 / Alt+左键'],
        ['平移视角（鼠标）', 'Shift + 中键拖动'],
        ['推拉缩放（鼠标）', '滚轮 / Ctrl + 中键'],
        ['环绕视角（触控板）', '双指滑动'],
        ['平移视角（触控板）', 'Shift + 双指滑动'],
        ['推拉缩放（触控板）', '双指捏合 / Ctrl+双指'],
        ['导航设备三档切换', '视图菜单 / 状态栏'],
        ['前 / 右 / 顶 / 相机 / 全部', '1 / 3 / 7 / 0 / Home'],
        ['聚焦选中物件', '.'],
      ],
    },
    {
      title: '选择与物件编辑',
      rows: [
        ['选中 / 加选', '左键 / Shift+左键'],
        ['框选物件（默认工具）', '左键空白拖动'],
        ['切换框选 / 调整', 'W'],
        ['移动 / 旋转 / 缩放', 'G / R / S（X/Y/Z 锁轴）'],
        ['复制 / 删除 / 重命名', '⇧D / X / F2'],
        ['隐藏 / 全部显示', 'H / Alt+H'],
      ],
    },
    {
      title: '模式与姿态',
      rows: [
        ['模式轮盘（长按甩选 / 轻按）', 'Tab'],
        ['物体 / 姿态 / 面右键菜单', '视口右键'],
        ['复制 / 镜像粘贴姿态', '⌘C / ⇧⌘V'],
        ['清除骨骼旋转 / 位移', 'Alt+R / Alt+G'],
        ['开关 T 工具条 / N 精调', 'T / N'],
      ],
    },
    {
      title: '时间线与摄影表',
      rows: [
        ['实时 24fps 播放 / 暂停', 'Space'],
        ['上一帧 / 下一帧', '← / →'],
        ['插入 / 删除关键帧', 'I / Alt+I'],
        ['切换 5 档插值（选中帧）', 'T / 右键'],
        ['框选 / 挪动 / 复制 / 删除帧', '拖动 / ⇧D / X'],
        ['平移 / 缩放时间轴', '中键拖动 / ⌘+滚轮'],
      ],
    },
  ];
  root.innerHTML = `
    <div class="modal-backdrop" id="shortcut-bd">
      <div class="shortcut-modal" role="dialog" aria-label="快捷键速查">
        <div class="shortcut-head">
          <h3>快捷键与手势速查（对齐 Blender 4.x 与旧 3D 编辑器）</h3>
          <button class="btn-icon" id="btn-close-sheet"><span class="i">${iconSVG('x')}</span></button>
        </div>
        <div class="shortcut-body">
          ${groups
            .map(
              (g) => `<div class="shortcut-group">
                <h4>${g.title}</h4>
                ${g.rows.map(([lbl, key]) => `<div class="shortcut-row"><span>${lbl}</span><kbd>${key}</kbd></div>`).join('')}
              </div>`
            )
            .join('')}
        </div>
      </div>
    </div>
  `;
  root.querySelector('#shortcut-bd').addEventListener('click', (e) => {
    if (e.target.id === 'shortcut-bd' || e.target.closest('#btn-close-sheet')) root.innerHTML = '';
  });
}

function openScreenshotPreview() {
  const canvas = document.getElementById('vp-canvas');
  const dataUrl = canvas.toDataURL('image/png');
  const root = document.getElementById('modal-root');
  root.innerHTML = `
    <div class="modal-backdrop" id="shot-bd">
      <div class="shortcut-modal" style="width:min(560px, calc(100vw - 32px))" role="dialog" aria-label="视口截图">
        <div class="shortcut-head">
          <h3>视口截图预览</h3>
          <button class="btn-icon" id="btn-close-shot"><span class="i">${iconSVG('x')}</span></button>
        </div>
        <div style="padding:14px;display:flex;flex-direction:column;gap:10px">
          <img src="${dataUrl}" alt="视口截图" style="width:100%;border-radius:6px;border:1px solid var(--line-2);background:#000" />
          <div style="display:flex;justify-content:flex-end;gap:8px">
            <a class="btn" href="${dataUrl}" download="scene-viewport.png">下载 PNG</a>
            <button class="btn btn-primary" id="btn-place-shot">放入创意画布</button>
          </div>
        </div>
      </div>
    </div>
  `;
  root.querySelector('#shot-bd').addEventListener('click', (e) => {
    if (e.target.id === 'shot-bd' || e.target.closest('#btn-close-shot')) root.innerHTML = '';
  });
  root.querySelector('#btn-place-shot').addEventListener('click', () => {
    root.innerHTML = '';
    toast('已将当前视口截图放入创意画布');
  });
}

// ── 17. 视口交互（严格 Blender：中键/Alt+左键环绕平移缩放，左键点选与框选，右键菜单，拖放资产） ──
function startModalTransform(kind) {
  if (state.mode !== 'object') {
    if (state.mode === 'pose' && kind === 'scale') return toast('骨骼不能缩放');
    return toast('姿态模式请直接拖动视口骨骼手柄，或在左侧属性栏微调');
  }
  const obj = getObj(state.activeObjId);
  if (!obj) return toast('请先选中物件');
  if (obj.locked) return toast(`「${obj.name}」已锁定，先在大纲解锁`);
  pushUndo();
  modalTransform = {
    kind,
    axis: null,
    objId: obj.id,
    startX: lastPointer.x,
    startY: lastPointer.y,
    origPos: [...evalAt(`${obj.id}:transform.pos`)],
    origRot: [...evalAt(`${obj.id}:transform.rot`)],
    origScale: [...evalAt(`${obj.id}:transform.scale`)],
  };
  renderViewport();
  renderStatusBar();
}

function updateModalTransform(clientX, clientY) {
  if (!modalTransform) return;
  const m = modalTransform;
  const dx = clientX - m.startX;
  const dy = clientY - m.startY;
  if (m.kind === 'grab') {
    const next = [...m.origPos];
    if (m.axis === 'x') next[0] = +(m.origPos[0] + dx * 0.015).toFixed(2);
    else if (m.axis === 'y') next[1] = +(m.origPos[1] - dy * 0.015).toFixed(2);
    else if (m.axis === 'z') next[2] = +(m.origPos[2] + dy * 0.015).toFixed(2);
    else {
      next[0] = +(m.origPos[0] + dx * 0.014).toFixed(2);
      next[2] = +(m.origPos[2] + dy * 0.014).toFixed(2);
    }
    editAnimatable(`${m.objId}:transform.pos`, next, { label: '位置', kind: 'vec3' }, { keepPropsDOM: false });
  } else if (m.kind === 'rotate') {
    const next = [...m.origRot];
    const axIdx = m.axis === 'x' ? 0 : m.axis === 'z' ? 2 : 1;
    next[axIdx] = Math.round(m.origRot[axIdx] + dx * 0.6);
    editAnimatable(`${m.objId}:transform.rot`, next, { label: '旋转', kind: 'vec3' }, { keepPropsDOM: false });
  } else if (m.kind === 'scale') {
    const f = Math.max(0.15, +(1 + dx * 0.005).toFixed(2));
    const next = m.origScale.map((v, i) => {
      if (m.axis && ['x', 'y', 'z'][i] !== m.axis) return v;
      return +(v * f).toFixed(2);
    });
    editAnimatable(`${m.objId}:transform.scale`, next, { label: '缩放', kind: 'vec3' }, { keepPropsDOM: false });
  }
}

function finishModalTransform(commit) {
  if (!modalTransform) return;
  const m = modalTransform;
  modalTransform = null;
  if (!commit) {
    undo();
    toast('已取消变换');
  } else {
    toast('已确认变换');
    renderAll();
  }
}

function bindViewportInteractions() {
  const stage = document.getElementById('vp-stage');
  const canvas = document.getElementById('vp-canvas');
  const marqueeEl = document.getElementById('vp-marquee');
  const dropHintEl = document.getElementById('vp-drop-hint');

  // 禁止中键自动滚屏图标
  canvas.addEventListener('auxclick', (e) => { if (e.button === 1) e.preventDefault(); });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  // 接收来自资产浏览器与姿态架的拖拽（模型半透明虚影 / 材质实时预览套色 / 姿态实时预览与骨骼适配校验）
  stage.addEventListener('dragover', (e) => {
    if ((!draggedAsset && !draggedPose) || !lastCamBasis) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    if (draggedPose) {
      const mirror = draggedPose.mirror || e.altKey;
      const hitId = hitTestObjectAt(px, py);
      const hitObj = hitId ? getObj(hitId) : null;
      if (hitObj) {
        const chk = checkPoseCompatibility(hitObj, draggedPose.preset);
        dropPreview = { kind: 'pose', preset: draggedPose.preset, mirror, targetObjId: hitObj.id, ok: chk.ok, message: chk.message };
        if (chk.ok) {
          // 命中兼容角色：隐藏浮标，在角色本体上直接实时预览新姿态，零遮挡视野
          updateDragPill(e.clientX, e.clientY, false);
          dropHintEl.textContent = `松开将${mirror ? '镜像' : ''}姿态「${draggedPose.preset.name}」套用到「${hitObj.name}」（按住 Alt 可镜像）`;
          dropHintEl.classList.remove('is-error');
        } else {
          updateDragPill(e.clientX, e.clientY, true);
          dropHintEl.textContent = `无法套用：${chk.message}`;
          dropHintEl.classList.add('is-error');
        }
      } else {
        dropPreview = { kind: 'pose', preset: draggedPose.preset, mirror, targetObjId: null, ok: false };
        updateDragPill(e.clientX, e.clientY, true);
        dropHintEl.textContent = `将姿态「${draggedPose.preset.name}」拖到带「${draggedPose.preset.rigLabel || '标准人形'}」骨骼的物件上（也可拖至左侧大纲）`;
        dropHintEl.classList.remove('is-error');
      }
      dropHintEl.hidden = false;
      renderViewport();
      return;
    }
    if (draggedAsset.kind === 'model') {
      const ground = lastCamBasis.screenToGround(px, py);
      dropPreview = { kind: 'model', asset: draggedAsset, pos: ground, label: draggedAsset.name };
      // 模型已进入 3D 视口：彻底隐藏指针浮标，完全用半透明 3D 虚影模型指示落点，零遮挡视野
      updateDragPill(e.clientX, e.clientY, false);
      dropHintEl.textContent = `松开放置「${draggedAsset.name}」到地面 (${ground[0]}, ${ground[2]})`;
      dropHintEl.classList.remove('is-error');
      dropHintEl.hidden = false;
    } else {
      const hitId = hitTestObjectAt(px, py);
      const hitObj = hitId ? getObj(hitId) : null;
      const ok = !!hitObj?.materials?.length;
      dropPreview = { kind: 'material', asset: draggedAsset, targetObjId: ok ? hitObj.id : null, label: draggedAsset.name };
      updateDragPill(e.clientX, e.clientY, true);
      dropHintEl.textContent = ok
        ? `松开将「${draggedAsset.name}」套用到「${hitObj.name}」`
        : '把材质拖到带材质的 3D 物件上，或拖到左侧材质面板槽位';
      dropHintEl.classList.remove('is-error');
      dropHintEl.hidden = false;
    }
    renderViewport();
  });

  stage.addEventListener('dragleave', (e) => {
    if (e.relatedTarget instanceof Node && stage.contains(e.relatedTarget)) return;
    dropPreview = null;
    dropHintEl.hidden = true;
    dropHintEl.classList.remove('is-error');
    renderViewport();
  });

  stage.addEventListener('drop', (e) => {
    if ((!draggedAsset && !draggedPose) || !lastCamBasis) return;
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    if (draggedPose) {
      const { preset, mirror } = draggedPose;
      const useMirror = mirror || e.altKey;
      draggedPose = null;
      dropPreview = null;
      updateDragPill(0, 0, false);
      dropHintEl.hidden = true;
      dropHintEl.classList.remove('is-error');
      document.querySelectorAll('.shelf-card.is-dragging').forEach((n) => n.classList.remove('is-dragging'));
      const hitId = hitTestObjectAt(px, py);
      const hitObj = hitId ? getObj(hitId) : null;
      if (!hitObj) {
        toast('未命中具体物件：请把姿态拖到带骨骼角色上，或点「套用姿态…」搜索选择目标', 'warn');
        renderViewport();
        return;
      }
      const chk = checkPoseCompatibility(hitObj, preset);
      if (!chk.ok) {
        toast(chk.message, 'warn');
        renderViewport();
        return;
      }
      applyPosePresetToObject(preset, hitObj.id, useMirror);
      return;
    }
    const asset = draggedAsset;
    draggedAsset = null;
    dropPreview = null;
    updateDragPill(0, 0, false);
    dropHintEl.hidden = true;
    dropHintEl.classList.remove('is-error');
    document.querySelectorAll('.shelf-card.is-dragging').forEach((n) => n.classList.remove('is-dragging'));
    if (asset.kind === 'model') {
      const ground = lastCamBasis.screenToGround(px, py);
      placeModelAsset(asset, ground);
    } else {
      const hitId = hitTestObjectAt(px, py);
      const hitObj = hitId ? getObj(hitId) : null;
      if (hitObj?.materials?.length) {
        applyMaterialAssetToObject(asset, hitObj.id, 0);
      } else {
        toast('请把材质拖到具体的 3D 物件（女素体 / 石灯笼等）或左侧材质槽上');
        renderViewport();
      }
    }
  });

  // 鼠标按下交互（严格遵循 Blender 2.80+ 与旧 Viewport.tsx）
  canvas.addEventListener('pointerdown', (e) => {
    if (modalTransform) {
      e.preventDefault();
      if (e.button === 0) finishModalTransform(true);
      else if (e.button === 2) finishModalTransform(false);
      return;
    }

    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;

    // 1. 中键 OR Alt+左键 => 视角导航（环绕 / Shift平移 / Ctrl缩放）
    if (e.button === 1 || (e.button === 0 && e.altKey)) {
      e.preventDefault();
      if (state.cameraView) {
        state.cameraView = false;
        renderViewportHeader();
      }
      const mode = e.shiftKey ? 'pan' : (e.ctrlKey || e.metaKey) ? 'dolly' : 'orbit';
      const sx = e.clientX, sy = e.clientY;
      const oYaw = state.orbit.yaw, oPitch = state.orbit.pitch, oDist = state.orbit.dist;
      const oTarget = [...state.orbit.target];
      const basis = lastCamBasis || computeCameraBasis(rect.width, rect.height);
      const panScale = oDist * 0.0022;
      canvas.style.cursor = mode === 'pan' ? 'grabbing' : 'move';
      const onMove = (ev) => {
        const dx = ev.clientX - sx;
        const dy = ev.clientY - sy;
        if (mode === 'orbit') {
          // 精确对齐 Blender：右拖镜头左转（物体右旋），下拖镜头上抬（俯视更多顶面）
          state.orbit.yaw = oYaw - dx * 0.008;
          state.orbit.pitch = Math.max(-0.42, Math.min(1.48, oPitch + dy * 0.007));
        } else if (mode === 'pan') {
          // 右拖画面右移 -> 目标点沿相机右向负方向移动；下拖画面下移 -> 目标点沿相机上向正方向移动
          state.orbit.target = [
            +(oTarget[0] - basis.right[0] * dx * panScale + basis.up[0] * dy * panScale).toFixed(3),
            +(oTarget[1] - basis.right[1] * dx * panScale + basis.up[1] * dy * panScale).toFixed(3),
            +(oTarget[2] - basis.right[2] * dx * panScale + basis.up[2] * dy * panScale).toFixed(3),
          ];
        } else {
          state.orbit.dist = Math.max(1.8, Math.min(16, oDist + dy * 0.02));
        }
        renderViewport();
      };
      const onUp = () => {
        canvas.style.cursor = 'default';
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      return;
    }

    // 2. 右键 => 上下文菜单（物体/空白添加/姿态/面编辑）
    if (e.button === 2) {
      e.preventDefault();
      if (state.mode === 'pose') {
        showPopup(e.clientX, e.clientY, buildPoseMenuItems());
      } else if (state.mode === 'face') {
        showPopup(e.clientX, e.clientY, buildFaceMenuItems());
      } else {
        const hitId = hitTestObjectAt(px, py);
        if (hitId) {
          if (!state.selectedObjIds.has(hitId)) {
            selectObjects([hitId], hitId);
            renderAll();
          }
          openObjectContextMenu(e.clientX, e.clientY);
        } else {
          const ground = lastCamBasis?.screenToGround(px, py) || [0, 0, 0];
          openViewportMenu('add', e.clientX, e.clientY, null, ground);
        }
      }
      return;
    }

    if (e.button !== 0) return;

    // 3. 左键点击右上角坐标轴 Gizmo 切换标准视图
    if (state.overlays) {
      const hitHead = [...gizmoHeads].reverse().find((h) => Math.hypot(px - h.x, py - h.y) <= 11);
      if (hitHead) {
        setPresetView(hitHead.view);
        return;
      }
    }

    // 4. 姿态模式：左键选骨骼 / 拖手腕 IK / 点空白清空骨骼选区（绝不误转视角！）
    if (state.mode === 'pose') {
      let best = null, bestD = 26;
      for (const b of boneScreenPts) {
        const dEnd = Math.hypot(px - b.b.x, py - b.b.y);
        const dMid = Math.hypot(px - b.midX, py - b.midY);
        const d = Math.min(dEnd, dMid);
        if (d < bestD) { bestD = d; best = { b, isHandle: b.ikHandle && dEnd < 20 }; }
      }
      if (!best) {
        if (!e.shiftKey) state.selectedBones.clear();
        renderViewport();
        renderStatusBar();
        return;
      }
      const rigId = best.b.objId;
      state.activeBone = best.b.id;
      if (e.shiftKey) {
        if (state.selectedBones.has(best.b.id)) state.selectedBones.delete(best.b.id);
        else state.selectedBones.add(best.b.id);
      } else {
        state.selectedBones = new Set([best.b.id]);
      }
      renderProperties();
      renderNPanel();
      renderViewport();
      renderStatusBar();

      if (best.isHandle || state.tool === 'ik' || state.tool === 'fk' || state.tool === 'hips') {
        const isLeft = best.b.id.startsWith('left');
        const upperId = isLeft ? `${rigId}:pose.leftUpperArm` : `${rigId}:pose.rightUpperArm`;
        const lowerId = isLeft ? `${rigId}:pose.leftLowerArm` : `${rigId}:pose.rightLowerArm`;
        const startY = e.clientY, startX = e.clientX;
        const origUp = [...evalAt(upperId)];
        const origLo = [...evalAt(lowerId)];
        const origHips = [...evalAt(`${rigId}:pose.hipsPos`)];
        const origSingle = [...evalAt(`${rigId}:pose.${best.b.id}`)];
        let pushed = false;
        const onMove = (ev) => {
          const dy = startY - ev.clientY;
          const dx = ev.clientX - startX;
          if (!pushed && Math.hypot(dx, dy) < 4) return;
          if (!pushed) { pushed = true; pushUndo(); }
          if (state.tool === 'hips') {
            const nextH = [+(origHips[0] + dx * 0.003).toFixed(2), +(Math.max(-0.4, Math.min(0.3, origHips[1] + dy * 0.003))).toFixed(2), origHips[2]];
            editAnimatable(`${rigId}:pose.hipsPos`, nextH, { label: '骨骼 · 骨盆位移', kind: 'vec3' });
          } else if (best.b.id.includes('Arm')) {
            const nextUp = [origUp[0], origUp[1], Math.max(-90, Math.min(165, Math.round(origUp[2] + (isLeft ? dy : -dy) * 0.7)))];
            const nextLo = [origLo[0], origLo[1], Math.max(-130, Math.min(130, Math.round(origLo[2] + dx * 0.6)))];
            editAnimatable(upperId, nextUp, { label: `骨骼 · ${isLeft ? '左上臂' : '右上臂'}旋转`, kind: 'vec3' });
            editAnimatable(lowerId, nextLo, { label: `骨骼 · ${isLeft ? '左前臂' : '右前臂'}旋转`, kind: 'vec3' });
          } else {
            const next = [origSingle[0], origSingle[1], Math.max(-45, Math.min(45, Math.round(origSingle[2] + dx * 0.45)))];
            editAnimatable(`${rigId}:pose.${best.b.id}`, next, { label: `骨骼 · ${BONE_LABELS[best.b.id]}旋转`, kind: 'vec3' });
          }
        };
        const onUp = () => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      }
      return;
    }

    // 5. 面编辑模式：左键单击选面片 / 拖动框选面片
    if (state.mode === 'face') {
      const sx = e.clientX, sy = e.clientY;
      let dragging = false;
      const onMove = (ev) => {
        if (!dragging && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return;
        dragging = true;
        const l = Math.min(sx, ev.clientX) - rect.left;
        const t = Math.min(sy, ev.clientY) - rect.top;
        marqueeEl.hidden = false;
        marqueeEl.style.left = `${l}px`; marqueeEl.style.top = `${t}px`;
        marqueeEl.style.width = `${Math.abs(ev.clientX - sx)}px`;
        marqueeEl.style.height = `${Math.abs(ev.clientY - sy)}px`;
      };
      const onUp = (ev) => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        marqueeEl.hidden = true;
        if (dragging) {
          const l = Math.min(sx, ev.clientX) - rect.left, r = Math.max(sx, ev.clientX) - rect.left;
          const t = Math.min(sy, ev.clientY) - rect.top, b = Math.max(sy, ev.clientY) - rect.top;
          if (!e.shiftKey && !(e.ctrlKey || e.metaKey)) state.selectedFaces.clear();
          faceScreenHits.forEach((f) => {
            if (f.maxX >= l && f.minX <= r && f.maxY >= t && f.minY <= b) {
              if (e.ctrlKey || e.metaKey) state.selectedFaces.delete(f.idx);
              else state.selectedFaces.add(f.idx);
            }
          });
        } else {
          const hit = faceScreenHits.find((f) => px >= f.minX && px <= f.maxX && py >= f.minY && py <= f.maxY);
          if (hit) {
            if (e.shiftKey) {
              if (state.selectedFaces.has(hit.idx)) state.selectedFaces.delete(hit.idx);
              else state.selectedFaces.add(hit.idx);
            } else {
              state.selectedFaces = new Set([hit.idx]);
            }
          } else if (!e.shiftKey) {
            state.selectedFaces.clear();
          }
        }
        renderViewport();
        renderProperties();
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      return;
    }

    // 6. 物体模式（默认）：左键单击选物件 / 左键拖动框选（box 工具）或直接变换（tweak/move/rotate/scale）
    const sx = e.clientX, sy = e.clientY;
    const hitId = hitTestObjectAt(px, py);
    let dragging = false;
    let dragTransform = null;

    const onMove = (ev) => {
      const distMoved = Math.hypot(ev.clientX - sx, ev.clientY - sy);
      if (!dragging && distMoved < 4) return;
      if (!dragging) {
        dragging = true;
        if (state.tool !== 'box' && (hitId || state.activeObjId)) {
          const tid = hitId || state.activeObjId;
          const obj = getObj(tid);
          if (obj && !obj.locked) {
            if (!state.selectedObjIds.has(tid)) selectObjects([tid], tid);
            pushUndo();
            dragTransform = {
              id: tid,
              origPos: [...evalAt(`${tid}:transform.pos`)],
              origRot: [...evalAt(`${tid}:transform.rot`)],
              origScale: [...evalAt(`${tid}:transform.scale`)],
            };
          }
        }
      }
      if (dragTransform) {
        const dx = ev.clientX - sx, dy = ev.clientY - sy;
        if (state.tool === 'rotate') {
          editAnimatable(`${dragTransform.id}:transform.rot`, [dragTransform.origRot[0], Math.round(dragTransform.origRot[1] + dx * 0.6), dragTransform.origRot[2]], { label: '旋转', kind: 'vec3' });
        } else if (state.tool === 'scale') {
          const f = Math.max(0.15, +(1 + dx * 0.005).toFixed(2));
          editAnimatable(`${dragTransform.id}:transform.scale`, dragTransform.origScale.map((v) => +(v * f).toFixed(2)), { label: '缩放', kind: 'vec3' });
        } else {
          const basis = lastCamBasis || computeCameraBasis(rect.width, rect.height);
          const scale = basis.dist * 0.0022;
          const next = [
            +(dragTransform.origPos[0] + basis.right[0] * dx * scale).toFixed(2),
            dragTransform.origPos[1],
            +(dragTransform.origPos[2] + basis.right[2] * dx * scale + dy * scale).toFixed(2),
          ];
          editAnimatable(`${dragTransform.id}:transform.pos`, next, { label: '位置', kind: 'vec3' });
        }
      } else {
        // 默认框选（Blender Box Select）
        const l = Math.min(sx, ev.clientX) - rect.left;
        const t = Math.min(sy, ev.clientY) - rect.top;
        marqueeEl.hidden = false;
        marqueeEl.style.left = `${l}px`;
        marqueeEl.style.top = `${t}px`;
        marqueeEl.style.width = `${Math.abs(ev.clientX - sx)}px`;
        marqueeEl.style.height = `${Math.abs(ev.clientY - sy)}px`;
      }
    };

    const onUp = (ev) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      marqueeEl.hidden = true;
      if (dragTransform) {
        renderAll();
        return;
      }
      if (dragging) {
        // 结束框选
        const l = Math.min(sx, ev.clientX) - rect.left, r = Math.max(sx, ev.clientX) - rect.left;
        const t = Math.min(sy, ev.clientY) - rect.top, b = Math.max(sy, ev.clientY) - rect.top;
        const caught = objScreenHits
          .filter((h) => {
            const o = getObj(h.id);
            return o && o.visible && !o.locked && h.maxX >= l && h.minX <= r && h.maxY >= t && h.minY <= b;
          })
          .map((h) => h.id);
        let next;
        if (e.shiftKey) next = [...new Set([...state.selectedObjIds, ...caught])];
        else if (e.ctrlKey || e.metaKey) next = [...state.selectedObjIds].filter((id) => !caught.includes(id));
        else next = caught;
        selectObjects(next, caught[caught.length - 1] ?? next[next.length - 1] ?? null);
        renderAll();
      } else {
        // 单击选择
        if (hitId) {
          if (e.shiftKey) {
            const next = new Set(state.selectedObjIds);
            if (next.has(hitId)) next.delete(hitId);
            else next.add(hitId);
            selectObjects([...next], next.has(hitId) ? hitId : [...next].pop() ?? null);
          } else {
            selectObjects([hitId], hitId);
          }
        } else if (!e.shiftKey) {
          selectObjects([], null);
        }
        renderAll();
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });

  // 滚轮与触控板导航（1:1 对齐真实项目 Viewport.tsx + input/navigation.ts：自动/鼠标/触控板三档）
  let wheelSamples = [];
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (modalTransform) return;
    if (state.cameraView) {
      state.cameraView = false;
      renderViewportHeader();
    }
    const sample = {
      deltaX: e.deltaX,
      deltaY: e.deltaY,
      deltaMode: e.deltaMode,
      ctrlKey: e.ctrlKey,
      shiftKey: e.shiftKey,
      altKey: e.altKey,
      metaKey: e.metaKey,
      t: e.timeStamp,
    };
    wheelSamples = [...wheelSamples.filter((s) => sample.t - s.t < 400), sample].slice(-12);
    const guess = classifyWheel(wheelSamples);
    if (guess && guess !== state.navGuessed) {
      state.navGuessed = guess;
      renderStatusBar();
    }
    const device = resolveNavDevice();
    const a = wheelAction(sample, device);
    const rect = canvas.getBoundingClientRect();
    const basis = lastCamBasis || computeCameraBasis(rect.width, rect.height);
    if (a.kind === 'dolly') {
      const k = (e.ctrlKey || e.metaKey) ? 0.01 : 0.0015;
      const step = a.amount * k * Math.max(1, state.orbit.dist);
      state.orbit.dist = Math.max(1.8, Math.min(16, state.orbit.dist + step));
    } else if (a.kind === 'orbit') {
      // 对齐 navigation.ts orbitAngles 与 Blender 自然滚动：双指右划(deltaX<0)等价于中键右拖(yaw减小)，双指下划(deltaY<0)等价于中键下拖(pitch增大)
      state.orbit.yaw += a.dx * TRACKPAD_ORBIT_SPEED;
      state.orbit.pitch = Math.max(-0.42, Math.min(1.48, state.orbit.pitch - a.dy * TRACKPAD_ORBIT_SPEED));
    } else {
      // Shift + 双指二维平移（或鼠标 Shift + 滚轮纵向平移），画面随手指移动
      const k = state.orbit.dist * 0.0015;
      state.orbit.target = [
        +(state.orbit.target[0] + basis.right[0] * a.dx * k - basis.up[0] * a.dy * k).toFixed(3),
        +(state.orbit.target[1] + basis.right[1] * a.dx * k - basis.up[1] * a.dy * k).toFixed(3),
        +(state.orbit.target[2] + basis.right[2] * a.dx * k - basis.up[2] * a.dy * k).toFixed(3),
      ];
    }
    renderViewport();
  }, { passive: false });

  // Safari 触控板双指捏合走 gesturestart / gesturechange 事件（对齐 Viewport.tsx）
  let vpGestureScale = 1;
  canvas.addEventListener('gesturestart', (e) => {
    e.preventDefault();
    vpGestureScale = 1;
  });
  canvas.addEventListener('gesturechange', (e) => {
    e.preventDefault();
    if (modalTransform) return;
    if (state.cameraView) {
      state.cameraView = false;
      renderViewportHeader();
    }
    const scale = e.scale || 1;
    const step = scale / vpGestureScale;
    vpGestureScale = scale;
    state.orbit.dist = Math.max(1.8, Math.min(16, state.orbit.dist - (step - 1) * Math.max(1, state.orbit.dist)));
    renderViewport();
  });

  // ResizeObserver 保证任何分栏拖拽、助手收展时画布即时清晰重绘
  const ro = new ResizeObserver(() => renderViewport());
  ro.observe(stage);
}

// ── 18. 可拖拽分割线 ──────────────────────────────────────────────────────
function bindSplitters() {
  const root = document.documentElement;
  const drag = (el, onDrag) => {
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      el.classList.add('is-dragging');
      const onMove = (ev) => { onDrag(ev); };
      const onUp = () => {
        el.classList.remove('is-dragging');
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
  };

  drag(document.getElementById('split-left'), (e) => {
    const tW = state.showTPanel ? 40 : 0;
    const w = Math.max(256, Math.min(440, e.clientX - tW));
    root.style.setProperty('--left-w', `${w}px`);
  });

  drag(document.getElementById('split-outliner'), (e) => {
    const dock = document.getElementById('left-dock').getBoundingClientRect();
    const pct = Math.max(18, Math.min(68, ((e.clientY - dock.top) / dock.height) * 100));
    root.style.setProperty('--outliner-ratio', `${pct.toFixed(1)}%`);
  });

  drag(document.getElementById('split-bottom'), (e) => {
    const ws = document.getElementById('workspace').getBoundingClientRect();
    const h = Math.max(140, Math.min(440, ws.bottom - e.clientY));
    state.bottomMinimized = false;
    root.style.setProperty('--bottom-h', `${h}px`);
    renderBottom();
  });
}

// ── 19. 顶部、状态栏与全局快捷键 ─────────────────────────────────────────
function renderTopbar() {
  document.getElementById('btn-toggle-t').setAttribute('aria-pressed', String(state.showTPanel));
  document.getElementById('btn-toggle-left').setAttribute('aria-pressed', String(state.showLeft));
  document.getElementById('btn-toggle-n').setAttribute('aria-pressed', String(state.showNPanel));
  document.getElementById('left-dock').classList.toggle('is-collapsed', !state.showLeft);
  document.getElementById('split-left').hidden = !state.showLeft;
  updateUndoButtons();
}

function renderStatusBar() {
  const actObj = getObj(state.activeObjId);
  document.getElementById('status-mode').textContent =
    state.mode === 'pose'
      ? `姿态模式 · ${actObj?.name || '角色'}`
      : state.mode === 'face'
        ? `面编辑 · ${actObj?.name || '物件'}`
        : '物体模式';

  const effectiveNav = resolveNavDevice();
  let hint;
  if (modalTransform) {
    hint = `${modalTransform.kind === 'grab' ? '移动' : modalTransform.kind === 'rotate' ? '旋转' : '缩放'}中 · 按 X/Y/Z 锁轴 · 左键确认 · 右键或 Esc 取消`;
  } else if (state.mode === 'pose') {
    hint = `已选骨骼「${BONE_LABELS[state.activeBone]}」· 左键选骨 / 拖手腕 IK · ${effectiveNav === 'trackpad' ? '双指环绕' : '中键环绕'} · I 插帧 · ⌘C/⇧⌘V 镜像 · Alt+R 清除 · 右键姿态菜单`;
  } else if (state.mode === 'face') {
    hint = `已选 ${state.selectedFaces.size} 个面 · 左键单击或拖动框选面片 · 左侧独立材质面板指定材质槽 · Tab 返回物体模式`;
  } else if (state.selectedObjIds.size > 0) {
    hint = `已选 ${state.selectedObjIds.size} 个物件 · G 移动 · R 旋转 · S 缩放 · ⇧D 复制 · X 删除 · I 插帧 · 右键物件菜单 · Tab 模式轮盘`;
  } else if (effectiveNav === 'trackpad') {
    hint = '左键点选/框选 · 双指环绕 · Shift+双指平移 · 捏合缩放 · 右键添加菜单 · Space 播放 · ? 快捷键';
  } else {
    hint = '左键点选/框选 · 中键环绕（Alt+左键）· Shift+中键平移 · 滚轮缩放 · 右键添加菜单 · Space 播放 · ? 快捷键';
  }
  document.getElementById('status-hint').textContent = hint;

  const draftEl = document.getElementById('status-draft');
  if (draftEl) {
    const entries = stashedFrameEntries();
    if (entries.length === 1) {
      const [df, vals] = entries[0];
      const cnt = Object.keys(vals).length;
      const curDirty = Object.keys(state.dirty).length > 0;
      draftEl.hidden = false;
      draftEl.innerHTML = `
        <span>${state.playing ? '预览中 · ' : curDirty ? '另有 ' : ''}已暂存第 ${df}f ${cnt} 项未记录修改</span>
        <button type="button" data-draft-goto="${df}">回到第 ${df}f 还原</button>
        ${!state.playing ? `<button type="button" data-draft-commit="${df}">直接记录</button><button type="button" class="is-ghost" data-draft-drop="${df}">放弃</button>` : ''}
      `;
    } else if (entries.length > 1) {
      draftEl.hidden = false;
      draftEl.innerHTML = `
        <span>${state.playing ? '预览中 · ' : ''}暂存草稿(${entries.length}帧)：</span>
        ${entries
          .map(([df, vals]) => `<button type="button" data-draft-goto="${df}" title="回到第 ${df} 帧无损还原该帧草稿">${df}f · ${Object.keys(vals).length}项</button>`)
          .join('')}
        ${!state.playing ? '<button type="button" id="btn-draft-commit-all">全部记录</button><button type="button" class="is-ghost" id="btn-draft-drop-all">全部放弃</button>' : ''}
      `;
    } else {
      draftEl.hidden = true;
      draftEl.innerHTML = '';
    }

    draftEl.querySelectorAll('[data-draft-goto]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = Number(btn.dataset.draftGoto);
        stopPlay();
        setFrame(target);
      });
    });
    draftEl.querySelectorAll('[data-draft-commit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sf = Number(btn.dataset.draftCommit);
        pushUndo();
        const cnt = commitDraftAtFrame(sf);
        if (cnt > 0) toast(`已将暂存的第 ${sf} 帧 ${cnt} 项修改记录为关键帧`);
        renderAll();
      });
    });
    draftEl.querySelectorAll('[data-draft-drop]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sf = Number(btn.dataset.draftDrop);
        delete state.stashedDrafts[sf];
        toast(`已放弃第 ${sf} 帧暂存的未记录修改`);
        renderAll();
      });
    });
    draftEl.querySelector('#btn-draft-commit-all')?.addEventListener('click', () => {
      pushUndo();
      let total = 0;
      const frameList = [];
      for (const [sf] of stashedFrameEntries()) {
        const c = commitDraftAtFrame(sf);
        if (c > 0) { total += c; frameList.push(`${sf}f`); }
      }
      toast(`已将 ${frameList.join('、')} 共 ${total} 项暂存修改分别记录为关键帧`);
      renderAll();
    });
    draftEl.querySelector('#btn-draft-drop-all')?.addEventListener('click', () => {
      state.stashedDrafts = {};
      toast('已放弃全部暂存的未记录修改');
      renderAll();
    });
  }

  const totalKeys = state.channels.reduce((s, c) => s + c.keys.length, 0);
  document.getElementById('status-kf-count').textContent = `${totalKeys} 关键帧 · ${state.shots.length} 分镜`;
  const navBtn = document.getElementById('status-nav');
  if (navBtn) {
    const label = effectiveNav === 'trackpad' ? '触控板' : '鼠标';
    navBtn.textContent = `导航：${label}${state.navDevice === 'auto' ? '（自动）' : ''} ▾`;
    navBtn.classList.toggle('is-trackpad', effectiveNav === 'trackpad');
  }
}

function renderAll() {
  renderTopbar();
  renderTPanel();
  renderOutliner();
  renderPropsRail();
  renderProperties();
  renderViewportHeader();
  renderNPanel();
  renderViewport();
  renderBottom();
  renderAgent();
  renderStatusBar();
}

function bindGlobalEvents() {
  window.addEventListener('pointermove', (e) => {
    lastPointer = { x: e.clientX, y: e.clientY };
    if (modalTransform) updateModalTransform(e.clientX, e.clientY);
  });

  // 拖拽资产/姿态在 3D 视口之外移动时，在指针右下方显示极简无遮挡小胶囊；一旦进入视口即由半透明虚影/姿态预览接管
  window.addEventListener('dragover', (e) => {
    if (!draggedAsset && !draggedPose) return;
    const inStage = !!e.target.closest?.('#vp-stage');
    if (!inStage) {
      updateDragPill(e.clientX, e.clientY, true);
    }
  });

  // 核心修复（Issue #1）：捕获阶段监听 pointerdown，点击任何空白处（含时间线/标尺/视口）都立即关闭浮层菜单且不误触底层操作！
  window.addEventListener(
    'pointerdown',
    (e) => {
      const popupRoot = document.getElementById('popup-root');
      if (popupRoot.childElementCount > 0 && !e.target.closest('.popup-menu')) {
        const clickedAnchor = popupAnchorEl && popupAnchorEl.contains(e.target);
        const clickedOtherMenuBtn = e.target.closest('[data-vmenu], #btn-mode, #btn-add-obj, #status-nav, #btn-bottom-more, .prop-select-btn, [data-tex-pick]') && !clickedAnchor;
        popupRoot.innerHTML = '';
        clearPopupAnchor();
        if (e.button === 0 && !clickedOtherMenuBtn) {
          e.preventDefault();
          e.stopPropagation();
        }
      }
    },
    true
  );

  window.addEventListener('blur', () => {
    if (wheelState.phase === 'pressed') closeOverlays();
  });

  // 顶栏按钮
  document.getElementById('btn-back').addEventListener('click', () => toast('原型提示：此处返回创意空间画布'));
  document.getElementById('btn-toggle-t').addEventListener('click', () => { state.showTPanel = !state.showTPanel; renderAll(); });
  document.getElementById('btn-toggle-left').addEventListener('click', () => {
    state.showLeft = !state.showLeft;
    if (state.showLeft && window.innerWidth < 1200 && state.agentOpen) {
      state.agentOpen = false;
      toast('窄屏保护：展开左侧栏时自动收起右侧助手以保留构图视野');
    }
    renderAll();
  });
  document.getElementById('btn-toggle-n').addEventListener('click', () => { state.showNPanel = !state.showNPanel; renderTopbar(); renderNPanel(); });
  document.getElementById('btn-undo').addEventListener('click', undo);
  document.getElementById('btn-redo').addEventListener('click', redo);
  document.getElementById('btn-history').addEventListener('click', () => toast('历史版本抽屉复用右侧次级抽屉位，不占用左侧大纲'));
  document.getElementById('btn-screenshot').addEventListener('click', openScreenshotPreview);
  document.getElementById('btn-shortcuts').addEventListener('click', openShortcutSheet);
  document.getElementById('btn-export').addEventListener('click', () => { state.propsTab = 'output'; renderPropsRail(); renderProperties(); toast('已打开输出与导出面板'); });
  document.getElementById('btn-agent').addEventListener('click', () => {
    state.agentOpen = !state.agentOpen;
    if (state.agentOpen && window.innerWidth < 1200 && state.showLeft) {
      state.showLeft = false;
      toast('窄屏保护：展开右侧助手时自动收起左侧栏以保留构图视野');
    }
    renderAll();
  });
  document.getElementById('btn-close-agent').addEventListener('click', () => { state.agentOpen = false; renderAll(); });

  let autoCollapsedLeft = false;
  const applyResponsivePanels = () => {
    if (window.innerWidth < 1200 && state.agentOpen && state.showLeft) {
      state.showLeft = false;
      autoCollapsedLeft = true;
      renderTopbar();
      renderViewport();
    } else if (window.innerWidth >= 1200) {
      if (autoCollapsedLeft && !state.showLeft) {
        state.showLeft = true;
        autoCollapsedLeft = false;
        renderTopbar();
      }
      renderViewport();
    }
  };
  window.addEventListener('resize', applyResponsivePanels);
  applyResponsivePanels();

  document.getElementById('btn-bottom-more')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    showPopup(
      r.left - 120,
      r.top - 4,
      [
        { label: '时间线显示与联动', header: true },
        { label: `${state.dopeExpanded ? '✓ ' : ''}摄影表通道树`, run: () => { state.dopeExpanded = !state.dopeExpanded; renderBottom(); } },
        { label: `${state.linkShotKeys ? '✓ ' : ''}分镜联动关键帧`, run: () => { state.linkShotKeys = !state.linkShotKeys; renderBottom(); } },
        { label: `${state.followCamera ? '✓ ' : ''}播放随分镜切相机`, run: () => { state.followCamera = !state.followCamera; renderBottom(); } },
      ],
      e.currentTarget
    );
  });
  document.getElementById('outliner-search').addEventListener('input', (e) => { state.outlinerSearch = e.target.value; renderOutliner(); });
  document.getElementById('btn-add-obj').addEventListener('click', (e) => {
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    openViewportMenu('add', r.left, r.bottom + 4, e.currentTarget);
  });

  // 视口 Header
  document.getElementById('btn-mode').addEventListener('click', (e) => {
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    const obj = getObj(state.activeObjId);
    showPopup(
      r.left,
      r.bottom + 4,
      availableModesFor(obj).map((m) => ({ label: m.label, active: state.mode === m.id, run: () => setMode(m.id) })),
      e.currentTarget
    );
  });
  document.getElementById('btn-camview').addEventListener('click', () => { state.cameraView = !state.cameraView; renderAll(); });
  document.getElementById('btn-overlay').addEventListener('click', () => { state.overlays = !state.overlays; renderAll(); });
  document.querySelectorAll('#shading-pills button').forEach((b) => {
    b.addEventListener('click', () => { state.shading = b.dataset.shading; renderViewportHeader(); renderViewport(); });
  });

  // 状态栏导航设备快速切换（自动 / 鼠标 / 触控板三档，与「视图」菜单完全同步）
  document.getElementById('status-nav').addEventListener('click', (e) => {
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    showPopup(r.left, r.top - 4, buildNavDeviceMenuItems(), e.currentTarget);
  });

  // 底部页签与传输栏
  document.querySelectorAll('.bottom-tab').forEach((t) => {
    t.addEventListener('click', () => {
      state.bottomTab = t.dataset.btab;
      state.bottomMinimized = false;
      renderBottom();
    });
  });
  document.getElementById('btn-autokey').addEventListener('click', () => {
    state.autoKey = !state.autoKey;
    toast(state.autoKey ? '自动关键帧已开启（修改动画属性自动打帧）' : '自动关键帧已关闭（改值标橙，点菱形或按 I 记录）');
    renderBottom();
  });
  document.getElementById('btn-play').addEventListener('click', togglePlay);
  document.getElementById('btn-prev-shot').addEventListener('click', () => {
    stopPlay();
    const prev = [...state.shots].sort((a, b) => b.frame - a.frame).find((s) => s.frame < state.frame);
    setFrame(prev ? prev.frame : state.startFrame);
  });
  document.getElementById('btn-next-shot').addEventListener('click', () => {
    stopPlay();
    const next = [...state.shots].sort((a, b) => a.frame - b.frame).find((s) => s.frame > state.frame);
    setFrame(next ? next.frame : state.endFrame);
  });
  const allKeyFrames = () => [...new Set(state.channels.flatMap((c) => c.keys.map((k) => k.frame)))].sort((a, b) => a - b);
  document.getElementById('btn-prev-kf').addEventListener('click', () => {
    stopPlay();
    const prev = [...allKeyFrames()].reverse().find((f) => f < state.frame);
    if (prev !== undefined) setFrame(prev);
  });
  document.getElementById('btn-next-kf').addEventListener('click', () => {
    stopPlay();
    const next = allKeyFrames().find((f) => f > state.frame);
    if (next !== undefined) setFrame(next);
  });
  document.getElementById('input-frame').addEventListener('change', (e) => { stopPlay(); setFrame(Number(e.target.value)); });
  document.getElementById('input-start').addEventListener('change', (e) => { state.startFrame = Math.max(0, Number(e.target.value)); renderDopeSheet(); });
  document.getElementById('input-end').addEventListener('change', (e) => { state.endFrame = Math.max(state.startFrame + 1, Number(e.target.value)); renderDopeSheet(); });
  document.getElementById('btn-dope-mode').addEventListener('click', () => { state.dopeExpanded = !state.dopeExpanded; renderBottom(); });
  document.getElementById('btn-link-shot').addEventListener('click', () => {
    state.linkShotKeys = !state.linkShotKeys;
    toast(state.linkShotKeys ? '分镜联动开：拖动分镜标记会连带移动该帧关键帧' : '分镜联动关：拖动分镜仅挪动采样帧，关键帧留在原位');
    renderBottom();
  });
  document.getElementById('btn-follow-cam').addEventListener('click', () => { state.followCamera = !state.followCamera; renderBottom(); });
  document.getElementById('btn-new-shot').addEventListener('click', () => {
    if (state.shots.some((s) => s.frame === state.frame)) return toast(`第 ${state.frame} 帧已有分镜标记`);
    pushUndo();
    const idx = state.shots.length + 1;
    const id = `shot_${Date.now()}`;
    state.shots.push({ id, name: `镜头 ${idx}`, frame: state.frame, cameraId: boundCameraForFrame().id });
    state.exportShotIds.add(id);
    recordUnitMutation(['timeline'], { actor: 'user', detail: `在第 ${state.frame}f 新建分镜「镜头 ${idx}」` });
    toast(`已在第 ${state.frame} 帧新建「镜头 ${idx}」`);
    renderAll();
  });
  document.getElementById('btn-min-bottom').addEventListener('click', () => {
    state.bottomMinimized = !state.bottomMinimized;
    renderBottom();
  });

  // 助手演示与发送
  document.querySelectorAll('[data-demo]').forEach((b) => {
    b.addEventListener('click', () => runAgentDemo(b.dataset.demo));
  });
  document.getElementById('agent-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const inp = document.getElementById('agent-input');
    const txt = inp.value.trim();
    if (!txt) return;
    inp.value = '';
    runAgentDemo('custom', txt);
  });

  // 完整 Blender & 旧 3D 编辑器键盘快捷键
  window.addEventListener('keydown', (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (modalTransform) {
      e.preventDefault();
      if (e.code === 'Escape') return finishModalTransform(false);
      if (e.code === 'Enter' || e.code === 'Space') return finishModalTransform(true);
      if (e.code === 'KeyX') { modalTransform.axis = modalTransform.axis === 'x' ? null : 'x'; updateModalTransform(lastPointer.x, lastPointer.y); renderViewport(); renderStatusBar(); return; }
      if (e.code === 'KeyY') { modalTransform.axis = modalTransform.axis === 'y' ? null : 'y'; updateModalTransform(lastPointer.x, lastPointer.y); renderViewport(); renderStatusBar(); return; }
      if (e.code === 'KeyZ') { modalTransform.axis = modalTransform.axis === 'z' ? null : 'z'; updateModalTransform(lastPointer.x, lastPointer.y); renderViewport(); renderStatusBar(); return; }
      return;
    }

    if (document.getElementById('modal-root').childElementCount > 0) {
      if (e.code === 'Escape') { e.preventDefault(); closeOverlays(); }
      return;
    }

    if (e.code === 'Tab') { e.preventDefault(); if (!e.repeat) handleTabDown(); return; }
    if (e.code === 'Space') { e.preventDefault(); togglePlay(); return; }
    if (e.code === 'Escape') {
      if (document.getElementById('popup-root').childElementCount || document.getElementById('wheel-root').childElementCount || document.getElementById('modal-root').childElementCount) {
        closeOverlays();
      } else {
        deselectAllInMode();
      }
      return;
    }
    if (e.shiftKey && e.code === 'Slash') { e.preventDefault(); openShortcutSheet(); return; }
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.code === 'KeyZ') { e.preventDefault(); redo(); return; }
    if ((e.metaKey || e.ctrlKey) && e.code === 'KeyZ') { e.preventDefault(); undo(); return; }
    if (e.shiftKey && e.code === 'F1') { e.preventDefault(); state.bottomTab = state.bottomTab === 'assets' ? 'timeline' : 'assets'; state.bottomMinimized = false; renderBottom(); return; }
    if (e.shiftKey && e.code === 'KeyA' && state.mode === 'object') { e.preventDefault(); openViewportMenu('add', lastPointer.x, lastPointer.y); return; }
    if (e.altKey && e.code === 'KeyA') { e.preventDefault(); deselectAllInMode(); return; }
    if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.code === 'KeyA') { e.preventDefault(); selectAllInMode(); return; }
    if ((e.metaKey || e.ctrlKey) && e.code === 'KeyI' && state.mode === 'object') { e.preventDefault(); invertSelectionInMode(); return; }

    // 姿态快捷键
    if ((e.metaKey || e.ctrlKey) && e.code === 'KeyC' && state.mode === 'pose') { e.preventDefault(); runPoseAction('copy'); return; }
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.code === 'KeyV' && state.mode === 'pose') { e.preventDefault(); runPoseAction('mirror'); return; }
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.code === 'KeyV' && state.mode === 'pose') { e.preventDefault(); runPoseAction('paste'); return; }
    if (e.altKey && e.code === 'KeyR') { e.preventDefault(); if (state.mode === 'pose') runPoseAction('reset'); else clearTransform('rot'); return; }
    if (e.altKey && e.code === 'KeyG') { e.preventDefault(); if (state.mode === 'pose') runPoseAction('reset-hips'); else clearTransform('pos'); return; }
    if (e.altKey && e.code === 'KeyS' && state.mode === 'object') { e.preventDefault(); clearTransform('scale'); return; }

    // 变换与工具
    if (!e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      if (e.code === 'KeyW' && state.mode === 'object') {
        e.preventDefault();
        state.tool = state.tool === 'box' ? 'tweak' : 'box';
        toast(state.tool === 'box' ? '已切换至「框选」工具（左键拖动框选）' : '已切换至「调整」工具（左键直接拖动物件）');
        renderTPanel(); renderStatusBar();
        return;
      }
      if (e.code === 'KeyG') { e.preventDefault(); startModalTransform('grab'); return; }
      if (e.code === 'KeyR') { e.preventDefault(); startModalTransform('rotate'); return; }
      if (e.code === 'KeyS') { e.preventDefault(); startModalTransform('scale'); return; }
      if (e.code === 'KeyH' && state.mode === 'object') { e.preventDefault(); setVisibility('hide'); return; }
      if (e.code === 'F2' && state.activeObjId) { e.preventDefault(); openRenamePopup(state.activeObjId, lastPointer.x, lastPointer.y); return; }
      if (e.code === 'KeyZ') {
        e.preventDefault();
        showPopup(lastPointer.x, lastPointer.y, [
          { label: '显示模式 (Z)', header: true },
          ...[['wire', '线框'], ['clay', '白模'], ['material', '材质预览'], ['rendered', '最终渲染']].map(([id, label]) => ({
            label,
            checked: state.shading === id,
            run: () => { state.shading = id; renderViewportHeader(); renderViewport(); },
          })),
        ]);
        return;
      }
    }
    if (e.shiftKey && e.code === 'KeyH' && state.mode === 'object') { e.preventDefault(); setVisibility('hide-unselected'); return; }
    if (e.altKey && e.code === 'KeyH' && state.mode === 'object') { e.preventDefault(); setVisibility('reveal'); return; }

    if (e.code === 'KeyT') {
      e.preventDefault();
      if (state.selectedKeys.size > 0) openInterpMenu(lastPointer.x, lastPointer.y);
      else { state.showTPanel = !state.showTPanel; renderAll(); }
      return;
    }
    if (e.code === 'KeyN') { e.preventDefault(); state.showNPanel = !state.showNPanel; renderTopbar(); renderNPanel(); return; }

    // 视图快捷键
    if (e.code === 'Digit0' || e.code === 'Numpad0') { e.preventDefault(); state.cameraView = !state.cameraView; renderAll(); return; }
    if (e.code === 'Digit1' || e.code === 'Numpad1') { e.preventDefault(); setPresetView(e.metaKey || e.ctrlKey ? 'back' : 'front'); return; }
    if (e.code === 'Digit3' || e.code === 'Numpad3') { e.preventDefault(); setPresetView(e.metaKey || e.ctrlKey ? 'left' : 'right'); return; }
    if (e.code === 'Digit7' || e.code === 'Numpad7') { e.preventDefault(); setPresetView('top'); return; }
    if (e.code === 'Home') { e.preventDefault(); setPresetView('home'); return; }
    if (e.code === 'Period' || e.code === 'NumpadDecimal') { e.preventDefault(); frameView([...state.selectedObjIds]); return; }

    // 关键帧插入 / 删除
    if (e.code === 'KeyI' && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      if (e.altKey) {
        if (state.mode === 'pose') removeKeyAtCurrent(`${activeRiggedId()}:pose.${state.activeBone}`, `骨骼 · ${BONE_LABELS[state.activeBone]}旋转`) || toast('当前骨骼在本帧没有关键帧');
        else if (state.activeObjId) removeKeyAtCurrent(`${state.activeObjId}:transform.pos`, '位置') || toast('当前物件在本帧没有位置关键帧');
      } else {
        if (state.mode === 'pose') toggleKeyAtCurrent(`${activeRiggedId()}:pose.${state.activeBone}`, { label: `骨骼 · ${BONE_LABELS[state.activeBone]}旋转`, kind: 'vec3' });
        else if (state.activeObjId) toggleKeyAtCurrent(`${state.activeObjId}:transform.pos`, { label: '位置', kind: 'vec3' });
      }
      return;
    }

    // 删除（关键帧优先，其次物体模式删除物件）
    if (e.code === 'KeyX' || e.code === 'Delete' || e.code === 'Backspace') {
      if (state.selectedKeys.size > 0) {
        e.preventDefault();
        deleteSelectedKeys();
      } else if (state.mode === 'object' && state.selectedObjIds.size > 0) {
        e.preventDefault();
        deleteObjects([...state.selectedObjIds], e.code === 'KeyX');
      }
      return;
    }

    // 复制（关键帧优先，其次物体模式复制物件）
    if (e.shiftKey && e.code === 'KeyD') {
      e.preventDefault();
      if (state.selectedKeys.size > 0) duplicateSelectedKeys();
      else if (state.mode === 'object') duplicateSelectedObjects();
      return;
    }

    if (e.code === 'ArrowLeft') { e.preventDefault(); stopPlay(); setFrame(state.frame - 1); return; }
    if (e.code === 'ArrowRight') { e.preventDefault(); stopPlay(); setFrame(state.frame + 1); return; }
  });

  window.addEventListener('keyup', (e) => {
    if (e.code === 'Tab') handleTabUp();
  });
}

// ── 20. 启动 ──────────────────────────────────────────────────────────────
hydrateStaticIcons();
bindViewportInteractions();
bindSplitters();
bindGlobalEvents();
renderAll();
