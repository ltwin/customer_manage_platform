import { socialApi } from '../shootbinding/version.ts'
import { currentAccount, send } from '../creative-canvas/editor/api.ts'
import { locator, type Photo } from '../shootsearch/picker.ts'
export async function openSource(canvas: string, photo: Photo, kind: 'source' | 'profile') {
  const account = currentAccount()
  if (!account) return
  const win = window.open('about:blank', '_blank')
  if (win) win.opener = null
  try {
    const result = await send<{ link: string }>(
      account,
      socialApi + kind,
      JSON.stringify({ canvas, items: [locator(photo)] }),
      crypto.randomUUID(),
    )
    const link = new URL(result.link)
    if (
      !win ||
      link.protocol !== 'https:' ||
      link.host !== (photo.page.platform === 'pinterest' ? 'www.pinterest.com' : 'www.xiaohongshu.com')
    )
      throw Error('无法打开原帖，请允许弹窗。')
    win.location.replace(link.href)
  } catch (e) {
    win?.close()
    throw e
  }
}
