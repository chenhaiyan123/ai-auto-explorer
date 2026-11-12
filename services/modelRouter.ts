import type { SharedModel, TokenBalance } from './sharedModelsClient';

/**
 * 模型调度（两档，一句话）：平时用便宜的；碰到「动钱、发出去收不回、做错了要重做」，换好的。
 *
 * - 日常档：整理、总结、对话、低频唤醒……除下面三种以外的所有活；
 * - 关键档：① 动钱（下单、报价接单、验收付款）② 发出去收不回（发问卷、挂预售页、在服务广场发布）③ 出错重做；
 * - 用哪个模型由管理员在后台给模型标「日常 / 关键」，没标的按名字和价格猜；
 * - 项目的「花钱风格」：省钱 = 关键的活也先用便宜的、出错才升级；均衡（默认）= 关键的活用好的；效果优先 = 所有活都用好的；
 * - 换不了（模型没开、额度没了、钱包没钱）就用默认模型，绝不因为换模型让活停下来。
 *
 * 代码里的 'simple' / 'normal' 都算日常档，'hard' 算关键档，'retry' 是出错重做（任何花钱风格都升级）。
 */

export type TaskLevel = 'simple' | 'normal' | 'hard' | 'retry';
export type ModelPolicy = 'save' | 'balanced' | 'best';
export type Tier = 'daily' | 'key';
export const tierOf = (t: TaskLevel): Tier => (t === 'hard' || t === 'retry' ? 'key' : 'daily');

export const POLICY_LABEL: Record<ModelPolicy, string> = { save: '省钱', balanced: '均衡', best: '效果优先' };
export const POLICY_HINT: Record<ModelPolicy, string> = {
  save: '所有活都先用便宜的模型，只有做错了要重做时才换好的',
  balanced: '平时用便宜的；动钱、发出去收不回、做错了要重做时，换好的',
  best: '所有活都用好的模型（花钱多一些）',
};
export const TASK_LABEL: Record<TaskLevel, string> = { simple: '日常的活', normal: '日常的活', hard: '关键的活', retry: '出错重做' };
export const TIER_LABEL: Record<Tier, string> = { daily: '日常的活', key: '关键的活（动钱 / 对外发布 / 出错重做）' };

// ===== 这件活有多难（像 meterFor 一样按调用范围设置） =====
let scopeTask: TaskLevel | null = null;
export async function asTask<T>(level: TaskLevel, fn: () => Promise<T>): Promise<T> {
  const prev = scopeTask;
  scopeTask = level;
  try { return await fn(); } finally { scopeTask = prev; }
}
export const currentTask = (): TaskLevel => scopeTask || 'normal';

// ===== 路由器（App 注册：读当前项目的策略和模型目录） =====
export type ModelRoute = { modelId: string; label: string; why: string };
type Router = (task: TaskLevel) => ModelRoute | undefined;
let router: Router | null = null;
export const setModelRouter = (r: Router | null) => { router = r; };
export const routeModel = (task: TaskLevel = currentTask()): ModelRoute | undefined => { try { return router?.(task); } catch { return undefined; } };

/** 模型强弱（1 便宜够用 / 2 较强 / 3 最强）：管理员给模型标了档位就以标的为准，没标的按名字认，认不出来算 1 */
export function modelStrength(m: Pick<SharedModel, 'id' | 'label' | 'provider' | 'model'> & { tier?: string }): 1 | 2 | 3 {
  if (m.tier === 'key') return 2;
  if (m.tier === 'daily') return 1;
  const s = `${m.provider} ${m.id} ${m.label} ${m.model}`.toLowerCase();
  if (/anthropic|claude|opus|sonnet|fable|\bgpt-?[5-9]|gpt-4\.1|\bo[134](-|\b)|gemini[\w.-]*pro|grok-?[3-9]/.test(s)) return 3;
  if (/kimi|moonshot|\bk[23]\b|k3\.|reasoner|deepseek-r1|deepseek[\w.-]*pro|qwen[\w.-]*max|glm-[45]|doubao[\w.-]*pro/.test(s)) return 2;
  return 1;
}

/** 现在能不能用：开着、有 Key、今天还有量，且账上有 Token 或者钱包能兑换 */
export function usableModel(m: SharedModel, balance: TokenBalance | undefined, walletCents: number): boolean {
  if (!m.enabled || !m.hasKey || !m.model?.trim() || m.dailyTokens - m.usedToday < 20000) return false;
  return (balance?.available || 0) > 20000 || ((m.priceCentsPerM || 0) > 0 && walletCents >= 100);
}

export interface RouteInput {
  models: SharedModel[];
  balances: Record<string, TokenBalance>;
  walletCents: number;
  /** 兜底用的默认模型（设置里的平台模型）；挑不出来时用它 */
  defaultId?: string;
  policy?: ModelPolicy;
}

/** 两档现在各是哪个模型：管理员标了就用标的（多个取最便宜），没标就猜 */
export function tierModels(i: RouteInput): { daily?: SharedModel; key?: SharedModel } {
  const ok = i.models.filter(m => usableModel(m, i.balances[m.id], i.walletCents));
  if (!ok.length) return {};
  const price = (m: SharedModel) => m.priceCentsPerM || 0;
  const byPrice = (xs: SharedModel[]) => [...xs].sort((a, b) => price(a) - price(b))[0];
  const tagged = (t: Tier) => byPrice(ok.filter(m => m.tier === t));
  const daily = tagged('daily') || [...ok].sort((a, b) => modelStrength(a) - modelStrength(b) || price(a) - price(b))[0];
  const strong = ok.filter(m => modelStrength(m) >= 2);
  const key = tagged('key') || byPrice(strong.filter(m => modelStrength(m) === 2)) || byPrice(strong) || daily;
  return { daily, key };
}

export function pickModel(task: TaskLevel, i: RouteInput): ModelRoute | undefined {
  const { daily, key } = tierModels(i);
  if (!daily || !key) return undefined;
  const policy = i.policy || 'balanced';
  const r = (m: SharedModel, why: string): ModelRoute => ({ modelId: m.id, label: m.label, why });
  if (task === 'retry') return r(key, '做错了要重做，换好的模型');
  if (policy === 'best') return r(key, '效果优先，用好的模型');
  if (tierOf(task) === 'key' && policy === 'balanced') return r(key, '关键的活（动钱 / 对外发布），用好的模型');
  return r(daily, tierOf(task) === 'key' ? '省钱模式：关键的活也先用便宜的' : '日常的活，用便宜的模型');
}

/** 给界面看：这个花钱风格下两档各用哪个模型 */
export const routePreview = (i: RouteInput) =>
  (['normal', 'hard'] as TaskLevel[]).map(t => ({ task: t, tier: tierOf(t), route: pickModel(t, i) }));
