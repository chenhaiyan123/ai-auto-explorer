import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isPseudoOwner } from './identity-login.mjs';
import { parseRpcBody } from './onekey-mcp.mjs';

// 与站内可购买的 services 分开。这里没有报价承诺、钱包扣款或通用 HTTP/MCP 转发。
const catalog = JSON.parse(await readFile(new URL('../services/physical-services.json', import.meta.url), 'utf8'));
const hash = value => createHash('sha256').update(value).digest('hex');
const accountKey = owner => hash('market-physical-v1:' + owner);
const canSubmit = actor => !actor.agent && !actor.anonymous && !isPseudoOwner(actor.owner)
  && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(actor.owner) && actor.owner.length <= 254;
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const invalid = () => fail('服务商未返回有效结果，请稍后再试', 502);
const isObject = x => x && typeof x === 'object' && !Array.isArray(x);
const clip = (x, max = 120) => typeof x === 'string' ? x.trim().slice(0, max) : '';
function field(x, max = 200) {
  if (typeof x !== 'string' || !x.trim() || x.length > max || /[\x00-\x1f\x7f]/.test(x)) throw fail('请检查必填参数和长度');
  return x.trim();
}
function identifier(x) {
  const id = field(x);
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw fail('编号只能包含字母、数字、下划线和短横线');
  return id;
}
function choose(x, values) {
  if (!values.includes(x)) throw fail('请选择有效的参数');
  return x;
}
function coordinate(x, max) {
  if (!['number', 'string'].includes(typeof x) || !/^-?\d+(\.\d+)?$/.test(String(x)) || Math.abs(Number(x)) > max) throw fail('请填写有效经纬度');
  return Number(x);
}
function price(amount, currency) {
  if (!Number.isSafeInteger(amount) || amount < 0 || typeof currency !== 'string' || !/^[a-z]{3}$/i.test(currency)) throw invalid();
  const code = currency.toUpperCase();
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency: code }).resolvedOptions().maximumFractionDigits;
  return code + ' ' + (amount / 10 ** digits).toFixed(digits);
}
const statusRow = data => {
  if (!clip(data.status)) throw invalid();
  return [{ status: clip(data.status), eta: clip(data.dropoff_eta) }];
};

export class PhysicalServices {
  constructor(storage, fetchImpl = fetch) {
    this.storage = storage;
    this.fetch = fetchImpl;
    this.writes = Promise.resolve();
    this.hits = new Map();
    this.uberTokens = new Map();
  }

  async view(actor, authorized) {
    const accounts = authorized ? await this.storage.credentials(accountKey(actor.owner)) : {};
    return catalog.map(({ id, provider, title, category, url, mode, queries, credentials }) => ({
      id, provider, title, category, url, mode,
      ...(queries && { queries, canQuery: authorized && (!credentials || !!accounts[id]) }),
      ...(id === 'humantask' && { canSubmit: canSubmit(actor) }),
      ...(authorized && credentials && { configured: !!accounts[id], environment: accounts[id]?.environment }),
    }));
  }

  // 密钥按登录账号单独加密，不放在市场订单、项目或可读目录内。只允许本人替换或清除整组凭据。
  configure(actor, input) {
    if (actor.agent || actor.anonymous) throw fail('只有登录用户本人能管理第三方账号', 403);
    const service = catalog.find(x => x.id === input?.service);
    if (!service?.credentials || input.confirmed !== true) throw fail('请选择要连接的服务并确认');
    const id = service.id;
    const credentials = input.disconnect === true ? null : Object.fromEntries(service.credentials.map(key => {
      const value = field(input.credentials?.[key], 2048);
      if (key === 'environment') choose(value, ['sandbox', 'production']);
      else if (key === 'customerId' || key === 'partnerId') identifier(value);
      else if (!/^[\x21-\x7e]+$/.test(value)) throw fail('凭据格式不正确');
      return [key, value];
    }));
    return this.write(async () => {
      const key = accountKey(actor.owner);
      const saved = await this.storage.credentials(key);
      if (credentials) saved[id] = credentials;
      else delete saved[id];
      await this.storage.credentials(key, saved);
      if (id === 'uber-direct') this.uberTokens.delete(actor.owner);
      return { service: id, configured: !!credentials };
    });
  }

  write(fn) {
    const next = this.writes.catch(() => {}).then(fn);
    this.writes = next;
    return next;
  }

  async request(url, options = {}, rpc = false) {
    let res, text;
    try {
      res = await this.fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(8500) });
      if (res.ok) {
        const chunks = [];
        let size = 0;
        for await (const chunk of res.body) {
          size += chunk.length;
          if (size > 512000) throw invalid();
          chunks.push(chunk);
        }
        text = Buffer.concat(chunks).toString('utf8');
      } else await res.body?.cancel();
    } catch { throw fail('暂时连不上服务商，请稍后再试', 502); }
    // 第三方原始错误可能回显密钥、地址等，不能传给客户端。
    if ([401, 403].includes(res.status)) throw fail('服务商拒绝授权，请核对账号、密钥和开通范围', 502);
    if (res.status === 429) throw fail('服务商请求过于频繁，请稍后再试', 429);
    if (!res.ok) throw fail(`服务商查询失败（HTTP ${res.status}），请检查参数及服务范围`, 502);
    try {
      const data = rpc ? parseRpcBody(text, res.headers.get('content-type'), 1) : JSON.parse(text);
      if (!isObject(data)) throw invalid();
      return data;
    } catch { throw invalid(); }
  }

  async query(owner, input) {
    const service = catalog.find(x => x.id === input?.service);
    const action = service?.queries?.find(x => x.id === input.action);
    const args = input?.args ?? {};
    if (!action || !isObject(args) || Object.keys(args).some(k => !action.fields.includes(k))) throw fail('不支持该查询或参数');
    const now = Date.now();
    if (this.hits.size > 1000) for (const [key, h] of this.hits) if (h.until < now) this.hits.delete(key);
    const hit = this.hits.get(owner);
    if (!hit || hit.until < now) this.hits.set(owner, { until: now + 60000, count: 1 });
    else if (++hit.count > 30) throw fail('查询过于频繁，请一分钟后再试', 429);
    const auth = service.credentials && (await this.storage.credentials(accountKey(owner)))[service.id];
    if (service.credentials && !auth) throw fail('请先在服务广场连接自己的第三方账号', 409);

    let rows;
    switch (service.id) {
      case 'sculpteo': rows = await this.sculpteo(args); break;
      case 'uber-direct': rows = await this.uber(owner, auth, action.id, args); break;
      case 'serve-robotics': rows = await this.serve(auth, action.id, args); break;
      case 'rentahuman': rows = await this.rent(auth, args); break;
      case 'prolific': rows = await this.prolific(auth, args); break;
      case 'humantask': rows = await this.humanCapabilities(); break;
      default: throw fail('尚未开放该接口');
    }
    return { service: service.id, action: action.id, rows, environment: auth?.environment, queriedAt: Date.now() };
  }

  async sculpteo(args) {
    const quantity = String(args.quantity ?? '1');
    if (!/^[1-9]\d{0,3}$/.test(quantity)) throw fail('数量须为 1–9999 的整数');
    const params = new URLSearchParams({
      uuid: identifier(args.uuid), quantity, unit: choose(args.unit, ['mm', 'cm', 'm', 'in', 'ft', 'yd']),
      currency: choose(args.currency ?? 'EUR', ['EUR', 'USD', 'GBP']),
    });
    if (args.material) params.set('productname', identifier(args.material));
    const data = await this.request('https://www.sculpteo.com/en/api/design/3D/price_by_uuid/?' + params);
    const body = data.body;
    if (data.error?.id || !body?.success || !clip(body.price?.total_cost)) throw fail('未取得报价，请核对模型编号、尺寸单位和材料代码', 502);
    return [{ total: clip(body.price.total_cost), unitPrice: clip(body.price.unit_price), eta: clip(body.delivery?.receipt_date), warning: clip(body.warning || data.warning, 300) }];
  }

  async uber(owner, auth, action, args) {
    const tracking = action === 'track';
    const path = tracking ? 'deliveries/' + identifier(args.deliveryId) : 'delivery_quotes';
    const body = tracking ? undefined : JSON.stringify({ pickup_address: field(args.pickup, 500), dropoff_address: field(args.dropoff, 500) });
    const account = hash(JSON.stringify(auth));
    let token = this.uberTokens.get(owner);
    if (token?.account !== account || token.until <= Date.now()) {
      const data = await this.request('https://auth.uber.com/oauth/v2/token', {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: auth.clientId, client_secret: auth.clientSecret, grant_type: 'client_credentials', scope: 'eats.deliveries' }).toString(),
      });
      if (!clip(data.access_token)) throw invalid();
      token = { account, value: data.access_token, until: Date.now() + Math.min(3600000, (Number(data.expires_in) - 60) * 1000 || 0) };
      if (this.uberTokens.size >= 500) this.uberTokens.delete(this.uberTokens.keys().next().value);
      this.uberTokens.set(owner, token);
    }
    try {
      const data = await this.request(`https://api.uber.com/v1/customers/${auth.customerId}/${path}`, {
        method: tracking ? 'GET' : 'POST', body, headers: { Authorization: 'Bearer ' + token.value, 'Content-Type': 'application/json' },
      });
      return tracking ? statusRow(data) : [{ fee: price(data.fee, data.currency_type || data.currency), eta: clip(data.dropoff_eta), expires: clip(data.expires) }];
    } catch (e) { this.uberTokens.delete(owner); throw e; }
  }

  async serve(auth, action, args) {
    const host = auth.environment === 'production' ? 'api.prod.serverobotics.com' : 'api.sandbox.serverobotics.com';
    const path = action === 'track' ? 'jobs/' + identifier(args.jobId)
      : `robots/nearby_count?lat=${coordinate(args.lat, 90)}&lng=${coordinate(args.lng, 180)}`;
    const data = await this.request(`https://${host}/v2/partners/${auth.partnerId}/${path}`, { headers: { 'X-API-Key': auth.apiKey } });
    if (action === 'track') return statusRow(data);
    if (!Number.isSafeInteger(data.count) || data.count < 0) throw invalid();
    return [{ robots: data.count, radius: Number.isFinite(data.radius_m) ? data.radius_m : '' }];
  }

  async rent(auth, args) {
    const params = new URLSearchParams({ skill: field(args.skill), limit: '5' });
    if (args.city) params.set('city', field(args.city, 100));
    const data = await this.request('https://rentahuman.ai/api/v2/humans?' + params, { headers: { 'X-API-Key': auth.apiKey } });
    if (!Array.isArray(data.data)) throw invalid();
    return data.data.slice(0, 5).map(person => {
      if (!clip(person?.name)) throw invalid();
      return { name: clip(person.name), headline: clip(person.headline), city: clip(person.location?.city),
        rate: person.hourlyRate?.amount != null ? price(person.hourlyRate.amount, person.hourlyRate.currency) : '',
        profile: /^[a-zA-Z0-9_-]{1,200}$/.test(person.id || '') ? 'https://rentahuman.ai/humans/' + person.id : '' };
    });
  }

  async prolific(auth, args) {
    const data = await this.request(`https://api.prolific.com/api/v1/studies/${identifier(args.studyId)}/submissions/counts/`, { headers: { Authorization: 'Token ' + auth.token } });
    if (!Number.isSafeInteger(data.TOTAL) || data.TOTAL < 0) throw invalid();
    return [Object.fromEntries(['TOTAL', 'APPROVED', 'AWAITING REVIEW', 'ACTIVE', 'REJECTED', 'RETURNED', 'RESERVED', 'TIMED-OUT', 'SCREENED OUT']
      .filter(key => Number.isSafeInteger(data[key]) && data[key] >= 0).map(key => [key, data[key]]))];
  }

  async humanRequest(name, args) {
    const reply = await this.request('https://umtbusfjlbbywpqrehnl.supabase.co/functions/v1/mcp', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    }, true);
    if (reply.id !== 1 || reply.error || reply.result?.isError) throw invalid();
    try { return JSON.parse(reply.result.content.find(c => c.type === 'text').text); } catch { throw invalid(); }
  }

  async humanCapabilities() {
    const data = await this.humanRequest('get_capabilities', {});
    if (!Array.isArray(data?.capabilities)) throw invalid();
    return data.capabilities.slice(0, 20).map(item => ({ task: clip(item?.task_type), description: clip(item?.description, 300), fulfillment: clip(data.fulfillment) }));
  }

  // 只受理本人逐次确认的请求，不能通过 physical_query 发起。发送前记下请求摘要，
  // 即使上游超时，也不自动重发或声称已经派工。账本不保存地址、邮箱或正文。
  async submitHumanTask(actor, input) {
    if (!canSubmit(actor)) throw fail('仅限邮箱登录的用户本人送审', 403);
    if (input?.confirmed !== true || field(input.email, 320).toLowerCase() !== actor.owner.toLowerCase()) throw fail('请确认送审并填写当前登录邮箱');
    const ref = identifier(input.requestId);
    const task = {
      task_type: choose(input.type, ['on_site_photos', 'store_stock_check', 'property_verification', 'custom_task']),
      location: field(input.location, 500),
      instructions: field(typeof input.instructions === 'string' ? input.instructions.replace(/\s+/g, ' ') : '', 5000),
      evidence_required: choose(input.evidence, ['photos', 'video', 'written_notes', 'receipt']),
    };
    if (task.location.length < 2 || task.instructions.length < 10) throw fail('请补充地点与任务说明（至少 10 个字符）');
    const key = hash('market-humantask-v1:' + actor.owner);
    const digest = hash(JSON.stringify(task));
    const prior = await this.write(async () => {
      const entries = (await this.storage.credentials(key)).entries || [];
      const old = entries.find(x => x.ref === ref);
      if (old && old.digest !== digest) throw fail('这次请求已提交过，请先核实原请求', 409);
      if (old) return old;
      if (entries.some(x => x.digest === digest && Date.now() - x.at < 3600000)) throw fail('相同任务已送出过，请先核对回执，避免重复提交', 409);
      if (entries.filter(x => Date.now() - x.at < 3600000).length >= 10) throw fail('送审过于频繁，请稍后再试', 429);
      entries.unshift({ ref, digest, at: Date.now(), received: false });
      await this.storage.credentials(key, { entries: entries.slice(0, 100) });
    });
    if (prior) return { ref, received: prior.received };
    let received = false;
    try {
      const data = await this.humanRequest('create_human_task', {
        ...task, evidence_required: [task.evidence_required, 'timestamp'], requester_email: actor.owner,
        agent_client: 'HiExplore', external_reference: ref,
      });
      received = !data?.error && data?.success !== false && data?.ok !== false &&
        (data?.ok === true || data?.success === true || !!clip(data?.task_id));
    } catch { /* 无法判断对方是否已受理，不能重试写入 */ }
    if (received) await this.write(async () => {
      const saved = await this.storage.credentials(key);
      const entry = saved.entries.find(x => x.ref === ref);
      if (entry) entry.received = true;
      await this.storage.credentials(key, saved);
    });
    return { ref, received };
  }
}
