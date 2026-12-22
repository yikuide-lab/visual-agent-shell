/**
 * 工作区根目录约束下的脚本执行路径解析（三档 scriptPolicy 的底座）。
 *
 * 安全姿态对齐壳侧 `src/main/kernels/acp/fs-guard.ts` 的 `assertInsideCwd`：
 * 三层校验 —— 词法包含性 → realpath 根 → realpath 目标（缺失时回溯最近存在祖先）。
 * 早先这里只有 `resolve` + `relative` 的词法判断，**symlink 可直接绕过**
 * （`ln -s /etc ~/proj/link` 后以 link 为 cwd 即逃出工作区），比壳侧弱一个量级。
 */
import { realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

/** True when `candidate` is `root` or a path inside `root`（纯词法，不解 symlink）。 */
export function isPathInsideRoot(root, candidate) {
    const resolvedRoot = resolve(root);
    const resolvedCandidate = resolve(candidate);
    if (resolvedCandidate === resolvedRoot)
        return true;
    const rel = relative(resolvedRoot, resolvedCandidate);
    return rel !== '' && !rel.startsWith(`..${sep}`) && !rel.startsWith('..') && !isAbsolute(rel);
}

/**
 * realpath 包含性校验：目标必须在根的真实路径内。
 * 目标尚不存在时，校验其最近的**已存在**祖先（与 fs-guard 同策略）。
 */
export function assertRealInsideRoot(rootAbs, target, label = 'Script cwd') {
    let realRoot;
    try {
        realRoot = realpathSync(rootAbs);
    } catch {
        throw new Error(`${label}: 工作区根不可用 (${rootAbs})`);
    }
    const contained = (p) => {
        const rel = relative(realRoot, p);
        return !(rel.startsWith(`..${sep}`) || isAbsolute(rel));
    };
    try {
        const real = realpathSync(target);
        if (!contained(real)) {
            throw new Error(`${label} escapes workspaceRoot via symlink (${realRoot}): ${target}`);
        }
        return;
    } catch (err) {
        if (err.code !== 'ENOENT')
            throw err;
    }
    // 目标不存在：向上找到第一个存在的祖先并校验
    let ancestor = dirname(target);
    for (;;) {
        try {
            if (!contained(realpathSync(ancestor))) {
                throw new Error(`${label} escapes workspaceRoot via symlink (${realRoot}): ${target}`);
            }
            return;
        } catch (e2) {
            if (e2.code !== 'ENOENT')
                throw e2;
            const parent = dirname(ancestor);
            if (parent === ancestor)
                return; // 一路到根都没找到（异常情况）：词法层已把关
            ancestor = parent;
        }
    }
}

/**
 * 在可选的工作区 jail 下解析脚本 cwd。
 *
 * - 给了 `workspaceRoot`：cwd 必须留在其中（词法 + realpath 双层）。
 * - 没给：不做限制（调用方 `scriptPolicy` 负责决定是否该走到这里）。
 */
export function resolveSandboxedCwd(requestedCwd, workspaceRoot) {
    const cwd = resolve(requestedCwd);
    if (!workspaceRoot || !workspaceRoot.trim())
        return cwd;
    const root = resolve(workspaceRoot.trim());
    // 第一层：词法
    if (!isPathInsideRoot(root, cwd)) {
        throw new Error(`Script cwd escapes workspaceRoot (${root}): ${cwd}`);
    }
    // 第二/三层：realpath（含 symlink 与缺失目标的祖先回溯）
    assertRealInsideRoot(root, cwd);
    return cwd;
}
