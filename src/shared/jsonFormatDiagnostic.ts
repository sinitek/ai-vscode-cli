import { printParseErrorCode, visit } from "jsonc-parser";

export type JsonFormatDiagnostic = {
  code: string;
  position?: { line: number; column: number };
  snippet?: string;
};

export function diagnoseJsonFormat(text: string, fallbackCode: string, strict = false, includeSnippet = false): JsonFormatDiagnostic {
  let diagnostic: JsonFormatDiagnostic | undefined;
  try {
    visit(text, {
      onError(error, offset, _length, line, column) {
        diagnostic ??= {
          code: printParseErrorCode(error),
          position: { line: line + 1, column: column + 1 },
          ...(includeSnippet ? { snippet: text.slice(Math.max(0, offset - 24), offset + 24) } : {}),
        };
      },
    }, { allowTrailingComma: !strict, disallowComments: strict });
  } catch {
    return diagnostic ?? { code: fallbackCode };
  }
  return diagnostic ?? { code: fallbackCode };
}
