import type { Shot } from '../shootdemo/data.ts'
import { spoken } from '../shootdemo/checklist.ts'
import { edition } from '../shootdemo/editions.ts'
import { num } from './schedule.ts'

const escape = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
const download = (blob: Blob, name: string) => {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 60000)
}
const signature = (s: Shot) => JSON.stringify([s.id, s.name, s.cue, s.reference, edition(s)])
async function embedded(img: HTMLImageElement) {
  const res = await fetch(img.src, { credentials: 'omit' })
  if (!res.ok) throw Error('请重新载入图片后导出')
  const blob = await res.blob()
  if (!/^image\/(png|jpeg|webp|avif)$/.test(blob.type)) throw Error('图片格式不可用')
  return new Promise<string>((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(Error('图片读取失败'))
    r.readAsDataURL(blob)
  })
}
export async function handout(id: string, shots: Shot[], root: HTMLElement) {
  const key = crypto.randomUUID()
  const pages: string[] = []
  const rows = root.querySelectorAll('article')
  for (const [i, s] of shots.entries()) {
    const img = rows[i]?.querySelector('img')
    if (!img && (s.reference || s.scene || s.still || s.clay || s.lit))
      throw Error('画面尚未载入，请稍后再试')
    const src = img ? await embedded(img) : ''
    pages.push(
      '<article><header>' +
        num(i) +
        ' / ' +
        shots.length +
        '　' +
        escape(s.name) +
        '</header>' +
        (src ? '<img src="' + src + '" alt="分镜">' : '') +
        '<h2>' +
        escape(spoken(s.cue)) +
        '</h2><label>动作、服装或道具有困难？<textarea maxlength="240" placeholder="只填写需要调整的地方"></textarea></label></article>',
    )
  }
  // Only the originating browser stores the mapping back to the private plan.
  localStorage.setItem('shoot.feedback.' + id + '.' + key, JSON.stringify(shots.map(signature)))
  const html =
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'"><title>出镜提示</title><style>body{font:16px/1.5 system-ui;background:#f6f4ef;color:#292720;margin:0 auto;max-width:540px;padding:14px}article{padding:20px 0;border-bottom:1px solid #ccc}img{width:100%;max-height:49vh;object-fit:contain;margin-top:10px}label,header{font-size:14px}textarea,button{font:inherit;padding:12px;width:100%;box-sizing:border-box;border-radius:8px;border:1px solid #ddd;margin:10px 0}button{background:#302c26;color:white}</style><body>' +
    pages.join('') +
    '<p>离线文件不会自动发送。保存反馈后，请把文件交回摄影师。</p><button>保存反馈</button><script>document.querySelector("button").onclick=()=>{const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([JSON.stringify({key:"' +
    key +
    '",notes:Array.from(document.querySelectorAll("textarea"),e=>e.value.trim())})],{type:"application/json"}));a.download="出镜反馈.json";a.click()}</script></body></html>'
  download(new Blob([html], { type: 'text/html;charset=utf-8' }), '出镜提示.html')
}
export async function feedback(id: string, shots: Shot[], file: File) {
  if (file.size > 256000) throw Error('请选择导出的反馈文件')
  const { key, notes } = JSON.parse(await file.text())
  const saved = localStorage.getItem('shoot.feedback.' + id + '.' + key)
  if (!saved || !Array.isArray(notes) || !notes.every((n) => typeof n === 'string' && n.length <= 240))
    throw Error('请在导出这份出镜提示的浏览器里打开相应策划')
  const originals: string[] = JSON.parse(saved)
  const pending = new Map<string, string>()
  for (const [i, note] of notes.entries()) {
    if (!note.trim()) continue
    const s = shots.find((s) => signature(s) === originals[i])
    if (!s) throw Error('画面或动作已变更，请与出镜者重新核对。')
    pending.set(s.id, note.trim())
  }
  if (!pending.size) throw Error('文件中没有新反馈')
  return pending
}
