---
name: free-model-seeker
description: >-
  说明本机「免费模型搜索」口径：从 settings.providers 扫描免费候选，
  以 priceTier=free 为真相源，复用 usagePriority 1–5。无执行逻辑。
---

# 免费模型搜索（静态说明）

本技能仅供 VAS Agent / 内核发现，**不执行任何代码**。实际扫描与写回在壳内模块 `free-model-seeker`（设置 → 界面开关 +「模型与套餐」面板）。

## 真相源

- 免费列表：`providers.*.models.*.priceTier === "free"`
- 优先级：同一模型上的 `usagePriority`（1–5，越大越优先；省略=中性）
- **不**维护平行的 `settings.freeModels[]`

## 扫描候选（并集）

1. **已标记**：显式或解析后的 `priceTier === "free"`
2. **ID 启发式**：模型 ID 词元含 `free` / `gratis` / `trial`，或含「免费」「试用」（词元切分，避免 `minimax` 被 `mini` 误伤）
3. **套餐备注**：`plan.usageIntent.note` 匹配免费档措辞时，该套餐下全部模型入选

## 写回规则

- 须用户在面板点「标记为免费」后才写 `priceTier: "free"`（不静默写盘）
- 应用标记保留既有 `usagePriority` / `cls` 等字段
- 「取消免费标记」删除 `priceTier`，回落前缀表 / 默认

## 不做的事

- 联网抓取供应商配额页
- 自动改路由绑定或内核默认模型
- 在插件运行时执行 JS
