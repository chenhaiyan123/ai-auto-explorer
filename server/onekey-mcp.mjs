/**
 * 阿里云百炼 One Key MCP：一个百炼 API Key 调多家伙伴的 MCP 服务（1688、东方财富、得理、e签宝……）。
 * 协议：MCP Streamable HTTP（JSON-RPC over HTTP POST，响应可能是 JSON 也可能是 SSE）。
 *  - 地址从百炼控制台 MCP 广场的服务详情页复制，形如 https://dashscope.aliyuncs.com/api/v1/mcps/<服务>/mcp
 *  - 鉴权：Authorization: Bearer <百炼 API Key>；One Key 服务首次调用自动生效，按量后付费，计入百炼账单
 * 安全：只允许把 Key 发到 dashscope.aliyuncs.com，避免管理员填错地址把 Key 发给别人。
 */
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
export const MCP_PROTOCOL = '2025-03-26';

/** 只接受百炼的 Streamable HTTP 地址（/mcp 结尾）；旧版 /sse 地址要先在控制台升级协议 */
export function mcpUrlProblem(u) {
  let x; try { x = new URL(String(u || '').trim()); } catch { return '地址格式不对'; }
  if (x.protocol !== 'https:' || x.hostname !== 'dashscope.aliyuncs.com') return '只支持百炼的 MCP 地址（https://dashscope.aliyuncs.com/api/v1/mcps/…/mcp）';
  if (/\/sse$/.test(x.pathname)) return '这是旧版 SSE 地址：请在百炼控制台把这个 MCP 升级成 Streamable HTTP，再复制以 /mcp 结尾的地址';
  if (!/^\/api\/v1\/mcps\/[^/]{1,80}\/mcp$/.test(x.pathname)) return '地址要形如 https://dashscope.aliyuncs.com/api/v1/mcps/<服务名>/mcp';
  return '';
}
/** 从地址里取服务名当 id（只留安全字符） */
export const mcpIdOf = u => { try { return decodeURIComponent(new URL(u).pathname.split('/')[4] || '').replace(/[^\w.-]/g, '_').slice(0, 60); } catch { return ''; } };

/** 解析一次 JSON-RPC 响应：JSON 或 SSE（data: 行），按 id 取对应那条 */
export function parseRpcBody(text, contentType, id) {
  const pick = m => (Array.isArray(m) ? m.find(x => x && x.id === id) || null : m && (m.id === id || m.id === undefined) ? m : null);
  if (/text\/event-stream/i.test(contentType || '')) {
    for (const ev of String(text).split(/\r?\n\r?\n/)) {
      const data = ev.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).replace(/^ /, '')).join('\n');
      if (!data) continue;
      try { const hit = pick(JSON.parse(data)); if (hit && hit.id === id) return hit; } catch { /* 跳过不是 JSON 的事件 */ }
    }
    return null;
  }
  try { return pick(JSON.parse(text)); } catch { return null; }
}

/** 工具参数说明压缩成给 AI 看的一行：name*:string 说明 */
export function schemaBrief(schema) {
  const props = schema && typeof schema === 'object' && schema.properties && typeof schema.properties === 'object' ? schema.properties : {};
  const req = new Set(Array.isArray(schema?.required) ? schema.required : []);
  return Object.entries(props).slice(0, 12).map(([k, v]) => {
    const t = Array.isArray(v?.enum) ? v.enum.slice(0, 6).map(String).join('|') : String(v?.type || 'any');
    const d = String(v?.description || v?.title || '').replace(/\s+/g, ' ').slice(0, 60);
    return `${k}${req.has(k) ? '*' : ''}:${t}${d ? ` ${d}` : ''}`;
  }).join('; ');
}
/** 只留给 AI / 校验用得着的 schema 字段，避免把很大的 schema 存进配置 */
export function compactSchema(schema) {
  const props = schema && typeof schema === 'object' && schema.properties && typeof schema.properties === 'object' ? schema.properties : {};
  const out = {};
  for (const [k, v] of Object.entries(props).slice(0, 20)) out[String(k).slice(0, 60)] = { type: typeof v?.type === 'string' ? v.type : undefined, description: String(v?.description || '').slice(0, 160) || undefined, enum: Array.isArray(v?.enum) ? v.enum.slice(0, 20) : undefined };
  return { type: 'object', properties: out, required: (Array.isArray(schema?.required) ? schema.required : []).filter(k => k in out) };
}
/** 检查 AI 给的参数：必须是对象、不能太大、必填的要有、不认识的参数去掉 */
export function checkArgs(args, schema) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw fail('工具参数要是一个对象');
  const props = schema?.properties || {};
  const known = Object.keys(props);
  const out = known.length ? Object.fromEntries(Object.entries(args).filter(([k]) => known.includes(k))) : { ...args };
  for (const k of schema?.required || []) if (out[k] === undefined || out[k] === null || out[k] === '') throw fail(`缺少参数 ${k}`);
  if (JSON.stringify(out).length > 4000) throw fail('参数太长了');
  return out;
}

export class OneKeyMcp {
  /** keyFn：取百炼 API Key（异步）。Key 只放在请求头里，不写日志、不回给前端 */
  constructor(fetchImpl = fetch, keyFn = async () => '') { this.fetch = fetchImpl; this.keyFn = keyFn; this.sessions = new Map(); this.seq = 0; }
  async post(url, key, msg, sess, timeoutMs) {
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${key}` };
    if (sess?.id) headers['Mcp-Session-Id'] = sess.id;
    if (sess?.version) headers['MCP-Protocol-Version'] = sess.version;
    const r = await this.fetch(url, { method: 'POST', headers, body: JSON.stringify(msg), signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
    return { r, text: await r.text() };
  }
  static httpError(r, text) {
    if (r.status === 401 || r.status === 403) return fail('百炼 API Key 无效，或这个账号没开通这个 MCP 服务', 502);
    if (r.status === 429) return fail('MCP 调用太频繁或免费额度用完了，稍后再试', 429);
    let why = ''; try { const b = JSON.parse(text); why = b.message || b.error?.message || b.error || ''; } catch { why = ''; }
    return fail(`MCP 服务出错（HTTP ${r.status}）${why ? `：${String(why).slice(0, 150)}` : ''}`, 502);
  }
  async session(url, key, fresh) {
    const old = this.sessions.get(url);
    if (old && !fresh && Date.now() - old.at < 10 * 60000) return old;
    const id = ++this.seq;
    const { r, text } = await this.post(url, key, { jsonrpc: '2.0', id, method: 'initialize', params: { protocolVersion: MCP_PROTOCOL, capabilities: {}, clientInfo: { name: 'hiexplore', version: '1.0' } } }, null, 20000);
    if (!r.ok) throw OneKeyMcp.httpError(r, text);
    const m = parseRpcBody(text, r.headers.get('content-type'), id);
    if (!m || m.error) throw fail(`MCP 初始化失败：${String(m?.error?.message || '返回格式不对').slice(0, 150)}`, 502);
    const sess = { id: r.headers.get('mcp-session-id') || '', version: m.result?.protocolVersion || MCP_PROTOCOL, at: Date.now(), server: m.result?.serverInfo || null };
    await this.post(url, key, { jsonrpc: '2.0', method: 'notifications/initialized' }, sess, 10000).catch(() => {});
    this.sessions.set(url, sess);
    return sess;
  }
  async request(url, method, params, timeoutMs = 60000) {
    const bad = mcpUrlProblem(url); if (bad) throw fail(bad);
    const key = await this.keyFn();
    if (!key) throw fail('还没有百炼 API Key（管理员在后台填，或在「共享模型」里开通通义千问）', 503);
    for (let attempt = 0; attempt < 2; attempt++) {
      const sess = await this.session(url, key, attempt > 0);
      const id = ++this.seq;
      const { r, text } = await this.post(url, key, { jsonrpc: '2.0', id, method, params }, sess, timeoutMs);
      // 会话过期：重新握手一次
      if ((r.status === 404 || r.status === 400) && sess.id && attempt === 0) { this.sessions.delete(url); continue; }
      if (!r.ok) throw OneKeyMcp.httpError(r, text);
      const m = parseRpcBody(text, r.headers.get('content-type'), id);
      if (!m) throw fail('MCP 返回格式不对', 502);
      if (m.error) throw fail(`MCP 报错：${String(m.error.message || m.error.code || '').slice(0, 200)}`, 502);
      return m.result;
    }
    throw fail('MCP 会话建立不起来', 502);
  }
  async listTools(url) {
    const tools = []; let cursor;
    for (let i = 0; i < 5; i++) {
      const r = await this.request(url, 'tools/list', cursor ? { cursor } : {}, 30000);
      tools.push(...(Array.isArray(r?.tools) ? r.tools : []));
      cursor = r?.nextCursor; if (!cursor) break;
    }
    return tools.filter(t => t && typeof t.name === 'string').slice(0, 60).map(t => ({ name: t.name.slice(0, 80), description: String(t.description || '').replace(/\s+/g, ' ').slice(0, 400), inputSchema: compactSchema(t.inputSchema) }));
  }
  async callTool(url, name, args) {
    const r = await this.request(url, 'tools/call', { name, arguments: args }, 90000);
    const text = (Array.isArray(r?.content) ? r.content : []).map(c => (c?.type === 'text' ? c.text : c?.type === 'resource' ? c.resource?.text || '' : c?.type ? `[${c.type}]` : '')).join('\n').trim();
    if (r?.isError) throw fail(`工具报错：${text.slice(0, 300) || '没有说明'}`, 502);
    const structured = r?.structuredContent ?? null;
    if (!text && !structured) throw fail('工具没有返回内容', 502);
    return { text: text.slice(0, 20000), structured: structured && JSON.stringify(structured).length <= 20000 ? structured : null };
  }
}
