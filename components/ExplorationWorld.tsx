import React, { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { WORLD_STAGES, nodeStatusLabels, type ExplorationModel, type WorldTab, type WorldChoice } from '../services/explorationWorld';
import WorldScene, { WorldIcon, worldImage } from './WorldScene';
import WorldSimulation, { type WorldSimulationActions } from './WorldSimulation';
import { RealityRecords, TeamRecords, type WorldNavigation } from './WorldRecords';
import './exploration-world.css';

type Props = WorldNavigation & WorldSimulationActions & {
  onSetDomain?: (choice: WorldChoice) => void;
};

export function WorldBrief({ world, onOpen }: { world: ExplorationModel; onOpen: () => void }) {
  return <button className="ew-brief" onClick={onOpen}>
    <img src={worldImage(world.domain)} loading="lazy" alt="" />
    <span><small>{world.definition.title} · {WORLD_STAGES[world.phase]}</small>
      <strong>进入探索世界 <WorldIcon name="arrow" /></strong>
      <span>下一步 · {world.next.text}</span></span>
  </button>;
}

function WorldHeader({ world, expanded, onClose }: { world: ExplorationModel; expanded: boolean; onClose: () => void }) {
  const { phase, question, loop } = world;
  const [fullTitle, setFullTitle] = useState(false);
  return <header className="ew-header">
    <div className="ew-between">
      <h1 title={question}>{question.length > 42 ? <button aria-expanded={fullTitle} className={fullTitle ? '' : 'ew-truncate'}
        onClick={() => setFullTitle(v => !v)}>{question}</button> : question}</h1>
      {expanded && <button aria-label="关闭全屏" className="ew-close" onClick={onClose}><WorldIcon name="close" size={20} /></button>}
    </div>
    <ol className="ew-stages" aria-label={'当前阶段，' + WORLD_STAGES[phase]}>
      {WORLD_STAGES.map((name, i) => <li key={name} aria-current={i === phase ? 'step' : undefined}
        data-state={i === phase ? 'now' : i < phase ? 'before' : 'later'}>
        <i />{i === 3 && loop.status === 'resolved' ? '已解决' : name}
      </li>)}
    </ol>
  </header>;
}

function WorldNotes({ world, onNote, onPage, filter }: WorldNavigation & { filter: number | null }) {
  const notes = filter === null ? world.notes : world.places[filter].notes;
  return <div className="ew-records">
    {filter === null && world.goal && <p>目标 · {world.goal}</p>}
    {filter === null && world.digest?.headline && <p>AI 简报 · {world.digest.headline}</p>}
    {notes.map(n => <div key={n.id} className="ew-row">
      <span className="ew-tag" data-state={n.status}>{nodeStatusLabels[n.status]}</span>
      <button onClick={() => onNote(n.id)} className="ew-note">{n.title}
        {n.hypothesis?.statement && <small>假设 · {n.hypothesis.statement}</small>}
      </button>
      {n.id !== world.scopeId
        ? <button className="ew-link" onClick={() => onPage('world', n.id)}>进入子问题 <WorldIcon name="right" size={13} /></button>
        : <button className="ew-link" onClick={() => onNote(n.id)}>查看笔记 <WorldIcon name="open" size={13} /></button>}
    </div>)}
    {!notes.length && <p>{filter === null ? '可以从 AI 团队开始，拆出第一个研究方向。' : '这里还没有相关笔记。可先在团队中讨论这个方向。'}</p>}
    {world.scopeId !== 'root' && <button className="ew-link" onClick={() => onPage('world', 'root')}>
      <WorldIcon name="back" size={14} />回到项目世界</button>}
  </div>;
}

// Reparent a single portal so entering the modal preserves the camera and the active model editor.
function WorldSurface({ children, expanded, onClose }: { children: React.ReactNode; expanded: boolean; onClose: () => void }) {
  const inline = useRef<HTMLDivElement>(null);
  const modal = useRef<HTMLDialogElement>(null);
  const [surface] = useState(() => {
    const host = document.createElement('div');
    host.className = 'ew';
    return host;
  });
  useLayoutEffect(() => {
    const dialog = modal.current!;
    const parent = expanded ? dialog : inline.current!;
    parent.appendChild(surface);
    if (expanded) dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
      surface.remove();
    };
  }, [expanded, surface]);
  return <>
    <div ref={inline} style={{ display: 'contents' }} />
    <dialog className="ew-dialog" ref={modal} aria-label="全屏探索世界"
      onCancel={e => { e.preventDefault(); onClose(); }} />
    {createPortal(children, surface)}
  </>;
}

export default function ExplorationWorld({ world, onPage, onNote, onSetDomain, ...actions }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [focus, setFocus] = useState<number | null>(null);
  const [active, setActive] = useState<WorldTab | null>(null);
  const [cameraKey, setCameraKey] = useState(0);
  const records = useRef<HTMLDivElement>(null);
  const { scopeId, places, next, probes, facts, checks, evidence, anchors, loop } = world;
  const place = focus === null ? null : places[focus];
  const { notes, sims } = place || world;
  const recordCount = place?.count ?? facts.length + probes.length + checks.length + evidence.length + anchors.length;
  const nav = { world, onPage, onNote };
  const tabs: [WorldTab, string, number][] = [
    ['notes', '笔记', notes.length],
    ['sim', '仿真', sims.length],
    ['reality', '现实记录', recordCount],
    ['team', 'AI 协作', world.rounds.length],
  ];
  const show = (tab: WorldTab | null) => {
    setActive(tab);
    if (tab) requestAnimationFrame(() => records.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
  };
  const goNext = () => {
    if (next.nodeId) return onNote(next.nodeId);
    if (next.tab === 'reality' && world.review) return onPage('facts', world.review.scopeId);
    if (next.tab === 'team' && !loop.state) return onPage('team', scopeId);
    show(next.tab);
  };
  const resetFocus = () => { setFocus(null); setCameraKey(k => k + 1); setActive(null); };
  const toggleExpanded = () => {
    if (!expanded && !active && !place) {
      if (world.sims.length) setActive('sim');
      else if (recordCount) setActive('reality');
      else if (world.notes.length) setActive('notes');
    }
    setExpanded(v => !v);
  };
  return <WorldSurface onClose={toggleExpanded} expanded={expanded}>
    <div className="ew-layout">
      <div className="ew-view">
        <WorldHeader world={world} expanded={expanded} onClose={toggleExpanded} />
        <WorldScene key={cameraKey} world={world} expanded={expanded} onExpand={toggleExpanded} focus={focus}
          onFocus={i => { setFocus(i); setActive(null); }} onDomain={onSetDomain && (d => { resetFocus(); onSetDomain(d); })} />
      </div>
      <div className="ew-inspector">
        {place ? <section className="ew-focus" aria-live="polite">
          <div className="ew-between">
            <strong><WorldIcon name="pin" />{place.label}</strong>
            <button className="ew-link" onClick={resetFocus}>返回全景 <WorldIcon name="close" size={14} /></button>
          </div>
          {place.signal ? <div className="ew-between">
            <p><small>{place.signal.badge} · {place.count} 条相关记录</small>
              <span title={place.signal.text} className="ew-truncate">{place.signal.text}</span></p>
            <button className="ew-primary" onClick={() => show('reality')}>查看记录 <WorldIcon name="arrow" size={14} /></button>
          </div> : sims.length ? <div className="ew-between">
            <p><small>模型推演 · {sims.length} 个仿真</small>
              <span className="ew-truncate">{sims.at(-1)?.sim?.question}</span></p>
            <button className="ew-primary" onClick={() => show('sim')}>调整参数 <WorldIcon name="sim" /></button>
          </div> : place.notes.length ? <div className="ew-between">
            <button className="ew-note" onClick={() => onNote(place.notes[0].id)}>
              <span className="ew-truncate">{place.notes[0].title}</span>
              <small>{nodeStatusLabels[place.notes[0].status]} · {place.notes.length} 篇相关笔记</small>
            </button>
            <button className="ew-primary" onClick={() => place.notes.length === 1 ? onNote(place.notes[0].id) : show('notes')}>
              查看笔记 <WorldIcon name="arrow" size={14} /></button>
          </div> : <div className="ew-between">
            <p><small>待探索</small>{place.prompt}</p>
            <button className="ew-link" onClick={() => onPage('team', scopeId)}>打开团队 <WorldIcon name="open" size={14} /></button>
          </div>}
        </section> : <section className="ew-next">
          <div className="ew-progress">
            <span className="ew-status" data-alert={!!world.review || loop.status === 'blocked'}>
              {loop.status === 'active' ? 'AI 探索中' : loop.status === 'blocked' ? '执行受阻' : loop.status === 'needs_user' ? '需要你' : '当前进展'}
            </span>
            <span>{world.summary}</span>
          </div>
          <div className="ew-between">
            <p className="ew-next-line"><WorldIcon name="target" size={17} /><span>下一步</span><strong title={next.text} className="ew-truncate">{next.text}</strong></p>
            <button className="ew-primary" onClick={goNext}>{next.action} <WorldIcon name="arrow" size={15} /></button>
          </div>
        </section>}
        <div className="ew-inspect" ref={records}>
          <div className="ew-tabs" role="group" aria-label="探索详情">
            {tabs.map(([key, label, count]) => <button key={key} aria-expanded={active === key}
              onClick={() => show(active === key ? null : key)}><WorldIcon name={key} size={16} />{label}
              {!!count && <b>{count}</b>}</button>)}
          </div>
          {active === 'notes' && <WorldNotes {...nav} filter={focus} />}
          {active === 'reality' && <RealityRecords {...nav} place={place} />}
          {active === 'sim' && <WorldSimulation {...actions} notes={notes} sims={sims} onNote={onNote} />}
          {active === 'team' && <TeamRecords {...nav} />}
        </div>
      </div>
    </div>
  </WorldSurface>;
}
