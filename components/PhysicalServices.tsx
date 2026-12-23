import React, { useState } from 'react';
import { t } from '../services/language';
import { physicalTitle, physicalDraft, homeAssistant, type PhysicalService, type PhysicalStatus, type PhysicalResult, type DeviceInput } from '../services/physicalServices';
import type { MarketRequest, ServiceListing } from '../services/serviceMarket';

const modeLabel = (s: PhysicalService, status?: PhysicalStatus) => {
  if (s.mode === 'device') return t('本机直连', 'Local connection');
  if (s.mode === 'info') return t('平台介绍', 'Overview');
  if (s.mode === 'guide') return t('参考架构', 'Architecture');
  if (s.mode === 'website') return t('官网计价', 'Official quote');
  if (status?.environment === 'sandbox') return t('沙箱查询', 'Sandbox');
  if (status?.configured) return t('已配置', 'Configured');
  if (s.credentials) return t('需授权', 'Account required');
  return t('无需密钥', 'No API key');
};

export function PhysicalDirectory({ items, statuses, filtered, open }: {
  items: PhysicalService[]; statuses?: PhysicalStatus[]; filtered: boolean; open: (s: PhysicalService) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!items.length) return null;
  const shown = expanded || filtered ? items : items.filter(s => ['sculpteo', 'jlc-pcb', 'uber-direct', 'humantask'].includes(s.id));
  return <section className="sm-physical" aria-label={t('实体与线下服务', 'Real-world services')}>
    <div className="sm-between">
      <h3>{t('实体与线下服务', 'Real-world services')} <small>{items.length}</small></h3>
      {!filtered && <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? t('收起', 'Show less') : t(`查看全部 ${items.length} 项`, `View all ${items.length}`)} {expanded ? '↑' : '↓'}
      </button>}
    </div>
    <div className="sm-physical-grid">{shown.map(s => <button type="button" key={s.id} onClick={() => open(s)}>
      <span className="sm-between"><span>{s.provider}</span><span aria-hidden>→</span></span>
      <strong>{physicalTitle(s)}</strong>
      <small>{modeLabel(s, statuses?.find(x => x.id === s.id))}</small>
    </button>)}</div>
    <p className="sm-muted">{t('查看报价、进度或接入方式。第三方订单由服务商结算，不走 AI 钱包担保。', 'Check prices, progress and access. Third-party orders settle with the provider, outside AI wallet escrow.')}</p>
  </section>;
}

const fieldLabels = (): Record<string, string> => ({
  uuid: t('模型编号 UUID', 'Design UUID'), quantity: t('件数', 'Quantity'), material: t('材料代码（选填）', 'Material code (optional)'),
  currency: t('报价币种', 'Currency'), unit: t('模型单位', 'Model unit'), environment: t('服务环境', 'Environment'),
  customerId: 'Customer ID', clientId: 'Client ID', clientSecret: 'Client Secret', partnerId: 'Partner ID', apiKey: 'API Key', token: 'API Token',
  pickup: t('取件地址（含城市及邮编）', 'Pickup address including city and ZIP'), dropoff: t('送达地址（含城市及邮编）', 'Dropoff address including city and ZIP'),
  deliveryId: t('配送单号', 'Delivery ID'), jobId: t('配送任务编号', 'Job ID'), skill: t('技能', 'Skill'), city: t('优先城市（选填）', 'Preferred city (optional)'),
  lat: t('纬度', 'Latitude'), lng: t('经度', 'Longitude'), studyId: t('研究编号', 'Study ID'),
});
const actionLabels = (): Record<string, string> => ({
  quote: t('查询报价', 'Get quote'), track: t('跟踪配送', 'Track delivery'), nearby: t('查询附近机器人', 'Find nearby robots'),
  search: t('查找人选', 'Find people'), capabilities: t('查询可受理任务', 'Check supported tasks'), counts: t('查看回收统计', 'Check responses'),
});
const resultLabels = (): Record<string, string> => ({
  total: t('总价', 'Total'), unitPrice: t('单价', 'Unit price'), eta: t('预计送达', 'Estimated delivery'), warning: t('提示', 'Note'),
  fee: t('配送费', 'Fee'), expires: t('报价有效期至', 'Quote expires'), status: t('进度', 'Status'), robots: t('附近机器人', 'Nearby robots'),
  radius: t('查询半径（米）', 'Radius (m)'), name: t('姓名', 'Name'), headline: t('简介', 'Profile'), city: t('城市', 'City'),
  rate: t('时薪', 'Hourly rate'), profile: t('个人主页', 'Public profile'), task: t('任务类型', 'Task type'),
  description: t('说明', 'Description'), fulfillment: t('受理方式', 'Fulfillment'),
  TOTAL: t('提交总数', 'Total submissions'), APPROVED: t('已通过', 'Approved'), 'AWAITING REVIEW': t('待审核', 'Awaiting review'),
  ACTIVE: t('进行中', 'Active'), REJECTED: t('已拒绝', 'Rejected'), RETURNED: t('已退回', 'Returned'), RESERVED: t('已预约', 'Reserved'),
  'TIMED-OUT': t('超时', 'Timed out'), 'SCREENED OUT': t('未通过筛选', 'Screened out'),
});
const fieldOptions: Record<string, string[]> = {
  currency: ['EUR', 'USD', 'GBP'], unit: ['mm', 'cm', 'm', 'in', 'ft', 'yd'], environment: ['sandbox', 'production'],
};
function Fields({ fields }: { fields: string[] }) {
  const labels = fieldLabels();
  return <div className="sm-two">{fields.map(key => {
    const coord = key === 'lat' ? 90 : key === 'lng' ? 180 : 0;
    return <label key={key} className="sm-field"><span>{labels[key]}</span>
      {fieldOptions[key] ? <select name={key} required>{fieldOptions[key].map(v => <option key={v} value={v}>
        {v === 'sandbox' ? t('沙箱 · 模拟机器人', 'Sandbox · simulated robots') : v === 'production' ? t('正式环境', 'Production') : v}
      </option>)}</select> : <input name={key} autoComplete="off" spellCheck={false} required={!['material', 'city'].includes(key)}
        placeholder={key === 'material' ? 'white_plastic' : key === 'skill' ? 'photography' : ''}
        type={['clientSecret', 'apiKey', 'token'].includes(key) ? 'password' : (key === 'quantity' || coord) ? 'number' : 'text'}
        {...(key === 'quantity' ? { min: 1, max: 9999, defaultValue: 1 } :
          coord ? { min: -coord, max: coord, step: 'any' } : {})} />}
    </label>;
  })}</div>;
}

function QueryResults({ result }: { result: PhysicalResult }) {
  const labels = resultLabels();
  return <div className="sm-physical-results" role="status">
    <p className="sm-muted">{result.environment === 'sandbox' && t('沙箱模拟 · ', 'Sandbox · ')}{new Date(result.queriedAt).toLocaleString()} · {t('查询结果，未下单', 'Query only, no order placed')}</p>
    {!result.rows.length && <p>{t('没有匹配的结果', 'No matches found')}</p>}
    {result.rows.map((row, i) => <dl className="sm-receipt" key={i}>{Object.entries(row).filter(([, v]) => v !== '').map(([k, value]) =>
      <div key={k}><dt>{labels[k] || k}</dt><dd>{k === 'profile' && typeof value === 'string' && /^https:\/\/rentahuman\.ai\/humans\/[\w-]+$/.test(value)
        ? <a href={value} target="_blank" rel="noopener noreferrer">{t('查看资料', 'View profile')} ↗</a>
        : value === 'manual_review' ? t('人工审核', 'Manual review') : value}</dd></div>)}</dl>)}
  </div>;
}

type DetailProps = {
  service: PhysicalService; status?: PhysicalStatus; visitor: boolean; blocked: boolean; allowDevice?: boolean;
  request: MarketRequest; refresh: () => Promise<void>; back: () => void;
  onDraft: (draft: NonNullable<ReturnType<typeof physicalDraft>>) => void;
  listings: ServiceListing[]; select: (s: ServiceListing) => void;
};

function PhysicalQuery({ service, status, visitor, blocked, request, refresh }: DetailProps) {
  const [busy, setBusy] = useState(false), [change, setChange] = useState(false);
  const [error, setError] = useState(''), [result, setResult] = useState<PhysicalResult>();
  const [action, setAction] = useState(service.queries?.[0]);
  if (!action) return null;
  if (visitor || !status) return <p className="sm-notice">{visitor ? t('登录后可在广场查询。', 'Sign in to run queries.') :
    t('当前未连上支持此查询的服务后台，可以先去官网。', 'The online query service is unavailable. You can still visit the provider.')}</p>;
  const needsAccount = service.credentials && (!status.configured || change);
  const configure = async (credentials?: Record<string, FormDataEntryValue>) => {
    setBusy(true); setError(''); setResult(undefined);
    try {
      await request('/physical/account', 'PUT', { service: service.id, confirmed: true, ...(credentials ? { credentials } : { disconnect: true }) });
      setChange(false);
      await refresh();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  const query = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const args = Object.fromEntries(new FormData(event.currentTarget));
    setError(''); setBusy(true); setResult(undefined);
    try { setResult(await request<PhysicalResult>('/physical/query', 'POST', { service: service.id, action: action.id, args })); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  const disabled = busy || blocked;
  return <section className="sm-physical-query">
    {status.configured && <div className="sm-between">
      <span className="sm-category">{t('个人账号已配置，查询时验证', 'Credentials saved, checked on use')} {status.environment}</span>
      <div className="sm-actions"><button disabled={disabled} onClick={() => { setChange(!change); setError(''); setResult(undefined); }}>
        {change ? t('返回查询', 'Back to query') : t('更新凭据', 'Replace credentials')}</button>
        <button disabled={disabled} onClick={() => { if (window.confirm(t('从 HiExplore 移除这组凭据？不会注销第三方账号。', 'Remove these saved credentials from HiExplore?'))) void configure(); }}>
          {t('断开连接', 'Disconnect')}</button></div>
    </div>}
    {needsAccount ? <form className="sm-inline" autoComplete="off" onSubmit={e => {
      e.preventDefault(); void configure(Object.fromEntries(new FormData(e.currentTarget)));
    }}>
      <h4>{t('连接我的账号', 'Connect my account')} · {service.provider}</h4>
      <Fields fields={service.credentials!} />
      <label className="sm-check"><input required type="checkbox" />{t('允许 HiExplore 在服务器加密保存这些凭据，用于本账号发起或单独授权给 AI 的查询。可随时断开。', 'Allow HiExplore to store these credentials encrypted on the server for my queries and agents I explicitly authorize. I can disconnect anytime.')}</label>
      <div><button className="sm-primary" disabled={disabled}>{t('保存凭据', 'Save credentials')}</button></div>
    </form> : <>
      {service.queries!.length > 1 && <div className="sm-actions">{service.queries!.map(a => <button key={a.id} disabled={disabled} aria-pressed={action.id === a.id}
        onClick={() => { setAction(a); setResult(undefined); setError(''); }}>{actionLabels()[a.id]}</button>)}</div>}
      <form className="sm-inline" key={action.id} onSubmit={query} onChange={() => { setResult(undefined); setError(''); }}>
        <fieldset disabled={disabled}><Fields fields={action.fields} /></fieldset>
        <p className="sm-muted">{action.fields.length
          ? t(`提交后，仅将本次查询参数发给 ${service.provider}（可能位于境外）。不会创建订单或扣除钱包余额。`, `Query parameters go to ${service.provider}, which may be overseas. No order or wallet charge.`)
          : t('只查询平台支持的任务类型，不发送项目内容。', 'Only requests supported task types. No project content is sent.')}</p>
        <div><button className="sm-primary" disabled={disabled || !status.canQuery}>{busy ? t('处理中…', 'Working…') : actionLabels()[action.id]}</button></div>
      </form>
      {result && <QueryResults result={result} />}
    </>}
    {error && <p role="alert" className="sm-error">{error}</p>}
  </section>;
}

function HumanTaskForm({ blocked, request }: Pick<DetailProps, 'blocked' | 'request'>) {
  const [requestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState<{ received: boolean; ref: string }>();
  const [confirmed, setConfirmed] = useState(false);
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy || blocked || receipt || !confirmed) return;
    const fields = Object.fromEntries(new FormData(e.currentTarget));
    setBusy(true); setError('');
    try {
      setReceipt(await request<{ received: boolean; ref: string }>('/physical/humantask/submit', 'POST', { ...fields, requestId, confirmed }));
    } catch (e) {
      setError((e as Error).message + t('。如连接中断，请先核对受理情况。', '. If interrupted, check the request before retrying.'));
      setConfirmed(false);
    } finally { setBusy(false); }
  };
  return <details className="sm-physical-query">
    <summary><strong>{t('委托现场调查 · 送交 HumanTask 人工审核', 'Request fieldwork · HumanTask manual review')}</strong></summary>
    {receipt ? <div className="sm-receipt" role="status">
      <p>{receipt.received
        ? t('HumanTask 已收到请求，等待人工审核。尚未确认派工或费用。', 'HumanTask received the request for manual review. Dispatch and fees are unconfirmed.')
        : t('未能确认对方是否收到，请先向 HumanTask 核实，避免重复委托。', 'Receipt is uncertain. Check with HumanTask before submitting again.')}</p>
      <p>{t('请求编号', 'Request reference')} · {receipt.ref}</p>
    </div> : <form className="sm-inline" onSubmit={submit}>
      <fieldset disabled={blocked || busy} className="sm-inline" onChange={() => setConfirmed(false)}>
        <div className="sm-two">
          <label className="sm-field">{t('任务类型', 'Task type')}
            <select name="type">
              <option value="on_site_photos">{t('现场拍照', 'On-site photos')}</option>
              <option value="store_stock_check">{t('门店库存与价格', 'Store stock and price')}</option>
              <option value="property_verification">{t('场地公开信息核验', 'Visible site conditions')}</option>
              <option value="custom_task">{t('其他现场任务', 'Other fieldwork')}</option>
            </select>
          </label>
          <label className="sm-field">{t('所需证据（附时间）', 'Evidence with timestamp')}
            <select name="evidence">
              <option value="photos">{t('照片', 'Photos')}</option><option value="written_notes">{t('文字记录', 'Written notes')}</option>
              <option value="video">{t('视频', 'Video')}</option><option value="receipt">{t('收据', 'Receipt')}</option>
            </select>
          </label>
        </div>
        <label className="sm-field">{t('公开场所名称和位置', 'Public place and location')}<input required name="location" minLength={2} maxLength={500} /></label>
        <label className="sm-field">{t('任务说明（至少 10 字）', 'Instructions (at least 10 characters)')}<textarea required name="instructions" rows={3} minLength={10} maxLength={5000} /></label>
        <label className="sm-field">{t('当前登录邮箱（用于联系）', 'Current sign-in email for follow-up')}<input required type="email" name="email" maxLength={320} /></label>
      </fieldset>
      <label className="sm-check"><input type="checkbox" required disabled={busy} checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
        {t('确认把以上地点、任务说明、证据要求和登录邮箱发送给境外服务商 HumanTask 进行人工审核。我有权委托此事，内容不含敏感或私人资料。此次不扣款。', 'Send the location, instructions, evidence requirements and my sign-in email to HumanTask abroad for manual review. I am authorized to request this and have excluded sensitive or private data. No payment is made here.')}</label>
      <div><button className="sm-primary" disabled={blocked || busy || !confirmed}>{busy ? t('提交中…', 'Submitting…') : t('确认送交 HumanTask', 'Submit to HumanTask')}</button></div>
      {error && <p role="alert" className="sm-error">{error}</p>}
    </form>}
  </details>;
}

function HomeConnection() {
  const [device, setDevice] = useState<DeviceInput>({ origin: '', token: '', entity: '' });
  const [reading, setReading] = useState<Awaited<ReturnType<typeof homeAssistant>>>();
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const change = (key: keyof DeviceInput, value: string) => {
    setDevice(d => ({ ...d, [key]: value })); setReading(undefined); setError('');
  };
  const run = async (switchLight = false) => {
    const on = reading?.value === 'on';
    if (switchLight && (!reading || !window.confirm(t(
      `确认${on ? '关闭' : '开启'} ${device.entity}？这会操作真实灯光。\n${device.origin}`,
      `Turn ${on ? 'off' : 'on'} ${device.entity} on ${device.origin}? This affects a real light.`)))) return;
    setBusy(true); setError(''); setReading(undefined);
    try {
      if (switchLight) await homeAssistant(device, on ? 'turn_off' : 'turn_on');
      setReading(await homeAssistant(device, 'read'));
    } catch (e) {
      setError((switchLight ? t('请先核对实际灯光状态。', 'Check the light before retrying. ') : '') + (e as Error).message);
    } finally { setBusy(false); }
  };
  return <div className="sm-physical-query">
    <p className="sm-muted">{t('仅将令牌发往你填写的 HTTPS 实例，关闭详情后清除。请核对域名，并在实例中允许本站跨域访问。', 'Your token goes only to the HTTPS instance below and is cleared on close. Verify the domain and enable CORS for this site.')}</p>
    <form autoComplete="off" className="sm-inline" onSubmit={e => { e.preventDefault(); void run(); }}>
      <label className="sm-field">Home Assistant URL<input type="url" placeholder="https://home.example.com" required disabled={busy} value={device.origin} onChange={e => change('origin', e.target.value)} /></label>
      <div className="sm-two">
        <label className="sm-field">{t('长期访问令牌', 'Long-lived access token')}<input type="password" required autoComplete="off" disabled={busy} value={device.token} onChange={e => change('token', e.target.value)} /></label>
        <label className="sm-field">{t('实体 ID', 'Entity ID')}<input placeholder="sensor.temperature / light.desk" required disabled={busy} value={device.entity} onChange={e => change('entity', e.target.value.trim())} /></label>
      </div>
      <div><button className="sm-primary" disabled={busy}>{busy ? t('处理中…', 'Working…') : t('读取状态', 'Read state')}</button></div>
    </form>
    {reading && <div className="sm-receipt sm-between" role="status">
      <strong>{device.entity} · {reading.value} {reading.unit}</strong>
      {device.entity.startsWith('light.') && ['on', 'off'].includes(reading.value) &&
        <button disabled={busy} onClick={() => void run(true)}>{reading.value === 'on' ? t('关灯', 'Turn off') : t('开灯', 'Turn on')}</button>}
    </div>}
    {error && <p className="sm-error" role="alert">{error}</p>}
  </div>;
}

export function PhysicalDetail(props: DetailProps) {
  const { service, status, back, onDraft, select, listings, visitor, blocked } = props;
  const draft = physicalDraft(service);
  const website = service.mode === 'website';
  const link = website ? t('去官网计价', 'Open quote page') :
    service.id === 'sculpteo' ? t('去官网上传模型', 'Upload on Sculpteo') :
    service.mode === 'guide' ? t('查看参考架构', 'View architecture') : t('前往官网', 'Visit provider');
  // 代办订单仍使用已上架的真实服务方和报价，不创建虚拟商家。
  const matching = website ? listings.filter(s => s.published && !s.mine && s.category === service.category &&
    s.title.includes(service.provider) && (service.id === 'jlc-3d' ? /3D\s*打印/i : /PCB|电路板/i).test(s.title)) : [];
  return <section className="sm-physical-detail">
    <div className="sm-between">
      <button onClick={back}>← {t('返回现成服务', 'Back to services')}</button>
      <span className="sm-status">{modeLabel(service, status)}</span>
    </div>
    <h3>{physicalTitle(service)} · {service.provider}</h3>
    <p>{t(service.description, service.descriptionEn)}</p>
    <div className="sm-actions">
      <a href={service.url} target="_blank" rel="noopener noreferrer">{link} ↗</a>
      {service.docs && <a href={service.docs} target="_blank" rel="noopener noreferrer">{website ? t('申请 API 权限', 'Apply for API access') : t('接口说明', 'API documentation')} ↗</a>}
    </div>
    {service.mode === 'api' && <PhysicalQuery {...props} />}
    {service.id === 'humantask' && status?.canSubmit && <HumanTaskForm blocked={blocked} request={props.request} />}
    {service.mode === 'device' && (props.allowDevice ? <HomeConnection /> :
      <p className="sm-notice">{t('隔离演示不连接真实设备。', 'Device connections are disabled in this demo.')}</p>)}
    {draft && <div className="sm-physical-help">
      <strong>{t('在广场找人协助', 'Get help in the marketplace')}</strong>
      <p className="sm-muted">{t('站内求助由其他用户接单。请勿在公开需求中填写密钥、地址或私人文件。', 'Other marketplace users respond to requests. Keep credentials, addresses and private files out of public posts.')}</p>
      <div className="sm-actions">
        {matching.map(s => <button key={s.id} onClick={() => select(s)}>{s.title} · {s.providerName} →</button>)}
        <button disabled={visitor || blocked} onClick={() => onDraft(draft)}>{visitor ? t('登录后起草求助', 'Sign in to draft a request') : t('起草站内求助', 'Draft request')}</button>
      </div>
    </div>}
  </section>;
}
