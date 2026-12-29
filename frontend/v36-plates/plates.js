const standard = {
  bare: '裸灯头',
  reflector: '标准罩',
  octa: '八角柔光箱',
  octa40: '八角箱 + 40° 栅格',
  dish: '雷达罩',
  dish25: '雷达罩 + 25° 蜂巢',
  nova: 'NOVA 柔光箱 · IES',
  novaGrid: 'NOVA 加栅格 · IES',
}
const direction = {
  bare80: 'STORM 80c · 裸头',
  standard80: 'STORM 80c · 标准罩',
  customRight: '自定义 · 水平',
  customUp: '自定义 · 转动 90°',
}
const extra = {
  modifiers: {
    clothNone: '八角箱 · 无布',
    clothTwo: '八角箱 · 双层布',
    grid50: '八角箱 · 50°',
    grid30: '八角箱 · 30°',
    rectangular: '矩形箱 · 60 × 90',
    narrowStrip: '条形箱 · 30 × 120',
    standard: '标准罩',
    snoot: '束光筒',
  },
  measured: {
    bareCOB: '80c · 裸头',
    coneCOB: '80c · 标准罩',
    wideF4: '80c · F4 泛光',
    spotF4: '80c · F4 聚光',
    barePanel: 'NOVA · 裸灯板',
    diffuser: 'NOVA · 柔光板',
    softOne: 'NOVA · 一档布',
    softTwo: 'NOVA · 两档布',
  },
  duet: {
    edgeOpen: '条形轮廓光',
    edgeGrid: '条形箱加 40° 栅格',
    edgeAmber: '琥珀轮廓',
    edgeCyan: '青色轮廓',
    edgeRed: '红色轮廓',
    edgeBlue: '蓝色轮廓',
    coolKey: '青主光 · 琥珀轮廓',
    warmKey: '琥珀主光 · 青轮廓',
  },
}
const labels = { ...standard, ...direction, ...extra.modifiers, ...extra.measured, ...extra.duet }
const portraits = ['portrait', ...Object.keys(extra)]
const lens = '85 mm　/　4∶5　/　实时 GI　/　64 样本'
const face = (m) => '面颊 ' + m.cheek + '　背景 ' + m.back
const tabs = {
  portrait: [
    '人像',
    '观察鼻影、下颌过渡和背景亮度。点任一张图，与相邻方案滑动比较。',
    lens,
    '同一白模、灰墙、机位、曝光与单灯位置。脸颊取亮面，背景取画面左上。前六张使用同一通用灯头，最后两张为 NOVA II 1×1 同一灯头。',
    face,
  ],
  modifiers: [
    '附件变化',
    '逐对看柔光布、栅格角度、发光面长宽与束光效果。',
    lens,
    '同一盏通用灯。前两组使用 90 cm 八角箱。布和栅格通过角度分布与透射损耗模拟，发光面大小保持不变。后两组分别换灯面形状和罩体。',
    face,
  ],
  measured: [
    '厂商配光',
    '先看聚光和泛光的区别，再看灯板和柔光布。',
    lens,
    '前四张为 STORM 80c，后四张为 NOVA II 1×1。每个灯头单独保持基准输出和相同曝光，使用相应附件的厂商 IES。请在同一灯头内比较。',
    face,
  ],
  duet: [
    '双色轮廓',
    '观察人物右侧太阳穴和颈肩的色彩，最后两张交换主灯与轮廓灯的色片。',
    lens,
    '主灯为 90 cm 八角柔光箱加 40° 栅格，右后方为 30 × 120 cm 条形箱。第 2 张起条形箱加 40° 栅格。灯位、功率和曝光全程固定。RGB 取样自右侧太阳穴。',
    (m) => '轮廓 RGB　' + m.edgeRGB.join(' / '),
  ],
  spill: [
    '墙面光斑',
    '看中心和周边亮度的变化。加上栅格后，光束边缘应向内收。',
    '正对灰墙　/　灯距 2 m　/　实时 GI',
    '使用同一灯位照射中性表面，离轴在中心向右约 30° 处采样。',
    (m) => '中心 ' + m.onAxis + '　离轴 ' + m.offAxis,
  ],
  shadow: [
    '投影半影',
    '看深色挡板右侧的阴影过渡。半影越宽，过渡越柔和。',
    '固定挡板　/　576 px　/　实时 GI',
    '对 84 行像素取平均，再测从暗到亮过渡段 10% 到 90% 的宽度。仅适合在本组内横向比较。',
    (m) => '半影宽度 ' + m.edge + ' px',
  ],
  mirror: [
    '镜面高光',
    '观察黑色金属球映出的发光面轮廓。八角箱和圆形雷达罩的高光会不同。',
    '金属测试球　/　480 px　/　实时 GI',
    '在固定的高光区域中统计显示亮度超过 110 的像素。',
    (m) => '高光 ' + m.glint.toLocaleString() + ' px',
  ],
  mist: [
    '体积光',
    '观察柔光箱装上配套栅格后，薄雾中的散射光。',
    'NOVA II 1×1　/　侧向照射　/　实时 GI',
    '灯从左侧水平照入体积雾。对照取画面中上部相同区域。',
    (m) => '上部雾区 ' + m.mist,
  ],
  gi: [
    '配光方向',
    '前两张是厂商配光。后两张用一份非对称测试文件，灯头绕光轴转动 90°。',
    '爱图仕 STORM 80c　/　自定义 IES　/　实时 GI',
    '相同灯头实测配光保留相对光强。自定义配光归一化至峰值，测试其局部坐标方向。',
    () => '',
  ],
}
const $ = (s) => document.querySelector(s)
const wall = $('#wall'),
  compare = $('#compare'),
  range = $('input')
const [a, b] = document.querySelectorAll('select')
const allowed = new URLSearchParams(location.search).get('set')
let current = Object.hasOwn(tabs, allowed) ? allowed : 'portrait'
let pair = []
const list = () =>
  current === 'mist'
    ? ['nova', 'novaGrid']
    : Object.keys(current === 'gi' ? direction : (extra[current] ?? standard))
const path = (id) => 'images/' + current + '-' + id + '.webp'
const describe = (id) => tabs[current][4](window.plateValues[id])
function show(split) {
  wall.hidden = split
  compare.hidden = !split
  $('#grid').setAttribute('aria-pressed', String(!split))
  $('#split').setAttribute('aria-pressed', String(split))
  if (!split) return
  $('.images').style.setProperty('--aspect', portraits.includes(current) ? '.8' : '1')
  for (const [i, key] of ['#first', '#second'].entries()) {
    const id = pair[i],
      img = $(key)
    img.src = path(id)
    img.alt = labels[id]
    document.querySelectorAll('.facts span')[i].textContent = describe(id)
    ;[a, b][i].value = id
  }
}
function render() {
  const [title, hint, caption, note] = tabs[current]
  $('#hint').textContent = hint
  $('#caption').textContent = caption
  $('#note').textContent = note
  for (const tab of document.querySelectorAll('nav button'))
    tab.setAttribute('aria-pressed', String(tab.textContent === title))
  const ids = list()
  pair = current === 'duet' ? ids.slice(6) : ids.length === 8 ? ids.slice(2, 4) : ids.slice(0, 2)
  wall.replaceChildren()
  wall.style.setProperty('--cols', Math.min(ids.length, 4))
  for (const select of [a, b]) select.replaceChildren(...ids.map((id) => new Option(labels[id], id)))
  ids.forEach((id, i) => {
    const button = document.createElement('button')
    button.innerHTML =
      '<img alt="" src="' +
      path(id) +
      '"><b><i>0' +
      (i + 1) +
      '</i>' +
      labels[id] +
      '</b><small>' +
      describe(id) +
      '</small>'
    button.onclick = () => {
      pair = ids.slice(i - (i % 2), i - (i % 2) + 2)
      show(true)
      range.focus({ preventScroll: true })
      compare.scrollIntoView({ block: 'nearest' })
    }
    wall.append(button)
  })
  show(wall.hidden)
}
for (const [id, [title]] of Object.entries(tabs)) {
  const button = document.createElement('button')
  button.textContent = title
  button.onclick = () => {
    const previous = pair
    current = id
    render()
    if (location.protocol !== 'file:') history.replaceState(null, '', '?set=' + current)
    button.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    if (previous.every((id) => list().includes(id))) {
      pair = previous
      show(wall.hidden)
    }
  }
  $('nav').append(button)
}
$('#grid').onclick = () => show(false)
$('#split').onclick = () => show(true)
$('#reverse').onclick = () => {
  pair.reverse()
  show(true)
}
a.onchange = b.onchange = (e) => {
  const i = e.target === a ? 0 : 1
  if (pair[1 - i] === e.target.value) pair.reverse()
  else pair[i] = e.target.value
  show(true)
}
range.oninput = () => $('.images').style.setProperty('--line', range.value + '%')
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') show(false)
})
render()
