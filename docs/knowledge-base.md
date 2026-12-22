# VAS 知识库：产品与架构参考

> 知识库的宗旨、概念、功能和约定。

---

## 1. 宗旨

知识库（KB）让 VAS 在本地、按作用域保存**可检索的叙述性知识**，并在 Agent「讨论咨询」等路径上以**受控上下文**注入，而不是靠模型臆造或把长文塞进 `context.md`。

具体使命：

| 维度 | 说明 |
|------|------|
| **咨询 grounding** | 讨论咨询前检索 → 格式化事实包 → 拼进 `runVasAgentChat.context`；未命中则说明，不编造 KB 内容。 |
| **项目 / 全局记忆** | `project` 跟仓库走（`.vca/kb/`）；`global` 跨项目个人库（`userData/kb/`）。 |
| **协作边界** | 检索层由 `KnowledgeScope` / `CollabScope.knowledge` 约束；`team` 只读缓存可检索但拒绝写入，`remote` 等未接线层 **fail-closed**（空命中 / 拒绝写入）。 |
| **本地优先** | 默认可离线；无强制云端索引；备份≈拷目录。 |
| **与任务图硬边界** | 任务记录负责任务生命周期；KB 保存文档片段与领域实体关系。两者不互为存储。 |

产品分工：**任务记录管「做什么」→ workflow/collab 管「怎么跑」→ AWF 管「谁家机器算」→ KB 管「依据什么」。**

---

## 2. 范围与非目标

### 是什么

- Markdown 为主的文档库 + 切分后的 Chunk 目录索引。
- 同库最小知识图谱（实体 / 边；邻接查询）。
- 面向 Host / VAS Agent 的检索与 context 拼装 API。
- 可插拔图后端契约（`GraphBackend`），默认 JSON 邻接。

### 不是什么

| 非目标 | 说明 |
|--------|------|
| FalkorDB / Neo4j 等旁路图库 | 不安装、不随包分发。 |
| 云端同步协议 | `team` 为只读拉取缓存（localPath / url + etag），不做双向同步；`remote` 仍预留。 |
| 任务图镜像 | 不把任务图当作知识图谱主数据；任务 id 仅可作实体属性。 |
| 替代 `context.md` / notes | 短项目记忆仍用 `context.md`；notes 可共存，并可导入知识库。 |
| 默认语义向量库 | embedding 混合检索为可选项，默认关闭。 |

---

## 3. 核心概念

| 概念 | 含义 |
|------|------|
| **Scope** | `project` \| `global` \| `team` \| `remote`。前二者可写盘；`team` 只读缓存；`remote` 预留 fail-closed。 |
| **Document** | 源文档元数据：`id`、`title`、`sourcePath`、`tags`、`mtime`、`summary?`、`scope`、`projectPath?`。 |
| **Chunk** | 检索/注入单元：归属 `docId`，带 `text`、`tags`、可选 `anchor`。按 Markdown 标题切分（`chunkMarkdownText`）。 |
| **Entity / Edge** | 图谱节点与有向关系（`rel` 起步枚举可扩展字符串）。 |
| **Catalog** | 每 scope 一份 `index.json`（documents + chunks）。 |
| **GraphBackend** | `upsertEntity` / `upsertEdge` / `getEntity` / `neighbors`（可选 `listEntities` / `path`）。实现 id：`json-adjacency`（默认）\| `sqlite-adjacency` \| `falkor`。 |
| **retrieve** | 返回 `hits` + 可选 `neighbors` + 已格式化 `contextBlock`。 |
| **retrieveContextForConsult** | 咨询专用：有命中才返回可注入字符串，否则 `""`（调用方 no-op）。 |
| **buildKnowledgeConsultContext** | 读 `settings.knowledge`（及可选 CollabScope）→ 调 store → 加「不臆造」规则前缀。 |

设置切片 `KnowledgeSettingsSlice`：`injectOnConsult?`（缺省 true）、`defaultScope?`、`maxContextChars?`、`graphBackend?`。

---

## 4. 功能清单（按层）

| 层 | 能力 |
|----|------|
| **存储** | project/global `index.json` catalog |
|  | Markdown 标题切分 ingest（inline body） |
|  | `graph.json` + `JsonAdjacencyBackend`（≤2 跳） |
|  | `team` 只读缓存：localPath / url + etag 拉取，写仍抛错 |
|  | `remote` 读空、写抛错 |
|  | 检索索引：倒排 + BM25，落盘 `fts.json` |
|  | SQLite FTS5 / `sqlite-adjacency`（当前不使用，检索使用倒排索引与 BM25） |
|  | 从 `.vca/notes` 一键导入（幂等） |
| **检索** | BM25 + 子串/标签/短语加权；limit≤8；字符硬顶 |
|  | 命中实体名 → 1 跳邻居进 context |
|  | 可选 embedding 混合检索（BM25 + 向量；默认关闭） |
| **IPC** | `knowledge:list/get/upsert/delete/retrieve/get-context` |
|  | `knowledge:import-notes` / `knowledge:graph` / `knowledge:graph-write` / `knowledge:team-refresh` |
|  | preload / bridge 暴露 |
| **设置 / UI** | `settings.knowledge`；设置页开关、默认 scope、embedding 配置 |
|  | 侧栏 `KnowledgePanel`：CRUD、检索预览、注入开关、笔记导入 |
|  | 条目管理：`enabled` / `priority`(0–10) / `category` / `domain`；列表筛选；检索跳过停用并按 priority 加权 |
|  | 图谱只读邻接视图（类型/关系/名称过滤，>200 节点截断） |
|  | 图谱编辑（project/global；team/remote fail-closed） |
| **Agent 注入** | `mode=chat` 前 `buildKnowledgeConsultContext` → merge context |
|  | 库空 / 关闭 / 故障 → no-op，不阻断咨询 |
|  | 按 `CollabScope.knowledge` 过滤咨询检索 |
| **协作** | Scope 类型扩展；CollabScope.knowledge 字段 |
|  | `team` 只读缓存 |
| **工作流** | `knowledge` 步骤：只读检索 → stepOutputs |

### 4.1 检索后端

检索使用倒排索引与 BM25。`better-sqlite3` 是原生模块，Electron 与测试所用的 Node 版本需要不同的 ABI，因此当前不使用 SQLite FTS5：

- `src/main/knowledge-search.ts`：倒排索引 + BM25（k1=1.2、b=0.75）；拉丁按词，CJK 单字 + 二元组；
  保留旧版子串命中、标签 +3、完整短语 +5 的加权语义。
- 每 scope 持久化 `fts.json`（与 `index.json` 同目录，随知识库目录拷贝）；内容签名不符或文件损坏
  时自动重建；team 缓存只读，索引只放内存，不写缓存目录。
- 契约不变：默认 limit 8、`maxContextChars` 字符硬顶、team/remote fail-closed、空库 no-op。

当前 `graphBackend` 为 `json-adjacency`。

### 4.2 `.vca/notes` 导入

- 项目：`<cwd>/.vca/notes/*.md`；全局：`<userData>/notes/*.md`（存在才导入）。
- 幂等：文档 id 由文件名确定性生成；同 sourcePath 且 mtime 未变 → 跳过，mtime 变化 → 覆盖更新。
  不做「笔记删除 → KB 文档删除」的反向同步。
- 文件名/大小沿用笔记白名单（≤1MB）；标题取首个 H1，否则文件名；tags 固定 `notes`。
- IPC `knowledge:import-notes`；侧栏按钮反馈新增 / 更新 / 跳过 / 失败计数。

### 4.3 只读图谱可视化

- IPC `knowledge:graph` → `KnowledgeStore.listGraph()`：合并 project/global 图与 team 只读缓存图，
  过滤悬空边；`remote` 为空。
- 侧栏「图谱视图」：实体类型 / 关系 / 名称子串过滤；按度数排序的邻接列表（`entity --rel--> other`）；
  超过 200 节点时保留高度数节点并提示截断。
- 只读：只读视图不提供编辑；project/global 的编辑见 §4.6。

### 4.4 工作流只读检索步骤 `knowledge`

```yaml
steps:
  - id: kb
    type: knowledge
    query: "{{ problem }} JWT 刷新流程"   # 支持 {{ }} / $step.output 变量替换
    scope: [project, team]                # 可选：project|global|team|remote|all（数组不能含 all）
    limit: 4                              # 可选：1–8，缺省 8
    tags: [auth]                          # 可选：全部标签须命中
  - id: answer
    type: llm
    deps: [kb]
    prompt: |
      仅依据以下检索块作答：
      {{ kb.output }}
```

- 触发链：`resources/workflow-engine/engine/executor.js`（`StepType.Knowledge`）→
  `workflow-agent.mjs` 的 `runKnowledge` hook → Host 反向 RPC `host/knowledge/retrieve` →
  `src/main/workflow-knowledge.ts` → `KnowledgeStore.retrieveHybrid`（embedding 关闭时等价 BM25）。
- scope 解析与咨询注入同源（`resolveConsultRetrieveScope`）：
  步骤 `scope` → `params.collabScope.knowledge` → `shared.collabScope.knowledge` →
  `loop.json`（`params.collabLoopId` / `params.loopId` / `shared.collabLoopId`）→ Host 设置 `defaultScope`。
  `remote` / 未接线层 fail-closed → 步骤成功但 `text=""`、`miss=true`。
- 输出（`stepOutputs[kb]`）：`{ text, hits[], count, miss, truncated, scope, embedding? }`。
  `text` 即咨询注入同款 contextBlock，`maxContextChars` 字符硬顶与截断标记完全复用；
  `{{ kb.output }}` 取 `text`。下游可按既有 `stepOutputs` 约定引用。
- 只读保证：Host 只调 `retrieve`，不调用 `upsertDocument` / `deleteDocument`；
  检索索引 `fts.json` 可能作为缓存写入，但不改变知识文档。
- 无命中不臆造：`miss=true`，`text=""`；不会自动生成占位内容。
- 知识库故障与咨询注入一致：按未命中处理，不阻断工作流。

### 4.5 可选 embedding 混合检索

设置 `settings.knowledge.embedding`（默认关闭，未配置时检索行为与 BM25 完全一致）：

```yaml
embedding:
  enabled: true
  endpoint: https://api.openai.com/v1   # 或完整 /embeddings 地址
  model: text-embedding-3-small
  apiKey: sk-…                          # 可选；仅存本机设置
```

- 协议：仅 OpenAI 兼容 `POST /v1/embeddings`，不新增依赖；网络调用可注入 fetcher（测试不联网）。
- 向量缓存：project/global `<scope>/vectors.json`（签名 = chunks + model + endpoint，**不含 apiKey**）；
  team 只读缓存只放内存。文档 / 模型 / 端点变化自动重建。
- 排序：BM25 与 cosine 各按本次最大值归一后 0.5/0.5 加权；`limit`、字符硬顶、team/remote
  fail-closed 契约不变。
- 回落：未配置 / HTTP 失败 / 超时 / 响应非法 / 语料 > 2000 chunks → 自动回落 BM25；
  结果 `embedding: { enabled, applied:false, fallback, error? }` 明确标记，UI 检索预览显示提示。
- 兜底：单批 ≤32 chunks、单文本 ≤4000 字符、单请求 15s 超时；apiKey 不写向量缓存、日志或 transcript。

### 4.6 图谱编辑

- IPC `knowledge:graph-write`：`op = upsert-entity | delete-entity | upsert-edge | delete-edge`；
  仅 project/global 可写，team/remote 返回既有 fail-closed 文案。
- 校验：id `[A-Za-z0-9][A-Za-z0-9._-]{0,119}`；name ≤120；type ≤40；summary ≤500；
  rel 为安全字符串（字母开头，允许数字/`._:-`，≤40）；边两端实体必须存在；weight 必须是有限数字。
- 落盘仍走 `JsonAdjacencyBackend` 的 `<scope>/graph.json`，结构与旧版读取兼容；
  summary 存 `entity.attrs.summary`，其它 attrs 原样保留。
- 删除实体同步删除关联边并返回 `removedEdges`；UI 先提示「将移除 N 条关联边」再确认。
- 侧栏「图谱视图」编辑模式：实体名称/类型/摘要、`from → rel → to` 加边、边列表删除；
  选择「全部（只读）」时不显示编辑表单。

---

## 5. 架构与关键路径

```
Renderer (KnowledgePanel / Settings)
    │  bridge.knowledge*
    ▼
Preload → IPC (src/shared/ipc.ts)
    ▼
Main (src/main/index.ts)
    ├─ KnowledgeStore (knowledge-store.ts)
    │     ├─ global: <userData>/kb/{index.json, fts.json, vectors.json}
    │     ├─ project: <cwd>/.vca/kb/{index.json, fts.json, vectors.json}
    │     └─ graph:   <project|global>/graph.json  (JsonAdjacencyBackend)
    ├─ knowledge-search.ts（倒排 + BM25，fts.json 持久化）
    ├─ knowledge-embedding.ts（可选 OpenAI /embeddings，vectors.json）
    ├─ knowledge-notes-import.ts（.vca/notes → KB，幂等）
    ├─ workflow-knowledge.ts（knowledge 步骤 → 只读 retrieve）
    ├─ workflow-agent.mjs（runKnowledge hook → host/knowledge/retrieve）
    └─ vasAgentChat(mode=chat)
          ├─ resolveChatCollabKnowledge（explicit / taskref / loop）
          └─ buildKnowledgeConsultContextAsync (knowledge-inject.ts)
                └─ retrieveContextForConsultAsync（按 CollabScope.knowledge）→ context 后缀
```

### 主要文件

| 路径 | 职责 |
|------|------|
| `src/shared/knowledge.ts` | 类型、`GraphBackend`、`KnowledgeSettingsSlice` |
| `src/shared/collab-scope.ts` | `CollabScope.knowledge`、`isImplementedKnowledgeScope`、展开检索 scope |
| `src/main/knowledge-store.ts` | 门面、catalog IO、检索、切分、JSON 图、图谱快照 |
| `src/main/knowledge-search.ts` | 倒排索引 + BM25、`fts.json` 读写 |
| `src/main/knowledge-embedding.ts` | 可选 embedding、`vectors.json`、余弦相似度 |
| `src/main/knowledge-notes-import.ts` | `.vca/notes` → KB 幂等导入 |
| `src/main/workflow-knowledge.ts` | 工作流 `knowledge` 步骤的只读检索装配 |
| `src/shared/knowledge-graph-edit.ts` | 图谱编辑校验 / 本地邻接更新（主进程与 UI 共用） |
| `resources/workflow-agent.mjs` | `runKnowledge` Host hook（scope 解析 + RPC） |
| `src/main/knowledge-inject.ts` | 咨询注入纯函数（可单测） |
| `src/main/index.ts` | IPC handlers + chat 注入接线 |
| `src/preload/index.ts` / `src/shared/bridge.ts` / `src/shared/ipc.ts` | 通道与类型 |
| `src/shared/knowledge-graph-view.ts` | 图谱可视化数据装配（纯函数） |
| `src/renderer/components/KnowledgeGraphPanel.tsx` | 图谱只读视图 + project/global 编辑 |
| `src/renderer/components/KnowledgePanel.tsx` | 侧栏 UI（文档 / 图谱 / 导入） |
| `src/renderer/i18n-knowledge-phase2.ts` | 向量检索与图谱编辑文案 |
| `src/renderer/components/SettingsModal.tsx` | 模块设置（含 embedding 配置） |
| `tests/knowledge-store.test.ts` | store + inject |
| `tests/knowledge-search.test.ts` | 索引、BM25、持久化与重建 |
| `tests/knowledge-embedding.test.ts` | embedding sanitize / 缓存 / 混合排序 / 回落 |
| `tests/knowledge-notes-import.test.ts` | notes 导入幂等与切分 |
| `tests/knowledge-graph-view.test.ts` | 图谱装配、过滤、截断、快照 |
| `tests/knowledge-graph-edit.test.ts` | 图谱写入校验、删除级联、team/remote 拒绝 |
| `tests/collab-scope.test.ts` | 协作 scope + team/remote 写入 fail-closed |

### 数据路径

| Scope | 根目录 | 写入 |
|-------|--------|------|
| `project` | `<cwd>/.vca/kb/` | 需活动项目 cwd |
| `global` | `<userData>/kb/` | 始终可写 |
| `team` | `<userData>/kb-team/<teamId>/` | **拒绝**；仅 `refreshTeamCache()` 白名单写入 |
| `remote` | （未接线） | **拒绝**；读视为空 catalog |

AWF 研读知识包（`vas.knowledge-pack.v1`）：知识库侧栏发布 / 市场「知识包」安装 → `teamPack.url` 指向
`GET /api/knowledge-packs/{id}/download`（ETag）；详情见 [`learning.md`](./learning.md) §11。

图文件：优先挂在 `projectRoot`，无项目时挂 `globalRoot`；`team` 图挂在 `teamRoot`（见 `KnowledgeStore` 构造）。

检索索引 `fts.json`：project/global 与 `index.json` 同目录，随知识库目录拷贝；team 缓存只读，
索引只放内存。`.vca/notes` 导入不移动/删除源文件。

向量缓存 `vectors.json`：project/global 同上；签名含 chunks + model + endpoint（不含 apiKey）；
team 只读缓存的向量只在内存。图谱编辑写回 `<scope>/graph.json`，仍由 `JsonAdjacencyBackend` 读写。

### Fail-closed 要点

- 未知 / 未实现 scope → 检索空、写入抛错或 IPC 拒绝。
- 注入失败 catch 后不阻断 `vasAgentChat`。
- 协作升权禁止静默：未授权或未接线 KB 层不得当作已命中全局知识。

---

## 相关文档

- [`architecture.md`](./architecture.md) — 壳整体架构
