/**
 * 文档修改节点：汇总原文与修改意见，生成给模型的改写提示；读写纯文本与最小 docx。
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { substWorkflowText } from "./workflow-engine/engine/prompt-subst.js";

function outputText(value) {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return "";
  if (typeof value.text === "string") return value.text;
  if (typeof value.suggestions === "string") return value.suggestions;
  if (typeof value.output === "string") return value.output;
  return "";
}

function subst(value, params, stepOutputs) {
  if (typeof value !== "string") return "";
  return substWorkflowText(value, params, stepOutputs);
}

/**
 * @param {{ step: object, params?: object, stepOutputs?: object, readDocument?: (filePath: string) => { text: string, kind: "text" | "docx" } }} input
 */
export function prepareDocEdit(input) {
  const step = input.step ?? {};
  const params = input.params ?? {};
  const stepOutputs = input.stepOutputs ?? {};
  const inputs = step.inputs && typeof step.inputs === "object" && !Array.isArray(step.inputs) ? step.inputs : {};
  let document = subst(inputs.document || inputs.content || "", params, stepOutputs);
  const pathRaw = subst(inputs.path || "", params, stepOutputs).trim();
  let sourceKind = "text";
  if (!document.trim() && pathRaw && input.readDocument) {
    const loaded = input.readDocument(pathRaw);
    document = loaded.text;
    sourceKind = loaded.kind;
  }
  if (!document.trim()) {
    const fromParams = [params.DOCUMENTS, params.documents, params.DOCUMENT, params.document].find(
      (item) => typeof item === "string" && item.trim(),
    );
    if (typeof fromParams === "string") document = fromParams;
  }
  let suggestions = subst(inputs.suggestions || "", params, stepOutputs);
  if (!suggestions.trim()) {
    const deps = Array.isArray(step.deps) ? step.deps : [];
    const chunks = [];
    for (const id of deps) {
      const text = outputText(stepOutputs[id]).trim();
      if (text) chunks.push(text);
    }
    suggestions = chunks.join("\n\n");
  }
  if (!document.trim()) {
    return { error: "文档修改节点缺少文档内容（inputs.document、inputs.path 或 $DOCUMENTS）" };
  }
  if (!suggestions.trim()) {
    return { error: "文档修改节点缺少修改意见（inputs.suggestions 或上游步骤输出）" };
  }
  const prompt = [
    "你是文档修改节点。请严格根据修改意见改写原文。",
    "只输出修改后的完整正文，不要解释，不要加标题说明，不要用代码围栏。",
    "",
    "## 修改意见",
    suggestions.trim(),
    "",
    "## 原文",
    document.trim(),
  ].join("\n");
  const writePath = subst(inputs.out || inputs.path || "", params, stepOutputs).trim();
  return { prompt, document: document.trim(), suggestions: suggestions.trim(), writePath, sourceKind };
}

export function stripModelFences(text) {
  const trimmed = String(text ?? "").trim();
  const fenced = trimmed.match(/^```[a-zA-Z0-9_-]*\n([\s\S]*?)\n```$/);
  return fenced ? fenced[1].trim() : trimmed;
}

export function docxXmlToText(xml) {
  const paragraphs = [];
  const parts = String(xml).split(/<w:p[\s>]/);
  for (let i = 1; i < parts.length; i++) {
    const chunk = parts[i].split("</w:p>")[0] ?? "";
    const texts = [];
    for (const match of chunk.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)) {
      texts.push(decodeXml(match[1] ?? ""));
    }
    paragraphs.push(texts.join(""));
  }
  return paragraphs.join("\n").trim();
}

export function textToDocx(text) {
  const paragraphs = String(text ?? "").split(/\n/);
  const body = paragraphs
    .map((line) => `<w:p><w:r><w:t xml:space="preserve">${encodeXml(line)}</w:t></w:r></w:p>`)
    .join("");
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`;
  return zipStore({
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/document.xml": document,
  });
}

export function readDocxText(buffer) {
  const xml = readZipEntry(buffer, "word/document.xml");
  if (!xml) throw new Error("docx 缺少 word/document.xml");
  return docxXmlToText(xml.toString("utf8"));
}

/** 把改写结果写回工作区。docx 写成最小 Word 包，其余按 UTF-8 文本覆盖。 */
export function writeEditedDocument(cwd, relativePath, text, sourceKind) {
  const rel = String(relativePath || "").trim();
  if (!rel) return "";
  const root = path.resolve(cwd);
  const target = path.resolve(root, rel);
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new Error("文档路径超出工作区");
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (sourceKind === "docx" || target.toLowerCase().endsWith(".docx")) {
    fs.writeFileSync(target, textToDocx(text));
  } else {
    fs.writeFileSync(target, text, "utf8");
  }
  return target;
}

export function readWorkspaceDocument(cwd, relativePath) {
  const root = path.resolve(cwd);
  const target = path.resolve(root, relativePath);
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new Error("文档路径超出工作区");
  }
  const buf = fs.readFileSync(target);
  if (target.toLowerCase().endsWith(".docx")) {
    return { text: readDocxText(buf), kind: "docx" };
  }
  return { text: buf.toString("utf8"), kind: "text" };
}

function encodeXml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function decodeXml(value) {
  return String(value)
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function zipStore(files) {
  const names = Object.keys(files);
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const name of names) {
    const nameBuf = Buffer.from(name);
    const data = Buffer.from(files[name]);
    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);
    locals.push(local, data);
    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc32(data), 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centrals.push(central);
    offset += local.length + data.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, centralBuf, end]);
}

function readZipEntry(buffer, name) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  let offset = 0;
  while (offset + 30 <= buf.length) {
    if (buf.readUInt32LE(offset) !== 0x04034b50) break;
    const method = buf.readUInt16LE(offset + 8);
    const compressed = buf.readUInt32LE(offset + 18);
    const nameLen = buf.readUInt16LE(offset + 26);
    const extraLen = buf.readUInt16LE(offset + 28);
    const fileName = buf.slice(offset + 30, offset + 30 + nameLen).toString("utf8");
    const dataStart = offset + 30 + nameLen + extraLen;
    const data = buf.slice(dataStart, dataStart + compressed);
    if (fileName === name) {
      if (method === 0) return data;
      if (method === 8) return zlib.inflateRawSync(data);
      throw new Error(`docx 压缩方式不支持: ${method}`);
    }
    offset = dataStart + compressed;
  }
  return null;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (const byte of buf) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}
