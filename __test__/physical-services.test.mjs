import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createWakeServer } from '../server/wake-server.mjs';

const alice = 'alice@example.test', bob = 'bob@example.test';
async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'hiexplore-physical-'));
  const calls = [];
  let upstream = () => { throw new Error('Unexpected network request'); };
  const app = await createWakeServer({
    env: { WAKE_DATA_DIR: dir, WAKE_MASTER_KEY: randomBytes(32).toString('base64'), WAKE_AUTH_API: 'https://auth.example.test', WAKE_HOST: '127.0.0.1' },
    fetch: async (url, opts) => {
      if (url === 'https://auth.example.test/auth/me') return Response.json({ email: opts.headers.Authorization.slice(7) });
      calls.push({ url, ...opts });
      return upstream(url, opts);
    },
  });
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const call = async (who, route, method = 'GET', body) => {
    const res = await fetch('http://127.0.0.1:' + app.server.address().port + '/market' + route, {
      method, headers: { ...(who && { Authorization: 'Bearer ' + who }), 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    return { status: res.status, ...(await res.json()) };
  };
  const query = (who, service, action, args = {}) => call(who, '/physical/query', 'POST', { service, action, args });
  const configure = (who, service, credentials) => call(who, '/physical/account', 'PUT', { service, confirmed: true, ...(credentials ? { credentials } : { disconnect: true }) });
  return { call, query, configure, calls, dir, respond: fn => { upstream = fn; } };
}

test('physical directory is public and separate from listings, escrow and provider counts', async t => {
  const { call, query, calls } = await fixture(t);
  const state = await call(null, '/state');
  assert.equal(state.physicalServices.length, 12);
  assert.equal(new Set(state.physicalServices.map(s => s.id)).size, 12);
  assert.equal(state.stats.providers, 0);
  assert.deepEqual(state.services, []);
  assert.equal(state.deviceControl, false);
  assert.equal(state.physicalServices.some(s => s.canQuery || 'configured' in s), false);
  assert.equal((await query(null, 'humantask', 'capabilities')).status, 401);
  for (const service of state.physicalServices) {
    assert.equal(new URL(service.url).protocol, 'https:');
    assert.equal((await query(alice, service.id, 'create_order')).status, 400);
    if (service.mode !== 'api') assert.equal(service.queries, undefined);
  }
  assert.equal(calls.length, 0);
  assert.equal((await call(alice, '/state')).orders.length, 0);
});

test('private account keys are sealed, write only and restricted to explicit read-only agent grants', async t => {
  const { call, query, configure, dir, respond, calls } = await fixture(t);
  const secret = 'prolific-private-key';
  const config = await configure(alice, 'prolific', { token: secret });
  assert.equal(config.configured, true);
  const get = async who => (await call(who, '/state')).physicalServices.find(s => s.id === 'prolific');
  assert.equal((await get(alice)).canQuery, true);
  assert.equal((await get(bob)).configured, false);
  assert.equal((await get(null)).configured, undefined);
  assert.equal(JSON.stringify([config, await call(alice, '/state')]).includes(secret), false);
  for (const file of await readdir(dir)) assert.equal((await readFile(path.join(dir, file)).catch(() => Buffer.alloc(0))).includes(secret), false);
  const ask = who => query(who, 'prolific', 'counts', { studyId: 'study-1' });
  const restricted = await call(alice, '/tokens', 'POST', { name: 'Legacy', permissions: ['order_commit'] });
  const agent = await call(alice, '/tokens', 'POST', { name: 'Query', permissions: ['physical_query'] });
  assert.equal((await get(restricted.token)).configured, undefined);
  assert.equal((await ask(restricted.token)).status, 403);
  assert.equal((await ask(bob)).status, 409);
  assert.equal((await configure(agent.token, 'prolific')).status, 403);
  assert.equal((await query(alice, 'prolific', 'counts', { studyId: '../../private' })).status, 400);
  assert.equal(calls.length, 0);
  respond(() => Response.json({ TOTAL: 9, APPROVED: 4, 'AWAITING REVIEW': 0, participant_id: 'sensitive' }));
  assert.deepEqual((await ask(agent.token)).rows, [{ TOTAL: 9, APPROVED: 4, 'AWAITING REVIEW': 0 }]);
  assert.equal(calls[0].url, 'https://api.prolific.com/api/v1/studies/study-1/submissions/counts/');
  assert.equal(calls[0].headers.Authorization, 'Token ' + secret);
  assert.equal(calls[0].redirect, 'error');
  assert.equal((await call(alice, '/tokens/' + agent.id + '/revoke', 'POST', {})).status, 200);
  assert.equal((await ask(agent.token)).status, 401);
  respond(() => new Response(secret, { status: 401 }));
  const failure = await ask(alice);
  assert.equal(failure.status, 502);
  assert.ok(!JSON.stringify(failure).includes(secret));
  assert.equal((await configure(alice, 'prolific')).configured, false);
  assert.equal((await ask(alice)).status, 409);
});

test('Sculpteo price by UUID honors design units, checks business errors and never creates orders', async t => {
  const { calls, query, respond, call } = await fixture(t);
  const args = { uuid: 'abc-123', unit: 'mm', currency: 'USD', material: 'white_plastic', quantity: '2' };
  const ask = extra => query(alice, 'sculpteo', 'quote', { ...args, ...extra });
  for (const bad of [{ uuid: 'bad?other' }, { quantity: '-1' }, { unit: 'ounces' }, { url: 'https://example.test' }])
    assert.equal((await ask(bad)).status, 400);
  assert.equal(calls.length, 0);
  respond(() => Response.json({ body: { success: true, price: { total_cost: '$30', unit_price: '$15' }, delivery: { receipt_date: '2026-11-22' } }, error: { id: 0 } }));
  assert.equal((await ask()).rows[0].total, '$30');
  const url = new URL(calls[0].url);
  assert.equal(url.origin + url.pathname, 'https://www.sculpteo.com/en/api/design/3D/price_by_uuid/');
  assert.equal(url.searchParams.get('productname'), args.material);
  assert.equal(url.searchParams.get('unit'), 'mm');
  respond(() => Response.json({ body: { success: false }, error: { id: 1 } }));
  assert.equal((await ask()).status, 502);
  assert.deepEqual((await call(alice, '/state')).orders, []);
});

test('HumanTask accepts SSE or JSON for capabilities, no general-purpose calls or task dispatch', async t => {
  const { calls, respond, query } = await fixture(t);
  const reply = { id: 1, result: { content: [{ type: 'text', text: JSON.stringify({ capabilities: [{ task_type: 'on_site_photos', description: 'Photos' }], fulfillment: 'manual_review' }) }] } };
  respond(() => new Response('event: message\ndata: ' + JSON.stringify(reply) + '\n\n', { headers: { 'content-type': 'text/event-stream' } }));
  assert.equal((await query(alice, 'humantask', 'capabilities')).rows[0].fulfillment, 'manual_review');
  respond(() => Response.json(reply));
  assert.equal((await query(alice, 'humantask', 'capabilities')).rows[0].task, 'on_site_photos');
  assert.equal((await query(alice, 'humantask', 'capabilities', { name: 'create_human_task' })).status, 400);
  assert.equal(calls.length, 2);
  assert.deepEqual(JSON.parse(calls[0].body).params, { name: 'get_capabilities', arguments: {} });
});

test('Uber quotes and delivery status share an account-scoped token, omit addresses and contacts from results', async t => {
  const { calls, respond, query, configure } = await fixture(t);
  const credentials = { customerId: 'customer-1', clientId: 'client-1', clientSecret: 'secret-1' };
  await configure(alice, 'uber-direct', credentials);
  respond(url => url === 'https://auth.uber.com/oauth/v2/token' ? Response.json({ access_token: 'oauth-abc', expires_in: 900 })
    : url.endsWith('/delivery_quotes') ? Response.json({ currency: 'usd', fee: 558, dropoff_eta: 'tomorrow' })
    : Response.json({ status: 'pending', courier: { phone: 'private' }, dropoff: { address: 'private' } }));
  const quote = await query(alice, 'uber-direct', 'quote', { pickup: 'A', dropoff: 'B' });
  assert.equal(quote.rows[0].fee, 'USD 5.58');
  assert.equal(new URLSearchParams(calls[0].body).get('scope'), 'eats.deliveries');
  assert.equal(calls[1].url, 'https://api.uber.com/v1/customers/customer-1/delivery_quotes');
  assert.deepEqual(JSON.parse(calls[1].body), { pickup_address: 'A', dropoff_address: 'B' });
  assert.equal(calls[1].headers.Authorization, 'Bearer oauth-abc');
  const track = () => query(alice, 'uber-direct', 'track', { deliveryId: 'del_1' });
  assert.deepEqual((await track()).rows, [{ status: 'pending', eta: '' }]);
  assert.equal(calls[2].method, 'GET');
  assert.equal(calls[2].url, 'https://api.uber.com/v1/customers/customer-1/deliveries/del_1');
  await configure(alice, 'uber-direct', { ...credentials, clientSecret: 'rotated' });
  await track();
  assert.equal(new URLSearchParams(calls[3].body).get('client_secret'), 'rotated');
});

test('Serve keeps sandbox distinct, checks coordinates, and only reads counts or status', async t => {
  const { calls, respond, query, configure } = await fixture(t);
  const account = { partnerId: 'ptnr_demo', apiKey: 'serve-key' };
  assert.equal((await configure(alice, 'serve-robotics', { ...account, environment: 'https://example.test' })).status, 400);
  await configure(alice, 'serve-robotics', { ...account, environment: 'sandbox' });
  respond(() => Response.json({ count: 0, radius_m: 1000 }));
  assert.equal((await query(alice, 'serve-robotics', 'nearby', { lat: 95, lng: 1 })).status, 400);
  const nearby = await query(alice, 'serve-robotics', 'nearby', { lat: '34.02', lng: '-118.2' });
  assert.equal(nearby.environment, 'sandbox');
  assert.equal(nearby.rows[0].robots, 0);
  assert.equal(calls[0].url, 'https://api.sandbox.serverobotics.com/v2/partners/ptnr_demo/robots/nearby_count?lat=34.02&lng=-118.2');
  await configure(alice, 'serve-robotics', { ...account, environment: 'production' });
  respond(() => Response.json({ status: 'dropoff_complete' }));
  assert.equal((await query(alice, 'serve-robotics', 'track', { jobId: 'job_1' })).environment, 'production');
  assert.equal(calls[1].url, 'https://api.prod.serverobotics.com/v2/partners/ptnr_demo/jobs/job_1');
});

test('RentAHuman v2 search keeps only public fields, concurrent account saves do not overwrite each other', async t => {
  const { calls, respond, query, configure, call } = await fixture(t);
  await Promise.all([configure(alice, 'rentahuman', { apiKey: 'rent-key' }), configure(alice, 'prolific', { token: 'study-key' })]);
  assert.deepEqual((await call(alice, '/state')).physicalServices.filter(x => x.configured).map(x => x.id), ['rentahuman', 'prolific']);
  respond(() => Response.json({ data: [{ name: 'Example', id: 'x-1', location: { city: 'Austin' }, hourlyRate: { amount: 4500, currency: 'usd' }, email: 'private', url: 'https://fake.example.test/' }] }));
  const result = await query(alice, 'rentahuman', 'search', { skill: 'photos & video', city: 'Austin' });
  assert.deepEqual(result.rows, [{ name: 'Example', city: 'Austin', headline: '', rate: 'USD 45.00', profile: 'https://rentahuman.ai/humans/x-1' }]);
  assert.equal(calls[0].url, 'https://rentahuman.ai/api/v2/humans?skill=photos+%26+video&limit=5&city=Austin');
  assert.equal(calls[0].headers['X-API-Key'], 'rent-key');
});

test('HumanTask review requires explicit human consent, records no contact or location, and deduplicates submissions', async t => {
  const { call, calls, respond, dir } = await fixture(t);
  const payload = { type: 'store_stock_check', email: alice, evidence: 'photos', location: 'Example store on example street', instructions: 'Check the displayed price', confirmed: true, requestId: 'req-1' };
  const submit = (who, changes = {}) => call(who, '/physical/humantask/submit', 'POST', { ...payload, ...changes });
  const { token } = await call(alice, '/tokens', 'POST', { name: 'Reader', permissions: ['physical_query'] });
  const canSubmit = async who => (await call(who, '/state')).physicalServices.find(s => s.id === 'humantask').canSubmit;
  assert.equal(await canSubmit(token), false);
  assert.equal(await canSubmit(alice), true);
  for (const email of ['wx_test@wx.hiexplore.com', 'p_test@phone.hiexplore.com']) {
    assert.equal(await canSubmit(email), false);
    assert.equal((await submit(email, { email })).status, 403);
  }
  assert.equal((await submit(token)).status, 403);
  assert.equal((await submit(alice, { confirmed: false })).status, 400);
  assert.equal((await submit(bob)).status, 400);
  assert.equal((await submit(alice, { evidence: 'unknown' })).status, 400);
  assert.equal(calls.length, 0);
  respond(() => Response.json({ id: 1, result: { content: [{ type: 'text', text: JSON.stringify({ success: true, task_id: 'ht_1' }) }] } }));
  await Promise.all([submit(alice), submit(alice)]);
  assert.equal((await submit(alice)).received, true);
  assert.equal((await submit(alice, { requestId: 'req-2' })).status, 409);
  assert.equal((await submit(alice, { location: 'Changed location' })).status, 409);
  assert.equal(calls.length, 1);
  const params = JSON.parse(calls[0].body).params;
  assert.equal(params.name, 'create_human_task');
  assert.equal(params.arguments.requester_email, alice);
  assert.deepEqual(params.arguments.evidence_required, ['photos', 'timestamp']);
  const state = await call(alice, '/state');
  assert.deepEqual(state.orders, []);
  assert.deepEqual(state.demands, []);
  assert.ok(!JSON.stringify(state).includes(payload.location));
  for (const file of await readdir(dir)) if (file.endsWith('.sealed'))
    assert.ok(!(await readFile(path.join(dir, file))).includes(payload.location));
  respond(() => { throw new Error('network timeout'); });
  const changed = { requestId: 'req-3', location: 'A different public place' };
  assert.equal((await submit(alice, changed)).received, false);
  assert.equal((await submit(alice, changed)).received, false);
  assert.equal(calls.length, 2);
});
