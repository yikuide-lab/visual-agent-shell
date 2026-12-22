/**
 * script 步骤的环境变量收敛。
 *
 * ## 为什么不直接改成白名单
 * 工作流脚本普遍依赖 PATH / HOME / LANG / 代理变量等运行时环境。白名单会让
 * 现存用户工作流大面积失效，属于破坏性变更。这里改为**只剥离凭据类变量**：
 * 非破坏性，且精准堵住「脚本 echo $XXX 外泄」这条最直接的路径。
 *
 * ## 诚实的边界（不要误读为「script 步骤已安全」）
 * script 步骤本质是 `bash -c <工作流正文>`，**任意代码执行**，拥有当前用户的
 * 完整文件与网络权限。本模块**不是**沙箱，只是纵深防御的一层：减少凭据随环境
 * 变量被动外泄的面。真正的控制开关是机器级 `scriptPolicy`：
 * - `deny`：完全禁止 script 步骤（对不可信来源的工作流，这是唯一可靠选择）
 * - `workspace-only` / `allow`：仅约束 cwd 起点，**不约束脚本能访问什么**
 *
 * 不可信来源（AWF 社区导入的他人工作流）应提示用户改用 `deny`，
 * 或先审阅步骤内容 —— 那才是真正的防线。
 */

/**
 * 凭据类环境变量名。命中即从 script 步骤环境中剥离。
 *
 * 采用「后缀 + 关键词」双规则而非穷举：穷举永远追不上新的命名，
 * 而漏网的代价是凭据外泄，宁可多剥几个（用户可在 script 里显式声明需要的变量）。
 */
const DENY_SUFFIXES = [
    'API_KEY',
    'APIKEY',
    '_TOKEN',
    'TOKEN',
    'SECRET',
    'PASSWORD',
    'PASSWD',
    'CREDENTIAL',
    'CREDENTIALS',
    'PRIVATE_KEY',
    'SESSION_KEY',
    'ACCESS_KEY',
];

const DENY_EXACT = new Set(['AWS_SESSION_TOKEN', 'GITHUB_TOKEN', 'NPM_TOKEN']);

/** 明显是用户数据而非凭据的例外（剥离它们只会制造莫名故障） */
const ALLOW_OVERRIDE = new Set(['TOKENIZERS_PARALLELISM']);

function isSecretName(name) {
    if (ALLOW_OVERRIDE.has(name)) return false;
    if (DENY_EXACT.has(name)) return true;
    const upper = name.toUpperCase();
    return DENY_SUFFIXES.some((suffix) => upper === suffix || upper.endsWith(suffix));
}

/**
 * 返回剥离凭据后的环境副本；输入不被修改。
 *
 * 显式声明的 `step.env` 优先：若用户在步骤里显式写了同名变量，
 * 视为有意为之，予以保留（他们在 YAML 里写下的东西本就是主动暴露）。
 */
export function sanitizeScriptEnv(baseEnv, explicitEnv) {
    const out = {};
    for (const [key, value] of Object.entries(baseEnv ?? {})) {
        if (isSecretName(key)) continue;
        out[key] = value;
    }
    for (const [key, value] of Object.entries(explicitEnv ?? {})) {
        out[key] = value;
    }
    return out;
}

/** 列出将被剥离的变量名（供诊断/测试；不返回值本身，避免二次泄漏） */
export function redactedScriptEnvKeys(baseEnv) {
    return Object.keys(baseEnv ?? {}).filter(isSecretName).sort();
}