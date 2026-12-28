import { createHash } from 'node:crypto';

/**
 * 运营数据（给自己和投资人看的真实数字）。
 *
 * 只读、只统计已经发生的事，不估算、不补数：
 * - 账号活动来自后台请求、账单、模型和服务广场。回访只看逐日请求登记，可能包含轮询和 Agent。
 * - 钱：只算真实支付成功的充值订单（status=paid）、真实发生的钱包流水、服务广场里真实创建的订单。
 * - 内部账号（管理员、METRICS_EXCLUDE 里列的、测试域名）默认剔除，可以切换成「包含内部账号」看全量。
 */

const REGISTRY = createHash('sha256').update('hiexplore-user-registry-v1').digest('hex');
const DAY = 86400000;
/** 按北京时间算「哪一天」 */
export const cnDay = at => new Date(at + 8 * 3600000).toISOString().slice(0, 10);
const KEEP_DAYS = 120;

export class UserRegistry {
  constructor(storage) { this.storage = storage; this.pending = new Map(); this.queue = Promise.resolve(); }
  /** 记录账号发起请求的日期（只进内存，定期落盘） */
  seen(owner, kind = 'visit', at = Date.now()) {
    if (typeof owner !== 'string' || !owner || owner.startsWith('anonymous:')) return;
    const p = this.pending.get(owner) || { first: at, last: at, days: new Set(), kinds: new Set() };
    p.last = Math.max(p.last, at); p.first = Math.min(p.first, at); p.days.add(cnDay(at)); p.kinds.add(kind);
    this.pending.set(owner, p);
  }
  async flush() {
    if (!this.pending.size) return;
    const batch = this.pending; this.pending = new Map();
    this.queue = this.queue.catch(() => {}).then(async () => {
      const s = (await this.storage.credentials(REGISTRY)) || {};
      const users = s.users || {};
      for (const [owner, p] of batch) {
        const u = users[owner] || { first: p.first, last: p.last, days: [], kinds: [] };
        u.first = Math.min(u.first, p.first); u.last = Math.max(u.last, p.last);
        u.days = [...new Set([...u.days, ...p.days])].sort().slice(-KEEP_DAYS);
        u.kinds = [...new Set([...(u.kinds || []), ...p.kinds])];
        users[owner] = u;
      }
      await this.storage.credentials(REGISTRY, { version: 1, users });
    });
    return this.queue;
  }
  async read() { await this.flush(); await this.queue.catch(() => {}); return ((await this.storage.credentials(REGISTRY)) || {}).users || {}; }
}

const internalTest = (owner, internal) => internal.has(owner) || /@(example\.(test|com)|test\.local)$/i.test(owner) || owner === 'development';

/**
 * 算数（纯函数，方便单测）。
 * raw: { users, billing, shared, market }，都是各模块的原始状态。
 */
export function computeMetrics(raw, { internal = new Set(), includeInternal = false, now = Date.now(), days = 30 } = {}) {
  // 预售页意向金的订单挂在 page:xxx 名下（访客付、到期退回），不是用户，也不算收入
  const keep = owner => !!owner && !String(owner).startsWith('page:') && (includeInternal || !internalTest(owner, internal));
  const billing = raw.billing || { orders: [], walletTx: [] };
  const shared = raw.shared || { calls: [] };
  const market = raw.market || { services: [], orders: [], demands: [] };

  // ===== 用户 =====
  const people = new Map(); // owner -> { first, days:Set }
  const touch = (owner, at, dayList) => {
    if (!keep(owner) || !Number.isFinite(at)) return;
    const p = people.get(owner) || { first: at, days: new Set() };
    p.first = Math.min(p.first, at);
    for (const d of dayList || [cnDay(at)]) p.days.add(d);
    people.set(owner, p);
  };
  const tracked = [];
  for (const [owner, u] of Object.entries(raw.users || {})) {
    if (!keep(owner) || !Number.isFinite(u.first)) continue;
    touch(owner, u.first, u.days);
    tracked.push(u);
  }
  for (const o of billing.orders || []) touch(o.owner, o.createdAt);
  // 体验金是管理员发的，收到不代表这个人来过，不算活跃
  for (const t of billing.walletTx || []) if (t.type !== 'grant' && t.type !== 'grantback') touch(t.owner, t.at);
  for (const c of shared.calls || []) touch(c.owner, c.at);
  for (const s of market.services || []) touch(s.owner, s.createdAt || s.updatedAt);
  for (const d of market.demands || []) touch(d.owner, d.createdAt);
  for (const o of market.orders || []) { touch(o.buyer, o.createdAt); touch(o.seller, o.createdAt); }

  // 日、周、月和趋势图都含今天，按北京时间自然日截断。
  const today = cnDay(now);
  const windowCounts = n => {
    const start = cnDay(now - (n - 1) * DAY);
    const inWindow = day => day >= start && day <= today;
    let active = 0, added = 0;
    for (const p of people.values()) {
      if (inWindow(cnDay(p.first))) added++;
      if ([...p.days].some(inWindow)) active++;
    }
    return { active, added };
  };
  const week = windowCounts(7), month = windowCounts(30);
  const usedAI = new Set((shared.calls || []).filter(c => keep(c.owner) && c.status !== 'failed').map(c => c.owner));
  const paidOrders = (billing.orders || []).filter(o => o.status === 'paid' && o.sku !== 'deposit' && keep(o.owner));
  const payers = new Map();
  for (const o of paidOrders) payers.set(o.owner, (payers.get(o.owner) || 0) + 1);
  const marketUsers = new Set([...(market.services || []).map(s => s.owner), ...(market.demands || []).map(d => d.owner), ...(market.orders || []).flatMap(o => [o.buyer, o.seller])].filter(keep));
  // 只看登记首日之后完整的 1 / 7 个自然日。排除首日已被滚动裁剪的记录。
  // 订单、后台任务等可以产生业务记录，不能用来补齐访问日期。
  const cohort = gap => {
    let base = 0, back = 0;
    for (const u of tracked) {
      const start = cnDay(u.first), end = cnDay(u.first + gap * DAY);
      if (end >= today || !u.days?.includes(start)) continue;
      base++;
      if (u.days.some(d => d > start && d <= end)) back++;
    }
    return base ? { base, back } : null;
  };

  const series = (fn) => {
    const out = [];
    for (let i = days - 1; i >= 0; i--) { const d = cnDay(now - i * DAY); out.push({ day: d, ...fn(d) }); }
    return out;
  };
  const users = {
    total: people.size,
    new7: week.added, new30: month.added,
    dau: windowCounts(1).active, wau: week.active, mau: month.active,
    usedAI: usedAI.size,
    market: marketUsers.size,
    payers: payers.size,
    repeatPayers: [...payers.values()].filter(n => n >= 2).length,
    retentionD1: cohort(1), retentionD7: cohort(7),
    trackedSince: tracked.length ? Math.min(...tracked.map(p => p.first)) : null,
    daily: series(d => ({ newUsers: [...people.values()].filter(p => cnDay(p.first) === d).length, active: [...people.values()].filter(p => p.days.has(d)).length })),
  };

  // ===== 钱 =====
  const sum = (xs, f) => xs.reduce((n, x) => n + (f(x) || 0), 0);
  const topups = paidOrders.filter(o => o.sku === 'topup');
  const subs = paidOrders.filter(o => o.sku !== 'topup');
  const tx = (billing.walletTx || []).filter(t => keep(t.owner));
  const mOrders = (market.orders || []).filter(o => keep(o.buyer) || keep(o.seller));
  const live = mOrders.filter(o => ['requested', 'accepted', 'delivered', 'completed'].includes(o.status));
  const done = mOrders.filter(o => o.status === 'completed');
  const byAI = o => !!o.tokenId || (o.requestedBy && o.requestedBy !== 'user');
  const sellerAI = o => !!o.sellerTokenId;
  const demands = (market.demands || []).filter(d => keep(d.owner));
  const money = {
    paidOrders: paidOrders.length,
    paidCents: sum(paidOrders, o => o.amount),
    topupCount: topups.length, topupCents: sum(topups, o => o.amount),
    subscriptionCount: subs.length, subscriptionCents: sum(subs, o => o.amount),
    arppuCents: payers.size ? Math.round(sum(paidOrders, o => o.amount) / payers.size) : 0,
    walletSpendCents: sum(tx.filter(t => t.type === 'spend'), t => t.cents) - sum(tx.filter(t => t.type === 'refund' && String(t.id).startsWith('refund:')), t => t.cents),
    walletBalanceCents: raw.walletBalanceCents ?? null,
    /** 管理员发的体验金（减去收回的）：不是收入，单独列 */
    grantCents: sum(tx.filter(t => t.type === 'grant'), t => t.cents) - sum(tx.filter(t => t.type === 'grantback'), t => t.cents),
    grantPeople: new Set(tx.filter(t => t.type === 'grant').map(t => t.owner)).size,
    market: {
      services: (market.services || []).filter(s => s.published && keep(s.owner)).length,
      demands: demands.length,
      bids: sum(demands, d => (d.bids || []).length),
      orders: live.length,
      ordersAll: mOrders.length,
      completed: done.length,
      gmvCents: sum(live, o => o.totalCents),
      completedCents: sum(done, o => o.totalCents),
      walletPaidOrders: live.filter(o => o.settlement?.method === 'wallet').length,
      byAIBuyer: live.filter(byAI).length,
      byAISeller: live.filter(sellerAI).length,
      feeCents: sum(tx.filter(t => t.type === 'income'), t => Math.max(0, ((billing.walletTx || []).find(e => e.id === `escrow:${t.ref}`)?.cents || t.cents) - t.cents)),
    },
    daily: series(d => ({
      paidCents: sum(paidOrders.filter(o => cnDay(o.paidAt || o.createdAt) === d), o => o.amount),
      gmvCents: sum(live.filter(o => cnDay(o.createdAt) === d), o => o.totalCents),
      orders: live.filter(o => cnDay(o.createdAt) === d).length,
    })),
    recent: [
      ...paidOrders.map(o => ({ at: o.paidAt || o.createdAt, kind: o.sku === 'topup' ? '充值' : '会员', cents: o.amount, who: mask(o.owner), via: o.provider })),
      ...live.map(o => ({ at: o.createdAt, kind: `服务广场 · ${o.status === 'completed' ? '已完成' : '进行中'}`, cents: o.totalCents, who: `${mask(o.buyer)} → ${mask(o.seller)}`, via: `${byAI(o) ? 'AI 下单' : '人下单'}${sellerAI(o) ? ' / AI 接单' : ''}`, title: o.quote?.title })),
    ].sort((a, b) => b.at - a.at).slice(0, 30),
  };
  return { generatedAt: now, includeInternal, users, money };
}

/**
 * 后台「用户列表」：每个账号一行（邮箱 / 微信 / 手机号账号），带上他问过的问题；
 * 免注册体验的人按设备合成一行（没有邮箱）。只给管理员看。
 * raw: { users, billing, shared, market, questions: 原始问题记录, names: { owner: 昵称 / 打码手机号 } }
 */
export function listUsers(raw, { internal = new Set(), includeInternal = false } = {}) {
  const keep = owner => !!owner && !String(owner).startsWith('page:') && !String(owner).startsWith('anonymous:') && (includeInternal || !internalTest(owner, internal));
  const rows = new Map();
  const row = owner => {
    let r = rows.get(owner);
    if (!r) { r = { owner, first: Infinity, last: 0, days: new Set(), aiCalls: 0, paidCents: 0, paidOrders: 0, grantCents: 0, walletCents: null, walletAt: 0, market: 0, questions: [] }; rows.set(owner, r); }
    return r;
  };
  const seen = (owner, at) => { if (!keep(owner) || !Number.isFinite(at)) return null; const r = row(owner); r.first = Math.min(r.first, at); r.last = Math.max(r.last, at); return r; };
  for (const [owner, u] of Object.entries(raw.users || {})) { const r = seen(owner, u.first); if (r) { seen(owner, u.last); (u.days || []).forEach(d => r.days.add(d)); } }
  for (const c of raw.shared?.calls || []) { const r = seen(c.owner, c.at); if (r && c.status !== 'failed') r.aiCalls++; }
  for (const o of raw.billing?.orders || []) { if (o.sku === 'deposit') continue; const r = seen(o.owner, o.createdAt); if (r && o.status === 'paid') { r.paidCents += o.amount || 0; r.paidOrders++; } }
  for (const t of raw.billing?.walletTx || []) {
    if (!keep(t.owner)) continue;
    const r = (t.type === 'grant' || t.type === 'grantback') ? row(t.owner) : seen(t.owner, t.at);
    if (t.type === 'grant') r.grantCents += t.cents; else if (t.type === 'grantback') r.grantCents -= t.cents;
    if (!t.projectId && typeof t.balanceAfter === 'number' && t.at >= r.walletAt) { r.walletCents = t.balanceAfter; r.walletAt = t.at; }
  }
  const mk = raw.market || {};
  for (const x of [...(mk.services || []).map(v => [v.owner, v.createdAt || v.updatedAt]), ...(mk.demands || []).map(d => [d.owner, d.createdAt]), ...(mk.orders || []).flatMap(o => [[o.buyer, o.createdAt], [o.seller, o.createdAt]])]) { const r = seen(x[0], x[1]); if (r) r.market++; }
  const guests = new Map();
  for (const q of raw.questions || []) {
    const entry = { q: q.q, at: q.updatedAt || q.at, manual: q.manual === true };
    if (q.guest || String(q.who).startsWith('guest:')) {
      const g = guests.get(q.who) || { owner: q.who, guest: true, first: q.at, last: q.at, questions: [] };
      g.first = Math.min(g.first, q.at); g.last = Math.max(g.last, q.updatedAt || q.at); g.questions.push(entry); guests.set(q.who, g);
      continue;
    }
    const r = seen(q.who, q.at); if (r) { seen(q.who, q.updatedAt || q.at); r.questions.push(entry); }
  }
  const kindOf = o => /@wx\.hiexplore\.com$/i.test(o) ? 'wechat' : /@phone\.hiexplore\.com$/i.test(o) ? 'phone' : 'email';
  const people = [...rows.values()].filter(r => r.first !== Infinity || r.grantCents).map(r => ({
    owner: r.owner, kind: kindOf(r.owner), name: (raw.names || {})[r.owner] || '',
    first: r.first === Infinity ? null : r.first, last: r.last || null, activeDays: r.days.size,
    aiCalls: r.aiCalls, paidCents: r.paidCents, paidOrders: r.paidOrders, grantCents: r.grantCents, walletCents: r.walletCents, market: r.market,
    questions: r.questions.sort((a, b) => b.at - a.at).slice(0, 50),
  })).sort((a, b) => (b.last || 0) - (a.last || 0));
  const guestRows = [...guests.values()].map(g => ({ owner: g.owner, kind: 'guest', name: `体验用户 ${g.owner.slice(6, 12)}`, first: g.first, last: g.last, questions: g.questions.sort((a, b) => b.at - a.at).slice(0, 50) })).sort((a, b) => b.last - a.last);
  return { generatedAt: Date.now(), includeInternal, total: people.length, guests: guestRows.length, people, guestRows };
}

/** 邮箱打码：a***@qq.com（投资人看也不泄露用户信息） */
export const mask = owner => {
  if (typeof owner !== 'string') return '—';
  const [name, host] = owner.split('@');
  return host ? `${name.slice(0, 1)}***@${host}` : `${owner.slice(0, 2)}***`;
};

/**
 * 用户主动分享的问题。早期记录没有 manual 标记，不视为主动分享。
 * 只存问题原文（≤300 字）、时间、谁（登录用户存邮箱，体验用户只存设备编号的哈希），不存笔记正文。
 */
const QUESTIONS = createHash('sha256').update('hiexplore-question-log-v1').digest('hex');
const Q_MAX = 20000;
export class QuestionLog {
  constructor(storage) { this.storage = storage; this.queue = Promise.resolve(); this.hits = new Map(); }
  /** 每个 IP 每小时最多记 60 条（防灌） */
  limited(ip, now = Date.now()) {
    const h = this.hits.get(ip);
    if (!h || now - h.start > 3600000) { this.hits.set(ip, { start: now, n: 1 }); if (this.hits.size > 5000) this.hits.clear(); return false; }
    return ++h.n > 60;
  }
  async add({ text, projectId, owner, device, manual, at = Date.now() }) {
    if (manual !== true) return { ok: false };
    const q = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    if (q.length < 4 || q === '新项目') return { ok: false };
    const who = owner || `guest:${createHash('sha256').update(String(device || 'nodev')).digest('hex').slice(0, 12)}`;
    const pid = createHash('sha256').update(`${who}:${String(projectId || '').slice(0, 160)}`).digest('hex').slice(0, 16);
    this.queue = this.queue.catch(() => {}).then(async () => {
      const s = (await this.storage.credentials(QUESTIONS)) || { version: 1, items: [] };
      const items = s.items || [];
      const same = items.findIndex(x => x.pid === pid);
      const rec = { q, who, guest: !owner, pid, manual: true, at: same >= 0 ? items[same].at : at, updatedAt: at };
      if (same >= 0) { if (items[same].manual === true && items[same].q === q) return; items[same] = rec; } else items.push(rec);
      await this.storage.credentials(QUESTIONS, { version: 1, items: items.slice(-Q_MAX) });
    });
    await this.queue;
    return { ok: true };
  }
  /** 原始记录（只给管理员的用户列表用） */
  async rawItems() { await this.queue.catch(() => {}); return (((await this.storage.credentials(QUESTIONS)) || {}).items || []); }
  async list({ limit = 200, internal = new Set(), includeInternal = false } = {}) {
    await this.queue.catch(() => {});
    const items = (((await this.storage.credentials(QUESTIONS)) || {}).items || []).filter(x => includeInternal || !internalTest(x.who, internal));
    return {
      total: items.length, people: new Set(items.map(x => x.who)).size, guests: items.filter(x => x.guest).length,
      firstAt: items.length ? Math.min(...items.map(x => x.at)) : null,
      items: items.slice().sort((a, b) => (b.updatedAt || b.at) - (a.updatedAt || a.at)).slice(0, Math.min(1000, limit)).map(x => ({ q: x.q, at: x.updatedAt || x.at, manual: x.manual === true, who: x.guest ? '体验用户' : mask(x.who), guest: x.guest })),
    };
  }
}
