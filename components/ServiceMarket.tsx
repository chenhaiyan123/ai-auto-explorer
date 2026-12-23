import React, { useEffect, useRef, useState } from 'react';
import { type HelpSeek, matchServices, demandDraftFromSeek } from '../services/factHelp';
import type { Project } from '../types';
import { useLanguage } from '../services/language';
import { marketRequest, money, orderLabel, serviceCategories, serviceRank, availabilityLabel, criteriaOfOrder, ACCEPTANCE_RULE, type MarketRequest, type MarketState, type ServiceListing, type ServiceOrder, type ServiceContext, type DeliveryCheck, type BuyerRecord } from '../services/serviceMarket';
import { CriteriaEditor, CriteriaList, DeadlineLine, SellerRecordLine, BuyerRecordLine, isSellerRecord } from './MarketTerms';
import { WAKE_API } from '../services/wakeClient';
import ServiceDemands from './ServiceDemands';
import ServiceCapabilities, { type ServiceTemplate } from './ServiceCapabilities';
import { filterPhysical, physicalTitle, suggestPhysical, type PhysicalService } from '../services/physicalServices';
import { PhysicalDetail, PhysicalDirectory } from './PhysicalServices';
import './service-market.css';
import { useAIWallet } from './WalletTopup';
import { platformRequest, type PlatformCatalog } from '../services/realityActions';

/** 交易进度：下单 → 对方接单 → 交付 → 验收 → 完成 */
const STEPS = ['下单', '对方接单', '交付', '验收付款'];
const stepOf = (status: string) => ({ proposed: 0, requested: 0, accepted: 1, delivered: 2, completed: 4 } as Record<string, number>)[status] ?? -1;
/** 这一单现在等不等我处理 */
export const needsMe = (o: ServiceOrder) => (o.side === 'buyer' ? ['proposed', 'delivered'] : ['requested', 'accepted']).includes(o.status);
const PERM_LABEL: Record<string, string> = { physical_query: '能查询第三方实体服务', order_commit: '能替你下单', demand_publish: '能发求助', demand_respond: '能接单', order_execute: '能交付', service_publish: '能挂服务' };
const yuan = (cents: number) => `¥${(cents / 100).toFixed(2)}`;

const empty: MarketState = { services: [], orders: [], tokens: [], settlement: 'external', deviceControl: false };
const Field = ({ label, value, onChange, multiline = false, required = true, maxLength = 1500, type = 'text' }: { label: string; value: string; onChange: (s: string) => void; multiline?: boolean; required?: boolean; maxLength?: number; type?: string }) => <label className="sm-field"><span>{label}</span>{multiline ? <textarea required={required} maxLength={maxLength} value={value} onChange={e => onChange(e.target.value)} rows={3} /> : <input required={required} type={type} maxLength={maxLength} value={value} onChange={e => onChange(e.target.value)} />}</label>;

function ListingForm({ listing, template, save, cancel, busy }: { listing?: ServiceListing; template?: ServiceTemplate; save: (body: object) => void; cancel: () => void; busy: boolean }) {
  const { t } = useLanguage();
  const [form, setForm] = useState({ title: listing?.title || template?.title || '', providerName: listing?.providerName || '', category: listing?.category || template?.category || 'printing', description: listing?.description || template?.description || '', inputs: listing?.inputs || template?.inputs || '', deliverables: listing?.deliverables || template?.deliverables || '', limits: listing?.limits || template?.limits || '', location: listing?.location || '', contact: listing?.contact || '', unit: listing?.unit || template?.unit || '', price: listing ? (listing.priceCents / 100).toFixed(2) : '', days: String(listing?.deliveryDays || 3), availability: listing?.availability || 'by_appointment', automation: listing?.automation || 'human' });
  const [confirmed, setConfirmed] = useState(false), [error, setError] = useState('');
  const field = (k: keyof typeof form, label: string, maxLength: number, multiline = false) => <Field label={label} value={form[k]} onChange={value => setForm(f => ({ ...f, [k]: value }))} maxLength={maxLength} multiline={multiline} />;
  return <form className="sm-form" onSubmit={e => {
    e.preventDefault();
    if (!/^\d+(\.\d{1,2})?$/.test(form.price) || Number(form.price) > 100000 || !/^\d+$/.test(form.days) || Number(form.days) < 1 || Number(form.days) > 365) { setError(t('请填写有效价格（最多两位小数）和 1–365 天交付时间。', 'Enter a valid price (up to two decimal places) and 1–365 delivery days.')); return; }
    save({ ...form, id: listing?.id, revision: listing?.revision || 0, priceCents: Math.round(Number(form.price) * 100), deliveryDays: Number(form.days), published: true, confirmed });
  }}>
    <h3>{listing ? t('编辑服务', 'Edit service') : t('发布你能交付的服务', 'Offer a service you can deliver')}</h3>
    <p className="sm-muted">{t('描述能力、输入和交付物即可。首版由你确认接单并执行，无需上传设备密码或开放远程控制。', 'Describe capabilities, required inputs and deliverables. You accept and execute each order; no device passwords or remote access are needed.')}</p>
    {template && <p className="sm-notice">{t('已带入示例内容，请按你的真实设备和服务能力修改，补全报价、交期和联系方式后再发布。', 'Example content is prefilled. Adapt it to your actual capabilities and complete the price, delivery time and contact before publishing.')}</p>}
    <div className="sm-two">{field('title', t('服务名称', 'Service title'), 100)}{field('providerName', t('公开服务方名称', 'Public provider name'), 80)}</div>
    <div className="sm-two"><label className="sm-field"><span>{t('服务类别', 'Category')}</span><select value={form.category} onChange={e => setForm(f => ({ ...f, category: e.target.value }))}>{serviceCategories().map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>{field('location', t('服务范围（线上 / 城市）', 'Service area (online / city)'), 120)}</div>
    <div className="sm-two"><label className="sm-field">{t('执行方式（真实能力自报）', 'Execution mode (self-reported)')}<select value={form.automation} onChange={e => setForm(f => ({ ...f, automation: e.target.value as NonNullable<ServiceListing['automation']> }))}><option value="automatic">{t('自动化服务', 'Automated service')}</option><option value="assisted">{t('人机协作', 'Human-assisted')}</option><option value="human">{t('人工执行', 'Human-operated')}</option></select></label><label className="sm-field">{t('可受理时间（不代表平台监测在线）', 'Intake hours (not monitored uptime)')}<select value={form.availability} onChange={e => setForm(f => ({ ...f, availability: e.target.value as NonNullable<ServiceListing['availability']> }))}><option value="always">{t('24 小时受理', '24/7 intake')}</option><option value="scheduled">{t('固定时段，请在简介说明', 'Scheduled — specify in description')}</option><option value="by_appointment">{t('需预约', 'By appointment')}</option></select></label></div>
    {field('description', t('服务简介', 'Description'), 2500, true)}
    <div className="sm-two">{field('inputs', t('客户需要提供什么', 'Required customer inputs'), 1500, true)}{field('deliverables', t('你将交付什么', 'Deliverables'), 1500, true)}</div>
    {field('limits', t('能力边界 / 不包含的内容', 'Limitations / exclusions'), 1500, true)}
    <div className="sm-three">{field('price', t('人民币单价（元）', 'Unit price (CNY)'), 12)}{field('unit', t('计价单位（如 次 / 件）', 'Unit (e.g. run / item)'), 30)}{field('days', t('预计交付天数', 'Delivery days'), 3)}</div>
    {field('contact', t('接单联系方式（仅确认订单后分享）', 'Contact (shared only after order confirmation)'), 300)}
    <label className="sm-check"><input required type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />{t('我有权提供此服务，公开介绍和报价准确；买方可用 AI 钱包担保付款（验收后到我的钱包，只能在平台内使用），或双方自行结算。', 'I am authorized to offer this service and the listing and price are accurate. Payment is arranged directly between the parties.')}</label>
    {error && <p role="alert" className="sm-error">{error}</p>}
    <div className="sm-actions"><button className="sm-primary" disabled={busy || !confirmed} type="submit">{t('保存并上架', 'Save & publish')}</button><button type="button" onClick={cancel}>{t('取消', 'Cancel')}</button></div>
  </form>;
}
function ProjectChoice({ projects, value, setValue }: { projects: Project[]; value: string; setValue: (id: string) => void }) {
  const { t } = useLanguage();
  return <label className="sm-field"><span>{t('关联项目（使用当前探索分支）', 'Linked project (current branch)')}</span><select value={value} onChange={e => setValue(e.target.value)}><option value="">{t('独立订单，不关联项目', 'Standalone order')}</option>{projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>;
}
const projectContext = (projects: Project[], id: string): ServiceContext | null => { const p = projects.find(p => p.id === id); return p ? { projectId: p.id, branchId: p.worktree?.activeBranchId || 'main', scopeId: 'root' } : null; };
function RequestForm({ service, projects, currentProjectId, save, cancel, busy }: { service: ServiceListing; projects: Project[]; currentProjectId?: string | null; save: (body: object) => void; cancel: () => void; busy: boolean }) {
  const { t } = useLanguage(); const [requirements, setRequirements] = useState(''), [criteria, setCriteria] = useState<string[]>(['']), [quantity, setQuantity] = useState(1), [projectId, setProjectId] = useState(currentProjectId || '');
  const [requestId] = useState(() => crypto.randomUUID());
  return <form className="sm-form" onSubmit={e => { e.preventDefault(); save({ requestId, serviceId: service.id, revision: service.revision, quantity, requirements, criteria: criteria.map(c => c.trim()).filter(Boolean), context: projectContext(projects, projectId) }); }}>
    <h3>{t('申请服务', 'Request service')} · {service.title}</h3>
    <p>{money(service.priceCents)} / {service.unit} · {service.deliveryDays} {t('天内交付', 'day delivery')}</p>
    <SellerRecordLine r={service.record} />
    <ProjectChoice projects={projects} value={projectId} setValue={setProjectId} />
    <Field label={t('本次需要完成什么（确认后服务方可见）', 'Task requirements (shared after confirmation)')} value={requirements} onChange={setRequirements} multiline maxLength={5000} />
    <CriteriaEditor value={criteria} onChange={setCriteria} placeholder={service.deliverables.slice(0, 80)} />
    <label className="sm-field"><span>{t('数量', 'Quantity')}</span><input type="number" min="1" max="100" step="1" required value={quantity} onChange={e => setQuantity(Number(e.target.value))} /></label>
    <p className="sm-price">{t('报价总额', 'Quoted total')} {money(service.priceCents * quantity)}</p>
    <p className="sm-muted">{t('下一步核对并确认，服务方即可在订单中看到需求。此处不付款。', 'Review and confirm the request before sharing it with the provider. No payment is made here.')}</p>
    <div className="sm-actions"><button className="sm-primary" disabled={busy}>{t('生成待确认订单', 'Create request for review')}</button><button type="button" onClick={cancel}>{t('取消', 'Cancel')}</button></div>
  </form>;
}
export function OrderCard({ order: o, act, busy, projects, onProject }: { order: ServiceOrder; act: (id: string, body: object) => void; busy: boolean; projects: Project[]; onProject?: (c: ServiceContext) => void }) {
  const { t } = useLanguage(); const [contact, setContact] = useState(''), [note, setNote] = useState(''), [summary, setSummary] = useState(''), [source, setSource] = useState(''), [limitation, setLimitation] = useState(''), [confirmed, setConfirmed] = useState(false);
  const buyer = o.side === 'buyer';
  const wallet = o.settlement.method === 'wallet';
  const criteria = criteriaOfOrder(o);
  const [checks, setChecks] = useState<DeliveryCheck[]>(() => criteria.map(() => ({ met: true })));
  const [failed, setFailed] = useState<number[]>([]);
  const lastRework = [...o.history].reverse().find(h => h.action === 'rework');
  const reworksLeft = (o.maxReworks ?? 3) - (o.reworks ?? 0);
  const overdueCancel = buyer && wallet && o.status === 'accepted' && !!o.deadlines?.overdue;
  const [payWallet, setPayWallet] = useState(true);
  const action = (action: string, extra = {}) => act(o.id, { revision: o.revision, action, ...extra });
  const step = stepOf(o.status);
  return <article className="sm-order">
    <div className="sm-between"><h3>{o.quote.title}</h3><span className="sm-status">{orderLabel(o.status)}</span></div>
    {step >= 0 && <ol className="sm-steps" aria-label={t('交易进度', 'Progress')}>{STEPS.map((x, i) => <li key={x} data-done={i < step || step === 4} data-now={i === step}>{x}</li>)}</ol>}
    <DeadlineLine status={o.status} d={o.deadlines} side={o.side} />
    {needsMe(o) && <p className="sm-todo">👉 {o.side === 'buyer' ? (o.status === 'proposed' ? t('等你确认下单', 'Confirm this order') : t('对方已交付，等你验收', 'Review the delivery')) : (o.status === 'requested' ? t('有人下单了，等你接单', 'Accept this order') : t('等你交付', 'Deliver this order'))}</p>}
    <p className="sm-muted">{buyer ? t('我购买的服务', 'My purchase request') : t('我收到的订单', 'Incoming order')} · {o.quote.providerName} · {t('申请者', 'Requested by')} {o.requestedBy === 'user' ? t('用户', 'User') : o.requestedBy}</p>
    {isSellerRecord(o.counterpartyRecord) ? <SellerRecordLine r={o.counterpartyRecord} /> : <BuyerRecordLine r={o.counterpartyRecord as BuyerRecord | undefined} />}
    <p className="sm-price">{money(o.totalCents)} <small>{o.quantity} × {money(o.quote.priceCents)} / {o.quote.unit}</small></p>
    {wallet ? <p className="sm-muted">💳 {t('AI 钱包担保付款', 'Paid from AI wallet (escrow)')} · {o.settlement.escrowSettled ? (o.status === 'completed' ? t('已放款给服务方', 'Released to provider') : t('已退回买方钱包', 'Refunded to buyer')) : t('平台暂存，买方验收后自动付给服务方（交付后 7 天未验收自动完成）', 'Held by the platform; released to the provider after acceptance (auto-completes 7 days after delivery)')}</p>
    : <p className="sm-muted">{t('双方自行结算，平台未收款。', 'Direct settlement; the platform has not collected payment.')}{o.settlement.buyerReportedPaid && t(' 买方已声明付款。', ' Buyer reported payment.')}{o.settlement.sellerReportedReceived && t(' 服务方已声明收款。', ' Provider reported receipt.')}</p>}
    <dl><dt>{t('需求', 'Requirements')}</dt><dd>{o.requirements}</dd><dt>{t('验收标准', 'Acceptance criteria')}</dt><dd><CriteriaList criteria={criteria} checks={o.status === 'delivered' || o.status === 'completed' ? o.delivery?.checks : undefined} failed={o.status === 'accepted' ? lastRework?.failed : undefined} /></dd></dl>
    {buyer && o.context && <button type="button" className="sm-link" onClick={() => onProject?.(o.context!)} disabled={!onProject}>{t('关联项目', 'Project')} · {projects.find(p => p.id === o.context?.projectId)?.name || t('已归档项目', 'Archived project')} ↗</button>}
    {(o.buyerContact || o.sellerContact) && <p className="sm-muted">{t('对方联系方式', 'Counterparty contact')}：{buyer ? o.sellerContact : o.buyerContact}</p>}
    <details><summary>{t('报价与交付范围', 'Quote & scope')}</summary><p>{o.quote.description}</p><p>{t('交付物', 'Deliverables')}：{o.quote.deliverables}</p><p>{t('边界', 'Limitations')}：{o.quote.limits}</p><p>{o.quote.deliveryDays} {t('天内交付（接单后起算）', 'days from acceptance')}</p></details>
    {o.delivery && <div className="sm-receipt"><strong>{t('交付材料 · 研究结论仍需核验', 'Delivered material · findings still need verification')}</strong><p style={{ whiteSpace: 'pre-wrap' }}>{o.delivery.summary}</p>{o.delivery.source ? <a href={o.delivery.source} target="_blank" rel="noopener noreferrer">{t('查看交付依据', 'Open delivery evidence')} ↗</a> : <p className="sm-muted">{t('交付内容就是上面的文字（无外部链接）', 'The delivery is the text above (no external link)')}</p>}<p className="sm-muted">{o.delivery.limitation}</p>{buyer && o.context && <p className="sm-muted">{o.eventSynced ? t('已送入该分支的研究线索箱；暂停的项目不会自动启动。', 'Added to this branch’s research inbox; paused research stays paused.') : t('等待同步到研究线索箱；请确保关联分支已接入云端。', 'Waiting for the linked branch’s cloud research inbox.')}</p>}</div>}
    {buyer && o.status === 'proposed' && <form className="sm-inline" onSubmit={e => { e.preventDefault(); action('confirm', { confirmed, contact, ...(payWallet ? { pay: 'wallet' } : {}) }); }}><label className="sm-check"><input type="checkbox" checked={payWallet} onChange={e => setPayWallet(e.target.checked)} />{t(`用 AI 钱包担保付款 ${money(o.totalCents)}（先由平台暂存，验收后才付给对方；取消或被拒全额退回）`, `Pay ${money(o.totalCents)} from AI wallet (held until you accept; refunded if cancelled or declined)`)}</label><Field label={t('我的联系方式', 'My contact')} value={contact} onChange={setContact} maxLength={300} /><label className="sm-check"><input type="checkbox" required checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />{payWallet ? t('确认以上报价、需求及联系方式可发给服务方，并从 AI 钱包冻结这笔钱。', 'Confirm, share with the provider, and hold this amount from the AI wallet.') : t('确认以上报价、需求及联系方式可发给服务方。此操作不扣款。', 'Confirm the quote and share these requirements and contact with the provider. No charge.')}</label><button className="sm-primary" disabled={busy || !confirmed}>{t('确认并发给服务方', 'Confirm & send request')}</button></form>}
    {!buyer && o.status === 'requested' && <button className="sm-primary" disabled={busy} onClick={() => action('accept')}>{t('接受订单', 'Accept order')}</button>}
    {!buyer && o.status === 'accepted' && <form className="sm-inline" onSubmit={e => { e.preventDefault(); action('deliver', { summary, source, limitation, checks }); }}><Field label={t('实际执行与结果', 'Execution & results')} value={summary} onChange={setSummary} multiline maxLength={5000} /><Field label={t('交付文件或记录的 HTTPS 链接', 'HTTPS link to deliverables / records')} value={source} onChange={setSource} maxLength={1200} type="url" /><Field label={t('局限、失败情况及未完成事项', 'Limitations, failures & unfinished work')} value={limitation} onChange={setLimitation} multiline maxLength={1200} />
      <fieldset className="sm-checks"><legend>{t('逐条自查验收标准（如实填写，买方会对照检查）', 'Check each criterion honestly (the buyer will compare)')}</legend>{criteria.map((c, i) => <div key={i} className="sm-check-row"><p>{i + 1}. {c}</p><label className="sm-check"><input type="radio" name={`chk-${o.id}-${i}`} checked={checks[i]?.met !== false} onChange={() => setChecks(cs => cs.map((x, j) => j === i ? { met: true, note: x.note } : x))} />{t('做到了', 'Met')}</label> <label className="sm-check"><input type="radio" name={`chk-${o.id}-${i}`} checked={checks[i]?.met === false} onChange={() => setChecks(cs => cs.map((x, j) => j === i ? { met: false, note: x.note } : x))} />{t('没做到', 'Not met')}</label>{checks[i]?.met === false && <input type="text" required maxLength={300} placeholder={t('没做到的原因', 'Why not')} value={checks[i]?.note || ''} onChange={e => setChecks(cs => cs.map((x, j) => j === i ? { ...x, note: e.target.value } : x))} />}</div>)}</fieldset>
      <button className="sm-primary" disabled={busy}>{t('提交交付材料', 'Submit delivery')}</button></form>}
    {!['completed', 'cancelled', 'rejected'].includes(o.status) && <details className="sm-inline"><summary>{buyer && o.status === 'delivered' ? t('验收或提出修改', 'Accept or request changes') : t('备注与订单操作', 'Notes & order actions')}</summary>{buyer && o.status === 'delivered' && <><p className="sm-muted">{ACCEPTANCE_RULE()}</p><fieldset className="sm-checks"><legend>{t('要求返工的话：勾出没达标的那几条', 'For a revision: tick the criteria that were not met')}</legend>{criteria.map((c, i) => <label key={i} className="sm-check"><input type="checkbox" checked={failed.includes(i)} onChange={e => setFailed(f => e.target.checked ? [...f, i].sort((a, b) => a - b) : f.filter(x => x !== i))} />{i + 1}. {c}</label>)}<p className="sm-muted">{reworksLeft > 0 ? t(`还能要求返工 ${reworksLeft} 次`, `${reworksLeft} revision(s) left`) : t('返工次数已用完：请验收，有争议联系平台', 'No revisions left: accept, or contact the platform about a dispute')}</p></fieldset></>}
      <Field label={buyer && o.status === 'delivered' ? t('验收备注 / 返工要求（返工必填）', 'Note / revision request (required for revision)') : t('取消原因 / 备注', 'Cancellation reason / note')} value={note} onChange={setNote} multiline required={false} maxLength={1200} /><div className="sm-actions">{buyer && o.status === 'delivered' && <><button disabled={busy} className="sm-primary" onClick={() => action('complete', note.trim() ? { note } : {})}>{t('确认验收', 'Accept delivery')}</button><button disabled={busy || !note.trim() || !failed.length || reworksLeft <= 0} onClick={() => action('rework', { note, failed })}>{t('要求返工', 'Request revision')}</button></>}{!buyer && o.status === 'requested' && <button disabled={busy || !note.trim()} onClick={() => action('reject', { note })}>{t('拒绝接单', 'Decline')}</button>}<button disabled={busy || !note.trim()} onClick={() => action('cancel', { note })}>{t('取消订单', 'Cancel order')}</button></div><p className="sm-muted">{wallet ? (overdueCancel ? t('服务方已逾期未交付：你现在可以取消，担保款全额退回。', 'The provider is overdue: you may cancel now for a full refund.') : t('钱包担保订单：服务方接单后、交期之内买方不能单方面取消；逾期未交付可以取消退款；服务方取消或拒单会全额退回买方钱包。', 'Wallet escrow: buyers cannot cancel after acceptance unless the provider is overdue; provider cancellation refunds the buyer in full.')) : t('取消订单不会自动退款，双方需另行处理已付费用。', 'Cancellation does not issue a refund. Resolve any prior payment directly.')}</p></details>}
    {!wallet && ['accepted', 'delivered', 'completed'].includes(o.status) && <details><summary>{t('记录双方结算状态', 'Record direct settlement')}</summary><p className="sm-muted">{t('仅记录你的声明，不是平台核验的支付凭证，也不会转账。', 'This records your statement, not a platform-verified payment, and does not transfer funds.')}</p>{buyer ? <button disabled={busy || o.settlement.buyerReportedPaid} onClick={() => action('report_paid')}>{t('我已自行付款', 'I paid directly')}</button> : <button disabled={busy || o.settlement.sellerReportedReceived} onClick={() => action('confirm_received')}>{t('我已自行收到款项', 'I received payment directly')}</button>}</details>}
    <details><summary>{t('订单记录', 'Order history')}</summary><ul>{o.history.map((h, i) => <li key={i}>{new Date(h.at).toLocaleString()} · {h.action} {h.note && `— ${h.note}`}</li>)}</ul><small>{o.id}</small></details>
  </article>;
}

/** 我的交易：先把等我处理的放最上面，再分「我买的 / 我卖的」 */
function Deals({ orders, busy, loading, refresh, projects, onProject, act, goBrowse, myRecord }: { myRecord?: MarketState['myRecord']; orders: ServiceOrder[]; busy: boolean; loading: boolean; refresh: () => void; projects: Project[]; onProject?: (c: ServiceContext) => void; act: (id: string, body: object) => void; goBrowse: () => void }) {
  const { t } = useLanguage();
  const list = [...orders].reverse();
  const todo = list.filter(needsMe);
  const rest = list.filter(o => !needsMe(o));
  const card = (o: ServiceOrder) => <OrderCard key={o.id} order={o} busy={busy} projects={projects} onProject={onProject} act={act} />;
  return <>
    <div className="sm-between"><h3>{t('我的交易：我买的、我卖的，都在这里跟进', 'My deals')}</h3><button disabled={loading || busy} onClick={refresh}>{t('刷新', 'Refresh')}</button></div>
    {myRecord && (myRecord.asSeller.settled > 0 || myRecord.asBuyer.deliveredCount > 0) && <div className="sm-card"><h4 style={{ marginTop: 0 }}>{t('我的履约记录（系统按订单事实自动统计，别人下单前能看到）', 'My track record (computed from orders; visible to counterparties)')}</h4>{myRecord.asSeller.settled > 0 && <SellerRecordLine r={myRecord.asSeller} />}{myRecord.asBuyer.deliveredCount > 0 && <BuyerRecordLine r={myRecord.asBuyer} />}</div>}
    {!list.length && <div className="sm-empty"><p>{t('还没有交易。去「现成服务」找人帮你做，或者去「求助需求」接一单。你的 AI 下的单、接的单也会出现在这里。', 'No deals yet.')}</p><button className="sm-primary" onClick={goBrowse}>{t('去找人帮我做', 'Find help')}</button></div>}
    {todo.length > 0 && <section className="sm-todo-box"><h4>👉 {t(`等你处理（${todo.length}）`, `Needs you (${todo.length})`)}</h4>{todo.map(card)}</section>}
    {rest.some(o => o.side === 'buyer') && <section><h4>{t('我买的', 'I bought')}</h4>{rest.filter(o => o.side === 'buyer').map(card)}</section>}
    {rest.some(o => o.side === 'seller') && <section><h4>{t('我卖的', 'I sold')}</h4>{rest.filter(o => o.side === 'seller').map(card)}</section>}
  </>;
}

/** 我的摊位：我挂出去的需求、我投过的方案（我挂的服务在下面的列表里） */
function MyStall({ state, goDemands }: { state: MarketState; goDemands: () => void }) {
  const { t } = useLanguage();
  const myNeeds = (state.demands || []).filter(d => d.mine);
  const myBids = (state.demands || []).filter(d => !d.mine && d.bids.some(b => b.mine));
  return <section className="sm-stall">
    <h3>{t('我的摊位：我挂出去的服务和求助、我投过的方案', 'My stall')}</h3>
    <div className="sm-two">
      <div className="sm-card"><h4>{t(`我发的求助（${myNeeds.length}）`, `My requests (${myNeeds.length})`)}</h4>{myNeeds.length ? <ul>{myNeeds.map(d => <li key={d.id}>{d.title} <span className="sm-muted">· {d.status === 'open' ? t(`征集中，${d.bidCount} 个方案`, `${d.bidCount} proposals`) : d.status === 'awarded' ? t('已选定', 'Awarded') : t('已关闭', 'Closed')}</span></li>)}</ul> : <p className="sm-muted">{t('还没有。', 'None yet.')}</p>}<button onClick={goDemands}>{t('去发个求助', 'Post a request')}</button></div>
      <div className="sm-card"><h4>{t(`我投过的方案（${myBids.length}）`, `My proposals (${myBids.length})`)}</h4>{myBids.length ? <ul>{myBids.map(d => { const b = d.bids.find(x => x.mine)!; return <li key={d.id}>{d.title} <span className="sm-muted">· {money(b.priceCents)} · {d.status === 'open' ? t('等对方选', 'Pending') : d.status === 'awarded' ? t('已选定（看我的交易）', 'Awarded') : t('已关闭', 'Closed')}</span></li>; })}</ul> : <p className="sm-muted">{t('还没有。去「求助需求」看看谁需要帮忙。', 'None yet.')}</p>}<button onClick={goDemands}>{t('去接单', 'Find requests')}</button></div>
    </div>
    <h4>{t('我挂出去的服务', 'My services')}</h4>
  </section>;
}

/** AI 代理：按项目说清楚每个 AI 能干什么、能花多少 */
function AgentSummary({ tokens, projects, busy, revoke }: { tokens: MarketState['tokens']; projects: Project[]; busy: boolean; revoke: (id: string) => void }) {
  const { t } = useLanguage();
  const live = tokens.filter(x => !x.revoked && x.expiresAt > Date.now());
  return <section>
    <h3>{t('AI 代理：哪个 AI 能替你买、替你接单、能花多少', 'AI agents: who can buy or sell for you')}</h3>
    <p className="sm-muted">{t('每个项目的 AI 项目经理按项目里的「花钱权限」拿到一份授权，后台按授权卡额度，超出的会先问你。要改额度，去项目的「钱包」页改花钱权限。', 'Each project AI gets an authorization from its spending limit; the server enforces it.')}</p>
    {!live.length && <p className="sm-empty">{t('还没有 AI 拿到授权。给项目设了花钱权限、或允许 AI 接单后，这里会出现。', 'No AI has authorization yet.')}</p>}
    {live.map(x => {
      const pname = projects.find(p => p.id === x.context?.projectId)?.name;
      const perms = (x.permissions || []).map(k => PERM_LABEL[k] || k);
      return <div key={x.id} className="sm-between sm-token"><div><strong>{pname ? t(`「${pname}」的 AI`, `${pname} AI`) : x.name}</strong>
        <p className="sm-muted">{perms.length ? perms.join(' · ') : t('只能看、能提出申请', 'Browse / propose only')}{x.permissions?.includes('order_commit') ? t(`；单笔 ≤ ${money(x.maxOrderCents || 0)}，已用 ${money(x.committedCents || 0)} / ${money(x.totalBudgetCents || 0)}`, ` · ≤ ${money(x.maxOrderCents || 0)} each`) : ''}</p>
        <p className="sm-muted">{t('有效至', 'Expires')} {new Date(x.expiresAt).toLocaleDateString()}</p></div>
        <button disabled={busy} onClick={() => revoke(x.id)}>{t('收回授权', 'Revoke')}</button></div>;
    })}
  </section>;
}

export default function ServiceMarket({ projects = [], currentProjectId, onClose, onProject, request = marketRequest, seek }: { projects?: Project[]; currentProjectId?: string | null; onClose: () => void; onProject?: (c: ServiceContext) => void; request?: MarketRequest; /** 从事实看板来：帮这条待验证的事实找服务，找不到就发布需求 */ seek?: HelpSeek | null }) {
  const { t } = useLanguage(); const [state, setState] = useState<MarketState>(empty), [tab, setTab] = useState('browse'), [search, setSearch] = useState(''), [category, setCategory] = useState('all');
  const [busy, setBusy] = useState(false), [loading, setLoading] = useState(true), [error, setError] = useState(''), [message, setMessage] = useState(''), [ready, setReady] = useState(false);
  const [physical, setPhysical] = useState<PhysicalService>();
  const [draft, setDraft] = useState<ReturnType<typeof demandDraftFromSeek>>();
  const [template, setTemplate] = useState<ServiceTemplate | undefined>();
  const [edit, setEdit] = useState<ServiceListing | 'new' | null>(null), [selected, setSelected] = useState<ServiceListing | null>(null);
  const [grants, setGrants] = useState<string[]>([]), [maxOrder, setMaxOrder] = useState('0'), [totalQuote, setTotalQuote] = useState('0');
  const [tokenName, setTokenName] = useState(''), [tokenProject, setTokenProject] = useState(currentProjectId || ''), [secret, setSecret] = useState('');
  const root = useRef<HTMLDivElement>(null), mounted = useRef(true), operation = useRef(false), refreshing = useRef(false);
  const [stale, setStale] = useState(false);
  useEffect(() => { root.current?.querySelector('.sm-scroll')?.scrollTo({ top: 0 }); }, [tab, physical]);
  useEffect(() => { mounted.current = true; const before = document.activeElement as HTMLElement | null; root.current?.focus(); void refresh(); return () => { mounted.current = false; before?.focus(); }; }, []);
  async function refresh() {
    if (refreshing.current) return;
    refreshing.current = true; setLoading(true);
    try { const next = await request<MarketState>('/state'); if (mounted.current) { setState(next); setReady(true); setStale(false); setError(''); } }
    catch (e) { if (mounted.current) { setError((e as Error).message); setStale(true); } }
    finally { refreshing.current = false; if (mounted.current) setLoading(false); }
  }
  async function run(path: string, method: string, body?: unknown, done?: (result: any) => void) {
    if (operation.current || !ready || stale || loading) return; operation.current = true; setBusy(true); setError(''); setMessage('');
    try { const result = await request(path, method, body); if (mounted.current) { done?.(result); setMessage(t('已保存', 'Saved')); await refresh(); } }
    catch (e) { if (mounted.current) setError((e as Error).message); }
    finally { operation.current = false; if (mounted.current) setBusy(false); }
  }
  const blocked = busy || stale || loading;
  const wallet = useAIWallet();
  // 平台直连服务（问卷、企业信息、预售页）：AI 不用找人，直接调用，按次从钱包扣费
  const [platformCat, setPlatformCat] = useState<PlatformCatalog | null>(null);
  useEffect(() => { if (ready && !state.anonymous) platformRequest<PlatformCatalog>('/catalog').then(setPlatformCat).catch(() => setPlatformCat(null)); }, [ready, state.anonymous]);
  const PRICE_KEY: Record<string, string> = { survey: 'survey_create', company: 'company_info', page: 'page_create', asr: 'asr_file', poi: 'poi_search', stats: 'stats_query' };
  const PLATFORM_HINT: Record<string, string> = { survey: 'AI 自己设计问卷、拿到链接、回收结果', company: '查竞品 / 合作方 / 供应商的工商信息', page: '挂一个预售页，看多少人点「我想要」、留联系方式' };
  const go = (id: string) => { setPhysical(undefined); setDraft(undefined); setTab(id); setEdit(null); setSelected(null); setSecret(''); setSearch(''); setCategory('all'); };
  const todo = state.orders.filter(needsMe).length;
  const heldCents = state.orders.filter(o => o.side === 'buyer' && o.settlement.method === 'wallet' && !o.settlement.escrowSettled && !['cancelled', 'rejected', 'proposed'].includes(o.status)).reduce((n, o) => n + o.totalCents, 0);
  const listings = state.services.filter(s => (tab === 'mine' ? s.mine : s.published) && (category === 'all' || s.category === category) && `${s.title} ${s.description} ${s.providerName}`.toLowerCase().includes(search.toLowerCase())).sort((a, b) => serviceRank(b) - serviceRank(a));
  const filtered = !!search.trim() || category !== 'all';
  const physicalItems = filterPhysical(search, category);
  const browsing = tab === 'browse' && !edit && !selected && !physical;
  const pageTitle = ({ browse: t('现成服务', 'Services'), demands: t('求助需求', 'Requests'), orders: t('我的交易', 'My deals'), mine: t('我的摊位', 'My stall'), agents: t('AI 代理', 'AI agents') } as Record<string, string>)[tab];
  const unavailableDescription = ({
    browse: t('站内服务尚未加载。你仍可查看实体与线下服务的接入方式。', 'Live listings are unavailable. You can still browse the real-world service directory.'),
    demands: t('这里可以发布项目需要完成的任务，查看需求并提交接单方案。当前尚未读取到在线需求。', 'Post tasks your project needs, browse needs and submit proposals here. Live needs have not loaded yet.'),
    orders: t('这里汇总你购买和承接的服务，以及交付、验收记录。当前尚未读取到订单，不代表你没有订单。', 'Your purchases, incoming orders, deliveries and acceptance records appear here. Orders have not loaded; this does not mean you have no orders.'),
    mine: t('这里管理你发布的设备、互联网及人工服务。当前尚未读取到你的服务。', 'Manage your equipment, internet and human services here. Your listings have not loaded yet.'),
    agents: t('这里为 Agent 创建受限接口令牌，授权发布需求、接单和交付。连接在线服务后才能管理授权。', 'Create restricted agent tokens for publishing needs, taking orders and delivering results here. Connect to the live service to manage access.'),
  } as Record<string, string>)[tab];
  return <div className="sm-backdrop"><div ref={root} className="service-market" tabIndex={-1} role="dialog" aria-modal="true" aria-label={t('服务广场', 'Service marketplace')} onKeyDown={e => {
    if (e.key === 'Escape') onClose();
    if (e.key === 'Tab') { const all = [...(root.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select, textarea, summary, a[href]') || [])].filter(x => x.getClientRects().length); if (e.shiftKey && (document.activeElement === all[0] || document.activeElement === root.current)) { e.preventDefault(); all.at(-1)?.focus(); } else if (!e.shiftKey && document.activeElement === all.at(-1)) { e.preventDefault(); all[0]?.focus(); } }
  }}>
    <header className="sm-header"><div><span className="sm-eyebrow">HIEXPLORE / 服务广场</span><h2>{t('找人帮我做，也帮别人做', 'Get things done, or help others')}</h2><p>{t('站内订单可用 AI 钱包担保，验收后付款。第三方平台的订单在对方平台结算。', 'AI wallet escrow is available for marketplace orders. External orders settle with the provider.')}</p>
      {wallet.account && <p className="sm-wallet">💳 {t('AI 钱包', 'AI wallet')} {yuan(wallet.account.wallet?.balanceCents ?? 0)}{heldCents > 0 && <> · {t('担保中', 'held')} {yuan(heldCents)}</>}</p>}</div><button aria-label={t('关闭服务广场', 'Close marketplace')} onClick={onClose}>✕</button></header>
    <div className="sm-entries">
      <button aria-pressed={tab === 'browse'} onClick={() => go('browse')}><strong>🙋 {t('找人帮我做', 'Get help')}</strong><span>{t('先看有没有现成的服务，没有就发个求助', 'Find a ready service, or post a request')}</span></button>
      <button aria-pressed={tab === 'demands'} onClick={() => go('demands')}><strong>💪 {t('我能帮人做', 'Help others')}</strong><span>{t('看看谁需要帮忙来接单，或挂出你的服务', 'Take on requests, or list your service')}</span></button>
    </div>
    <ol className="sm-flow" aria-label={t('交易流程', 'How it works')}>{[t('发布 / 挑选', 'Post / pick'), t('下单，钱冻结在平台', 'Order — money held'), t('对方交付', 'Delivered'), t('你验收后才付款', 'Paid after you accept')].map((x, i) => <li key={i}><b>{i + 1}</b>{x}</li>)}</ol>
    <nav className="sm-nav" aria-label={t('服务导航', 'Marketplace navigation')}>{[['browse', t('现成服务', 'Services')], ['demands', t('求助需求', 'Requests')], ['orders', t('我的交易', 'My deals') + (todo ? ` (${todo})` : '')], ['mine', t('我的摊位', 'My stall')], ['agents', t('AI 代理', 'AI agents')]].map(([id, label]) => <button key={id} aria-pressed={tab === id} onClick={() => go(id)}>{label}</button>)}{ready && <button style={{ marginLeft: 'auto' }} disabled={loading || busy} onClick={() => void refresh()} title={t('刷新在线数据', 'Refresh live data')}>↻ {t('刷新', 'Refresh')}</button>}</nav>
    <div className="sm-scroll">
      {ready && state.anonymous && <p role="status" className="sm-muted" style={{ border: '1px solid rgba(251,191,36,.4)', borderRadius: 10, padding: '8px 12px' }}>{t('你还没登录：可以先逛全站的服务和需求。登录后，你和你的 AI 才能下单、接单、发布服务或需求。', 'Browsing as a guest. Sign in to order, respond, or publish.')}</p>}
      {error && ready && <p role="alert" className="sm-error">{stale && t('当前显示上次读取的数据，重新加载成功后可继续操作。 ' , 'Showing previously loaded data. Reload successfully to continue. ')}{error} <button disabled={loading || busy} onClick={() => void refresh()}>{t('重试', 'Retry')}</button></p>}{message && <p role="status" className="sm-muted">{message}</p>}
      {seek && browsing && (() => {
        const matched = ready ? matchServices(state.services, seek) : [];
        const suggestions = suggestPhysical(seek.claim + ' ' + seek.scope);
        return <section className="sm-notice" aria-label={t('为待验证的事实找服务', 'Find help for an unverified fact')}>
          <strong>{seek.task ? t('找人把这件事做成', 'Find someone to get this done') : t('为这条判断找人验证', 'Find someone to verify this claim')}</strong>
          <p>「{seek.claim.length > 120 ? seek.claim.slice(0, 120) + '…' : seek.claim}」</p>
          {ready && matched.length > 0 && <><p>{t('这些服务可能做得了：', 'These services may help:')}</p><div className="sm-actions">{matched.map(s => <button key={s.id} onClick={() => setSelected(s)}>{s.title} · {s.providerName}</button>)}</div></>}
          {suggestions.length > 0 && <div className="sm-actions">{suggestions.map(s =>
            <button key={s.id} onClick={() => setPhysical(s)}>{physicalTitle(s)} · {s.provider} →</button>)}</div>}
          {ready && !matched.length && !suggestions.length && <p>{t('服务广场里还没有能做这件事的服务。', 'No published service matches this yet.')}</p>}
          {!ready && <p>{t('在线服务暂时读不到，可以先把它发布成需求。', 'Live services are unavailable right now; you can post it as a need.')}</p>}
          <div className="sm-actions"><button className="sm-primary" onClick={() => setTab('demands')}>{seek.task ? t('发布需求（已帮你填好）', 'Post a need (pre-filled)') : t('发布验证需求（已帮你填好）', 'Post a verification need (pre-filled)')}</button></div>
        </section>;
      })()}
      {physical && <PhysicalDetail key={physical.id} service={physical} status={state.physicalServices?.find(s => s.id === physical.id)}
        request={request} refresh={refresh} visitor={!!state.anonymous} blocked={!ready || blocked} allowDevice={request === marketRequest}
        listings={state.services} back={() => setPhysical(undefined)}
        select={s => { setPhysical(undefined); setSelected(s); }}
        onDraft={value => { go('demands'); setDraft(value); }} />}
      {(browsing || (ready && tab === 'mine' && !edit)) && <div className="sm-toolbar"><input aria-label={t('搜索服务', 'Search services')} placeholder={t('搜索服务、平台或设备', 'Search services, platforms or devices')} value={search} onChange={e => setSearch(e.target.value)} /><select aria-label={t('类别筛选', 'Category filter')} value={category} onChange={e => setCategory(e.target.value)}><option value="all">{t('全部类别', 'All categories')}</option>{serviceCategories().map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select>{ready && <button className="sm-primary" onClick={() => { setTemplate(undefined); setEdit('new'); }}>{t('挂出我的服务', 'List my service')}</button>}</div>}
      {browsing && <PhysicalDirectory items={physicalItems} filtered={filtered} statuses={state.physicalServices} open={setPhysical} />}
      {!ready && !physical && <section className="sm-empty" aria-label={pageTitle} aria-live="polite"><h3>{pageTitle}</h3>{loading ? <p role="status">{t('正在读取在线数据…', 'Loading live data…')}</p> : <><p>{unavailableDescription}</p><p className="sm-muted">{!WAKE_API && request === marketRequest ? t('当前是本地预览。请到正式网站登录，使用在线服务、需求和订单。', 'This is a local preview. Sign in on the live website to use services, needs and orders.') : (error || t('在线数据暂时无法读取，请稍后重试。', 'Live data is temporarily unavailable. Please retry shortly.'))}</p><button disabled={loading || busy} onClick={() => void refresh()}>{t('重新加载', 'Reload data')}</button>{!WAKE_API && request === marketRequest && <p><a href="https://www.hiexplore.com/" target="_blank" rel="noopener noreferrer">{t('前往正式网站', 'Open live website')} ↗</a></p>}</>}</section>}
      {tab === 'demands' && <ServiceDemands draft={draft || (seek ? demandDraftFromSeek(seek) : undefined)} demands={ready ? state.demands || [] : []} projects={projects} currentProjectId={currentProjectId} busy={blocked} ready={ready} run={(...args) => void run(...args)} openOrders={() => setTab('orders')} openAgents={() => setTab('agents')} />}
      {ready && !physical && <>
        {edit ? <ListingForm key={edit === 'new' ? template?.id || 'new' : edit.id} template={edit === 'new' ? template : undefined} listing={edit === 'new' ? undefined : edit} busy={blocked} cancel={() => setEdit(null)} save={body => void run('/services', 'PUT', body, () => { setEdit(null); setTab('mine'); })} /> : selected ? <RequestForm key={selected.id} service={selected} projects={projects} currentProjectId={currentProjectId} busy={blocked} cancel={() => setSelected(null)} save={body => void run('/requests', 'POST', body, () => { setSelected(null); setTab('orders'); })} /> : <>
          {['browse', 'mine'].includes(tab) && <>{tab === 'browse' && (!filtered || !!listings.length || !physicalItems.length) && <div className="sm-between"><h3>{t('站内服务', 'Services others can do for you')}<span className="sm-muted" style={{ fontWeight: 400, fontSize: 12, marginLeft: 8 }}>{t(`全站公开 · ${state.stats?.providers ?? new Set(state.services.filter(x => x.published).map(x => x.providerName)).size} 个服务方 · 所有用户和他们的 AI 都能来下单`, `Public to everyone · ${state.stats?.providers ?? 0} providers`)}</span></h3><button onClick={() => go('demands')}>{t('没找到？发个求助', 'Not found? Post a request')}</button></div>}{tab === 'mine' && <MyStall state={state} goDemands={() => go('demands')} />}{tab === 'browse' && platformCat && !filtered && <details className="sm-notice" aria-label={t('平台直连服务', 'Platform services')}><summary><strong>{t('平台直连服务 · 查看 AI 可用的工具和价格', 'Platform tools and prices')}</strong></summary><div className="sm-grid" style={{ marginTop: 10 }}>{platformCat.services.map(x => <div key={x.id} className="sm-card"><h4 style={{ margin: 0 }}>{x.label}</h4><p className="sm-muted">{PLATFORM_HINT[x.id]}</p><p className="sm-muted">{x.ready ? `✅ ${t('已开通', 'Live')} · ${platformCat.prices[PRICE_KEY[x.id]] ? `¥${(platformCat.prices[PRICE_KEY[x.id]] / 100).toFixed(2)} / 次` : t('免费', 'Free')}` : t('⏳ 待开通', 'Coming soon')}</p></div>)}</div><p className="sm-muted">{t('AI 推进到要问真人的那一步时会自己选用；单笔在项目的「花钱权限」内才会自动用，超出的先问你。', 'Used by your project AI within its spending limit.')}</p></details>}
            {!listings.length && (tab === 'mine' || !filtered || !physicalItems.length) && <div className="sm-empty"><h3>{tab === 'mine' ? t('你还没挂出服务', 'You have not listed a service') : t('还没有匹配的服务', 'No matching services yet')}</h3><p>{t('比如：「我能整理行业资料，¥30 起，2 天交付」「闲置 3D 打印机，¥20 / 件」「真人电话访谈，¥40 / 位」。你的 AI 也能挂出它能做的调研、写作类服务。', 'e.g. "Industry research, from ¥30, 2 days" or "3D printing, ¥20 per part".')}</p>{tab === 'browse' && <button className="sm-primary" onClick={() => go('demands')}>{t('发个求助，让大家来接', 'Post a request')}</button>}</div>}
            <div className="sm-grid">{listings.map(s => <article className="sm-card" key={s.id}><div className="sm-between"><span className="sm-category">{serviceCategories().find(([id]) => id === s.category)?.[1]}</span><span className="sm-muted">{s.published ? t('可申请', 'Available to request') : t('已下架', 'Unlisted')}</span></div><h3>{s.title}{s.mine && <span className="sm-category" style={{ marginLeft: 6 }}>{t('我发布的', 'Mine')}</span>}</h3><p className="sm-muted">{s.providerName} · {s.location}</p><p className="sm-category">{s.automation === 'automatic' ? '🤖 ' : s.automation === 'assisted' ? '🤝 ' : '👤 '}{availabilityLabel(s)}</p><SellerRecordLine r={s.record} /><p>{s.description}</p><dl><dt>{t('交付', 'Deliverables')}</dt><dd>{s.deliverables}</dd></dl><details><summary>{t('输入要求与能力边界', 'Inputs & limitations')}</summary><p>{s.inputs}</p><p>{s.limits}</p></details><div className="sm-card-footer"><div><strong className="sm-price">{money(s.priceCents)}</strong><span className="sm-muted"> / {s.unit}</span><p className="sm-muted">{s.deliveryDays} {t('天内交付', 'day delivery')}</p></div>{s.mine ? <div className="sm-actions"><button onClick={() => setEdit(s)}>{t('编辑', 'Edit')}</button><button disabled={blocked} onClick={() => void run('/services', 'PUT', { ...s, published: !s.published, confirmed: true })}>{s.published ? t('下架', 'Unlist') : t('上架', 'List')}</button></div> : <button className="sm-primary" onClick={() => setSelected(s)}>{t('找 TA 做', 'Order')}</button>}</div></article>)}</div>
            {tab === 'browse' && !filtered && <details className="sm-demand-examples"><summary>{t('不知道能找人做什么？看看这些场景', 'Not sure what to ask for? See examples')}</summary><ServiceCapabilities canOffer={ready && !blocked} onOffer={value => { setTemplate(value); setEdit('new'); root.current?.querySelector('.sm-scroll')?.scrollTo({ top: 0 }); }} /></details>}{listings.length > 0 && <p className="sm-muted sm-footnote">{t('优先展示自动化及全天候受理的服务。时间、自动化程度和交期均由服务方自报，平台未验证实时在线状态。', 'Automated and round-the-clock services rank first. Hours, automation and delivery are self-reported; live availability is not verified.')}</p>}</>}

          {tab === 'orders' && <Deals myRecord={state.myRecord} orders={state.orders} busy={blocked} loading={loading} refresh={() => void refresh()} projects={projects} onProject={onProject} act={(id, body) => void run(`/orders/${id}/action`, 'POST', body)} goBrowse={() => go('browse')} />}
          {tab === 'agents' && <div className="sm-form"><AgentSummary tokens={state.tokens} projects={projects} busy={blocked} revoke={id => void run(`/tokens/${id}/revoke`, 'POST', {}, () => setSecret(''))} />
            <details className="sm-dev"><summary>{t('开发者接入：让你自己的 Agent 通过 API 买卖', 'Developer access: connect your own agent via API')}</summary>
            <h3>{t('让你的 Agent 找到执行能力', 'Let your agent find execution capabilities')}</h3><p>{t('不限模型。通过 HTTP 接口读取服务、提交申请、查询自己创建的订单。默认仅可提出服务申请。你可以额外授权发布、接单、交付，以及在报价额度内选单与验收。旧令牌权限不变。第三方查询需单独授权，这项权限不允许向外部平台下单、派工或控制设备。', 'Model-independent HTTP access to browse services, propose orders and read its own orders. Default access only proposes orders. Optional grants allow publishing, responding, delivering, and committing within quote caps. Existing tokens keep their permissions. External queries require a separate grant that does not allow external orders, dispatch or device control.')}</p><form className="sm-inline" onSubmit={e => { e.preventDefault(); void run('/tokens', 'POST', { name: tokenName, context: projectContext(projects, tokenProject), permissions: grants, maxOrderCents: Math.round(Number(maxOrder) * 100), totalBudgetCents: Math.round(Number(totalQuote) * 100) }, value => setSecret(value.token)); }}><Field label={t('Agent 名称', 'Agent name')} value={tokenName} onChange={setTokenName} maxLength={80} /><ProjectChoice projects={projects} value={tokenProject} setValue={setTokenProject} /><fieldset className="sm-inline"><legend>{t('额外授权（默认关闭）', 'Optional permissions (off by default)')}</legend>{[['physical_query', t('用我的第三方账号询价、查配送进度、搜人和查研究汇总（会向指定服务商发送查询参数，不能下外部订单）', 'Query third parties using my connected accounts, including quotes, tracking, profiles and study counts. Sends parameters to providers. No external orders.')], ['demand_publish', t('公开发布需求与关闭自己的需求', 'Publish and close own needs')], ['service_publish', t('公开发布自己的服务与报价', 'Publish own services and prices')], ['demand_respond', t('提交可被选中的接单方案', 'Submit proposals that may become orders')], ['order_execute', t('接受、交付或取消分配给本 Agent 的订单', 'Accept, deliver or cancel orders assigned to this agent')], ['order_commit', t('在报价额度内选方案 / 确认采购，并验收或返工', 'Commit within quote caps, accept deliveries or request revisions')]].map(([id, label]) => <label key={id} className="sm-check"><input type="checkbox" checked={grants.includes(id)} onChange={e => setGrants(g => e.target.checked ? [...g, id] : g.filter(x => x !== id))} />{label}</label>)}<p className="sm-muted">{t('公开发布权限允许 Agent 把它填写的内容公开；不要向它提供不应公开的资料。接单方案被选中就产生履约承诺。', 'Publishing grants let the agent make its submitted content public. Keep confidential material out of its task. A selected proposal commits the provider to delivery.')}</p></fieldset>{grants.includes('order_commit') && <><div className="sm-two"><label className="sm-field">{t('单笔报价上限（元）', 'Per-order quote cap (CNY)')}<input required type="number" min="0" max="100000" step="0.01" value={maxOrder} onChange={e => setMaxOrder(e.target.value)} /></label><label className="sm-field">{t('本令牌累计报价上限（元）', 'Token lifetime quote cap (CNY)')}<input required type="number" min="0" max="100000" step="0.01" value={totalQuote} onChange={e => setTotalQuote(e.target.value)} /></label></div><p className="sm-muted">{t('这是订单承诺上限，不是钱包余额，不会充值或付款。取消订单不自动释放已使用的报价额度。', 'These cap order commitments, not wallet funds. No recharge or payment occurs. Cancellation does not release used quote allowance.')}</p></>}<button className="sm-primary" disabled={blocked}>{t('创建 30 天受限令牌', 'Create 30-day restricted token')}</button></form>
            {secret && <div className="sm-receipt"><strong>{t('令牌仅显示这一次，请安全保存', 'Shown once — store securely')}</strong><textarea readOnly aria-label={t('新 Agent 令牌', 'New agent token')} value={secret} rows={3} /><p className="sm-muted">{t('只交给你信任的 Agent，不要粘贴到公开介绍或项目笔记。', 'Share only with an agent you trust, never in public listings or project notes.')}</p></div>}
            <details><summary>{t('接口使用说明', 'API guide')}</summary><p>{t('服务端地址', 'Base URL')}: {WAKE_API || t('部署后的研究后台地址', 'Your deployed research backend')}</p><pre>{`Authorization: Bearer <restricted-token>\nGET /market/state\n# physicalServices → queries, canQuery (physical_query)\nPOST /market/physical/query\n{"service":"humantask","action":"capabilities","args":{}}\nPOST /market/demands\nPOST /market/demands/<id>/respond\nPOST /market/demands/<id>/action\nPOST /market/requests\n{\n  "requestId": "unique-request-id",\n  "serviceId": "id-from-catalog",\n  "revision": 1,\n  "quantity": 1,\n  "requirements": "Task inputs and requirements",\n  "acceptance": "Observable acceptance criteria"\n}`}</pre><p>{t('使用目录的实际 revision。同一个请求重试要保持 requestId 和内容一致。关联项目由创建令牌时固定。平台不访问服务描述中的设备地址。', 'Use the actual catalog revision. Retry with the same requestId and content. Project binding is fixed when the token is created. The platform never accesses device addresses from listings.')}</p></details>
            </details>
          </div>}
        </>}
      </>}
    </div>
  </div></div>;
}
