import React, { useState } from 'react';
import type { ProblemNode } from '../types';
import type { ExplorationModel } from '../services/explorationWorld';
import { paramValues, runSim, simToProbeDraft } from '../services/simSpec';
import { WorldIcon } from './WorldScene';
import SimChart, { SimSlider } from './SimChart';

export interface WorldSimulationActions {
  onDesignSim?: (nodeId: string) => Promise<{ id?: string; error?: string } | undefined>;
  onUpdateNodeData?: (id: string, updates: Partial<ProblemNode>) => void;
  simBusy?: string;
  onSimProbe?: (nodeId: string, draft: NonNullable<ReturnType<typeof simToProbeDraft>>) => void;
}

export default function WorldSimulation({ notes, sims, onNote, onUpdateNodeData, onDesignSim, simBusy, onSimProbe }:
  WorldSimulationActions & Pick<ExplorationModel, 'notes' | 'sims'> & { onNote: (id: string) => void }) {
  const [sourceId, setSourceId] = useState<string>();
  const source = notes.find(n => n.id === sourceId) || notes[0];
  const [simId, setSimId] = useState<string>();
  const current = sims.find(n => n.id === simId) || sims.at(-1);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const create = async () => {
    if (!onDesignSim || !source || simBusy) return;
    setError('');
    const result = await onDesignSim(source.id);
    if (result?.id) { setSimId(result.id); setCreating(false); }
    if (result?.error) setError(result.error);
  };

  if (!current?.sim || creating) return <div className="ew-model">
    <div className="ew-between">
      <strong>把问题变成可调节的模型</strong>
      {current && <button className="ew-link" onClick={() => setCreating(false)}>返回已有仿真</button>}
    </div>
    {source ? <>
      <label className="ew-field">选择要推演的问题
        <select value={source.id} disabled={!!simBusy} onChange={e => { setSourceId(e.target.value); setError(''); }}>
          {notes.map(n => <option key={n.id} value={n.id}>{n.title}</option>)}
        </select>
      </label>
      {source.hypothesis?.statement && <p>{source.hypothesis.statement}</p>}
      <div className="ew-between">
        <p>AI 根据假设建立模型，结果仅用于推演。</p>
        <button className="ew-primary" disabled={!onDesignSim || !!simBusy} onClick={create}><WorldIcon name="sim" />
          {simBusy ? '正在建模…' : '生成仿真'}</button>
      </div>
      {error && <p role="alert" className="ew-warning">{error}</p>}
    </> : <p>先在项目中添加一个问题，之后就能为它生成仿真。</p>}
  </div>;

  const spec = current.sim;
  const values = paramValues(spec, current.simValues);
  const out = runSim(spec, values);
  const update = (next: Record<string, number>) => onUpdateNodeData?.(current.id, { simValues: next });
  const from = notes.find(n => n.id === current.simSourceId);
  const probe = () => {
    const draft = simToProbeDraft(spec, values);
    if (draft) onSimProbe?.(from?.id || current.id, draft);
    else setError('当前模型没有可用的验证参数，请检查仿真笔记。');
  };
  return <div className="ew-model">
    <div className="ew-between">
      <select aria-label="当前仿真" value={current.id} onChange={e => { setSimId(e.target.value); setError(''); }}>
        {sims.map(n => <option key={n.id} value={n.id}>{n.sim?.title}</option>)}
      </select>
      {source && <button className="ew-link" onClick={() => { setCreating(true); setError(''); }}><WorldIcon name="plus" />新仿真</button>}
    </div>
    <p>{spec.question}</p>
    <div className="ew-chart">
      <div className="ew-between"><span className="ew-warning">模型推演 · 不计入现实证据</span>
        <button onClick={() => onNote(current.id)} className="ew-link">笔记与公式<WorldIcon name="open" size={14} /></button>
      </div>
      {out.note ? <p className="ew-warning" role="alert">{out.note}</p> :
        <strong aria-live="polite" className={out.bad ? 'ew-warning' : ''}>{out.headline}</strong>}
      <SimChart out={out} />
      <div className="ew-series">{out.series.map((s, i) => <span key={i}><i style={{ backgroundColor: s.color }} />{s.label}</span>)}</div>
      {!out.note && <div className="ew-series">{out.readouts.map((r, i) => <span key={i}>{r.label} <b>{r.value}</b></span>)}</div>}
    </div>
    <div className="ew-between"><strong>调整参数</strong><button className="ew-link" onClick={() => update(paramValues(spec))}>
      <WorldIcon name="reset" size={14} />恢复默认</button></div>
    {spec.params.map(({ key, ...p }) => <SimSlider key={key} {...p} value={values[key]} onChange={v => update({ ...values, [key]: v })} />)}
    <details><summary>模型假设与局限</summary><p>{spec.hypothesis}</p><p>{spec.realityCheck}</p>
      {spec.params.filter(p => p.soft && p.why).map(p => <p key={p.key}>{p.label} · {p.why}</p>)}
      <p>{spec.probeHint}</p></details>
    <div className="ew-between">
      {from && <button className="ew-link" onClick={() => onNote(from.id)}>查看原问题<WorldIcon name="open" size={14} /></button>}
      {onSimProbe && <button className="ew-primary" disabled={!!out.note} onClick={probe}><WorldIcon name="reality" />生成验证探针</button>}
    </div>
    {error && <p className="ew-warning" role="alert">{error}</p>}
  </div>;
}
