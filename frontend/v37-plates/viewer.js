// Standalone and usable offline. All images are unaltered renders from the example scene.
;(() => {
  const db = window.lampBench,
    work = document.querySelector('#work'),
    dialog = document.querySelector('#large')
  const $ = (selector) => work.querySelector(selector)
  const meter = (a) => 'f/' + a.f.toFixed(2)
  const ev = (value) =>
    (Math.abs(value) < 0.005 ? '0.00' : (value > 0 ? '+' : '−') + Math.abs(value).toFixed(2)) + ' EV'
  const pct = (a) => Math.round(100 * a.share) + '%'
  const img = (a, alt = a.title) =>
    `<img src="./img/${a.id ?? keyFor(a)}.webp" width="${a.w}" height="${a.h}" alt="${alt}">`
  const keyFor = (a) => Object.keys(db).find((k) => db[k] === a)
  const cam = ({ camera: c }) => `${c.mm} mm　f/${c.aperture}　1/${c.speed}　ISO ${c.iso}`
  const distance = (l) => l.metres.toFixed(2) + ' m'
  const hall = ['night', 'day', 'duo']
  const looks = [
    '让大剑沿斜线入画，左前主灯收住光束。把环境压暗，右后暖光描出肩线。',
    '横向留足挥剑空间。用大面积主光打开阴影，保留展馆颜色。现场可用弓步代替腾空。',
    '雷达罩加琥珀片塑造脸侧，右后条形箱用青色分离轮廓。留意鼻梁和肩部高光。',
  ]
  const tests = {
    shape: [
      '控光附件',
      [
        ['mid', 'gate', '八角箱与栅格', '罩前加 40° 栅格，观察墙面受光范围、面部亮度和鼻影。'],
        ['dish', 'honey', '雷达罩与蜂巢', '同一雷达罩加 25° 蜂巢，观察脸旁的背景与暗部边界。'],
        ['hard', 'cloth', '高效罩与柔光箱', '保持 AD400Pro 和 1/32 不动，比较高效罩与双层柔光布。'],
        ['cloth', 'deep', '90 cm 与 120 cm', '两只柔光箱的结构与尺寸都不同，注意脸侧阴影过渡。'],
        ['short', 'large', '60 cm 与 90 cm', '同一只 AD200 在 1/16 档换箱，留意眼窝与鼻翼。'],
      ],
    ],
    axis: [
      '灯头与距离',
      [
        ['ax60', 'ax72', '两只外拍灯', '同为 2 m、1/32，各配自己的标准罩。此处比较的是两套组合。'],
        ['ax52', 'ax60', 'AD200 换灯头', '同一灯体，直管与裸管加 AD-S2 的照射范围不同。'],
        ['less', 'ax60', '主灯加一档', '保持灯距 2 m。1/64 到 1/32，光照量翻倍，光圈数乘以 √2。'],
        ['ax60', 'far', '灯距拉到两倍', '从发光面到脸前受光点。接近点光源条件下，灯距加倍约减两档。'],
        ['ax60', 'farUp', '拉远后补两档', '两次面部读数接近，人物与背景到灯的距离比发生变化。'],
        ['proFar', 'proFarUp', 'AD400Pro 补光', '保持 4 m。补两档后再看鼻梁和背景高光。'],
        ['proLess', 'proMore', 'AD400Pro 两档', '相差两档，留意前额与下颌的高光。'],
        ['ax60', 'more', 'AD200 亮部余量', '保持 2 m，只将灯提至 1/16。亮区以屏幕显示为准。'],
      ],
    ],
    mix: [
      '快门与环境',
      [
        ['mix200', 'mix50', '混合光', '1/200 改为 1/50，环境增加两档。留意阴影侧与背景的变化。'],
        ['pulse200', 'pulse50', '只开闪光', '普通同步内完整收下脉冲，快门变化不改变纯闪部分。'],
        ['room200', 'room50', '只留环境', '关掉闪光灯，展馆等效填充为 490 lx。两次快门的曝光量相差四倍。'],
        ['mix50', 'mix50Down', '慢快门减闪', '同为 1/50，主灯减一档，环境光不变。慢快门下的动作拖影未模拟。'],
      ],
    ],
    record: [
      '校准演练',
      [
        [
          'before',
          'recorded',
          '录入一个读数',
          '演练输入为 2 m、ISO 100、1/16、纯闪 f/4。这张图只检查回代，不能验证准确度。',
        ],
        [
          'estimated3',
          'adjusted3',
          '换距离预测',
          '同一套灯头与附件，在 3 m 对照原估算和校正预测。还需要独立实测读数。',
        ],
        [
          'recordedDown',
          'recordedUp',
          '换档预测',
          '按模拟锚点从低一档换到高一档。校准只适用同一灯头、附件、柔光布、栅格与色片。',
        ],
      ],
    ],
  }
  let selection = 0,
    pair = 0,
    stack = false,
    split = 50
  function title(kicker, name, note = '') {
    return `<div class="heading"><div><div class="kicker">${kicker}</div><h1>${name}</h1></div><div class="intro">${note}</div></div>`
  }
  function diagram(a) {
    // Plan view in metres. The optical axis runs along the positive z direction.
    const point = a.point,
      theta = Math.atan2(a.camera.at[0] - point[0], a.camera.at[2] - point[2])
    const coords = ([x, , z]) => [
      147 + 39 * ((x - point[0]) * Math.cos(theta) - (z - point[2]) * Math.sin(theta)),
      82 + 39 * ((z - point[2]) * Math.cos(theta) + (x - point[0]) * Math.sin(theta)),
    ]
    const [cx, cy] = coords(a.camera.at)
    return `<svg viewBox="0 0 294 225" class="plot" role="img" aria-label="灯位俯视图，镜头在下方，格距一米">
 <defs><pattern id="grid" width="39" height="39" x="147" y="82" patternUnits="userSpaceOnUse"><path d="M0 39V0H39" fill="none" stroke="#50545d"/></pattern></defs>
 <rect width="100%" height="100%" fill="url(#grid)"/>
 <path d="M${cx} ${cy}L147 82" stroke="#d2d7dc" stroke-dasharray="4 4"/>
 ${a.lamps
   .map((l, i) => {
     const [x, y] = coords(l.at),
       hue = i ? '#90d8fc' : '#ffc078'
     const deg = (Math.atan2(82 - y, 147 - x) * 180) / Math.PI
     return `<g fill="${hue}"><path d="M${x} ${y}L147 82" stroke="${hue}" stroke-width="1.25"/>
    <g transform="translate(${x} ${y}) rotate(${deg})"><path d="M-5 -11H7V11H-5L-11 5V-5Z" fill="#202329" stroke="${hue}" stroke-width="2"/><path d="M5 -11H8V11H5Z"/></g>
    <text x="${x + (i ? 16 : -16)}" y="${y + 4}" text-anchor="${i ? 'start' : 'end'}">${i ? '轮廓' : '主灯'}</text></g>`
   })
   .join('')}
 <circle cx="147" cy="82" r="8" fill="#d9dde4" stroke="#15181a" stroke-width="3"/>
 <g transform="translate(${cx} ${cy})" fill="#d9dde4"><path d="M-10 -5H-5V-10H5V-5H10V6H-10Z"/></g>
 <text x="11" y="210" fill="#afb4bd">1 格 / 1 m</text></svg>`
  }
  function hero() {
    work.innerHTML =
      title(
        'GODOX　 /　AD200 + AD400Pro',
        '展馆长廊，双灯三镜',
        '三维模拟 · 490 lx　/　选一镜查看灯位与参数',
      ) +
      '<div class="triptych">' +
      hall
        .map((id, i) => {
          const a = db[id]
          return `<button class="take" data-sel="${i}" aria-pressed="${selection === i}">${img(a)}<b>0${i + 1}</b><span><strong>${a.title}</strong><em>${a.camera.aspect}</em></span></button>`
        })
        .join('') +
      '</div><section id="setup"></section>' +
      '<div class="explain">模拟白模使用相同展馆、人物和两盏灯，镜头之间调整姿势、器材与机身参数。测光点在脸前，平面朝相机。轮廓光从身后照来，即使正面读数很小，画面里的轮廓仍会亮。<a href="#shape">比较同一机位的控光效果 →</a></div>'
    showTake()
  }
  function showTake() {
    const a = db[hall[selection]]
    for (const button of work.querySelectorAll('[data-sel]'))
      button.setAttribute('aria-pressed', String(Number(button.dataset.sel) === selection))
    $('#setup').innerHTML =
      `<div class="intent"><div class="kicker">0${selection + 1}　 /　${a.camera.aspect}</div>
 <h2>${a.title}</h2><p>${looks[selection]}</p><div class="meta">${cam(a)}</div>
 <button data-zoom="${hall[selection]}" class="textlink">放大取景 ↗</button></div>
 <div class="kit">${a.lamps
   .map(
     (
       l,
       i,
     ) => `<div class="lamp"><strong><i class="dot d${i}"></i>${l.name} · ${l.model}</strong><strong>${l.power}</strong>
 <span>${l.modifier}</span><small>灯距 ${distance(l)} · 高 ${l.at[1].toFixed(2)} m</small></div>`,
   )
   .join('')}
 <div class="meters"><div><small>面部估算</small><strong>${meter(a)}</strong></div><div><small>相对光圈</small><b>${ev(a.ev)}</b></div><div><small>闪光占比</small><b>${pct(a)}</b></div></div></div>
 ${diagram(a)}`
  }

  function comparison(group) {
    const { 0: label, 1: pairs } = tests[group]
    if (!pairs[pair]) pair = 0
    const [left, right, name, note] = pairs[pair]
    const a = db[left],
      b = db[right]
    function data(k, item) {
      const l = item.lamps[0]
      return `<div class="readout">
   <div class="row"><h3><span class="pin">${k}</span>${item.title}</h3><strong>${meter(item)}</strong></div>
   <p>${l ? l.model + '　' + l.modifier : '关闪 · 纯环境'}<br>${l ? distance(l) + '　' + l.power + '　/　' + l.source : item.ambient + ' lx　/　场馆模拟'}</p>
   <div class="stats"><span>偏差　${ev(item.ev)}</span><span>闪光　${pct(item)}</span></div>
  </div>`
    }
    const card = (k, item) =>
      `<button class="plate" data-zoom="${keyFor(item)}" aria-label="放大 ${item.title}">${img(item)}<b>${k}</b></button>`
    const beforeAfter = `<div class="stack" style="--split:${split}%">${img(b)}${img(a)}<i aria-hidden="true"></i><b>A</b><b>B</b><input aria-label="左右滑动对比" type="range" min="0" max="100" value="${split}"></div>`
    work.innerHTML = `<nav class="groups" aria-label="对照内容">${Object.entries(tests)
      .map(([k, t]) => `<a href="#${k}" aria-current="${k === group ? 'page' : 'false'}">${t[0]}</a>`)
      .join('')}</nav>
 <div class="bench"><aside><div class="kicker">${label}　 /　${pairs.length} 组</div>
 <nav aria-label="选择对照组">${pairs.map((p, i) => `<button data-pair="${i}" aria-pressed="${pair === i}">${p[2]}</button>`).join('')}</nav></aside>
 <section class="pair">
 <div class="row"><h1>${name}</h1><div class="toggle"><button aria-pressed="${!stack}" data-side="two">并排</button><button aria-pressed="${stack}" data-side="swipe">叠图</button></div></div>
 <p>${note}</p>
 <div class="pictures${stack ? ' split' : ''}">${stack ? beforeAfter : card('A', a) + card('B', b)}</div>
 <div class="measurements">${data('A', a) + data('B', b)}</div>
 <div class="compare-bottom"><span>${a.camera.mm} mm　f/${a.camera.aperture}　ISO ${a.camera.iso}　${group === 'mix' ? a.ambient + ' lx' : '1/' + a.camera.speed + ' 秒'}</span>
 <strong>面部入射量　B − A　${ev(b.ev - a.ev)}</strong></div></section></div>
 <div class="explain">${group === 'record' ? '这里的 f/4 仅为演练输入，未使用实物数据。' : group === 'axis' ? '发光面正对脸前的平面受光器。灯距从发光面中心起算。' : '光圈数来自脸前测光点，朝向机位。'} 屏幕色调与测光值分开计算，画面包含间接光，读数只估算直射和环境填充。<a href="#field">带去现场复测 →</a></div>`
    if (stack)
      $('.stack input').oninput = (e) => {
        split = Number(e.target.value)
        $('.stack').style.setProperty('--split', split + '%')
      }
  }
  function tab() {
    const key = location.hash.slice(1)
    return Object.hasOwn(tests, key) || key === 'field' ? key : 'hall'
  }
  function route() {
    const group = tab()
    const head = group === 'hall' || group === 'field' ? group : 'shape'
    document
      .querySelectorAll('.bar a[href^="#"]')
      .forEach((a) => a.setAttribute('aria-current', a.hash === '#' + head ? 'page' : 'false'))
    if (group === 'hall') hero()
    else if (group === 'field') window.fieldSheet(work, db, title)
    else comparison(group)
  }
  window.addEventListener('hashchange', () => {
    pair = 0
    route()
    window.scrollTo(0, 0)
  })
  work.addEventListener('click', (e) => {
    const el = e.target.closest('button')
    if (!el) return
    const { sel, pair: index, zoom, side } = el.dataset
    if (sel !== undefined) {
      selection = +sel
      showTake()
      return
    }
    if (index !== undefined || side) {
      if (index !== undefined) pair = +index
      else stack = side === 'swipe'
      comparison(tab())
      const next = $(side ? '[data-side="' + side + '"]' : '[data-pair="' + index + '"]')
      next.focus({ preventScroll: true })
      if (index !== undefined) next.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
    if (zoom) {
      const a = db[zoom],
        large = dialog.querySelector('img')
      large.src = './img/' + zoom + '.webp'
      large.alt = a.title
      dialog.querySelector('p').textContent = a.title + '　 /　' + cam(a)
      dialog.showModal()
    }
  })
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close()
  })
  if (location.protocol !== 'file:') document.querySelector('.entry').hidden = false
  route()
})()
