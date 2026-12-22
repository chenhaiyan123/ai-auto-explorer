import React from 'react';
import { useLanguage } from '../services/language';
import { ACCEPTANCE_RULE, timeLeft, type BuyerRecord, type DeliveryCheck, type OrderDeadlines, type SellerRecord } from '../services/serviceMarket';

/** 服务广场的交易规则在界面上的样子：验收清单、期限、履约记录。规则本身在 server/market-terms.mjs。 */

const MAX_CRITERIA = 8;

/** 逐条写验收标准：下单 / 发需求时写死，之后交付、返工、验收都按这几条来 */
export function CriteriaEditor({ value, onChange, placeholder }: { value: string[]; onChange: (v: string[]) => void; placeholder?: string }) {
  const { t } = useLanguage();
  const list = value.length ? value : [''];
  const set = (i: number, s: string) => onChange(list.map((x, j) => (j === i ? s : x)));
  return <fieldset className="sm-field sm-criteria-edit">
    <legend>{t('验收标准（逐条写，下单后不能改）', 'Acceptance criteria (one per line; fixed once ordered)')}</legend>
    <p className="sm-muted">{t('每条写清楚：交付什么、多少、什么格式、怎样算合格。例如「60 条每分钟一次的读数，CSV 带单位」「附仪器型号和校准记录」。「满意」「合格」这类写法会被拒收。', 'Each line: what is delivered, how much, in what format, and what counts as done. Vague items like "satisfactory" are rejected.')}</p>
    <ol>{list.map((c, i) => <li key={i}>
      <input required={i === 0} maxLength={500} value={c} placeholder={i === 0 ? placeholder || t('第 1 条：交付什么、怎样算合格', 'Item 1: what is delivered and what counts as done') : t(`第 ${i + 1} 条`, `Item ${i + 1}`)} onChange={e => set(i, e.target.value)} aria-label={t(`验收标准第 ${i + 1} 条`, `Criterion ${i + 1}`)} />
      {list.length > 1 && <button type="button" aria-label={t('删除这条', 'Remove')} onClick={() => onChange(list.filter((_, j) => j !== i))}>✕</button>}
    </li>)}</ol>
    {list.length < MAX_CRITERIA && <button type="button" onClick={() => onChange([...list, ''])}>＋ {t('再加一条', 'Add item')}</button>}
    <p className="sm-muted">{ACCEPTANCE_RULE()}</p>
  </fieldset>;
}

/** 只读的验收清单；有交付自查时逐条标出做到 / 没做到，返工时标出被指出的那几条 */
export function CriteriaList({ criteria, checks, failed }: { criteria: string[]; checks?: DeliveryCheck[]; failed?: number[] }) {
  const { t } = useLanguage();
  return <ol className="sm-criteria">{criteria.map((c, i) => {
    const k = checks?.[i];
    return <li key={i} data-met={k ? String(k.met) : undefined} data-failed={failed?.includes(i) || undefined}>
      <span>{c}</span>
      {k && <small>{k.met ? t('✓ 服务方自查：做到了', '✓ Provider: met') : t('✗ 服务方自查：没做到', '✗ Provider: not met')}{k.note ? ` — ${k.note}` : ''}</small>}
      {failed?.includes(i) && <small>{t('↺ 上次被要求返工的一条', '↺ Flagged in the last revision request')}</small>}
    </li>;
  })}</ol>;
}

/** 这一单现在卡在哪个期限上 */
export function DeadlineLine({ status, d, side }: { status: string; d?: OrderDeadlines; side: 'buyer' | 'seller' }) {
  const { t } = useLanguage();
  if (!d) return null;
  const at = (x: number) => new Date(x).toLocaleString();
  if (status === 'requested' && d.acceptBy) return <p className="sm-deadline">⏱ {side === 'seller' ? t(`请在 ${at(d.acceptBy)} 前接单（${timeLeft(d.acceptBy)}），过时系统自动取消`, `Accept by ${at(d.acceptBy)} or it is cancelled`) : t(`服务方需在 ${at(d.acceptBy)} 前接单，不接单自动取消、担保款全额退回`, `Provider must accept by ${at(d.acceptBy)}; otherwise cancelled and refunded`)}</p>;
  if (status === 'accepted' && d.dueAt) return <p className="sm-deadline" data-overdue={d.overdue || undefined}>⏱ {d.overdue
    ? t(`已超过约定交期（${timeLeft(d.dueAt)}）。买方现在可以取消并拿回担保款；${d.autoCancelAt ? at(d.autoCancelAt) : ''} 前仍未交付，系统自动取消`, `Overdue. The buyer may now cancel for a refund; auto-cancelled if still undelivered by ${d.autoCancelAt ? at(d.autoCancelAt) : ''}`)
    : t(`约定 ${at(d.dueAt)} 前交付（${timeLeft(d.dueAt)}）`, `Due ${at(d.dueAt)} (${timeLeft(d.dueAt)})`)}</p>;
  if (status === 'delivered' && d.autoCompleteAt) return <p className="sm-deadline">⏱ {side === 'buyer' ? t(`请在 ${at(d.autoCompleteAt)} 前验收或要求返工（${timeLeft(d.autoCompleteAt)}），过时系统自动验收并放款`, `Review by ${at(d.autoCompleteAt)}; afterwards it is accepted automatically`) : t(`买方没在 ${at(d.autoCompleteAt)} 前处理的话，系统自动验收、钱到你的钱包`, `Auto-accepted on ${at(d.autoCompleteAt)} if the buyer does nothing`)}</p>;
  return null;
}

const rate = (n: number | null, label: string) => n === null ? null : `${label} ${n}%`;

/** 服务方履约记录，一行字。少于 3 单结果时只说「新服务方」，不显示比例。 */
export function SellerRecordLine({ r }: { r?: SellerRecord }) {
  const { t } = useLanguage();
  if (!r) return null;
  if (r.newcomer) return <p className="sm-record">🌱 {t(`新服务方：已完成 ${r.completed} 单，记录还不够 3 单`, `New provider: ${r.completed} completed, fewer than 3 on record`)}</p>;
  const parts = [t(`完成 ${r.completed} 单`, `${r.completed} completed`), rate(r.onTimeRate, t('按时交付', 'on time')), rate(r.firstPassRate, t('一次验收通过', 'first-pass')), rate(r.defaultRate, t('违约', 'defaulted'))].filter(Boolean);
  return <p className="sm-record" data-warn={(r.defaultRate ?? 0) >= 30 || undefined} title={t('系统按订单事实自动统计：接单、交付、返工、验收、取消的时间。不是评分。', 'Computed from order events, not ratings.')}>📋 {parts.join(' · ')}{r.walletDeals ? t(`（其中 ${r.walletDeals} 单平台担保）`, ` (${r.walletDeals} via escrow)`) : ''}</p>;
}
/** 买方记录（给服务方接单前看） */
export function BuyerRecordLine({ r }: { r?: BuyerRecord }) {
  const { t } = useLanguage();
  if (!r) return null;
  if (r.newcomer) return <p className="sm-record">🌱 {t('新买家：验收过的单还不够 3 单', 'New buyer: fewer than 3 reviewed orders')}</p>;
  const parts = [rate(r.reworkRate, t('要求返工', 'asked for rework')), rate(r.silentRate, t('超时未验收', 'never reviewed')), r.avgReviewHours !== null ? t(`平均 ${r.avgReviewHours} 小时内验收`, `reviews in ~${r.avgReviewHours}h`) : null].filter(Boolean);
  return <p className="sm-record">📋 {t('买方记录', 'Buyer record')}：{parts.join(' · ')}</p>;
}
export const isSellerRecord = (r: SellerRecord | BuyerRecord | undefined): r is SellerRecord => !!r && 'settled' in r;
