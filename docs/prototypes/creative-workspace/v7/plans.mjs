export const methods = ['待定', '纯实拍', '半合成', '全合成']
export const tasks = ['自由创作', '漫展场照', 'Cosplay 正片', '实景拍摄', '创意写真']
export const ideaTags = ['未分类', '构图', '光线', '色彩', '动作', '造型', '场景', '道具']
export const uid = () => crypto.randomUUID()
export const check = (text) => ({ id: uid(), text, done: false })
export const ref = (pic, tag = '未分类', note = '') => ({
  id: uid(),
  pic,
  tag,
  note,
  mark: '参考',
  area: null,
})
export const newShot = (title, pic = '', method = '待定') => ({
  id: uid(),
  title,
  pic,
  method,
  must: true,
  status: '待拍',
  cue: '',
  light: '',
  framing: '',
  place: '',
  time: '',
  effect: '',
  keep: '',
  background: '',
  notes: '',
  needs: [],
  refs: [],
  variants: [],
  review: false,
})
export const newPlan = (title, kind = '自由创作') => ({
  id: uid(),
  title,
  kind,
  location: '',
  window: '',
  target: '',
  defaultMethod: '待定',
  idea: '',
  limits: '',
  notes: {},
  refs: [],
  shots: [],
  field: [],
  delivery: [],
  prep: [],
})
export function addShot(plan, shot) {
  plan.shots.push(shot)
  plan.field.push(shot.id)
  plan.delivery.push(shot.id)
}

function example(info, refs, rows, order) {
  const plan = Object.assign(newPlan(info.title, info.kind), info)
  plan.prep = info.prep.map(check)
  plan.refs = refs.map((r) => ref(...r))
  rows.forEach(([title, pic, method, cue, framing, light, place, time, extra = {}], i) => {
    const shot = Object.assign(newShot(title, pic, method), { cue, framing, light, place, time }, extra)
    shot.needs = shot.needs.map(check)
    shot.refs = [plan.refs[i % plan.refs.length].id]
    addShot(plan, shot)
  })
  plan.field = order.map((n) => plan.shots[n - 1].id)
  return plan
}

export function samples() {
  const tide = example(
    {
      title: '潮汐守望者',
      kind: 'Cosplay 正片',
      location: '黑礁湾 · 西岸',
      window: '16:30 – 19:00',
      target: '6',
      idea: '她在退潮前点亮最后一盏灯。让视线从眼睛落到灯，再随潮水离开。',
      limits: '顺着海岸从栈道向观景台推进。蓝调时间优先拍亮灯和空镜，浪花留给后期。',
      notes: {
        角色与造型: '守灯人 · 银色短发、右眼下的金色月牙、深蓝披风。保持眼下标记与服装刺绣。',
        用光与色彩: '蓝灰色环境光托住冷调，提灯是唯一暖色。转身后亮度逐渐退去。',
        后期与交付: '背景沿用同一条海平线。先挑三张做色调测试，组照最后以没有人物的灯收尾。',
      },
      prep: ['银色短发与月牙贴', '提灯、电池与暖色柔光片', '深蓝披风、固定夹', '确认观景台拍摄范围'],
    },
    [
      ['t1', '造型', '只取发色和眼下的月牙。'],
      ['t2', '构图', '保留人物上方的负空间。'],
      ['t3', '道具', '灯芯最亮，手指要保留细节。'],
      ['t4', '动作', '注意披风的弧线。'],
      ['t5', '光线', '只借鼻梁和眼睑的暖光。'],
      ['t6', '场景', '用蓝色收住最后一张。'],
    ],
    [
      [
        '举灯回望',
        't1',
        '半合成',
        '灯提到肩头。慢慢回头，视线越过我的左肩。',
        '竖幅半身，灯与眼睛成对角线',
        '左前暖光，右后留一线冷光',
        '西侧栈道',
        '17:40',
        {
          effect: '加强灯芯和空气中的微光',
          keep: '发丝、眼下月牙与手指',
          needs: ['同机位无灯光底片', '灯芯低曝光一张'],
          variants: ['t5'],
        },
      ],
      [
        '月升之时',
        't2',
        '全合成',
        '面向远处，披风向左展开，肩膀放松。',
        '全身背影，脚底留出接触面',
        '右上冷色轮廓，左前补弱暖光',
        '观景台',
        '17:10',
        {
          background: '巨大月轮下的退潮礁石',
          effect: '重建海面、月亮与天空',
          keep: '披风轮廓与靴子',
          needs: ['脚底接触和地面纹理', '记录相机高度与视平线', '单独拍披风展开'],
        },
      ],
      [
        '掌心的微光',
        't3',
        '纯实拍',
        '手指轻轻握住铜环，别挡住灯芯。',
        '特写，手套纹理与提灯铜环',
        '灯内暖光，反光板轻托手背',
        '西侧栈道',
        '16:40',
      ],
      [
        '踏浪',
        't4',
        '全合成',
        '原地转身，抬起前脚，披风跟着甩出去。',
        '低机位全身，裙摆两侧留空间',
        '侧后硬光，定格衣摆',
        '观景台',
        '17:20',
        {
          background: '风暴前的礁石与浪花',
          keep: '完整裙摆和手部',
          effect: '叠加浪花与风暴云层',
          needs: ['干地动作连拍', '单拍披风与裙摆'],
          must: false,
        },
      ],
      [
        '风停之前',
        't5',
        '纯实拍',
        '闭眼，迎着灯光，慢慢呼气。',
        '侧脸近景，朝视线方向留白',
        '提灯贴近下颌，保留睫毛光',
        '西侧栈道',
        '17:48',
        { variants: ['t1'] },
      ],
      [
        '最后一盏灯',
        't6',
        '半合成',
        '空镜。提灯放在前景，人退出画面。',
        '固定机位，远处留一座灯塔',
        '蓝调时段，保留海天层次',
        '西侧栈道',
        '18:15',
        { keep: '提灯反光', effect: '远处补灯塔光束', needs: ['同机位无灯空景'], must: false },
      ],
    ],
    [3, 2, 4, 1, 5, 6],
  )
  const quick = example(
    {
      title: '北门八分钟',
      kind: '漫展场照',
      location: '会场北门 · 玻璃廊桥',
      window: '14:00 – 14:08',
      target: '3',
      idea: '只用走廊光，让角色像刚从列车走出来。',
      limits: '不架灯。人多时先拍特写，余下时间再拍全身。',
      prep: ['确认服装配件', '确认返图方式'],
    },
    [
      ['p8', '构图', '人物靠右，给走廊留一半。'],
      ['p3', '动作', '借低头的松弛感。'],
      ['p1', '光线', '侧逆光轮廓。'],
    ],
    [
      [
        '穿过廊桥',
        'p8',
        '待定',
        '走到亮处，停一下。',
        '全身，保留脚下投影',
        '现场硬光',
        '廊桥',
        '14:05',
        { must: false },
      ],
      [
        '听见名字',
        'p3',
        '半合成',
        '听到我叫你再回头。',
        '半身，左边留给纸鹤',
        '借窗边反光',
        '北门',
        '14:02',
        { effect: '加纸鹤', keep: '眼妆和手指', needs: ['补一张空廊'] },
      ],
      ['徽章', 'p1', '纯实拍', '扶一下徽章，眼神看向门口。', '手和半张脸', '靠窗侧光', '北门', '14:00'],
    ],
    [3, 2, 1],
  )
  const coast = example(
    {
      title: '海风经过白墙',
      kind: '实景拍摄',
      location: '海边小镇',
      window: '15:30 – 18:00',
      target: '4',
      idea: '沿白墙走到海边，用风吹动的衣角串起四张照片。',
      limits: '日落前先拍白墙。阴天改到连廊下。',
      prep: ['踩点照与路线', '白衬衣和备用外套'],
      defaultMethod: '纯实拍',
    },
    [
      ['p12', '场景', '沿墙向海取景'],
      ['p10', '色彩', '青蓝与花朵'],
      ['s2', '动作', '借裙摆线条'],
    ],
    [
      ['白墙转角', 'p12', '纯实拍', '等路人离开，留空镜。', '白墙通向远处', '侧光', '海边民宿', '15:30'],
      [
        '迎风转身',
        's2',
        '纯实拍',
        '手臂举高，顺风转一圈。',
        '横幅，裙摆要完整',
        '阴天散射光',
        '沙滩',
        '17:00',
      ],
      ['笑场', 's11', '纯实拍', '朝这边跑，别看镜头。', '半身抓拍', '顺光', '堤岸', '16:30'],
      [
        '花与海',
        'p10',
        '待定',
        '风吹过前景的花时按快门。',
        '花做遮挡',
        '逆光',
        '堤岸',
        '16:40',
        { must: false },
      ],
    ],
    [1, 3, 4, 2],
  )
  const portrait = example(
    {
      title: '她还没有离开',
      kind: '创意写真',
      location: '旧车站',
      window: '16:50 – 17:10',
      target: '3',
      idea: '想走但还没迈步。最后一张只留下空荡的窗口。',
      limits: '留白，不拍成告别。',
      prep: ['旧车票', '深色长裙'],
    },
    [
      ['p3', '光线', '只留一束暖光。'],
      ['p5', '构图', '缩小人物。'],
      ['p2', '构图', '保留画框的形状。'],
    ],
    [
      ['手里的车票', 'p3', '纯实拍', '低头，别松开手。', '特写，车票只露一个角', '窗边侧光', '檐下', '17:08'],
      [
        '玻璃倒影',
        'p5',
        '半合成',
        '听到列车声后抬眼，脚别动。',
        '人靠右，左侧留白',
        '斜阳扫过脸侧',
        '长椅',
        '16:50',
        { effect: '减弱玻璃杂光', needs: ['同机位空景'], variants: ['p1', 'p8'] },
      ],
      ['空窗', 'p2', '纯实拍', '空镜，只等光线退去。', '横幅', '最后一束阳光', '长椅', '17:00'],
    ],
    [2, 3, 1],
  )
  return [tide, quick, coast, portrait]
}
