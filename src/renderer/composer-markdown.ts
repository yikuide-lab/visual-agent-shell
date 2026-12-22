export interface MarkdownItemContinuation {
  text: string;
  cursor: number;
}

export function continueMarkdownItem(
  text: string,
  selectionStart: number,
  selectionEnd: number,
): MarkdownItemContinuation | null {
  if (selectionStart !== selectionEnd) return null;

  const lineStart = text.lastIndexOf("\n", selectionStart - 1) + 1;
  const nextNewline = text.indexOf("\n", selectionStart);
  const lineEnd = nextNewline < 0 ? text.length : nextNewline;
  const line = text.slice(lineStart, lineEnd);
  const prefixMatch = line.match(/^([ \t]*)([-*+]|\d+[.)])([ \t]+)/);
  if (!prefixMatch || selectionStart - lineStart < prefixMatch[0].length) return null;

  const indent = prefixMatch[1] ?? "";
  const marker = prefixMatch[2] ?? "";
  const markerSpacing = prefixMatch[3] ?? " ";
  const rest = line.slice(prefixMatch[0].length);
  const taskMatch = rest.match(/^\[[ xX]\](?=$|[ \t])/);
  const content = taskMatch ? rest.slice(taskMatch[0].length) : rest;

  if (!content.trim()) {
    return {
      text: text.slice(0, lineStart) + indent + text.slice(lineEnd),
      cursor: lineStart + indent.length,
    };
  }

  const orderedMatch = marker.match(/^(\d+)([.)])$/);
  const nextMarker = orderedMatch
    ? `${String(Number(orderedMatch[1]) + 1).padStart(orderedMatch[1]?.length ?? 0, "0")}${orderedMatch[2] ?? "."}`
    : marker;
  const nextPrefix = `${indent}${nextMarker}${markerSpacing}${taskMatch ? "[ ] " : ""}`;
  const cursor = selectionStart + 1 + nextPrefix.length;
  return {
    text: text.slice(0, selectionStart) + "\n" + nextPrefix + text.slice(selectionStart),
    cursor,
  };
}
