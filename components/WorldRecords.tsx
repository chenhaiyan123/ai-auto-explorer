import React from 'react';
import { INQUIRY_ROLES } from '../services/inquiry';
import { METRIC_LABEL } from '../services/deviceProbe';
import type { Probe } from '../types';
import type { ExplorationModel } from '../services/explorationWorld';
import type { ProjectPage } from '../services/projectWorktree';
import { WorldIcon } from './WorldScene';

export interface WorldNavigation {
  world: ExplorationModel;
  onPage: (page: ProjectPage, scopeId?: string) => void;
  onNote: (id: string) => void;
}

const factLabels = { disputed: '有争议', confirmed: '已确认', pending: '待核验', rejected: '已否决' };
const routeLabels = { pending: '待开始', waiting: '待验证', passed: '已通过', failed: '未通过', skipped: '已跳过' };
const probeLabels = { draft: '待执行', running: '进行中', done: '已回填', skipped: '已跳过' };
const stanceLabels = { support: '支持', refute: '反对', unclear: '结果不明' };
const taskLabels = { pending: '等待', running: '执行中', completed: '已返回', failed: '失败' };
const roundLabels = { running: '进行中', paused: '已暂停', completed: '本轮完成', failed: '中断' };

function Measurements({ probe }: { probe: Probe }) {
  const { device, result } = probe;
  const values = result?.samples?.map(s => s.value).filter(Number.isFinite);
  if (!device || !values?.length) return null;
  const high = Math.max(...values);
  const low = Math.min(...values);
  const unit = device.unit || '';
  const points = values.map((value, i) => {
    const x = 3 + 234 * i / Math.max(1, values.length - 1);
    const y = high === low ? 20 : 36 - 32 * (value - low) / (high - low);
    return x + ',' + y;
  });
  return <span className="ew-measurements">
    <span>{device.deviceName} · {values.length} 次实测
      {result?.metricValue != null && ' · ' + METRIC_LABEL[device.metric] + ' ' + Number(result.metricValue.toPrecision(5)) + unit}</span>
    {values.length > 1 && <svg role="img" aria-label={'读数按采样顺序排列，最低 ' + low + unit + '，最高 ' + high + unit}
      width="100%" height="40" viewBox="0 0 240 40" preserveAspectRatio="none">
      <path d="M0 4H240M0 36H240" stroke="var(--ew-edge)" strokeWidth="1" strokeDasharray="3 3" />
      <polyline fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round"
        vectorEffect="non-scaling-stroke" points={points.join(' ')} />
    </svg>}
    {values.length > 1 && <span>最低 {low}{unit} · 最高 {high}{unit}</span>}
  </span>;
}

export function RealityRecords({ world, onPage, onNote, place }: WorldNavigation & { place: ExplorationModel['places'][number] | null }) {
  const { loop, scopeId } = world;
  const { facts, verified, checks, evidence, probes, anchors } = place || world;
  const records = facts.length + checks.length + evidence.length + probes.length + anchors.length;
  return <div className="ew-records">
    <div className="ew-between">
      <strong>{place && place.label + ' · '}{records ? verified.length + ' 条已确认事实' : '还没有现实记录'}</strong>
      <button className="ew-link" onClick={() => onPage('facts', scopeId)}>事实看板 <WorldIcon name="open" size={14} /></button>
    </div>
    {!records && <p>将访谈、测量或来源录入事实看板，核验后再用于判断。</p>}
    {!place && loop.accepted && <p>已采纳判断 · {loop.accepted.after}</p>}
    {anchors.map(a => <details key={a.id} open={a.status === 'waiting'}>
      <summary><span className="ew-tag">{routeLabels[a.status]}</span>路标 {a.order} · {a.title}</summary>
      <p>{a.question}</p><p>{a.result?.summary || a.needs}</p>
    </details>)}
    {facts.map(f => <button key={f.id} className="ew-row" onClick={() => onPage('facts', f.scopeId)}>
      <span className="ew-tag" data-state={f.status === 'confirmed' && !verified.includes(f) ? 'pending' : f.status}>{f.status === 'confirmed' && !verified.includes(f) ? '需复核' : factLabels[f.status]}</span>
      <span>{f.claim}{f.source && <small>{f.source}</small>}</span><WorldIcon name="right" size={14} />
    </button>)}
    {checks.map(check => {
      const line = check.kind === 'survey' ? (check.count ?? '—') + ' 份答卷' + (check.target ? ' / 目标 ' + check.target + ' 份' : '') :
        check.kind === 'page' ? '访客 ' + (check.visitors ?? '—') + ' · 点击 ' + (check.clicks ?? '—') + ' · 留资 ' + (check.leads ?? '—') :
          check.summary || check.status || '暂无返回';
      return <div key={check.id} className="ew-row">
        <span className="ew-tag">采集记录</span>
        <span>{check.title}<small>{line}</small>
          {check.kind === 'survey' && !!check.target && check.count != null &&
            <progress aria-label="问卷回收进度" value={check.count} max={check.target} />}
        </span>
        {check.nodeId && <button aria-label="打开对应问题" className="ew-link" onClick={() => onNote(check.nodeId!)}><WorldIcon name="open" /></button>}
      </div>;
    })}
    {probes.map(p => <button key={p.id} className="ew-row" onClick={() => onNote(p.nodeId)}>
      <span className="ew-tag">{p.result ? stanceLabels[p.result.stance] : probeLabels[p.status]}</span>
      <span>{p.hypothesis}<Measurements probe={p} /><small>{p.result?.summary || p.method}</small></span><WorldIcon name="right" size={14} />
    </button>)}
    {evidence.map(e => <button key={e.id} className="ew-row" onClick={() => onNote(e.nodeId)}>
      <span className="ew-tag">{stanceLabels[e.stance]}</span><span>{e.claim}<small>{e.source || (e.origin === 'probe' ? '探针回填' : '人工记录')}</small></span>
      <WorldIcon name="right" size={14} />
    </button>)}
  </div>;
}

export function TeamRecords({ world, onPage }: WorldNavigation) {
  const { rounds, scopeId, loop, runningScopes } = world;
  return <div className="ew-records">
    <div className="ew-between"><strong>{rounds.length ? rounds.length + ' 轮团队协作' : 'AI 团队'}</strong>
      <button className="ew-link" onClick={() => onPage('team', scopeId)}>打开团队 <WorldIcon name="open" size={14} /></button>
    </div>
    {loop.state && <div className="ew-row"><span className="ew-tag">云端</span>
      <span>{loop.reason}<small>{loop.waits[0]?.title || loop.run?.summary || loop.run?.next}</small></span>
      <button className="ew-link" onClick={() => onPage('research', scopeId)}>去总览</button></div>}
    {!rounds.length && !loop.state && <p>在 AI 团队里发起探究，查看各个角色提出的假设和核验意见。</p>}
    {rounds.map((round, i) => {
      const live = runningScopes.includes(round.scopeId);
      const label = round.status === 'running' && !live ? '状态待确认' : roundLabels[round.status];
      return <details key={round.id} open={i === 0}>
        <summary>第 {round.number} 轮 · {label} · {round.question}</summary>
        {round.tasks.map(task => <div key={task.id} className="ew-task">
          <div className="ew-between">
            <strong>{INQUIRY_ROLES[task.role].name}</strong>
            <small>{task.dependencies.length > 0 && task.dependencies.length + ' 项前置成果 · '}
              {task.status === 'running' && !live ? '状态待确认' : taskLabels[task.status]}</small>
          </div>
          {(task.result?.summary || task.error) && <p>{task.result?.summary || task.error}</p>}
        </div>)}
        {round.error && <p className="ew-warning">{round.error}</p>}
        <button className="ew-link" onClick={() => onPage('team', round.scopeId)}>查看该问题的团队 <WorldIcon name="open" size={14} /></button>
      </details>;
    })}
  </div>;
}
