import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { useStore } from "../../store";
import { useTranslation } from "../../i18n";
import { type ConceptualStep, type ConceptualStepPatch } from "../../../shared/workflow-cdm";
import { ENGINE_STEP_TYPES, type PaletteStepType } from "../../../shared/workflow-canvas";
import { WORKFLOW_DOMAIN_MIXED } from "../../../shared/workflow-identity";
import { rolesForWorkflow, type WorkflowCatalogSnapshot } from "../../../shared/workflow-catalog";
import {
  allDescriptors,
  isWorkflowEphemeralEligibleKernel,
} from "../../../shared/kernels";
import type { KernelAvailability } from "../../../shared/protocol";

export function StepInspector({
  current,
  onPatch,
  onRename,
  onRemove,
  typeLabel,
  catalog,
  workflowDomain,
  cwd,
}: {
  current: ConceptualStep;
  onPatch: (patch: ConceptualStepPatch) => void;
  onRename: (nextId: string) => string | null;
  onRemove: () => void;
  typeLabel: (type: PaletteStepType) => string;
  catalog: WorkflowCatalogSnapshot | null;
  workflowDomain: string | undefined;
  /** 项目目录（资源授权写入项目层用） */
  cwd?: string;
}) {
  const t = useTranslation();
  const [nameDraft, setNameDraft] = useState(current.id);
  const [nameError, setNameError] = useState<string | null>(null);
  const argsJson = useMemo(
    () => JSON.stringify(current.with?.args ?? {}, null, 2),
    [current.with?.args],
  );
  const [argsDraft, setArgsDraft] = useState(argsJson);
  const [argsError, setArgsError] = useState<string | null>(null);
  const selectorJson = useMemo(
    () => JSON.stringify(current.with?.selector ?? {}, null, 2),
    [current.with?.selector],
  );
  const [selectorDraft, setSelectorDraft] = useState(selectorJson);
  const [selectorError, setSelectorError] = useState<string | null>(null);
  const useResourceKind = useMemo(() => {
    const m = /^([a-z][a-z0-9+.-]*):\/\//i.exec((current.resource ?? "").trim());
    return m?.[1]?.toLowerCase();
  }, [current.resource]);
  const isAgentOrWorkflow = useResourceKind === "agent" || useResourceKind === "workflow";
  const appSettings = useStore((s) => s.settings);
  const kernelAvailability: KernelAvailability[] = useStore((s) => s.kernels);
  const taskKernelOptions = useMemo(() => {
    const customs = appSettings?.customKernels ?? [];
    const descriptors = allDescriptors(customs).filter((d) =>
      isWorkflowEphemeralEligibleKernel(d.kernel),
    );
    const availById = new Map(kernelAvailability.map((k) => [k.kernel, k]));
    return descriptors.map((d) => {
      const avail = availById.get(d.kernel);
      return {
        id: d.kernel,
        label: d.label,
        protocol: d.protocol,
        available: avail?.available ?? false,
      };
    });
  }, [appSettings?.customKernels, kernelAvailability]);
  const notifierKind = (current.resource ?? "").includes("notify.email")
    ? "email"
    : (current.resource ?? "").includes("notify.im")
      ? "im"
      : null;
  const notifierOptions = useMemo(
    () =>
      (appSettings?.notifiers?.entries ?? []).filter(
        (entry) => entry.enabled && entry.kind === notifierKind,
      ),
    [appSettings?.notifiers, notifierKind],
  );
  const currentNotifierId =
    typeof current.with?.args?.notifierId === "string" ? current.with.args.notifierId : "";
  const mcpServerName = useMemo(() => {
    const m = /^mcp:\/\/local\/([^/]+)$/.exec((current.resource ?? "").trim());
    return m?.[1];
  }, [current.resource]);
  const [mcpTools, setMcpTools] = useState<{ name: string; description?: string }[]>([]);
  const [mcpToolsLoading, setMcpToolsLoading] = useState(false);
  const [mcpToolsError, setMcpToolsError] = useState<string | null>(null);
  const mcpReqRef = useRef(0);
  const [grantMsg, setGrantMsg] = useState<string | null>(null);
  const grantResource = useCallback(async () => {
    const uri = (current.resource ?? "").trim();
    if (!uri) return;
    const bridge = useStore.getState().bridge;
    if (!bridge?.resourceGrantEnsure) {
      setGrantMsg("当前版本不支持写入资源授权");
      return;
    }
    setGrantMsg(null);
    const r = await bridge.resourceGrantEnsure({
      scope: "project",
      ...(cwd ? { cwd } : {}),
      uri,
    });
    setGrantMsg(r.ok ? "已授予项目资源授权" : r.error ?? "授权失败");
  }, [current.resource, cwd]);
  const loadMcpTools = useCallback(async () => {
    if (!mcpServerName) {
      setMcpTools([]);
      setMcpToolsError(null);
      return;
    }
    const bridge = useStore.getState().bridge;
    if (!bridge?.mcpToolsList) {
      setMcpToolsError("当前版本不支持读取 MCP 工具列表");
      return;
    }
    const req = ++mcpReqRef.current;
    setMcpToolsLoading(true);
    setMcpToolsError(null);
    try {
      const r = await bridge.mcpToolsList({ name: mcpServerName });
      if (req !== mcpReqRef.current) return;
      if (!r?.ok) {
        setMcpTools([]);
        setMcpToolsError(r?.error ?? "读取 MCP 工具失败");
      } else {
        setMcpTools(r.tools ?? []);
      }
    } catch (err) {
      if (req !== mcpReqRef.current) return;
      setMcpTools([]);
      setMcpToolsError(String((err as Error)?.message ?? err));
    } finally {
      if (req === mcpReqRef.current) setMcpToolsLoading(false);
    }
  }, [mcpServerName]);
  useEffect(() => {
    if (!mcpServerName) {
      mcpReqRef.current += 1;
      setMcpTools([]);
      setMcpToolsError(null);
      setMcpToolsLoading(false);
      return;
    }
    // 资源输入逐键变化时不要每次都 spawn MCP server；400ms 防抖，刷新按钮仍即时。
    const handle = window.setTimeout(() => void loadMcpTools(), 400);
    return () => window.clearTimeout(handle);
  }, [mcpServerName, loadMcpTools]);
  const singleDomain =
    !!workflowDomain && workflowDomain !== WORKFLOW_DOMAIN_MIXED ? workflowDomain : undefined;
  const roleOptions = useMemo(() => {
    if (!catalog) return [];
    return rolesForWorkflow(catalog, workflowDomain, singleDomain ? undefined : current.domain);
  }, [catalog, workflowDomain, singleDomain, current.domain]);

  useEffect(() => {
    setNameDraft(current.id);
    setNameError(null);
  }, [current.id]);

  useEffect(() => {
    setArgsDraft(argsJson);
    setArgsError(null);
  }, [argsJson, current.id]);

  useEffect(() => {
    setSelectorDraft(selectorJson);
    setSelectorError(null);
  }, [selectorJson, current.id]);

  const commitName = (): void => {
    const next = nameDraft.trim();
    if (next === current.id) {
      setNameDraft(current.id);
      setNameError(null);
      return;
    }
    const err = onRename(next);
    if (err) {
      setNameError(err);
      return;
    }
    setNameError(null);
  };

  return (
    <div className="wf-inspector" data-testid="wf-step-inspector">
      <div className="wf-inspector-head">
        <strong>{t("节点")}</strong>
        <button type="button" className="btn btn-ghost btn-sm" data-testid="wf-step-remove" onClick={onRemove}>
          {t("删除步骤")}
        </button>
      </div>
      <label className="wf-inspector-row">
        <span>{t("名称")}</span>
        <input
          className="input input-mono"
          data-testid="wf-step-rename"
          value={nameDraft}
          spellCheck={false}
          placeholder="plan"
          title={t("步骤 id：小写字母、数字与连字符")}
          onChange={(e) => {
            setNameDraft(e.target.value);
            if (nameError) setNameError(null);
          }}
          onBlur={() => commitName()}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              (e.target as HTMLInputElement).blur();
            }
            if (e.key === "Escape") {
              setNameDraft(current.id);
              setNameError(null);
              (e.target as HTMLInputElement).blur();
            }
          }}
        />
      </label>
      {nameError && (
        <div className="wf-inspector-error" data-testid="wf-step-rename-error" role="alert">
          {nameError}
        </div>
      )}
      <label className="wf-inspector-row">
        <span>{t("类型")}</span>
        <select
          className="select"
          data-testid="wf-step-type"
          value={current.type}
          onChange={(e) => {
            const next = e.target.value;
            onPatch({
              id: current.id,
              type: next,
              ...(next !== "task" ? { kernel: null } : {}),
            });
          }}
        >
          {ENGINE_STEP_TYPES.map((pt) => (
            <option key={pt} value={pt}>
              {typeLabel(pt)}
            </option>
          ))}
          {!ENGINE_STEP_TYPES.includes(current.type as (typeof ENGINE_STEP_TYPES)[number]) &&
            current.type && (
              <option value={current.type}>{current.type}</option>
            )}
        </select>
      </label>
      {(current.type === "llm" || current.type === "task") && (
        <>
          <label className="wf-inspector-row">
            <span>{t("领域")}</span>
            {singleDomain ? (
              <input
                className="input"
                data-testid="wf-step-domain"
                value={
                  (catalog?.domains.find((d) => d.id === singleDomain)?.title
                    ? `${t(catalog.domains.find((d) => d.id === singleDomain)!.title)} (${singleDomain})`
                    : singleDomain)
                }
                readOnly
                title={t("继承工作流领域")}
              />
            ) : (
              <select
                className="select"
                data-testid="wf-step-domain"
                value={current.domain ?? ""}
                onChange={(e) => {
                  onPatch({ id: current.id, domain: e.target.value || undefined });
                }}
              >
                <option value="">{t("默认领域")}</option>
                {(catalog?.domains ?? []).map((d) => (
                  <option key={d.id} value={d.id}>
                    {t(d.title)}
                  </option>
                ))}
              </select>
            )}
          </label>
          <label className="wf-inspector-row">
            <span>{t("角色")}</span>
            <select
              className="select"
              data-testid="wf-step-role"
              value={current.role ?? current.capability ?? ""}
              onChange={(e) =>
                onPatch({
                  id: current.id,
                  role: e.target.value || undefined,
                  capability: e.target.value || undefined,
                })
              }
            >
              <option value="">{t("默认角色")}</option>
              {roleOptions.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title === p.id ? p.id : `${t(p.title)} (${p.id})`}
                </option>
              ))}
              {(current.role || current.capability) &&
                !roleOptions.some(
                  (o) => o.id === (current.role ?? current.capability),
                ) && (
                  <option value={current.role ?? current.capability}>
                    {current.role ?? current.capability}
                  </option>
                )}
            </select>
          </label>
          {current.type === "task" ? (
            <>
              <label className="wf-inspector-row">
                <span>{t("内核")}</span>
                <select
                  className="select"
                  data-testid="wf-task-kernel"
                  value={current.kernel ?? ""}
                  title={t("有内核时本步走编程 Agent（ACP / CLI）；留空则走 Host LLM")}
                  onChange={(e) =>
                    onPatch({
                      id: current.id,
                      kernel: e.target.value.trim() ? e.target.value.trim() : null,
                    })
                  }
                >
                  <option value="">{t("无内核（Host LLM）")}</option>
                  {taskKernelOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                      {` · ${opt.protocol}`}
                      {opt.available ? "" : ` · ${t("未安装")}`}
                    </option>
                  ))}
                  {current.kernel &&
                    !taskKernelOptions.some((o) => o.id === current.kernel) && (
                      <option value={current.kernel}>{current.kernel}</option>
                    )}
                </select>
              </label>
              <label className="wf-inspector-row">
                <span>{t("技能目录")}</span>
                <input
                  className="input input-mono"
                  data-testid="wf-task-skills"
                  value={current.inputs?.skills ?? ""}
                  placeholder=".agents/skills/review"
                  title={t("技能目录路径（单个；由宿主按 skillAllow 注入）")}
                  onChange={(e) =>
                    onPatch({
                      id: current.id,
                      inputs: { ...(current.inputs ?? {}), skills: e.target.value },
                    })
                  }
                />
              </label>
            </>
          ) : null}
        </>
      )}
      <label className="wf-inspector-row">
        <span>{t("依赖")}</span>
        <input
          className="input"
          value={current.deps.join(", ")}
          placeholder="id, id"
          onChange={(e) =>
            onPatch({
              id: current.id,
              deps: e.target.value.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean),
            })
          }
        />
      </label>
      {current.type === "doc_edit" ? (
        <>
          <label className="wf-inspector-row wf-inspector-stack">
            <span>{t("文档内容")}</span>
            <textarea
              className="input"
              rows={3}
              data-testid="wf-doc-edit-document"
              value={current.inputs?.document ?? ""}
              placeholder="$DOCUMENTS"
              onChange={(e) =>
                onPatch({
                  id: current.id,
                  inputs: { ...(current.inputs ?? {}), document: e.target.value },
                })
              }
            />
          </label>
          <label className="wf-inspector-row wf-inspector-stack">
            <span>{t("修改意见")}</span>
            <textarea
              className="input"
              rows={3}
              data-testid="wf-doc-edit-suggestions"
              value={current.inputs?.suggestions ?? ""}
              placeholder={t("留空则使用上游步骤输出")}
              onChange={(e) =>
                onPatch({
                  id: current.id,
                  inputs: { ...(current.inputs ?? {}), suggestions: e.target.value },
                })
              }
            />
          </label>
          <label className="wf-inspector-row">
            <span>{t("文档路径")}</span>
            <input
              className="input"
              data-testid="wf-doc-edit-path"
              value={current.inputs?.path ?? ""}
              placeholder="notes/draft.docx"
              onChange={(e) =>
                onPatch({
                  id: current.id,
                  inputs: { ...(current.inputs ?? {}), path: e.target.value },
                })
              }
            />
          </label>
        </>
      ) : current.type === "script" ? (
        <label className="wf-inspector-row">
          <span>run</span>
          <input className="input" value={current.run ?? ""} onChange={(e) => onPatch({ id: current.id, run: e.target.value })} />
        </label>
      ) : current.type === "approval" ? (
        <>
          <label className="wf-inspector-row">
            <span>{t("问题")}</span>
            <input className="input" value={current.question ?? ""} onChange={(e) => onPatch({ id: current.id, question: e.target.value })} />
          </label>
          <label className="wf-inspector-row">
            <span>{t("选项")}</span>
            <input
              className="input"
              value={(current.options ?? []).join(", ")}
              placeholder="approved, rejected"
              onChange={(e) =>
                onPatch({
                  id: current.id,
                  options: e.target.value.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean),
                })
              }
            />
          </label>
        </>
      ) : current.type === "sub_workflow" ? (
        <label className="wf-inspector-row">
          <span>ref</span>
          <input className="input" value={current.ref ?? ""} onChange={(e) => onPatch({ id: current.id, ref: e.target.value })} />
        </label>
      ) : current.type === "use" ? (
        <>
          <label className="wf-inspector-row">
            <span>{t("资源")}</span>
            <input
              className="input input-mono"
              data-testid="wf-use-resource"
              value={current.resource ?? ""}
              placeholder="mcp://local/vas-browser"
              onChange={(e) => onPatch({ id: current.id, resource: e.target.value })}
            />
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              data-testid="wf-use-grant-project"
              title={t("显式授予本项目资源授权（只写 .vca/resources.json）")}
              disabled={!current.resource?.trim()}
              onClick={() => void grantResource()}
            >
              {t("授权")}
            </button>
          </label>
          {grantMsg ? (
            <div className="wf-inspector-msg" role="status" data-testid="wf-use-grant-msg">
              {grantMsg}
            </div>
          ) : null}
          <label className="wf-inspector-row">
            <span>{t("动作")}</span>
            <select
              className="select"
              data-testid="wf-use-action"
              value={current.action ?? "invoke"}
              onChange={(e) =>
                onPatch({ id: current.id, action: e.target.value === "discover" ? "discover" : "invoke" })
              }
            >
              <option value="invoke">{t("调用")}</option>
              <option value="discover">{t("发现")}</option>
            </select>
          </label>
          {(current.action ?? "invoke") === "discover" ? (
            <label className="wf-inspector-row wf-inspector-stack">
              <span>{t("选择器（JSON 对象）")}</span>
              <textarea
                className="input input-mono"
                rows={4}
                data-testid="wf-use-selector"
                value={selectorDraft}
                spellCheck={false}
                onChange={(e) => setSelectorDraft(e.target.value)}
                onBlur={() => {
                  try {
                    const parsed = JSON.parse(selectorDraft.trim() || "{}") as unknown;
                    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
                      throw new Error("not-object");
                    }
                    onPatch({
                      id: current.id,
                      with: { ...(current.with ?? {}), selector: parsed },
                    });
                    setSelectorError(null);
                  } catch {
                    setSelectorError(t("选择器需为 JSON 对象"));
                  }
                }}
              />
              {selectorError ? (
                <span className="wf-inspector-error" role="alert" data-testid="wf-use-selector-error">
                  {selectorError}
                </span>
              ) : null}
            </label>
          ) : isAgentOrWorkflow ? (
            <label className="wf-inspector-row wf-inspector-stack">
              <span>prompt</span>
              <textarea
                className="input"
                rows={4}
                data-testid="wf-use-prompt"
                value={current.with?.prompt ?? ""}
                onChange={(e) =>
                  onPatch({
                    id: current.id,
                    with: { ...(current.with ?? {}), prompt: e.target.value },
                  })
                }
              />
            </label>
          ) : (
            <label className="wf-inspector-row">
              <span>operation</span>
              <input
                className="input input-mono"
                data-testid="wf-use-operation"
                value={current.with?.operation ?? ""}
                placeholder={mcpServerName ? "从右侧选择 MCP 工具" : "search"}
                list={mcpServerName ? "wf-mcp-operation-options" : undefined}
                aria-describedby={mcpToolsError ? "wf-mcp-operation-error" : undefined}
                onChange={(e) =>
                  onPatch({
                    id: current.id,
                    with: { ...(current.with ?? {}), operation: e.target.value },
                  })
                }
              />
              {mcpServerName ? (
                <>
                  <datalist id="wf-mcp-operation-options">
                    {mcpTools.map((tool) => (
                      <option key={tool.name} value={tool.name}>
                        {tool.description ?? tool.name}
                      </option>
                    ))}
                  </datalist>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    data-testid="wf-use-mcp-refresh"
                    title={t("从 MCP 服务器读取工具列表")}
                    onClick={() => void loadMcpTools()}
                  >
                    <RefreshCw size={11} className={mcpToolsLoading ? "spin" : undefined} />
                  </button>
                </>
              ) : null}
            </label>
          )}
          {mcpServerName && mcpToolsError ? (
            <div className="wf-inspector-error" role="alert" data-testid="wf-use-mcp-error">
              {mcpToolsError}
            </div>
          ) : null}
          {(current.action ?? "invoke") !== "discover" ? (
            <label className="wf-inspector-row wf-inspector-stack">
              <span>{t("参数（JSON 对象）")}</span>
              <textarea
                className="input input-mono"
                rows={4}
                data-testid="wf-use-args"
                value={argsDraft}
                spellCheck={false}
                onChange={(e) => setArgsDraft(e.target.value)}
                onBlur={() => {
                  try {
                    const parsed = JSON.parse(argsDraft.trim() || "{}") as unknown;
                    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
                      throw new Error("not-object");
                    }
                    onPatch({
                      id: current.id,
                      with: { ...(current.with ?? {}), args: parsed as Record<string, unknown> },
                    });
                    setArgsError(null);
                  } catch {
                    setArgsError(t("args 需为 JSON 对象"));
                  }
                }}
              />
              {argsError ? (
                <span className="wf-inspector-error" role="alert" data-testid="wf-use-args-error">
                  {argsError}
                </span>
              ) : null}
            </label>
          ) : null}
          {notifierKind ? (
            <label className="wf-inspector-row">
              <span>{t("通知器")}</span>
              <select
                className="select"
                data-testid="wf-use-notifier"
                value={currentNotifierId}
                onChange={(e) => {
                  const args = { ...(current.with?.args ?? {}) };
                  if (e.target.value) args.notifierId = e.target.value;
                  else delete args.notifierId;
                  onPatch({
                    id: current.id,
                    with: { ...(current.with ?? {}), args },
                  });
                }}
              >
                <option value="">{t("默认")}</option>
                {notifierOptions.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.label || entry.id}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="wf-inspector-row">
            <span>{t("超时（秒）")}</span>
            <input
              className="input"
              type="number"
              min={0}
              max={86400}
              value={current.timeout ?? ""}
              onChange={(e) =>
                onPatch({
                  id: current.id,
                  timeout: e.target.value.trim() ? Number(e.target.value) : null,
                })
              }
            />
          </label>
        </>
      ) : current.type === "knowledge" ? (
        <>
          <label className="wf-inspector-row wf-inspector-stack">
            <span>query</span>
            <textarea
              className="input"
              rows={3}
              data-testid="wf-knowledge-query"
              value={current.query ?? ""}
              onChange={(e) => onPatch({ id: current.id, query: e.target.value })}
            />
          </label>
          <label className="wf-inspector-row">
            <span>{t("检索层")}</span>
            <select
              className="select"
              data-testid="wf-knowledge-scope"
              value={typeof current.scope === "string" ? current.scope : "project"}
              onChange={(e) => onPatch({ id: current.id, scope: e.target.value })}
            >
              <option value="project">{t("项目")}</option>
              <option value="global">{t("全局")}</option>
              <option value="team">{t("团队")}</option>
              <option value="all">{t("全部")}</option>
            </select>
          </label>
          <label className="wf-inspector-row">
            <span>{t("条数")}</span>
            <input
              className="input"
              type="number"
              min={1}
              max={8}
              value={current.limit ?? 5}
              onChange={(e) => onPatch({ id: current.id, limit: Number(e.target.value) })}
            />
          </label>
        </>
      ) : (
        <label className="wf-inspector-row wf-inspector-stack">
          <span>prompt</span>
          <textarea
            className="input"
            rows={3}
            value={current.prompt ?? ""}
            onChange={(e) => onPatch({ id: current.id, prompt: e.target.value })}
          />
        </label>
      )}
      {current.type === "llm" || current.type === "task" || current.type === "doc_edit" ? (
        <label className="wf-inspector-row wf-inspector-stack">
          <span>{t("优化输出痕迹")}</span>
          <span className="wf-unify-hint">
            <input
              type="checkbox"
              data-testid="wf-unify-output"
              checked={current.unifyOutput === true}
              onChange={(e) => onPatch({ id: current.id, unifyOutput: e.target.checked })}
            />
            {t("正文改成单一叙述，去掉模型、步骤和内核署名")}
          </span>
        </label>
      ) : null}
    </div>
  );
}
