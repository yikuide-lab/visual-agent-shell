# VAS 学习功能

> 学习功能包括资料入库，以及研读和科研沉淀。  
> 参考：NeoRead 的多阶段 `Processing.phase/status` + 渐进披露进度；**不**默认捆绑 ONNX 版面模型。

## 1. 语义

「学习」在 VAS 里不是静默 Agent memory，而是可观察的 **Learning Job**：

| 块 | 含义 | 入口 |
|----|------|------|
| Job 运行时 + 进度 UI | 多阶段、可恢复；一次只露当前阶段 | 顶栏 `LearningProgressChip` |
| 资料入库（ingest） | 导入 → 本地解析 → staging 发布 → KB upsert | 知识库「导入并学习」 |
| 会话沉淀（distill） | 赞踩/结果面板 → 草稿 → **用户确认** → KB 或 Skill | 「提炼教训」/ 踩 / Skill |
| 研读（study-paper） | 抽取 → 结构化 → 索引 → **读后卡确认** | 欢迎页「研读」席 / 知识库「研读论文」/ DOI·arXiv |
| 科研沉淀 | 综述 / 假设 / 实验设计（确认后入库） | 知识库科研工具条 |
| 锚定批注 | 给已有文档追加 `## 批注` 块 | 文档编辑区「添加批注」 |

硬边界：

- 用户学习数据保存在项目的学习目录中
- 叙述性 → 知识库；程序性 → `skillsCreate`
- 短记忆仍用 `.vca/project/context.md`
- **不**新建平行检索面；Agent 仍走 knowledge retrieve / consult / workflow `knowledge` 步
- 假设/实验卡可附带手动创建任务的命令提示；主进程不执行该命令

## 2. 存储布局

| 作用域 | 根目录 |
|--------|--------|
| 项目 | `<project>/.vca/learning/` |
| 全局 | `userData/learning/` |

```
learning/
  jobs.json
  work/<jobId>/             # staging
  published/<jobId>/        # 成功后 rename；失败保留 work/
```

启动时：残留 `status=running` → `queued` 再泵。

## 3. Job 模型（`src/shared/learning.ts`）

- **kind**：`ingest` | `distill-lesson` | `distill-skill` | `study-paper` | `distill-survey` | `distill-hypothesis` | `distill-experiment`
- **status**：`queued` | `running` | `waiting` | `failed` | `complete` | `paused`
- **phase**
  - ingest：`queued` → `extracting` → `indexing` → `ready`
  - study-paper：`extracting` → `structuring` → `indexing` → `drafting` → `awaiting_confirm` → `published`
  - distill*：`drafting` → `awaiting_confirm` → `published`

IPC：`learning:list` / `enqueue` / `pause` / `retry` / `cancel` / `confirm` / `annotate` + `learning:changed`。

## 4. 资料入库（ingest）

支持：`.md` / `.txt` / `.html` / `.pdf`（pdfjs 文本层 + **版面增强**）。发布后 tags：`ingest`、`source:<ext>`。

### PDF 版面

实现：`src/main/learning-pdf-layout.ts`、`src/main/learning-doclayout-onnx.ts`、`src/main/learning-ocr.ts`

1. 文本坐标聚块（阅读顺序块 + `p{N}-b{i}` 锚点）；若存在可选本地权重（`$VAS_DOCLAYOUT_ONNX` 或 `~/.vas/study-models/doclayout_yolo.onnx`）自动走 DocLayout-YOLO ONNX，否则透明回退启发式
2. 低文本扫描页自动触发可选 OCR 流水线（`pdftoppm` + `tesseract` CLI 或可注入引擎，缺失时降级提示）
3. 图注启发式（`Fig.` / `Figure` / `图` / `表`）+ 大空隙候选区
4. 可选提取内嵌位图 → `figures/*.png|jpg`（sharp 辅助 raw→png）
5. staging 写出 `layout.json`；研读正文带图表 Markdown 占位；KB 增加 `figure` 分块

研读席提供完整 PDF 阅读器 UI（见 §9），含双语 reflow、批注 PDF 导出与对象级暗黑/护眼主题（不把大型模型权重打进安装包）。

## 5. 研读（study-paper）— L1 / L3 元数据

1. 抽取本地文件（PDF 走版面分析），或仅凭 DOI/arXiv（Crossref / arXiv API，失败回退本地启发式）
2. `parsePaperStructure`：标题 / 摘要 / 章节锚点
3. 索引正文为 KB 文档（`category: paper`，`domain: research`，节块带 `anchor`；有版面时 tags `pdf-layout`）
4. 生成读后卡草稿 → `awaiting_confirm` → 确认写入 `paper-card-*`（tags：`reading-card`）

## 6. 锚定批注（L2）

`learning:annotate`：在文档正文追加 `## 批注` / `### 批注 · \`anchor\``，重建分块。  
研读阅读器可从 PDF/正文选区生成锚点（如 `p{N}:quote`）；知识库侧栏仍支持手填锚点。

## 7. 综述 / 假设 / 实验（L3 / L4）

| kind | 输入 | 输出（确认后） |
|------|------|----------------|
| `distill-survey` | 多选文档 id | `survey-*`，tags `survey` |
| `distill-hypothesis` | 标题 + 摘录 | `hypothesis-*` + 可选任务命令提示 |
| `distill-experiment` | 标题 + 摘录 | `experiment-*` + 可选任务命令提示 |

模板实现：`src/main/learning-research.ts`。

## 8. 会话沉淀

结果面板「提炼教训」、聊天踩 → `distill-lesson`；Skill 路径不变。

## 9. UI

- `LearningProgressChip`：进度胶囊 + 按 kind 切换确认对话框标题（研读阅读器打开时，`study-paper` 确认改走右栏，避免双弹层）
- **研读阅读器** `StudyReaderWorkspace`：选文件/DOI 入队后立即进入三栏（目录 / PDF.js 或 Markdown / 读后卡·批注·助读）；进度挂顶栏，不挡阅读。欢迎席与知识库「研读」共用 `openStudyReader`
- 知识库：研读按钮、DOI 输入、综述多选、假设/实验、批注表单

## 10. 研读知识包（AWF 发布 / 安装）

契约：`vas.knowledge-pack.v1`（`src/shared/knowledge-pack.ts`）。

- **产物**：读后卡 / 综述等文档元数据 + chunk 索引（+ 可选可再分发源文件哈希）；**默认不含**全文 PDF。
- **导出/发布**：知识库侧栏「发布到 AWF」→ IPC `knowledge:export-pack` / `knowledge:publish-awf`（需登录）。
- **可见性**：`private`（分享 token） / `team`（绑定 AWF Agent Team） / `public`。
- **计价**：`price_credits = 0` 免费；`> 0` 首次安装走积分购买（平台抽成对齐 slices ≈30%）。Team 可见且标价时，owner 可「团队购入」为全员写 entitlement。
- **安装**：市场「知识包」页或 IPC `knowledge:install-awf-pack` → 写入 `settings.knowledge.teamPack.url`（download + ETag）→ `refreshTeamCache` → 只读 `team` 检索。

单测：`tests/knowledge-pack.test.ts`。

## 11. 明确不做

- 将大型 ONNX 权重 / Tesseract 二进制直接打进应用安装包（仅按需从本机 `~/.vas/study-models/` 或系统 PATH 加载）  
- 自动 memory / 无确认写 KB  
- 主进程执行任务创建命令  
- 独立「学习」导航双轨  
- 默认上传版权不明全文 PDF / 真实法币支付 / 云端跑研读 Job  

