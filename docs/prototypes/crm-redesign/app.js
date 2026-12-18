/* ==========================================================================
   Eurika CRM Unified Interactive Prototype Engine
   - Faithful to production CRM workflows (Dashboard v2, Customers + 30s Create
     + QuickNote + Detail, Orders Pipeline & Payments, Month/Week Calendar +
     DayDetail + Openings, Packages, Reminders + Scan, Shared Account Center).
   - Styled & animated in exact parity with Eurika Creative Space (Kettu + Lovart).
   ========================================================================== */
(() => {
  'use strict';

  const $ = (s, ctx = document) => ctx.querySelector(s);
  const all = (s, ctx = document) => Array.from(ctx.querySelectorAll(s));
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const root = document.documentElement;
  const body = document.body;

  const TODAY = '2026-12-18';
  const NOW_MIN = 12 * 60 + 15; // 12:15

  const SVG = {
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="M12 5v14"/></svg>',
    chevDown: '<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>',
    chevLeft: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>',
    chevRight: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>',
    check: '<svg class="pop-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
    x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>',
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>',
    more: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>',
    arrowLeft: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m12 19-7-7 7-7"/><path d="M19 12H5"/></svg>',
    arrowUpRight: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 7h10v10"/><path d="M7 17 17 7"/></svg>',
    trendUp: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/></svg>',
    copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>',
    calClock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 7.5V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3.5"/><path d="M16 2v4"/><path d="M8 2v4"/><path d="M3 10h5"/><circle cx="16" cy="16" r="6"/><path d="M16 14v2l1.5 1"/></svg>',
    pencil: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/></svg>',
    note: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M16 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8Z"/><path d="M15 3v4a2 2 0 0 0 2 2h4"/></svg>',
    merge: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M6 21V9a9 9 0 0 0 9 9"/></svg>',
    archive: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/></svg>',
    scan: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></svg>',
    download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/></svg>',
  };

  /* ==================== LABELS & MAPS ==================== */
  const CHANNELS = [
    ['xiaohongshu', '小红书'],
    ['wechat', '微信私域'],
    ['referral', '老客转介绍'],
    ['douyin', '抖音'],
    ['other', '其他'],
  ];
  const CHANNEL_MAP = Object.fromEntries(CHANNELS);

  const PLATFORMS = [
    ['wechat', '微信'],
    ['xiaohongshu', '小红书'],
    ['douyin', '抖音'],
    ['weibo', '微博'],
    ['other', '其他'],
  ];
  const PLATFORM_MAP = Object.fromEntries(PLATFORMS);

  const ORDER_STATUSES = [
    ['consulting', '咨询'],
    ['scheduled', '定档'],
    ['shot', '已拍摄'],
    ['selected', '已选片'],
    ['retouching', '精修中'],
    ['delivered', '已交付'],
    ['closed', '完结'],
    ['cancelled', '已取消'],
  ];
  const ORDER_STATUS_MAP = Object.fromEntries(ORDER_STATUSES);
  const ORDER_NEXT = {
    consulting: 'scheduled',
    scheduled: 'shot',
    shot: 'selected',
    selected: 'retouching',
    retouching: 'delivered',
    delivered: 'closed',
  };

  const SHOOT_TYPES = [
    ['portrait', '写真'],
    ['cosplay', 'Cosplay'],
    ['other', '其他'],
  ];
  const SHOOT_TYPE_MAP = Object.fromEntries(SHOOT_TYPES);

  const PRICING_MODES = [
    ['per_duration', '按时长'],
    ['per_photo', '按张计价'],
    ['fixed', '一口价'],
  ];
  const PRICING_MODE_MAP = Object.fromEntries(PRICING_MODES);

  const REMINDER_TYPES = {
    birthday: '生日',
    follow_up: '回访',
    churn: '流失唤回',
    plan_assignment_checklist: '认领项核对',
    custom: '自定义',
  };

  const SLOT_TYPES = [
    ['shoot', '拍摄'],
    ['hold', '预留'],
    ['busy', '个人占用'],
  ];
  const SLOT_TYPE_MAP = Object.fromEntries(SLOT_TYPES);

  /* ==================== STUDIO DEMO DATA ==================== */
  const db = {
    customers: [
      {
        id: 'c1', display_name: '苏晚', real_name: '苏晚晴', phone: '138-6420-1182', birthday: '1999-12-21',
        channel: 'xiaohongshu', referrer: null, status: 'active', created_at: '2026-04-12',
        last_shot_at: '2026-11-28', orders_count: 4, total_spend: 9800, unsettled_paid: 1200,
        cadence_days: 38, since_days: 20, health: 'active', planning: '滨海薄纱 · 已准备',
        identities: [
          { id: 'id1', platform: 'wechat', handle: 'suwan_studio99', remark: '常用约片号' },
          { id: 'id2', platform: 'xiaohongshu', handle: '苏晚在海边', remark: '首次私信来源' },
        ],
        notes: [
          { id: 'n1', at: '2026-12-16 19:20', text: '偏好海边逆光与薄纱质感，希望下午 14:00 起拍，顺带拍一组侧脸特写。' },
          { id: 'n2', at: '2026-11-29 14:05', text: '对上次灰调低饱和直出非常满意，提到 12 月下旬想约一套冬日海岸。' },
        ],
      },
      {
        id: 'c2', display_name: '顾清', real_name: '顾清禾', phone: '139-2201-8840', birthday: '1997-06-08',
        channel: 'referral', referrer: '苏晚', status: 'active', created_at: '2026-06-03',
        last_shot_at: '2026-12-02', orders_count: 3, total_spend: 8200, unsettled_paid: 0,
        cadence_days: 45, since_days: 16, health: 'active', planning: '暗调胶片棚拍 · 待确认',
        identities: [
          { id: 'id3', platform: 'wechat', handle: 'guqing_he', remark: '苏晚介绍' },
        ],
        notes: [
          { id: 'n3', at: '2026-12-14 21:10', text: '本次棚拍需要两盏柔光箱 + 烟饼，服装自备黑色长风衣。' },
        ],
      },
      {
        id: 'c3', display_name: '沈知意', real_name: '沈知意', phone: '136-9180-4412', birthday: '2000-03-15',
        channel: 'xiaohongshu', referrer: null, status: 'active', created_at: '2026-02-18',
        last_shot_at: '2026-09-12', orders_count: 5, total_spend: 14600, unsettled_paid: 800,
        cadence_days: 42, since_days: 97, health: 'at_risk', planning: null,
        identities: [
          { id: 'id4', platform: 'wechat', handle: 'shen_zy0315', remark: '主力微信' },
          { id: 'id5', platform: 'xiaohongshu', handle: '知意不熬夜', remark: 'Cosplay 作品互关' },
        ],
        notes: [
          { id: 'n4', at: '2026-09-18 11:30', text: '高频 Cosplay 客户，对灯光氛围与道具还原要求高，适合提前发新布景样片。' },
        ],
      },
      {
        id: 'c4', display_name: '林溪', real_name: '林若溪', phone: '150-3381-9920', birthday: '1998-09-22',
        channel: 'wechat', referrer: null, status: 'active', created_at: '2026-05-20',
        last_shot_at: '2026-12-08', orders_count: 2, total_spend: 4200, unsettled_paid: 600,
        cadence_days: 60, since_days: 10, health: 'active', planning: null,
        identities: [
          { id: 'id6', platform: 'wechat', handle: 'linxi_photo', remark: '朋友圈咨询' },
        ],
        notes: [
          { id: 'n5', at: '2026-12-09 16:40', text: '选片偏自然松弛表情，不希望过度磨皮。' },
        ],
      },
      {
        id: 'c5', display_name: '陈默', real_name: '陈默然', phone: '137-0019-5541', birthday: '1996-11-04',
        channel: 'douyin', referrer: null, status: 'active', created_at: '2026-03-08',
        last_shot_at: '2026-08-20', orders_count: 3, total_spend: 7400, unsettled_paid: 0,
        cadence_days: 50, since_days: 120, health: 'at_risk', planning: null,
        identities: [
          { id: 'id7', platform: 'douyin', handle: '陈默-视觉', remark: '抖音私信' },
          { id: 'id8', platform: 'wechat', handle: 'chenmo_v', remark: '加微信转化' },
        ],
        notes: [
          { id: 'n6', at: '2026-08-24 18:00', text: '约拍黑白情绪人像，上次说冬天想拍雪景或工业风棚拍。' },
        ],
      },
      {
        id: 'c6', display_name: '周舟', real_name: '周芷舟', phone: '186-7721-3309', birthday: '2001-01-19',
        channel: 'xiaohongshu', referrer: null, status: 'active', created_at: '2026-12-10',
        last_shot_at: null, orders_count: 1, total_spend: 0, unsettled_paid: 500,
        cadence_days: 60, since_days: null, created_days_ago: 8, health: 'new', planning: null,
        identities: [
          { id: 'id9', platform: 'xiaohongshu', handle: '周舟日记', remark: '咨询圣诞棚拍' },
        ],
        notes: [
          { id: 'n7', at: '2026-12-11 10:15', text: '首次预约，已付定金 500 元，偏好温暖奶油色调。' },
        ],
      },
      {
        id: 'c7', display_name: '陆明', real_name: '陆明远', phone: '135-8820-6113', birthday: '1995-08-11',
        channel: 'wechat', referrer: null, status: 'archived', created_at: '2025-10-15',
        last_shot_at: '2026-03-04', orders_count: 2, total_spend: 5600, unsettled_paid: 0,
        cadence_days: 65, since_days: 289, health: 'lost', planning: null,
        identities: [
          { id: 'id10', platform: 'wechat', handle: 'luming_arch', remark: '建筑师肖像' },
        ],
        notes: [
          { id: 'n8', at: '2026-03-06 09:30', text: '已搬去上海工作，暂时归档。' },
        ],
      },
    ],

    packages: [
      {
        id: 'p1', name: '海岸自然光 · 精修套系', shoot_type: 'portrait', pricing_mode: 'per_duration',
        base_price: 2400, duration_minutes: 150, shot_min: 120, shot_max: 160, raw_count: 120, retouch_count: 15,
        orders_count: 18, status: 'active', note: '含外景双机位自然光拍摄、全部底片调色直出，棚租/交通另计。',
      },
      {
        id: 'p2', name: '暗调棚拍 · 情绪肖像', shoot_type: 'portrait', pricing_mode: 'fixed',
        base_price: 3200, duration_minutes: 180, shot_min: 150, shot_max: 200, raw_count: 150, retouch_count: 18,
        orders_count: 14, status: 'active', note: '一口价含 80㎡ 暗房影棚租金、多灯位布光与基础造型沟通。',
      },
      {
        id: 'p3', name: 'Cosplay 剧场还原 · 定制', shoot_type: 'cosplay', pricing_mode: 'fixed',
        base_price: 3800, duration_minutes: 240, shot_min: 180, shot_max: 260, raw_count: 180, retouch_count: 20,
        orders_count: 11, status: 'active', note: '含前期分镜情绪板、氛围雾机/色片布光与 20 张精修合成。',
      },
      {
        id: 'p4', name: '轻肖像 · 按张精修', shoot_type: 'other', pricing_mode: 'per_photo',
        base_price: 180, duration_minutes: 60, shot_min: 8, shot_max: 15, raw_count: 30, retouch_count: 8,
        orders_count: 9, status: 'active', note: '起拍 8 张，适合个人主页/简历/播客封面快速出片。',
      },
      {
        id: 'p5', name: '2025 胶片双卷限定（旧）', shoot_type: 'portrait', pricing_mode: 'fixed',
        base_price: 1980, duration_minutes: 90, shot_min: 72, shot_max: 72, raw_count: 72, retouch_count: 6,
        orders_count: 6, status: 'archived', note: '去年胶片活动款，胶卷停产已下架。',
      },
    ],

    orders: [
      {
        id: 'o1', title: '滨海礁石 · 逆光薄纱人像', customer_id: 'c1', package_id: 'p1',
        status: 'scheduled', price: 2400, amount_paid: 1200, deposit_paid: true, balance_paid: false,
        created_at: '2026-12-10', shot_at: null, delivered_at: null, due_date: null, planning: '滨海薄纱 · 已准备',
      },
      {
        id: 'o2', title: '暗调风衣 · 棚拍情绪肖像', customer_id: 'c2', package_id: 'p2',
        status: 'scheduled', price: 3200, amount_paid: 1000, deposit_paid: true, balance_paid: false,
        created_at: '2026-12-11', shot_at: null, delivered_at: null, due_date: null, planning: '暗调胶片棚拍 · 待确认',
      },
      {
        id: 'o3', title: '法式室内 · 午后自然光人像', customer_id: 'c4', package_id: 'p1',
        status: 'retouching', price: 2400, amount_paid: 1200, deposit_paid: true, balance_paid: false,
        created_at: '2026-11-26', shot_at: '2026-12-01', delivered_at: null, due_date: '2026-12-15', planning: null,
      },
      {
        id: 'o4', title: '冬日极简 · 黑白肖像组图', customer_id: 'c5', package_id: 'p2',
        status: 'selected', price: 3200, amount_paid: 1600, deposit_paid: true, balance_paid: false,
        created_at: '2026-12-01', shot_at: '2026-12-07', delivered_at: null, due_date: '2026-12-21', planning: null,
      },
      {
        id: 'o5', title: '剧场光影 · Cosplay 特别企划', customer_id: 'c3', package_id: 'p3',
        status: 'delivered', price: 3800, amount_paid: 1800, deposit_paid: true, balance_paid: false,
        created_at: '2026-11-18', shot_at: '2026-11-25', delivered_at: '2026-12-09', due_date: '2026-12-09', planning: null,
      },
      {
        id: 'o6', title: '秋末银杏 · 双人胶片感写真', customer_id: 'c1', package_id: 'p1',
        status: 'delivered', price: 2400, amount_paid: 1200, deposit_paid: true, balance_paid: false,
        created_at: '2026-11-12', shot_at: '2026-11-28', delivered_at: '2026-12-12', due_date: '2026-12-12', planning: null,
      },
      {
        id: 'o7', title: '圣诞奶油棚拍 · 预约咨询', customer_id: 'c6', package_id: 'p4',
        status: 'consulting', price: 1800, amount_paid: 500, deposit_paid: true, balance_paid: false,
        created_at: '2026-12-10', shot_at: null, delivered_at: null, due_date: null, planning: null,
      },
      {
        id: 'o8', title: '深秋美术馆 · 质感肖像', customer_id: 'c2', package_id: 'p2',
        status: 'closed', price: 3200, amount_paid: 3200, deposit_paid: true, balance_paid: true,
        created_at: '2026-10-20', shot_at: '2026-11-02', delivered_at: '2026-11-14', due_date: '2026-11-16', planning: null,
      },
    ],

    slots: [
      { id: 's1', type: 'hold', date: '2026-12-18', start: '10:00', end: '11:30', title: '周舟 · 棚拍初聊预留', customer_id: 'c6', order_id: 'o7', note: '确认服装与灯光样片，暂留 1.5h', cancelled: false },
      { id: 's2', type: 'shoot', date: '2026-12-18', start: '14:00', end: '16:30', title: '苏晚 · 滨海礁石逆光薄纱', customer_id: 'c1', order_id: 'o1', note: '13:30 到达礁石入口，携带反光板与 50mm F1.2', cancelled: false },
      { id: 's3', type: 'shoot', date: '2026-12-18', start: '16:50', end: '19:30', title: '顾清 · 暗调风衣棚拍', customer_id: 'c2', order_id: 'o2', note: '影棚 B 区，需提前 15 分钟测试烟饼与柔光箱', cancelled: false },
      { id: 's4', type: 'busy', date: '2026-12-19', start: '10:00', end: '12:30', title: '器材保养 & 镜头校准', customer_id: null, order_id: null, note: '35mm / 85mm 送检清洁', cancelled: false },
      { id: 's5', type: 'shoot', date: '2026-12-20', start: '13:30', end: '16:00', title: '沈知意 · 剧场棚拍复拍', customer_id: 'c3', order_id: 'o5', note: '补拍 2 组近景氛围光', cancelled: false },
      { id: 's6', type: 'hold', date: '2026-12-20', start: '15:00', end: '17:00', title: '林溪 · 冬日街拍预留', customer_id: 'c4', order_id: 'o3', note: '与 13:30 棚拍有重叠，待确认是否改至周二', cancelled: false },
      { id: 's7', type: 'shoot', date: '2026-12-22', start: '14:00', end: '16:30', title: '陈默 · 工业风肖像', customer_id: 'c5', order_id: 'o4', note: '黑白高反差硬光', cancelled: false },
      { id: 's8', type: 'shoot', date: '2026-12-25', start: '13:00', end: '15:30', title: '周舟 · 圣诞奶油棚拍', customer_id: 'c6', order_id: 'o7', note: 'A 区自然光影棚', cancelled: false },
      { id: 's9', type: 'shoot', date: '2026-12-18', start: '09:00', end: '10:00', title: '旧预约 · 已改期取消', customer_id: 'c4', order_id: 'o3', note: '客户改约到下周', cancelled: true },
      { id: 's10', type: 'shoot', date: '2026-12-12', start: '14:00', end: '16:30', title: '苏晚 · 银杏外景', customer_id: 'c1', order_id: 'o6', note: '已完成拍摄', cancelled: false },
      { id: 's11', type: 'shoot', date: '2026-12-07', start: '13:00', end: '16:00', title: '陈默 · 黑白肖像组图', customer_id: 'c5', order_id: 'o4', note: '已完成拍摄', cancelled: false },
      { id: 's12', type: 'shoot', date: '2026-12-27', start: '15:00', end: '18:00', title: '顾清 · 年末杂志感外拍', customer_id: 'c2', order_id: 'o8', note: '江边蓝调时刻', cancelled: false },
    ],

    reminders: [
      { id: 'r1', type: 'birthday', due_date: '2026-12-21', customer_id: 'c1', content: '苏晚 3 天后生日，可发祝福并附老客续拍礼遇', status: 'pending' },
      { id: 'r2', type: 'churn', due_date: '2026-12-18', customer_id: 'c3', content: '沈知意已 97 天未约拍（超出个人 42 天节奏），建议推送冬日新布景样片', status: 'pending' },
      { id: 'r3', type: 'plan_assignment_checklist', due_date: '2026-12-18', customer_id: 'c2', content: '核对今晚 16:50 顾清棚拍准备项：烟饼、两盏柔光箱、黑色背景纸', status: 'pending' },
      { id: 'r4', type: 'follow_up', due_date: '2026-12-19', customer_id: 'c4', content: '林溪精修交付已逾期 3 天，今晚同步精修初版预览并确认尾款', status: 'pending' },
      { id: 'r5', type: 'custom', due_date: '2026-12-14', customer_id: 'c6', content: '发送周舟圣诞棚拍服装色系建议表', status: 'done' },
      { id: 'r6', type: 'follow_up', due_date: '2026-12-10', customer_id: 'c7', content: '陆明年度人像回访', status: 'dismissed' },
    ],

    settings: {
      timezone: 'Asia/Shanghai',
      delivery_sla_days: 14,
      buffer_minutes: 45,
      birthday_lead_days: 3,
      follow_up_days: 7,
      telegram_bound: true,
      telegram_handle: '@linyi_studio_bot',
      digest_hour: 9,
      availability: [
        { day: '周一', open: false, range: '休息日' },
        { day: '周二', open: true, range: '10:00 – 19:30' },
        { day: '周三', open: true, range: '10:00 – 19:30' },
        { day: '周四', open: true, range: '10:00 – 20:00' },
        { day: '周五', open: true, range: '10:00 – 20:00' },
        { day: '周六', open: true, range: '09:30 – 20:30' },
        { day: '周日', open: true, range: '09:30 – 20:30' },
      ],
    },
  };

  /* ==================== UI STATE ==================== */
  const state = {
    view: 'dashboard', // dashboard | customers | customer-detail | orders | calendar | packages | reminders | account
    customerDetailId: 'c1',
    customerDetailTab: 'notes', // notes | reminders | orders
    healthTier: 'at_risk',
    custQuery: '',
    custStatus: 'active',
    custChannel: 'all',
    orderStatus: '',
    orderUnpaidOnly: false,
    calView: 'month', // month | week
    calMonth: '2026-12',
    calSelectedDate: TODAY,
    calSelectedSlotId: 's2',
    calDetailOpen: true,
    calFilters: { shoot: true, hold: true, busy: true },
    calShowCancelled: false,
    pkgStatus: 'active',
    remStatus: 'pending',
    remType: 'all',
    remScanResult: null,
    acctTab: 'overview', // overview | profile | security | settings
    folded: false,
  };

  /* ==================== FORMATTERS & HELPERS ==================== */
  const fmtYuan = v => `¥${Number(v || 0).toLocaleString('zh-CN')}`;
  const fmtShortYuan = v => v >= 10000 ? `¥${(v / 10000).toFixed(1)}w` : `¥${Number(v || 0).toLocaleString('zh-CN')}`;
  const getCustomer = id => db.customers.find(c => c.id === id) || null;
  const getPackage = id => db.packages.find(p => p.id === id) || null;
  const minOf = hhmm => { const [h, m] = String(hhmm).split(':').map(Number); return h * 60 + m; };
  const pad2 = n => String(n).padStart(2, '0');
  const nextId = prefix => `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

  function daysBetween(a, b) {
    return Math.round((new Date(`${b}T00:00:00`) - new Date(`${a}T00:00:00`)) / 86400000);
  }

  function slotsConflict(slot) {
    if (slot.cancelled) return false;
    const s1 = minOf(slot.start), e1 = minOf(slot.end);
    return db.slots.some(other =>
      other.id !== slot.id && !other.cancelled && other.date === slot.date &&
      s1 < minOf(other.end) && minOf(other.start) < e1
    );
  }

  function tightTurnaroundFor(slot) {
    if (slot.cancelled || slot.type !== 'shoot') return null;
    const s1 = minOf(slot.start);
    const prev = db.slots
      .filter(o => o.id !== slot.id && !o.cancelled && o.date === slot.date && minOf(o.end) <= s1)
      .sort((a, b) => minOf(b.end) - minOf(a.end))[0];
    if (!prev) return null;
    const gap = s1 - minOf(prev.end);
    return gap < db.settings.buffer_minutes ? { prev, gap } : null;
  }

  function upcomingOpeningsData() {
    return [
      { date: '12月19日 周六', slots: ['14:00–19:30'] },
      { date: '12月21日 周一', slots: ['休息日（可协商加档）'] },
      { date: '12月22日 周二', slots: ['10:00–13:00', '17:15–19:30'] },
      { date: '12月23日 周三', slots: ['10:00–19:30 全天可约'] },
      { date: '12月24日 周四', slots: ['10:00–19:30 全天可约'] },
      { date: '12月26日 周六', slots: ['09:30–20:30 全天可约'] },
    ];
  }

  function openingsCopyString() {
    const lines = upcomingOpeningsData().slice(0, 5).map(d => `· ${d.date}：${d.slots.join(' / ')}`);
    return `近期可约拍摄档期（12月下旬）：\n${lines.join('\n')}\n\n确认档期需预付定金留档，有心仪时间直接发我即可～`;
  }

  /* ==================== THEME, MOTION & TOASTS ==================== */
  function initTheme() {
    try {
      const saved = localStorage.getItem('eurika-crm-proto-theme');
      if (saved === 'light' || saved === 'dark') {
        root.setAttribute('data-theme', saved);
      }
    } catch { /* ignore */ }
    syncThemeLabels();
  }

  function syncThemeLabels() {
    const isLight = root.getAttribute('data-theme') === 'light';
    all('.theme-btn').forEach(btn => btn.setAttribute('aria-label', isLight ? '切换到深色' : '切换到浅色'));
  }

  function toggleTheme() {
    const next = root.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
    const commit = () => {
      root.setAttribute('data-theme', next);
      try { localStorage.setItem('eurika-crm-proto-theme', next); } catch { /* ignore */ }
      syncThemeLabels();
    };
    if (document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      root.classList.add('switching');
      const vt = document.startViewTransition(commit);
      vt.finished.finally(() => root.classList.remove('switching'));
    } else {
      commit();
    }
  }

  window.addEventListener('blur', () => root.setAttribute('data-window-blurred', ''));
  window.addEventListener('focus', () => root.removeAttribute('data-window-blurred'));

  function showToast(msg) {
    const stack = $('#toastStack');
    if (!stack) return;
    const item = document.createElement('div');
    item.className = 'toast-item';
    item.textContent = msg;
    stack.appendChild(item);
    while (stack.children.length > 3) stack.firstElementChild.remove();
    setTimeout(() => {
      item.classList.add('leaving');
      setTimeout(() => item.remove(), 170);
    }, 2400);
  }

  /* ==================== KETTU GLIDE & SEGMENTED PHYSICS ==================== */
  function bindGlideScopes(ctx = document) {
    all('.glide-scope', ctx).forEach(scope => {
      if (scope.dataset.glideBound) return;
      scope.dataset.glideBound = '1';
      const fill = scope.querySelector('.glide-fill');
      if (!fill) return;
      const move = target => {
        const item = target?.closest('[data-glide-item]');
        if (!item || !scope.contains(item) || item.disabled) return;
        const sr = scope.getBoundingClientRect();
        const ir = item.getBoundingClientRect();
        fill.style.width = `${ir.width}px`;
        fill.style.height = `${ir.height}px`;
        fill.style.transform = `translate3d(${ir.left - sr.left + scope.scrollLeft}px, ${ir.top - sr.top + scope.scrollTop}px, 0)`;
        fill.classList.toggle('is-danger', item.classList.contains('danger'));
        scope.classList.add('glide-on');
      };
      scope.addEventListener('pointerover', e => move(e.target));
      scope.addEventListener('focusin', e => move(e.target));
      scope.addEventListener('pointerleave', () => scope.classList.remove('glide-on'));
      scope.addEventListener('focusout', e => {
        if (!scope.contains(e.relatedTarget)) scope.classList.remove('glide-on');
      });
    });
  }

  function syncSegmented(seg, instant = false) {
    const thumb = seg.querySelector('.seg-thumb');
    const active = seg.querySelector('.seg-btn.active');
    if (!thumb || !active) return;
    const sr = seg.getBoundingClientRect();
    const ar = active.getBoundingClientRect();
    if (!sr.width || !ar.width) return;
    const left = ar.left - sr.left + seg.scrollLeft;
    const right = seg.scrollWidth - (left + ar.width);
    const prevLeft = parseFloat(seg.dataset.prevLeft);
    if (!instant && Number.isFinite(prevLeft)) {
      seg.dataset.dir = left < prevLeft ? 'left' : 'right';
    }
    if (instant) delete seg.dataset.ready;
    thumb.style.left = `${left}px`;
    thumb.style.right = `${right}px`;
    seg.dataset.prevLeft = String(left);
    if (instant) {
      void thumb.offsetWidth;
      seg.dataset.ready = '1';
    } else {
      seg.dataset.ready = '1';
    }
  }

  function syncAllSegmented(instant = false) {
    all('.seg-control').forEach(seg => syncSegmented(seg, instant));
  }

  /* ==================== CUSTOM POPOVER (ZERO NATIVE <select>) ==================== */
  let activePopover = null;
  let activeAnchor = null;

  function closePopover() {
    if (activePopover) activePopover.remove();
    if (activeAnchor) activeAnchor.setAttribute('aria-expanded', 'false');
    activePopover = null;
    activeAnchor = null;
  }

  function openPopover(anchor, items, opts = {}) {
    if (activeAnchor === anchor) { closePopover(); return; }
    closePopover();
    closeQuickNote();
    const host = $('#popoverHost');
    const pop = document.createElement('div');
    pop.className = 'popover glide-scope';
    pop.setAttribute('role', 'menu');
    let html = '<span class="glide-fill" aria-hidden="true"></span>';
    if (opts.head) html += `<div class="pop-head">${esc(opts.head)}</div>`;
    items.forEach((it, idx) => {
      if (it.sep) { html += '<span class="pop-sep" role="separator"></span>'; return; }
      html += `
        <button type="button" class="pop-item${it.checked ? ' is-checked' : ''}${it.danger ? ' danger' : ''}"
          role="menuitem" data-glide-item data-pop-idx="${idx}" ${it.disabled ? 'disabled' : ''}>
          <span style="min-width:0;flex:1;">
            <span>${esc(it.label)}</span>
            ${it.sub ? `<span class="pop-sub">${esc(it.sub)}</span>` : ''}
          </span>
          ${it.checked ? SVG.check : ''}
        </button>`;
    });
    pop.innerHTML = html;
    host.appendChild(pop);

    const ar = anchor.getBoundingClientRect();
    const pr = pop.getBoundingClientRect();
    const gap = 6;
    let left = opts.align === 'right' ? ar.right - pr.width : ar.left;
    if (opts.minWidthMatch) {
      pop.style.minWidth = `${Math.max(174, ar.width)}px`;
    }
    const pr2 = pop.getBoundingClientRect();
    if (opts.align === 'right') left = ar.right - pr2.width;
    left = Math.max(10, Math.min(left, innerWidth - pr2.width - 10));
    const spaceBelow = innerHeight - ar.bottom - 12;
    const openUp = opts.preferUp || (spaceBelow < pr2.height && ar.top > spaceBelow);
    let top = openUp ? ar.top - pr2.height - gap : ar.bottom + gap;
    top = Math.max(10, Math.min(top, innerHeight - pr2.height - 10));
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
    pop.style.setProperty('--pop-ox', opts.align === 'right' ? 'right' : 'left');
    pop.style.setProperty('--pop-oy', openUp ? 'bottom' : 'top');

    anchor.setAttribute('aria-expanded', 'true');
    activePopover = pop;
    activeAnchor = anchor;
    bindGlideScopes(pop);

    pop.addEventListener('click', e => {
      const btn = e.target.closest('[data-pop-idx]');
      if (!btn) return;
      const item = items[Number(btn.dataset.popIdx)];
      closePopover();
      if (item && item.onSelect) item.onSelect();
    });
  }

  document.addEventListener('pointerdown', e => {
    if (activePopover && !activePopover.contains(e.target) && !activeAnchor?.contains(e.target)) {
      closePopover();
    }
    const qn = $('#quickNoteHost .quick-note-pop');
    if (qn && !qn.contains(e.target) && !e.target.closest('[data-quick-note]')) {
      closeQuickNote();
    }
  });

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      closePopover();
      closeQuickNote();
      hideHoverCard();
    }
  });

  /* ==================== QUICK NOTE POPOVER ==================== */
  function closeQuickNote() {
    $('#quickNoteHost').innerHTML = '';
  }

  function openQuickNote(anchor, customerId) {
    closePopover();
    closeQuickNote();
    const cust = getCustomer(customerId);
    if (!cust) return;
    const host = $('#quickNoteHost');
    const box = document.createElement('div');
    box.className = 'quick-note-pop';
    box.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;">
        <span style="font-size:12px;font-weight:550;color:var(--ink-strong);">随手记 · ${esc(cust.display_name)}</span>
        <button type="button" class="icon-btn xs" id="qnClose" aria-label="关闭">${SVG.x}</button>
      </div>
      <textarea class="textarea" id="qnInput" rows="2" placeholder="记一条沟通要点，Enter 保存…" style="min-height:60px;"></textarea>
      <div style="display:flex;justify-content:flex-end;gap:6px;">
        <button type="button" class="btn btn-xs" id="qnCancel">取消</button>
        <button type="button" class="btn btn-xs btn-primary" id="qnSave">保存备注</button>
      </div>`;
    host.appendChild(box);
    const ar = anchor.getBoundingClientRect();
    const br = box.getBoundingClientRect();
    const left = Math.max(10, Math.min(ar.right - br.width, innerWidth - br.width - 10));
    const top = Math.max(10, Math.min(ar.bottom + 6, innerHeight - br.height - 10));
    box.style.left = `${left}px`;
    box.style.top = `${top}px`;
    const input = $('#qnInput', box);
    input.focus();
    const save = () => {
      const text = input.value.trim();
      if (!text) return;
      cust.notes.unshift({ id: nextId('n'), at: `${TODAY} 11:25`, text });
      closeQuickNote();
      showToast(`已为「${cust.display_name}」添加备注`);
      if (state.view === 'customer-detail') renderView();
    };
    $('#qnClose', box).onclick = closeQuickNote;
    $('#qnCancel', box).onclick = closeQuickNote;
    $('#qnSave', box).onclick = save;
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); save(); }
    });
  }

  /* ==================== SLOT HOVER PREVIEW CARD ==================== */
  function showHoverCard(anchor, slot) {
    if (innerWidth <= 800) return;
    const host = $('#hoverCardHost');
    const cust = slot.customer_id ? getCustomer(slot.customer_id) : null;
    const conflict = slotsConflict(slot);
    const card = document.createElement('div');
    card.className = 'slot-hover-card';
    card.innerHTML = `
      <div style="display:flex;align-items:center;gap:6px;">
        <span class="badge ${slot.type === 'shoot' ? 'badge-shoot' : slot.type === 'hold' ? 'badge-warn' : ''}">${SLOT_TYPE_MAP[slot.type]}</span>
        <span class="num" style="font-size:11px;color:var(--mute);margin-left:auto;">${slot.start}–${slot.end}</span>
      </div>
      <h4>${esc(slot.title)}</h4>
      ${cust ? `<p>客户：${esc(cust.display_name)} · ${CHANNEL_MAP[cust.channel]}</p>` : ''}
      ${slot.note ? `<p style="margin-top:3px;">${esc(slot.note)}</p>` : ''}
      ${conflict ? '<p style="margin-top:5px;color:var(--danger);font-weight:540;">时间存在重叠，点击查看详情</p>' : ''}`;
    host.innerHTML = '';
    host.appendChild(card);
    const ar = anchor.getBoundingClientRect();
    const cr = card.getBoundingClientRect();
    let left = ar.right + 10;
    if (left + cr.width > innerWidth - 12) left = ar.left - cr.width - 10;
    left = Math.max(10, left);
    const top = Math.max(10, Math.min(ar.top, innerHeight - cr.height - 10));
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
  }
  function hideHoverCard() { $('#hoverCardHost').innerHTML = ''; }

  /* ==================== SIDEBAR CHROME & NAVIGATION ==================== */
  function syncSidebarChrome() {
    const pendingCount = db.reminders.filter(r => r.status === 'pending').length;
    const todayShoots = db.slots.filter(s => s.date === TODAY && s.type === 'shoot' && !s.cancelled).length;
    $('#navRemCount').textContent = String(pendingCount);
    $('#sidePulseMain').textContent = `${todayShoots} 场拍摄 · ${pendingCount} 条待办`;
    const activeKey = state.view === 'customer-detail' ? 'customers' : state.view;
    all('#crmNavList .nav-item, #mobileBottomNav button').forEach(btn => {
      const hit = btn.dataset.nav === activeKey;
      btn.classList.toggle('current', hit);
      if (hit) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });
    body.dataset.view = state.view;
  }

  function navigate(view, opts = {}) {
    closePopover();
    closeQuickNote();
    hideHoverCard();
    closeMobileNav();
    state.view = view;
    if (opts.customerId) state.customerDetailId = opts.customerId;
    if (opts.customerTab) state.customerDetailTab = opts.customerTab;
    if (opts.orderStatus !== undefined) state.orderStatus = opts.orderStatus;
    if (opts.calDate) { state.calSelectedDate = opts.calDate; state.calDetailOpen = true; }
    if (opts.acctTab) state.acctTab = opts.acctTab;
    syncSidebarChrome();
    renderView();
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function closeMobileNav() {
    body.classList.remove('nav-open');
    $('#navShade').hidden = true;
  }

  /* ==================== VIEW 1: DASHBOARD ==================== */
  function renderDashboard() {
    const todaySlots = db.slots.filter(s => s.date === TODAY && !s.cancelled).sort((a, b) => minOf(a.start) - minOf(b.start));
    const todayShoots = todaySlots.filter(s => s.type === 'shoot');
    const nextShoot = todayShoots.find(s => minOf(s.end) > NOW_MIN) || todayShoots[0];
    const pendingRems = db.reminders.filter(r => r.status === 'pending');

    // Delivery queue (shot/selected/retouching)
    const deliveryQueue = db.orders
      .filter(o => ['shot', 'selected', 'retouching'].includes(o.status))
      .map(o => {
        const cust = getCustomer(o.customer_id);
        const daysLeft = o.due_date ? daysBetween(TODAY, o.due_date) : 7;
        const pct = Math.min(100, Math.max(12, Math.round(((db.settings.delivery_sla_days - daysLeft) / db.settings.delivery_sla_days) * 100)));
        return { order: o, cust, daysLeft, pct, overdue: daysLeft < 0 };
      })
      .sort((a, b) => a.daysLeft - b.daysLeft);

    // Revenue waterfall calculations
    const receivableOrders = db.orders.filter(o => o.status === 'delivered' && !o.balance_paid);
    const receivableSum = receivableOrders.reduce((acc, o) => acc + Math.max(0, o.price - o.amount_paid), 0);
    const closedBase = 24800 + db.orders.filter(o => o.status === 'closed').reduce((a, o) => a + o.price, 0);
    const confirmedSum = closedBase;
    const pipelineSum = db.orders.filter(o => ['consulting', 'scheduled', 'shot', 'selected', 'retouching'].includes(o.status)).reduce((a, o) => a + o.price, 0);
    const wfTotal = confirmedSum + receivableSum + pipelineSum || 1;
    const wfSegs = [
      { key: 'confirmed', label: '已确认收入', note: '近 30 天已结清及已收现', value: confirmedSum, pct: Math.round(confirmedSum / wfTotal * 100) },
      { key: 'receivable', label: '待收尾款', note: `${receivableOrders.length} 笔已交付未结清`, value: receivableSum, pct: Math.round(receivableSum / wfTotal * 100), clickable: true },
      { key: 'pipeline', label: '在途预约', note: '定档及后期制作中总额', value: pipelineSum, pct: Math.max(8, 100 - Math.round(confirmedSum / wfTotal * 100) - Math.round(receivableSum / wfTotal * 100)) },
    ];

    // Health cohorts
    const tiers = [
      { key: 'new', label: '待激活', hint: '建档尚无拍摄记录', cta: '发首拍邀约' },
      { key: 'active', label: '活跃', hint: '比值 ≤ 1.0x 个人拍摄节奏', cta: '发近况问候' },
      { key: 'sleeping', label: '沉睡', hint: '1.0x – 1.8x 节奏', cta: '推新季样片' },
      { key: 'at_risk', label: '高危', hint: '1.8x – 3.0x · 按累计贡献排序', cta: '复制挽回文案' },
      { key: 'lost', label: '已流失', hint: '> 3.0x 节奏（资产盘点口径）', cta: '复制唤醒文案' },
    ];
    const totalCust = db.customers.length;
    const tierCounts = tiers.map(t => ({ ...t, rows: db.customers.filter(c => c.health === t.key) }));
    const activeTier = tierCounts.find(t => t.key === state.healthTier) || tierCounts[3];

    // Timeline geometry (09:00 - 20:00 => 660 min)
    const tlStart = 9 * 60, tlEnd = 20 * 60, tlH = 232;
    const yOf = m => ((m - tlStart) / (tlEnd - tlStart)) * tlH;
    const rules = [9, 11, 13, 15, 17, 19].map(h => h * 60);

    // Mini utilization calendar (Dec 2026 starts Tuesday, offset 1)
    const utilCells = [];
    utilCells.push('<div></div>');
    for (let d = 1; d <= 31; d++) {
      const ds = `2026-12-${pad2(d)}`;
      const daySlots = db.slots.filter(s => s.date === ds && !s.cancelled);
      const shoots = daySlots.filter(s => s.type === 'shoot').length;
      const holds = daySlots.filter(s => s.type === 'hold').length;
      const hasConflict = daySlots.some(slotsConflict);
      const cls = ['dv2-util-day'];
      if (ds < TODAY) cls.push('is-past');
      if (ds === TODAY) cls.push('is-today');
      if (shoots >= 2) cls.push('lv3');
      else if (shoots === 1) cls.push('lv2');
      else if (holds > 0) cls.push('is-hold');
      else if ([4, 6, 10, 14, 15, 29].includes(d)) cls.push('lv1');
      if (hasConflict) cls.push('is-conflict');
      utilCells.push(`<button type="button" class="${cls.join(' ')}" data-jump-cal="${ds}" title="2026-12-${pad2(d)} · ${shoots} 场拍摄">${d}</button>`);
    }

    const channelsMatrix = [
      { label: '小红书', sub: '3 位 · 10 单', total: 26200, pct: 48, segs: [{ k: 'portrait', v: 12800, p: 49 }, { k: 'cosplay', v: 11600, p: 44 }, { k: 'other', v: 1800, p: 7 }] },
      { label: '老客转介绍', sub: '1 位 · 3 单', total: 11400, pct: 21, segs: [{ k: 'portrait', v: 8200, p: 72 }, { k: 'cosplay', v: 3200, p: 28 }] },
      { label: '微信私域', sub: '2 位 · 4 单', total: 9800, pct: 18, segs: [{ k: 'portrait', v: 5600, p: 57 }, { k: 'other', v: 4200, p: 43 }] },
      { label: '抖音', sub: '1 位 · 3 单', total: 7400, pct: 13, segs: [{ k: 'portrait', v: 7400, p: 100 }] },
    ];

    return `
      <header class="page-head stagger" style="--i:0">
        <div>
          <h1>今天有 ${todayShoots.length} 场拍摄</h1>
          <div class="sub">2026年12月18日 星期五 · ${pendingRems.length} 条待办需处理</div>
        </div>
        <div class="head-actions">
          <button type="button" class="btn" data-go="calendar">查看档期</button>
          <button type="button" class="btn btn-primary" data-action="new-customer">${SVG.plus} 30 秒建档</button>
        </div>
      </header>

      <!-- L1: Focus Strip -->
      <section class="dv2-focus-strip stagger" style="--i:1">
        <article class="dv2-focus-next">
          <div class="dv2-focus-top">
            <span class="dv2-focus-eyebrow">下一场拍摄</span>
            <span class="dv2-focus-countdown">距开拍 1h 45m</span>
          </div>
          <div class="dv2-focus-main">
            <div class="dv2-focus-when">
              <span class="dv2-focus-time">${nextShoot ? nextShoot.start : '—'}</span>
              <span class="dv2-focus-dur">${nextShoot ? `— ${nextShoot.end} · 2h 30m` : '今日暂无待拍'}</span>
            </div>
            <div class="dv2-focus-who">
              <span class="acct-avatar md">${nextShoot ? esc(getCustomer(nextShoot.customer_id)?.display_name?.[0] || '拍') : '—'}</span>
              <div style="min-width:0;">
                <div class="name">${nextShoot ? esc(getCustomer(nextShoot.customer_id)?.display_name || nextShoot.title) : '今日空闲'}</div>
                <div class="sub">${nextShoot ? esc(nextShoot.note) : '去档期日历挑一天开新单'}</div>
              </div>
            </div>
            <div class="dv2-focus-actions">
              ${nextShoot?.customer_id ? `<button type="button" class="btn btn-sm btn-primary" data-open-customer="${nextShoot.customer_id}">客户档案</button>` : ''}
              ${nextShoot?.customer_id ? `<button type="button" class="btn btn-sm" data-open-customer="${nextShoot.customer_id}" data-customer-tab="orders">订单详情</button>` : ''}
              <button type="button" class="btn btn-sm btn-ghost" data-jump-cal="${TODAY}">今日详情 →</button>
            </div>
          </div>
        </article>

        <section class="card">
          <div class="card-head">
            <h2 class="card-title">今日时间轴 <span class="count">· ${todayShoots.length} 场拍摄，1 段空档</span></h2>
            <button type="button" class="link-btn" data-go="calendar">打开日历 →</button>
          </div>
          <div class="dv2-timeline">
            ${rules.map(m => `<div class="dv2-tl-rule" style="top:${yOf(m)}px"></div><div class="dv2-tl-hour" style="top:${yOf(m)}px">${pad2(m / 60)}:00</div>`).join('')}
            <div class="dv2-tl-gap" style="top:${yOf(11 * 60 + 40)}px;height:${Math.max(24, yOf(13 * 60 + 50) - yOf(11 * 60 + 40))}px;">空档 11:30–14:00</div>
            ${todaySlots.map(s => {
              const top = yOf(minOf(s.start));
              const h = Math.max(26, yOf(minOf(s.end)) - top - 3);
              return `<div class="dv2-tl-item dv2-tl-${s.type}" style="top:${top}px;height:${h}px;" data-jump-cal="${TODAY}" title="${esc(s.title)}">
                <span class="t">${esc(s.title)}</span>
                <span class="m">${s.start}–${s.end}</span>
              </div>`;
            }).join('')}
            <div class="dv2-tl-now" style="top:${yOf(NOW_MIN)}px;"><span class="dv2-tl-now-label">现在 12:15</span></div>
          </div>
          <div class="dv2-tl-legend">
            <span><i class="dot" style="background:var(--crm-shoot)"></i>拍摄</span>
            <span><i class="dot" style="background:var(--amber)"></i>预留</span>
            <span><i class="dot" style="background:var(--mute)"></i>个人占用</span>
            <span><i class="dot" style="background:var(--ink-strong)"></i>当前时间</span>
          </div>
        </section>
      </section>

      <!-- L2: Operations -->
      <div class="two-col section-gap stagger" style="--i:2">
        <section class="card">
          <div class="card-head">
            <h2 class="card-title">今日待办 · 近 3 天 <span class="count">· ${pendingRems.length}</span></h2>
            <button type="button" class="link-btn" data-go="reminders">全部提醒 →</button>
          </div>
          <div class="row-list">
            ${pendingRems.length === 0
              ? '<div class="empty-box"><strong>待办已清空</strong><p>今天可以专心拍摄了</p></div>'
              : pendingRems.map(r => {
                const cust = getCustomer(r.customer_id);
                return `
                  <div class="op-row">
                    <div class="grow">
                      <div class="op-row-head">
                        <span class="badge ${r.type === 'churn' ? 'badge-warn' : r.type === 'birthday' ? 'badge-ok' : ''}">${REMINDER_TYPES[r.type]}</span>
                        <span class="num" style="font-size:11.5px;color:var(--mute);">${r.due_date}</span>
                        ${cust ? `<button type="button" class="link-btn" style="padding:0 4px;" data-open-customer="${cust.id}">${esc(cust.display_name)}</button>` : ''}
                      </div>
                      <div class="op-row-title" style="margin-top:3px;">${esc(r.content)}</div>
                    </div>
                    <div class="op-row-actions">
                      <button type="button" class="btn btn-xs" data-rem-act="done" data-rem-id="${r.id}">完成</button>
                      <button type="button" class="btn btn-xs btn-ghost" data-rem-act="dismiss" data-rem-id="${r.id}">忽略</button>
                    </div>
                  </div>`;
              }).join('')}
          </div>
        </section>

        <section class="card">
          <div class="card-head">
            <h2 class="card-title">后期交付 <span class="count">· ${deliveryQueue.length} 单未交付 · 承诺拍后 ${db.settings.delivery_sla_days} 天交片</span></h2>
            <button type="button" class="link-btn" data-go-orders="shot">拍摄后订单 →</button>
          </div>
          <div class="row-list">
            ${deliveryQueue.map(({ order, cust, daysLeft, pct, overdue }) => `
              <div class="op-row">
                <div class="grow">
                  <div class="op-row-head">
                    <span class="badge ${overdue ? 'badge-danger' : 'badge-warn'}">${ORDER_STATUS_MAP[order.status]}</span>
                    <button type="button" class="link-btn" style="padding:0;color:var(--ink-strong);font-weight:530;font-size:13.5px;" data-open-customer="${order.customer_id}" data-customer-tab="orders">${esc(order.title)}</button>
                  </div>
                  <div class="op-row-meta">
                    <span>${esc(cust?.display_name || '')}</span>
                    <span>·</span>
                    <span class="num">拍摄 ${order.shot_at}</span>
                    <span>·</span>
                    <span class="num">应交 ${order.due_date}</span>
                  </div>
                </div>
                <div class="sla-gauge">
                  <div class="sla-track"><div class="sla-fill ${overdue ? 'is-overdue' : daysLeft <= 3 ? 'is-warn' : ''}" style="width:${pct}%"></div></div>
                  <div class="sla-label ${overdue ? 'is-overdue' : ''}">${overdue ? `逾期 ${Math.abs(daysLeft)} 天` : `剩 ${daysLeft} 天`}</div>
                </div>
              </div>`).join('')}
          </div>
        </section>
      </div>

      <!-- L3: Financial & Schedule Utilization -->
      <div class="two-col section-gap stagger" style="--i:3">
        <section class="card">
          <div class="card-head">
            <h2 class="card-title">收入构成 <span class="count">· 已确认 / 待收 / 在途</span></h2>
          </div>
          <div class="dv2-wf-head">
            <div class="dv2-wf-total">
              <span class="k">近 30 天已确认收入</span>
              <span class="v">${fmtYuan(confirmedSum)}</span>
            </div>
            <span class="dv2-trend up">${SVG.trendUp} +18.4% 环比</span>
          </div>
          <div class="dv2-wf-bar">
            ${wfSegs.filter(s => s.value > 0).map(s => `
              <div class="dv2-wf-seg dv2-wf-${s.key}" style="width:${s.pct}%" title="${s.label} ${fmtYuan(s.value)}">
                ${s.pct >= 14 ? fmtShortYuan(s.value) : ''}
              </div>`).join('')}
          </div>
          <div class="dv2-wf-legend">
            ${wfSegs.map(s => `
              <button type="button" class="dv2-wf-leg-row" ${s.clickable ? 'data-action="open-receivables"' : ''}>
                <span class="swatch dv2-wf-${s.key}"></span>
                <span class="k">${s.label}</span>
                <span class="d">· ${s.note}</span>
                ${s.clickable && receivableOrders.length > 0 ? '<span class="cta-tag">查看明细 →</span>' : ''}
                <span class="v">${fmtYuan(s.value)}</span>
              </button>`).join('')}
          </div>
          <div class="dv2-kpi-row">
            <div class="dv2-kpi"><div class="k">平均客单</div><div class="v">¥2,850</div><div class="d">近 30 天 10 单</div></div>
            <div class="dv2-kpi"><div class="k">已收现金</div><div class="v">${fmtShortYuan(confirmedSum + 5100)}</div><div class="d">含在途定金</div></div>
            <div class="dv2-kpi"><div class="k">待收笔数</div><div class="v">${receivableOrders.length} 笔</div><div class="d">已交付未结清</div></div>
            <div class="dv2-kpi"><div class="k">尾款回收</div><div class="v">89%</div><div class="d">交片 7 日内</div></div>
          </div>
        </section>

        <section class="card">
          <div class="card-head">
            <h2 class="card-title">档期利用率 <span class="count">· 2026年12月</span></h2>
            <button type="button" class="btn btn-xs" data-action="copy-openings">${SVG.copy} 复制可约文案</button>
          </div>
          <div class="dv2-util-head">
            <span class="dv2-util-rate">74%</span>
            <span class="dv2-util-sub">12 场拍摄 · 2 天仅预留 · 9 天有空档 · 1 天冲突</span>
          </div>
          <div class="dv2-util-cal">
            ${['一', '二', '三', '四', '五', '六', '日'].map(d => `<div class="dv2-util-dow">${d}</div>`).join('')}
            ${utilCells.join('')}
          </div>
          <div class="dv2-open-box">
            <div class="dv2-open-head">
              <span>未来 14 天可约空档速览（共 <b class="num" style="color:var(--ink-strong);">6</b> 天）</span>
              <button type="button" class="link-btn" data-go="calendar">全部空档 →</button>
            </div>
            <div class="dv2-open-chips">
              ${upcomingOpeningsData().slice(0, 4).map(d => `<span class="dv2-open-chip">${d.date.split(' ')[0]} ${d.slots[0].split(' ')[0]}</span>`).join('')}
            </div>
          </div>
        </section>
      </div>

      <!-- L4: Customer Health & Channel Matrix -->
      <div class="two-col section-gap stagger" style="--i:4">
        <section class="card">
          <div class="card-head">
            <h2 class="card-title">健康度分层 <span class="count">· 共 ${totalCust} 位在册客户 · 按个人拍摄节奏分层</span></h2>
            <button type="button" class="link-btn" data-go="customers">全部客户 →</button>
          </div>
          <div class="dv2-cohort-bar">
            ${tierCounts.map(t => {
              const pct = Math.max(12, Math.round((t.rows.length / Math.max(1, totalCust)) * 100));
              return `
                <button type="button" class="dv2-cohort-seg dv2-cohort-${t.key}${t.key === state.healthTier ? ' is-active' : ''}"
                  style="flex:${Math.max(1, t.rows.length)}" data-health-tier="${t.key}" title="${t.label} · ${t.rows.length} 位">
                  <span class="n">${t.rows.length}</span>
                  <span class="l">${t.label}</span>
                </button>`;
            }).join('')}
          </div>
          ${state.healthTier === 'at_risk' ? `
            <div class="dv2-cohort-crossref">其中 1 位已生成唤回提醒，见上方「今日待办」，处理完记得回来闭环。</div>
          ` : ''}
          <div class="dv2-cohort-title">${activeTier.label}客户 <span>· ${activeTier.rows.length} 位 · ${activeTier.hint}</span></div>
          <div class="dv2-risk-list">
            ${activeTier.rows.length === 0
              ? '<div class="empty-box" style="padding:20px;"><strong>这一层暂时没有客户</strong><p>点上方色块切换其他分层</p></div>'
              : activeTier.rows.map(c => {
                const ratio = c.since_days != null ? (c.since_days / c.cadence_days).toFixed(1) : null;
                const fillPct = ratio ? Math.min(100, Math.round(Number(ratio) / 3 * 100)) : 0;
                const tone = state.healthTier === 'lost' ? 'var(--danger)' : state.healthTier === 'at_risk' ? 'var(--amber)' : state.healthTier === 'active' ? 'var(--ok)' : 'var(--mute)';
                return `
                  <div class="dv2-risk-row">
                    <div class="grow">
                      <div class="dv2-risk-name">
                        <button type="button" class="link-btn" style="padding:0;color:var(--ink-strong);font-size:13px;font-weight:560;" data-open-customer="${c.id}">${esc(c.display_name)}</button>
                        <span class="badge">${CHANNEL_MAP[c.channel]}</span>
                      </div>
                      <div class="dv2-risk-meta">
                        ${c.since_days != null
                          ? `距上次拍摄 <b class="num">${c.since_days}</b> 天 · 个人节奏 <b class="num">${c.cadence_days}</b> 天`
                          : `建档 <b class="num">${c.created_days_ago || 8}</b> 天，尚无拍摄记录`}
                      </div>
                    </div>
                    <div class="dv2-risk-ltv">
                      <span class="v">${fmtYuan(c.total_spend)}</span>
                      <span class="k">累计贡献</span>
                    </div>
                    <div class="dv2-risk-gauge">
                      <div class="sla-track"><div class="sla-fill" style="width:${fillPct}%;background:${tone};"></div></div>
                      <div class="sla-label">${ratio ? `${ratio}×` : '—'}</div>
                    </div>
                    <button type="button" class="btn btn-xs" data-copy-reach="${c.id}" data-tier-label="${activeTier.label}">${activeTier.cta}</button>
                  </div>`;
              }).join('')}
          </div>
          <details class="dv2-cohort-explain">
            <summary>判定口径与基线说明</summary>
            <p>判定口径：距上次拍摄天数 ÷ 客户历史平均拍摄间隔。≤1.0× 活跃、≤1.8× 沉睡、≤3.0× 高危、&gt;3.0× 已流失；高危与已流失层按累计贡献倒序排列，优先挽回高价值老客。</p>
          </details>
        </section>

        <section class="card">
          <div class="card-head">
            <h2 class="card-title">渠道 × 类型 收入分布 <span class="count">· 累计已结清</span></h2>
          </div>
          <div class="dv2-mx-legend">
            <span><i style="background:var(--wf-confirmed)"></i>写真</span>
            <span><i style="background:var(--wf-receivable)"></i>Cosplay</span>
            <span><i style="background:var(--wf-pipeline)"></i>其他</span>
          </div>
          <div>
            ${channelsMatrix.map(row => `
              <div class="dv2-mx-row">
                <div class="dv2-mx-label">${row.label}<small>${row.sub}</small></div>
                <div class="dv2-mx-track">
                  ${row.segs.map(s => `<span class="dv2-mx-seg dv2-mx-${s.k}" style="width:${s.p}%" title="${SHOOT_TYPE_MAP[s.k]} ${fmtYuan(s.v)}">${s.p >= 24 ? fmtShortYuan(s.v) : ''}</span>`).join('')}
                </div>
                <div class="dv2-mx-total">${fmtShortYuan(row.total)}<small>${row.pct}%</small></div>
              </div>`).join('')}
          </div>
          <div class="dv2-insight">小红书贡献了 48% 累计收入，其中 Cosplay 复购客单最高；老客转介绍单均贡献 ¥3,800，成单周期最短。</div>
        </section>
      </div>`;
  }

  /* ==================== VIEW 2: CUSTOMERS LIST ==================== */
  function renderCustomers() {
    const q = state.custQuery.trim().toLowerCase();
    const list = db.customers.filter(c => {
      if (state.custStatus !== 'all' && c.status !== state.custStatus) return false;
      if (state.custChannel !== 'all' && c.channel !== state.custChannel) return false;
      if (q) {
        const hay = [c.display_name, c.real_name, c.phone, ...c.identities.map(i => i.handle)].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return `
      <header class="page-head stagger" style="--i:0">
        <div>
          <h1>客户</h1>
          <div class="sub">共 <span class="num">${list.length}</span> 位 · 私域渠道统一管理</div>
        </div>
        <div class="head-actions">
          <button type="button" class="btn btn-primary" data-action="new-customer">${SVG.plus} 30 秒建档</button>
        </div>
      </header>

      <div class="toolbar-bar stagger" style="--i:1">
        <div class="toolbar-group" style="flex:1;min-width:240px;">
          <label class="search-box">
            ${SVG.search}
            <input class="input" id="custSearchInput" type="search" value="${esc(state.custQuery)}" placeholder="搜索昵称 / 手机号 / 平台账号…">
          </label>
          <div class="seg-control compact" data-seg="cust-status">
            <span class="seg-thumb" aria-hidden="true"></span>
            ${[['active', '经营中'], ['archived', '已归档'], ['all', '全部']].map(([k, l]) =>
              `<button type="button" class="seg-btn${state.custStatus === k ? ' active' : ''}" data-cust-status="${k}">${l}</button>`
            ).join('')}
          </div>
        </div>
        <div class="toolbar-group">
          <button type="button" class="soft-chip${state.custChannel === 'all' ? ' active' : ''}" data-cust-ch="all">全部渠道</button>
          ${CHANNELS.map(([k, l]) => `<button type="button" class="soft-chip${state.custChannel === k ? ' active' : ''}" data-cust-ch="${k}">${l}</button>`).join('')}
        </div>
      </div>

      ${list.length === 0 ? `<div class="card"><div class="empty-box"><strong>当前筛选下暂无客户</strong><p>试试清空搜索词或切换筛选条件</p></div></div>` : `
        <div class="table-card desktop-only stagger" style="--i:2">
          <table class="data">
            <thead>
              <tr>
                <th>客户</th>
                <th>来源</th>
                <th>约单</th>
                <th>最近拍摄</th>
                <th>策划</th>
                <th>状态</th>
                <th style="text-align:right;">快捷操作</th>
              </tr>
            </thead>
            <tbody>
              ${list.map(c => `
                <tr data-open-customer="${c.id}">
                  <td>
                    <div class="cell-customer">
                      <span class="acct-avatar md">${esc(c.display_name[0])}</span>
                      <div>
                        <div class="nm">${esc(c.display_name)}</div>
                        <div class="dt">${c.created_at}</div>
                      </div>
                    </div>
                  </td>
                  <td><span class="badge">${CHANNEL_MAP[c.channel]}</span></td>
                  <td><span class="num">${c.orders_count}</span> 单</td>
                  <td class="num" style="color:var(--mute);">${c.last_shot_at || '暂无'}</td>
                  <td>${c.planning ? `<span class="badge badge-shoot">${esc(c.planning)}</span>` : '<span style="color:var(--faint-ink);">—</span>'}</td>
                  <td><span class="badge ${c.status === 'active' ? 'badge-ok' : ''}">${c.status === 'active' ? '经营中' : '已归档'}</span></td>
                  <td style="text-align:right;">
                    <button type="button" class="btn btn-xs" data-quick-note="${c.id}">${SVG.note} 随手记</button>
                  </td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>

        <div class="mobile-customer-list stagger" style="--i:2">
          ${list.map(c => `
            <article class="mobile-cust-card" data-open-customer="${c.id}">
              <div style="display:flex;align-items:center;gap:10px;">
                <span class="acct-avatar md">${esc(c.display_name[0])}</span>
                <div style="flex:1;min-width:0;">
                  <div style="font-weight:560;color:var(--ink-strong);">${esc(c.display_name)}</div>
                  <div style="font-size:11.5px;color:var(--mute);">${CHANNEL_MAP[c.channel]} · <span class="num">${c.orders_count}</span> 单 · 最近 ${c.last_shot_at || '暂无'}</div>
                </div>
                <span class="badge ${c.status === 'active' ? 'badge-ok' : ''}">${c.status === 'active' ? '经营中' : '已归档'}</span>
              </div>
              <div style="display:flex;align-items:center;justify-content:space-between;">
                ${c.planning ? `<span class="badge badge-shoot">${esc(c.planning)}</span>` : '<span style="font-size:11.5px;color:var(--mute);">暂无策划</span>'}
                <button type="button" class="btn btn-xs" data-quick-note="${c.id}">${SVG.note} 随手记</button>
              </div>
            </article>`).join('')}
        </div>
        <div class="result-meta">显示 ${list.length} / ${db.customers.length} 位客户</div>
      `}`;
  }

  /* ==================== VIEW 3: CUSTOMER DETAIL ==================== */
  function renderCustomerDetail() {
    const c = getCustomer(state.customerDetailId) || db.customers[0];
    const custRems = db.reminders.filter(r => r.customer_id === c.id);
    const custOrders = db.orders.filter(o => o.customer_id === c.id);
    const isArchived = c.status === 'archived';

    return `
      <header class="page-head stagger" style="--i:0">
        <div>
          <div class="crumb"><button type="button" data-go="customers">客户</button> / <span>档案</span></div>
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <h1>${esc(c.display_name)}</h1>
            ${c.planning ? `<span class="badge badge-shoot">${esc(c.planning)}</span>` : ''}
          </div>
        </div>
        <div class="head-actions">
          <button type="button" class="btn btn-sm" data-action="edit-customer" data-id="${c.id}">${SVG.pencil} 编辑档案</button>
          <button type="button" class="btn btn-sm" data-action="toggle-archive-customer" data-id="${c.id}">${SVG.archive} ${isArchived ? '恢复经营' : '归档'}</button>
          ${!isArchived ? `<button type="button" class="btn btn-sm btn-primary" data-action="new-slot" data-customer-id="${c.id}">${SVG.plus} 新建拍摄档期</button>` : ''}
          ${!isArchived ? `<button type="button" class="btn btn-sm" data-action="merge-customer" data-id="${c.id}">${SVG.merge} 合并重复档案</button>` : ''}
          <button type="button" class="btn btn-sm btn-ghost" data-go="customers">${SVG.arrowLeft} 返回列表</button>
        </div>
      </header>

      <div class="detail-grid stagger" style="--i:1">
        <div class="detail-side">
          <section class="card">
            <div class="profile-head">
              <span class="acct-avatar lg">${esc(c.display_name[0])}</span>
              <div>
                <h2>${esc(c.display_name)}</h2>
                <div class="sub">
                  <span class="badge ${isArchived ? '' : 'badge-ok'}">${isArchived ? '已归档' : '活跃'}</span>
                  <span class="num">建档 ${c.created_at}</span>
                </div>
              </div>
            </div>
            <div class="value-strip">
              <div class="vs"><div class="n">${fmtYuan(c.total_spend)}</div><div class="l">累计消费</div></div>
              <div class="vs"><div class="n">${custOrders.length}</div><div class="l">约单</div></div>
              <div class="vs"><div class="n">${c.last_shot_at ? c.last_shot_at.slice(5) : '暂无'}</div><div class="l">最近拍摄</div></div>
            </div>
            <div class="kv-grid">
              <span class="k">真实姓名</span><span class="v">${esc(c.real_name || '未填写')}</span>
              <span class="k">手机号</span><span class="v num">${esc(c.phone || '未填写')}</span>
              <span class="k">生日</span><span class="v num">${esc(c.birthday || '未填写')}</span>
              <span class="k">来源渠道</span><span class="v">${CHANNEL_MAP[c.channel]}</span>
              <span class="k">介绍人</span><span class="v">${esc(c.referrer || '无')}</span>
            </div>
          </section>

          <section class="card">
            <div class="card-head">
              <h2 class="card-title">私域账号 <span class="count">· ${c.identities.length}</span></h2>
              <button type="button" class="btn btn-xs" data-action="add-identity" data-id="${c.id}">${SVG.plus} 添加</button>
            </div>
            ${c.identities.map(id => `
              <div class="identity-item">
                <span class="badge">${PLATFORM_MAP[id.platform]}</span>
                <span class="handle">${esc(id.handle)}</span>
                <span class="rmk">${esc(id.remark || '')}</span>
              </div>`).join('')}
          </section>
        </div>

        <section class="card">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:16px;">
            <div class="seg-control" data-seg="cust-detail-tab">
              <span class="seg-thumb" aria-hidden="true"></span>
              <button type="button" class="seg-btn${state.customerDetailTab === 'notes' ? ' active' : ''}" data-cd-tab="notes">备注 <em>${c.notes.length}</em></button>
              <button type="button" class="seg-btn${state.customerDetailTab === 'reminders' ? ' active' : ''}" data-cd-tab="reminders">提醒 <em>${custRems.length}</em></button>
              <button type="button" class="seg-btn${state.customerDetailTab === 'orders' ? ' active' : ''}" data-cd-tab="orders">约单 <em>${custOrders.length}</em></button>
            </div>
            ${state.customerDetailTab === 'orders' ? `<button type="button" class="btn btn-sm btn-primary" data-action="new-order" data-customer-id="${c.id}">${SVG.plus} 新建约单</button>` : ''}
            ${state.customerDetailTab === 'reminders' ? `<button type="button" class="btn btn-sm" data-action="new-reminder" data-customer-id="${c.id}">${SVG.plus} 新建提醒</button>` : ''}
          </div>

          ${state.customerDetailTab === 'notes' ? `
            <div class="note-composer">
              <textarea class="textarea" id="detailNoteInput" rows="2" placeholder="随手备注（≤500 字，按 Enter 直接保存）…"></textarea>
              <div style="display:flex;justify-content:flex-end;">
                <button type="button" class="btn btn-sm btn-primary" id="detailNoteSave" data-id="${c.id}">保存备注</button>
              </div>
            </div>
            ${c.notes.length === 0
              ? '<div class="empty-box"><strong>暂无备注</strong><p>记一条沟通要点，下次开单不用回忆</p></div>'
              : c.notes.map(n => `<div class="note-item"><div class="nt-meta">${n.at}</div><div class="nt-body">${esc(n.text)}</div></div>`).join('')}
          ` : state.customerDetailTab === 'reminders' ? `
            <div class="row-list">
              ${custRems.length === 0
                ? '<div class="empty-box"><strong>暂无客户提醒</strong><p>可点右上角新建生日、回访或自定义提醒</p></div>'
                : custRems.map(r => `
                  <div class="op-row">
                    <div class="grow">
                      <div class="op-row-head">
                        <span class="badge">${REMINDER_TYPES[r.type]}</span>
                        <span class="num" style="font-size:11.5px;color:var(--mute);">${r.due_date}</span>
                        <span class="badge ${r.status === 'done' ? 'badge-ok' : ''}">${r.status === 'pending' ? '待办' : r.status === 'done' ? '已完成' : '已忽略'}</span>
                      </div>
                      <div class="op-row-title" style="margin-top:4px;">${esc(r.content)}</div>
                    </div>
                    ${r.status === 'pending' ? `
                      <div class="op-row-actions">
                        <button type="button" class="btn btn-xs" data-rem-act="done" data-rem-id="${r.id}">完成</button>
                        <button type="button" class="btn btn-xs btn-ghost" data-rem-act="dismiss" data-rem-id="${r.id}">忽略</button>
                      </div>` : ''}
                  </div>`).join('')}
            </div>
          ` : `
            <div class="order-list">
              ${custOrders.length === 0
                ? '<div class="empty-box"><strong>暂无约单记录</strong><p>点右上角为此客户创建首张订单</p></div>'
                : custOrders.map(o => renderOrderCard(o, true)).join('')}
            </div>
          `}
        </section>
      </div>`;
  }

  /* ==================== VIEW 4: ORDERS ==================== */
  function orderBadgeClass(st) {
    if (st === 'scheduled') return 'badge-shoot';
    if (['shot', 'selected', 'retouching'].includes(st)) return 'badge-warn';
    if (['delivered', 'closed'].includes(st)) return 'badge-ok';
    return '';
  }

  function renderOrderCard(o, hideCustomer = false) {
    const cust = getCustomer(o.customer_id);
    const pkg = getPackage(o.package_id);
    const next = ORDER_NEXT[o.status];
    const terminal = o.status === 'closed' || o.status === 'cancelled';
    const nextDisabled = next === 'closed' && !o.balance_paid;
    return `
      <article class="order-card status-${o.status}">
        <div>
          <div class="order-title-line">
            <span class="badge ${orderBadgeClass(o.status)}">${ORDER_STATUS_MAP[o.status]}</span>
            <h3>${esc(o.title)}</h3>
            ${o.planning ? `<span class="badge badge-shoot">${esc(o.planning)}</span>` : ''}
          </div>
          <div class="order-meta">
            ${!hideCustomer && cust ? `<button type="button" data-open-customer="${cust.id}">${esc(cust.display_name)}</button><span>·</span>` : ''}
            <span>${esc(pkg?.name || '未选套系')}</span>
          </div>
          <div class="order-dates">
            <span>建单 ${o.created_at}</span>
            ${o.shot_at ? `<span>拍摄 ${o.shot_at}</span>` : ''}
            ${o.delivered_at ? `<span>交付 ${o.delivered_at}</span>` : ''}
            ${o.due_date && !o.delivered_at ? `<span>应交 ${o.due_date}</span>` : ''}
          </div>
          <div class="payment-flags">
            ${o.deposit_paid ? '<span class="badge badge-ok">定金已收</span>' : ''}
            ${o.balance_paid ? '<span class="badge badge-ok">尾款已收</span>' : ''}
            ${o.amount_paid > 0 && !o.balance_paid ? `<span class="badge">已收 ${fmtYuan(o.amount_paid)}</span>` : ''}
            ${!terminal && !o.deposit_paid && !o.balance_paid && o.amount_paid === 0 ? '<span class="badge badge-warn">未收款</span>' : ''}
          </div>
        </div>
        <div class="order-price">${fmtYuan(o.price)}</div>
        <div class="order-actions">
          ${next ? `<button type="button" class="btn btn-sm btn-primary" data-order-next="${o.id}" ${nextDisabled ? 'disabled title="收齐尾款后可完结"' : ''}>推进到${ORDER_STATUS_MAP[next]}</button>` : ''}
          <button type="button" class="icon-btn sm" data-order-menu="${o.id}" aria-haspopup="menu" aria-expanded="false" aria-label="更多操作">${SVG.more}</button>
        </div>
      </article>`;
  }

  function renderOrders() {
    const pipeline = [['', '全部'], ['consulting', '咨询'], ['scheduled', '定档'], ['shot', '拍摄后'], ['selected', '已选片'], ['retouching', '精修中'], ['delivered', '已交付'], ['closed', '完结']];
    const items = db.orders.filter(o => {
      if (state.orderStatus === 'shot') {
        if (!['shot', 'selected', 'retouching'].includes(o.status)) return false;
      } else if (state.orderStatus && o.status !== state.orderStatus) {
        return false;
      }
      if (state.orderUnpaidOnly && (o.balance_paid || o.status === 'cancelled')) return false;
      return true;
    });

    return `
      <header class="page-head stagger" style="--i:0">
        <div>
          <h1>订单</h1>
          <div class="sub">按状态、客户与尾款收取情况管理约单 · 当前 <span class="num">${items.length}</span> 单</div>
        </div>
        <div class="head-actions">
          <button type="button" class="btn btn-primary" data-action="new-order">${SVG.plus} 新建订单</button>
        </div>
      </header>

      <div class="toolbar-bar stagger" style="--i:1">
        <div class="seg-control compact" data-seg="order-status">
          <span class="seg-thumb" aria-hidden="true"></span>
          ${pipeline.map(([k, l]) => `<button type="button" class="seg-btn${state.orderStatus === k ? ' active' : ''}" data-order-st="${k}">${l}</button>`).join('')}
        </div>
        <div class="toolbar-group">
          <button type="button" class="soft-chip${state.orderStatus === 'cancelled' ? ' active' : ''}" data-order-st="${state.orderStatus === 'cancelled' ? '' : 'cancelled'}">已取消</button>
          <button type="button" class="soft-chip${state.orderUnpaidOnly ? ' active' : ''}" id="orderUnpaidToggle">仅看未结清尾款</button>
        </div>
      </div>

      <div class="order-list stagger" style="--i:2">
        ${items.length === 0
          ? '<div class="card"><div class="empty-box"><strong>当前筛选下暂无订单</strong><p>切换上方状态分段或新建约单</p></div></div>'
          : items.map(o => renderOrderCard(o, false)).join('')}
      </div>`;
  }

  /* ==================== VIEW 5: CALENDAR (MONTH + WEEK + DETAIL) ==================== */
  function renderCalendar() {
    const visibleSlots = db.slots.filter(s => state.calFilters[s.type] && (state.calShowCancelled || !s.cancelled));
    const activeMonthSlots = db.slots.filter(s => !s.cancelled && s.date.startsWith('2026-12'));
    const shootCount = activeMonthSlots.filter(s => s.type === 'shoot').length;
    const holdDays = new Set(activeMonthSlots.filter(s => s.type === 'hold').map(s => s.date)).size;
    const conflictDays = new Set(activeMonthSlots.filter(slotsConflict).map(s => s.date)).size;

    // 42-cell grid for Dec 2026 (Dec 1 = Tuesday -> start Mon Nov 30)
    const monthDates = ['2026-11-30'];
    for (let d = 1; d <= 31; d++) monthDates.push(`2026-12-${pad2(d)}`);
    for (let d = 1; d <= 10; d++) monthDates.push(`2027-01-${pad2(d)}`);

    // Week dates around selected date (Mon Dec 14 - Sun Dec 20)
    const weekDates = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20'];
    const wkDays = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

    const daySlotsAll = db.slots.filter(s => s.date === state.calSelectedDate && state.calFilters[s.type]).sort((a, b) => minOf(a.start) - minOf(b.start));
    const dayActive = daySlotsAll.filter(s => !s.cancelled);
    const dayCancelled = daySlotsAll.filter(s => s.cancelled);

    return `
      <header class="page-head stagger" style="--i:0">
        <div>
          <h1>档期</h1>
          <div class="sub">月/周双视图排期、冲突校验与未来空档速查 · 时区 ${db.settings.timezone}</div>
        </div>
      </header>

      <section class="cal-toolbar stagger" style="--i:1">
        <div class="cal-tb-main">
          <div class="cal-period-nav">
            <button type="button" class="icon-btn sm" data-cal-nav="-1" aria-label="上一周期">${SVG.chevLeft}</button>
            <strong>2026年12月</strong>
            <button type="button" class="icon-btn sm" data-cal-nav="1" aria-label="下一周期">${SVG.chevRight}</button>
            <button type="button" class="btn btn-sm" id="calTodayBtn">今天</button>
          </div>
          <div class="toolbar-group">
            <div class="seg-control compact" data-seg="cal-view">
              <span class="seg-thumb" aria-hidden="true"></span>
              <button type="button" class="seg-btn${state.calView === 'week' ? ' active' : ''}" data-cal-view="week">周</button>
              <button type="button" class="seg-btn${state.calView === 'month' ? ' active' : ''}" data-cal-view="month">月</button>
            </div>
            <button type="button" class="btn btn-sm" data-action="open-openings">${SVG.calClock} 未来空档</button>
            <button type="button" class="btn btn-sm btn-primary" data-action="new-slot" data-date="${state.calSelectedDate}">${SVG.plus} 新建档期</button>
          </div>
        </div>
        <div class="cal-tb-sub">
          <div class="toolbar-group">
            ${SLOT_TYPES.map(([t, l]) => `
              <button type="button" class="soft-chip${state.calFilters[t] ? ' active' : ''}" data-cal-filter="${t}">
                <span class="dot" style="background:${t === 'shoot' ? 'var(--crm-shoot)' : t === 'hold' ? 'var(--amber)' : 'var(--mute)'}"></span>${l}
              </button>`).join('')}
            <button type="button" class="soft-chip${state.calShowCancelled ? ' active' : ''}" id="calCancelledToggle">显示已取消</button>
          </div>
          <div class="cal-overview">
            <span><b>${shootCount}</b> 拍摄</span>
            <span><b>${holdDays}</b> 预留日</span>
            <span><b style="${conflictDays ? 'color:var(--danger)' : ''}">${conflictDays}</b> 冲突日</span>
            <span><b>9</b> 可约日</span>
            <span><b>74%</b> 利用率</span>
          </div>
        </div>
      </section>

      <div class="cal-layout${state.calDetailOpen ? '' : ' detail-closed'} stagger" style="--i:2">
        <div class="cal-stage">
          ${state.calView === 'month' ? `
            <div class="cal-month-grid">
              ${wkDays.map(d => `<div class="cal-dow">${d}</div>`).join('')}
              ${monthDates.map(date => {
                const other = !date.startsWith('2026-12');
                const items = visibleSlots.filter(s => s.date === date).sort((a, b) => minOf(a.start) - minOf(b.start));
                const openHint = !other && date >= TODAY && items.filter(i => !i.cancelled).length < 2 && date !== '2026-12-21';
                return `
                  <div class="cal-cell${other ? ' other' : ''}${date === TODAY ? ' today' : ''}${date === state.calSelectedDate ? ' selected' : ''}">
                    <button type="button" class="cal-cell-btn" data-cal-date="${date}">
                      <span class="cal-cell-num">${Number(date.slice(8))}</span>
                      ${openHint ? '<span class="cal-open-tag">可约</span>' : ''}
                    </button>
                    ${items.slice(0, 3).map(s => `
                      <button type="button" class="cal-ev ${s.type}${slotsConflict(s) ? ' conflicting' : ''}${s.cancelled ? ' cancelled' : ''}${s.id === state.calSelectedSlotId ? ' selected' : ''}"
                        data-cal-slot="${s.id}" data-cal-date="${date}">
                        <span class="num">${s.start}</span> ${esc(s.title)}${slotsConflict(s) ? ' · 冲突' : ''}
                      </button>`).join('')}
                  </div>`;
              }).join('')}
            </div>
          ` : `
            <div class="cal-week-scroll">
              <div class="cal-week-grid">
                <div class="cal-wk-corner">GMT+8</div>
                ${weekDates.map((d, idx) => `
                  <button type="button" class="cal-wk-head${d === TODAY ? ' today' : ''}${d === state.calSelectedDate ? ' selected' : ''}" data-cal-date="${d}">
                    <span>${wkDays[idx]}</span>
                    <b>${Number(d.slice(8))}</b>
                  </button>`).join('')}
                <div class="cal-wk-time">
                  ${[9, 11, 13, 15, 17, 19, 21].map(h => `<span class="cal-wk-hour-lbl" style="top:${((h - 9) / 12) * 480}px">${pad2(h)}:00</span>`).join('')}
                </div>
                ${weekDates.map(d => {
                  const items = visibleSlots.filter(s => s.date === d);
                  return `
                    <div class="cal-wk-col">
                      ${[9, 11, 13, 15, 17, 19].map(h => `<div class="cal-wk-line" style="top:${((h - 9) / 12) * 480}px"></div>`).join('')}
                      ${items.map(s => {
                        const top = Math.max(0, ((minOf(s.start) - 540) / 720) * 480);
                        const h = Math.max(30, ((minOf(s.end) - minOf(s.start)) / 720) * 480 - 2);
                        return `
                          <button type="button" class="cal-wk-ev cal-ev ${s.type}${slotsConflict(s) ? ' conflicting' : ''}${s.cancelled ? ' cancelled' : ''}${s.id === state.calSelectedSlotId ? ' selected' : ''}"
                            style="top:${top}px;height:${h}px;" data-cal-slot="${s.id}" data-cal-date="${d}">
                            <b class="num">${s.start}–${s.end}</b>
                            <span>${esc(s.title)}</span>
                          </button>`;
                      }).join('')}
                    </div>`;
                }).join('')}
              </div>
            </div>
          `}
        </div>

        ${state.calDetailOpen ? `
          <aside class="cal-detail" aria-label="当日详情">
            <div class="cal-detail-head">
              <div>
                <span>当日详情</span>
                <h2 class="num">${state.calSelectedDate}</h2>
              </div>
              <button type="button" class="icon-btn sm" id="calDetailClose" aria-label="关闭当日详情">${SVG.x}</button>
            </div>
            <div class="cal-detail-body">
              ${dayActive.length === 0 && dayCancelled.length === 0
                ? '<div class="empty-box" style="padding:28px 12px;"><strong>这天暂无档期</strong><p>可直接在这天新建拍摄、预留或个人占用</p></div>'
                : dayActive.map(s => {
                  const conflict = slotsConflict(s);
                  const turn = tightTurnaroundFor(s);
                  return `
                    <article class="slot-detail-card${s.id === state.calSelectedSlotId ? ' selected' : ''}">
                      <div class="slot-detail-head">
                        <span class="badge ${s.type === 'shoot' ? 'badge-shoot' : s.type === 'hold' ? 'badge-warn' : ''}">${SLOT_TYPE_MAP[s.type]}</span>
                        <time>${s.start}–${s.end}</time>
                      </div>
                      <h3>${esc(s.title)}</h3>
                      ${s.note ? `<p>${esc(s.note)}</p>` : ''}
                      ${conflict ? '<div class="slot-alert conflict">时间重叠 · 保存仍允许，请人工确认</div>' : ''}
                      ${turn ? `<div class="slot-alert turnaround">转场提醒 · 与上一场「${esc(turn.prev.title)}」仅间隔 ${turn.gap} 分钟，低于 ${db.settings.buffer_minutes} 分钟缓冲</div>` : ''}
                      <div class="slot-detail-actions">
                        ${s.customer_id ? `<button type="button" class="btn btn-xs" data-open-customer="${s.customer_id}" data-customer-tab="orders">查看订单</button>` : ''}
                        <button type="button" class="btn btn-xs" data-action="edit-slot" data-slot-id="${s.id}">编辑</button>
                        <button type="button" class="btn btn-xs btn-danger-ghost" data-action="del-slot" data-slot-id="${s.id}">删除</button>
                      </div>
                    </article>`;
                }).join('')}
              ${dayCancelled.length > 0 ? `
                <details class="dv2-cohort-explain" style="margin-top:4px;">
                  <summary>${dayCancelled.length} 条已取消档期（不占可约时间）</summary>
                  <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
                    ${dayCancelled.map(s => `
                      <article class="slot-detail-card" style="opacity:0.6;">
                        <div class="slot-detail-head"><span class="badge">${SLOT_TYPE_MAP[s.type]}</span><time>${s.start}–${s.end}</time></div>
                        <h3 style="text-decoration:line-through;">${esc(s.title)}</h3>
                      </article>`).join('')}
                  </div>
                </details>` : ''}
            </div>
            <div class="cal-detail-foot">
              <button type="button" class="btn btn-primary" data-action="new-slot" data-date="${state.calSelectedDate}">${SVG.plus} 在这天加档期</button>
            </div>
          </aside>` : ''}
      </div>`;
  }

  /* ==================== VIEW 6: PACKAGES ==================== */
  function renderPackages() {
    const items = db.packages.filter(p => state.pkgStatus === 'all' || p.status === state.pkgStatus);
    const unitOf = p => p.pricing_mode === 'per_photo' ? `/张 · 起拍 ${p.shot_min} 张` : p.pricing_mode === 'per_duration' ? `/${(p.duration_minutes / 60).toFixed(1).replace(/\.0$/, '')} 小时` : '一口价';

    return `
      <header class="page-head stagger" style="--i:0">
        <div>
          <h1>套系</h1>
          <div class="sub">${state.pkgStatus === 'active' ? '在售' : state.pkgStatus === 'archived' ? '已下架' : '全部'} <span class="num">${items.length}</span> 个 · 新约单从这里选套系</div>
        </div>
        <div class="head-actions">
          <button type="button" class="btn btn-primary" data-action="new-package">${SVG.plus} 新建套系</button>
        </div>
      </header>

      <div class="toolbar-bar stagger" style="--i:1">
        <div class="seg-control compact" data-seg="pkg-status">
          <span class="seg-thumb" aria-hidden="true"></span>
          ${[['active', '在售'], ['archived', '已下架'], ['all', '全部']].map(([k, l]) =>
            `<button type="button" class="seg-btn${state.pkgStatus === k ? ' active' : ''}" data-pkg-st="${k}">${l}</button>`
          ).join('')}
        </div>
      </div>

      <div class="mode-hint-bar stagger" style="--i:2">
        <div class="mode-hint-item"><b>按时长</b>基础价对应约定时长，超时另计</div>
        <div class="mode-hint-item"><b>按张计价</b>单张单价 × 起拍张数，精修另计</div>
        <div class="mode-hint-item"><b>一口价</b>打包价含棚租与灯光等固定成本</div>
      </div>

      <div class="pkg-grid stagger" style="--i:3">
        ${items.map(p => `
          <article class="pkg-card${p.status === 'archived' ? ' archived' : ''}">
            <div class="pkg-head">
              <h3>${esc(p.name)}</h3>
              <span class="badge ${p.shoot_type === 'portrait' ? 'badge-shoot' : p.shoot_type === 'cosplay' ? 'badge-warn' : ''}">${SHOOT_TYPE_MAP[p.shoot_type]}</span>
              ${p.status === 'archived' ? '<span class="badge">已下架</span>' : ''}
            </div>
            <div class="pkg-price">${fmtYuan(p.base_price)} <small>${unitOf(p)}</small></div>
            <div class="pkg-specs">
              <span class="k">定价模式</span><span class="v">${PRICING_MODE_MAP[p.pricing_mode]}</span>
              <span class="k">拍摄时长</span><span class="v num">${p.duration_minutes} 分钟</span>
              <span class="k">拍摄张数</span><span class="v num">${p.shot_min}–${p.shot_max} 张</span>
              <span class="k">底片交付</span><span class="v num">${p.raw_count} 张</span>
              <span class="k">精修</span><span class="v">含 ${p.retouch_count} 张</span>
              <span class="k">历史约单</span><span class="v num">${p.orders_count} 单</span>
            </div>
            ${p.note ? `<div class="pkg-note">${esc(p.note)}</div>` : ''}
            <div class="pkg-foot">
              <button type="button" class="btn btn-sm" data-action="edit-package" data-pkg-id="${p.id}">编辑</button>
              <button type="button" class="btn btn-sm btn-ghost" data-action="toggle-pkg-status" data-pkg-id="${p.id}">${p.status === 'archived' ? '重新上架' : '下架'}</button>
              <button type="button" class="btn btn-sm btn-danger-ghost" data-action="del-package" data-pkg-id="${p.id}">删除</button>
            </div>
          </article>`).join('')}
      </div>`;
  }

  /* ==================== VIEW 7: REMINDERS ==================== */
  function renderReminders() {
    const items = db.reminders.filter(r => {
      if (state.remStatus !== 'all' && r.status !== state.remStatus) return false;
      if (state.remType !== 'all' && r.type !== state.remType) return false;
      return true;
    });

    return `
      <header class="page-head stagger" style="--i:0">
        <div>
          <h1>提醒</h1>
          <div class="sub">生日 / 回访 / 流失唤回 / 认领项核对 · 共 <span class="num">${items.length}</span> 条</div>
        </div>
        <div class="head-actions">
          <button type="button" class="btn" data-action="new-reminder">${SVG.plus} 新建提醒</button>
          <button type="button" class="btn btn-primary" id="scanRemBtn">${SVG.scan} 手动扫描</button>
        </div>
      </header>

      <div class="toolbar-bar stagger" style="--i:1">
        <div class="seg-control compact" data-seg="rem-status">
          <span class="seg-thumb" aria-hidden="true"></span>
          ${[['pending', '待办'], ['done', '已完成'], ['dismissed', '已忽略'], ['all', '全部']].map(([k, l]) =>
            `<button type="button" class="seg-btn${state.remStatus === k ? ' active' : ''}" data-rem-st="${k}">${l}</button>`
          ).join('')}
        </div>
        <div class="toolbar-group">
          <button type="button" class="soft-chip${state.remType === 'all' ? ' active' : ''}" data-rem-type="all">全部类型</button>
          ${Object.entries(REMINDER_TYPES).map(([k, l]) => `<button type="button" class="soft-chip${state.remType === k ? ' active' : ''}" data-rem-type="${k}">${l}</button>`).join('')}
        </div>
      </div>

      ${state.remScanResult ? `
        <div class="scan-banner stagger" style="--i:1">
          <span>最近扫描：新建 <b class="num">${state.remScanResult.created}</b> · 跳过 <b class="num">${state.remScanResult.skipped}</b> · 自动忽略 <b class="num">${state.remScanResult.dismissed}</b></span>
          <button type="button" class="icon-btn xs" id="closeScanBanner">${SVG.x}</button>
        </div>` : ''}

      <section class="card stagger" style="--i:2">
        <div class="row-list">
          ${items.length === 0
            ? '<div class="empty-box"><strong>当前筛选下暂无提醒</strong><p>点右上角「手动扫描」检查近 3 天生日与流失规则</p></div>'
            : items.map(r => {
              const cust = getCustomer(r.customer_id);
              const overdue = r.status === 'pending' && r.due_date <= TODAY;
              return `
                <div class="op-row">
                  <div class="grow">
                    <div class="op-row-head">
                      <span class="badge ${r.type === 'churn' ? 'badge-warn' : r.type === 'birthday' ? 'badge-ok' : ''}">${REMINDER_TYPES[r.type]}</span>
                      <span class="num" style="font-size:12px;color:${overdue ? 'var(--danger)' : 'var(--mute)'};font-weight:${overdue ? '580' : '400'};">${r.due_date}${overdue ? ' · 需处理' : ''}</span>
                      ${cust ? `<button type="button" class="link-btn" style="padding:0 4px;" data-open-customer="${cust.id}">${esc(cust.display_name)}</button>` : ''}
                      ${r.status !== 'pending' ? `<span class="badge">${r.status === 'done' ? '已完成' : '已忽略'}</span>` : ''}
                    </div>
                    <div class="op-row-title" style="margin-top:4px;">${esc(r.content)}</div>
                  </div>
                  ${r.status === 'pending' ? `
                    <div class="op-row-actions">
                      <button type="button" class="btn btn-sm" data-rem-act="done" data-rem-id="${r.id}">完成</button>
                      <button type="button" class="btn btn-sm btn-ghost" data-rem-act="dismiss" data-rem-id="${r.id}">忽略</button>
                    </div>` : ''}
                </div>`;
            }).join('')}
        </div>
      </section>`;
  }

  /* ==================== VIEW 8: SHARED ACCOUNT CENTER (CRM ORIGIN) ==================== */
  function renderAccountCenter() {
    const isLight = root.getAttribute('data-theme') === 'light';
    return `
      <header class="page-head stagger" style="--i:0">
        <div>
          <div class="crumb"><button type="button" data-go="dashboard">${SVG.arrowLeft} 返回 CRM 经营台</button></div>
          <h1>账号中心</h1>
          <div class="sub">创意空间与 CRM 经营台共用同一套账号、主题偏好与经营设置</div>
        </div>
      </header>

      <div class="toolbar-bar stagger" style="--i:1">
        <div class="seg-control" data-seg="acct-tab">
          <span class="seg-thumb" aria-hidden="true"></span>
          ${[['overview', '总览'], ['profile', '账号资料'], ['security', '隐私与安全'], ['settings', '系统设置']].map(([k, l]) =>
            `<button type="button" class="seg-btn${state.acctTab === k ? ' active' : ''}" data-acct-tab="${k}">${l}</button>`
          ).join('')}
        </div>
      </div>

      ${state.acctTab === 'settings' ? `
        <div class="acct-grid stagger" style="--i:2">
          <section class="card">
            <div class="card-head"><h2 class="card-title">常规与主题</h2></div>
            <div class="field">
              <label>账号时区（保存后刷新 CRM 排期与 SLA 缓存）</label>
              <button type="button" class="select-trigger" id="tzSelectBtn" aria-haspopup="menu" aria-expanded="false">
                <span class="num">${esc(db.settings.timezone)}</span>${SVG.chevDown}
              </button>
            </div>
            <div class="field" style="margin-bottom:0;">
              <label>外观主题（全站含画布与 CRM 同步）</label>
              <div class="seg-control compact" data-seg="acct-theme">
                <span class="seg-thumb" aria-hidden="true"></span>
                <button type="button" class="seg-btn${!isLight ? ' active' : ''}" data-set-theme="dark">深色（默认）</button>
                <button type="button" class="seg-btn${isLight ? ' active' : ''}" data-set-theme="light">浅色</button>
              </div>
            </div>
          </section>

          <section class="card">
            <div class="card-head"><h2 class="card-title">每周可约时段</h2></div>
            ${db.settings.availability.map((a, idx) => `
              <div class="avail-row">
                <strong style="color:var(--ink-strong);font-weight:530;">${a.day}</strong>
                <span class="num" style="color:${a.open ? 'var(--text)' : 'var(--mute)'};font-size:12.5px;">${a.range}</span>
                <button type="button" class="switch-pill${a.open ? ' on' : ''}" data-avail-idx="${idx}" aria-pressed="${a.open}"></button>
              </div>`).join('')}
          </section>

          <section class="card">
            <div class="card-head"><h2 class="card-title">交付 SLA 与提醒规则</h2></div>
            <div class="field-row">
              <div class="field">
                <label>默认交片 SLA（天）</label>
                <input class="input num" type="number" value="${db.settings.delivery_sla_days}" id="setSlaInput">
              </div>
              <div class="field">
                <label>转场缓冲提醒（分钟）</label>
                <input class="input num" type="number" value="${db.settings.buffer_minutes}" id="setBufInput">
              </div>
            </div>
            <button type="button" class="btn btn-sm btn-primary" id="saveSlaBtn">保存规则</button>
          </section>

          <section class="card">
            <div class="card-head"><h2 class="card-title">Telegram 推送与数据导出</h2></div>
            <div style="display:flex;align-items:center;justify-content:space-between;padding:10px 12px;border-radius:11px;background:var(--faint);box-shadow:inset 0 0 0 0.5px var(--rim);margin-bottom:12px;">
              <div>
                <div style="font-size:13px;font-weight:540;color:var(--ink-strong);">每日早报摘要 · 09:00</div>
                <div class="num" style="font-size:11.5px;color:var(--ok);">已绑定 ${db.settings.telegram_handle}</div>
              </div>
              <span class="badge badge-ok">运行中</span>
            </div>
            <button type="button" class="btn btn-sm" id="exportDataBtn">${SVG.download} 导出全部经营数据（JSON）</button>
          </section>
        </div>
      ` : `
        <div class="acct-grid stagger" style="--i:2">
          <section class="card">
            <div class="profile-head">
              <span class="acct-avatar lg">林</span>
              <div>
                <h2>林一 · Eurika 摄影工作室</h2>
                <div class="sub">linyi@eurika.studio · 已验证邮箱</div>
              </div>
            </div>
            <div class="kv-grid">
              <span class="k">账号标识</span><span class="v num">acct_linyi_01</span>
              <span class="k">当前系统</span><span class="v">CRM 经营台（共用创意空间会话）</span>
              <span class="k">账号时区</span><span class="v num">${db.settings.timezone}</span>
              <span class="k">数据归属</span><span class="v">独立单账号 · 支持随时全量导出</span>
            </div>
          </section>
          <section class="card">
            <div class="card-head"><h2 class="card-title">快捷入口</h2></div>
            <div style="display:flex;flex-direction:column;gap:8px;">
              <button type="button" class="btn" style="justify-content:space-between;" data-acct-tab="settings"><span>经营时区、可约时段与提醒阈值</span><span style="color:var(--mute);">系统设置 →</span></button>
              <button type="button" class="btn" style="justify-content:space-between;" id="acctJumpCreativeBtn"><span>前往创意空间工作台</span><span>${SVG.arrowUpRight}</span></button>
              <button type="button" class="btn btn-danger-ghost" style="justify-content:flex-start;" id="acctSignoutBtn">退出当前账号登录</button>
            </div>
          </section>
        </div>
      `}`;
  }

  /* ==================== DIALOGS (100% CUSTOM POPOVERS, ZERO <select>) ==================== */
  const dlg = $('#crmDialog');
  function openDialog(html, opts = {}) {
    closePopover();
    dlg.classList.toggle('wide', Boolean(opts.wide));
    dlg.innerHTML = html;
    if (!dlg.open) dlg.showModal();
    const closeBtn = dlg.querySelector('[data-dlg-close]');
    if (closeBtn) closeBtn.onclick = () => dlg.close();
  }
  dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });

  function openNewCustomerDialog(editCustomer = null) {
    let ch = editCustomer ? editCustomer.channel : 'xiaohongshu';
    let plat = 'wechat';
    openDialog(`
      <div class="dlg-head">
        <div>
          <h2>${editCustomer ? '编辑客户档案' : '30 秒建档'}</h2>
          <div class="dlg-sub">${editCustomer ? '更新资料后立即同步客户档案与列表' : '填好昵称与私域账号即可保存并打开客户档案'}</div>
        </div>
        <button type="button" class="icon-btn sm" data-dlg-close aria-label="关闭">${SVG.x}</button>
      </div>
      <div class="field-row">
        <div class="field"><label>昵称 *</label><input class="input" id="fCustName" value="${esc(editCustomer?.display_name || '')}" placeholder="如：林雾" autofocus></div>
        <div class="field"><label>真实姓名</label><input class="input" id="fCustReal" value="${esc(editCustomer?.real_name || '')}" placeholder="选填"></div>
      </div>
      <div class="field-row">
        <div class="field">
          <label>来源渠道</label>
          <button type="button" class="select-trigger" id="fCustChBtn" aria-haspopup="menu" aria-expanded="false"><span>${CHANNEL_MAP[ch]}</span>${SVG.chevDown}</button>
        </div>
        <div class="field"><label>手机号</label><input class="input num" id="fCustPhone" value="${esc(editCustomer?.phone || '')}" placeholder="138-xxxx-xxxx"></div>
      </div>
      ${!editCustomer ? `
        <div class="field">
          <label>私域账号 *</label>
          <div class="field-row">
            <button type="button" class="select-trigger" id="fCustPlatBtn" aria-haspopup="menu" aria-expanded="false"><span>${PLATFORM_MAP[plat]}</span>${SVG.chevDown}</button>
            <input class="input" id="fCustHandle" placeholder="微信号 / 小红书 ID">
          </div>
        </div>` : ''}
      <div class="dlg-actions">
        <button type="button" class="btn" data-dlg-close>取消</button>
        <button type="button" class="btn btn-primary" id="fCustSave">${editCustomer ? '保存修改' : '保存并打开档案'}</button>
      </div>`);

    const chBtn = $('#fCustChBtn', dlg);
    chBtn.onclick = () => openPopover(chBtn, CHANNELS.map(([k, l]) => ({
      label: l, checked: ch === k,
      onSelect: () => { ch = k; chBtn.querySelector('span').textContent = l; },
    })), { minWidthMatch: true });

    const platBtn = $('#fCustPlatBtn', dlg);
    if (platBtn) {
      platBtn.onclick = () => openPopover(platBtn, PLATFORMS.map(([k, l]) => ({
        label: l, checked: plat === k,
        onSelect: () => { plat = k; platBtn.querySelector('span').textContent = l; },
      })), { minWidthMatch: true });
    }

    $('#fCustSave', dlg).onclick = () => {
      const name = $('#fCustName', dlg).value.trim();
      if (!name) { showToast('请填写客户昵称'); return; }
      if (editCustomer) {
        editCustomer.display_name = name;
        editCustomer.real_name = $('#fCustReal', dlg).value.trim() || null;
        editCustomer.phone = $('#fCustPhone', dlg).value.trim() || null;
        editCustomer.channel = ch;
        dlg.close();
        showToast(`已更新「${name}」档案`);
        renderView();
      } else {
        const handle = $('#fCustHandle', dlg).value.trim() || `${name}_wx`;
        const created = {
          id: nextId('c'), display_name: name, real_name: $('#fCustReal', dlg).value.trim() || null,
          phone: $('#fCustPhone', dlg).value.trim() || null, birthday: null, channel: ch, referrer: null,
          status: 'active', created_at: TODAY, last_shot_at: null, orders_count: 0, total_spend: 0,
          cadence_days: 60, since_days: null, created_days_ago: 0, health: 'new', planning: null,
          identities: [{ id: nextId('id'), platform: plat, handle, remark: '新建建档' }], notes: [],
        };
        db.customers.unshift(created);
        dlg.close();
        showToast(`已建档「${name}」`);
        navigate('customer-detail', { customerId: created.id, customerTab: 'notes' });
      }
    };
  }

  function openNewOrderDialog(fixedCustomerId = '') {
    let cid = fixedCustomerId || db.customers[0].id;
    let pid = db.packages[0].id;
    const initPkg = getPackage(pid);
    openDialog(`
      <div class="dlg-head">
        <div><h2>新建订单</h2><div class="dlg-sub">订单写入当前账号，自动关联客户与套系报价</div></div>
        <button type="button" class="icon-btn sm" data-dlg-close aria-label="关闭">${SVG.x}</button>
      </div>
      <div class="field">
        <label>客户 *</label>
        <button type="button" class="select-trigger" id="fOrdCustBtn" aria-haspopup="menu" aria-expanded="false"><span>${esc(getCustomer(cid)?.display_name)}</span>${SVG.chevDown}</button>
      </div>
      <div class="field-row">
        <div class="field">
          <label>关联套系</label>
          <button type="button" class="select-trigger" id="fOrdPkgBtn" aria-haspopup="menu" aria-expanded="false"><span>${esc(initPkg?.name)}</span>${SVG.chevDown}</button>
        </div>
        <div class="field"><label>报价（元）</label><input class="input num" id="fOrdPrice" type="number" value="${initPkg?.base_price || 2400}"></div>
      </div>
      <div class="field"><label>订单标题 *</label><input class="input" id="fOrdTitle" placeholder="如：冬日松林 · 自然光人像"></div>
      <div class="dlg-actions">
        <button type="button" class="btn" data-dlg-close>取消</button>
        <button type="button" class="btn btn-primary" id="fOrdSave">创建订单</button>
      </div>`);

    const custBtn = $('#fOrdCustBtn', dlg);
    custBtn.onclick = () => openPopover(custBtn, db.customers.filter(c => c.status === 'active').map(c => ({
      label: c.display_name, sub: CHANNEL_MAP[c.channel], checked: cid === c.id,
      onSelect: () => { cid = c.id; custBtn.querySelector('span').textContent = c.display_name; },
    })), { minWidthMatch: true });

    const pkgBtn = $('#fOrdPkgBtn', dlg);
    pkgBtn.onclick = () => openPopover(pkgBtn, db.packages.filter(p => p.status === 'active').map(p => ({
      label: p.name, sub: fmtYuan(p.base_price), checked: pid === p.id,
      onSelect: () => {
        pid = p.id;
        pkgBtn.querySelector('span').textContent = p.name;
        $('#fOrdPrice', dlg).value = p.base_price;
      },
    })), { minWidthMatch: true });

    $('#fOrdSave', dlg).onclick = () => {
      const title = $('#fOrdTitle', dlg).value.trim() || `${getPackage(pid)?.name || '定制拍摄'}`;
      const price = Number($('#fOrdPrice', dlg).value) || 0;
      db.orders.unshift({
        id: nextId('o'), title, customer_id: cid, package_id: pid, status: 'consulting',
        price, amount_paid: 0, deposit_paid: false, balance_paid: false,
        created_at: TODAY, shot_at: null, delivered_at: null, due_date: null, planning: null,
      });
      const cust = getCustomer(cid);
      if (cust) cust.orders_count += 1;
      dlg.close();
      showToast('订单已创建');
      renderView();
    };
  }

  function openPaymentDialog(order) {
    openDialog(`
      <div class="dlg-head">
        <div><h2>收款与应交日</h2><div class="dlg-sub">${esc(order.title)} · 报价 ${fmtYuan(order.price)}</div></div>
        <button type="button" class="icon-btn sm" data-dlg-close aria-label="关闭">${SVG.x}</button>
      </div>
      <div class="field-row">
        <div class="field"><label>已收金额（元）</label><input class="input num" id="fPayAmt" type="number" value="${order.amount_paid}"></div>
        <div class="field"><label>应交付日</label><input class="input num" id="fPayDue" type="date" value="${order.due_date || ''}"></div>
      </div>
      <div class="dlg-actions">
        <button type="button" class="btn" data-dlg-close>取消</button>
        <button type="button" class="btn btn-primary" id="fPaySave">保存</button>
      </div>`);
    $('#fPaySave', dlg).onclick = () => {
      const amt = Math.max(0, Number($('#fPayAmt', dlg).value) || 0);
      order.amount_paid = amt;
      if (amt > 0) order.deposit_paid = true;
      if (amt >= order.price && order.price > 0) order.balance_paid = true;
      const due = $('#fPayDue', dlg).value;
      if (due) order.due_date = due;
      dlg.close();
      showToast('收款与应交日已更新');
      renderView();
    };
  }

  function openReceivablesDialog() {
    const list = db.orders.filter(o => o.status === 'delivered' && !o.balance_paid);
    const total = list.reduce((a, o) => a + Math.max(0, o.price - o.amount_paid), 0);
    openDialog(`
      <div class="dlg-head">
        <div><h2>待收尾款明细</h2><div class="dlg-sub">${list.length} 笔已交付未结清 · 合计 ${fmtYuan(total)}</div></div>
        <button type="button" class="icon-btn sm" data-dlg-close aria-label="关闭">${SVG.x}</button>
      </div>
      <div class="row-list">
        ${list.length === 0 ? '<div class="empty-box" style="padding:20px;"><strong>尾款已全部结清</strong></div>' : list.map(o => {
          const cust = getCustomer(o.customer_id);
          const due = Math.max(0, o.price - o.amount_paid);
          return `
            <div class="op-row">
              <div class="grow">
                <div class="op-row-title">${esc(o.title)}</div>
                <div class="op-row-meta"><span>${esc(cust?.display_name)}</span><span>·</span><span class="num">交付 ${o.delivered_at}</span></div>
              </div>
              <span class="num" style="font-weight:600;color:var(--ink-strong);">${fmtYuan(due)}</span>
              <button type="button" class="btn btn-xs btn-primary" data-settle-id="${o.id}">标记尾款收讫</button>
            </div>`;
        }).join('')}
      </div>
      <div class="dlg-actions"><button type="button" class="btn" data-dlg-close>关闭</button></div>`);

    all('[data-settle-id]', dlg).forEach(btn => {
      btn.onclick = () => {
        const ord = db.orders.find(o => o.id === btn.dataset.settleId);
        if (!ord) return;
        ord.balance_paid = true;
        ord.amount_paid = ord.price;
        ord.status = 'closed';
        showToast('已标记尾款收讫，仪表盘收入已联动更新');
        renderView();
        openReceivablesDialog();
      };
    });
  }

  function openCopySheet(title, sub, text) {
    openDialog(`
      <div class="dlg-head">
        <div><h2>${esc(title)}</h2><div class="dlg-sub">${esc(sub)}</div></div>
        <button type="button" class="icon-btn sm" data-dlg-close aria-label="关闭">${SVG.x}</button>
      </div>
      <div class="field">
        <label>复制前可直接微调文案</label>
        <textarea class="textarea" id="copySheetArea" rows="6">${esc(text)}</textarea>
      </div>
      <div class="dlg-actions">
        <button type="button" class="btn" data-dlg-close>关闭</button>
        <button type="button" class="btn btn-primary" id="copySheetBtn">${SVG.copy} 复制到剪贴板</button>
      </div>`);
    $('#copySheetBtn', dlg).onclick = () => {
      const val = $('#copySheetArea', dlg).value;
      navigator.clipboard?.writeText(val).catch(() => {});
      dlg.close();
      showToast('文案已复制到剪贴板');
    };
  }

  function openOpeningsDialog() {
    const groups = upcomingOpeningsData();
    openDialog(`
      <div class="dlg-head">
        <div><h2>未来 14 天可约空档</h2><div class="dlg-sub">按当前每周可约时段与已排档期自动计算</div></div>
        <button type="button" class="icon-btn sm" data-dlg-close aria-label="关闭">${SVG.x}</button>
      </div>
      <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:14px;">
        ${groups.map(g => `
          <div style="display:flex;justify-content:space-between;gap:10px;padding:7px 10px;border-radius:9px;background:var(--faint);font-size:12.5px;">
            <strong style="color:var(--ink-strong);font-weight:530;">${g.date}</strong>
            <span class="num" style="color:var(--ok);">${g.slots.join(' / ')}</span>
          </div>`).join('')}
      </div>
      <div class="field">
        <label>可发客户文案（复制前可编辑）</label>
        <textarea class="textarea" id="openCopyText" rows="5">${esc(openingsCopyString())}</textarea>
      </div>
      <div class="dlg-actions">
        <button type="button" class="btn" data-dlg-close>关闭</button>
        <button type="button" class="btn btn-primary" id="openCopyBtn">${SVG.copy} 复制文案</button>
      </div>`, { wide: true });
    $('#openCopyBtn', dlg).onclick = () => {
      navigator.clipboard?.writeText($('#openCopyText', dlg).value).catch(() => {});
      dlg.close();
      showToast('可约空档文案已复制');
    };
  }

  function openSlotDialog(opts = {}) {
    const editing = opts.slot || null;
    let type = editing ? editing.type : 'shoot';
    let cid = editing ? (editing.customer_id || 'c1') : (opts.customerId || 'c1');
    const date = editing ? editing.date : (opts.date || TODAY);
    openDialog(`
      <div class="dlg-head">
        <div><h2>${editing ? '编辑档期' : '新建档期'}</h2><div class="dlg-sub">冲突校验实时生效，重叠档期保存时将明确标红提示</div></div>
        <button type="button" class="icon-btn sm" data-dlg-close aria-label="关闭">${SVG.x}</button>
      </div>
      <div class="field-row">
        <div class="field">
          <label>档期类型</label>
          <button type="button" class="select-trigger" id="fSlotTypeBtn" aria-haspopup="menu" aria-expanded="false"><span>${SLOT_TYPE_MAP[type]}</span>${SVG.chevDown}</button>
        </div>
        <div class="field">
          <label>关联客户</label>
          <button type="button" class="select-trigger" id="fSlotCustBtn" aria-haspopup="menu" aria-expanded="false"><span>${esc(getCustomer(cid)?.display_name || '无')}</span>${SVG.chevDown}</button>
        </div>
      </div>
      <div class="field-row">
        <div class="field"><label>日期</label><input class="input num" id="fSlotDate" type="date" value="${date}"></div>
        <div class="field">
          <label>起止时间</label>
          <div style="display:flex;align-items:center;gap:6px;">
            <input class="input num" id="fSlotStart" type="time" value="${editing?.start || '14:00'}">
            <span style="color:var(--mute);">–</span>
            <input class="input num" id="fSlotEnd" type="time" value="${editing?.end || '16:30'}">
          </div>
        </div>
      </div>
      <div class="field"><label>标题</label><input class="input" id="fSlotTitle" value="${esc(editing?.title || '')}" placeholder="如：苏晚 · 棚拍加场"></div>
      <div class="field"><label>备注</label><textarea class="textarea" id="fSlotNote" rows="2">${esc(editing?.note || '')}</textarea></div>
      <div class="dlg-actions">
        <button type="button" class="btn" data-dlg-close>取消</button>
        <button type="button" class="btn btn-primary" id="fSlotSave">${editing ? '保存档期' : '保存并加入日历'}</button>
      </div>`);

    const typeBtn = $('#fSlotTypeBtn', dlg);
    typeBtn.onclick = () => openPopover(typeBtn, SLOT_TYPES.map(([k, l]) => ({
      label: l, checked: type === k,
      onSelect: () => { type = k; typeBtn.querySelector('span').textContent = l; },
    })), { minWidthMatch: true });

    const custBtn = $('#fSlotCustBtn', dlg);
    custBtn.onclick = () => openPopover(custBtn, db.customers.filter(c => c.status === 'active').map(c => ({
      label: c.display_name, sub: CHANNEL_MAP[c.channel], checked: cid === c.id,
      onSelect: () => { cid = c.id; custBtn.querySelector('span').textContent = c.display_name; },
    })), { minWidthMatch: true });

    $('#fSlotSave', dlg).onclick = () => {
      const sDate = $('#fSlotDate', dlg).value || TODAY;
      const start = $('#fSlotStart', dlg).value || '14:00';
      const end = $('#fSlotEnd', dlg).value || '16:30';
      const cust = getCustomer(cid);
      const title = $('#fSlotTitle', dlg).value.trim() || `${cust?.display_name || '客户'} · ${SLOT_TYPE_MAP[type]}`;
      const note = $('#fSlotNote', dlg).value.trim();
      if (editing) {
        Object.assign(editing, { type, date: sDate, start, end, title, note, customer_id: type === 'busy' ? null : cid });
        showToast('档期已更新');
      } else {
        const created = { id: nextId('s'), type, date: sDate, start, end, title, note, customer_id: type === 'busy' ? null : cid, order_id: null, cancelled: false };
        db.slots.push(created);
        state.calSelectedDate = sDate;
        state.calSelectedSlotId = created.id;
        state.calDetailOpen = true;
        showToast('档期已保存');
      }
      dlg.close();
      syncSidebarChrome();
      renderView();
    };
  }

  function openPackageDialog(editing = null) {
    let st = editing ? editing.shoot_type : 'portrait';
    let pm = editing ? editing.pricing_mode : 'per_duration';
    openDialog(`
      <div class="dlg-head">
        <div><h2>${editing ? '编辑套系' : '新建套系'}</h2><div class="dlg-sub">定价与交付规格将在新建约单时自动带入</div></div>
        <button type="button" class="icon-btn sm" data-dlg-close aria-label="关闭">${SVG.x}</button>
      </div>
      <div class="field"><label>套系名称 *</label><input class="input" id="fPkgName" value="${esc(editing?.name || '')}" placeholder="如：日系胶片 · 轻写真"></div>
      <div class="field-row">
        <div class="field">
          <label>拍摄类型</label>
          <button type="button" class="select-trigger" id="fPkgTypeBtn" aria-haspopup="menu" aria-expanded="false"><span>${SHOOT_TYPE_MAP[st]}</span>${SVG.chevDown}</button>
        </div>
        <div class="field">
          <label>定价模式</label>
          <button type="button" class="select-trigger" id="fPkgModeBtn" aria-haspopup="menu" aria-expanded="false"><span>${PRICING_MODE_MAP[pm]}</span>${SVG.chevDown}</button>
        </div>
      </div>
      <div class="field-row">
        <div class="field"><label>基础价（元）*</label><input class="input num" id="fPkgPrice" type="number" value="${editing?.base_price ?? 1980}"></div>
        <div class="field"><label>时长（分钟）</label><input class="input num" id="fPkgDur" type="number" value="${editing?.duration_minutes ?? 120}"></div>
      </div>
      <div class="field-row">
        <div class="field"><label>底片交付（张）</label><input class="input num" id="fPkgRaw" type="number" value="${editing?.raw_count ?? 100}"></div>
        <div class="field"><label>精修张数</label><input class="input num" id="fPkgRetouch" type="number" value="${editing?.retouch_count ?? 12}"></div>
      </div>
      <div class="field"><label>备注说明</label><textarea class="textarea" id="fPkgNote" rows="2">${esc(editing?.note || '')}</textarea></div>
      <div class="dlg-actions">
        <button type="button" class="btn" data-dlg-close>取消</button>
        <button type="button" class="btn btn-primary" id="fPkgSave">保存套系</button>
      </div>`);

    const typeBtn = $('#fPkgTypeBtn', dlg);
    typeBtn.onclick = () => openPopover(typeBtn, SHOOT_TYPES.map(([k, l]) => ({
      label: l, checked: st === k, onSelect: () => { st = k; typeBtn.querySelector('span').textContent = l; },
    })), { minWidthMatch: true });

    const modeBtn = $('#fPkgModeBtn', dlg);
    modeBtn.onclick = () => openPopover(modeBtn, PRICING_MODES.map(([k, l]) => ({
      label: l, checked: pm === k, onSelect: () => { pm = k; modeBtn.querySelector('span').textContent = l; },
    })), { minWidthMatch: true });

    $('#fPkgSave', dlg).onclick = () => {
      const name = $('#fPkgName', dlg).value.trim();
      if (!name) { showToast('套系名称不能为空'); return; }
      const payload = {
        name, shoot_type: st, pricing_mode: pm,
        base_price: Number($('#fPkgPrice', dlg).value) || 0,
        duration_minutes: Number($('#fPkgDur', dlg).value) || 90,
        shot_min: 80, shot_max: 140,
        raw_count: Number($('#fPkgRaw', dlg).value) || 80,
        retouch_count: Number($('#fPkgRetouch', dlg).value) || 10,
        note: $('#fPkgNote', dlg).value.trim(),
      };
      if (editing) {
        Object.assign(editing, payload);
        showToast(`套系「${name}」已保存`);
      } else {
        db.packages.unshift({ id: nextId('p'), ...payload, orders_count: 0, status: 'active' });
        showToast(`套系「${name}」已创建`);
      }
      dlg.close();
      renderView();
    };
  }

  function openNewReminderDialog(fixedCid = '') {
    let type = 'follow_up';
    let cid = fixedCid || db.customers[0].id;
    openDialog(`
      <div class="dlg-head">
        <div><h2>新建提醒</h2><div class="dlg-sub">到期将自动出现在仪表盘「今日待办」与 Telegram 早报</div></div>
        <button type="button" class="icon-btn sm" data-dlg-close aria-label="关闭">${SVG.x}</button>
      </div>
      <div class="field-row">
        <div class="field">
          <label>提醒类型</label>
          <button type="button" class="select-trigger" id="fRemTypeBtn" aria-haspopup="menu" aria-expanded="false"><span>${REMINDER_TYPES[type]}</span>${SVG.chevDown}</button>
        </div>
        <div class="field"><label>提醒日期</label><input class="input num" id="fRemDate" type="date" value="2026-12-20"></div>
      </div>
      <div class="field">
        <label>关联客户</label>
        <button type="button" class="select-trigger" id="fRemCustBtn" aria-haspopup="menu" aria-expanded="false"><span>${esc(getCustomer(cid)?.display_name)}</span>${SVG.chevDown}</button>
      </div>
      <div class="field"><label>提醒内容 *</label><textarea class="textarea" id="fRemText" rows="2" placeholder="如：发送精修成片并确认二次约拍意向"></textarea></div>
      <div class="dlg-actions">
        <button type="button" class="btn" data-dlg-close>取消</button>
        <button type="button" class="btn btn-primary" id="fRemSave">创建提醒</button>
      </div>`);

    const typeBtn = $('#fRemTypeBtn', dlg);
    typeBtn.onclick = () => openPopover(typeBtn, Object.entries(REMINDER_TYPES).map(([k, l]) => ({
      label: l, checked: type === k, onSelect: () => { type = k; typeBtn.querySelector('span').textContent = l; },
    })), { minWidthMatch: true });

    const custBtn = $('#fRemCustBtn', dlg);
    custBtn.onclick = () => openPopover(custBtn, db.customers.map(c => ({
      label: c.display_name, checked: cid === c.id, onSelect: () => { cid = c.id; custBtn.querySelector('span').textContent = c.display_name; },
    })), { minWidthMatch: true });

    $('#fRemSave', dlg).onclick = () => {
      const content = $('#fRemText', dlg).value.trim();
      if (!content) { showToast('请填写提醒内容'); return; }
      db.reminders.unshift({ id: nextId('r'), type, due_date: $('#fRemDate', dlg).value || TODAY, customer_id: cid, content, status: 'pending' });
      dlg.close();
      syncSidebarChrome();
      showToast('提醒已创建');
      renderView();
    };
  }

  /* ==================== MAIN RENDER & EVENT WIRING ==================== */
  function renderView() {
    const rootEl = $('#viewRoot');
    let html = '';
    switch (state.view) {
      case 'dashboard': html = renderDashboard(); break;
      case 'customers': html = renderCustomers(); break;
      case 'customer-detail': html = renderCustomerDetail(); break;
      case 'orders': html = renderOrders(); break;
      case 'calendar': html = renderCalendar(); break;
      case 'packages': html = renderPackages(); break;
      case 'reminders': html = renderReminders(); break;
      case 'account': html = renderAccountCenter(); break;
    }
    rootEl.innerHTML = html;
    bindGlideScopes(rootEl);
    requestAnimationFrame(() => syncAllSegmented(true));
    wireViewEvents(rootEl);
  }

  function wireViewEvents(rootEl) {
    // Search input live filter
    const custSearch = $('#custSearchInput', rootEl);
    if (custSearch) {
      custSearch.addEventListener('input', () => {
        state.custQuery = custSearch.value;
        const pos = custSearch.selectionStart;
        renderView();
        const nextInp = $('#custSearchInput');
        if (nextInp) { nextInp.focus(); nextInp.setSelectionRange(pos, pos); }
      });
    }

    // Detail inline note
    const dnInput = $('#detailNoteInput', rootEl);
    const dnSave = $('#detailNoteSave', rootEl);
    if (dnInput && dnSave) {
      const submitNote = () => {
        const text = dnInput.value.trim();
        if (!text) return;
        const cust = getCustomer(dnSave.dataset.id);
        if (!cust) return;
        cust.notes.unshift({ id: nextId('n'), at: `${TODAY} 11:30`, text });
        showToast('备注已保存');
        renderView();
      };
      dnSave.onclick = submitNote;
      dnInput.addEventListener('keydown', e => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submitNote(); }
      });
    }

    // Calendar slot hover previews
    all('[data-cal-slot]', rootEl).forEach(el => {
      el.addEventListener('pointerenter', () => {
        const s = db.slots.find(x => x.id === el.dataset.calSlot);
        if (s) showHoverCard(el, s);
      });
      el.addEventListener('pointerleave', hideHoverCard);
    });

    // Account settings controls
    const tzBtn = $('#tzSelectBtn', rootEl);
    if (tzBtn) {
      const tzs = ['Asia/Shanghai', 'Asia/Tokyo', 'Asia/Hong_Kong', 'Europe/London', 'America/Los_Angeles'];
      tzBtn.onclick = () => openPopover(tzBtn, tzs.map(tz => ({
        label: tz, checked: db.settings.timezone === tz,
        onSelect: () => { db.settings.timezone = tz; showToast(`时区已更新为 ${tz}`); renderView(); },
      })), { minWidthMatch: true });
    }
    const saveSla = $('#saveSlaBtn', rootEl);
    if (saveSla) {
      saveSla.onclick = () => {
        db.settings.delivery_sla_days = Math.max(1, Number($('#setSlaInput', rootEl).value) || 14);
        db.settings.buffer_minutes = Math.max(0, Number($('#setBufInput', rootEl).value) || 45);
        showToast('交付 SLA 与转场缓冲规则已保存');
      };
    }
    const expBtn = $('#exportDataBtn', rootEl);
    if (expBtn) expBtn.onclick = () => showToast('已生成当前账号完整经营数据归档（JSON）');
    const jcBtn = $('#acctJumpCreativeBtn', rootEl);
    if (jcBtn) jcBtn.onclick = () => showToast('演示跳转：正在打开 Eurika 创意空间（/creative）');
    const soBtn = $('#acctSignoutBtn', rootEl);
    if (soBtn) soBtn.onclick = () => showToast('演示状态：点击正式退出将清空双系统会话并回到 /');
  }

  // Global Delegated Clicks inside #viewRoot
  $('#viewRoot').addEventListener('click', e => {
    const quickNoteBtn = e.target.closest('[data-quick-note]');
    if (quickNoteBtn) {
      e.stopPropagation();
      openQuickNote(quickNoteBtn, quickNoteBtn.dataset.quickNote);
      return;
    }

    const el = e.target.closest('[data-go], [data-go-orders], [data-open-customer], [data-jump-cal], [data-health-tier], [data-cust-status], [data-cust-ch], [data-cd-tab], [data-order-st], [data-order-next], [data-order-menu], [data-cal-view], [data-cal-date], [data-cal-slot], [data-cal-filter], [data-pkg-st], [data-rem-st], [data-rem-type], [data-rem-act], [data-acct-tab], [data-set-theme], [data-avail-idx], [data-copy-reach], [data-action], #orderUnpaidToggle, #calTodayBtn, #calCancelledToggle, #calDetailClose, #scanRemBtn, #closeScanBanner');
    if (!el) return;

    if (el.dataset.go) { navigate(el.dataset.go); return; }
    if (el.dataset.goOrders) { navigate('orders', { orderStatus: el.dataset.goOrders }); return; }
    if (el.dataset.openCustomer) {
      navigate('customer-detail', { customerId: el.dataset.openCustomer, customerTab: el.dataset.customerTab || 'notes' });
      return;
    }
    if (el.dataset.jumpCal) { navigate('calendar', { calDate: el.dataset.jumpCal }); return; }
    if (el.dataset.healthTier) { state.healthTier = el.dataset.healthTier; renderView(); return; }
    if (el.dataset.custStatus) { state.custStatus = el.dataset.custStatus; renderView(); return; }
    if (el.dataset.custCh) { state.custChannel = el.dataset.custCh; renderView(); return; }
    if (el.dataset.cdTab) { state.customerDetailTab = el.dataset.cdTab; renderView(); return; }
    if (el.dataset.orderSt !== undefined) { state.orderStatus = el.dataset.orderSt; renderView(); return; }
    if (el.id === 'orderUnpaidToggle') { state.orderUnpaidOnly = !state.orderUnpaidOnly; renderView(); return; }

    if (el.dataset.orderNext) {
      const o = db.orders.find(x => x.id === el.dataset.orderNext);
      if (o && ORDER_NEXT[o.status]) {
        o.status = ORDER_NEXT[o.status];
        if (o.status === 'shot' && !o.shot_at) { o.shot_at = TODAY; o.due_date = '2027-01-01'; }
        if (o.status === 'delivered' && !o.delivered_at) o.delivered_at = TODAY;
        showToast(`已推进到「${ORDER_STATUS_MAP[o.status]}」`);
        renderView();
      }
      return;
    }

    if (el.dataset.orderMenu) {
      const o = db.orders.find(x => x.id === el.dataset.orderMenu);
      if (!o) return;
      const terminal = o.status === 'closed' || o.status === 'cancelled';
      const menu = [];
      if (!terminal && !o.deposit_paid) menu.push({ label: '标记定金已收', onSelect: () => { o.deposit_paid = true; o.amount_paid = Math.max(o.amount_paid, Math.round(o.price * 0.4)); showToast('已标记定金'); renderView(); } });
      if (!terminal && !o.balance_paid) menu.push({ label: '标记尾款收讫', onSelect: () => { o.balance_paid = true; o.amount_paid = o.price; showToast('已标记尾款收讫'); renderView(); } });
      if (!terminal) menu.push({ label: '收款与应交日', onSelect: () => openPaymentDialog(o) });
      if (['shot', 'selected'].includes(o.status)) menu.push({ label: '直接交付', onSelect: () => { o.status = 'delivered'; o.delivered_at = TODAY; showToast('已标记交付'); renderView(); } });
      if (!terminal) {
        menu.push({ sep: true });
        menu.push({ label: '取消订单', danger: true, onSelect: () => { o.status = 'cancelled'; showToast('订单已取消'); renderView(); } });
      } else {
        menu.push({ label: '删除订单', danger: true, onSelect: () => { db.orders = db.orders.filter(x => x.id !== o.id); showToast('订单已删除'); renderView(); } });
      }
      openPopover(el, menu, { align: 'right' });
      return;
    }

    if (el.dataset.calView) { state.calView = el.dataset.calView; renderView(); return; }
    if (el.dataset.calSlot) {
      state.calSelectedDate = el.dataset.calDate;
      state.calSelectedSlotId = el.dataset.calSlot;
      state.calDetailOpen = true;
      hideHoverCard();
      renderView();
      return;
    }
    if (el.dataset.calDate) {
      state.calSelectedDate = el.dataset.calDate;
      const firstOnDay = db.slots.find(s => s.date === el.dataset.calDate && !s.cancelled);
      state.calSelectedSlotId = firstOnDay ? firstOnDay.id : '';
      state.calDetailOpen = true;
      renderView();
      return;
    }
    if (el.dataset.calFilter) {
      const k = el.dataset.calFilter;
      state.calFilters[k] = !state.calFilters[k];
      renderView();
      return;
    }
    if (el.id === 'calTodayBtn') { state.calSelectedDate = TODAY; state.calDetailOpen = true; renderView(); return; }
    if (el.id === 'calCancelledToggle') { state.calShowCancelled = !state.calShowCancelled; renderView(); return; }
    if (el.id === 'calDetailClose') { state.calDetailOpen = false; renderView(); return; }

    if (el.dataset.pkgSt) { state.pkgStatus = el.dataset.pkgSt; renderView(); return; }
    if (el.dataset.remSt) { state.remStatus = el.dataset.remSt; renderView(); return; }
    if (el.dataset.remType) { state.remType = el.dataset.remType; renderView(); return; }
    if (el.dataset.remAct) {
      const r = db.reminders.find(x => x.id === el.dataset.remId);
      if (r) {
        r.status = el.dataset.remAct === 'done' ? 'done' : 'dismissed';
        syncSidebarChrome();
        showToast(el.dataset.remAct === 'done' ? '已标记完成' : '已忽略该提醒');
        renderView();
      }
      return;
    }
    if (el.id === 'scanRemBtn') {
      state.remScanResult = { created: 1, skipped: 4, dismissed: 0 };
      if (!db.reminders.some(r => r.id === 'r_scan')) {
        db.reminders.unshift({ id: 'r_scan', type: 'churn', due_date: TODAY, customer_id: 'c5', content: '陈默距上次拍摄已 120 天，建议推送冬日黑白棚拍档期', status: 'pending' });
      }
      syncSidebarChrome();
      showToast('扫描完成：新建 1 条唤回提醒');
      renderView();
      return;
    }
    if (el.id === 'closeScanBanner') { state.remScanResult = null; renderView(); return; }

    if (el.dataset.acctTab) { state.acctTab = el.dataset.acctTab; renderView(); return; }
    if (el.dataset.setTheme) {
      const cur = root.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
      if (cur !== el.dataset.setTheme) toggleTheme();
      renderView();
      return;
    }
    if (el.dataset.availIdx !== undefined) {
      const item = db.settings.availability[Number(el.dataset.availIdx)];
      if (item) {
        item.open = !item.open;
        item.range = item.open ? '10:00 – 19:30' : '休息日';
        showToast(`${item.day}已设为${item.open ? '可约' : '休息日'}`);
        renderView();
      }
      return;
    }
    if (el.dataset.copyReach) {
      const cust = getCustomer(el.dataset.copyReach);
      const label = el.dataset.tierLabel || '老客';
      openCopySheet('客户触达文案', `${label}客户 · ${cust?.display_name}`, `${cust?.display_name} 好久不见呀～最近棚里搭了冬日自然光和冷调胶片新景，12 月下旬还有少量空档，老客预约赠送 3 张精修，有兴趣的话发你几张样片看看？`);
      return;
    }

    const act = el.dataset.action;
    if (act === 'new-customer') openNewCustomerDialog();
    else if (act === 'edit-customer') openNewCustomerDialog(getCustomer(el.dataset.id));
    else if (act === 'toggle-archive-customer') {
      const c = getCustomer(el.dataset.id);
      if (c) { c.status = c.status === 'archived' ? 'active' : 'archived'; showToast(c.status === 'archived' ? '已归档' : '已恢复经营'); renderView(); }
    } else if (act === 'merge-customer') {
      const c = getCustomer(el.dataset.id);
      openDialog(`
        <div class="dlg-head"><div><h2>合并重复档案</h2><div class="dlg-sub">保留「${esc(c?.display_name)}」为主档案，并将重复客户的历史订单、备注与私域账号合并过来</div></div><button type="button" class="icon-btn sm" data-dlg-close>${SVG.x}</button></div>
        <div class="field"><label>选择要并入的重复档案</label><button type="button" class="select-trigger" id="mergePickBtn"><span>周舟（小红书 · 1 单）</span>${SVG.chevDown}</button></div>
        <div class="dlg-actions"><button type="button" class="btn" data-dlg-close>取消</button><button type="button" class="btn btn-primary" id="mergeOkBtn">确认合并</button></div>`);
      $('#mergeOkBtn', dlg).onclick = () => { dlg.close(); showToast('重复档案合并预览已完成（演示保护原始数据）'); };
    } else if (act === 'add-identity') {
      const c = getCustomer(el.dataset.id);
      let plat = 'wechat';
      openDialog(`
        <div class="dlg-head"><div><h2>添加私域账号</h2><div class="dlg-sub">为「${esc(c?.display_name)}」补充微信、小红书或抖音账号</div></div><button type="button" class="icon-btn sm" data-dlg-close>${SVG.x}</button></div>
        <div class="field-row">
          <div class="field"><label>平台</label><button type="button" class="select-trigger" id="addIdPlat"><span>微信</span>${SVG.chevDown}</button></div>
          <div class="field"><label>账号 / ID *</label><input class="input" id="addIdVal" placeholder="输入账号"></div>
        </div>
        <div class="field"><label>备注</label><input class="input" id="addIdRmk" placeholder="选填"></div>
        <div class="dlg-actions"><button type="button" class="btn" data-dlg-close>取消</button><button type="button" class="btn btn-primary" id="addIdSave">保存</button></div>`);
      const pBtn = $('#addIdPlat', dlg);
      pBtn.onclick = () => openPopover(pBtn, PLATFORMS.map(([k, l]) => ({ label: l, checked: plat === k, onSelect: () => { plat = k; pBtn.querySelector('span').textContent = l; } })), { minWidthMatch: true });
      $('#addIdSave', dlg).onclick = () => {
        const val = $('#addIdVal', dlg).value.trim();
        if (!val || !c) return;
        c.identities.push({ id: nextId('id'), platform: plat, handle: val, remark: $('#addIdRmk', dlg).value.trim() });
        dlg.close(); showToast('已添加私域账号'); renderView();
      };
    } else if (act === 'new-order') openNewOrderDialog(el.dataset.customerId);
    else if (act === 'open-receivables') openReceivablesDialog();
    else if (act === 'copy-openings') openCopySheet('可约时间文案', '发给客户 / 朋友圈', openingsCopyString());
    else if (act === 'open-openings') openOpeningsDialog();
    else if (act === 'new-slot') openSlotDialog({ date: el.dataset.date, customerId: el.dataset.customerId });
    else if (act === 'edit-slot') openSlotDialog({ slot: db.slots.find(s => s.id === el.dataset.slotId) });
    else if (act === 'del-slot') {
      db.slots = db.slots.filter(s => s.id !== el.dataset.slotId);
      syncSidebarChrome(); showToast('档期已删除（关联订单仍保留）'); renderView();
    } else if (act === 'new-package') openPackageDialog();
    else if (act === 'edit-package') openPackageDialog(db.packages.find(p => p.id === el.dataset.pkgId));
    else if (act === 'toggle-pkg-status') {
      const p = db.packages.find(x => x.id === el.dataset.pkgId);
      if (p) { p.status = p.status === 'archived' ? 'active' : 'archived'; showToast(p.status === 'active' ? '已重新上架' : '已下架'); renderView(); }
    } else if (act === 'del-package') {
      db.packages = db.packages.filter(x => x.id !== el.dataset.pkgId);
      showToast('套系已删除'); renderView();
    } else if (act === 'new-reminder') openNewReminderDialog(el.dataset.customerId);
  });

  /* ==================== GLOBAL SHELL EVENTS ==================== */
  $('#brandHomeBtn').onclick = () => navigate('dashboard');
  $('#mobileBrandBtn').onclick = () => navigate('dashboard');
  $('#sideQuickNewBtn').onclick = () => openNewCustomerDialog();
  $('#toCreativeBtn').onclick = () => showToast('跨系统互跳：前往 Eurika 创意空间（/creative）');
  $('#themeToggleBtn').onclick = toggleTheme;
  $('#mobileThemeBtn').onclick = toggleTheme;

  $('#foldBtn').onclick = () => {
    state.folded = !state.folded;
    body.classList.toggle('fold', state.folded);
    $('#foldBtn').setAttribute('aria-expanded', String(!state.folded));
    $('#foldBtn').dataset.tip = state.folded ? '展开侧栏' : '收起侧栏';
  };

  $('#mobileMenuBtn').onclick = () => {
    body.classList.add('nav-open');
    $('#navShade').hidden = false;
  };
  $('#navShade').onclick = closeMobileNav;

  all('#crmNavList .nav-item, #mobileBottomNav button').forEach(btn => {
    btn.onclick = () => navigate(btn.dataset.nav);
  });

  function openAccountMenu(anchor, align = 'left') {
    const isLight = root.getAttribute('data-theme') === 'light';
    openPopover(anchor, [
      { label: '账号中心', sub: 'linyi@eurika.studio', onSelect: () => navigate('account', { acctTab: 'overview' }) },
      { label: '系统设置', sub: '时区、可约时段与 SLA 规则', onSelect: () => navigate('account', { acctTab: 'settings' }) },
      { sep: true },
      { label: '前往创意空间', sub: '免二次登录切换工作台', onSelect: () => showToast('跨系统互跳：前往 Eurika 创意空间（/creative）') },
      { label: isLight ? '切换为深色主题' : '切换为浅色主题', onSelect: toggleTheme },
      { sep: true },
      { label: '退出登录', danger: true, onSelect: () => showToast('演示状态：已模拟退出并返回主站 /') },
    ], { align, preferUp: anchor.id === 'sideAccountBtn' });
  }
  $('#sideAccountBtn').onclick = e => openAccountMenu(e.currentTarget, 'left');
  $('#mobileAccountBtn').onclick = e => openAccountMenu(e.currentTarget, 'right');

  // Collapsed sidebar floating tooltips
  const tipEl = $('#sideTooltip');
  $('#sidebar').addEventListener('pointerover', e => {
    if (!body.classList.contains('fold') || innerWidth <= 800) return;
    const t = e.target.closest('[data-tip]');
    if (!t) return;
    const r = t.getBoundingClientRect();
    tipEl.textContent = t.dataset.tip;
    tipEl.hidden = false;
    tipEl.style.left = `${r.right + 10}px`;
    tipEl.style.top = `${r.top + r.height / 2 - tipEl.offsetHeight / 2}px`;
  });
  $('#sidebar').addEventListener('pointerout', e => {
    if (e.target.closest('[data-tip]')) tipEl.hidden = true;
  });

  window.addEventListener('resize', () => syncAllSegmented(true));

  /* ==================== BOOT ==================== */
  initTheme();
  bindGlideScopes(document);
  syncSidebarChrome();
  renderView();
})();
