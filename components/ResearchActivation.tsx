import React, { useEffect, useState } from 'react';
import { sharedRequest, type SharedCatalog } from '../services/sharedModelsClient';
import { useLanguage } from '../services/language';

export default function ResearchActivation({ open, busy, browserBusy, starterTokens, mailReady, recipient, onStart, onAdvanced }: {
  open: boolean; busy: boolean; browserBusy?: boolean; starterTokens: number; mailReady: boolean; recipient: string;
  onStart: (modelId: string, paperQuery: string, emailEnabled: boolean) => Promise<boolean>; onAdvanced: () => void;
}) {
  const { t } = useLanguage();
  const [catalog, setCatalog] = useState<SharedCatalog>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [modelId, setModel] = useState('');
  const [source, setSource] = useState('input');
  const [query, setQuery] = useState('');
  const [email, setEmail] = useState(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setCatalog(undefined);
    setError('');
    setModel('');
    sharedRequest('/shared/catalog')
      .then(c => { if (active) setCatalog(c); })
      .catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [open, retry]);

  const canClaim = !!catalog && starterTokens >= 4096 && !Object.values(catalog.balances).some(b => b.granted > 0);
  const options = (catalog?.models || []).map(m => {
    const available = catalog?.balances[m.id]?.available || 0;
    const ready = m.enabled && m.hasKey && m.dailyTokens - m.usedToday >= 4096 && (available >= 4096 || canClaim);
    return { id: m.id, label: m.label, available, ready };
  });
  const loading = !catalog && !error;
  const selected = options.some(m => m.ready && m.id === modelId);
  const canStart = !busy && !browserBusy && selected && (source === 'input' || !!query.trim());
  return <div className="space-y-3">
    <h4 className="font-semibold">{t('让它替我持续关注', 'Keep watching this for me')}</h4>
    <p className="text-sm text-slate-300">{t('关闭电脑后，项目经理也会按计划检查线索。', 'The manager checks for clues on schedule even when your computer is off.')}</p>
    {open && <>
      <fieldset disabled={busy} className="space-y-2 text-sm">
        <legend>{t('关注什么来源', 'Evidence source')}</legend>
        <label className="flex items-start gap-2">
          <input type="radio" name="activation-source" className="mt-1" checked={source === 'input'} onChange={() => setSource('input')} />
          {t('我提交资料或实验结果，不自动联网检索', 'I submit materials or results. Online search stays off.')}
        </label>
        <label className="flex items-start gap-2">
          <input type="radio" name="activation-source" className="mt-1" checked={source === 'paper'} onChange={() => setSource('paper')} />
          {t('同时按关键词查论文，条件允许时查网页', 'Also watch papers by keyword and search the web when available')}
        </label>
        {source === 'paper' && <label className="block text-xs">{t('观察关键词（必填）', 'Watch keywords (required)')}
          <input required maxLength={300} value={query} onChange={e => setQuery(e.target.value)} className="mt-1 w-full rounded-lg bg-slate-950 p-2" placeholder="passive cooling ventilation" />
          <span className="text-slate-400">{t('通过 Crossref 查论文条目。网页搜索还需共享千问、相应权限和额度。检索结果需核验。', 'Crossref supplies paper metadata. Web search also needs shared Qwen, permission and credits. Results need verification.')}</span>
        </label>}
      </fieldset>
      <fieldset className="space-y-2">
        <legend className="text-sm">{t('选择模型', 'Choose a model')}</legend>
        {loading && <p role="status" className="text-xs text-slate-400">{t('正在读取模型…', 'Loading models…')}</p>}
        {options.map(m => <label key={m.id} className={`flex items-center gap-2 rounded-lg border p-3 text-sm ${m.ready ? 'border-slate-600' : 'border-slate-800 text-slate-500'}`}>
          <input type="radio" name="activation-model" disabled={!m.ready || busy} checked={modelId === m.id} onChange={() => setModel(m.id)} />
          <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${m.ready ? 'bg-emerald-400' : 'bg-slate-500'}`} />
          <span className="min-w-0 break-all">{m.label}</span>
          <span className="ml-auto text-xs">{!m.ready ? t('暂不可用', 'Unavailable') : m.available < 4096
            ? t('体验额度待确认', 'Trial credits pending')
            : `${t('余额', 'Balance')} ${m.available.toLocaleString()} Token`}</span>
        </label>)}
        {!loading && !options.some(m => m.ready) && <div className="flex flex-wrap items-center gap-2 text-xs">
          <span role="alert" className="text-amber-300">{error || t('暂无可选共享模型，请检查额度或使用高级设置。', 'No shared models available. Check your credits or use advanced settings.')}</span>
          <button type="button" className="rounded border border-slate-600 px-3 py-1" disabled={busy} onClick={() => setRetry(n => n + 1)}>{t('重新加载模型', 'Retry loading models')}</button>
        </div>}
      </fieldset>
      <p className="text-xs text-slate-400">{t('绿点表示达到基础门槛。确认时会按资料量检查首次请求额度。所选模型将替换团队各角色的云端模型，保留原配置请用高级设置。', 'Green marks the basic threshold. The first request depends on your materials. The selected model replaces all cloud role models. Use advanced settings to keep custom bindings.')}</p>
      {canClaim && <p className="text-xs text-slate-400">{t(`首次开启可申请 ${starterTokens.toLocaleString()} Token 体验额度，资格及剩余名额以后台确认为准。`, `First activation may qualify for ${starterTokens.toLocaleString()} trial tokens, subject to eligibility and availability.`)}</p>}
      <p className="text-xs text-slate-400">{t('每天检查一次，安静时降低频率，每周复盘。每天最多调用模型 8 次，每次唤醒最多 4 次。', 'Checks daily, less often when quiet, with weekly reviews. Up to 8 model calls per day and 4 per wake.')}</p>
      <label className="flex items-start gap-2 text-xs">
        <input type="checkbox" checked={email && mailReady && !!recipient} disabled={!mailReady || !recipient || busy} onChange={e => setEmail(e.target.checked)} />
        <span>{t('有重要变化时发邮件给我', 'Email me about important changes')}{mailReady && recipient ? ` · ${recipient}` : ` · ${t('邮件服务待配置，站内提醒可用', 'Email unavailable. In-app updates available.')}`}<br />
          {t('默认关闭。每个账号至少间隔 12 小时，每 24 小时最多 2 封，可随时退订。', 'Off by default. At least 12 hours apart and up to 2 per account per 24 hours. Unsubscribe anytime.')}</span>
      </label>
      <p className="text-xs text-amber-300">{t('确认开启时，如模型额度不足，系统可能自动使用个人钱包余额兑换 Token，即使项目钱包为空。', 'If credits are insufficient, confirming may automatically use your personal wallet to buy tokens, even if the project wallet is empty.')}</p>
      {browserBusy && <p role="status" className="text-xs text-amber-300">{t('请先暂停浏览器研究并等待完成。', 'Pause browser research and wait for it to finish first.')}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={!canStart} className="rounded-lg bg-emerald-700 px-4 py-2 text-sm disabled:opacity-40"
          onClick={() => { if (canStart) void onStart(modelId, source === 'paper' ? query.trim() : '', email && mailReady && !!recipient); }}>
          {busy ? t('正在开启…', 'Starting…') : t('确认开启长期关注', 'Start ongoing research')}
        </button>
        <button type="button" disabled={busy} className="text-xs text-blue-300" onClick={onAdvanced}>{t('自有 API / 高级设置', 'Own API / advanced settings')}</button>
      </div>
    </>}
  </div>;
}
