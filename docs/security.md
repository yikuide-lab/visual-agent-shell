# 安全模型（威胁面与边界）

桌面壳的安全承诺：**本地优先、最小权限、可审计**。本文写清机制与其边界——
包括我们**做不到**的部分，不静默假装覆盖。

## 机制清单

| 机制 | 位置 | 说明 |
|------|------|------|
| 内核程序白名单 | `src/main/kernels/launch-kernel.ts` | spawn 只接受固定字面量（pi/dsh/kimi/opencode/node/claude/codex/gemini/qwen）的 switch 分支；设置与会话参数都不能替换可执行文件（Mimosa 门禁「固定程序 + 参数数组」判定）。Windows 分支另做 `.cmd/.bat` 解析与 cmd.exe 字符黑名单。 |
| 文件沙箱（cwd jail） | `src/main/kernels/acp/fs-guard.ts` | 经壳的读写（ACP fs 能力、文件面板、检查点回滚）限制在会话目录内：词法 `..` 校验 + 目标 realpath 包含性校验 + 不存在目标沿祖先校验（三层防 symlink 逃逸）。 |
| 渲染端沙箱 | `src/main/index.ts`（BrowserWindow sandbox + contextIsolation） | 页面无 Node 能力；preload 只暴露白名单 IPC 包装（`tests/parity.test.ts` 保证三表一致），渲染端不接触内核进程对象与原始协议行。 |
| 权限 fail-closed | `src/main/kernels/acp/acp-mapping.ts` | 未知权限 kind 一律映射为 reject_once，不静默放行。 |
| 权限审计 | `src/main/audit-log.ts` | 每次 `permission.requested` / `permission.resolved` 追加到本地 `userData/audit-log.jsonl`（滚动上限），设置页「安全与数据」可查看。 |
| 文件检查点 | `src/main/checkpoints.ts` | 写前快照存于项目 `.vca/checkpoints/`，用户可见可删；回滚经同一 cwd jail。 |
| 项目记忆 / 笔记 | `src/main/project-context.ts` / `src/main/notes.ts` | 纯 fs 读写（不 spawn git，白名单只属于内核）；笔记文件名白名单 + notes 目录 jail；索引与注入内容全部本地。 |
| 驾驶舱 | `src/main/metrics.ts` / `src/main/task-query.ts` | 指标纯 fs（/proc）+ Electron API；任务查询是**全应用唯一的 bd spawn 点**（字面量 `"bd"` + 固定参数 `["list","--json"]`、shell:false、5s 超时、只读），不进入内核 AllowedProgram 白名单。 |
| 会话权限模式 | `src/main/permission-mode.ts` + acp/adapter 写闸门 | Composer 权限 chip 三档（内存态不落盘）：默认=现状弹窗；自动接受=渲染端自动应答 allow；**只读=渲染端自动拒绝 + 壳层 fs.write_text_file 直接拦截**（应答错误让内核回退，rawLog 留拦截记录）。 |
| 资源授权（分层） | `src/shared/resource-grants.ts` + `src/main/resource-store.ts` | 工作流可用「工具/MCP/Agent/另一工作流」，分近程/远程。作用域叠加 `builtin < global < project < session < run`；**allow 各层取并集**，`deny`/`denyAll` 是唯一的收窄手段且跨层不可上抬；`managed-settings.json` 是只降不升的硬天花板，读取失败即整体 fail-closed。`run` 层（YAML `spec.grants`）**只声明需求、不参与授权** —— 否则一份工作流就能单方面绕过用户配置。 |
| 资源调用唯一拦截点 | `src/main/resource-invoke.ts` | 每次 invoke 前查一次授权；不通过则 `denied` 且**不发起任何网络/进程动作**。不做重试（失败如实冒泡给 workflow 的 on_failure），限流上限不可被请求参数突破。 |
| 远程资源发现（vas-resource/v1） | `schemas/vas-resource-v1.schema.json` + `src/main/resource-discovery*.ts` | 对端在 `/.well-known/vas-resource/v1/{manifest,discover,invoke}` 声明能力。消费侧：非 loopback 一律要求 HTTPS；非 loopback 一律要求验签（复用插件目录的 Ed25519 实现与信任根，不另造）；`expiresAt` 缺失或已过即整台不可见；未知 `protocol` 整份忽略。清单是「有什么」，**不是**「谁能用」—— 出现在清单 ≠ 已授权。 |
| 发现可发现性 / ACL | `src/shared/discovery-policy.ts` + `src/main/vas-discovery.ts` + ControlPlane 门控 | 策略落盘 `userData/vas-discovery.json`（0600，与 `awf-node.json` 分离）。默认 **advertise=false / scope=off / allowlist 空**（fail-closed）。启用后仍先过 Bearer；再按 `X-VAS-Peer-Id` 做 open/allowlist/denylist。未启用 → 404；ACL 拒绝 → 403。HTTP 绑定面仍仅 loopback。**Peer 头为自报家门**（未与签名绑定）；消费侧 `ResourceDiscoveryClient` 出站会带本机 peer id + 可选 Bearer。发现端点依赖 Control Plane HTTP 已监听。L0 从远程缓存/协作 roster 建议名单（确认后写）。`scope=awf` 时 executor register labels 附带 `vas-discovery`/`vas-peer-id`。ASP external 向导种子 ACL（不替代 vas-resource）。 |
| 清单里的凭据 | `src/shared/resource-registry.ts` | manifest 只带 `auth.tokenRef`（本机别名），**密钥从不随清单出网**，在消费侧从本机存储解析。`tokenRef` 形似明文密钥（`sk-…`/`ghp_…`/40+ 位 base64/hex/`Bearer …`）时整条接口丢弃，不静默降级成无鉴权。远程 endpoint 非 HTTPS 一律丢弃（明文 bearer 不出网）。 |
| 资源清单体积与陈旧 | `src/main/resource-discovery.ts` | 清单解码上限 1 MiB；缓存 `<userData>/resources-remote.json` 带 `expiresAt`，过期条目读时即丢；**默认无后台轮询**（与「壳自身无遥测」一致），只在用户显式刷新或 invoke 前按需刷新。 |
| Loopback HTTP 输入边界 | `src/main/http-security.ts` | ControlPlane 与 OpenAI 网关共用 1 MiB 请求体上限，超限返回 413 并停止累积；令牌经 `timingSafeEqual` 比较。ControlPlane 仅接受 `Authorization: Bearer`，不再接受 URL query token。 |
| Hooks | `src/main/hooks.ts` / `hooks-exec.ts` / `resources/hook-runner.mjs` | 生命周期事件触发用户配置命令。安全三层：(1) hooks-exec 经 launch-kernel 的 node 白名单分支启动**固定 runner 脚本**（spawn 调用无用户输入）；(2) runner 内 `execFile`（不走 shell）+ 程序白名单字面量集合（node/python3/bash/sh/echo/notify-send/git/curl 等 11 个）；(3) fail-open + 5s 超时 + 输出截断。配置经 stdin JSON 传递（不进命令行）。 |
| 绝对路径打开/预览闸 | `src/shared/shell-path-policy.ts` + `shell-ipc` / `export:read-preview` | 拒绝 `~/.ssh`、`~/.gnupg`、`~/.aws` 等敏感树与常见私钥文件名；与会话 cwd jail 互补（jail 管相对路径，本闸管「打开任意绝对路径」IPC）。 |
| 设置落盘权限 | `settings.ts` / `workflow-settings.ts` | `userData/settings.json` 与 `workflow/settings.json` 以 `mode: 0o600` 写入并 `chmod` 纠偏（Unix）；敏感串另见 safeStorage。 |
| 外链协议对齐 | `shell-ipc` `shell:open-url` | 仅 `http:` / `https:` / `mailto:`（与主窗 `will-navigate` / `SAFE_EXTERNAL_PROTOCOLS` 一致）；**不再**允许 `file:` 经 `openExternal` 绕过导航策略。本地文件请走 `shell:open-file`。 |

## 特权 IPC（产品信任边界）

下列能力**故意**暴露给渲染端，信任级别接近「本机交互用户 / VS Code 集成终端」。渲染进程若被 XSS 攻破，影响面等于这些能力本身——加固手段是沙箱 + CSP + Markdown 消毒缩小 XSS 概率，而非假装这些 IPC「无害」。

| IPC / 入口 | 能力 | 边界说明 |
|------------|------|----------|
| `shell:exec` | 经 bash `-c` 执行任意命令（集成终端） | **完整本机命令面**。`execFile`+`shell:false` 不阻止 `-c` 后的注入。审计/锁定开关为后续加固项。 |
| MCP stdio `command` | 仅允许白名单 basename（`npx`/`node`/`uvx`/`python3`/`docker` 等，见 `mcp-stdio-policy`） | sanitize 与 `mcp:probe`/`mcp-client` spawn 同闸；**仍不走** `launch-kernel`。自定义二进制需经允许列表扩展，不可再登记任意路径。 |
| `shell:open-file` / `shell:open-path` / `export:read-preview` | 打开或预览绝对路径 | 有敏感路径闸；仍可触达用户项目与导出目录。不要把它们当成 cwd jail 的替代品。 |
| `settings:get` / `settings:set` | 设置读写 | Key/token 经 `getForRenderer` 脱敏（`__vas_masked__:` + 末四位）；回写掩码时主进程还原内存明文。见下文「本机敏感串」。 |

## 数据驻留

- 会话转写/归档、原始日志、审计日志、检查点：**全部本机磁盘**，不上传。
- 桌面壳自身**无遥测**。
- 资源授权配置（`resources.json` / `.vca/resources.json` / `sessionCaps`）随仓库与本机，**不上传**。
- 远程资源清单缓存（`userData/resources-remote.json`）存本机：peer 的 node id、所声明的资源与其 endpoint。**不记录清单内容到转写/归档**。
- 发现的默认动作是**用户显式触发**，壳不会在后台向任何 peer 发起发现请求。
- 会话目录中 `.vca/` 建议加入 `.gitignore`（仓库已内置）。

## 本机敏感串（按设备加密）

| 凭据 | 落盘位置 | 机制 |
|------|----------|------|
| 用户 Bearer（市场登录） | `userData/settings.json` → `awf.token` | Electron `safeStorage` 信封 + `userData/device-id`；主进程内存明文；`settings:get` 脱敏 |
| 套餐 API Key | `settings.json` → `providers.*.options.apiKey` / `apiKeys[].key` | 同上；探活 IPC 若收到掩码则按 kind+baseURL 从主进程取明文 |
| 桌面节点 executor token | `userData/awf-node.json` → `token`（`mode 0o600`） | safeStorage 信封；节点本地配置，非 settings IPC |

- **换机 / 拷贝 userData**：`deviceId` 不匹配或解密失败 → 清空凭据，UI 视为未登录 / 需重录 Key / 节点关闭。本版**不**吊销平台侧会话。
- **密码**：仅鉴权请求使用，**从不落盘**。
- **加密不可用**（如 Linux 无 libsecret / 密钥环）：拒绝明文持久化；内存会话在进程退出后丢失。
- **非目标**：不接平台 device revoke API；代理密码等仍可能明文（见设置项注释）。

## 边界（诚实声明）

1. **套餐 API Key 保护边界**。Key 在主进程内存为明文（注入内核 env / 探活），落盘为
   safeStorage 信封，`settings:get`/`set` 对渲染端仅回传掩码。XSS 仍可调用其他特权 IPC；
   不能再直接从 settings 快照抄走完整 Key。换机需重录。请勿在共享设备使用未锁屏会话。
2. **内核自身的网络行为不受壳控制**。内核（pi/kimi/opencode/dsh/claude/
   codex/gemini/qwen/自定义）是独立进程，与它自己的云端 API 通信属内核行为，
   由各内核的隐私条款约束（套餐路由只是改写其端点 env）。壳能保证的是：
   进程只能以白名单程序名启动、经壳的文件访问被限制在 cwd。
3. **内核自写文件不经壳**。pi 内核（及任何绕过 ACP `fs/write_text_file`
   直接落盘的内核）的写入对检查点不可见——这类文件回滚时明确提示「无法
   恢复」，不静默假装成功（`touched` 类别）。
4. **检查点不是版本控制**。上限约束（单文件 2MB / 单回合 200 文件 / 每会话
   50 回合 / 总量 200MB）之外的写入只记录不快照；需要完整历史请用 git。
6. **工作流的能力面受壳管控，但只到「壳知道的那一层」**。工作流可用的工具/MCP/Agent/
   另一工作流按 `src/shared/resource-grants.ts` 判定，拦截点在
   `src/main/resource-invoke.ts`。但**内核自己写的原生工具**（绕过资源轨道的那些）
   与第 2 条同性质，仍不受壳管控 —— 资源授权不是内核工具沙箱的替代品。
7. **资源清单里的远端资源只被「声明」，不被「担保」**。验签证明的是「这份清单来自持有该
   私钥的节点且未被篡改」，**不证明**它后面连着的服务是安全的。首次接入一台新 peer 前应
   自行确认其可信度；信任根为空起步（`BUILTIN_PLUGIN_TRUST_ROOTS`），即新装机器默认不信任
   任何非 loopback peer，需要显式配置信任根才可用。
8. **`spec.grants` 是需求声明，不是授权请求**。工作流 YAML 写在 `spec.grants` 里的资源
   **不会**因此变得可用；未授权时跑前 preflight 直接报 `grant_missing` 阻断启动。

5. **审计日志覆盖权限事件**，不覆盖内核自身的工具调用细节（那些在原始日志
   与会话转写中，同样只落本地）。
