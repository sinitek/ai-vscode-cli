import { printParseErrorCode, visit } from "jsonc-parser";

export type LoopPlusDecisionFormatDiagnostic = {
  code: string;
  position?: { line: number; column: number };
};

export function diagnoseLoopPlusJsonFormat(text: string, fallbackCode: string, strict = false): LoopPlusDecisionFormatDiagnostic {
  let diagnostic: LoopPlusDecisionFormatDiagnostic | undefined;
  try {
    visit(text, {
      onError(error, _offset, _length, line, column) {
        diagnostic ??= { code: printParseErrorCode(error), position: { line: line + 1, column: column + 1 } };
      },
    }, { allowTrailingComma: !strict, disallowComments: strict });
  } catch {
    return diagnostic ?? { code: fallbackCode };
  }
  return diagnostic ?? { code: fallbackCode };
}
