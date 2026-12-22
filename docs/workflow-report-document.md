# 工作流报告文档（规程 Soft Teal + 节点程序）

## 目标

1. **导出样式 = 规程类纸面文档**：白底、深字、青绿强调；与 Appearance / 深色壳层解耦，避免「应用皮肤」感。
2. **节点专用输出程序**：工作流步骤可调用独立脚本，按常用报告结构写出 HTML（可再经桌面端转 PDF/PNG）。

默认版式来源：SOP 规程类 PDF 配色（青绿强调约 `#0a4a58`、浅青灰页边约 `#e8eef0`、白纸面）。仍走 Electron `printToPDF`，不引入第二套模板切换。

报告使用专用排版输出可分享的文档。

## 实现

| 层 | 路径 | 职责 |
| --- | --- | --- |
| 报告组装（渲染进程） | `src/renderer/report-document.ts` | Soft Teal 主题变量 + 纸面 chrome + `buildReportDocumentHtml` |
| 工作流导出 | `src/renderer/output-export.ts` | MD/HTML/PDF/PNG 走报告布局（HTML 系不再 `snapshotThemeCssVars`） |
| 通用 HTML 壳 | `src/renderer/markdown-html-export.ts` | `chromeCss` / `wrap: false` 支持自定义布局 |
| 节点脚本 | `resources/workflow-report-doc.mjs` | CLI / `STEP_OUTPUTS` → 自包含 Soft Teal HTML（与渲染端同色同结构） |

### Token 摘要（`LIGHT_DOCUMENT_THEME`）

| Token | 值 | 用途 |
| --- | --- | --- |
| `--bg-0` | `#ffffff` | 白纸面 |
| body 背景 | `#e8eef0` | 青灰页边（chrome，非 token） |
| `--accent` | `#0a4a58` | 页眉线、分区条、表头、链接 |
| `--accent-soft` | `rgba(10,74,88,0.1)` | 引用底等弱强调 |
| `--border` / `--border-strong` | 青灰 | 表格边、分隔 |
| `--text-0` / `--text-2` | 近黑 / 灰青 | 正文与 meta |

### 报告结构（常用格式）

```
工作流报告          ← kicker（文案不变；样式为规程风）
标题                ← 问题推导或显式 title
元信息 · 时间
── 问题 ──          ← 可选；h2 青绿条带
── 产出 ──          ← Markdown 正文；表头深青绿底+白字
页脚                ← 「规程 Soft Teal」
```

Markdown 导出仍用 `composeWorkflowExportMarkdown`（`#` / `## 问题` / `## 产出`），与 HTML 语义对齐。

## 版式

- 纸面：白底卡片、青灰页边、细阴影（打印时去掉页边灰底与阴影）
- 页眉：青绿 kicker + 弱分隔线；衬线加粗标题；小号 meta
- 分区 h2：青绿底条带（贴近规程「第 N 部分」）
- 表格：`th` 深青绿底 + 白字；斑马纹极浅青灰
- 字体：中文无衬线正文 + 衬线标题；等宽代码
- `@page` 边距，利于 PDF；页脚静态文案（不做动态「第 n / 共 m 页」）

## 节点脚本用法

```bash
# 环境变量 STEP_OUTPUTS 为 JSON：{ "ask": "问题…", "write": "## 结论\n…" }
STEP_OUTPUTS='{"ask":"竞品分析？","write":"## 结论\n\n通过。"}' \
  node resources/workflow-report-doc.mjs \
  --title "竞品简报" \
  --question-step ask \
  --body-step write \
  --dest ./out/report.html

# 或直接传文件
node resources/workflow-report-doc.mjs \
  --title "报告" \
  --question-file q.txt \
  --body-file body.md \
  --dest ./out/report.html
```

工作流 YAML 示例（示意）：

```yaml
- id: report
  run: node "${VAS_RESOURCES}/workflow-report-doc.mjs" --title "${title}" --question-step ask --body-step write --dest "${cwd}/artifacts/report.html"
  deps: [ask, write]
```
