import { collectDigest, digestDue, digestStillCurrent, fallbackDigest, parseDigest, digestSections, addDigest, buildDigestMessages, DIGEST_KEEP } from '../services/digest';
import { addFact, createInquiry, reviewFact } from '../services/inquiry';
import { digestAsk } from '../services/agentFeed';
import { NodeStatus, type Project } from '../types';

let pass = 0, fail = 0;
const ok = (c: unknown, m: string) => { if (c) pass++; else { fail++; console.error('✗', m); } };
const DAY = 86400_000, T0 = Date.UTC(2026, 9, 1);
const node = (id: string, title: string, status: NodeStatus, at: number, notes = '') => ({ id, title, status, confidence: 0.7, dependencies: [], notes, chatHistory: [], agentResults: [], noteType: 'direction', noteUpdatedAt: at }) as any;
const p = {
  id: 'p', name: '无人机', metaProblem: '复刻一台能飞的小无人机', createdAt: T0,
  nodes: [
    { ...node('o2', '总览', NodeStatus.SOLVED, T0 + 2 * DAY), noteType: 'overview' },
    node('a', '梳理法规', NodeStatus.SOLVED, T0 + 2 * DAY, '## 现状\n微型无人机 **250g** 以下不用登记'),
    node('b', '找拆机样本', NodeStatus.VALIDATING, T0 + 3 * DAY),
    node('c', '电池方案', NodeStatus.CONTRADICTED, T0 + 3 * DAY),
    node('d', '老的', NodeStatus.SOLVED, T0 - DAY),
    node('e', '没做', NodeStatus.UNEXPLORED, T0 + 3 * DAY),
  ],
  keyInfo: [{ id: 'k', topic: 'goal', question: '目标是复刻还是判断品类？', answer: '先判断品类值不值得做', status: 'answered', source: 'brief', at: T0, answeredAt: T0 + DAY }],
  decisions: [{ id: 'x', nodeId: 'c', nodeTitle: '电池方案', question: '电池换不换？', options: [{ label: '换成 2S', chosen: true }, { label: '不换', chosen: false }], trigger: 'manual', snapshot: [], createdAt: T0 + 3 * DAY }],
  route: { anchors: [{ id: 'r', title: '续航 15 分钟', status: 'failed', result: { verdict: 'fail', summary: '实测只有 9 分钟', origin: 'human', at: T0 + 3 * DAY } }] },
  inquiries: { root: { facts: [{ id: 'f', claim: '供应商报价 380 元', source: '服务广场交付', origin: 'ai', createdAt: T0 + 2 * DAY }] } },
  autolog: [{ at: T0 + 2 * DAY, kind: 'did', text: '🤝 AI 项目经理为「找拆机样本」下单了「拆机服务」' }, { at: T0 + 2 * DAY, kind: 'think', text: '先判断品类' }],
} as unknown as Project;

const f = collectDigest(p, T0);
ok(f.tasks.map(t => t.title).join() === '找拆机样本,电池方案,梳理法规', '只收这段时间推进过的事，不收总览 / 没做的 / 以前的');
ok(!f.tasks.some(t => t.title === '老的' || t.title === '没做'), '不收以前的和没做的');
ok(f.tasks.find(t => t.title === '梳理法规')?.gist.includes('250g') && !f.tasks.find(t => t.title === '梳理法规')!.gist.includes('#'), '摘要去掉 Markdown');
ok(f.loops.length === 1 && f.loops[0].includes('续航 15 分钟') && f.loops[0].includes('未通过') && !f.loops[0].includes('改了路线'), '路标未通过，不假设已经改线');
ok(!f.verified.length && !f.loops.some(l => /电池方案|下单|报价/.test(l)), '节点状态、下单和来源文字不能证明结果');
ok(f.growth.some(g => g.includes('判断品类')) && f.growth.some(g => g.includes('换成 2S')), '成长：你想清楚的事、你做的决定');

ok(!digestDue({ ...p, digests: [{ at: T0 + 3 * DAY } as any] }, T0 + 3 * DAY + 3600_000), '刚播报过不播');
ok(digestDue(p, T0 + 4 * DAY), '离上次够久、有进展 → 播');
ok(!digestDue({ ...p, nodes: [], keyInfo: [], decisions: [], route: undefined, inquiries: {}, autolog: [] } as any, T0 + 9 * DAY), '没进展不播');

const fb = fallbackDigest(f, T0, T0 + 4 * DAY);
ok(fb.headline.includes('实测只有 9 分钟') && fb.tasks.length === 3 && fb.loops.length === 1, '按记录直接播报');
const pd = parseDigest(JSON.stringify({ headline: '闭了 99 个环', tasks: ['验收成功'], insights: ['已赚到钱'], loops: ['已交付'], verified: ['已核验到账'], growth: ['同意付款'], next: ['找 2S 电池报价'] }), fb);
ok(pd?.next[0] === '找 2S 电池报价' && JSON.stringify({ ...pd, next: [] }) === JSON.stringify(fb), '模型只补建议，不能写标题、任务、事实或验证结果');
ok(parseDigest('{}', fb) === null && parseDigest('不是 JSON', fb) === null && parseDigest('{"loops":["已经交付"]}', fb) === null, '坏响应或仅有虚构结果回退');
ok(digestSections(pd!).map(s => s.label).join('|') === '路标验证结果|任务进展|笔记摘要|补充信息与决定|下一步建议', '结果与任务分栏');
ok(digestSections({ ...pd!, loops: [], growth: [] }).length === 3, '没有的栏不显示');
ok(digestSections({ ...fb, verified: undefined })[0].label === '历史播报记录', '旧数据不作为新验证结果展示');
const card = digestAsk(pd!, digestSections(pd!));
ok(card.ask?.type === 'digest' && card.text.includes('最近 4 天') && card.ask.options[0].id === 'ok', '播报卡');
ok(buildDigestMessages(p, f, T0)[1].content.includes('续航 15 分钟'), '提示词带上闭环');
const empty: Project = { ...p, nodes: [], keyInfo: [], decisions: [], route: undefined, inquiries: {}, autolog: [] };
for (const pair of [
  ['没去服务广场下单', '想下单但授权失败'],
  ['发布了需求，等人接单', '下单，等待交付'],
  ['接的单没有交付', '收入尚未到账'],
]) {
  const sample: Project = { ...empty, autolog: pair.map((text, i) => ({ at: T0 + DAY + i, kind: i ? 'stuck' : 'did', text })) };
  const facts = collectDigest(sample, T0);
  const base = fallbackDigest(facts, T0);
  ok(!digestDue(sample, T0 + 3 * DAY) && !base.loops.length && base.headline === '这段时间没有新进展', '交易日志不能触发成果播报');
  ok(!buildDigestMessages(sample, facts, T0)[1].content.includes(pair[0]), '不把下单日志作为结果交给模型');
}
const anchor = p.route!.anchors[0];
const probeResult = { ...anchor.result!, verdict: 'pass' as const, origin: 'probe' as const, summary: '实测 18 分钟' };
const passed = { ...anchor, status: 'passed' as const, result: probeResult };
const cases = [
  passed, passed,
  { ...passed, result: { ...probeResult, at: T0, summary: '上次的结果' } },
  { ...passed, result: { ...probeResult, summary: '（手机端未填写说明）' } },
  { ...passed, result: { ...probeResult, summary: '  ' } },
  { ...passed, result: { ...probeResult, verdict: 'unclear' } },
  { ...passed, status: 'failed' },
  { ...passed, status: 'waiting' },
  { ...passed, status: 'skipped' },
];
const anchored = collectDigest({ ...empty, route: { ...p.route!, anchors: cases as any } }, T0);
ok(anchored.loops.length === 1 && anchored.loops[0].includes('探针记录'), '有明确结果的探针只计一次');
for (const stale of cases.slice(2)) {
  ok(!collectDigest({ ...empty, route: { ...p.route!, anchors: [stale as any] } }, T0).loops.length, '忽略过期、空摘要、不确定、状态不匹配和跳过的路标');
}
const w = addFact(createInquiry('root', '验证报价'), { claim: '报价 380 元', source: '服务广场交付', scope: '样品一件', excerpt: '单价 380' });
const collect = (workspace: typeof w, since = T0) => collectDigest({ ...empty, inquiries: { root: workspace } }, since);
w.facts[0].createdAt = T0 - DAY;
const verified = reviewFact(w, w.facts[0].id, 'confirmed', '核对原始报价');
const accepted = collect(verified);
const original = { ...empty, inquiries: { root: verified } };
ok(digestStillCurrent(original, original, accepted, T0), '记录有效时允许补充建议');
ok(!digestStillCurrent(original, { ...original, worktree: { activeBranchId: 'new' } as any }, accepted, T0), '切换分支时丢弃旧播报');
ok(!digestStillCurrent(original, { ...original, digests: [fb] }, accepted, T0), '新播报同步过来后丢弃旧稿');
ok(!collect(w).verified.length, '人工录入的待核实候选不进入已核验栏目');
ok(accepted.verified[0]?.includes('380') && accepted.verified[0].includes('样品一件') && !accepted.loops.length, '旧事实本期确认，保留适用范围，单列不计闭环');
ok(!collect(verified, verified.facts[0].reviews.at(-1)!.at).verified.length, '按人工确认时间避免重播');
for (const status of ['disputed', 'rejected'] as const) {
  const withdrawn = reviewFact(verified, w.facts[0].id, status, '原报价有误');
  ok(!collect(withdrawn).verified.length, '争议或驳回不能沿用旧确认');
  ok(!digestStillCurrent(original, { ...original, inquiries: { root: withdrawn } }, accepted, T0), '等待建议期间撤销依据，丢弃过期播报');
}
for (const patch of [{ source: '来源已改' }, { scope: '' }, { excerpt: '' }, { reviews: [] }]) {
  ok(!collect({ ...verified, facts: [{ ...verified.facts[0], ...patch }] }).verified.length, '证据缺失或与确认快照不符时不播');
}
ok(!buildDigestMessages(empty, accepted, T0)[1].content.includes('样品一件'), '核验记录的新增字段只用于本地展示');
let list: any[] = [];
for (let i = 0; i < DIGEST_KEEP + 3; i++) list = addDigest(list, { ...fb, id: String(i) });
ok(list.length === DIGEST_KEEP && list[0].id === String(DIGEST_KEEP + 2), '最多留 20 份，新的在前');

console.log(`digest: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
