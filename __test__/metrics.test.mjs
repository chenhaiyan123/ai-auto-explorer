import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { computeMetrics, mask, cnDay, UserRegistry, QuestionLog } from '../server/metrics.mjs';
import { WakeStorage } from '../server/wake-storage.mjs';
import { createWakeServer } from '../server/wake-server.mjs';

const DAY = 86400000, NOW = Date.UTC(2026, 9, 26, 4);
const raw = {
  users: {
    'a@qq.com': { first: NOW - 10 * DAY, last: NOW - DAY, days: [cnDay(NOW - 10 * DAY), cnDay(NOW - 9 * DAY), cnDay(NOW - DAY)] },
    'b@163.com': { first: NOW - 3 * DAY, last: NOW - 3 * DAY, days: [cnDay(NOW - 3 * DAY)] },
    'boss@hiexplore.com': { first: NOW - 20 * DAY, last: NOW, days: [cnDay(NOW)] },
  },
  billing: {
    orders: [
      { owner: 'a@qq.com', sku: 'topup', amount: 1000, status: 'paid', createdAt: NOW - 5 * DAY, paidAt: NOW - 5 * DAY, provider: 'wechat' },
      { owner: 'a@qq.com', sku: 'topup', amount: 3000, status: 'paid', createdAt: NOW - 2 * DAY, paidAt: NOW - 2 * DAY, provider: 'wechat' },
      { owner: 'b@163.com', sku: 'topup', amount: 1000, status: 'pending', createdAt: NOW - DAY },
      { owner: 'boss@hiexplore.com', sku: 'topup', amount: 1000, status: 'paid', createdAt: NOW - DAY, paidAt: NOW - DAY },
      { owner: 'x@example.test', sku: 'topup', amount: 9999, status: 'paid', createdAt: NOW - DAY, paidAt: NOW - DAY },
    ],
    walletTx: [
      { id: 'spend:1', owner: 'a@qq.com', type: 'spend', cents: 300, at: NOW - 4 * DAY },
      { id: 'refund:1', owner: 'a@qq.com', type: 'refund', cents: 100, at: NOW - 4 * DAY },
      { id: 'escrow:o1', owner: 'a@qq.com', type: 'escrow', cents: 2000, ref: 'o1', at: NOW - 2 * DAY },
      { id: 'income:o1', owner: 'c@gmail.com', type: 'income', cents: 1900, ref: 'o1', at: NOW - DAY },
    ],
  },
  shared: { calls: [{ owner: 'a@qq.com', status: 'charged', at: NOW - 4 * DAY }, { owner: 'd@qq.com', status: 'charged', at: NOW - 40 * DAY }] },
  market: {
    services: [{ owner: 'c@gmail.com', published: true, createdAt: NOW - 6 * DAY }],
    demands: [{ owner: 'b@163.com', createdAt: NOW - 3 * DAY, status: 'open', bids: [{ owner: 'c@gmail.com' }, { owner: 'a@qq.com' }] }],
    orders: [
      { buyer: 'a@qq.com', seller: 'c@gmail.com', status: 'completed', totalCents: 2000, createdAt: NOW - 2 * DAY, tokenId: 't1', settlement: { method: 'wallet' }, quote: { title: '访谈' } },
      { buyer: 'b@163.com', seller: 'c@gmail.com', status: 'accepted', totalCents: 500, createdAt: NOW - DAY, sellerTokenId: 's1', settlement: { method: 'external' } },
      { buyer: 'b@163.com', seller: 'c@gmail.com', status: 'cancelled', totalCents: 800, createdAt: NOW - DAY },
      { buyer: 'b@163.com', seller: 'c@gmail.com', status: 'proposed', totalCents: 700, createdAt: NOW - DAY },
    ],
  },
};

test('metrics: users from every source, internal / test accounts excluded by default', () => {
  const m = computeMetrics(raw, { internal: new Set(['boss@hiexplore.com']), now: NOW });
  assert.equal(m.users.total, 4, 'a, b, c, d — not boss, not example.test');
  assert.equal(m.users.payers, 1); assert.equal(m.users.repeatPayers, 1);
  assert.equal(m.users.usedAI, 2); assert.equal(m.users.market, 3);
  assert.equal(m.users.new7, 2, 'b (3 days) and c (6 days)');
  assert.equal(m.users.mau, 4 - 1, 'd 40 days ago is not monthly active');
  assert.equal(m.users.dau, 0, 'no activity today after excluding internal accounts');
  const full = computeMetrics(raw, { internal: new Set(['boss@hiexplore.com']), includeInternal: true, now: NOW });
  assert.equal(full.users.total, 6); assert.equal(full.money.paidCents, 1000 + 3000 + 1000 + 9999);
});

test('metrics: activity and new accounts use the same Beijing calendar dates as the daily chart', () => {
  const midnight = Date.parse('2026-01-01T00:00:00+08:00');
  const users = Object.fromEntries([0, 1, 6, 7, 29, 30].map(age => {
    const first = midnight - age * DAY + (age % 2 ? DAY - 1 : 0);
    return [`account-${age}`, { first, last: first, days: [cnDay(first)] }];
  }));
  const u = computeMetrics({ users }, { now: midnight }).users;
  assert.deepEqual([u.dau, u.wau, u.mau], [1, 3, 5]);
  assert.deepEqual([u.new7, u.new30], [3, 5]);
  assert.deepEqual(u.daily.at(-1), { day: '2026-01-01', newUsers: 1, active: 1 });
});

test('metrics: only fully elapsed return dates count, with D1 and D1–7 inclusive', () => {
  const first = Date.parse('2026-01-01T23:59:59+08:00');
  const registered = gap => {
    const last = first + (gap - 1) * DAY + 1000;
    return { first, last, days: [cnDay(first), cnDay(last)] };
  };
  const one = { users: { next: registered(1) } };
  assert.equal(computeMetrics(one, { now: first + DAY }).users.retentionD1, null);
  assert.deepEqual(computeMetrics(one, { now: first + DAY + 1000 }).users.retentionD1, { base: 1, back: 1 });
  assert.equal(computeMetrics(one, { now: first + 7 * DAY }).users.retentionD7, null);
  const users = { next: registered(1), second: registered(2), seventh: registered(7), eighth: registered(8) };
  const u = computeMetrics({ users }, { now: first + 9 * DAY }).users;
  assert.deepEqual(u.retentionD1, { base: 4, back: 1 });
  assert.deepEqual(u.retentionD7, { base: 4, back: 3 });
});

test('metrics: only registry dates establish the return cohort and its visits', () => {
  const first = NOW - 14 * DAY;
  const users = { account: { first, last: first, days: [cnDay(first)] } };
  const billing = { orders: [{ owner: 'account', createdAt: first - DAY, status: 'pending' }] };
  const market = { demands: [{ owner: 'account', createdAt: first + DAY }] };
  const u = computeMetrics({ users, billing, market }, { now: NOW }).users;
  assert.equal(u.trackedSince, first);
  assert.deepEqual(u.retentionD1, { base: 1, back: 0 });
  assert.deepEqual(u.retentionD7, { base: 1, back: 0 });
  const pruned = { first: NOW - 130 * DAY, last: NOW, days: [cnDay(NOW)] };
  const partial = computeMetrics({ users: { pruned } }, { now: NOW }).users;
  assert.equal(partial.retentionD1, null);
  assert.equal(partial.retentionD7, null);
});

test('metrics: only paid orders count as revenue; market GMV excludes cancelled / unconfirmed', () => {
  const m = computeMetrics(raw, { internal: new Set(['boss@hiexplore.com']), now: NOW });
  assert.equal(m.money.paidOrders, 2); assert.equal(m.money.paidCents, 4000); assert.equal(m.money.topupCents, 4000);
  assert.equal(m.money.arppuCents, 4000);
  assert.equal(m.money.walletSpendCents, 200, 'spend minus refunds');
  assert.equal(m.money.market.orders, 2); assert.equal(m.money.market.gmvCents, 2500);
  assert.equal(m.money.market.completed, 1); assert.equal(m.money.market.completedCents, 2000);
  assert.equal(m.money.market.byAIBuyer, 1); assert.equal(m.money.market.byAISeller, 1);
  assert.equal(m.money.market.walletPaidOrders, 1); assert.equal(m.money.market.feeCents, 100);
  assert.equal(m.money.market.bids, 2); assert.equal(m.money.market.services, 1);
  assert.equal(m.money.daily.length, 30); assert.equal(m.money.daily.at(-3).paidCents, 3000);
  assert.ok(m.money.recent.every(r => !/qq\.com|163\.com|gmail/.test(r.who) || r.who.includes('***')), 'emails masked');
});

test('mask hides user names', () => { assert.equal(mask('seabird@gmail.com'), 's***@gmail.com'); assert.equal(mask('dev'), 'de***'); });

test('registry persists daily visits; /admin/metrics is admin-only and counts real visits', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'metrics-'));
  const app = await createWakeServer({ env: { WAKE_DATA_DIR: dir, WAKE_MASTER_KEY: randomBytes(32).toString('base64'), WAKE_AUTH_API: 'https://auth.example.test', WAKE_HOST: '127.0.0.1', WAKE_ADMIN_IDENTITIES: 'boss@hiexplore.com' },
    fetch: async (url, opts) => Response.json({ email: opts.headers.Authorization.replace('Bearer ', '') }) });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  t.after(async () => { await app.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const call = async (who, route) => { const r = await fetch(`http://127.0.0.1:${app.server.address().port}${route}`, { headers: { Authorization: `Bearer ${who}` } }); return { status: r.status, body: await r.json() }; };
  await call('u1@qq.com', '/billing/account');
  await call('u2@qq.com', '/market/state');
  await call('u1@qq.com', '/billing/account');
  assert.equal((await call('u1@qq.com', '/admin/metrics')).status, 403);
  const m = (await call('boss@hiexplore.com', '/admin/metrics')).body;
  assert.equal(m.users.total, 2, 'two real users, admin excluded'); assert.equal(m.users.dau, 2);
  assert.equal((await call('boss@hiexplore.com', '/admin/metrics?internal=1')).body.users.total, 3);
  const reg = await app.registry.read();
  assert.ok(reg['u1@qq.com'].days.length === 1 && reg['u1@qq.com'].kinds.includes('billing'));
});

test('历史问题不当作主动分享，同一项目明确分享后才更新来源', async () => {
  let state;
  const log = new QuestionLog({ credentials: async (_, value) => value ? (state = value) : state });
  const target = { text: '是否值得做实验', projectId: 'p', owner: 'a@example.test' };
  assert.deepEqual(await log.add(target), { ok: false });
  assert.equal(state, undefined);
  await log.add({ ...target, manual: true, at: 10 });
  delete state.items[0].manual; // simulate existing storage
  assert.equal((await log.list({ includeInternal: true })).items[0].manual, false);
  await log.add({ ...target, manual: true, at: 20 });
  const d = await log.list({ includeInternal: true });
  assert.equal(d.total, 1);
  assert.equal(d.firstAt, 10);
  assert.equal(d.items[0].at, 20);
  assert.equal(d.items[0].manual, true);
});

test('问题记录只接受主动分享，同一项目只记一条，管理员才能看', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'questions-'));
  const app = await createWakeServer({ env: { WAKE_DATA_DIR: dir, WAKE_MASTER_KEY: randomBytes(32).toString('base64'), WAKE_AUTH_API: 'https://auth.example.test', WAKE_HOST: '127.0.0.1', WAKE_ADMIN_IDENTITIES: 'boss@hiexplore.com' },
    fetch: async (url, opts) => Response.json({ email: opts.headers.Authorization.replace('Bearer ', '') }) });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  t.after(async () => { await app.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const log = (q, pid, who, dev = 'dev-1', share = 'manual-v1') => fetch(`${base}/questions/log`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Device-Id': dev, ...(who ? { Authorization: `Bearer ${who}` } : {}) },
    body: JSON.stringify({ question: q, projectId: pid, ...(share ? { share } : {}) }),
  }).then(r => r.status);
  for (const who of [null, 'reader@example.test']) {
    assert.equal(await log('旧版自动发送的标题', 'old', who, 'dev-1', null), 403);
    assert.equal(await log('没有主动分享的旧课题', 'old', who, 'dev-1', true), 403);
  }
  assert.equal(await log('过期的账号信息不能按访客保存', 'old', 'hxs_expired'), 401);
  assert.equal(await log('未识别的访客身份', 'old', null, ''), 400);
  assert.equal(await log('超'.repeat(301), 'old'), 400);
  assert.equal(await log('未指定的项目', ''), 400);
  assert.equal(await log('怎么做一台太阳能无人机', 'p1'), 200);
  assert.equal(await log('怎么做一台太阳能无人机', 'p1'), 200);
  assert.equal(await log('怎么做一台高效的太阳能无人机', 'p1'), 200, '改了问题：更新同一条');
  assert.equal(await log('新项目', 'p2'), 400);
  assert.equal(await log('少儿编程怎么提高续费', 'p3', 'a@qq.com', ''), 200);
  assert.equal(await log('管理员自己的测试问题', 'p4', 'boss@hiexplore.com'), 200);
  const get = who => fetch(`${base}/admin/questions`, { headers: { Authorization: `Bearer ${who}` } }).then(async r => ({ status: r.status, body: await r.json() }));
  assert.equal((await get('a@qq.com')).status, 403);
  const d = (await get('boss@hiexplore.com')).body;
  assert.equal(d.total, 2, '「新项目」不算，管理员默认剔除'); assert.equal(d.guests, 1); assert.equal(d.people, 2);
  assert.ok(d.items.every(x => x.manual === true));
  assert.ok(d.items.some(x => x.q === '怎么做一台高效的太阳能无人机' && x.who === '体验用户'));
  assert.ok(d.items.some(x => x.who === 'a***@qq.com'));
});

test('用户列表：每个账号一行，带邮箱和问过的问题；体验用户按设备合并；内部账号默认剔除；收到体验金也列出', async () => {
  const { listUsers } = await import('../server/metrics.mjs');
  const now = Date.now();
  const r = listUsers({
    users: { 'a@qq.com': { first: now - 5 * 864e5, last: now - 864e5, days: ['2026-11-01', '2026-11-02'] }, 'boss@x.cn': { first: now, last: now, days: [] } },
    shared: { calls: [{ owner: 'a@qq.com', status: 'ok', at: now - 2 * 864e5 }, { owner: 'a@qq.com', status: 'failed', at: now }] },
    billing: { orders: [{ owner: 'a@qq.com', sku: 'topup', amount: 3000, status: 'paid', createdAt: now - 3 * 864e5 }], walletTx: [{ owner: 'a@qq.com', type: 'topup', cents: 3000, at: now - 3 * 864e5, balanceAfter: 3000 }, { owner: 'g@163.com', type: 'grant', cents: 10000, at: now, balanceAfter: 10000 }] },
    market: {},
    questions: [{ q: '怎么提高续费率', who: 'a@qq.com', at: now - 4 * 864e5 }, { q: '毕设选题', who: 'guest:abcdef123456', guest: true, at: now - 864e5 }, { q: '内部测试', who: 'boss@x.cn', at: now }, { q: '用微信来的', who: 'wx_1234567890@wx.hiexplore.com', at: now }],
    names: { 'wx_1234567890@wx.hiexplore.com': '小艾' },
  }, { internal: new Set(['boss@x.cn']) });
  const a = r.people.find(p => p.owner === 'a@qq.com');
  assert.equal(a.aiCalls, 1); assert.equal(a.paidCents, 3000); assert.equal(a.walletCents, 3000); assert.equal(a.activeDays, 2);
  assert.deepEqual(a.questions.map(q => q.q), ['怎么提高续费率']);
  assert.equal(a.questions[0].manual, false);
  assert.ok(!r.people.some(p => p.owner === 'boss@x.cn'), '内部账号剔除');
  const w = r.people.find(p => p.kind === 'wechat'); assert.equal(w.name, '小艾');
  assert.equal(r.people.find(p => p.owner === 'g@163.com').grantCents, 10000);
  assert.equal(r.guestRows.length, 1); assert.equal(r.guestRows[0].questions[0].q, '毕设选题');
});
