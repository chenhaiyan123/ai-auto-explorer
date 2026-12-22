import React, { useRef, useState } from 'react';
import type { ExplorationWorldDomain } from '../types';
import { NodeStatus } from '../types';
import { WORLD_DEFINITIONS, worldDomains, type ExplorationModel, type WorldChoice } from '../services/explorationWorld';

const paths = {
  cube: 'M12 2 3 7v10l9 5 9-5V7L12 2ZM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5',
  down: 'm6 9 6 6 6-6',
  expand: 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Zm13 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  hidden: 'm3 3 18 18M9 5.4A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6 6.9C3.4 9 2 12 2 12s3.5 7 10 7c1.6 0 3-.4 4.3-1M10 10a3 3 0 0 0 4 4',
  plus: 'M5 12h14M12 5v14', minus: 'M5 12h14',
  reset: 'M3 10a9 9 0 1 1 1 7M3 4v6h6',
  arrow: 'M4 12h16m-6-6 6 6-6 6', right: 'm9 5 7 7-7 7', back: 'm15 5-7 7 7 7',
  close: 'M6 6l12 12M6 18 18 6', check: 'm5 12 4 4L19 6',
  target: 'M12 2v4m0 12v4M2 12h4m12 0h4M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0ZM14 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z',
  notes: 'M5 3h11l4 4v14H5zM15 3v5h5M9 12h7M9 16h5',
  sim: 'M2 12h4l4-9 4 18 4-9h4',
  reality: 'M9 3h6M10 3v6L4 19q-.8 2 1.5 2h13q2.3 0 1.5-2L14 9V3M7 14h10',
  team: 'M15 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM3 20v-1c0-3 3-5 8-5s8 2 8 5v1M18 5a4 4 0 0 1 0 7m1.5 3A5 5 0 0 1 22 20',
  open: 'M7 17 18 6M8 6h10v10',
  pin: 'M19 10c0 5-7 11-7 11s-7-6-7-11a7 7 0 1 1 14 0Zm-4 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
  play: 'm7 4 13 8-13 8Z', pause: 'M8 5v14M16 5v14',
};
export function WorldIcon({ name, size = 16 }: { name: keyof typeof paths; size?: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}

type View = { scale: number; x: number; y: number };
const home: View = { scale: 1, x: 0, y: 0 };
function camera(scale: number, x: number, y: number): View {
  const edge = (scale - 1) * 50;
  const limit = (v: number) => Math.max(-edge, Math.min(edge, v));
  return { scale, x: limit(x), y: limit(y) };
}

function shortTitle(label: string) {
  const brief = label.trim().replace(/^(研究|探索|分析|探究|如何|怎样|影响|什么因素影响|哪些因素影响|关于)+/, '')
    .replace(/(的研究|的影响|的因素|的分析|[？?。])+$/, '');
  return brief.length >= 2 && brief.length <= 7 ? brief : '';
}

export const worldImage = (domain: ExplorationWorldDomain) => './worlds/' + domain + '.webp';

type SceneProps = {
  world: ExplorationModel;
  expanded: boolean;
  onExpand: () => void;
  onDomain?: (choice: WorldChoice) => void;
  focus: number | null;
  onFocus: (index: number | null) => void;
};
export default function WorldScene({ world, expanded, onExpand, onDomain, focus, onFocus }: SceneProps) {
  const [marks, setMarks] = useState(true);
  const [view, setView] = useState<View>(home);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ start: View; x: number; y: number; id: number } | null>(null);
  const { places, domain, definition } = world;
  const select = (i: number | null) => {
    onFocus(i);
    if (i === null) return setView(home);
    const [x, y] = places[i].at;
    setView(camera(1.6, (50 - x) * 1.6, (50 - y) * 1.6));
  };
  const zoom = (delta: number) => {
    const scale = Math.min(3, Math.max(1, +(view.scale + delta).toFixed(1)));
    setView(camera(scale, view.x * scale / view.scale, view.y * scale / view.scale));
    if (scale === 1) onFocus(null);
  };
  const pan = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    setView(camera(d.start.scale, d.start.x + 100 * (e.clientX - d.x) / e.currentTarget.clientWidth,
      d.start.y + 100 * (e.clientY - d.y) / e.currentTarget.clientHeight));
  };
  const stop = (e: React.PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id === e.pointerId) { drag.current = null; setDragging(false); }
  };

  return <div className="ew-scene" data-dragging={dragging} data-zoomed={view.scale > 1} role="group" aria-label={definition.title + '互动场景'}>
    <div className="ew-camera" onPointerDown={e => {
      if (view.scale <= 1 || !e.isPrimary || e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { id: e.pointerId, start: view, x: e.clientX, y: e.clientY };
      setDragging(true);
    }} onPointerMove={pan} onPointerUp={stop} onPointerCancel={stop} onLostPointerCapture={stop}
      onDoubleClick={() => view.scale > 1 ? select(null) : zoom(0.6)}>
      <img key={domain} src={worldImage(domain)} alt={definition.alt} draggable={false}
        style={{ transform: 'translate(' + view.x + '%, ' + view.y + '%) scale(' + view.scale + ')' }} />
    </div>
    <div className="ew-scene-tools">
      <label className="ew-glass ew-switch">
        <WorldIcon name="cube" /><span>{definition.title}</span><WorldIcon name="down" size={13} />
        <select aria-label="探索世界类型" disabled={!onDomain} value={world.choice}
          onChange={e => { select(null); setMarks(true); onDomain?.(e.target.value as WorldChoice); }}>
          <option value="auto">跟随问题 · {WORLD_DEFINITIONS[world.suggested].title}</option>
          {worldDomains.map(key => <option key={key} value={key}>{WORLD_DEFINITIONS[key].title}
            {key === world.previous && key !== domain ? '（上次选择）' : ''}</option>)}
        </select>
      </label>
      <div className="ew-glass ew-tools">
        <button aria-label={marks ? '隐藏标记' : '显示标记'} title={marks ? '隐藏标记' : '显示标记'} aria-pressed={marks} onClick={() => setMarks(!marks)}>
          <WorldIcon name={marks ? 'eye' : 'hidden'} size={17} />
        </button>
        {!expanded && <button aria-label="全屏探索" title="全屏探索" onClick={onExpand}>
          <WorldIcon name="expand" />
        </button>}
      </div>
    </div>
    {marks && places.map((place, i) => {
      const [mx, my] = place.at;
      const x = (mx - 50) * view.scale + 50 + view.x;
      const y = (my - 50) * view.scale + 50 + view.y;
      if (x < 3 || x > 97 || y < 8 || y > 92) return null;
      const selected = focus === i;
      const showLabel = view.scale === 1 || selected;
      const left = place.side === 'left';
      const alert = place.notes.some(n => n.status === NodeStatus.CONTRADICTED || n.status === NodeStatus.NEEDS_REVIEW || n.status === NodeStatus.VALIDATING);
      const tone = alert || place.signal?.attention ? 'attention' : place.signal ? 'recorded' : place.notes.length || place.sims.length ? 'linked' : 'open';
      const text = (place.notes.length === 1 && shortTitle(place.notes[0].title)) || place.label;
      const badge = place.signal?.badge || (alert ? '待复查' : place.sims.length ? '仿真' : place.notes.length || '');
      const toggle = () => select(selected ? null : i);
      return <div key={place.label} className="ew-mark" data-tone={tone} data-selected={selected}>
        {showLabel && <svg className="ew-leader" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <polyline points={[[x, y], [left ? Math.max(19, x - 9) : Math.min(81, x + 9), place.y], [left ? 11 : 89, place.y]].map(p => p.join(',')).join(' ')}
            fill="none" stroke="currentColor" strokeWidth="1" vectorEffect="non-scaling-stroke" />
        </svg>}
        <button className="ew-point" style={{ left: x + '%', top: y + '%' }} tabIndex={showLabel ? -1 : 0}
          aria-label={'定位' + text} aria-pressed={selected} onClick={toggle}><span /></button>
        {showLabel && <button className="ew-label" data-side={place.side} aria-pressed={selected} onClick={toggle}
          style={{ top: place.y + '%' }} title={place.label + ' · ' + (place.signal?.text || (place.notes.length ? place.notes.length + ' 篇相关笔记' : '待探索'))}>
          <span>{text}</span>{badge !== '' && <b>{badge}</b>}
        </button>}
      </div>;
    })}
    <div className="ew-scene-foot">
      {view.scale === 1 ? <span className="ew-caption">场景示意 · 点选标记</span> :
        <button className="ew-glass ew-return" onClick={() => select(null)}><WorldIcon name="back" size={13} />全景</button>}
      <div className="ew-glass ew-tools ew-zoom">
        <button aria-label="缩小" disabled={view.scale <= 1} onClick={() => zoom(-0.4)}><WorldIcon name="minus" size={15} /></button>
        <button aria-label="重置视角" onClick={() => select(null)}>{view.scale.toFixed(1)}×</button>
        <button aria-label="放大" disabled={view.scale >= 3} onClick={() => zoom(0.4)}><WorldIcon name="plus" size={15} /></button>
      </div>
    </div>
  </div>;
}
