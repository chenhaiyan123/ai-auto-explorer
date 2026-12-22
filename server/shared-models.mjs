import { createHash } from 'node:crypto';
import { scopeKey } from './wake-storage.mjs';
import { projectKey, mandateView, saveMandate, checkMandate, mandateError } from './project-mandates.mjs';
import { buildModelRequest, parseModelResponse } from './.wake-build/runner.mjs';

const STORE = createHash('sha256').update('hiexplore-shared-models-v1').digest('hex');
const idOK = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value);
const int = (value, min, max, label) => { if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${label}超出范围`); return value; };
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const day = () => new Date().toISOString().slice(0, 10);
const empty = () => ({ version: 1, models: {}, accounts: {}, grants: [], calls: [] });
const publicModel = ({ apiKey, ...model }) => ({ ...model, hasKey: !!apiKey });
const accountKey = owner => createHash('sha256').update(owner).digest('hex');
const wallet = (s, owner, modelId) => s.accounts[accountKey(owner)]?.balances[modelId];
const usedToday = (s, id) => s.calls.filter(c => c.modelId === id && c.day === day()).reduce((n, c) => n + (c.charged ?? c.reserved), 0);
const prepareMessages = messages => {
  if (!Array.isArray(messages) || !messages.length || messages.length > 100 || messages.some(m => !m || !['system', 'user', 'assistant'].includes(m.role) || typeof m.content !== 'string')) throw fail('仅支持纯文本对话');
  const prepared = messages.map(({ role, content }) => ({ role, content }));
  if (Buffer.byteLength(JSON.stringify(prepared)) > 120000) throw fail('上下文过长，请缩小任务范围');
  return prepared;
};
const isDashScopeURL = base => { try { return /(^|\.)dashscope(-intl)?\.aliyuncs\.com$/.test(new URL(base).hostname); } catch { return false; } };
/** 联网搜索：搜索结果会被塞进输入，输入 token 会暴涨；预留不够会被判「超额」并自动停用模型，所以单独多留一截。 */
export const SEARCH_INPUT_ALLOWANCE = 12000;
/** 搜索本身按次收费（百炼约 $10/千次），折成 token 计入该模型的额度，防止平台 Key 被白用 */
export const SEARCH_FEE_TOKENS = 1500;
// Shared by preflight and dispatch; keep the conservative reservation unchanged.
function reservationOf(s, body, messages) {
  const settings = s.models[body.modelId]; if (!settings?.enabled || !settings.apiKey) throw fail('共享模型尚未启用或已暂停');
  if (body.webSearch === true && !isDashScopeURL(settings.baseUrl)) throw fail('联网搜索目前只支持通义千问（百炼）模型');
  const maxTokens = Math.min(int(body.maxTokens ?? 2048, 1, 16384, '请求输出上限'), settings.maxOutputTokens);
  const reserved = Buffer.byteLength(JSON.stringify(messages)) * 2 + 2048 + maxTokens + (body.webSearch === true ? SEARCH_INPUT_ALLOWANCE + SEARCH_FEE_TOKENS : 0);
  return { settings, maxTokens, reserved };
}
function checkFunding(s, owner, body, messages) {
  const { settings, maxTokens, reserved } = reservationOf(s, body, messages);
  if (s.calls.length >= 1000000) throw fail('共享模型用量记录已达 100 万条上限，请由运维归档');
  // Uncertain calls keep their reservation in held; only the remaining available balance can fund new work.
  // Never retry the original request or freeze the entire account because a response was lost.
  const available = wallet(s, owner, body.modelId)?.available || 0;
  if (available < reserved) throw fail(`此模型额度不足：当前可用 ${available} Token，本次需预留 ${reserved} Token，还差 ${reserved - available} Token。预留是保守上限，不是实际费用；可缩小材料范围、换用有额度的模型或接入自有 API`, 402);
  if (usedToday(s, body.modelId) + reserved > settings.dailyTokens) throw fail(`此共享模型今日额度不足：剩余 ${Math.max(0, settings.dailyTokens - usedToday(s, body.modelId))} Token，本次需预留 ${reserved} Token；等待 UTC 次日重置或选择其他模型`, 429);
  if (s.calls.some(c => c.owner === owner && c.status === 'reserved')) throw fail('已有共享模型请求执行中，请等待返回', 429);
  return { settings, maxTokens, reserved };
}

/** One encrypted ledger and one serialization queue. Requires the wake server's single-process lock. */
export class SharedModels {
  constructor(storage, allowedHosts, fetcher, beforeSend) {
    this.storage = storage; this.allowedHosts = allowedHosts; this.fetcher = fetcher; this.beforeSend = beforeSend;
    this.queue = Promise.resolve(); this.active = new Set();
  }
  transaction(fn) {
    const next = this.queue.catch(() => {}).then(async () => {
      const stored = await this.storage.credentials(STORE);
      const s = stored.version ? stored : empty();
      const result = await fn(s);
      await this.storage.credentials(STORE, s);
      return result;
    });
    this.queue = next; return next;
  }
  async initialize() {
    await this.transaction(s => {
      for (const c of s.calls) if (c.status === 'reserved') { c.status = 'uncertain'; c.error = '后台重启，等待管理员核对供应商用量'; }
    });
  }
  async project(owner, projectId) {
    return this.transaction(s => mandateView(s, s.projects?.[projectKey(owner, projectId)]));
  }
  async projectForScope(key, context) {
    return this.transaction(s => {
      const m = Object.values(s.projects || {}).find(m => m.projectId === context.projectId && scopeKey(m.owner, context.projectId, context.branchId, context.scopeId) === key);
      return mandateView(s, m);
    });
  }
  async saveProject(owner, projectId, body) {
    return this.transaction(s => saveMandate(s, owner, projectId, body));
  }
  async projectAction(owner, projectId, body) {
    return this.transaction(s => {
      const m = s.projects?.[projectKey(owner, projectId)];
      if (!m || m.revision !== body.expectedRevision) throw mandateError('项目约定已变化，请刷新');
      if (!['resume', 'pause', 'stop', 'complete'].includes(body.action)) throw mandateError('项目操作无效');
      if (['completed', 'stopped'].includes(m.status)) throw mandateError('已结束的阶段需要确认新约定');
      if (body.action === 'complete' && (typeof body.note !== 'string' || !body.note.trim() || body.note.length > 2500)) throw mandateError('请记录验收依据，AI 不能自行宣布完成');
      if (body.action === 'resume') {
        checkMandate({ ...s, projects: { ...s.projects, [projectKey(owner, projectId)]: { ...m, status: 'active' } } }, owner, projectId);
      }
      if (m.history.length >= 300) throw mandateError('操作记录达到首版上限，请归档');
      m.status = { resume: 'active', pause: 'paused', stop: 'stopped', complete: 'completed' }[body.action];
      m.history.push({ action: body.action, revision: m.revision, at: Date.now(), actor: owner, ...(body.action === 'complete' ? { note: body.note.trim() } : {}) });
      return mandateView(s, m);
    });
  }
  async guardProject(owner, projectId, options) {
    return this.transaction(s => { checkMandate(s, owner, projectId, options); });
  }
  /** 运营数据用：模型调用记录（只读，不含内容） */
  /** 某个供应商域名下第一个开着的模型的 Key（比如录音转文字借用百炼 / 通义千问的 Key）。只给后台内部用，不对外返回 */
  async keyForHost(host) { return this.transaction(s => Object.values(s.models).find(m => m.enabled && m.apiKey && new URL(m.baseUrl).hostname === host)?.apiKey || ''); }
  async raw() { return this.transaction(s => ({ calls: s.calls.map(c => ({ owner: c.owner, modelId: c.modelId, status: c.status, at: c.at })) })); }
  async view(owner, admin = false) {
    return this.transaction(s => ({
      isAdmin: admin,
      models: Object.values(s.models).map(m => ({ ...publicModel(m), usedToday: usedToday(s, m.id) })),
      balances: walletView(s.accounts[accountKey(owner)]),
      calls: s.calls.filter(c => admin || c.owner === owner).slice(-100).reverse(),
      ...(admin ? { accounts: Object.values(s.accounts).map(a => ({ owner: a.owner, balances: walletView(a) })), grants: s.grants.slice(-100).reverse() } : {}),
    }));
  }
  async saveModel(body) {
    if (!idOK(body.id)) throw fail('模型标识仅允许字母、数字、下划线和短横线');
    const url = new URL(body.baseUrl);
    if (url.protocol !== 'https:' || !this.allowedHosts.has(url.hostname) || url.username || url.password || url.hash || url.search || (url.port && url.port !== '443')) throw fail('模型地址不在后台允许的 HTTPS 服务列表中');
    if (!['openai', 'openai-compatible', 'anthropic'].includes(body.provider)) throw fail('模型协议无效');
    if (typeof body.label !== 'string' || !body.label.trim() || body.label.length > 80 || typeof body.model !== 'string' || !body.model.trim() || body.model.length > 160) throw fail('请填写模型显示名称和供应商模型 ID');
    if (typeof body.enabled !== 'boolean') throw fail('启用状态无效');
    const baseUrl = url.toString().replace(/\/+$/, '');
    return this.transaction(s => {
      const old = s.models[body.id];
      if (!old && Object.keys(s.models).length >= 50) throw fail('首版最多配置 50 个共享模型');
      const sameTarget = old?.provider === body.provider && old?.baseUrl === baseUrl;
      const apiKey = typeof body.apiKey === 'string' && body.apiKey.trim() ? body.apiKey.trim() : sameTarget ? old.apiKey : '';
      if ((body.enabled && !apiKey) || apiKey.length > 4096) throw fail('开放模型前请填写 API Key；更改接口地址或协议后必须重新填写');
      const model = { id: body.id, label: body.label.trim(), provider: body.provider, baseUrl, model: body.model.trim(), apiKey, enabled: body.enabled,
        dailyTokens: int(body.dailyTokens, 0, 1e9, '模型每日 Token 上限'), maxOutputTokens: int(body.maxOutputTokens, 64, 16384, '单次输出 Token 上限'),
        // AI 钱包兑换价：每百万 Token 多少分钱。0 = 不能用钱包余额兑换（只能用分配的额度）
        priceCentsPerM: int(body.priceCentsPerM ?? old?.priceCentsPerM ?? 0, 0, 1e7, '钱包兑换价'),
        // 调度档位：daily 日常的活 / key 关键的活（动钱、对外发布、出错重做）；空 = 让系统按名字猜
        tier: ['daily', 'key'].includes(body.tier) ? body.tier : (body.tier === undefined ? old?.tier || '' : ''), updatedAt: Date.now() };
      s.models[body.id] = model; return { model: publicModel(model) };
    });
  }
  async starter(owner, modelId, tokens, pool) {
    return this.transaction(s => {
      const m = s.models[modelId];
      if (!m?.enabled || !m.apiKey) throw fail('所选模型未开放');
      const key = accountKey(owner);
      if (s.starters?.[key] || Object.values(s.accounts[key]?.balances || {}).some(b => b.granted > 0) || !tokens) return;
      const issued = Object.values(s.starters || {}).reduce((sum, n) => sum + n, 0);
      if (issued + tokens > pool) throw fail('后台探索体验额度已领完，请使用已有额度或自有 API', 402);
      s.starters ||= {}; s.starters[key] = tokens;
      const account = s.accounts[key] ||= { owner, balances: {} };
      account.balances[modelId] = { granted: tokens, available: tokens, spent: 0, held: 0 };
      s.grants.push({ id: `starter:${key}`, owner, modelId, tokens, note: '长期关注一次性体验额度', at: Date.now(), type: 'starter' });
    });
  }
  async grant(admin, body) {
    if (!idOK(body.requestId) || typeof body.owner !== 'string' || !body.owner.trim() || body.owner.length > 200 || typeof body.note !== 'string' || !body.note.trim() || body.note.length > 500) throw fail('请填写用户登录邮箱、分配备注和操作标识');
    const tokens = int(body.tokens, 1, 1e9, '增加的 Token'); const owner = body.owner.trim();
    return this.transaction(s => {
      const previous = s.grants.find(g => g.id === body.requestId);
      if (previous) {
        if (previous.owner !== owner || previous.modelId !== body.modelId || previous.tokens !== tokens || previous.note !== body.note.trim()) throw fail('操作标识已用于不同的额度分配', 409);
        return { grant: previous, duplicate: true };
      }
      if (!s.models[body.modelId]) throw fail('共享模型不存在');
      if (s.grants.length >= 10000) throw fail('额度记录已达首版上限，请先由运维归档');
      const key = accountKey(owner); const account = s.accounts[key] ||= { owner, balances: {} };
      const balance = account.balances[body.modelId] ||= { granted: 0, available: 0, spent: 0, held: 0 };
      int(balance.granted + tokens, 0, 1e12, '累计分配额度');
      balance.granted += tokens; balance.available += tokens;
      const grant = { id: body.requestId, owner, modelId: body.modelId, tokens, note: body.note.trim(), admin, at: Date.now(), type: 'manual-token-grant' };
      s.grants.push(grant); return { grant };
    });
  }
  /**
   * 这次请求还差多少 Token（给 AI 钱包自动兑换用）。不预留、不扣任何东西。
   * 模型没定钱包价（priceCentsPerM=0）就返回 null：这个模型不能用钱包余额。
   */
  async fundingGap(owner, body) {
    if (!idOK(body.modelId)) return null;
    let messages; try { messages = prepareMessages(body.messages); } catch { return null; }
    return this.transaction(s => {
      let r; try { r = reservationOf(s, body, messages); } catch { return null; }
      const price = s.models[body.modelId].priceCentsPerM || 0;
      if (!price) return null;
      const available = wallet(s, owner, body.modelId)?.available || 0;
      return { modelId: body.modelId, label: s.models[body.modelId].label, need: Math.max(0, r.reserved - available), priceCentsPerM: price };
    });
  }
  /** 钱包里扣了钱之后，把对应的 Token 记到这个模型的额度上。ref 幂等。 */
  async creditFromWallet(owner, modelId, tokens, ref, cents) {
    int(tokens, 1, 1e10, '兑换的 Token');
    return this.transaction(s => {
      const id = `wallet:${ref}`;
      const previous = s.grants.find(g => g.id === id);
      if (previous) return { grant: previous, duplicate: true };
      if (!s.models[modelId]) throw fail('共享模型不存在');
      if (s.grants.length >= 10000) throw fail('额度记录已达首版上限，请先由运维归档');
      const account = s.accounts[accountKey(owner)] ||= { owner, balances: {} };
      const balance = account.balances[modelId] ||= { granted: 0, available: 0, spent: 0, held: 0 };
      balance.granted += tokens; balance.available += tokens;
      const grant = { id, owner, modelId, tokens, cents, note: `AI 钱包兑换 ¥${(cents / 100).toFixed(2)}`, at: Date.now(), type: 'wallet-conversion' };
      s.grants.push(grant); return { grant };
    });
  }
  async settle(id, tokens, status, note, admin) {
    return this.transaction(s => {
      const call = s.calls.find(c => c.id === id); if (!call) throw fail('调用记录不存在');
      if (call.status !== 'reserved' && call.status !== 'uncertain') throw fail('该调用已经结算', 409);
      if (admin && (this.active.has(id) || call.status === 'reserved')) throw fail('请求仍在执行，不能人工结算', 409);
      int(tokens, 0, 1e9, '实际 Token');
      const balance = wallet(s, call.owner, call.modelId);
      balance.held -= call.reserved; balance.available += call.reserved - tokens; balance.spent += tokens;
      Object.assign(call, { charged: tokens, status, completedAt: Date.now(), note, ...(admin ? { reconciledBy: admin } : {}) });
      if (tokens > call.reserved) { s.models[call.modelId].enabled = false; call.overrun = true; }
      return { call };
    });
  }
  async reconcile(admin, body) {
    if (typeof body.note !== 'string' || !body.note.trim() || body.note.length > 500) throw fail('请填写核对供应商用量的依据');
    return this.settle(body.callId, body.tokens, 'reconciled', body.note.trim(), admin);
  }
  async preflight(owner, body, scope = {}) {
    if (!idOK(body.modelId)) throw fail('模型标识无效');
    const messages = prepareMessages(body.messages);
    return this.transaction(s => {
      const { reserved } = checkFunding(s, owner, body, messages);
      if (scope.projectId) checkMandate(s, owner, scope.projectId, { modelId: body.modelId, reserved, revision: scope.mandateRevision });
      return { requiredTokens: reserved, availableTokens: wallet(s, owner, body.modelId).available };
    });
  }
  async invoke(owner, body, scope = {}) {
    if (!idOK(body.requestId) || !idOK(body.modelId)) throw fail('请求标识或共享模型标识无效');
    const messages = prepareMessages(body.messages);
    const id = createHash('sha256').update(`${owner}:${body.requestId}`).digest('hex');
    // Conservative reservation, not a tokenizer or a promised invoice amount. Actual provider usage settles it.
    const reservation = await this.transaction(s => {
      if (s.calls.some(c => c.id === id)) throw fail('此请求已受理，不会重复调用或扣款；请查看使用记录', 409);
      const { settings, maxTokens, reserved } = checkFunding(s, owner, body, messages);
      const mandate = scope.projectId ? checkMandate(s, owner, scope.projectId, { modelId: body.modelId, reserved, revision: scope.mandateRevision }) : null;
      const balance = wallet(s, owner, body.modelId);
      balance.available -= reserved; balance.held += reserved;
      s.calls.push({ id, requestId: body.requestId, owner, modelId: body.modelId, model: settings.model, provider: settings.provider,
        reserved, status: 'reserved', day: day(), at: Date.now(), scope, ...(mandate ? { projectBudget: { revision: mandate.revision } } : {}) });
      this.active.add(id); return { settings: { ...settings }, maxTokens };
    }).catch(e => { throw Object.assign(e, { notSent: true }); });
    let dispatched = false;
    try {
      const webSearch = body.webSearch === true;
      const request = buildModelRequest(reservation.settings, messages, { maxTokens: reservation.maxTokens, jsonMode: body.jsonMode === true && !webSearch, webSearch });
      delete request.headers['anthropic-dangerous-direct-browser-access'];
      await this.beforeSend();
      if (scope.projectId) await this.guardProject(owner, scope.projectId, { revision: scope.mandateRevision });
      dispatched = true;
      const response = await this.fetcher(request.url, { method: 'POST', headers: request.headers, body: JSON.stringify(request.body), signal: AbortSignal.timeout(60000), redirect: 'error' });
      if (!response.ok) {
        const detail = providerError(await response.text().catch(() => ''), reservation.settings.apiKey);
        // 400/401/403/404/429 是供应商在处理前就拒绝了请求，不产生用量：直接按 0 结算，不再把预留额度卡在「待核对」里。
        // 5xx / 超时仍然保持待核对，因为供应商可能已经算过费。
        if ([400, 401, 403, 404, 429].includes(response.status)) {
          await this.settle(id, 0, 'rejected', `供应商拒绝请求 HTTP ${response.status}${detail ? '：' + detail : ''}，未产生用量`);
          throw Object.assign(fail(`模型供应商返回 HTTP ${response.status}${detail ? '：' + detail : ''}；未产生用量，已自动释放预留`, 502), { settledZero: true });
        }
        throw fail(`模型供应商返回 HTTP ${response.status}${detail ? '：' + detail : ''}；用量待核对`, 502);
      }
      const raw = await response.text(); if (raw.length > 1_000_000) throw fail('模型响应过大，用量待核对', 502);
      const data = JSON.parse(raw); const usage = providerUsage(data.usage, reservation.settings.provider);
      const searches = webSearch ? searchCount(data.usage) : 0;
      const settled = await this.settle(id, usage.total + searches * SEARCH_FEE_TOKENS, 'settled', searches ? `按供应商返回用量结算（含联网搜索 ${searches} 次，每次折 ${SEARCH_FEE_TOKENS} Token）` : '按供应商返回用量结算');
      const parsed = parseModelResponse(data, reservation.settings.provider);
      if (!parsed.content?.trim()) throw fail('模型没有返回正文；已按实际用量结算', 502);
      return { content: parsed.content.split(reservation.settings.apiKey).join('[REDACTED]'), usage: { prompt_tokens: usage.input, completion_tokens: usage.output }, callId: settled.call.id, ...(webSearch ? { sources: parsed.sources || [] } : {}) };
    } catch (e) {
      await this.transaction(s => {
        const call = s.calls.find(c => c.id === id);
        if (call.status !== 'reserved') return; // 已按 0 结算的拒绝请求等，不再改动
        if (dispatched) { call.status = 'uncertain'; call.error = '请求已发送，用量尚未确认；保留预留额度，不自动重试'; }
        else { const balance = wallet(s, owner, body.modelId); balance.held -= call.reserved; balance.available += call.reserved; Object.assign(call, { status: 'cancelled', charged: 0, completedAt: Date.now() }); }
      });
      throw Object.assign(fail(e.status ? e.message : '共享模型请求失败，用量状态见使用记录；不会自动重试', e.status || 502), { code: e.code, notSent: !dispatched });
    } finally { this.active.delete(id); }
  }
}
function walletView(account) { return account?.balances || {}; }
/** 供应商错误信息：只留短短一句，便于排查（去掉密钥） */
function providerError(raw, apiKey) {
  let msg = '';
  try { const d = JSON.parse(raw); msg = d.error?.message || d.message || d.error?.code || d.code || ''; } catch { msg = ''; }
  msg = String(msg || '').replace(/\s+/g, ' ').slice(0, 160);
  return apiKey ? msg.split(apiKey).join('[REDACTED]') : msg;
}
/** DashScope 原生接口在 usage.plugins.search.count 里报告搜索次数；拿不到就按 1 次算（宁可多记） */
function searchCount(u) {
  const n = u?.plugins?.search?.count;
  return Number.isSafeInteger(n) && n >= 0 && n <= 20 ? n : 1;
}
export function providerUsage(u, provider) {
  if (!u || typeof u !== 'object') throw fail('供应商没有返回 Token 用量，需人工核对', 502);
  const number = v => int(v, 0, 1e9, '供应商 Token 用量');
  if (provider === 'anthropic') {
    const input = number(u.input_tokens) + number(u.cache_creation_input_tokens ?? 0) + number(u.cache_read_input_tokens ?? 0);
    const output = number(u.output_tokens); return { input, output, total: input + output };
  }
  // DashScope 原生接口（联网搜索）用 input_tokens / output_tokens
  const input = number(u.prompt_tokens ?? u.input_tokens); const output = number(u.completion_tokens ?? u.output_tokens);
  const total = u.total_tokens === undefined ? input + output : number(u.total_tokens);
  if (total < input + output) throw fail('供应商用量字段不一致，需人工核对', 502);
  return { input, output: total - input, total };
}
