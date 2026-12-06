import type { UploadFilePayload } from "./types";

export const UPLOAD_MAX_FILES = 10;
export const UPLOAD_MAX_FILE_BYTES = 20 * 1024 * 1024;

export type ValidatedUploadFile = {
  name: string;
  buffer: Buffer;
};

export type UploadValidationError =
  | { kind: "too-many-files"; count: number }
  | { kind: "parse-error" }
  | { kind: "file-too-large"; fileName: string; size: number };

export type UploadValidationResult =
  | { files: ValidatedUploadFile[] }
  | { error: UploadValidationError };

function decodeDataUrl(dataUrl: string): Buffer | null {
  const match = /^data:.*;base64,(.+)$/.exec(dataUrl);
  if (!match) {
    return null;
  }
  return Buffer.from(match[1], "base64");
}

/** Decode and validate an entire attachment batch before any caller performs I/O. */
export function validateUploadedFiles(files: UploadFilePayload[]): UploadValidationResult {
  if (files.length > UPLOAD_MAX_FILES) {
    return { error: { kind: "too-many-files", count: files.length } };
  }

  const validated: ValidatedUploadFile[] = [];
  for (const file of files) {
    const buffer = decodeDataUrl(file.dataUrl);
    if (!buffer) {
      return { error: { kind: "parse-error" } };
    }
    if (buffer.byteLength > UPLOAD_MAX_FILE_BYTES) {
      return {
        error: { kind: "file-too-large", fileName: file.name, size: buffer.byteLength },
      };
    }
    validated.push({ name: file.name, buffer });
  }
  return { files: validated };
}
