import { icons } from '../v5/icons.mjs'
import { samples, methods, tasks, ideaTags, uid, check, ref, newPlan, newShot, addShot } from './plans.mjs'

const $ = (s) => document.querySelector(s)
const app = $('#app'),
  dialog = $('#dialog')
const E = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
const I = (k) => (k ? `<span class="i">${icons[k] || ''}</span>` : '')
const B = (a, k, t = '', cls = '', label = t, extra = '') =>
  `<button type="button" class="${cls || (!t ? 'icon-btn' : 'plain')}" data-do="${a}" ${label ? `title="${E(label)}" aria-label="${E(label)}"` : ''} ${extra}>${I(k)}${t ? `<span>${E(t)}</span>` : ''}</button>`
const num = (i) => String(i).padStart(2, '0')
const options = (arr, active) =>
  arr.map((v) => `<option ${active === v ? 'selected' : ''}>${E(v)}</option>`).join('')
const input = (k, v, ph = '', extra = '') =>
  `<input name="${k}" value="${E(v)}" placeholder="${E(ph)}" ${extra}>`
const note = (k, v, ph = '', extra = '') =>
  `<textarea name="${k}" placeholder="${E(ph)}" rows="2" ${extra}>${E(v)}</textarea>`
const label = (caption, html) => `<label class="field"><span>${caption}</span>${html}</label>`
const title = (s, act = '') => `<div class="heading"><h3>${E(s)}</h3>${act}</div>`
const blank = (msg, action) => `<div class="blank">${I('images')}<p>${msg}</p>${action}</div>`
const primary = 'btn btn-primary',
  brand = '../../creative-first-entry/media/still0.svg'
const pics = {}
for (let i = 1; i <= 6; i++) pics['t' + i] = 'tide.png'
for (const i of [2, 7, 10, 11, 9, 14]) pics['s' + i] = '../../creative-first-entry/media/still' + i + '.jpg'
for (let i = 1; i <= 12; i++) pics['p' + i] = '../v4/assets/photo-' + num(i) + '.jpg'
function photo(k, alt = '') {
  if (!k || !pics[k]) return `<span class="noimage">${I('image-plus')}${k ? '原图不可用' : '添加画面'}</span>`
  if (k.startsWith('t')) {
    const i = Number(k.slice(1)) - 1
    return `<svg class="photo" role="img" aria-label="${E(alt)}" viewBox="0 0 512 512"><svg width="512" height="512" overflow="hidden" viewBox="${(i % 3) * 512} ${i > 2 ? 512 : 0} 512 512"><image href="${pics[k]}" width="1536" height="1024"/></svg></svg>`
  }
  return `<img class="photo" draggable="false" src="${E(pics[k])}" alt="${E(alt)}">`
}
let to
function toast(s) {
  clearTimeout(to)
  $('#status').textContent = s
  to = setTimeout(() => ($('#status').textContent = ''), 2900)
}
const key = 'eurika-plan-v7.1'
let data
try {
  data = JSON.parse(localStorage.getItem(key))
} catch {}
data ||= { plans: samples(), active: 0 }
let plan = data.plans[data.active],
  current = plan.shots[0]?.id,
  view = 'shots',
  order = 'story',
  filter = '全部',
  compact = false,
  comparing = false,
  chosen = [],
  drawer = false
const shot = () => plan.shots.find((s) => s.id === current)
const byID = (id) => plan.shots.find((s) => s.id === id)
const ordered = (which) => (which === 'story' ? plan.shots : plan[which].map(byID))
const visible = () =>
  ordered(order).filter(
    (s) =>
      filter === '全部' || (filter === '必拍' ? s.must : filter === '备选' ? !s.must : s.method === filter),
  )
const pending = (s) => s.needs.filter((n) => !n.done).length
const histories = new Map()
function hist() {
  if (!histories.has(plan.id)) histories.set(plan.id, { past: [], future: [] })
  return histories.get(plan.id)
}
function save() {
  try {
    localStorage.setItem(key, JSON.stringify(data))
    app.classList.remove('unsaved')
  } catch {
    app.classList.add('unsaved')
    toast('本机存储不可用，请保持页面打开')
  }
}
function change(what, fn, repaint = true) {
  const { past, future } = hist()
  past.push({ doc: structuredClone(plan), what })
  if (past.length > 40) past.shift()
  future.length = 0
  fn()
  save()
  if (repaint) render()
  else undoState()
}
function undoState() {
  for (const [a, list] of [
    ['undo', 'past'],
    ['redo', 'future'],
  ]) {
    const btn = app.querySelector('[data-do="' + a + '"]')
    if (btn) btn.disabled = !hist()[list].length
  }
}
function restore(way, steps = 1) {
  const undo = way === 'undo',
    from = undo ? hist().past : hist().future,
    to = undo ? hist().future : hist().past
  if (!from.length) return
  while (steps-- > 0 && from.length) {
    const row = from.pop()
    to.push({ doc: plan, what: row.what })
    data.plans[data.active] = plan = row.doc
  }
  resetView()
  save()
  render()
  toast(undo ? '已撤销修改' : '已重做修改')
}
function resetView() {
  filter = '全部'
  current = plan.shots[0]?.id
  drawer = false
  comparing = false
  chosen = []
  order = 'story'
}
function usePlan(index) {
  data.active = index
  plan = data.plans[index]
  view = 'shots'
  resetView()
  save()
  render()
  $('.work')?.scrollTo(0, 0)
}
let db
const ready = new Promise((resolve) => {
  try {
    const request = indexedDB.open(key, 1)
    request.onupgradeneeded = () => request.result.createObjectStore('images')
    request.onerror = resolve
    request.onsuccess = () => {
      db = request.result
      const tx = db.transaction('images')
      const cursor = tx.objectStore('images').openCursor()
      cursor.onsuccess = () => {
        const row = cursor.result
        if (row) {
          pics[row.key] = URL.createObjectURL(row.value)
          row.continue()
        }
      }
      tx.oncomplete = tx.onabort = resolve
    }
  } catch {
    resolve()
  }
})
async function importFiles(list) {
  const files = [...list].filter((f) =>
    ['image/jpeg', 'image/png', 'image/webp', 'image/avif'].includes(f.type),
  )
  if (!files.length) {
    toast('请选择 JPG、PNG、WebP 或 AVIF 图片')
    return []
  }
  const keys = []
  for (const file of files) {
    const url = URL.createObjectURL(file),
      img = new Image()
    img.src = url
    try {
      await img.decode()
    } catch {
      URL.revokeObjectURL(url)
      toast('已跳过无法显示的图片')
      continue
    }
    const k = 'u' + uid()
    try {
      if (!db) throw Error()
      await new Promise((resolve, reject) => {
        const tx = db.transaction('images', 'readwrite')
        tx.objectStore('images').put(file, k)
        tx.oncomplete = resolve
        tx.onabort = reject
      })
      pics[k] = url
      keys.push(k)
    } catch {
      URL.revokeObjectURL(url)
      toast('图片未写入，请检查本机存储空间')
    }
  }
  return keys
}
function header() {
  return `<header class="top">
 <button class="switch" data-do="plans" title="切换策划"><img src="${brand}" alt=""><span>拍摄策划</span>${I('chevron-down')}</button>
 <nav>${[
   ['ideas', 'palette', '创意板'],
   ['shots', 'images', '镜头板'],
   ['field', 'camera', '现场拍摄'],
 ]
   .map(([v, k, t]) => B('view:' + v, k, t, view === v ? 'active' : 'plain'))
   .join('')}</nav>
 <div class="tools">${B('undo', 'undo-2', '', 'icon-btn desk', '撤销 ⌘ Z')}${B('redo', 'redo-2', '', 'icon-btn desk', '重做 ⇧ ⌘ Z')}${B('history', 'clock', '', 'icon-btn desk', '修改历史')}${B('more', 'ellipsis', '', 'icon-btn', '更多操作')}${B('new', 'plus', '新建策划', primary + ' create')}</div>
 </header>`
}
function intro() {
  return `<div class="intro"><div><button class="name" data-do="brief" title="编辑策划"><h1>${E(plan.title)}</h1>${I('pencil')}</button>
 <div class="meta">${[plan.kind, plan.location, plan.window, plan.target && '交付 ' + plan.target + ' 张'].filter(Boolean).map(E).join('<i></i>')}</div></div>
 <div class="tools">${B('supplies', 'file-check', '准备清单', 'plain')}${B('brief', 'file-text', '策划文档', 'btn')}</div></div>`
}
const jump = (a, b) =>
  B(a, 'chevron-left', '', 'icon-btn', '上一张') + B(b, 'chevron-right', '', 'icon-btn', '下一张')
const arrows = (kind, s, arr) =>
  `<span class="moves">${[-1, 1].map((n, i) => B('move:' + kind + ':' + s.id + ':' + n, i ? 'chevron-right' : 'chevron-left', '', 'icon-btn', i ? '往后移' : '往前移', arr[arr.indexOf(s) + n] ? '' : 'disabled')).join('')}</span>`
function board() {
  const list = visible(),
    arr = ordered(order)

  const toolbar = `<div class="toolbar">
 <div class="seg">${B('order:story', '', '组照顺序', order === 'story' ? 'on' : 'plain')}${B('order:delivery', '', '交付顺序', order === 'delivery' ? 'on' : 'plain')}</div>
 <label class="filter"><select aria-label="筛选镜头" id="filter">${options(['全部', '必拍', '备选', ...methods], filter)}</select>${I('chevron-down')}</label>
 <span class="count">${list.length} 镜</span>
 <div class="grow"></div>
 ${B('size', compact ? 'maximize' : 'minimize', '', 'icon-btn desk', compact ? '放大缩略图' : '缩小缩略图')}
 ${B('compare', 'layers', comparing ? '取消对比' : '对比', comparing ? 'btn' : 'plain')}
 ${B('addShot', 'plus', '加镜头', 'btn')}
 </div>`
  const content = list
    .map((s) => {
      const idx = arr.indexOf(s) + 1
      return `<article class="shot ${(s.id === current && !comparing) || chosen.includes(s.id) ? 'selected' : ''}" data-id="${s.id}" draggable="${!comparing && filter === '全部'}">
 <button class="frame" data-do="select:${s.id}" aria-label="${E(s.title)}">${photo(s.pic, s.title)}${comparing ? `<span class="choice">${chosen.includes(s.id) ? chosen.indexOf(s.id) + 1 : ''}</span>` : ''}</button>
 <div class="cap"><button class="caption" data-do="select:${s.id}"><span class="serial">${num(idx)}</span><b>${E(s.title)}</b></button>${B('zoom:' + s.id, 'maximize', '', 'icon-btn', '查看完整画面')}</div>
 <div class="under"><span>${E(s.method)}</span><i></i><button data-do="must:${s.id}" class="${s.must ? 'must' : ''}">${s.must ? '必拍' : '备选'}</button>${s.review ? '<em>待复核</em>' : s.status === '已拍' ? '<em class="done">已拍</em>' : ''}${arrows(order, s, arr)}</div>
 </article>`
    })
    .join('')
  return `<div class="workspace ${drawer ? 'show' : ''}"><main class="work">${intro()}${toolbar}
 ${comparing ? `<div class="notice">请选择两张要比较的画面 · ${chosen.length} / 2</div>` : ''}
 ${list.length ? `<div class="grid ${compact ? 'compact' : ''}">${content}</div>` : blank(plan.shots.length ? '没有符合筛选的镜头' : '从一句动作提示或一张图片开始', plan.shots.length ? B('clear', '', '显示全部', 'btn') : B('addShot', 'plus', '第一个镜头', primary))}
 <div class="foot">${filter === '全部' ? '拖动画面或用箭头调整' + (order === 'story' ? '组照' : '交付') + '顺序，现场顺序保持不变。' : '清除筛选可拖动排序。'}${B('importShots', 'upload', '从照片添加')}</div></main>
 ${inspector()}</div>`
}
function edit(key, caption, value, ph, multi = false) {
  return label(caption, (multi ? note : input)(key, value, ph, 'data-bind="shot"'))
}
const pair = (a, b) => `<div class="pair">${a}${b}</div>`
function checklist(items, kind, placeholder, allowAdd = true) {
  return `<div class="checks">${items.map((n) => `<div><label><input type="checkbox" data-tick="${kind}:${n.id}" ${n.done ? 'checked' : ''}><span>${E(n.text)}</span></label>${allowAdd ? B('dropCheck:' + kind + ':' + n.id, 'x', '', 'icon-btn', '移除') : ''}</div>`).join('')}
 ${allowAdd ? `<form data-list="${kind}">${input('text', '', placeholder, 'required maxlength="150"')}${B('append', 'plus', '', 'icon-btn', '添加')}</form>` : ''}</div>`
}
function inspector() {
  const s = shot()
  if (!s)
    return `<aside class="inspect"><h3>镜头细节</h3><p class="muted">选中镜头后，在这里补充拍法与动作。</p>${B('addShot', 'plus', '加镜头', 'btn')}</aside>`
  const composite = ['半合成', '全合成'].includes(s.method)
  const refs = plan.refs.filter((r) => s.refs.includes(r.id))

  return `<aside class="inspect" aria-label="镜头细节">
 <div class="bar"><b>镜头 ${num(ordered(order).indexOf(s) + 1)}</b><span class="muted">/ ${num(plan.shots.length)}</span><div class="grow"></div>${jump('prev', 'next')}${B('shotMenu', 'ellipsis', '', 'icon-btn', '镜头操作')}${B('hide', 'x', '', 'icon-btn smallOnly', '关闭镜头细节')}</div>
 <div class="detail">
 <div class="shotname">${input('title', s.title, '镜头名', 'aria-label="镜头名" data-bind="shot"')}${B('must:' + s.id, 'bookmark', s.must ? '必拍' : '备选', s.must ? 'flag marked' : 'flag')}</div>
 <div class="mobile-photo">${B('zoom:' + s.id, 'maximize', '查看画面')}</div>
 <div class="field"><span>制作方式</span><div class="seg wide">${methods.map((m) => B('method:' + m, '', m, m === s.method ? 'on' : 'plain')).join('')}</div></div>
 ${s.review ? `<div class="notice">构图或动作有变化，请核对分镜。${B('keep', '', '沿用')}${B('replace', '', '换图')}</div>` : ''}
 ${edit('cue', '动作与引导', s.cue, '给出镜者的一句话，也可以留空', true)}
 ${edit('framing', '构图与机位', s.framing, '画幅、视线、焦段…')}
 ${edit('light', '光线', s.light, '光从哪里来？')}
 ${pair(edit('place', '实拍点位', s.place, plan.location || '待定'), edit('time', '时段', s.time, '如 17:30'))}
 ${
   composite
     ? `<div class="rule"></div>${title(s.method === '半合成' ? '局部合成' : '场景合成')}
 ${s.method === '全合成' ? edit('background', '目标环境', s.background, '成片里人物在哪里？') : ''}
 ${edit('effect', '后期处理', s.effect, '准备增加或替换什么？')}
 ${edit('keep', '保留区域', s.keep, '哪些细节不能动？')}`
     : ''
 }
 <div class="rule"></div>${title('现场补拍', composite ? B('suggest', 'lightbulb', '补拍建议') : '')}
 ${checklist(s.needs, 'needs', '添加补拍项')}
 <div class="rule"></div>${title('分镜版本', B('replace', 'image-plus', '换图'))}
 <div class="thumbs">${[s.pic, ...s.variants]
   .filter(Boolean)
   .map(
     (pic, i) =>
       `<button data-do="${i ? 'variant:' + pic : 'zoom:' + s.id}" title="${i ? '比较并选用' : '当前采用'}">${photo(pic)}${!i ? I('check') : ''}</button>`,
   )
   .join('')}${B('alt', 'plus', '', 'addPic', '添加备选画面')}</div>
 ${title('参考与批注', B('linkRef', 'link', '关联'))}
 ${refs.map((r) => `<button class="refline" data-do="editRef:${r.id}">${photo(r.pic)}<span>${E(r.tag)} · ${E(r.note || r.mark)}</span></button>`).join('') || '<p class="muted">在创意板选图，保留这一镜的参考依据。</p>'}
 ${edit('notes', '摄影师备注', s.notes, '只在策划和拍摄时显示', true)}
 </div></aside>`
}
function ideas() {
  return `<main class="work full">${intro()}
 <div class="ideahead">${note('idea', plan.idea, '写下一句话，或者粘贴一张参考图…', 'data-bind="plan" aria-label="创意方向"')}${B('addRef', 'image-plus', '添加参考', primary)}</div>
 <div class="toolbar"><h3>情绪板</h3><span class="muted">${plan.refs.length} 张</span><span class="grow"></span>${B('importRefs', 'upload', '导入本机图片')}</div>
 ${
   plan.refs.length
     ? `<div class="grid refs">${plan.refs
         .map(
           (r) => `<article class="ref" data-id="${r.id}" draggable="true">
 <button class="frame" data-do="editRef:${r.id}" aria-label="批注参考图">${photo(r.pic, r.note)}</button>
 <div class="cap"><button data-do="editRef:${r.id}">${E(r.tag)}<span class="muted"> · ${E(r.mark)}${r.area ? ' · 已圈选' : ''}</span></button>${B('fromRef:' + r.id, 'plus', '转为镜头')}</div>
 <button class="refnote" data-do="editRef:${r.id}">${E(r.note || '圈选细节，注明只想借鉴的部分')}</button></article>`,
         )
         .join('')}</div>`
     : blank('把灵感放在一起，随时挑一张开始拍。', B('addRef', 'plus', '选图', 'btn'))
 }
 <p class="muted">拖动调整顺序 · 点击图片框选细节、记录取舍。可直接粘贴或拖入照片。</p></main>`
}
function field() {
  const s = shot(),
    arr = ordered('field'),
    count = arr.filter((x) => x.status === '已拍').length
  const missing = arr.reduce((n, x) => n + pending(x), 0)
  if (!s)
    return `<main class="work full">${intro()}${blank('先添加一条镜头，或从照片安排拍摄。', B('addShot', 'plus', '加镜头', primary))}</main>`
  return `<div class="onset"><aside class="queue">
 <div class="qhead">${title('现场顺序', B('sort', 'clock', '按时间排'))}<p class="muted">已拍 ${count} / ${arr.length}　·　待补素材 ${missing} 项</p></div>
 <div class="rail">${arr
   .map(
     (x, i) => `<div class="qrow ${x.id === current ? 'active' : ''}" data-id="${x.id}" draggable="true">
 <button data-do="select:${x.id}"><span class="serial">${num(i + 1)}</span>${photo(x.pic)}<span><b>${E(x.title)}</b><small>${E(x.time || '待定')} · ${x.must ? '必拍' : '备选'} · ${x.status}${pending(x) ? ' · 缺' + pending(x) : ''}</small></span></button>${arrows('field', x, arr)}</div>`,
   )
   .join('')}</div>
 <div class="qfoot">${B('supplies', 'file-check', '准备与补拍清单', 'btn')}${B('addShot', 'plus', '', 'icon-btn', '临时加镜')}</div></aside>
 <main class="work stage">
 <div class="fieldbar"><span class="serial">${num(arr.indexOf(s) + 1)} / ${num(arr.length)}</span><h2>${E(s.title)}</h2>${B('model', 'maximize', '给出镜者看', 'btn')}</div>
 <div class="scene">
 <button class="frame" data-do="zoom:${s.id}">${photo(s.pic, s.title)}</button>
 <div class="cue"><span class="muted">${[s.method, s.place || plan.location, s.time || plan.window].filter(Boolean).map(E).join(' · ')}</span>
 <p>${E(s.cue || '自由发挥')}</p>
 ${s.review ? '<em>分镜待复核</em>' : ''}
 ${[
   ['机位', s.framing],
   ['光线', s.light],
   ['目标', s.method === '全合成' && s.background],
   ['保留', s.method.includes('合成') && s.keep],
   ['后期', s.method.includes('合成') && s.effect],
   ['备注', s.notes],
   ['限制', plan.limits],
 ]
   .filter(([, v]) => v)
   .map(([l, v]) => `<div class="fact"><span>${l}</span><div>${E(v)}</div></div>`)
   .join('')}
 <div class="rule"></div>${title('离开机位前 · 补拍')}${checklist(s.needs, 'needs', '添加素材')}
 ${B('editActive', 'pencil', '编辑这条镜头')}</div></div>
 </main>
 <footer class="fieldacts">${B('prev', 'chevron-left', '上一镜', 'btn')}${B('skip', '', s.status === '跳过' ? '取消跳过' : '跳过', 'btn')}${B('capture', 'check', s.status === '已拍' ? '撤销已拍' : '标记已拍', primary)}${B('next', 'chevron-right', '下一镜', 'btn')}</footer></div>`
}
function render() {
  const main = $('.work'),
    side = $('.detail'),
    top = main?.scrollTop || 0,
    y = side?.scrollTop || 0,
    rail = $('.rail')
  const railY = rail?.scrollTop,
    railX = rail?.scrollLeft
  const old = app.dataset.view === view,
    ident = app.dataset.id === (current || '')
  app.innerHTML = header() + (view === 'ideas' ? ideas() : view === 'shots' ? board() : field())
  app.dataset.id = current || ''
  app.dataset.view = view
  document.title = plan.title + ' · 拍摄策划'
  if (old && $('.work')) $('.work').scrollTop = ident || view !== 'field' ? top : 0
  if (old && ident && $('.detail')) $('.detail').scrollTop = y
  if (old && rail && $('.rail')) {
    $('.rail').scrollTop = railY
    $('.rail').scrollLeft = railX
  }
  if (view === 'field' && (!old || !ident))
    $('.qrow.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  undoState()
}
function close() {
  dialog.close()
  dialog.innerHTML = ''
  dialog.className = ''
}
function modal(name, html, cls = '') {
  dialog.className = cls
  dialog.innerHTML = `<div class="dialoghead"><h2>${E(name)}</h2>${B('close', 'x', '', 'icon-btn', '关闭')}</div><div class="inside">${html}</div>`
  if (!dialog.open) dialog.showModal()
  dialog.querySelector('input[type=text],input:not([type]),textarea')?.focus({ preventScroll: true })
}
const actions = (text = '完成', extra = '') =>
  `<div class="actions">${extra}<div class="grow"></div>${B('close', '', '取消', 'plain')}<button class="btn btn-primary">${text}</button></div>`
const form = (action, html, submit, extra = '') =>
  `<form data-form="${action}">${html}${actions(submit, extra)}</form>`
function planForm(fresh) {
  const p = fresh ? newPlan('') : plan
  const names = ['角色与造型', '用光与色彩', '道具与场地', '后期与交付']
  modal(
    fresh ? '新建拍摄策划' : '策划文档',
    form(
      fresh ? 'new' : 'brief',
      label('策划名称', input('title', p.title, '未命名策划')) +
        label('创意方向', note('idea', p.idea, '一个念头就能开始，后面再补充细节。')) +
        pair(
          label('拍摄任务', `<select name="kind">${options(tasks, p.kind)}</select>`),
          label(
            '新镜头默认拍法',
            `<select name="defaultMethod">${options(methods, p.defaultMethod)}</select>`,
          ),
        ) +
        pair(
          label('实际地点', input('location', p.location, '可留空')),
          label('可拍时间', input('window', p.window, '如 16:30 – 18:00')),
        ) +
        label('交付目标（张）', input('target', p.target, '自由数量', 'type="number" min="1" max="999"')) +
        (fresh
          ? label('快速列镜头 · 每行一条，可跳过', note('titles', '', '回头\n衣领细节\n离开时的背影'))
          : label('现场限制与备用方案', note('limits', p.limits, '天气、器材、换装或应急安排')) +
            `<details><summary>展开创作笔记 · 造型、用光与交付</summary>${names.map((n) => label(n, note(n, p.notes[n], '按需记录'))).join('')}</details>`),
      fresh ? '开始策划' : '保存',
      fresh ? B('startPhotos', 'image-plus', '从照片开始') : '',
    ),
  )
}
function shotForm() {
  modal(
    '添加镜头',
    form(
      'shot',
      label('镜头名', input('title', '', '可以只写一个想法')) +
        label('动作与引导', note('cue', '', '一句动作提示，空镜可以不填')) +
        pair(
          label('制作方式', `<select name="method">${options(methods, plan.defaultMethod)}</select>`),
          label('优先级', '<select name="priority"><option>必拍</option><option>备选</option></select>'),
        ) +
        `<div class="shot-options"><span>从参考中选一张 · 可跳过</span><div class="thumbs">${plan.refs.map((r) => `<label><input type="radio" name="pic" value="${r.pic}">${photo(r.pic)}</label>`).join('')}</div></div>`,
      '添加镜头',
      B('importShots', 'upload', '直接导入照片'),
    ),
  )
}
function plansList() {
  modal(
    '切换策划',
    `<div class="plans">${data.plans.map((p, i) => `<button data-do="use:${i}">${photo(p.shots[0]?.pic || p.refs[0]?.pic)}<span><b>${E(p.title)}</b><small>${p.kind}　·　${p.shots.length} 镜</small></span>${i === data.active ? I('check') : ''}</button>`).join('')}</div>
 <div class="actions">${B('new', 'plus', '新建策划', primary)}</div>`,
  )
}
let pickKind = '',
  uploadKind = ''
function picker(kind) {
  pickKind = kind
  modal(
    { replace: '替换分镜图', alt: '添加备选画面', addRef: '添加到创意板' }[kind],
    `<p class="muted">选择一张画面，或从本机导入。图片只保存在这个浏览器。</p>
 <div class="library">${Object.keys(pics)
   .reverse()
   .sort((a, b) => Number(b.startsWith('u')) - Number(a.startsWith('u')))
   .map((k) => `<button data-do="pick:${k}" aria-label="选用图片 ${k}">${photo(k)}</button>`)
   .join('')}</div>
 <div class="actions">${B('upload', 'upload', '导入本机图片', primary)}</div>`,
    'broad',
  )
}
function assign(kind, keys) {
  if (!keys.length) return
  close()
  change('添加画面', () => {
    const s = shot()
    if (kind === 'replace') {
      if (s.pic && s.pic !== keys[0]) s.variants.unshift(s.pic)
      s.pic = keys[0]
      s.review = false
      s.variants = [...new Set(s.variants)].filter((x) => x !== s.pic)
    } else if (kind === 'alt') {
      if (!s.pic) {
        s.pic = keys.shift()
        s.review = false
      }
      s.variants = [...new Set([...s.variants, ...keys])].filter((x) => x !== s.pic)
    } else if (kind === 'addRef') plan.refs.push(...keys.map((k) => ref(k)))
    else {
      const added = keys.map((k, i) =>
        newShot('镜头 ' + num(plan.shots.length + i + 1), k, plan.defaultMethod),
      )
      added.forEach((x) => addShot(plan, x))
      current = added[0].id
      filter = '全部'
      drawer = false
    }
  })
  if (kind === 'addRef' && keys.length === 1) editRef(plan.refs.at(-1))
  else if (kind === 'shots') reveal()
}
function reveal() {
  requestAnimationFrame(() => {
    $('.shot.selected')?.scrollIntoView({ block: 'nearest' })
  })
}
let area = null
function editRef(r) {
  area = r.area
  modal(
    '参考与批注',
    form(
      'ref:' + r.id,
      `<div class="markwrap"><div id="markpic">${photo(r.pic)}<span id="area"></span></div></div>
 <div class="bar"><small>在图片上拖动，框选参考区域。</small>${B('clearMark', '', '清除选区')}</div>` +
        pair(
          label('用途', `<select name="tag">${options(ideaTags, r.tag)}</select>`),
          label('取舍', `<select name="mark">${options(['参考', '采用', '备选', '排除'], r.mark)}</select>`),
        ) +
        label('借鉴什么，保留什么', note('note', r.note, '只借用手部动作，保留原来的服装')),
      '保存批注',
      B('deleteRef:' + r.id, 'trash-2', '移除', 'danger'),
    ),
    'annotate',
  )
  const box = $('#markpic'),
    im = box.firstElementChild
  function fit() {
    box.style.aspectRatio = im.naturalWidth ? im.naturalWidth / im.naturalHeight : 1
    box.style.maxWidth =
      'min(100%, ' + (im.naturalWidth ? im.naturalWidth / im.naturalHeight : 1) * 40 + 'dvh)'
  }
  im.onload = fit
  fit()
  const pos = (e) => {
    const r = box.getBoundingClientRect()
    return [
      Math.max(0, Math.min(100, ((e.clientX - r.left) / r.width) * 100)),
      Math.max(0, Math.min(100, ((e.clientY - r.top) / r.height) * 100)),
    ]
  }
  let start
  box.onpointerdown = (e) => {
    start = pos(e)
    box.setPointerCapture(e.pointerId)
  }
  box.onpointermove = (e) => {
    if (start) {
      const [x, y] = pos(e),
        [a, b] = start
      area = [Math.min(x, a), Math.min(y, b), Math.abs(x - a), Math.abs(y - b)]
      showArea()
    }
  }
  box.onpointerup = box.onpointercancel = () => {
    start = null
    if (area && (area[2] < 1 || area[3] < 1)) area = null
    showArea()
  }
  showArea()
}
function showArea() {
  $('#area').hidden = !area
  if (area) $('#area').style.cssText = `left:${area[0]}%;top:${area[1]}%;width:${area[2]}%;height:${area[3]}%`
}
function supplies() {
  const scroll = dialog.querySelector('.inside')?.scrollTop || 0
  const queue = ordered('field')
  const left = queue.filter((x) => x.must && x.status !== '已拍')
  const review = queue.filter((x) => x.review)
  const goTo = (x, mode) => B(mode + ':' + x.id, '', x.title, 'btn')
  const row = (caption, items, mode) =>
    items.length
      ? title(caption) + `<div class="links">${items.map((x) => goTo(x, mode)).join('')}</div>`
      : ''
  modal(
    '准备与补拍清单',
    title('出发前') +
      checklist(plan.prep, 'prep', '新增准备项') +
      '<div class="rule"></div>' +
      row('分镜待复核', review, 'locate') +
      row('必拍 · 尚未拍摄', left, 'onset') +
      title('逐镜补拍 · 还差 ' + queue.reduce((n, x) => n + pending(x), 0) + ' 项') +
      (queue
        .filter((s) => s.needs.length)
        .map(
          (s) =>
            `<div class="supply">${B('onset:' + s.id, 'camera', s.title)}<span>${E(s.place || plan.location)}</span>${checklist(s.needs, s.id, '', false)}</div>`,
        )
        .join('') || '<p class="muted">在镜头细节中添加补拍项。</p>'),
  )
  dialog.querySelector('.inside').scrollTop = scroll
}
let previewID,
  modelMode = false
function preview(id, model = false) {
  previewID = id
  modelMode = model
  const s = byID(id)
  if (!s?.pic && !model) return picker('replace')
  modal(
    model ? '动作示意' : s.title,
    `<div class="large">${s.pic ? photo(s.pic, s.title) : ''}</div><div class="previewbar">${B('back', 'chevron-left', '', 'icon-btn', '上一镜')}<p>${E(s.cue || s.title)}</p>${B('forward', 'chevron-right', '', 'icon-btn', '下一镜')}</div>`,
    'viewer',
  )
}
function compare(items, variant = false) {
  modal(
    variant ? '选用分镜版本' : '并排对比',
    `<div class="compare">${items.map((s) => `<figure>${photo(s.pic, s.title)}<figcaption>${E(s.title)}${variant ? B('adopt:' + s.pic, 'check', '选用', 'btn') : B('locate:' + s.id, 'pencil', '编辑', 'btn')}</figcaption></figure>`).join('')}</div>`,
    'viewer',
  )
}
function selectShot(id, open = false) {
  if (comparing) {
    const s = byID(id)
    if (!s.pic) return toast('请选有画面的镜头')
    chosen = chosen.includes(id) ? chosen.filter((i) => i !== id) : [...chosen, id]
    if (chosen.length === 2) {
      const pair = chosen.map(byID)
      chosen = []
      comparing = false
      render()
      compare(pair)
      return
    }
  } else {
    current = id
    drawer = open
  }
  render()
}
function advance(dir) {
  const arr = view === 'field' ? ordered('field') : visible()
  current = arr[(arr.indexOf(shot()) + dir + arr.length) % arr.length].id
  render()
  reveal()
}
function reorder(which, id, index) {
  const pool = which === 'refs' ? plan.refs : which === 'story' ? plan.shots : plan[which]
  const old = pool.findIndex((x) => (x.id || x) === id)
  if (old === index || old < 0 || index < 0 || index >= pool.length) return
  change('调整顺序', () => pool.splice(index, 0, pool.splice(old, 1)[0]))
  app.querySelector('[data-id="' + id + '"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}
function confirmAction(message, action) {
  modal(
    '确认移除',
    `<p>${E(message)}</p><div class="actions">${B('close', '', '取消')}${B(action, 'trash-2', '确认移除', 'btn danger')}</div>`,
  )
}
function menu(name, buttons) {
  modal(name, `<div class="menu7">${buttons.map((args) => B(...args)).join('')}</div>`, 'small')
}
function historyPanel() {
  const past = hist().past
  modal(
    '修改历史',
    `<p class="muted">当前页面内最近 40 次修改，恢复后可以重做。</p>
 <div class="menu7">${
   past
     .slice()
     .reverse()
     .map((entry, i) => B('restore:' + (i + 1), 'undo-2', '回到「' + entry.what + '」之前'))
     .join('') || '还没有修改'
 }</div>`,
  )
}
function act(cmd) {
  const [a, v, w, n] = cmd.split(':'),
    s = shot()
  switch (a) {
    case 'close':
      return close()
    case 'plans':
      return plansList()
    case 'use':
      close()
      return usePlan(Number(v))
    case 'new':
      return planForm(true)
    case 'brief':
      return planForm(false)
    case 'history':
      return historyPanel()
    case 'more':
      return menu('策划操作', [
        ['plans', 'folder', '切换策划与示例'],
        ['brief', 'file-text', '编辑策划文档'],
        ['supplies', 'file-check', '准备与补拍清单'],
        ['history', 'clock', '修改历史'],
        ['undo', 'undo-2', '撤销'],
        ['redo', 'redo-2', '重做'],
        ['copyPlan', 'copy', '复制为新策划'],
        ['about', 'circle-help', '原型说明'],
        ...(data.plans.length > 1 ? [['deletePlan', 'trash-2', '移除当前策划', 'danger']] : []),
      ])
    case 'about':
      return modal(
        '拍摄策划 · v7',
        `<p>切换左上方的策划，试试漫展、实景或创意写真。创意板可框选参考区域。镜头板支持并排对比、三种独立排序与分镜换版。现场拍摄可以单独给出镜者看动作。</p><p>本地交互原型。项目和图片只保存在此浏览器，不连接账号、云端、AI 或真实 3D。图片进入本机图库，移除引用不会清空图库。撤销记录刷新后清空。</p><p>《潮汐守望者》使用 AI 示例分镜，其余为资料图。补拍建议来自预置清单。</p>${B('samples', 'refresh-cw', '补回原始示例（保留现有策划）', 'btn')}`,
      )
    case 'samples':
      close()
      data.plans.push(...samples())
      return usePlan(data.plans.length - 4)
    case 'undo':
    case 'redo':
      close()
      return restore(a)
    case 'restore':
      close()
      return restore('undo', Number(v))
    case 'copyPlan': {
      const copy = structuredClone(plan)
      copy.title += ' · 副本'
      copy.id = uid()
      data.plans.push(copy)
      close()
      return usePlan(data.plans.length - 1)
    }
    case 'deletePlan':
      return confirmAction('移除「' + plan.title + '」及其修改记录？这项操作无法撤销。', 'removePlan')
    case 'removePlan':
      close()
      data.plans.splice(data.active, 1)
      return usePlan(0)
    case 'view':
      view = v
      current ||= plan.shots[0]?.id
      drawer = false
      comparing = false
      chosen = []
      filter = '全部'
      return render()
    case 'order':
      order = v
      return render()
    case 'clear':
      current ||= plan.shots[0]?.id
      filter = '全部'
      return render()
    case 'size':
      compact = !compact
      return render()
    case 'compare':
      comparing = !comparing
      chosen = []
      return render()
    case 'addShot':
      return shotForm()
    case 'select':
      return selectShot(v, view === 'shots')
    case 'hide':
      drawer = false
      render()
      return reveal()
    case 'prev':
    case 'next':
      return advance(a === 'prev' ? -1 : 1)
    case 'zoom':
      current = v
      render()
      return preview(v)
    case 'model':
      return preview(current, true)
    case 'back':
    case 'forward': {
      const arr = view === 'field' ? ordered('field') : visible()
      const filtered = arr.filter((x) => x.pic || modelMode)
      if (filtered.length)
        preview(
          filtered[
            (filtered.findIndex((x) => x.id === previewID) + (a === 'back' ? -1 : 1) + filtered.length) %
              filtered.length
          ].id,
          modelMode,
        )
      return
    }
    case 'onset':
      close()
      view = 'field'
      current = v
      render()
      return
    case 'locate':
      close()
      view = 'shots'
      current = v
      drawer = true
      filter = '全部'
      render()
      return reveal()
    case 'editActive':
      view = 'shots'
      filter = '全部'
      drawer = true
      render()
      return reveal()
    case 'must': {
      const x = byID(v)
      return change('修改优先级', () => {
        x.must = !x.must
        if (['必拍', '备选'].includes(filter)) filter = '全部'
      })
    }
    case 'method':
      if (s.method !== v)
        change('调整制作方式', () => {
          s.method = v
          if (methods.includes(filter)) filter = '全部'
        })
      return
    case 'keep':
      return change('沿用分镜', () => (s.review = false))
    case 'suggest': {
      const advice =
        s.method === '全合成'
          ? ['记录视平线和机位高度', '拍脚底接触与光向', '拍干净的人物轮廓']
          : ['同机位补一张空景', '补拍效果素材']
      const list = advice.filter((t) => !s.needs.some((i) => i.text === t))
      return modal(
        '补拍建议 · ' + s.method,
        list.length
          ? form(
              'suggest',
              list
                .map(
                  (t) =>
                    `<label class="check"><input type="checkbox" name="add" value="${t}" checked>${t}</label>`,
                )
                .join(''),
              '加入本镜清单',
            )
          : '建议项目已在清单中。',
      )
    }
    case 'shotMenu':
      return menu(s.title, [
        ['replace', 'image-plus', '更换分镜图'],
        ['alt', 'layers', '加一张备选图'],
        ['duplicate', 'copy', '复制镜头'],
        ['deleteShot', 'trash-2', '移除镜头', 'danger'],
      ])
    case 'duplicate':
      close()
      change('复制镜头', () => {
        const cp = structuredClone(s)
        cp.id = uid()
        cp.title += ' · 副本'
        cp.status = '待拍'
        cp.needs = cp.needs.map((n) => check(n.text))
        addShot(plan, cp)
        current = cp.id
      })
      return reveal()
    case 'deleteShot':
      return confirmAction('从组照、交付和现场顺序中移除「' + s.title + '」？', 'removeShot')
    case 'removeShot':
      close()
      return change('移除镜头', () => {
        plan.shots = plan.shots.filter((x) => x !== s)
        for (const k of ['field', 'delivery']) plan[k] = plan[k].filter((id) => id !== current)
        resetView()
      })
    case 'move':
      return reorder(v, w, ordered(v).indexOf(byID(w)) + Number(n))
    case 'sort':
      return change('按拍摄时间排序', () =>
        plan.field.sort((a, b) => {
          const at = byID(a).time,
            bt = byID(b).time
          return Number(!at) - Number(!bt) || at.localeCompare(bt, 'zh', { numeric: true })
        }),
      )
    case 'capture':
    case 'skip': {
      const status = a === 'capture' ? '已拍' : '跳过'
      change('更新拍摄状态', () => (s.status = s.status === status ? '待拍' : status))
      if (pending(s) && s.status !== '待拍') toast('仍有 ' + pending(s) + ' 项素材待补拍')
      return
    }
    case 'dropCheck':
      change('删除清单项', () => {
        const x = v === 'prep' ? plan : s
        x[v] = x[v].filter((i) => i.id !== w)
      })
      if (dialog.open) supplies()
      return

    case 'supplies':
      return supplies()
    case 'addRef':
    case 'replace':
    case 'alt':
      return picker(a)
    case 'editRef':
      return editRef(plan.refs.find((r) => r.id === v))
    case 'clearMark':
      area = null
      return showArea()
    case 'deleteRef':
      return confirmAction('已关联镜头也会移除这条引用。已采用的分镜图会保留。', 'removeRef:' + v)
    case 'removeRef':
      close()
      return change('移除参考', () => {
        plan.refs = plan.refs.filter((r) => r.id !== v)
        for (const x of plan.shots) x.refs = x.refs.filter((id) => id !== v)
      })
    case 'fromRef': {
      const r = plan.refs.find((x) => x.id === v),
        x = newShot('镜头 ' + num(plan.shots.length + 1), r.pic, plan.defaultMethod)
      x.refs = [v]
      x.notes = r.note
      change('从参考创建镜头', () => {
        addShot(plan, x)
        view = 'shots'
        filter = '全部'
        current = x.id
        drawer = true
      })
      reveal()
      return
    }
    case 'linkRef':
      return modal(
        '关联创意板参考',
        plan.refs.length
          ? form(
              'link',
              plan.refs
                .map(
                  (r) =>
                    `<label class="refline"><input name="add" type="checkbox" value="${r.id}" ${s.refs.includes(r.id) ? 'checked' : ''}>${photo(r.pic)}<span>${E(r.tag)} · ${E(r.note || r.mark)}</span></label>`,
                )
                .join(''),
              '更新关联',
            )
          : B('addRef', 'plus', '先添加参考', 'btn'),
      )
    case 'pick':
      return assign(pickKind, [v])
    case 'variant':
      return compare(
        [
          { title: '当前画面', pic: s.pic },
          { title: '备选画面', pic: v },
        ],
        true,
      )
    case 'adopt':
      close()
      if (v === s.pic) return
      return assign('replace', [v])
    case 'startPhotos':
      uploadKind = 'new'
      $('#upload').multiple = true
      $('#upload').click()
      return
    case 'upload':
    case 'importShots':
    case 'importRefs':
      uploadKind = a === 'upload' ? pickKind : a === 'importShots' ? 'shots' : 'addRef'
      $('#upload').multiple = uploadKind !== 'replace'
      $('#upload').click()
      return
  }
}
function submit(f, photos = []) {
  const fields = new FormData(f),
    o = Object.fromEntries(fields),
    [a, id] = (f.dataset.form || '').split(':'),
    kind = f.dataset.list,
    s = shot()
  if (kind) {
    if (!o.text.trim()) return
    change('添加清单项', () => {
      ;(kind === 'prep' ? plan : s)[kind].push(check(o.text.trim()))
    })
    if (dialog.open) supplies()
    document.querySelector('[data-list="' + kind + '"] input')?.focus()
    return
  }
  close()
  switch (a) {
    case 'new': {
      const p = newPlan(o.title.trim() || '未命名策划', o.kind)
      for (const k of ['location', 'window', 'idea', 'target', 'defaultMethod']) p[k] = o[k]
      const lines = o.titles
        .split('\n')
        .map((t) => t.trim())
        .filter(Boolean)
      for (let i = 0; i < Math.max(lines.length, photos.length); i++) {
        addShot(p, newShot(lines[i] || '镜头 ' + num(i + 1), photos[i], p.defaultMethod))
      }
      data.plans.push(p)
      usePlan(data.plans.length - 1)
      if (!p.shots.length) {
        view = 'ideas'
        render()
      }
      return
    }
    case 'brief':
      return change('编辑策划文档', () => {
        for (const k of Object.keys(o))
          if (k in plan) plan[k] = o[k].trim()
          else plan.notes[k] = o[k]
        plan.title ||= '未命名策划'
      })
    case 'shot': {
      const x = newShot(o.title.trim() || '镜头 ' + num(plan.shots.length + 1), o.pic, o.method)
      x.cue = o.cue
      x.must = o.priority === '必拍'
      const r = plan.refs.find((r) => r.pic === o.pic)
      if (r) x.refs = [r.id]
      change('添加镜头', () => {
        addShot(plan, x)
        current = x.id
        drawer = view === 'shots'
        filter = '全部'
        comparing = false
        chosen = []
      })
      return reveal()
    }
    case 'ref':
      return change('修改参考批注', () =>
        Object.assign(
          plan.refs.find((r) => r.id === id),
          o,
          { area },
        ),
      )
    case 'suggest':
      return change('加入补拍建议', () => s.needs.push(...fields.getAll('add').map(check)))
    case 'link':
      return change('关联参考', () => (s.refs = fields.getAll('add')))
  }
}
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-do]')
  if (btn?.dataset.do === 'append') return btn.closest('form').requestSubmit()
  if (btn) act(btn.dataset.do)
  if (e.target === dialog) {
    const r = dialog.getBoundingClientRect()
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close()
  }
})
document.addEventListener('submit', (e) => {
  e.preventDefault()
  submit(e.target)
})
document.addEventListener('change', async (e) => {
  const el = e.target,
    s = shot()
  if (el.id === 'upload') {
    const kind = uploadKind,
      form = dialog.querySelector('form[data-form=new]'),
      activePlan = plan
    if (kind === 'new' && !form?.reportValidity()) return
    const list = await importFiles(el.files)
    el.value = ''
    if (!list.length || activePlan !== plan) return
    if (kind === 'new') {
      if (form?.isConnected && dialog.open) submit(form, list)
      return
    }
    if ((kind === 'replace' || kind === 'alt') && s !== shot()) return
    return assign(kind, list)
  }
  if (el.id === 'filter') {
    filter = el.value
    chosen = []
    current = visible()[0]?.id
    return render()
  }
  if (el.dataset.tick) {
    const [kind, id] = el.dataset.tick.split(':'),
      items = kind === 'prep' ? plan.prep : kind === 'needs' ? s.needs : byID(kind).needs
    change('勾选清单', () => (items.find((x) => x.id === id).done = el.checked))
    if (dialog.open) supplies()
  }
  if (!el.dataset.bind) return
  const k = el.name,
    x = el.dataset.bind === 'shot' ? s : plan
  const value = el.value.trim() || (k === 'title' ? '未命名镜头' : '')
  if (x[k] === value) return
  const review = s?.pic && ['framing', 'cue'].includes(k)
  change(
    '编辑' + (el.closest('label')?.querySelector('span')?.textContent || '镜头名'),
    () => {
      x[k] = value
      if (review) s.review = true
    },
    false,
  )
  if (k === 'title') {
    el.value = value
    app.querySelector('.shot.selected .caption b')?.replaceChildren(value)
  }
  if (review) {
    const detail = $('.detail')
    if (!app.querySelector('.shot.selected .under em:not(.done)'))
      app.querySelector('.shot.selected .under .moves')?.insertAdjacentHTML('beforebegin', '<em>待复核</em>')
    toast('已标记分镜待复核，可在镜头细节中选择沿用或换图')
    if (detail && !detail.querySelector('.notice'))
      detail.insertAdjacentHTML(
        'beforeend',
        `<div class="notice">构图或动作有变化，请核对分镜。${B('keep', '', '沿用')}${B('replace', '', '换图')}</div>`,
      )
  }
})
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !dialog.open) {
    if (comparing || drawer) {
      comparing = false
      chosen = []
      drawer = false
      render()
    }
    return
  }
  if (e.target.matches('input,textarea,select')) {
    if (e.key === 'Enter' && e.target.dataset.bind && e.target.tagName === 'INPUT') e.target.blur()
    return
  }
  if (dialog.open) {
    if (
      dialog.classList.contains('viewer') &&
      $('.previewbar') &&
      ['ArrowLeft', 'ArrowRight'].includes(e.key)
    )
      act(e.key === 'ArrowLeft' ? 'back' : 'forward')
    return
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault()
    restore(e.shiftKey ? 'redo' : 'undo')
  } else if (view !== 'ideas' && shot() && ['ArrowLeft', 'ArrowRight'].includes(e.key)) {
    e.preventDefault()
    advance(e.key === 'ArrowLeft' ? -1 : 1)
  }
})
let dragID = ''
app.ondragstart = (e) => {
  const tile = e.target.closest('[data-id]')
  if (!tile || tile.draggable === false) return e.preventDefault()
  dragID = tile.dataset.id
  e.dataTransfer.setData('text/plain', dragID)
}
document.ondragover = (e) => {
  if (dragID || e.dataTransfer.types.includes('Files')) {
    e.preventDefault()
    const el = e.target.closest('[data-id]')
    if (el !== $('.over')) {
      $('.over')?.classList.remove('over')
      el?.classList.add('over')
    }
  }
}
document.ondragend = () => {
  dragID = ''
  $('.over')?.classList.remove('over')
}
document.ondrop = async (e) => {
  e.preventDefault()
  if (dialog.open) return
  const tile = e.target.closest('[data-id]'),
    src = dragID
  document.ondragend()
  if (e.dataTransfer.files.length)
    return assign(view === 'ideas' ? 'addRef' : 'shots', await importFiles(e.dataTransfer.files))
  if (tile && src) {
    const which = view === 'ideas' ? 'refs' : view === 'field' ? 'field' : order
    reorder(
      which,
      src,
      (which === 'refs' ? plan.refs : ordered(which)).findIndex((x) => x.id === tile.dataset.id),
    )
  }
}
document.onpaste = async (e) => {
  if (!dialog.open && e.clipboardData.files.length) {
    e.preventDefault()
    assign(view === 'ideas' ? 'addRef' : 'shots', await importFiles(e.clipboardData.files))
  }
}
ready.then(() => {
  render()
  save()
})
