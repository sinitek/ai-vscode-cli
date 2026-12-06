// Reuse the installed parser's grammar, including its decoded key handling. The
// public parse() wrapper cannot apply our key/array policies before construction (2.2.5
// can follow inherited properties such as constructor). Keep this small adapter
// covered when upgrading @iarna/toml; do not add a second lexer here.
interface TomlParserInstance {
  parse(content: string): void;
  finish(): unknown;
  state: { resultTable: unknown; resultArr: unknown[] | null };
  goto(parser: () => unknown): unknown;
  parseInlineListNext(): unknown;
  recordInlineListValue(value: unknown): unknown;
  recordAssignKeyword(key: string): unknown;
  parseTableMore(key: string): unknown;
  parseListMore(key: string): unknown;
}
const TomlParser: new () => TomlParserInstance = require("@iarna/toml/lib/toml-parser");

export type GrokTomlTable = { [key: string]: GrokTomlValue };

export type GrokTomlValue =
  | string
  | number
  | boolean
  | GrokTomlValue[]
  | GrokTomlTable;

export type GrokTomlParseResult =
  | { ok: true; value: GrokTomlTable }
  | { ok: false; error: string };

const BARE_KEY = /^[A-Za-z0-9_-]+$/;
const BLOCKED_KEYS = new Set(["__proto__", "prototype", "constructor"]);

export function parseGrokToml(
  content: string,
  options: { allowMixedArrays?: boolean } = {},
): GrokTomlParseResult {
  if (typeof content !== "string") {
    return { ok: false, error: "Grok TOML 输入无效。" };
  }
  const text = content.replace(/^\uFEFF/, "");
  if (text.trim() === "") {
    return { ok: true, value: {} };
  }
  try {
    return { ok: true, value: normalizeValue(parseGrokTomlSyntax(text, { allowMixedArrays: options.allowMixedArrays ?? true })) as GrokTomlTable };
  } catch (error) {
    return {
      ok: false,
      // Library messages may embed a credential-bearing source line or key.
      error: safeParseError(error),
    };
  }
}

// Syntax-only callers preserve the source verbatim and may accept native TOML
// dates. Call parseGrokToml before using the plain, editable data model.
export function parseGrokTomlSyntax(content: string, options: { allowMixedArrays?: boolean } = {}): unknown {
  try {
    const parser = new SafeTomlParser(options.allowMixedArrays ?? false);
    parser.parse(content.replace(/^\uFEFF/, ""));
    return parser.finish();
  } catch (error) {
    const failure = new Error(safeParseError(error));
    const location = error as { line?: number; col?: number } | null;
    if (typeof location?.line === "number" && typeof location.col === "number") {
      Object.assign(failure, { line: location.line, col: location.col });
    }
    throw failure;
  }
}

export function serializeGrokToml(value: GrokTomlTable): { ok: true; content: string } | { ok: false; error: string } {
  try {
    const lines = serializeTable(normalizeValue(value) as GrokTomlTable, []);
    while (lines.length > 0 && lines[lines.length - 1] === "") {
      lines.pop();
    }
    return { ok: true, content: lines.length > 0 ? `${lines.join("\n")}\n` : "" };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "无法序列化 TOML。",
    };
  }
}

export function cloneGrokToml(value: GrokTomlTable): GrokTomlTable {
  return cloneValue(value) as GrokTomlTable;
}

export function isGrokTomlTable(value: unknown): value is GrokTomlTable {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

class SafeTomlParser extends TomlParser {
  constructor(private readonly allowMixedArrays: boolean) {
    super();
  }

  recordInlineListValue(value: unknown): unknown {
    if (!this.allowMixedArrays || !this.state.resultArr) {
      return super.recordInlineListValue(value);
    }
    // Every element has already passed the dependency's parseValue grammar.
    // Legacy config application permits heterogeneous values; save/import keep
    // the dependency's homogeneous-array policy. Only aggregation differs.
    this.state.resultArr.push(value instanceof Number ? value.valueOf() : value);
    return this.goto(this.parseInlineListNext);
  }

  recordAssignKeyword(key: string): unknown {
    assertSafeKey(key);
    const path = this.state.resultTable;
    // A preceding segment is a table path, not the final own data property.
    if (Array.isArray(path) && path.length) assertTableKey(path[path.length - 1]);
    return super.recordAssignKeyword(key);
  }

  parseTableMore(key: string): unknown {
    assertTableKey(key);
    return super.parseTableMore(key);
  }

  parseListMore(key: string): unknown {
    assertTableKey(key);
    return super.parseListMore(key);
  }
}

function assertSafeKey(key: string): void {
  if (!key || BLOCKED_KEYS.has(key)) {
    throw new Error("不支持的 TOML 键。");
  }
}

// The old ordinary-object representation rejected inherited table paths, but
// allowed final own scalar names such as toString and hasOwnProperty.
function assertTableKey(key: string): void {
  assertSafeKey(key);
  if (Object.prototype.hasOwnProperty.call(Object.prototype, key)) {
    throw new Error("不支持的 TOML 表路径。");
  }
}

// Strip the dependency's table/array symbols and reject values that our plain
// data model cannot preserve. Never coerce dates, bigint or non-finite numbers.
function normalizeValue(value: unknown, depth = 0): GrokTomlValue {
  if (depth > 64) throw new Error("TOML 嵌套过深。");
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)
    && (!Number.isInteger(value) || Number.isSafeInteger(value))) return value;
  if (Array.isArray(value)) return value.map((item) => normalizeValue(item, depth + 1));
  if (isGrokTomlTable(value)) {
    const table: GrokTomlTable = {};
    for (const [key, child] of Object.entries(value)) {
      assertSafeKey(key);
      table[key] = normalizeValue(child, depth + 1);
    }
    return table;
  }
  throw new Error("不支持的 TOML 值类型。");
}

function safeParseError(error: unknown): string {
  const location = error as { line?: unknown; col?: unknown } | null;
  return typeof location?.line === "number" && typeof location.col === "number"
    ? `非法或不支持的 TOML（第 ${location.line + 1} 行，第 ${location.col + 1} 列）。`
    : "非法或不支持的 TOML。";
}

function serializeTable(table: GrokTomlTable, path: string[], arrayTable = false): string[] {
  const lines: string[] = [];
  const scalars: string[] = [];
  const nested: string[] = [];
  Object.entries(table).forEach(([key, value]) => {
    if (isGrokTomlTable(value)) {
      nested.push(...serializeTable(value, [...path, key]));
      return;
    }
    if (Array.isArray(value) && value.length > 0 && value.every((item) => isGrokTomlTable(item))) {
      value.forEach((item) => {
        nested.push(...serializeTable(item as GrokTomlTable, [...path, key], true));
      });
      return;
    }
    scalars.push(`${quoteKey(key)} = ${formatScalar(value)}`);
  });
  if (path.length > 0 && (arrayTable || scalars.length > 0 || nested.length === 0)) {
    lines.push(arrayTable ? `[[${formatPath(path)}]]` : `[${formatPath(path)}]`);
  }
  lines.push(...scalars);
  if ((scalars.length > 0 || path.length === 0) && nested.length > 0) {
    lines.push("");
  }
  lines.push(...nested);
  if (path.length > 0 && lines.length > 0 && lines[lines.length - 1] !== "") {
    lines.push("");
  }
  return lines;
}

function formatPath(path: string[]): string {
  return path.map((segment) => quoteKey(segment)).join(".");
}

function quoteKey(key: string): string {
  return BARE_KEY.test(key) ? key : quoteString(key);
}

function quoteString(value: string): string {
  return JSON.stringify(value).replace(/\u007f/g, "\\u007f");
}

function formatScalar(value: GrokTomlValue): string {
  if (typeof value === "string") {
    return quoteString(value);
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error("非法 TOML 数值。");
    }
    return Object.is(value, -0) ? "-0.0" : String(value);
  }
  if (Array.isArray(value)) {
    if (value.some((item) => isGrokTomlTable(item) || Array.isArray(item))) {
      throw new Error("暂不序列化嵌套 TOML 数组。");
    }
    // @iarna/toml distinguishes integer and float arrays. Keep numeric arrays
    // homogeneous even after JavaScript has erased a source value's .0 suffix.
    const floats = value.some((item) => typeof item === "number" && (!Number.isInteger(item) || Object.is(item, -0)));
    return `[${value.map((item) => floats && typeof item === "number" && Number.isInteger(item) && !Object.is(item, -0)
      ? `${item}.0` : formatScalar(item)).join(", ")}]`;
  }
  throw new Error("非法 TOML 值。");
}

function cloneValue(value: GrokTomlValue): GrokTomlValue {
  if (Array.isArray(value)) {
    return value.map((item) => cloneValue(item));
  }
  if (isGrokTomlTable(value)) {
    const clone: GrokTomlTable = {};
    Object.entries(value).forEach(([key, item]) => {
      clone[key] = cloneValue(item);
    });
    return clone;
  }
  return value;
}
