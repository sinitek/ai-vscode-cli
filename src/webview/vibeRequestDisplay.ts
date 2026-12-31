/** Display only. This function is also embedded verbatim in the Webview. */
export function splitVibeRequestDisplay(text: string, pending: boolean, maxCalls: number) {
  type Part = { text: string } | { calls: unknown[] } | { pending: boolean };
  const parts: Part[] = [];
  const start = "[vibe_tool_calls:";
  const end = "[/vibe_tool_calls]";
  const marker = "[final_answer]";
  let offset = 0;
  function prose(to: number) {
    const content = text.slice(offset, to).replace(/\[final_answer\]\s*$/, "");
    if (content.trim()) parts.push({ text: content });
  }

  // Match a sequence of JSON arrays or objects. Delimiters inside a quoted
  // prompt, including a literal closing tag, have no structural meaning.
  function readCalls(from: number, framed: boolean) {
    const calls: unknown[] = [];
    const limit = Math.min(text.length, from + 66000);
    let cursor = from;
    while (cursor < limit) {
      while (cursor < limit && /\s/.test(text[cursor])) cursor++;
      if (text.startsWith(end, cursor) || text.startsWith(start, cursor)) break;
      if (text[cursor] !== "[" && text[cursor] !== "{") break;
      const begin = cursor;
      let depth = 0;
      let quoted = false;
      do {
        const c = text[cursor++];
        if (quoted && c === "\\") cursor++;
        else if (c === '"') quoted = !quoted;
        else if (!quoted && (c === "[" || c === "{")) depth++;
        else if (!quoted && (c === "]" || c === "}")) depth--;
      } while (depth && cursor < limit);
      if (depth) return;
      try {
        const parsed = JSON.parse(text.slice(begin, cursor));
        const inputs = Array.isArray(parsed) ? parsed : [parsed];
        if (!inputs.length || calls.length + inputs.length > maxCalls) return;
        calls.push(...inputs);
        if (!framed) break;
      } catch { return; }
    }
    return calls.length ? { calls, cursor } : undefined;
  }

  const tokens = /^(?: {0,3})(\x60{3,}|~{3,})[^\n]*|^ *>.+$|\x60+[^\n\x60]*\x60+|\[vibe_tool_calls:|\[vibe_[a-z_]*$|\[\s*(?=\{\s*"(?:callId|tool|input)")|\{(?=\s*"(?:callId|tool|input)")/gm;
  let fence = "";
  for (let match; (match = tokens.exec(text));) {
    if (match[1]) {
      if (!fence) fence = match[1];
      else if (match[1].startsWith(fence)) fence = "";
      continue;
    }
    if (fence || !/^[\[{]/.test(match[0])) continue;
    const at = match.index;
    const framed = match[0].startsWith("[vibe_");
    const header = framed && /^\[vibe_tool_calls:[\w-]+\]/.exec(text.slice(at, at + 512));
    const value = !framed || header ? readCalls(at + (header ? header[0].length : 0), framed) : undefined;
    if (!framed) {
      // Don't turn arbitrary JSON or code examples into delegation actions.
      if (!value || !value.calls.every((item: any) => typeof item?.callId === "string"
        && typeof item.tool === "string" && /^vibe_(?:list_clis|get_options|run|wait|cancel|control)$/.test(item.tool)
        && item.input && typeof item.input === "object" && !Array.isArray(item.input))) continue;
    }
    const prefix = text.slice(Math.max(offset, at - 48), at).trimEnd();
    if (/(?:示例|举例|引用|例如|例子|原文)[：:]?$/.test(prefix) || prefix.endsWith("“")) {
      const close = framed ? text.indexOf(end, value?.cursor ?? at) : -1;
      if (close >= 0) tokens.lastIndex = close + end.length;
      else if (value) tokens.lastIndex = value.cursor;
      continue;
    }
    if (framed && !header && !match[0].includes(":") && !start.startsWith(text.slice(at))) continue;
    prose(at);
    if (value && (!framed || text.startsWith(end, value.cursor))) {
      parts.push({ calls: value.calls });
      offset = value.cursor + (framed ? end.length : 0);
    } else {
      // A complete JSON value can be followed by prose even when the
      // closing tag was dropped. Keep the prose and any subsequent frames.
      const after = value?.cursor ?? at + 1;
      const next = text.indexOf(start, after);
      const close = text.indexOf(end, after);
      const closed = close >= 0 && (next < 0 || close < next);
      parts.push({ pending: pending && !closed && next < 0 });
      const trailing = value && !closed && !end.startsWith(text.slice(after));
      offset = closed ? close + end.length : trailing ? after : next >= 0 ? next : text.length;
    }
    tokens.lastIndex = offset;
  }
  if (offset && offset < text.length && text.slice(offset).trim() !== marker) prose(text.length);
  return parts;
}
