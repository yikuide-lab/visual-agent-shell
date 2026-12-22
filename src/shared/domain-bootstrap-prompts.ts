/**
 * AI 建领域常用场景提示词模板（分批展示，可换一批）。
 * 文案为中文源键；UI 用 t() 翻译展示，选中后写入描述框原文（中文源）。
 */
export const DOMAIN_BOOTSTRAP_PROMPT_BATCH_SIZE = 6;

/** 场景提示词池（稳定顺序；换一批按偏移轮转）。 */
export const DOMAIN_BOOTSTRAP_PROMPT_TEMPLATES: readonly string[] = [
  "法律合同审查与条款比对",
  "软件研发：编码、评审与发布说明",
  "市场营销文案与多渠道投放优化",
  "数据分析报告与指标解读",
  "客服工单分类与回复草稿",
  "学术论文调研与文献综述",
  "产品需求澄清与用户故事拆分",
  "运维排障与事故复盘纪要",
  "财务对账与费用报销审核",
  "多语言文档翻译与术语统一",
  "教育课件设计与练习题生成",
  "招聘 JD 撰写与简历初筛",
  "医疗科普内容审校与风险提示",
  "电商详情页文案与卖点提炼",
  "游戏剧情对白与任务设计",
  "政务公文起草与格式校对",
  "开源项目 Issue 分流与贡献指南",
  "安全合规检查与整改建议",
];

/** 按批次偏移取当前可见模板（环形）。 */
export function domainBootstrapPromptBatch(
  offset: number,
  pool: readonly string[] = DOMAIN_BOOTSTRAP_PROMPT_TEMPLATES,
  size: number = DOMAIN_BOOTSTRAP_PROMPT_BATCH_SIZE,
): string[] {
  if (pool.length === 0 || size <= 0) return [];
  const start = ((offset % pool.length) + pool.length) % pool.length;
  const out: string[] = [];
  for (let i = 0; i < Math.min(size, pool.length); i += 1) {
    out.push(pool[(start + i) % pool.length]!);
  }
  return out;
}

/** 下一批偏移（步长 = batch size）。 */
export function nextDomainBootstrapPromptOffset(
  offset: number,
  poolSize: number = DOMAIN_BOOTSTRAP_PROMPT_TEMPLATES.length,
  size: number = DOMAIN_BOOTSTRAP_PROMPT_BATCH_SIZE,
): number {
  if (poolSize <= 0) return 0;
  return (offset + size) % poolSize;
}
