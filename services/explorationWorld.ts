import { isRealOrigin, NodeStatus, type ExplorationWorldDomain, type ProblemNode, type Project } from '../types';
import { scopeNodes } from './projectWorktree';
import { explorationLoop } from './explorationLoop';
import type { Awakening } from './awakening';
import type { RealityCheck } from './realityActions';

export interface WorldPlace {
  label: string;
  keywords: RegExp;
  prompt: string;
  /** Object position and callout height, in percent of the 3:2 artwork. */
  at: [number, number];
  side: 'left' | 'right';
  y: number;
}

interface WorldDefinition {
  title: string;
  alt: string;
  next: string;
  match?: RegExp;
  places: WorldPlace[];
}

export const WORLD_DEFINITIONS: Record<ExplorationWorldDomain, WorldDefinition> = {
  biology: {
    title: '微观生命', alt: '悬浮在液体中的细胞，透过细胞膜可以看到内部结构',
    next: '选择一个可能改变细胞状态的因素',
    match: /生物|细胞|基因|蛋白|分子|生态|生命|医学|衰老|神经元|组织工程|biology|cells?\b|molecule|protein|genome/i,
    places: [
      { label: '细胞状态', keywords: /细胞|衰老|表型|形态|生长|cell|aging/i, prompt: '这项研究关注细胞的哪种变化？', at: [35, 33], side: 'left', y: 28 },
      { label: '分子机制', keywords: /分子|基因|遗传|染色|细胞核|蛋白|机制|rna|dna|酶|通路|molecule|protein|gene/i, prompt: '哪些分子层面的解释还有待核对？', at: [59, 43], side: 'right', y: 33 },
      { label: '外部环境', keywords: /外界|环境|外部|应激|生态|个体|物种|生境|组织|器官|environment|tissue/i, prompt: '有哪些外部条件可能影响观察结果？', at: [12, 54], side: 'left', y: 73 },
      { label: '能量代谢', keywords: /线粒体|能量|代谢|营养|mitochond|metaboli/i, prompt: '已有材料里有哪些关于能量代谢的线索？', at: [61, 72], side: 'right', y: 64 },
    ],
  },
  business: {
    title: '商业街区', alt: '夜色中的店铺、顾客、工作室和配送车辆',
    next: '推演定价变化对收益的影响',
    match: /创业|商业|市场|产品|用户|客户|营收|获客|竞争|盈利|定价|销售|付费|门店|电商|business|startup|market|pricing|retention/i,
    places: [
      { label: '产品与服务', keywords: /产品|服务|功能|方案|原型|价值|设计|product|solution/i, prompt: '用户最需要体验的核心功能是什么？', at: [46, 32], side: 'left', y: 26 },
      { label: '经营结果', keywords: /收入|成本|转化|复购|付费|定价|盈利|营收|留存|财务|price|cost|revenue/i, prompt: '目前有哪些真实的付费或复购记录？', at: [59, 49], side: 'right', y: 34 },
      { label: '用户需求', keywords: /用户|客户|受众|人群|访谈|调研|需求|痛点|场景|user|customer|need/i, prompt: '谁最需要这个产品，他们现在怎样解决问题？', at: [28, 66], side: 'left', y: 72 },
      { label: '渠道与交付', keywords: /渠道|获客|分发|交付|合作|供应|推广|物流|销售|channel|delivery/i, prompt: '从接触用户到实际交付，哪一步缺少数据？', at: [72, 65], side: 'right', y: 72 },
    ],
  },
  physics: {
    title: '工程实验室', alt: '实验台中央的电机装置、示波器和测量仪器',
    next: '改变一个实验条件，比较读数',
    match: /物理|力学|电路|机械|材料|热学|热力|流体|能量|实验室|电机|弹簧|摩擦|加速度|光学|电磁|振动|波动|摆长|单摆|工程|传感器|physics|engineering|circuit|mechanics/i,
    places: [
      { label: '测量结果', keywords: /测试|测量|观测|结果|数据|精度|误差|信号|测定|test|measur/i, prompt: '哪些读数来自实际测量？', at: [23, 35], side: 'left', y: 28 },
      { label: '实验条件', keywords: /环境|约束|条件|边界|温度|材料|输入|condition|input/i, prompt: '哪些条件改变后值得比较结果？', at: [75, 39], side: 'right', y: 26 },
      { label: '物理模型', keywords: /原理|模型|方程|结构|作用|运动|力学|机械|装置|model/i, prompt: '这个模型要解释哪一种现象？', at: [51, 43], side: 'left', y: 71 },
      { label: '关键变量', keywords: /变量|参数|灵敏|敏感|速度|大小|功率|parameter|variable/i, prompt: '哪个变量的变化最可能改变判断？', at: [69, 65], side: 'right', y: 69 },
    ],
  },
  society: {
    title: '社会网络', alt: '连接社区、公共空间和校园的河流与桥梁',
    next: '比较不同条件下各群体的变化',
    match: /社会|政策|教育|城市|群体|公共|文化|社区|人口|居民|就业|交通|出行|学校|校园|社会学|society|policy|urban|community/i,
    places: [
      { label: '人群与角色', keywords: /群体|居民|学生|劳动者|家庭|企业|角色|人群|人口|stakeholder|group/i, prompt: '哪些群体有不同的需求？', at: [27, 39], side: 'left', y: 28 },
      { label: '制度与资源', keywords: /制度|政策|规则|资源|平台|学校|政府|机构|institution|policy/i, prompt: '哪些规则或资源决定了人们能做什么？', at: [72, 38], side: 'right', y: 27 },
      { label: '社会影响', keywords: /结果|影响|差异|公平|变化|后果|分布|outcome|impact/i, prompt: '不同人群的实际结果有什么差异？', at: [33, 72], side: 'left', y: 75 },
      { label: '互动与行为', keywords: /互动|行为|选择|参与|传播|关系|行动|出行|interaction|behavior/i, prompt: '哪些互动有具体记录可以追溯？', at: [52, 46], side: 'right', y: 68 },
    ],
  },
  general: {
    title: '探索地图', alt: '山谷里的营地与山顶观测站之间有一条发光的小径',
    next: '找出最影响目标实现的条件',
    places: [
      { label: '待解问题', keywords: /问题|疑问|难点|未知|为什么|如何|是否|question|unknown/i, prompt: '眼下最值得先弄清的问题是什么？', at: [29, 23], side: 'left', y: 30 },
      { label: '目标', keywords: /目标|愿景|目的|成果|终点|验收|goal|objective/i, prompt: '怎样判断目标已经达成？', at: [70, 15], side: 'right', y: 25 },
      { label: '出发点', keywords: /现状|背景|起点|条件|资源|需要|准备|background/i, prompt: '目前有哪些可用的资源和条件？', at: [17, 75], side: 'left', y: 62 },
      { label: '探索路径', keywords: /验证|实验|数据|方案|计划|路径|步骤|设计|假设|测试|方法|plan|hypothesis/i, prompt: '下一步可以采取什么行动来检验想法？', at: [51, 48], side: 'right', y: 67 },
    ],
  },
};

export const worldDomains = Object.keys(WORLD_DEFINITIONS) as ExplorationWorldDomain[];
export type WorldChoice = ExplorationWorldDomain | 'auto';
export const WORLD_STAGES = ['明确问题', '分析推演', '现实验证', '复盘迭代'] as const;
export const nodeStatusLabels: Record<NodeStatus, string> = {
  [NodeStatus.UNEXPLORED]: '待探索', [NodeStatus.EXPLORING]: '探索中', [NodeStatus.SOLVED]: '已整理',
  [NodeStatus.INVALID]: '已失效', [NodeStatus.NEEDS_REVIEW]: '待决策', [NodeStatus.VALIDATING]: '待验证',
  [NodeStatus.CONTRADICTED]: '有反例',
};

function inferDomain(text: string) {
  return worldDomains.find(domain => WORLD_DEFINITIONS[domain].match?.test(text));
}

function placeIndex(places: WorldPlace[], text: string) {
  // Match specific phrases first, so e.g. “细胞核” wins over “细胞”.
  let best = -1;
  let length = 0;
  places.forEach((place, index) => {
    for (const match of text.matchAll(new RegExp(place.keywords, 'gi'))) {
      if (match[0].length > length) { best = index; length = match[0].length; }
    }
  });
  return best;
}

export interface WorldActivity { state?: Awakening; connected: boolean }
export type WorldTab = 'notes' | 'sim' | 'reality' | 'team';

function collectionProgress(check: RealityCheck) {
  if (check.kind === 'survey' && check.count != null)
    return '回收问卷 ' + check.count + (check.target ? ' / ' + check.target : '') + ' 份';
  if (check.kind === 'page' && check.visitors != null)
    return '访客 ' + check.visitors + (check.leads != null ? ' 人，留资 ' + check.leads : '') + ' 人';
  return '';
}

function collectionBadge(check: RealityCheck) {
  if (check.kind === 'survey' && check.count != null) return check.count + ' 份';
  if (check.kind === 'page' && check.visitors != null) return check.visitors + ' 人';
  return '采集';
}

export function buildWorld(project: Project, scopeId: string, activity?: WorldActivity, runningScopes: string[] = []) {
  const root = scopeId === 'root';
  const scoped = scopeNodes(project, scopeId);
  const notes = scoped.filter(n => !n.noteType || n.noteType === 'direction');
  const sims = scoped.filter(n => n.noteType === 'simulation' && n.sim);
  const ids = new Set(scoped.map(n => n.id));
  const question = (!root && notes.find(n => n.id === scopeId)?.title) || project.metaProblem || project.name;
  const saved = project.explorationWorlds?.[scopeId];
  const previous = saved && worldDomains.includes(saved.domain) ? saved.domain : undefined;
  const detected = inferDomain(question);
  const goal = root ? project.overviewSuccessCriteria || project.outline?.brief?.shortTerm : undefined;
  const suggested = detected || (goal && inferDomain(goal)) || (!root && inferDomain(project.metaProblem || project.name)) ||
    inferDomain(notes.slice(0, 6).map(n => n.title).join(' ')) || 'general';
  // Old selections predate the auto/manual switch. Keep them unless the question clearly points elsewhere.
  const choice: WorldChoice = previous && (saved?.mode === 'manual' || (!saved?.mode && (!detected || detected === previous)))
    ? previous : 'auto';
  const domain = choice === 'auto' ? suggested : choice;
  const definition = WORLD_DEFINITIONS[domain];
  const workspaces = Object.values(project.inquiries || {}).filter(w => w.questionId === scopeId || ids.has(w.questionId));
  const rounds = workspaces.flatMap(w => w.rounds.map(round => ({ ...round, scopeId: w.questionId, question: w.question })))
    .sort((a, b) => b.createdAt - a.createdAt);
  const facts = workspaces.flatMap(w => w.facts.map(f => ({ ...f, scopeId: w.questionId }))).sort((a, b) => b.updatedAt - a.updatedAt);
  const verified = facts.filter(f => f.status === 'confirmed' && f.reviews.some(r => r.actor === 'human' && r.decision === 'confirmed'));
  const verifiedSet = new Set(verified);
  const unverified = facts.filter(f => f.status === 'pending' || (f.status === 'confirmed' && !verifiedSet.has(f)));
  const review = facts.find(f => f.status === 'disputed') || unverified[0];
  const probes = (project.probes || []).filter(p => ids.has(p.nodeId)).slice().reverse();
  const checks = (project.realityChecks || []).filter(c => c.nodeId ? ids.has(c.nodeId) : root).slice().reverse();
  const evidence = notes.flatMap(n => (n.hypothesis?.evidence || []).filter(e => isRealOrigin(e.origin) &&
    !(e.probeId && probes.some(p => p.id === e.probeId && p.result))).map(e => ({ ...e, nodeId: n.id })));
  const anchors = (project.route?.anchors || []).filter(a => root || notes.some(n => n.anchorId === a.id)).sort((a, b) => a.order - b.order);
  const anchor = anchors.find(a => a.status === 'waiting' || a.status === 'pending');
  const loop = explorationLoop(project, scopeId, activity?.state, !!activity?.connected, runningScopes);
  const pendingProbe = probes.find(p => p.status === 'running') || probes.find(p => p.status === 'draft');
  const waiting = notes.find(n => n.status === NodeStatus.VALIDATING);
  const conflict = notes.find(n => n.status === NodeStatus.CONTRADICTED || n.status === NodeStatus.NEEDS_REVIEW);
  const solved = notes.filter(n => n.status === NodeStatus.SOLVED).length;
  const feedback = probes.filter(p => p.status === 'done' && p.result).length + evidence.length;
  const settledAnchors = anchors.filter(a => a.result && a.result.verdict !== 'unclear');
  const hasResult = verified.length || feedback || settledAnchors.length;
  const hasAnalysis = notes.some(n => n.hypothesis || n.status !== NodeStatus.UNEXPLORED || n.agentResults?.length || n.manualResults?.trim()) ||
    sims.length || rounds.length || loop.run || (root && project.digests?.length);
  // This is a reading of the current work, never a percentage or a declaration of success.
  const phase = loop.status === 'resolved' ? 3 :
    review || waiting || pendingProbe || anchor?.status === 'waiting' || loop.waits.some(w => w.kind === 'observation') ? 2 :
    conflict || hasResult || loop.accepted ? 3 :
    checks.length || loop.run?.outcome === 'progress' ? 2 : hasAnalysis ? 1 : 0;

  const next = (() => {
    const plan = (text: string, tab: WorldTab, action: string, nodeId?: string) => ({ text, tab, action, nodeId });
    if (loop.status === 'resolved') return plan('回顾已采纳的判断和依据', 'reality', '查看记录');
    if (conflict) return plan(conflict.status === NodeStatus.CONTRADICTED ? '重新检查出现反例的假设' : '处理待决策的问题', 'notes', '查看问题', conflict.id);
    if (review) return plan(review.status === 'disputed' ? '核对有争议的事实' : '核对候选事实的来源', 'reality', '去核验');
    if (pendingProbe) return plan(pendingProbe.status === 'draft' ? '执行验证并记录结果' : '查看验证进展，回填结果', 'reality', '打开探针', pendingProbe.nodeId);
    if (anchor?.status === 'waiting') return plan(anchor.needs || anchor.question, 'reality', '查看路标');
    if (waiting) return plan(waiting.hypothesis?.unknown || '补充现实观察或测量结果', 'reality', '查看问题', waiting.id);
    if (loop.waits.length) return plan(loop.waits[0].title, 'team', '查看进展');
    if (loop.status === 'active') return plan(loop.run?.plan?.task || '跟进团队当前任务', 'team', '查看进展');
    if (loop.status === 'blocked' || loop.status === 'paused' && loop.source === 'browser') return plan('查看中断原因并决定是否继续', 'team', '查看进展');
    if (phase === 3) return plan('对照已有依据，检查哪些判断需要调整', 'reality', '查看记录');
    if (phase === 2) return plan('对照反馈，核实结果是否符合预期', 'reality', '查看记录');
    if (sims.length) return plan('调整关键参数，选择要实测的量', 'sim', '继续推演');
    if (phase === 1 && notes.length) return plan(notes.find(n => n.hypothesis?.unknown)?.hypothesis?.unknown || definition.next, 'sim', '开始推演');
    return plan('让 AI 团队提出可验证的假设', 'team', '打开团队');
  })();
  const collection = checks.find(c => collectionProgress(c));
  const progress = [
    conflict ? '有判断待复核' : review?.status === 'disputed' ? '有争议待复查' : '',
    unverified.length ? unverified.length + ' 条待核验' : '',
    pendingProbe ? (pendingProbe.status === 'draft' ? '有验证待执行' : '有验证待回填') : '',
    collection ? collectionProgress(collection) : '',
    anchor?.status === 'waiting' ? '路标 ' + anchor.order + ' 等待验证' : settledAnchors.length ? '已验证 ' + settledAnchors.length + ' 个路标' : '',
    verified.length ? verified.length + ' 条已确认事实' : '',
    feedback ? feedback + ' 条现实反馈' : '',
    solved ? '已整理 ' + solved + ' 篇笔记' : notes.length ? notes.length + ' 个研究方向' : '',
    sims.length ? sims.length + ' 个仿真' : '',
    phase === 1 && !checks.length && !hasResult ? '尚无现实反馈' : '',
  ].filter(Boolean);
  const summary = progress.slice(0, 3).join(' · ') || '已记录探索目标';
  const groups = definition.places.map(place => ({
    ...place, notes: [] as ProblemNode[], sims: [] as ProblemNode[], facts: [] as typeof facts, probes: [] as typeof probes,
    checks: [] as typeof checks, evidence: [] as typeof evidence, anchors: [] as typeof anchors,
  }));
  const focus = placeIndex(groups, question);
  const fallback = focus >= 0 ? focus : domain === 'general' ? 1 : domain === 'physics' ? 2 : 0;
  const nodePlaces = new Map<string, number>();
  for (const note of notes) {
    const index = placeIndex(groups, [note.title, ...(note.tags || []), note.folder].join(' '));
    const target = index === -1 ? fallback : index;
    groups[target].notes.push(note);
    nodePlaces.set(note.id, target);
  }
  // Group by the linked topic first. Unscoped records use their own text, then the project topic.
  function groupFor(text: string, nodeId?: string) {
    const target = nodePlaces.get(nodeId || '') ?? placeIndex(groups, text);
    return groups[target < 0 ? fallback : target];
  }
  for (const sim of sims) groupFor(sim.title, sim.simSourceId).sims.push(sim);
  for (const f of facts) groupFor(f.claim, f.scopeId).facts.push(f);
  for (const p of probes) groupFor(p.hypothesis, p.nodeId).probes.push(p);
  for (const c of checks) groupFor(c.title, c.nodeId).checks.push(c);
  for (const e of evidence) groupFor(e.claim, e.nodeId).evidence.push(e);
  for (const a of anchors) groupFor(a.title, notes.find(n => n.anchorId === a.id)?.id).anchors.push(a);
  const places = groups.map(group => {
    const { facts, probes, checks, evidence, anchors } = group;
    const verified = facts.filter(f => verifiedSet.has(f));
    const count = facts.length + probes.length + checks.length + evidence.length + anchors.length;
    const disputed = facts.find(f => f.status === 'disputed');
    const pending = facts.find(f => f.status === 'pending' || (f.status === 'confirmed' && !verifiedSet.has(f)));
    const task = probes.find(p => p.status === 'draft' || p.status === 'running');
    const milestone = anchors.find(a => a.status === 'waiting');
    const result = probes.find(p => p.result)?.result;
    const signal = disputed ? { badge: '有争议', text: disputed.claim, attention: true } :
      pending ? { badge: '待核验', text: pending.claim, attention: true } :
      task ? { badge: task.status === 'draft' ? '待执行' : '待回填', text: task.hypothesis, attention: true } :
      milestone ? { badge: '待验证', text: milestone.question, attention: true } :
      checks[0] ? { badge: collectionBadge(checks[0]), text: collectionProgress(checks[0]) || checks[0].summary || checks[0].title } :
      result ? { badge: '已回填', text: result.summary } :
      evidence[0] ? { badge: '有反馈', text: evidence[0].claim } :
      verified[0] ? { badge: '已确认', text: verified[0].claim } :
      anchors[0] ? { badge: '路标', text: anchors[0].title } :
      count ? { badge: '记录', text: facts[0]?.claim || probes[0]?.hypothesis } : undefined;
    return { ...group, verified, count, signal };
  });
  return { scopeId, question, domain, choice, previous, suggested, definition, places, notes, sims, facts, verified, probes, checks, evidence, anchors,
    anchor, loop, rounds, phase, next, summary, review, runningScopes,
    goal,
    digest: root ? project.digests?.[0] : undefined };
}

export type ExplorationModel = ReturnType<typeof buildWorld>;
