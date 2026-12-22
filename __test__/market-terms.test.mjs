import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { WakeStorage } from '../server/wake-storage.mjs';
import { ServiceMarket } from '../server/service-market.mjs';
import { DAY, parseCriteria, sellerRecord, buyerRecord, MAX_REWORKS } from '../server/market-terms.mjs';

const buyer = { owner: 'buyer@example.test', agent: false }, seller = { owner: 'seller@example.test', agent: false }, stranger = { owner: 'stranger@example.test', agent: false };
const listing = { revision: 0, title: '温度采集', providerName: '测试实验室', category: 'sensing', description: '记录一小时温度', inputs: '采样方案', deliverables: 'CSV', limits: '不保证结论', location: '线上', contact: 'seller-contact', unit: '次', priceCents: 1000, deliveryDays: 2, published: true, confirmed: true };
const criteria = ['60 条每分钟一次的温度读数，CSV 带单位', '附仪器型号和校准记录'];
async function setup(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'market-terms-'));
  const storage = new WakeStorage(dir, randomBytes(32)); await storage.initialize();
  const market = new ServiceMarket(storage), service = await market.saveService(seller, listing);
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return { market, service };
}
/** 下单并（可选）用钱包担保确认 */
async function order(f, { wallet = true } = {}) {
  let o = await f.market.propose(buyer, { requestId: randomUUID(), serviceId: f.service.id, revision: f.service.revision, quantity: 1, requirements: '按方案采样', criteria });
  return f.market.action(buyer, o.id, { revision: o.revision, action: 'confirm', confirmed: true, contact: 'buyer-contact' }, wallet ? { escrowRef: o.id } : {});
}
const act = (f, who, o, body) => f.market.action(who, o.id, { revision: o.revision, ...body });
const deliver = (f, o, extra = {}) => act(f, seller, o, { action: 'deliver', summary: '已采集', source: 'https://example.test/data.csv', limitation: '单个传感器', checks: criteria.map(() => ({ met: true })), ...extra });

test('验收标准：逐条、拒收笼统写法、兼容一段文字', () => {
  assert.deepEqual(parseCriteria({ acceptance: '1. 原始数据 CSV\n2、附采样照片\n- 写明测量条件' }), ['原始数据 CSV', '附采样照片', '写明测量条件']);
  assert.deepEqual(parseCriteria({ criteria: ['交付 10 份访谈记录'], acceptance: '会被忽略' }), ['交付 10 份访谈记录']);
  for (const bad of [{ acceptance: '' }, { acceptance: '满意' }, { criteria: ['合格'] }, { criteria: ['ok'] }, { criteria: ['短'] }, { criteria: Array(9).fill('交付一份报告') }]) assert.throws(() => parseCriteria(bad));
});

test('下单写死清单；交付逐条自查；返工要指出哪条没达标，且有次数上限', async t => {
  const f = await setup(t);
  await assert.rejects(f.market.propose(buyer, { requestId: randomUUID(), serviceId: f.service.id, revision: f.service.revision, quantity: 1, requirements: 'x', acceptance: '满意就行' }), /太笼统/);
  let o = await order(f);
  assert.deepEqual(o.criteria, criteria); assert.match(o.acceptance, /^1\. /);
  assert.ok(o.deadlines.acceptBy > Date.now());
  o = await act(f, seller, o, { action: 'accept' });
  assert.ok(o.deadlines.dueAt > Date.now() + DAY);
  await assert.rejects(deliver(f, o, { checks: [{ met: true }] }), /逐条/);
  await assert.rejects(deliver(f, o, { checks: [{ met: true }, { met: false }] }), /原因/);
  o = await deliver(f, o, { checks: [{ met: true }, { met: false, note: '仪器没有校准证书' }] });
  assert.equal(o.delivery.checks[1].note, '仪器没有校准证书');
  await assert.rejects(act(f, buyer, o, { action: 'rework', note: '补校准', failed: [5] }), /没达标/);
  for (let i = 0; i < MAX_REWORKS; i++) { o = await act(f, buyer, o, { action: 'rework', note: '补校准记录', failed: [1] }); o = await deliver(f, o); }
  assert.deepEqual(o.history.find(h => h.action === 'rework').failed, [1]);
  await assert.rejects(act(f, buyer, o, { action: 'rework', note: '再改', failed: [0] }), /返工 3 次/);
  o = await act(f, buyer, o, { action: 'complete' }); // 验收备注可以不写
  assert.equal(o.status, 'completed');
});

test('期限：不接单自动取消退款；逾期买方可取消；逾期太久自动取消；交付后不验收自动验收放款', async t => {
  const f = await setup(t);
  const a = await order(f);
  let r = await f.market.escrowDue(Date.now() + 3 * DAY + 1000);
  assert.deepEqual(r.due.map(d => [d.id, d.outcome]), [[a.id, 'refund']]);
  await f.market.markEscrowSettled(a.id);

  let b = await order(f); b = await act(f, seller, b, { action: 'accept' });
  await assert.rejects(act(f, buyer, b, { action: 'cancel', note: '不想要了' }), /未逾期/);
  // 交期 2 天：拨到逾期之后，买方可以取消拿回钱
  const stored = await f.market.tx(s => { const o = s.orders.find(o => o.id === b.id); o.dueAt = Date.now() - 1000; return o.revision; }, true);
  b = await f.market.action(buyer, b.id, { revision: stored, action: 'cancel', note: '逾期未交付' });
  assert.equal(b.status, 'cancelled');

  let c = await order(f); c = await act(f, seller, c, { action: 'accept' });
  r = await f.market.escrowDue(Date.now() + 2 * DAY + 7 * DAY + 5000);
  assert.ok(r.due.some(d => d.id === c.id && d.outcome === 'refund'));

  let d = await order(f); d = await act(f, seller, d, { action: 'accept' }); d = await deliver(f, d);
  assert.ok(d.deadlines.autoCompleteAt > Date.now());
  r = await f.market.escrowDue(Date.now() + 7 * DAY + 5000);
  assert.ok(r.due.some(x => x.id === d.id && x.outcome === 'release'));
  const after = (await f.market.view(buyer)).orders.find(o => o.id === d.id);
  assert.equal(after.history.at(-1).by, 'system');
});

test('履约记录：只从订单事实算；少于 3 单是新服务方；只有需求发布者能看到方案背后的记录', async t => {
  const f = await setup(t);
  assert.equal((await f.market.view(stranger)).services[0].record.newcomer, true);
  // 3 单一次通过 + 1 单返工后通过 + 1 单逾期被取消
  for (let i = 0; i < 3; i++) { let o = await order(f); o = await act(f, seller, o, { action: 'accept' }); o = await deliver(f, o); await act(f, buyer, o, { action: 'complete' }); }
  let o = await order(f); o = await act(f, seller, o, { action: 'accept' }); o = await deliver(f, o); o = await act(f, buyer, o, { action: 'rework', note: '缺校准', failed: [1] }); o = await deliver(f, o); await act(f, buyer, o, { action: 'complete' });
  let late = await order(f); late = await act(f, seller, late, { action: 'accept' });
  await f.market.escrowDue(Date.now() + 10 * DAY);
  const rec = (await f.market.view(stranger)).services[0].record;
  assert.equal(rec.newcomer, false); assert.equal(rec.completed, 4); assert.equal(rec.settled, 5);
  assert.equal(rec.firstPassRate, 75); assert.equal(rec.defaultRate, 20); assert.equal(rec.onTimeRate, 80); assert.equal(rec.acceptRate, 100); assert.equal(rec.walletDeals, 4);
  const mine = (await f.market.view(buyer)).myRecord.asBuyer;
  assert.equal(mine.reworkRate, 25); assert.equal(mine.silentRate, 0);
  const sellerOrder = (await f.market.view(seller)).orders[0];
  assert.ok('silentRate' in sellerOrder.counterpartyRecord, '服务方看到的是买方记录');
  // 方案里的记录：发布者看得到，别人看不到
  const d = await f.market.publishDemand(buyer, { requestId: randomUUID(), title: '再采一次', requirements: '同上', criteria: ['60 条读数 CSV'], budgetCents: 2000, deadline: Date.now() + DAY, confirmed: true });
  await f.market.respondDemand(seller, d.id, { providerName: '测试实验室', proposal: '照旧', priceCents: 1000, deliveryDays: 1, confirmed: true });
  assert.equal((await f.market.view(buyer)).demands.find(x => x.id === d.id).bids[0].record.completed, 4);
  assert.equal((await f.market.view(seller)).demands.find(x => x.id === d.id).bids[0].record, undefined);
});

test('统计防刷：0 元单、没发出的草稿不计入', () => {
  const base = { buyer: 'b', seller: 's', quote: { deliveryDays: 1 }, settlement: { method: 'external' } };
  const free = { ...base, sharedAt: 1, totalCents: 0, status: 'completed', history: [{ action: 'accept', at: 1 }, { action: 'deliver', at: 2 }, { action: 'complete', by: 'buyer', at: 3 }] };
  const draft = { ...base, totalCents: 500, status: 'cancelled', history: [{ action: 'propose', at: 1 }, { action: 'cancel', by: 'buyer', at: 2 }] };
  assert.equal(sellerRecord([free, draft], 's').settled, 0);
  assert.equal(buyerRecord([free, draft], 'b').deliveredCount, 0);
});
