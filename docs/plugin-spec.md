# VAS 插件规范（v1）

本文档定义 Visual Agent Shell（VAS）的**静态资源包**插件契约。实现以 `src/main/plugins.ts` 的 `sanitizePluginManifest` 为准；机器可读 schema 见 [`schemas/vca-plugin.schema.json`](../schemas/vca-plugin.schema.json)。最小示例见 [`examples/demo-plugin/`](../examples/demo-plugin/)。

## 1. 产品边界

| 规则 | 说明 |
|------|------|
| 静态聚合器 | 主进程**不** `require` / `import` / `eval` 插件目录内 JS |
| 可携带资源 | Skills（`SKILL.md`）、MCP 配置、commands **元数据**、hooks **静态配置**、可选 `integrity` |
| MCP 不是插件类型 | MCP 是 manifest 内资源；也可独立存在于 `settings.mcpServers` |
| 安装根 | `app.getPath("userData")/plugins/<manifest.name>/` |
| 不采用 | `.vas/plugins` 作为安装根 |

stdio MCP 子进程由 MCP 中心按**与用户 MCP 同级信任**启动。安装确认须展示该能力警示。

沙箱 JS runner **不在本规范默认路径**；若未来需要须显式立项，不得 silently 混入 v1。

## 2. Manifest 文件

- 文件名：`vca-plugin.json`（插件根目录）
- 编码：UTF-8 JSON 对象
- 非法 / 未知高 `schemaVersion` → 发现与安装均失败（fail-closed）

### 2.1 字段（schemaVersion = 1）

| 字段 | 必填 | 类型 | 约束 |
|------|------|------|------|
| `name` | 是 | string | `^[A-Za-z0-9._@-]{1,80}$`；决定安装目录名 |
| `schemaVersion` | 否 | integer | 缺省 `1`；须为正整数且 ≤ 宿主支持版本（当前为 `1`）；更大 → **拒绝** |
| `version` | 否 | string | ≤ 40 字符；**同名升级**须双方为宽松 semver（`X.Y.Z`，可选 `v` / pre / build） |
| `description` | 否 | string | ≤ 500 字符 |
| `author` | 否 | string | ≤ 120 字符 |
| `skills` | 否 | string[] | 相对插件根；最多 50；每项 ≤ 200 字符 |
| `mcpServers` | 否 | object | 键 `^[A-Za-z0-9._-]{1,64}$`；值同壳 MCP schema（`stdio` / `remote`） |
| `commands` | 否 | object[] | 最多 50；每项须有非空 `title`（≤ 200）；可选 `args: string[]`（最多 30） |
| `hooks` | 否 | object[] | 与壳 `HookConfig[]` 同构；经 `sanitizeHooks`（`HOOK_PROGRAMS` 白名单）；最多 32 条/包 |
| `integrity` | 否 | object | `{ sha256: "<64 hex>" }`；安装时校验文件树哈希（见 §3.1） |

未知键在 sanitize 时忽略（不导致整包失败）。非法 MCP / command / hook 条目被剔除，不拖垮整包。

### 2.2 schemaVersion 策略

- 缺省 = `1`（与今日行为一致）
- `schemaVersion` > 宿主 `SUPPORTED_PLUGIN_SCHEMA_VERSION` → 安装/发现失败，提示升级 VAS
- 非整数、`< 1`、字符串数字等 → 拒绝
- 在无法 additive 的形状出现前，不单独发 breaking v2；additive 字段写入本表并保持缺省兼容

### 2.3 commands（v1）

| 字段 | 说明 |
|------|------|
| `title` | 必填；Settings 与补全描述 |
| `name` | 可选；slash 调用名（`^[a-z0-9][a-z0-9-]{0,39}$`）；缺省由 title slugify，纯非 ASCII 回落 `cmd-<hash>` |
| `action` | 可选；`prompt`（缺省）或 `shell-ui` |
| `submit` | 可选；仅 `prompt`：`true` 直接发送，`false`（缺省）仅填入 Composer |
| `args` | `prompt`：拼成用户消息；`shell-ui`：`args[0]` 须为壳内 SlashAction 白名单（如 `settings` / `market`） |

合并规则：**内置 slash 优先**；插件同名（含内置 alias）丢弃。仍**不**执行插件目录内脚本作为 handler。

## 3. 路径与生命周期

1. **发现**：扫描 `userData/plugins/*` 与 `settings.plugins.sources` 额外根；每子目录读 `vca-plugin.json`
2. **启停**：`settings.plugins.enabled[name]`；缺省键视为 **启用**（`enabledMap[name] ?? true`）
3. **安装（目录）**：复制源目录 → `userData/plugins/<name>/`
4. **安装（zip）**：解压临时目录 → 定位插件根（zip 根或**唯一**一级子目录含 manifest）→ 同上；失败清理临时目录。可选旁路 `<file>.zip.sha256` 校验 **zip 字节**哈希
5. **同名升级**：仅当新旧 `version` 均为宽松 semver 且 **新 > 旧** 时覆盖；否则拒绝（`upgradeBlocked`）。UI「强制重装」可覆盖
6. **卸载**：删除安装目录；启用表幽灵键可忽略

项目级可选来源请用 `plugins.sources`，不要约定 `.vas/plugins`。

### 3.1 完整性（可选）

声明来源（须一致；有任一则安装时校验）：

- `vca-plugin.json` → `integrity.sha256`
- 包内 sidecar → `integrity.sha256`（文件内容为 64 位 hex，或 `hex  filename` 行首）
- 外部（如 catalog）→ `expectedSha256`

**文件树哈希算法**（`computePluginTreeSha256`）：

1. 枚举插件根下全部普通文件，相对路径用 posix `/`，字典序排序
2. 跳过 sidecar 文件 `integrity.sha256`
3. 对 `vca-plugin.json`：解析 JSON，删除 `integrity` 键，再 `stableStringify`（对象键递归排序）后取内容
4. 其余文件按原始字节
5. 对每个文件 `fileHash = sha256(content)`，累加写入行：`` `${fileHash}  ${rel}\n` ``
6. 外层再 `sha256` 得树摘要（小写 hex）

哈希失败 → 安装拒绝并清理目标目录。主进程仍**不**执行包内 JS。

## 4. 冲突与优先级

| 资源 | 规则 |
|------|------|
| MCP | `settings.mcpServers` **始终覆盖**同名插件 MCP；插件间同名 **先到先得**；聚合时标记 `source: plugin:<name>` |
| Skills 发现 | `project` > `extra` > `plugin` > `default`（见 skills 发现实现） |
| 会话注入 Skills | 见 §7 内核矩阵；无官方通道的内核保持发现-only（不伪造注入） |
| Hooks | 合并序 **`managed` → `plugin`（启用、发现序）→ `user settings.hooks`**；managed deny 不可被插件绕过；`program` 仍受 `HOOK_PROGRAMS` 约束 |

## 5. 安全模型

- **不执行**包内 JS
- 插件 MCP 信任等同用户 MCP（尤其 stdio `command`）
- Skill 路径须 resolve 后仍在插件目录内，且存在 `SKILL.md`（防目录逃逸）
- `name` / MCP 键受正则与长度限制

## 6. 非插件边界

下列能力**不是** vca-plugin 包职责，勿用插件类型冒充：

| 系统 | 关系 |
|------|------|
| `settings.mcpServers` | 独立真相源；用户覆盖插件 |
| 自定义内核 `customKernels` | 壳设置，非插件 |
| 内置 / 导入 MCP | 非「MCP 插件类型」 |
| AWF / workflow market | 工作流模板市场 ≠ 插件市场 |
| VAS Agent | 壳内逻辑；只读 skill 可经静态包分发 |
| free-model-seeker | 壳内模块；可选附带仅含 `SKILL.md` 的静态包 |
| 壳 Hooks / managed-hooks | 壳层决策语义；插件可贡献**静态** hook 配置片段，不引入第二套执行器 |
| LayerFS 运行时（CLI/daemon/FUSE） | 类内核探测：登记在 `settings.workspace`，非插件类型；静态插件只带 Skill/slash/可选 MCP 元数据，binary 不进 zip |
| WorkspaceBackend（passthrough/git-worktree/layerfs） | 壳层会话工作区后端；不是可安装插件 |

## 7. 内核 Skills 支持矩阵

| 内核 | 插件 Skills | 注入方式 |
|------|-------------|----------|
| `pi` | 会话启动注入 | `--skill <dir>` ×N |
| `kimi` | 会话启动注入 | 聚合 bundle + `--skills-dir` |
| `claude` | 会话启动注入 | 会话级 Claude plugin pack（`.claude-plugin` + `skills/` symlink）+ `--plugin-dir` |
| `opencode` / `codex` / `gemini` / `qwen` / `dsh` / `agy` / `llm` / `workflow` / 自定义 ACP | 发现列表可见 | **discover-only**（当前 CLI 无官方 skills 目录/flag；Settings / 会话面板标注「本内核未注入」） |

约束：仅在内核提供真实加载通道时注入；禁止把 skill 内容塞进假 flag / 伪造 system prompt。

## 8. 示例

见 [`examples/demo-plugin/`](../examples/demo-plugin/)：最小 skill、空 `mcpServers` / `commands`。可选 stdio MCP 须在文档与安装确认中明示信任含义；本示例故意不携带可执行 MCP。

LayerFS 静态包见 [`examples/layerfs-plugin/`](../examples/layerfs-plugin/)：Skill + `/layerfs-status` / `/layerfs-commit`
slash，**不携带** layerfs binary、FUSE daemon 或任何 JS handler；运行时由壳探测
（`settings.workspace.layerfs`，见 §6）。

## 9. 插件目录（catalog）

与 AWF workflow 市场**独立**的静态 JSON 索引。机器可读 schema：[`schemas/vca-plugin-catalog.schema.json`](../schemas/vca-plugin-catalog.schema.json)。

| 字段 | 说明 |
|------|------|
| `schemaVersion` | 缺省 1；大于宿主支持 → 拒绝 |
| `plugins[]` | 最多 200；`name` / `version` / `downloadUrl`（http(s)/file）/ `sha256`（**zip 字节**）必填 |
| `publisher` | 可选；UI 展示 |
| `signature` | 可选 Ed25519 分离签名；校验见 §10 |

设置项：`settings.plugins.catalogUrl`。空 URL → 浏览返回空列表。安装流程：拉取条目 → 确认（含 publisher / 签名状态）→ 下载 zip → 校验目录 `sha256` → `installPluginFromZip`（semver / 树哈希规则同 §3 / §3.1）。

## 10. Ed25519 签名与信任根

**姿态：** 密码学校验可选；**未签名包默认可装**，UI 标注状态。宿主**不**执行插件目录内 JS。

### 10.1 签名对象与编码

| 项 | 约定 |
|----|------|
| 被签名消息 | `UTF-8(lowercase hex of zip SHA-256)`，与条目 `sha256` 一致（64 字符） |
| 算法 | Ed25519 分离签名（detached） |
| `signature` 字段 | 64 字节签名的 **base64**（推荐）或 **128 hex** |
| 公钥 | SPKI PEM、SPKI DER base64（44 字节）、或 raw 32 字节（hex / base64） |

发布方示例（OpenSSL / Node）：对消息 `sha256hex` 做 `crypto.sign(null, Buffer.from(sha256hex, "utf8"), privateKey)`，将结果写入 catalog。

### 10.2 信任根

| 来源 | 说明 |
|------|------|
| 内置 | 宿主常量（可为空） |
| 用户 | `settings.plugins.trustRoots: string[]`（Settings 插件段编辑） |

合并后用于校验。浏览目录时主进程为每条注解运行时字段 `signatureStatus`（**不**写入目录 JSON）：

| 状态 | 含义 |
|------|------|
| `unsigned` | 无 `signature` |
| `verified` | 至少一把信任根公钥验签通过 |
| `unverified` | 有签名但当前无可用信任根 |
| `invalid` | 签名不可解析，或所有信任根均失败 |

### 10.3 安装策略

| 设置 | 行为 |
|------|------|
| `requireSignedCatalog` 缺省 / `false` | 任意状态可装；UI / 确认框展示状态 |
| `requireSignedCatalog: true` | 仅 `verified` 可装；其余拒绝并提示 |

无效签名在未强制时仍可装（明确警告），避免把「展示字段」误当成强制门闸；需要门闸时打开 `requireSignedCatalog`。
