import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { build } from 'esbuild';

async function fixture({ guest = false, fail = false } = {}) {
  const { outputFiles } = await build({
    entryPoints: ['services/questionLog.ts'], bundle: true, write: false, platform: 'browser', format: 'cjs',
    define: { 'import.meta.env': JSON.stringify({ VITE_WAKE_API: 'https://fixture.invalid' }) },
  });
  const target = { projectId: 'project-one', username: 'fixture', email: guest ? '' : 'student@example.test' };
  const calls = [];
  const storage = new Map([['exploration_auth_session', JSON.stringify(target)],
    ['aae-auth-token', 'test-only'], ['hiexplore-device-id', 'synthetic-device']]);
  const context = {
    module: { exports: {} }, AbortSignal,
    localStorage: { getItem: key => storage.get(key) ?? null },
    fetch: async (url, opts) => {
      calls.push({ url, headers: opts.headers, body: JSON.parse(opts.body) });
      if (fail) throw Error('offline');
      return { ok: true, json: async () => ({ ok: true }) };
    },
  };
  vm.runInNewContext(outputFiles[0].text, context);
  return { calls, storage, target, share: context.module.exports.shareQuestion };
}

test('只发选择的文字和当前项目编号，访客不带遗留令牌，账号不带设备号', async () => {
  for (const guest of [true, false]) {
    const { calls, target, share } = await fixture({ guest });
    assert.equal(calls.length, 0);
    assert.equal(await share({ ...target, metaProblem: '私人内容' }, '  如何验证这个假设？ '), true);
    assert.equal(calls.length, 1);
    const [{ body, headers, url }] = calls;
    assert.equal(url, 'https://fixture.invalid/questions/log');
    assert.deepEqual(body, { share: 'manual-v1', projectId: 'project-one', question: '如何验证这个假设？' });
    assert.equal(headers.Authorization, guest ? undefined : 'Bearer test-only');
    assert.equal(headers['X-Device-Id'], guest ? 'synthetic-device' : undefined);
  }
});

test('未确认身份、切换账号或超长问题都不发出请求', async () => {
  const { calls, storage, target, share } = await fixture();
  for (const bad of ['', '    ', '太短', '超'.repeat(301)]) assert.equal(await share(target, bad), false);
  storage.set('exploration_auth_session', JSON.stringify({ ...target, email: 'other@example.test' }));
  assert.equal(await share(target, '不应从另一个账号分享'), false);
  storage.set('exploration_auth_session', JSON.stringify(target));
  storage.delete('aae-auth-token');
  assert.equal(await share(target, '没有登录凭据'), false);
  assert.equal(calls.length, 0);
});

test('分享失败不缓存原文、不转发到其它地址', async () => {
  const { calls, storage, target, share } = await fixture({ fail: true });
  const before = [...storage];
  assert.equal(await share(target, '网络故障演练'), false);
  assert.equal(calls.length, 1);
  assert.deepEqual([...storage], before);
});
