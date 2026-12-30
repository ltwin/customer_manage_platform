// No network and no write back to the sample. Incomplete repeats are provisional.
// A per-head anchor at 2 m predicts the four held-out distance / power settings.
;(() => {
  const sets = [
    ['AD200 · 裸管 + AD-S2', ['ax60', 'far', 'farUp', 'less', 'more']],
    ['AD400Pro · 高效标准罩', ['ax72', 'proFar', 'proFarUp', 'proLess', 'proMore']],
  ]
  let choice = 0
  const raw = new Map()
  const rows = (id) => raw.get(id) ?? ['', '', '']
  const parse = (s) => {
    const m = /^(?:f\/)?([0-9]+(?:[.][0-9]+)?)(?:\s*\+\s*([0-9]))?$/i.exec(s.trim())
    if (!m) return null
    const n = Number(m[1]) * 2 ** (Number(m[2] ?? 0) / 20)
    return n >= 0.5 && n <= 128 ? n : null
  }
  const value = (id) => {
    const source = rows(id),
      readings = source.map(parse)
    if (readings.some((v, i) => v === null && source[i].trim())) return { invalid: true }
    const good = readings.filter((x) => x !== null).sort((a, b) => a - b)
    return {
      n: good.length,
      f:
        good.length === 3
          ? good[1]
          : good.length === 1
            ? good[0]
            : good.length === 2
              ? Math.sqrt(good[0] * good[1])
              : null,
    }
  }
  const eq = (f, precision = 2) => (f ? 'f/' + f.toFixed(precision) : '—')
  const gap = (x) => (x == null ? '—' : (x >= 0 ? '+' : '') + x.toFixed(2))
  function inspect(db, group, id) {
    const ref = group[1][0],
      anchor = value(ref),
      actual = value(id)
    const scaled = anchor.f ? (db[id].f * anchor.f) / db[ref].f : null
    const delta = actual.f && scaled && ref !== id ? 2 * Math.log2(actual.f / scaled) : null
    const complete = delta != null && anchor.n === 3 && actual.n === 3
    return { actual, scaled, delta, complete }
  }
  function download(db) {
    const table = [
      [
        '灯头及附件',
        '类型',
        '灯距 m',
        '手动档',
        'ISO',
        '普通同步 1/s',
        '受光器',
        '原估算 f',
        '第 1 次',
        '第 2 次',
        '第 3 次',
        '代表值 f',
        '单点校正预测 f',
        '复测偏差 EV',
        '备注',
      ],
    ]
    for (const group of sets)
      for (const [i, id] of group[1].entries()) {
        const a = db[id],
          l = a.lamps[0],
          { actual, scaled, delta, complete } = inspect(db, group, id)
        // Only export validated, numeric meter readings.
        table.push([
          group[0],
          i ? '复测' : '校准',
          l.metres,
          l.power,
          100,
          160,
          'C250 平面 正轴',
          a.f,
          ...rows(id).map((s) => parse(s)?.toFixed(4) ?? ''),
          actual.f?.toFixed(4),
          scaled?.toFixed(4),
          delta?.toFixed(3),
          actual.invalid ? '检查输入' : !i ? '排除校准点' : complete ? '三次已录入' : '未完成',
        ])
      }
    const a = document.createElement('a')
    const csv = table
      .map((row) => row.map((x) => '"' + String(x ?? '').replaceAll('"', '""') + '"').join(','))
      .join('\r\n')
    a.download = '外拍灯复测-' + new Date().toISOString().slice(0, 10) + '.csv'
    a.href = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }))
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 3000)
  }
  window.fieldSheet = (work, db, title) => {
    const group = sets[choice]
    work.innerHTML =
      title('ISO 100　 /　1/160 s　 /　纯闪', '现场复测', '所有输入仅留在当前页面，离开前请下载。') +
      `<section class="field"><div class="row"><div class="toggle models">${sets.map((g, i) => `<button aria-pressed="${i === choice}" data-set="${i}">${g[0]}</button>`).join('')}</div><button id="csv">导出两灯 CSV ↓</button></div>
    <p>关掉其他灯，避开环境和墙面反射。从发光面量距，平面表放在光轴上朝灯心。等回电后再测，每个条件闪三次。</p>
    <p class="hint">输入实际光圈数，例 <b>5.6</b>。表上若显示 f/5.6 外加 3 个十分之一档，填 <b>5.6+3</b>。原估算已列出，实测栏保持空白。</p>
    <div class="record headers"><label>条件</label><label>原估算</label><label>实测 1 / 2 / 3</label><label>代表值</label><label>校正预测</label><label>偏差 EV</label></div>
    ${group[1]
      .map((id, i) => {
        const a = db[id],
          l = a.lamps[0]
        return `<div class="record" id="r-${id}"><div><b>${l.metres} m　${l.power}</b><small>${i ? '复测 ' + i : '校准点'}</small></div><div data-label="原估算">${eq(a.f)}</div><div class="inputs">
       ${[0, 1, 2].map((k) => `<input type="text" aria-label="${l.metres} 米 ${l.power} 第 ${k + 1} 次" data-reading="${id}" data-slot="${k}" maxlength="12" autocomplete="off" placeholder="f/">`).join('')}
       </div><div data-label="代表值"></div><div data-label="校正预测"></div><div data-label="偏差 EV"></div></div>`
      })
      .join('')}
    <div class="result" role="status"></div></section>
    <div class="explain">第一行用于单点校准，不计入误差。每行三次取中位数，一次或两次仅给临时估算。偏差为 2 × log₂（实测光圈数 ÷ 预测光圈数），正数表示实灯更亮。±0.3 EV 是标准单灯的复测目标。<a href="#record">先看模拟录入 →</a></div>`
    function update() {
      const completed = []
      for (const [i, id] of group[1].entries()) {
        const row = work.querySelector('#r-' + id)
        const { actual, scaled, delta, complete } = inspect(db, group, id)
        row.children[3].textContent = actual.invalid ? '检查输入' : eq(actual.f)
        row.children[4].textContent = i ? eq(scaled) : '基准'
        row.children[5].textContent = i ? gap(delta) + (delta !== null && !complete ? ' *' : '') : '不计'
        row.children[5].className = complete ? (Math.abs(delta) > 0.3 ? 'warn' : 'good') : ''
        if (complete) completed.push(Math.abs(delta))
      }
      work.querySelector('.result').textContent = completed.length
        ? '独立复测 ' +
          completed.length +
          ' / 4　　最大绝对偏差 ' +
          Math.max(...completed).toFixed(2) +
          ' EV　　' +
          completed.filter((v) => v <= 0.3).length +
          ' 组在 ±0.3 EV 以内'
        : value(group[1][0]).f
          ? '* 表示还需补齐三次读数。校准行与复测行都填满后才会统计。'
          : '尚无校准读数。先在 2 m、1/32 档测量，再换距离或功率复测。'
    }
    for (const el of work.querySelectorAll('[data-reading]')) {
      const { reading: id, slot } = el.dataset
      el.value = rows(id)[slot]
      el.oninput = () => {
        const v = rows(id)
        v[slot] = el.value
        raw.set(id, v)
        el.setAttribute('aria-invalid', String(!!el.value.trim() && !parse(el.value)))
        update()
      }
    }
    for (const b of work.querySelectorAll('[data-set]'))
      b.onclick = () => {
        choice = Number(b.dataset.set)
        window.fieldSheet(work, db, title)
      }
    work.querySelector('#csv').onclick = () => download(db)
    update()
  }
})()
