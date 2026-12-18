export type PublicSample = {
  readonly id: string
  readonly tag: string
  readonly title: string
  readonly prompt: string
  readonly image?: string
}

// 仅使用仓库已正式随站发布的授权摄影作品，图片加载失败时自动隐藏并保留完整文字卡片。
export const PUBLIC_SAMPLES: readonly PublicSample[] = [
  {
    id: 'color-street',
    tag: '色彩街拍',
    title: '明黄墙面人像',
    prompt: '为高饱和暖黄墙面前的时尚街拍写三组分镜，突出撞色造型、墨镜反光与午后硬光质感，给出景别与姿势节奏。',
    image: '/marketing/work-1.jpg',
  },
  {
    id: 'spring-lookbook',
    tag: '林间型录',
    title: '春日森系人像',
    prompt: '为林荫小径的春季服装型录构思一组低饱和自然光人像，列出浅景深构图、走姿调度与柔和反光补光方案。',
    image: '/marketing/work-2.jpg',
  },
  {
    id: 'golden-backlight',
    tag: '光影企划',
    title: '黄金时刻逆光',
    prompt: '策划一组傍晚黄金时刻的逆光实拍与情绪空镜组合，利用自然眩光、剪影轮廓与暖冷色温过渡串联整组叙事。',
    image: '/marketing/hero-studio.jpg',
  },
] as const
