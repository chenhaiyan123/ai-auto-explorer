import type { SimSpec } from './services/simSpec';

export enum NodeStatus {
  UNEXPLORED = 'unexplored',
  EXPLORING = 'exploring',
  SOLVED = 'solved',
  INVALID = 'invalid',
  NEEDS_REVIEW = 'needs_review',
  /** 推理已到头，需要现实反馈才能继续（验证触发器命中后进入） */
  VALIDATING = 'validating',
  /** 现实反馈与假设冲突，该转向了 */
  CONTRADICTED = 'contradicted'
}

// ========== 假设与证据（现实反馈闭环的地基）==========
/**
 * 证据层级，越往下越接近现实、权重越高：
 * stated      语言：有人这么说 / AI 这么推理
 * behavior    行为：真实用户做了什么（点击、留资、复用）
 * outcome     结果：预测 vs 实际的可量化差距
 * environment 环境：测试、实验、系统给出的客观反驳
 * market      市场：付费、续费、推荐——最强信号
 */
export type EvidenceLayer = 'stated' | 'behavior' | 'outcome' | 'environment' | 'market';

/**
 * 证据由谁产生。
 * - ai    模型自己推理出来的，永远只能算 stated 层
 * - sim   仿真跑出来的。**仿真穿着滑块和曲线的外衣，本质仍是推理**，
 *         所以和 ai 一样不算现实证据（见 validationTrigger.REAL_ORIGINS）
 * - human 人回填的
 * - probe 探针实测的
 */
export type EvidenceOrigin = 'ai' | 'sim' | 'human' | 'probe';

/**
 * 只有这两种来源算「现实证据」。
 * 这是整套闭环的地基：仿真跑一万次，节点也不会离开「等现实验证」。
 */
export const REAL_ORIGINS: readonly EvidenceOrigin[] = ['human', 'probe'];
export const isRealOrigin = (o: EvidenceOrigin): boolean => REAL_ORIGINS.includes(o);

export interface Evidence {
  id: string;
  /** 支持还是反对该假设 */
  stance: 'support' | 'refute';
  layer: EvidenceLayer;
  /** 一句话说清这条证据是什么 */
  claim: string;
  /** 来源：网页 / 访谈 / 实验 / 用户行为…… */
  source?: string;
  origin: EvidenceOrigin;
  /** 若来自探针 */
  probeId?: string;
  createdAt: number;
}

/**
 * 一个节点当前「赌」的东西。
 * 只做三档 belief，不做 0-1 假精度——数字如果是模型拍的，比没有更糟。
 */
export interface Hypothesis {
  /** 可证伪的一句话 */
  statement: string;
  belief: 'low' | 'medium' | 'high';
  evidence: Evidence[];
  /** 最大未知量：没法靠推理知道、必须问现实的那件事 */
  unknown?: string;
  updatedAt: number;
}

/** 证据层级权重：语言层几乎不值钱，市场层最重 */
export const LAYER_WEIGHT: Record<EvidenceLayer, number> = {
  stated: 1,
  behavior: 3,
  outcome: 4,
  environment: 4,
  market: 6,
};

export const LAYER_LABEL: Record<EvidenceLayer, string> = {
  stated: '语言',
  behavior: '行为',
  outcome: '结果',
  environment: '环境',
  market: '市场',
};

// ========== 探针（Probe）：向现实伸出去的小触角 ==========
/** 做这个验证的代价 */
export type ProbeCost = 'low' | 'medium' | 'high';

export interface ProbeResult {
  /** 现实回答了什么 */
  summary: string;
  /** 结果指向哪边。unclear = 没测出来，不产生证据 */
  stance: 'support' | 'refute' | 'unclear';
  /** 这次拿到的是哪一层的信号 */
  layer: EvidenceLayer;
  at: number;
  /** 设备探针的原始采样序列（时间序列，可回溯、可出图） */
  samples?: ProbeSample[];
  /** 按 metric 聚合后的那个数 */
  metricValue?: number;
}

/**
 * 一次低成本的现实验证。
 * AI 负责**设计**（它做这个够用），人负责**执行和回填**（卡点从来在这一步）。
 */
export interface Probe {
  id: string;
  nodeId: string;
  /** manual = 人去执行并回填；device = 绑定 IoT 设备自动跑 */
  kind?: 'manual' | 'device';
  /** kind==='device' 时的设备实验配置 */
  device?: DeviceProbeSpec;
  /** 设计这个探针时要验的那句话（快照——假设后来改了也能追溯当时在验什么） */
  hypothesis: string;
  /** 怎么验：找谁、做什么、看什么 */
  method: string;
  cost: ProbeCost;
  /** 预计投入，如「半天」「20 个用户」 */
  effort?: string;
  /**
   * 什么结果算支持、什么算反对——**必须事前写死**。
   * 否则拿到数据后人会顺着自己想要的方向解释，验证就白做了。
   */
  expectedSignal: string;
  status: 'draft' | 'running' | 'done' | 'skipped';
  createdAt: number;
  result?: ProbeResult;
}

export const PROBE_COST_LABEL: Record<ProbeCost, string> = { low: '低', medium: '中', high: '高' };

/** 一次采样 */
export interface ProbeSample {
  at: number;
  value: number;
  /** 原始响应片段，出问题时能回溯 */
  raw?: string;
}

/** 对聚合读数的数值判定条件 */
export interface NumericCondition {
  op: '>' | '>=' | '<' | '<=' | 'between' | 'outside';
  value: number;
  /** between / outside 用的上界 */
  value2?: number;
}

/** 多次采样怎么聚合成一个数 */
export type ProbeMetric = 'avg' | 'max' | 'min' | 'last';

/**
 * 设备探针：绑定一台已注册的 IoT 设备，自动采样并按**事前定好的阈值**判定。
 *
 * 这是整个现实反馈闭环里唯一不需要人动手的证据来源——
 * 其它四层（语言/行为/结果/市场）都绕不开人或市场，只有环境层可以由机器直接给出。
 */
export interface DeviceProbeSpec {
  deviceId: string;
  /** 设备名快照：设备以后被删了，这条实验记录也还看得懂 */
  deviceName: string;
  actionId: string;
  actionName: string;
  params?: Record<string, string>;
  /** 从返回 JSON 里取哪个字段，如 "data.temperature"；留空则把整个响应当数值解析 */
  readPath?: string;
  unit?: string;
  /** 采样次数 */
  samples: number;
  /** 采样间隔（秒） */
  intervalSec: number;
  metric: ProbeMetric;
  /** 聚合值满足它 = 支持假设 */
  supportIf?: NumericCondition;
  /** 聚合值满足它 = 反对假设。判定时**先看反对**，宁可发现自己错 */
  refuteIf?: NumericCondition;
}

// ========== 探索路线与锚点路标 ==========
/**
 * 锚点路标：路线上一个必须拿到真实数据才能跨过去的点。
 *
 * 它和「验证触发器」的分工：
 * - 触发器是**临时发现**该问现实了（AI 自己越推越飘时兜底）；
 * - 锚点是**事先计划好**的验证点（从一开始就知道这里必须停）。
 * 两者并存，一个兜底一个定调。
 */
export interface RouteAnchor {
  id: string;
  /** 在路线上的序号，从 1 开始 */
  order: number;
  title: string;
  /** 这个路标要向现实问的那个问题 */
  question: string;
  /** 需要什么真实信息 / 数据 */
  needs: string;
  /** 验证方式 */
  method: 'user' | 'device' | 'experiment' | 'data' | 'mixed';
  /** 具体怎么验：找谁、用哪台设备、看哪个数 */
  methodDetail: string;
  /** 什么结果算通过——**必须事前写死** */
  passIf: string;
  /** 什么结果算不通过（触发改线） */
  failIf: string;
  /**
   * 暂定 = 这个锚点是 AI 在没有真实数据的情况下先占的位，
   * 等前面的锚点拿到数据后会被重新规划。只有当前锚点是确定的。
   */
  tentative?: boolean;
  /** 软锚点：有数据就用，没有也不阻塞探索。默认（false）是硬闸，必须拿到结果才能往下走。 */
  soft?: boolean;
  status: 'pending' | 'waiting' | 'passed' | 'failed' | 'skipped';
  /** 挂在这一段上的探针（AI 设计或用户配的），结果回来自动结算这个锚点 */
  probeIds?: string[];
  result?: {
    verdict: 'pass' | 'fail' | 'unclear';
    summary: string;
    /** 数据来自哪：人回填 / 设备探针 */
    origin: 'human' | 'probe';
    at: number;
  };
  /** 到达（转入 waiting）的时间 */
  reachedAt?: number;
  settledAt?: number;
}

/** 一次改线：真实数据把后面的路改了，记下来是为了能回看"为什么会走到这" */
export interface RouteRevision {
  at: number;
  /** 触发改线的锚点 */
  anchorId: string;
  anchorTitle: string;
  /** 现实说了什么 */
  reason: string;
  /** 路线怎么变了 */
  note: string;
  /** 改线前后的剩余锚点标题，便于对比 */
  before: string[];
  after: string[];
}

/**
 * 探索路线：针对长期问题先规划一条路，路上放几个必须拿真实数据才能跨过的锚点。
 *
 * 关键约束（见 routeService）：
 * 1. 只有当前锚点是确定的，后面的一律 tentative——AI 一次性把 7 个锚点全定死，
 *    后面那几个本身就是一大段没根据的推理，正是这套东西要治的病。
 * 2. 已经 passed / failed 的锚点**冻结**，改线只能动后面的。
 */
export interface ExplorationRoute {
  id: string;
  goal: string;
  createdAt: number;
  version: number;
  anchors: RouteAnchor[];
  revisions: RouteRevision[];
}

export const ANCHOR_METHOD_LABEL: Record<RouteAnchor['method'], string> = {
  user: '问真实用户',
  device: '设备实测',
  experiment: '做实验',
  data: '查真实数据',
  mixed: '组合验证',
};

// ========== 框架先行：先跟用户把「打算写哪几篇」对齐，再一篇一篇填 ==========
/**
 * 框架里的一条 = 将来的一篇笔记。
 * 这一层**只有标题和一句话**，没有正文——它的全部意义是让用户能在三十秒内看完并改掉。
 */
export interface OutlineItem {
  id: string;
  title: string;
  /** 这一篇要回答什么（一句话） */
  question: string;
  /** 为什么值得单独成一篇 */
  why?: string;
  /** keep = 要写；drop = 用户说不关心（保留记录，可撤销） */
  state: 'keep' | 'drop';
  /** 用户改过标题或问题——后面填充时按用户的说法走 */
  edited?: boolean;
  /** 这条是用户自己加的 */
  byUser?: boolean;
  /** 确认后落成了哪个节点 */
  nodeId?: string;
}

/**
 * 一份还没开始写的目录。
 *
 * status: draft = 还在跟用户对齐，一篇正文都没生成；
 *         confirmed = 已确认，节点已建好（空壳），开始一篇一篇填。
 */
export interface Outline {
  id: string;
  goal: string;
  createdAt: number;
  status: 'draft' | 'confirmed';
  items: OutlineItem[];
  /** 用户挑的「先写这一篇」 */
  startId?: string;
  /** 用户在框架阶段补的一句话，会带进后面每一篇的提示词 */
  userNote?: string;
  confirmedAt?: number;
  /** 和目录一起拟的「项目简报」：思路、难点、需要你的支持/资源/权限/预算 */
  brief?: ProjectBrief;
}

/**
 * 项目简报——把用户当成一个人来沟通，而不是丢给他一堆笔记。
 * 他真正想知道的是：这事怎么拆、大概怎么做、难在哪、需要他给什么。
 * 每一栏都很短（最多 3 条），三十秒能看完。
 */
export interface ProjectBrief {
  /** 大概的思路 / 方案，一两句 */
  approach: string;
  /** 难点 */
  hard: string[];
  /** 需要你（用户）做的、决定的 */
  support: string[];
  /** 需要的资源：数据、人、设备、外部服务 */
  resources: string[];
  /** 需要你授权 AI 去做的事 */
  permissions: string[];
  /** 预算估计（文字，给量级，不装精确） */
  budget: string;
  /** 短期能做到什么 */
  shortTerm: string;
  /** 长期靠积累和迭代能做到什么 */
  longTerm: string;
  /** 开工前要主动问用户的问题（只有用户知道答案的） */
  asks?: { topic: KeyInfoTopic; question: string }[];
  /** 分阶段目标：先小后大，第一阶段要小到 ¥10–20 就能跑起来 */
  stages?: { title: string; goal: string; weeks: number }[];
  /** 建议的启动资金（元）：提倡从小做起，先让 AI 活下来 */
  startCNY?: number;
  /** 这笔启动资金大概能让 AI 自主运行多久（一句话） */
  runEstimate?: string;
  /** 建议多少天回来看一次（7 或 14） */
  checkInDays?: number;
}

/**
 * 自主运行：用户在开工弹框里点了「允许自主运行」之后，AI 项目经理就当自己是个独立的人——
 * 不重要的事自己判断、不来打扰；用户回来时给一份「这段时间」的汇报。
 */
export interface Autonomy {
  on: boolean;
  grantedAt: number;
  /** 这个项目自主运行的启动资金（元）：花到这个数就停下来等用户 */
  budgetCNY: number;
  /** 多少天回来看一次 */
  checkInDays: number;
  /** 停下来的原因（on=true 但暂时停着）：预算花完 / 阶段做完在等 / 有很重要的事要用户拍板 */
  pausedFor?: 'budget' | 'stage' | 'important' | 'user';
  /** 上一次给用户汇报的时间 */
  lastReportAt?: number;
  /** 自主拆过几个新阶段（防止无限往下拆） */
  stageRounds?: number;
  lastStageAt?: number;
  /** AI 在服务广场花掉的钱（分），算进启动资金 */
  marketCents?: number;
}

/** 自主运行日志：回来汇报的原料 */
export interface AutoLogEntry {
  at: number;
  kind: 'did' | 'think' | 'stuck' | 'need';
  text: string;
  nodeId?: string;
}

/**
 * 关键信息（AI 记忆里「你交代过的」）：AI 项目经理主动问、用户亲口答的。
 * 和已核验事实分开放：这是用户关于自己的约束和意愿，他说了就算。
 */
/** 一天 × 一个模型的用量（钱包记账用） */
export interface ModelSpendDay { day: string; model: string; quota: boolean; calls: number; input: number; output: number; cny: number; lastAt: number }
export interface ProjectWalletLedger { model?: ModelSpendDay[] }

export type KeyInfoTopic = 'goal' | 'support' | 'resources' | 'permissions' | 'budget' | 'other';
export interface KeyInfo {
  id: string;
  topic: KeyInfoTopic;
  question: string;
  answer: string;
  /** pending = 还没问 / 问了没答；answered = 用户答了；skipped = 用户说不确定，让 AI 按常理假设 */
  status: 'pending' | 'answered' | 'skipped';
  /** 谁提出的这个问题：开工简报 / 醒来看一眼 / 花钱权限 / 用户自己补的 */
  source: 'brief' | 'pulse' | 'charter' | 'user';
  at: number;
  askedAt?: number;
  answeredAt?: number;
}

/**
 * 用户对简报的答复：给 AI 多大的花钱权限。
 * 0 = 花钱都先问我。单笔不超过 autoBuyCNY 的服务，AI 可以自己下单；超过的照样先问。
 */
export interface ProjectCharter {
  autoBuyCNY: number;
  /** 每月总共最多花多少（不填 = 不设总额，只看单笔） */
  monthlyCNY?: number;
  /** 用户的原话 */
  note?: string;
  confirmedAt: number;
  /** 允许 AI 项目经理在服务广场接单（用 AI 能完成的调研 / 写作类需求赚钱，收入进 AI 钱包） */
  allowJobs?: boolean;
}

/**
 * 生成节奏。
 * step = 写完一篇就停下来等人（默认）；auto = 老行为，一路写到底。
 *
 * 默认给 step 是有原因的：产出的速度一旦超过理解的速度，
 * 多出来的那部分就不是资产，是噪音。
 */
export type ExplorationPace = 'step' | 'auto';

export interface ChatMessage {
  role: 'user' | 'model';
  text: string;
  /** 发送时间：用来和对话流（FeedItem）按时间排在一起；老记录没有这个字段 */
  ts?: number;
  /** AI 在 Python 沙箱里真实跑过的代码和结果（图是 PNG data URL，最多 3 张） */
  run?: ChatRun;
}
export interface ChatRun { code: string; ok: boolean; stdout: string; error?: string; images: string[]; ms: number; files?: string[] }

// ========== 对话流（Agent Feed）==========
// 像 Codex 一样：AI 在干什么、需要人拍板的地方，都以一行字 / 一张问题卡出现在右侧聊天记录里。
export type FeedAskType = 'step' | 'branch' | 'contradicted' | 'reality' | 'anchor' | 'unattended' | 'halted' | 'outline' | 'batch' | 'charter' | 'info' | 'report' | 'digest' | 'realityPlan';
export interface FeedOption { id: string; label: string; primary?: boolean }
export interface FeedItem {
  id: string;
  ts: number;
  kind: 'status' | 'ask';
  /** 一行字 */
  text: string;
  /** 点开才看的补充说明 */
  detail?: string;
  /** 精简列表（框架草稿用） */
  list?: { title: string; sub?: string }[];
  /** 分栏小节（项目简报用）：一栏一个小标题 + 几条短句 */
  sections?: { label: string; items: string[] }[];
  /** 卡片底部的一句话（简报里的「短期 / 长期」） */
  foot?: string;
  tone?: 'info' | 'good' | 'warn';
  nodeId?: string;
  /** 额外引用（路标 id / 框架 id 等） */
  ref?: string;
  /** 同 key 的未答条目会被新条目替换（「正在写」→「写完了」只占一行） */
  key?: string;
  ask?: {
    type: FeedAskType;
    options: FeedOption[];
    /** 可选的一行输入：提交时等于选了 optionId，并把文字带上 */
    input?: { placeholder: string; optionId: string };
    answer?: { label: string; at: number; auto?: boolean };
  };
}

export interface AgentResult {
  agentType: string;
  timestamp: number;
  output: string;
  score?: number;
}

export interface ProblemNode {
  id: string;
  title: string;
  status: NodeStatus;
  confidence: number;
  dependencies: string[];
  notes: string;
  isCollapsed?: boolean;
  isCritical?: boolean;
  isPinned?: boolean;
  chatHistory?: ChatMessage[];
  agentResults?: AgentResult[];
  manualResults?: string;
  /** 节点笔记正文（Markdown）——每个节点是一篇可编辑的笔记 */
  fullNote?: string;
  /** 用户标签 */
  tags?: string[];
  /** 所属文件夹路径（Obsidian 式层级，用 / 分隔，如 "研究方向/材料"） */
  folder?: string;
  /**
   * 笔记类型：readme=项目说明，overview=项目总览主文件，direction=关键方向子节点（默认），
   * simulation=仿真笔记（一次可拖动的推演，正文由 SimSpec 渲染，**不参与状态流转**）
   */
  noteType?: 'readme' | 'overview' | 'direction' | 'simulation';
  /** 负责这个子任务的 Agent（AI 团队分工，类似公司部门负责人） */
  assignedAgent?: string;
  /** 人工核验：AI 探索的结论由人确认后置 true（人机分工 + 可信溯源的核心） */
  verified?: boolean;
  /** 核验时间 */
  verifiedAt?: number;
  /** 笔记最后编辑时间 */
  noteUpdatedAt?: number;
  /** 该笔记正文是否由 AI 自动维护（如总览）。用户一旦手动编辑即置 false，AI 不再覆盖 */
  autoNote?: boolean;
  taskType?: 'image' | 'code' | 'web' | 'research' | 'none';
  /**
   * 该节点当前的假设与证据。
   * 注意：与上面的 `confidence` 不是一回事——confidence 是模型自评的分数（自证），
   * hypothesis.belief 才是「有多少外部证据撑着」。两者不要混用。
   */
  hypothesis?: Hypothesis;
  /** 最近一次验证触发器命中的原因（用于界面提示，探索循环写入） */
  validationReason?: string;
  /** 属于路线上的哪一段（哪个锚点之前）。有路线时，探索循环只跑当前段的节点 */
  anchorId?: string;
  /**
   * 仿真规格。只有 noteType==='simulation' 的笔记才有。
   * 注意它**不产生任何 Evidence**：仿真是推理穿了滑块和曲线的外衣，
   * 通向现实的唯一出口是从这里生成一个探针（见 simSpec.simToProbeDraft）。
   */
  sim?: SimSpec;
  /** 用户在仿真笔记里拖到的参数值（下次打开还是这个状态） */
  simValues?: Record<string, number>;
  /** 这篇仿真笔记在验哪个节点的假设 */
  simSourceId?: string;
  /** 这个节点是从框架里的哪一条落下来的 */
  outlineItemId?: string;
  /** 该节点是从某条决策记录 fork（复刻）出来的 */
  forkOfDecisionId?: string;
  pendingDecision?: DecisionPoint;
  /** 用户在对话流里补的一句要求，下一次写这篇时带进提示词，写完即清空 */
  userAsk?: string;
  /** 自主运行时 AI 已经在这个岔路口自己做过一次决定（再遇到就直接往下走） */
  autoDecided?: boolean;
  x?: number;
  y?: number;
}

// ========== 决策节点持久化（重点功能）==========
/** 决策的一个候选项：选中或放弃，理由可选填 */
export interface DecisionOption {
  label: string;
  chosen: boolean;
  /** 选择理由（chosen=true）或放弃理由（chosen=false），可不填 */
  reason?: string;
}

export type DecisionTrigger = 'manual' | 'delete_node' | 'invalidate' | 'explore' | 'fork' | 'contradicted';

/** 一条持久化的决策记录：过程 + 当时的节点子树快照（可随时 fork 复刻） */
export interface DecisionRecord {
  id: string;
  /** 决策发生的节点 */
  nodeId: string;
  nodeTitle: string;
  /** 决策问题 / 背景 */
  question: string;
  options: DecisionOption[];
  trigger: DecisionTrigger;
  /** 决策当时该节点及其子树的完整快照（深拷贝），fork 的依据 */
  snapshot: ProblemNode[];
  createdAt: number;
  /** 从此决策 fork 出的分支记录 */
  forks?: { rootNodeId: string; createdAt: number }[];
}

export interface DecisionPoint {
  nodeId: string;
  context?: string;
  options: {
    label: string;
    action: 'continue' | 'add_subproblem' | 'terminate';
    description?: string;
  }[];
}

export interface User {
  username: string;
  role: 'admin' | 'user';
  email?: string;
  /** 显示用的名字：微信昵称 / 打码的手机号（微信、手机号账号的 email 是内部地址，不给人看） */
  displayName?: string;
  /** 怎么注册的：邮箱 / 微信 / 手机号 */
  kind?: 'email' | 'wechat' | 'phone';
}

export interface UserStats {
  username: string;
  sessionCount: number;
  totalActiveSeconds: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  lastActiveTimestamp: number;
}

// ========== 研究相关类型 ==========
export interface KnowledgeCard {
  id: string;
  title: string;
  content: string;
  sourceNodeId: string;
  sourceNodeTitle: string;
  tags: string[];
  createdAt: number;
  importance: 'high' | 'medium' | 'low';
  category?: 'fact' | 'theory' | 'insight' | 'question' | 'method';
  confidence?: number;
}

export interface ResearchFinding {
  id: string;
  insight: string;
  sourceNodeId: string;
  sourceNodeTitle: string;
  evidence: string[];
  importance: 'high' | 'medium' | 'low';
  createdAt: number;
  title?: string;
  description?: string;
  type?: 'discovery' | 'contradiction' | 'gap' | 'connection';
  significance?: 'high' | 'medium' | 'low';
}

export interface ResearchProgress {
  totalNodes: number;
  exploredNodes: number;
  knowledgeCardsCount: number;
  findingsCount: number;
  coveragePercent: number;
  // 扩展属性 - ResearchPanel组件需要
  coverageScore: number;
  answeredQuestions: number;
  totalQuestions: number;
  knowledgeCards: number;
  findings: number;
  explorationDepth: number;
}

// ========== 意图分析类型 ==========
export type ExplorationMode = 'research' | 'build';

/** Domain lens used to render one question's exploration world. */
export type ExplorationWorldDomain = 'general' | 'physics' | 'business' | 'biology' | 'society';
export interface ExplorationWorldSettings {
  /** In auto mode keep the last manual choice available without forcing it. */
  mode?: 'auto' | 'manual';
  domain: ExplorationWorldDomain;
  updatedAt: number;
}

export interface IntentAnalysis {
  mode: ExplorationMode;
  confidence: number;
  suggestedTitle: string;
  reasoning: string;
  subTasks?: string[];
  keyQuestions?: string[];
}

// ========== 项目类型（扩展版）==========
export interface Project {
  /** 用户对项目简报的答复（花钱权限） */
  charter?: ProjectCharter;
  /** AI 记忆：用户交代过的关键信息 + 还要问的问题 */
  keyInfo?: KeyInfo[];
  /** 项目钱包：模型调用按天汇总的账（服务订单在服务端，按需读取） */
  wallet?: ProjectWalletLedger;
  /** 用户授权的自主运行 */
  autonomy?: Autonomy;
  /** AI 用模型的策略：省钱 / 均衡（默认）/ 效果优先——难的活换强模型、简单的活用便宜模型 */
  modelPolicy?: 'save' | 'balanced' | 'best';
  /** 成果播报（最新的在前）：做了什么、心得、闭环、你的成长 */
  digests?: import('./services/digest').Digest[];
  /** 现实验证：AI 发出去的问卷、预售页、企业查询，以及回收到的数字 */
  realityChecks?: import('./services/realityActions').RealityCheck[];
  /** AI 项目经理简介：能接什么活、攒下了什么、需要什么（AI 起草，用户确认后挂到服务广场） */
  pmProfile?: import('./services/pmProfile').PmProfileState;
  /** 自主运行日志 */
  autolog?: AutoLogEntry[];
  /** 用户维护的项目目标与范围，AI 摘要不得覆盖。 */
  overviewBrief?: string;
  /** User-owned acceptance criteria, never inferred from AI completion. */
  overviewSuccessCriteria?: string;
  overviewMigration?: { version: 1; at: number; originals: ProblemNode[] };
  id: string;
  name: string;
  metaProblem: string;
  /** 每篇问题的团队、探究轮次和事实看板；root 表示项目核心问题。 */
  inquiries?: Record<string, import('./services/inquiry').InquiryWorkspace>;
  /** 每个问题范围独立的探索世界视图配置；key 为 root 或问题节点 ID。 */
  explorationWorlds?: Record<string, ExplorationWorldSettings>;
  /** 项目内的探索阶段树：完整快照及并存的探索分支。 */
  worktree?: import('./services/projectWorktree').ProjectWorktree;
  nodes: ProblemNode[];
  createdAt: number;
  summaryNote?: string;
  explorationMode?: ExplorationMode;
  intentAnalysis?: IntentAnalysis;
  knowledgeCards?: KnowledgeCard[];
  researchFindings?: ResearchFinding[];
  butlerChatHistory?: ChatMessage[];
  /** 决策记录（持久化，随项目保存） */
  decisions?: DecisionRecord[];
  /** 探针（现实验证），与 decisions 一样随项目自动持久化，零新增基础设施 */
  probes?: Probe[];
  /** 探索路线（含锚点路标），随项目自动持久化 */
  route?: ExplorationRoute;
  /** 这个项目打算写哪几篇（框架先行）。draft 阶段一篇正文都不会生成。 */
  outline?: Outline;
  /** 生成节奏：step=写完一篇就停（默认），auto=一路写到底 */
  pace?: ExplorationPace;
  /** 对话流：进度行 + 问题卡，随项目持久化 */
  feed?: FeedItem[];
  /** 项目的「活着」状态：长期关注、低频醒来看一眼（见 services/projectPulse.ts） */
  life?: ProjectLife;
}

// ========== 项目活着（长期关注）==========
// 项目默认都是活着的：不是一直在生成，而是像人一样长期挂在心上，隔一段时间醒来看一眼有没有新线索。
export type PulseKind = 'inspiration' | 'clue' | 'evidence' | 'question';
export interface PulseNote {
  id: string;
  at: number;
  kind: PulseKind;
  title: string;
  detail: string;
  /** 关联的笔记标题（如果有） */
  relatedTitle?: string;
  /** 联网搜索得到的出处（只有能对上搜索结果的才有） */
  url?: string;
  site?: string;
  /** 值得打扰用户（只有这种才会在对话流里出一行） */
  notable?: boolean;
  /** 用户已转成事实候选 / 已忽略 */
  handled?: 'fact' | 'dismissed';
}
export interface ProjectLife {
  /** watching = 点亮了（活着、会按节奏醒来）；paused = 用户让它待机了 */
  state: 'watching' | 'paused';
  /** 什么时候点亮的（算「已点亮 N 天」用；老项目没有，就从创建时间算） */
  litAt?: number;
  /** 用户选的基础节奏（小时） */
  cadenceHours: number;
  /** 实际下一次醒来（会因为「最近没新东西」或「用户很久没来看」而拉长） */
  nextWakeAt: number;
  lastWakeAt?: number;
  /** 连续几次醒来都没发现值得记的东西 */
  quietStreak: number;
  /** 用户最近一次打开这个项目 */
  lastViewedAt?: number;
  /** 最近一次醒来的一句话（给状态行用） */
  lastSummary?: string;
  /** 最近一次在对话流里打扰用户的时间（每个项目一天最多一次） */
  lastNotifiedAt?: number;
  journal: PulseNote[];
}

// ========== Artifact 类型 ==========
export interface Artifact {
  id: string;
  type: 'code' | 'image' | 'document' | 'chart' | 'other' | 'component' | 'style';
  title: string;
  content: string;
  language?: string;
  createdAt: number;
  nodeId?: string;
  version?: number;
  description?: string;
}

// ========== 用户反馈类型 ==========
export interface UserFeedback {
  id: string;
  artifactId?: string;
  rating?: number;
  comment?: string;
  createdAt: number;
  type?: 'bug' | 'feature' | 'improvement';
  content?: string;
  status?: 'pending' | 'in-progress' | 'resolved';
}

// ========== 消息类型 ==========
export interface Message {
  id: string;
  content: string;
  username: string;
  author?: string;
  createdAt: number;
}

// ========== Discovery 类型（用于长期探索）==========
export interface Discovery {
  id: string;
  type: 'breakthrough' | 'significant' | 'minor' | 'pending';
  title: string;
  description: string;
  evidence: string[];
  nodeId: string;
  timestamp: number;
  importance: number;
  summary?: string;
  content?: string;
  relatedNodeIds?: string[];
  confidence?: number;
  verifiedAt?: number;
}

export interface ExplorationConfig {
  intensity: ExplorationIntensity;
  maxConcurrent?: number;
  autoSave?: boolean;
}

export interface ExplorationSession {
  id: string;
  projectId: string;
  startTime: number;
  endTime?: number;
  status: 'running' | 'paused' | 'completed' | 'error';
  discoveries: Discovery[];
  nodesExplored: number;
  totalNodes: number;
  config?: ExplorationConfig;
}

export type ExplorationIntensity = 'low' | 'medium' | 'high' | 'light' | 'moderate' | 'intensive';
