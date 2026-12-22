/**
 * 服务广场的交易规则：验收清单、各环节期限、系统自动统计的履约记录。
 * 全是纯函数（除 sweep 会改传入的订单对象），方便单测；服务端和测试共用。
 *
 * 三条底线：
 * 1. 验收标准下单时写死，逐条列出；太笼统的（「满意」「合格」）直接拒收。
 * 2. 每个环节都有期限，钱不会被任何一方无限期卡住。
 * 3. 履约记录只从订单事实里算（接单、交付、返工、验收、取消的时间），不让任何人打分。
 */
export const DAY = 86400000;
/** 下单后服务方多久不接单就自动取消（钱包单全额退回） */
export const ACCEPT_WINDOW = 3 * DAY;
/** 交付后买方多久不验收就自动验收（钱包单放款给服务方） */
export const CONFIRM_WINDOW = 7 * DAY;
/** 超过约定交期多久仍未交付就自动取消（钱包单全额退回） */
export const OVERDUE_GRACE = 7 * DAY;
/** 每次返工至少再给几天 */
export const REWORK_DAYS = 3;
/** 一单最多返工几次；之后只能验收，或联系平台处理 */
export const MAX_REWORKS = 3;
export const MAX_CRITERIA = 8;
/** 履约记录至少要有几单结果才显示比例（少于这个数只显示「新服务方」） */
export const MIN_SAMPLE = 3;

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const VAGUE = /^(满意|很满意|好|很好|可以|行|ok|okay|good|fine|达标|合格|完成|做完|做好|没问题|符合要求|按要求|按要求完成|质量好|我满意|让我满意|买方满意)(就行|即可|就好|就可以|为准)?[。.!！~～\s]*$/i;

/** 把验收标准整理成清单：优先用 criteria 数组；老客户端 / AI 只给一段 acceptance 文字时按行拆。 */
export function parseCriteria(input) {
  const raw = Array.isArray(input?.criteria) ? input.criteria : typeof input?.acceptance === 'string' ? input.acceptance.split(/\n+/) : [];
  const list = raw.map(x => (typeof x === 'string' ? x : '').replace(/^\s*(?:\d{1,2}\s*[.、)）]|[-*•·]|[①-⑳])\s*/, '').trim()).filter(Boolean);
  if (!list.length) throw fail('请至少写一条验收标准：交付什么、数量或格式、怎样算合格');
  if (list.length > MAX_CRITERIA) throw fail(`验收标准最多 ${MAX_CRITERIA} 条，请合并相近的`);
  for (const c of list) {
    if (c.length > 500) throw fail('每条验收标准不超过 500 字');
    if (c.length < 4 || VAGUE.test(c)) throw fail(`验收标准「${c}」太笼统：写清楚交付什么、数量或格式、怎样算合格`);
  }
  if (criteriaText(list).length > 1500) throw fail('验收标准合计不超过 1500 字');
  return list;
}
export const criteriaText = list => list.length === 1 ? list[0] : list.map((c, i) => `${i + 1}. ${c}`).join('\n');
export const criteriaOf = o => Array.isArray(o.criteria) && o.criteria.length ? o.criteria : [o.acceptance];

/** 服务方交付时逐条自查：每条「做到了 / 没做到」+ 可选说明。不传则记为未自查（兼容老客户端）。 */
export function parseChecks(input, criteria) {
  if (input === undefined || input === null) return null;
  if (!Array.isArray(input) || input.length !== criteria.length) throw fail('请逐条说明每项验收标准是否做到');
  return input.map(c => {
    if (typeof c?.met !== 'boolean') throw fail('请逐条选择「做到了 / 没做到」');
    const note = typeof c.note === 'string' ? c.note.trim() : '';
    if (note.length > 300) throw fail('每条说明不超过 300 字');
    if (!c.met && !note) throw fail('没做到的那条，请写一句原因');
    return { met: c.met, ...(note ? { note } : {}) };
  });
}
/** 买方要求返工时指出哪几条没达标（序号从 0 开始）。不传则视为整体返工（兼容老客户端）。 */
export function parseFailed(input, criteria) {
  if (input === undefined || input === null) return null;
  if (!Array.isArray(input) || !input.length || input.some(i => !Number.isInteger(i) || i < 0 || i >= criteria.length) || new Set(input).size !== input.length) throw fail('请选出没达标的验收标准');
  return [...input].sort((a, b) => a - b);
}

const first = (o, actions) => o.history?.find(h => actions.includes(h.action));
const last = (o, actions) => [...(o.history || [])].reverse().find(h => actions.includes(h.action));
export const acceptedAt = o => o.acceptedAt || first(o, ['accept', 'award'])?.at || null;
export const reworkCount = o => (o.history || []).filter(h => h.action === 'rework').length;
/** 约定交期：接单时间 + 交付天数；返工会顺延。老订单没存字段时从历史记录推算。 */
export function dueAt(o) {
  if (o.dueAt) return o.dueAt;
  const a = acceptedAt(o);
  return a ? a + Math.max(1, o.quote?.deliveryDays || 1) * DAY : null;
}

/** 这一单现在挂着哪些期限（给界面倒计时，也给 sweep 判断） */
export function deadlines(o, now = Date.now()) {
  if (o.status === 'requested') { const acceptBy = (o.sharedAt || o.updatedAt) + ACCEPT_WINDOW; return { acceptBy }; }
  if (o.status === 'accepted') { const due = dueAt(o); return due ? { dueAt: due, overdue: now > due, autoCancelAt: due + OVERDUE_GRACE } : {}; }
  if (o.status === 'delivered' && o.settlement?.method === 'wallet') return { autoCompleteAt: (o.deliveredAt || o.updatedAt) + CONFIRM_WINDOW };
  return {};
}

/** 到期自动处理。返回 true 表示订单被改了。外部结算的单不自动验收（平台没经手钱）。 */
export function sweep(o, now = Date.now()) {
  const d = deadlines(o, now), wallet = o.settlement?.method === 'wallet';
  const close = (status, action, note) => { o.status = status; o.revision++; o.updatedAt = now; o.history.push({ action, by: 'system', at: now, note }); return true; };
  if (d.acceptBy && now > d.acceptBy) return close('cancelled', 'cancel', `服务方 ${ACCEPT_WINDOW / DAY} 天内没有接单，系统自动取消${wallet ? '，担保款全额退回' : ''}`);
  if (d.autoCancelAt && now > d.autoCancelAt) return close('cancelled', 'cancel', `超过约定交期 ${OVERDUE_GRACE / DAY} 天仍未交付，系统自动取消${wallet ? '，担保款全额退回' : ''}`);
  if (d.autoCompleteAt && now > d.autoCompleteAt) { o.autoCompleted = true; return close('completed', 'complete', `交付后 ${CONFIRM_WINDOW / DAY} 天买方没有验收，系统自动验收`); }
  return false;
}

// ===== 履约记录：只从订单事实里算 =====
const pct = (n, d) => d ? Math.round(n * 100 / d) : null;
/** 计入统计的订单：真实发出（买方确认过）、金额大于 0、不是自己和自己交易 */
const counted = o => !!o.sharedAt && o.totalCents > 0 && o.buyer !== o.seller;

/** 服务方的履约记录 */
export function sellerRecord(orders, owner) {
  let accepted = 0, taken = 0, declined = 0, onTime = 0, late = 0, completed = 0, verified = 0, firstPass = 0, auto = 0, defaults = 0, walletDeals = 0;
  for (const o of orders) {
    if (o.seller !== owner || !counted(o)) continue;
    const acc = acceptedAt(o), awarded = !!first(o, ['award']);
    if (acc) accepted++;
    if (!awarded) { if (acc) taken++; else if (['rejected', 'cancelled'].includes(o.status) && (o.status === 'rejected' || last(o, ['cancel'])?.by === 'system')) declined++; }
    const delivered = first(o, ['deliver']), due = dueAt(o);
    if (delivered) { if (!due || delivered.at <= due) onTime++; else late++; }
    if (o.status === 'completed') {
      completed++; if (o.settlement?.method === 'wallet') walletDeals++;
      if (last(o, ['complete'])?.by === 'system') auto++; else { verified++; if (!reworkCount(o)) firstPass++; }
    }
    if (o.status === 'cancelled' && acc) {
      const c = last(o, ['cancel']);
      // 服务方自己取消、或逾期被取消，才算违约；买方在交期内改主意取消不算
      if (c && (c.by === 'seller' || c.by === 'system' || (c.by === 'buyer' && due && c.at > due))) { defaults++; if (!delivered) late++; }
    }
  }
  const settled = completed + defaults;
  return { completed, settled, walletDeals, autoCompleted: auto, newcomer: settled < MIN_SAMPLE,
    acceptRate: pct(taken, taken + declined), onTimeRate: pct(onTime, onTime + late), firstPassRate: pct(firstPass, verified), defaultRate: pct(defaults, accepted) };
}

/** 买方的记录：有没有按时验收、是不是动不动就返工 */
export function buyerRecord(orders, owner) {
  let deliveredCount = 0, reviewed = 0, silent = 0, reworked = 0, hours = 0;
  for (const o of orders) {
    if (o.buyer !== owner || !counted(o) || !first(o, ['deliver'])) continue;
    deliveredCount++;
    if (reworkCount(o)) reworked++;
    if (o.status !== 'completed') continue;
    const c = last(o, ['complete']);
    if (c?.by === 'system') { silent++; continue; }
    reviewed++;
    const d = [...o.history].reverse().find(h => h.action === 'deliver' && h.at <= c.at);
    if (d) hours += (c.at - d.at) / 3600000;
  }
  return { deliveredCount, newcomer: deliveredCount < MIN_SAMPLE, silentRate: pct(silent, reviewed + silent), reworkRate: pct(reworked, deliveredCount), avgReviewHours: reviewed ? Math.round(hours / reviewed) : null };
}
