import React from 'react';
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { PhysicalDetail, PhysicalDirectory } from '../components/PhysicalServices';
import { physicalServices, filterPhysical, homeAssistant, physicalDraft, suggestPhysical } from '../services/physicalServices';
import { serviceCategories } from '../services/serviceMarket';
import { CONCIERGE } from '../components/PlatformAdmin';

test('directory, search, project suggestions and help drafts cover the providers without publishing', () => {
  const categories = serviceCategories().map(([id]) => id);
  for (const item of [...physicalServices, ...CONCIERGE]) assert.ok(categories.includes(item.category));
  assert.deepEqual(filterPhysical('嘉立创', 'all').map(x => x.id), ['jlc-pcb', 'jlc-3d']);
  assert.deepEqual(filterPhysical('3d打印', 'printing').map(x => x.id), ['sculpteo', 'jlc-3d']);
  assert.deepEqual(filterPhysical('HomeAssistant', 'sensing').map(x => x.id), ['home-assistant']);
  assert.deepEqual(filterPhysical('Prolific', 'printing'), []);
  assert.deepEqual(filterPhysical('', 'logistics').map(x => x.id), ['uber-direct', 'serve-robotics']);
  assert.equal(suggestPhysical('需要做两层 PCB 板打样')[0].id, 'jlc-pcb');
  const html = renderToStaticMarkup(<PhysicalDirectory items={physicalServices} filtered statuses={[]} open={() => {}} />);
  for (const item of physicalServices) {
    assert.ok(html.includes(item.provider));
    const draft = physicalDraft(item);
    if (item.mode === 'info') assert.equal(draft, undefined);
    else assert.ok(draft && draft.title.length <= 100 && draft.requirements && draft.acceptance.length > 4);
  }
});

test('guest and offline browsing have no third-party credentials form or enabled query', () => {
  const service = physicalServices.find(s => s.id === 'prolific')!;
  const render = (guest: boolean, online: boolean, configured: boolean) => renderToStaticMarkup(
    <PhysicalDetail service={service} status={online ? { id: service.id, configured, canQuery: configured } : undefined}
      request={async () => { throw new Error('unexpected'); }} refresh={async () => {}} visitor={guest} blocked={!online}
      listings={[]} select={() => {}} back={() => {}} onDraft={() => {}} />
  );
  assert.doesNotMatch(render(true, true, false), /保存凭据|查看回收统计/);
  assert.doesNotMatch(render(false, false, false), /保存凭据|查看回收统计/);
  assert.match(render(false, true, false), /保存凭据/);
  assert.match(render(false, true, true), /查看回收统计/);
});

test('the isolated demo cannot connect to a real Home Assistant instance', () => {
  const service = physicalServices.find(s => s.id === 'home-assistant')!;
  const render = (allowDevice: boolean) => renderToStaticMarkup(<PhysicalDetail service={service}
    visitor={false} blocked={false} listings={[]} allowDevice={allowDevice}
    request={async () => { throw new Error('unexpected'); }} refresh={async () => {}} back={() => {}} select={() => {}} onDraft={() => {}} />);
  assert.doesNotMatch(render(false), /长期访问令牌|读取状态/);
  assert.match(render(true), /长期访问令牌/);
});

test('Home Assistant sends only the local device token to the HTTPS origin and limits commands to an individual light', async () => {
  const request = { origin: 'https://home.example.test', entity: 'sensor.room', token: 'local-test' };
  const calls: any[] = [];
  const fake: typeof fetch = async (url, init) => {
    calls.push({ url, ...init });
    return Response.json({ entity_id: request.entity, state: '22', attributes: { unit_of_measurement: '°C' } });
  };
  for (const bad of [{ origin: 'http://home.example.test' }, { origin: 'https://user@home.example.test/' },
    { origin: 'https://home.example.test/path' }, { entity: 'lock.door' }, { entity: 'sensor.a/b' }]) {
    await assert.rejects(homeAssistant({ ...request, ...bad }, 'read', fake));
  }
  await assert.rejects(homeAssistant(request, 'turn_on', fake));
  assert.equal(calls.length, 0);
  assert.deepEqual(await homeAssistant(request, 'read', fake), { value: '22', unit: '°C' });
  assert.equal(calls[0].url, 'https://home.example.test/api/states/sensor.room');
  assert.equal(calls[0].headers.Authorization, 'Bearer local-test');
  assert.equal(calls[0].redirect, 'error');
  assert.equal(calls[0].credentials, 'omit');
  await homeAssistant({ ...request, entity: 'light.desk' }, 'turn_off', fake);
  assert.equal(calls[1].url, 'https://home.example.test/api/services/light/turn_off');
  assert.deepEqual(JSON.parse(calls[1].body), { entity_id: 'light.desk' });
});

test('HumanTask form is opt-in and separate from capability lookup and posting a marketplace demand', () => {
  const service = physicalServices.find(s => s.id === 'humantask')!;
  const render = (canSubmit: boolean) => renderToStaticMarkup(<PhysicalDetail service={service}
    status={{ id: service.id, canQuery: true, canSubmit }} visitor={false} blocked={false} listings={[]}
    request={async () => { throw new Error('unexpected'); }} refresh={async () => {}} back={() => {}} select={() => {}} onDraft={() => {}} />);
  assert.doesNotMatch(render(false), /确认送交 HumanTask/);
  assert.match(render(true), /disabled="">确认送交 HumanTask/);
  assert.match(render(true), /查询可受理任务/);
});
