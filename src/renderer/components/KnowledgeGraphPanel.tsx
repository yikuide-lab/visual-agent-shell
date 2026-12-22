import { useEffect, useMemo, useState } from "react";
import { Plus, RefreshCw, Save, Trash2 } from "lucide-react";
import { useStore } from "../store";
import { useTranslation } from "../i18n";
import type {
  KnowledgeGraphSnapshot,
  KnowledgeGraphWriteArgs,
  KnowledgeGraphWriteResult,
} from "../../shared/knowledge";
import { buildKnowledgeGraphView } from "../../shared/knowledge-graph-view";
import {
  countIncidentEdges,
  GRAPH_ENTITY_TYPES,
  validateGraphEdgeInput,
  validateGraphEntityInput,
} from "../../shared/knowledge-graph-edit";

type EditScope = "all" | "project" | "global";

const ERROR_KEYS: Record<string, string> = {
  "entity-id-invalid": "实体 id 非法（字母/数字/._-，≤120）",
  "entity-name-required": "实体名称不能为空",
  "entity-name-too-long": "实体名称过长（≤120）",
  "entity-type-too-long": "实体类型过长（≤40）",
  "entity-summary-too-long": "实体摘要过长（≤500）",
  "edge-id-invalid": "边 id 非法（字母/数字/._-，≤120）",
  "edge-endpoint-invalid": "起点或终点实体非法",
  "edge-endpoint-missing": "起点或终点实体不存在",
  "edge-rel-invalid": "关系名非法（字母开头，允许数字/._:-，≤40）",
  "edge-weight-invalid": "边权重必须是数字",
  "entity-not-found": "实体不存在",
  "edge-not-found": "边不存在",
  "backend-unsupported": "图后端不支持该操作",
};

/**
 * 知识图谱页签：只读邻接视图 + project/global 编辑。
 * 写操作全部经 bridge.knowledgeGraphWrite；team/remote 在 store 侧 fail-closed。
 */
export function KnowledgeGraphPanel({ hasProject }: { hasProject: boolean }) {
  const t = useTranslation();
  const bridge = useStore((s) => s.bridge);
  const [scope, setScope] = useState<EditScope>("all");
  const [graph, setGraph] = useState<KnowledgeGraphSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [graphType, setGraphType] = useState("");
  const [graphRel, setGraphRel] = useState("");
  const [graphQuery, setGraphQuery] = useState("");

  const [entityId, setEntityId] = useState<string | null>(null);
  const [entityName, setEntityName] = useState("");
  const [entityType, setEntityType] = useState<string>("concept");
  const [entitySummary, setEntitySummary] = useState("");
  const [edgeFrom, setEdgeFrom] = useState("");
  const [edgeTo, setEdgeTo] = useState("");
  const [edgeRel, setEdgeRel] = useState("related_to");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const canEdit =
    scope !== "all" &&
    Boolean(bridge?.knowledgeGraphWrite) &&
    (scope !== "project" || hasProject);

  useEffect(() => {
    if (!bridge?.knowledgeGraph) return;
    let cancelled = false;
    setBusy(true);
    setError(null);
    void bridge
      .knowledgeGraph({ scope })
      .then((snapshot) => {
        if (!cancelled) setGraph(snapshot);
      })
      .catch((err) => {
        if (!cancelled) setError(String(err));
      })
      .finally(() => {
        if (!cancelled) setBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [scope, bridge]);

  useEffect(() => {
    resetEntityForm();
    setConfirmDeleteId(null);
    setNotice(null);
  }, [scope]);

  const graphView = useMemo(
    () =>
      buildKnowledgeGraphView(graph?.entities ?? [], graph?.edges ?? [], {
        type: graphType,
        rel: graphRel,
        query: graphQuery,
      }),
    [graph, graphType, graphRel, graphQuery],
  );

  const adjacency = useMemo(() => {
    const names = new Map(graphView.nodes.map((node) => [node.id, node.name]));
    const map = new Map<
      string,
      Array<{ key: string; rel: string; other: string; outgoing: boolean }>
    >();
    const push = (
      id: string,
      item: { key: string; rel: string; other: string; outgoing: boolean },
    ): void => {
      const list = map.get(id) ?? [];
      list.push(item);
      map.set(id, list);
    };
    for (const edge of graphView.edges) {
      push(edge.fromId, {
        key: `${edge.id}:out`,
        rel: edge.rel,
        other: names.get(edge.toId) ?? edge.toId,
        outgoing: true,
      });
      push(edge.toId, {
        key: `${edge.id}:in`,
        rel: edge.rel,
        other: names.get(edge.fromId) ?? edge.fromId,
        outgoing: false,
      });
    }
    return map;
  }, [graphView]);

  const errorText = (code: string): string => {
    const key = ERROR_KEYS[code];
    return key ? t(key) : t(code);
  };

  function resetEntityForm(): void {
    setEntityId(null);
    setEntityName("");
    setEntityType("concept");
    setEntitySummary("");
  }

  async function reload(): Promise<void> {
    if (!bridge?.knowledgeGraph) return;
    setBusy(true);
    setError(null);
    try {
      setGraph(await bridge.knowledgeGraph({ scope }));
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function write(
    args: KnowledgeGraphWriteArgs,
  ): Promise<KnowledgeGraphWriteResult | null> {
    if (!bridge?.knowledgeGraphWrite) return null;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await bridge.knowledgeGraphWrite(args);
      if (!result.ok) {
        setError(errorText(result.error));
        return result;
      }
      await reload();
      return result;
    } catch (err) {
      setError(String(err));
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function saveEntity(): Promise<void> {
    if (scope === "all") return;
    const parsed = validateGraphEntityInput({
      ...(entityId ? { id: entityId } : {}),
      name: entityName,
      type: entityType,
      summary: entitySummary,
    });
    if (!parsed.ok) {
      setError(errorText(parsed.error));
      return;
    }
    const result = await write({
      op: "upsert-entity",
      scope,
      entity: parsed.value,
    });
    if (result?.ok) {
      setNotice(t("已保存实体"));
      resetEntityForm();
    }
  }

  async function deleteEntity(id: string): Promise<void> {
    if (scope === "all") return;
    const result = await write({ op: "delete-entity", scope, id });
    if (result?.ok) {
      setNotice(
        t("已删除实体（同时移除 {0} 条边）").replace(
          "{0}",
          String(result.removedEdges ?? 0),
        ),
      );
      setConfirmDeleteId(null);
      resetEntityForm();
      if (edgeFrom === id) setEdgeFrom("");
      if (edgeTo === id) setEdgeTo("");
    }
  }

  async function addEdge(): Promise<void> {
    if (scope === "all") return;
    const parsed = validateGraphEdgeInput({
      fromId: edgeFrom,
      toId: edgeTo,
      rel: edgeRel,
    });
    if (!parsed.ok) {
      setError(errorText(parsed.error));
      return;
    }
    const result = await write({ op: "upsert-edge", scope, edge: parsed.value });
    if (result?.ok) {
      setNotice(t("已添加边"));
      setEdgeRel("related_to");
    }
  }

  async function deleteEdge(id: string): Promise<void> {
    if (scope === "all") return;
    const result = await write({ op: "delete-edge", scope, id });
    if (result?.ok) setNotice(t("已删除边"));
  }

  const entities = graph?.entities ?? [];
  const edges = graph?.edges ?? [];
  const visibleEdges = edges.slice(0, 50);

  const selectEntity = (id: string): void => {
    const entity = entities.find((item) => item.id === id);
    if (!entity) return;
    setEntityId(entity.id);
    setEntityName(entity.name);
    setEntityType(entity.type);
    setEntitySummary(entity.attrs?.summary ?? "");
    setConfirmDeleteId(null);
  };

  return (
    <div className="notes-body kb-graph-body">
      <div className="kb-graph-filters">
        <select
          className="input"
          value={scope}
          onChange={(e) =>
            setScope(
              e.target.value === "project" || e.target.value === "global"
                ? e.target.value
                : "all",
            )
          }
          aria-label={t("图谱范围")}
        >
          <option value="all">{t("全部（只读）")}</option>
          <option value="project">{t("项目")}</option>
          <option value="global">{t("全局")}</option>
        </select>
        <select
          className="input"
          value={graphType}
          onChange={(e) => setGraphType(e.target.value)}
          aria-label={t("实体类型")}
        >
          <option value="">{t("全部类型")}</option>
          {graphView.types.map((type) => (
            <option key={type} value={type}>
              {type}
            </option>
          ))}
        </select>
        <select
          className="input"
          value={graphRel}
          onChange={(e) => setGraphRel(e.target.value)}
          aria-label={t("关系")}
        >
          <option value="">{t("全部关系")}</option>
          {graphView.rels.map((rel) => (
            <option key={rel} value={rel}>
              {rel}
            </option>
          ))}
        </select>
      </div>
      <input
        className="input"
        style={{ fontSize: 12 }}
        placeholder={t("筛选实体名称或 id")}
        value={graphQuery}
        onChange={(e) => setGraphQuery(e.target.value)}
      />
      <div className="kb-graph-summary muted small">
        {t("节点 {0} · 边 {1}")
          .replace("{0}", String(graphView.nodes.length))
          .replace("{1}", String(graphView.edges.length))}
        {busy ? ` · ${t("加载中…")}` : ""}
      </div>
      {error ? (
        <div className="muted kb-graph-error">{error}</div>
      ) : null}
      {notice ? <div className="muted small">{notice}</div> : null}
      {graphView.truncated ? (
        <div className="notes-empty">
          {t("图谱节点过多，仅显示 {0} / {1} 个")
            .replace("{0}", String(graphView.nodes.length))
            .replace("{1}", String(graphView.totalNodes))}
        </div>
      ) : null}

      {graphView.nodes.length === 0 ? (
        <div className="notes-empty">{busy ? t("加载中…") : t("暂无图谱数据")}</div>
      ) : (
        <div className="kb-graph-list">
          {graphView.nodes.map((node) => {
            const links = adjacency.get(node.id) ?? [];
            const entity = entities.find((item) => item.id === node.id);
            return (
              <details
                key={node.id}
                className="kb-graph-node"
                open={links.length > 0 && graphView.nodes.length <= 12}
              >
                <summary>
                  <button
                    type="button"
                    className="kb-graph-node-name kb-graph-node-select"
                    onClick={(e) => {
                      e.preventDefault();
                      selectEntity(node.id);
                    }}
                    title={t("编辑实体")}
                  >
                    {node.name}
                  </button>
                  <span className="kb-graph-node-meta">
                    {node.type} · {node.degree}
                  </span>
                </summary>
                {entity?.attrs?.summary ? (
                  <div className="muted small kb-graph-leaf">{entity.attrs.summary}</div>
                ) : null}
                {links.length === 0 ? (
                  <div className="muted small kb-graph-leaf">{t("无关联关系")}</div>
                ) : (
                  links.map((link) => (
                    <div key={link.key} className="kb-graph-edge">
                      <span className="kb-graph-rel">{link.rel}</span>
                      <span className="kb-graph-other">
                        {link.outgoing ? "→" : "←"} {link.other}
                      </span>
                    </div>
                  ))
                )}
              </details>
            );
          })}
        </div>
      )}

      {scope === "all" ? (
        <div className="notes-empty">{t("图谱编辑仅在项目或全局范围可用")}</div>
      ) : !canEdit ? (
        <div className="notes-empty">{t("请先选择项目目录以使用项目知识库")}</div>
      ) : (
        <div className="kb-graph-edit">
          <div className="kb-graph-edit-head">
            <span>{t("实体")}</span>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              title={t("新增实体")}
              onClick={resetEntityForm}
            >
              <Plus size={13} />
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              title={t("刷新")}
              onClick={() => void reload()}
            >
              <RefreshCw size={13} />
            </button>
          </div>
          <input
            className="input"
            placeholder={t("实体名称")}
            value={entityName}
            onChange={(e) => setEntityName(e.target.value)}
          />
          <div className="kb-graph-edit-row">
            <select
              className="input"
              value={entityType}
              onChange={(e) => setEntityType(e.target.value)}
              aria-label={t("实体类型")}
            >
              {GRAPH_ENTITY_TYPES.map((type) => (
                <option key={type} value={type}>
                  {type}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              title={t("保存实体")}
              disabled={busy || !entityName.trim()}
              onClick={() => void saveEntity()}
            >
              <Save size={13} />
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              title={t("删除实体")}
              disabled={busy || !entityId}
              onClick={() => setConfirmDeleteId(entityId)}
            >
              <Trash2 size={13} />
            </button>
          </div>
          <input
            className="input"
            placeholder={t("摘要（可选）")}
            value={entitySummary}
            onChange={(e) => setEntitySummary(e.target.value)}
          />
          {confirmDeleteId ? (
            <div className="kb-graph-confirm">
              <div>
                {t("删除实体将同时移除 {0} 条关联边，确认删除？").replace(
                  "{0}",
                  String(countIncidentEdges(edges, confirmDeleteId)),
                )}
              </div>
              <div className="kb-graph-edit-row">
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={busy}
                  onClick={() => void deleteEntity(confirmDeleteId)}
                >
                  {t("确认删除")}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => setConfirmDeleteId(null)}
                >
                  {t("取消")}
                </button>
              </div>
            </div>
          ) : null}

          <div className="kb-graph-edit-head">
            <span>{t("关联边")}</span>
          </div>
          <div className="kb-graph-edit-row">
            <select
              className="input"
              value={edgeFrom}
              onChange={(e) => setEdgeFrom(e.target.value)}
              aria-label={t("起点实体")}
            >
              <option value="">{t("起点实体")}</option>
              {entities.map((entity) => (
                <option key={entity.id} value={entity.id}>
                  {entity.name}
                </option>
              ))}
            </select>
            <span className="muted">→</span>
            <select
              className="input"
              value={edgeTo}
              onChange={(e) => setEdgeTo(e.target.value)}
              aria-label={t("终点实体")}
            >
              <option value="">{t("终点实体")}</option>
              {entities.map((entity) => (
                <option key={entity.id} value={entity.id}>
                  {entity.name}
                </option>
              ))}
            </select>
          </div>
          <div className="kb-graph-edit-row">
            <input
              className="input"
              placeholder={t("关系（如 related_to）")}
              value={edgeRel}
              onChange={(e) => setEdgeRel(e.target.value)}
            />
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              title={t("添加边")}
              disabled={busy || !edgeFrom || !edgeTo || !edgeRel.trim()}
              onClick={() => void addEdge()}
            >
              <Plus size={13} />
            </button>
          </div>
          <div className="kb-graph-edge-list">
            {visibleEdges.map((edge) => {
              const from = entities.find((entity) => entity.id === edge.fromId);
              const to = entities.find((entity) => entity.id === edge.toId);
              return (
                <div key={edge.id} className="kb-graph-edge">
                  <span className="kb-graph-other">
                    {(from?.name ?? edge.fromId)} → {edge.rel} → {(to?.name ?? edge.toId)}
                  </span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon kb-graph-edge-delete"
                    title={t("删除边")}
                    disabled={busy}
                    onClick={() => void deleteEdge(edge.id)}
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
              );
            })}
            {edges.length > visibleEdges.length ? (
              <div className="muted small">
                {t("仅显示前 {0} 条边，共 {1} 条")
                  .replace("{0}", String(visibleEdges.length))
                  .replace("{1}", String(edges.length))}
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
