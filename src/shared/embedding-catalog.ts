/**
 * 内置推荐本地 embedding 模型目录（不随安装包捆绑权重）。
 * 下载落盘到 ~/.vas/kb-models/<id>/（缺目录自动创建）；推理由主进程 LocalEmbedder 加载。
 */

export type EmbeddingCatalogFile = {
  /** 相对模型根目录的路径（如 onnx/model_quantized.onnx） */
  path: string;
  /** https 下载 URL */
  url: string;
  /**
   * 期望 sha256（小写 hex）。缺省则下载后只写入 manifest（记录完整性），
   * 不强制比对；有值则校验失败拒绝落盘。
   */
  sha256?: string;
  /** 约略字节数（进度条 total 回退） */
  approxBytes?: number;
};

export type EmbeddingCatalogEntry = {
  id: string;
  /** 写入 settings.embedding.model / transformers pipeline id */
  modelId: string;
  /** UI 显示名 */
  name: string;
  /** 向量维度 */
  dim: number;
  /** SPDX 或简短许可文案 */
  license: string;
  /** 约略总磁盘占用（字节） */
  approxBytes: number;
  /** 语言适用说明（中文源键可由 i18n 覆盖展示） */
  languages: string;
  /** 需下载的文件列表 */
  files: EmbeddingCatalogFile[];
};

/** HF resolve 基址 */
const HF = "https://huggingface.co";

function xenovaFiles(
  repo: string,
  onnxSha256?: string,
  onnxApprox = 22_000_000,
): EmbeddingCatalogFile[] {
  const base = `${HF}/${repo}/resolve/main`;
  return [
    { path: "config.json", url: `${base}/config.json`, approxBytes: 800 },
    { path: "tokenizer.json", url: `${base}/tokenizer.json`, approxBytes: 700_000 },
    { path: "tokenizer_config.json", url: `${base}/tokenizer_config.json`, approxBytes: 1_500 },
    { path: "special_tokens_map.json", url: `${base}/special_tokens_map.json`, approxBytes: 400 },
    {
      path: "onnx/model_quantized.onnx",
      url: `${base}/onnx/model_quantized.onnx`,
      approxBytes: onnxApprox,
      ...(onnxSha256 ? { sha256: onnxSha256 } : {}),
    },
  ];
}

/**
 * 推荐目录（1～3 条小模型）。
 * Xenova 量化 ONNX + tokenizer，供 @huggingface/transformers 本地加载。
 */
export const EMBEDDING_MODEL_CATALOG: readonly EmbeddingCatalogEntry[] = [
  {
    id: "minilm-l6-v2",
    modelId: "Xenova/all-MiniLM-L6-v2",
    name: "all-MiniLM-L6-v2 (量化)",
    dim: 384,
    license: "Apache-2.0",
    approxBytes: 23_000_000,
    languages: "英语为主；短句语义检索",
    files: xenovaFiles("Xenova/all-MiniLM-L6-v2", undefined, 22_600_000),
  },
  {
    id: "multilingual-e5-small",
    modelId: "Xenova/multilingual-e5-small",
    name: "multilingual-e5-small (量化)",
    dim: 384,
    license: "MIT",
    approxBytes: 34_000_000,
    languages: "多语言（含中文）；通用语义检索",
    files: xenovaFiles("Xenova/multilingual-e5-small", undefined, 33_000_000),
  },
];

export function findEmbeddingCatalogEntry(
  id: string,
): EmbeddingCatalogEntry | undefined {
  return EMBEDDING_MODEL_CATALOG.find((entry) => entry.id === id);
}

export function formatApproxBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(0)} MB`;
}

/** 已下载模型的 manifest（落盘于 kb-models/<id>/manifest.json） */
export type EmbeddingModelManifest = {
  version: 1;
  id: string;
  modelId: string;
  dim: number;
  license: string;
  downloadedAt: string;
  /** 相对路径 → sha256 */
  files: Record<string, string>;
  /** 探针结果（可选；失败时不标 ready） */
  probe?: {
    ok: boolean;
    at: string;
    dim?: number;
    error?: string;
    ms?: number;
  };
};

/** 设置页 / IPC 用的安装状态快照 */
export type EmbeddingModelStatus = {
  catalogId: string;
  modelId: string;
  name: string;
  dim: number;
  license: string;
  approxBytes: number;
  languages: string;
  installed: boolean;
  modelPath?: string;
  probeOk?: boolean;
  probeError?: string;
  probeAt?: string;
};

export type EmbeddingDownloadPhase =
  | "queued"
  | "downloading"
  | "verifying"
  | "finalizing"
  | "done"
  | "cancelled"
  | "error";

export type EmbeddingDownloadProgress = {
  jobId: string;
  catalogId: string;
  phase: EmbeddingDownloadPhase;
  received: number;
  total?: number;
  file?: string;
  error?: string;
};
