import test from 'node:test';
import assert from 'node:assert/strict';
import { OneKeyMcp, mcpUrlProblem, mcpIdOf, parseRpcBody, checkArgs, schemaBrief } from '../server/onekey-mcp.mjs';
import { PlatformServices } from '../server/platform-services.mjs';

const URL1 = 'https://dashscope.aliyuncs.com/api/v1/mcps/alibaba-1688/mcp';
const sse = obj => new Response(`event: message\ndata: ${JSON.stringify(obj)}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
function fakeServer() {
  const log = [];
  let sessions = 0;
  const f = async (url, opts) => {
    const b = JSON.parse(opts.body);
    log.push({ url, method: b.method, auth: opts.headers.Authorization, session: opts.headers['Mcp-Session-Id'], args: b.params?.arguments });
    if (opts.headers.Authorization !== 'Bearer ds-key') return new Response('{"message":"bad key"}', { status: 401 });
    if (b.method === 'initialize') { sessions++; return new Response(JSON.stringify({ jsonrpc: '2.0', id: b.id, result: { protocolVersion: '2025-03-26', serverInfo: { name: '1688' } } }), { headers: { 'content-type': 'application/json', 'mcp-session-id': `s${sessions}` } }); }
    if (b.method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (f.expire && opts.headers['Mcp-Session-Id'] === 's1') { f.expire = false; return new Response('', { status: 404 }); }
    if (b.method === 'tools/list') return sse({ jsonrpc: '2.0', id: b.id, result: { tools: [{ name: 'search_offers', description: '按关键词查 1688 货源和批发价', inputSchema: { type: 'object', properties: { keyword: { type: 'string', description: '商品关键词' }, page: { type: 'number' } }, required: ['keyword'] } }] } });
    if (b.method === 'tools/call') {
      if (b.params.arguments.keyword === '坏') return sse({ jsonrpc: '2.0', id: b.id, result: { isError: true, content: [{ type: 'text', text: '上游超时' }] } });
      return sse({ jsonrpc: '2.0', id: b.id, result: { content: [{ type: 'text', text: `找到 20 家「${b.params.arguments.keyword}」，批发价 ¥3.2–8.5` }] } });
    }
    return new Response('{}', { status: 400 });
  };
  f.log = log;
  return f;
}
function memStorage() { let v = null; return { credentials: async (_k, nv) => { if (nv !== undefined) { v = JSON.parse(JSON.stringify(nv)); return; } return v && JSON.parse(JSON.stringify(v)); } }; }
function fakeBilling() {
  const b = { spent: [], refunded: [] };
  b.spendWallet = async (owner, cents, ref) => { if (b.broke) throw Object.assign(new Error('余额不足'), { status: 402 }); b.spent.push({ owner, cents, ref }); };
  b.refundWallet = async (owner, ref) => { b.refunded.push({ owner, ref }); };
  return b;
}

test('只接受百炼的 /mcp 地址', () => {
  assert.equal(mcpUrlProblem(URL1), '');
  assert.match(mcpUrlProblem('https://evil.example.com/api/v1/mcps/x/mcp'), /只支持百炼/);
  assert.match(mcpUrlProblem('https://dashscope.aliyuncs.com/api/v1/mcps/x/sse'), /旧版 SSE/);
  assert.match(mcpUrlProblem('http://dashscope.aliyuncs.com/api/v1/mcps/x/mcp'), /只支持百炼/);
  assert.equal(mcpIdOf(URL1), 'alibaba-1688');
});

test('解析 JSON 和 SSE 响应', () => {
  assert.deepEqual(parseRpcBody('{"jsonrpc":"2.0","id":3,"result":{"a":1}}', 'application/json', 3).result, { a: 1 });
  assert.equal(parseRpcBody('data: {"jsonrpc":"2.0","method":"note"}\n\ndata: {"jsonrpc":"2.0","id":5,"result":{"ok":true}}\n\n', 'text/event-stream', 5).result.ok, true);
  assert.equal(parseRpcBody('data: oops\n\n', 'text/event-stream', 1), null);
});

test('参数校验和给 AI 看的参数说明', () => {
  const schema = { properties: { keyword: { type: 'string', description: '关键词' }, page: { type: 'number' } }, required: ['keyword'] };
  assert.deepEqual(checkArgs({ keyword: '晾衣架', hack: 1 }, schema), { keyword: '晾衣架' });
  assert.throws(() => checkArgs({ page: 1 }, schema), /缺少参数 keyword/);
  assert.throws(() => checkArgs('x', schema), /对象/);
  assert.equal(schemaBrief(schema), 'keyword*:string 关键词; page:number');
});

test('握手、列工具、调工具；会话过期自动重连', async () => {
  const f = fakeServer();
  const c = new OneKeyMcp(f, async () => 'ds-key');
  const tools = await c.listTools(URL1);
  assert.equal(tools[0].name, 'search_offers');
  assert.deepEqual(tools[0].inputSchema.required, ['keyword']);
  assert.equal(f.log[0].method, 'initialize');
  assert.equal(f.log[2].session, 's1');
  f.expire = true;
  const r = await c.callTool(URL1, 'search_offers', { keyword: '晾衣架' });
  assert.match(r.text, /20 家/);
  assert.equal(f.log.at(-1).session, 's2');
  await assert.rejects(c.callTool(URL1, 'search_offers', { keyword: '坏' }), /工具报错：上游超时/);
  await assert.rejects(new OneKeyMcp(f, async () => 'wrong').listTools(URL1), /Key 无效/);
  await assert.rejects(new OneKeyMcp(f, async () => '').listTools(URL1), /还没有百炼 API Key/);
});

test('平台服务：管理员配置 → 检测 → AI 按次扣费调用，失败退回', async () => {
  const f = fakeServer(), billing = fakeBilling();
  const ps = new PlatformServices(memStorage(), billing, f, {}, { dashscopeKey: async () => 'ds-key' });
  await assert.rejects(ps.configure({ mcp: [{ url: 'https://x.com/api/v1/mcps/a/mcp', cents: 50, enabled: true }] }), /只支持百炼/);
  let cfg = await ps.configure({ mcp: [{ url: URL1, label: '1688 货源比价', cents: 50, enabled: true }, { url: URL1, label: '重复', cents: 1 }] });
  assert.equal(cfg.mcp.length, 1);
  assert.equal(cfg.mcpKey, true);
  assert.equal((await ps.catalog()).mcp.length, 0, '没检测过（没有工具）的不给 AI 用');
  const probed = await ps.mcpProbe({ id: 'alibaba-1688' });
  assert.deepEqual(probed.tools, ['search_offers']);
  const cat = await ps.catalog();
  assert.equal(cat.mcp[0].cents, 50);
  assert.match(cat.mcp[0].tools[0].params, /keyword\*/);
  assert.equal(JSON.stringify(cat).includes('dashscope.aliyuncs.com'), false, '目录里不暴露地址');

  const r = await ps.mcpCall('u@a.com', { server: 'alibaba-1688', tool: 'search_offers', args: { keyword: '晾衣架' }, requestId: 'r1' });
  assert.equal(r.chargedCents, 50);
  assert.match(r.result.text, /批发价/);
  assert.equal(billing.spent[0].ref, 'svc-mcp_alibaba-1688-r1');
  await assert.rejects(ps.mcpCall('u@a.com', { server: 'alibaba-1688', tool: 'search_offers', args: { keyword: '坏' }, requestId: 'r2' }), /上游超时/);
  assert.equal(billing.refunded[0].ref, 'svc-mcp_alibaba-1688-r2');
  await assert.rejects(ps.mcpCall('u@a.com', { server: 'alibaba-1688', tool: 'delete_all', args: {} }), /没有 delete_all/);
  await assert.rejects(ps.mcpCall('u@a.com', { server: 'nope', tool: 'x', args: {} }), /没开通/);

  // 改了价格、关掉：重新保存时工具列表保留；关掉后 AI 看不到也调不了
  cfg = await ps.configure({ mcp: [{ url: URL1, label: '1688 货源比价', cents: 80, enabled: false }] });
  assert.deepEqual(cfg.mcp[0].tools, ['search_offers']);
  assert.equal((await ps.catalog()).mcp.length, 0);
  await assert.rejects(ps.mcpCall('u@a.com', { server: 'alibaba-1688', tool: 'search_offers', args: { keyword: 'x' } }), /没开通/);
});
