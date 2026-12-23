import catalog from './physical-services.json';
import { t } from './language';

export interface PhysicalStatus {
  id: string;
  canQuery?: boolean;
  canSubmit?: boolean;
  configured?: boolean;
  environment?: 'sandbox' | 'production';
}
export type PhysicalService = typeof catalog[number];
export type PhysicalResult = {
  service: string; action: string; queriedAt: number; environment?: PhysicalStatus['environment'];
  rows: Record<string, string | number>[];
};
export const physicalServices = catalog;
export const physicalTitle = (s: PhysicalService) => t(s.title, s.titleEn);
const normalize = (s: string) => s.toLowerCase().replace(/[\s_-]+/g, '');
export function filterPhysical(search: string, category: string) {
  const query = normalize(search);
  return catalog.filter(s => (category === 'all' || category === s.category) && (!query ||
    [s.provider, s.title, s.titleEn, s.id, ...s.keywords, s.description, s.descriptionEn, s.provider + s.title, s.title + s.provider]
      .some(term => normalize(term).includes(query))));
}

/** 事实看板的推荐仅在本机匹配。不会把项目原文传给第三方或写进公开求助。 */
export function suggestPhysical(claim: string) {
  const text = normalize(claim);
  return catalog.map(item => {
    const score = [item.provider, item.title, ...item.keywords].reduce((n, word) =>
      text.includes(normalize(word)) ? Math.max(n, word.length) : n, 0);
    return { item, score };
  }).filter(x => x.score).sort((a, b) => b.score - a.score).slice(0, 3).map(x => x.item);
}

const printing = () => [
  t('请协助核对模型尺寸、材料、颜色与件数，提供含运费的报价和预计交期。模型文件私下提供。', 'Check dimensions, material, color and quantity. Quote shipping and lead time. Model files will be shared privately.'),
  t('提供注明尺寸单位、材料、数量的报价单和预计交期', 'Provide a quote with units, material, quantity and estimated delivery'),
];
const briefs: Record<string, () => string[]> = {
  'sculpteo': printing, 'jlc-3d': printing,
  'jlc-pcb': () => [
    t('请核对 PCB 尺寸、层数、数量和贴片要求，列出打样与元器件费用。Gerber 和 BOM 私下提供。', 'Check PCB size, layers, quantity and assembly requirements. Itemize board and component costs. Gerber files and BOM will be shared privately.'),
    t('交付板材规格、分项费用、缺料说明与预计交期', 'Supply board specifications, itemized costs, component shortages and lead time'),
  ],
  'uber-direct': () => [
    t('请确认配送区域、物品规格、取送时段和费用。具体地址及联系方式私下提供。', 'Check coverage, parcel limits, pickup window and delivery fees. Addresses and contacts will be shared privately.'),
    t('提供可配送范围、报价及预计送达时间', 'Provide service area, quote and estimated arrival'),
  ],
  'serve-robotics': () => [
    t('请核对目标区域是否支持机器人配送，说明物品限制和收取方式。', 'Check robot delivery coverage, package restrictions and handoff requirements.'),
    t('交付覆盖范围、取送流程、费用和无法配送时的处理方案', 'Provide coverage, handoff steps, pricing and a fallback plan'),
  ],
  'aws-physical-ai': () => [
    t('请评估现有机器人集群的任务规划方案，先用仿真验证，不操作现场设备。', 'Evaluate task planning for a robot fleet in simulation only. Do not operate on-site equipment.'),
    t('提供架构图、仿真结果、实施成本与局限', 'Provide architecture, simulation results, deployment costs and limitations'),
  ],
  'home-assistant': () => [
    t('请协助排查传感器状态读取问题，说明所需设备和网络配置。无需账号或远程控制权限。', 'Help diagnose sensor readings and explain the required network setup. No credentials or remote access will be shared.'),
    t('提供配置检查清单和本地验证方法', 'Provide a configuration checklist and local verification steps'),
  ],
  'rentahuman': () => [
    t('请说明可到场的城市、技能、可用时间、费用与交付方式。', 'Describe city, skills, availability, costs and deliverables for the on-site task.'),
    t('提供任务完成记录及未完成事项说明', 'Provide a completion record and note any unfinished items'),
  ],
  'humantask': () => [
    t('请在允许拍照的公开场所核对门店和商品信息，记录时间和可见价格，避开人脸和私人信息。', 'Check store and product details where photography is permitted. Record time and visible prices without capturing faces or private information.'),
    t('交付带时间的现场记录和核查清单，注明无法核实的项目', 'Provide a dated site record and checklist identifying any unverified items'),
  ],
  'prolific': () => [
    t('请根据目标人群、样本量和截止时间设计招募方案，估算参与者报酬和平台费用。', 'Plan recruitment by audience, sample size and deadline. Estimate participant compensation and fees.'),
    t('提供筛选条件、预计有效样本量和分项预算', 'Provide screening criteria, expected valid sample size and an itemized budget'),
  ],
};
export function physicalDraft(s: PhysicalService) {
  const spec = briefs[s.id]?.();
  if (!spec) return;
  return {
    title: t('寻求协助 · ', 'Help with ') + physicalTitle(s) + ' · ' + s.provider,
    requirements: spec[0] + '\n' + t('涉及第三方费用或正式下单，请先报总价并等我确认。', 'Wait for my approval of the full quote before ordering or incurring fees.'),
    acceptance: spec[1],
  };
}

// 家庭设备只从用户浏览器连接。禁止透传站点登录信息、跟随重定向或访问任意设备操作。
export type DeviceInput = { origin: string; token: string; entity: string };
export async function homeAssistant(input: DeviceInput, action: 'read' | 'turn_on' | 'turn_off', fetchImpl = fetch) {
  const { origin, token, entity } = input;
  let url: URL;
  try { url = new URL(origin.trim()); }
  catch { throw new Error(t('实例地址格式不正确。', 'Invalid instance URL.')); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/')
    throw new Error(t('请填写 Home Assistant 的 HTTPS 根地址。', 'Use the HTTPS origin of your Home Assistant instance.'));
  if (!/^(sensor|binary_sensor|light)\.[a-z0-9_]{1,150}$/.test(entity) || !token.trim())
    throw new Error(t('请填写令牌和有效的传感器或灯光实体 ID。', 'Enter a token and a valid sensor or light entity ID.'));
  const read = action === 'read';
  if (!read && (!(action === 'turn_on' || action === 'turn_off') || !entity.startsWith('light.')))
    throw new Error(t('仅支持控制指定灯光。', 'Only a specific light can be controlled.'));
  const path = read ? '/api/states/' + entity : '/api/services/light/' + action;
  let response;
  try {
    response = await fetchImpl(url.origin + path, {
      method: read ? 'GET' : 'POST', headers: { Authorization: 'Bearer ' + token.trim(), 'Content-Type': 'application/json' },
      ...(read ? {} : { body: JSON.stringify({ entity_id: entity }) }),
      redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(12000),
    });
  } catch { throw new Error(t('连接失败，请检查 HTTPS 地址和跨域设置。', 'Connection failed. Check HTTPS and CORS settings.')); }
  if (!response.ok) throw new Error(`Home Assistant · HTTP ${response.status}`);
  if (!read) return;
  const data = await response.json().catch(() => null);
  if (data?.entity_id !== entity || typeof data.state !== 'string') throw new Error(t('设备返回格式不正确', 'Invalid device response'));
  return { value: data.state.slice(0, 150), unit: String(data.attributes?.unit_of_measurement ?? '').slice(0, 25) };
}
