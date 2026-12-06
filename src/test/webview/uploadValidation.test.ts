import * as assert from "node:assert/strict";
import { test } from "node:test";

import {
  UPLOAD_MAX_FILE_BYTES,
  UPLOAD_MAX_FILES,
  validateUploadedFiles,
} from "../../webview/uploadValidation";
import type { UploadFilePayload } from "../../webview/types";

function file(name: string, data: Buffer): UploadFilePayload {
  return { name, type: "application/octet-stream", dataUrl: `data:application/octet-stream;base64,${data.toString("base64")}` };
}

function invalidFile(name: string): UploadFilePayload {
  return { name, type: "application/octet-stream", dataUrl: "invalid" };
}

test("validates an empty attachment batch", () => {
  assert.deepEqual(validateUploadedFiles([]), { files: [] });
});

test("decodes attachments and preserves their raw names", () => {
  const result = validateUploadedFiles([file("../raw name.bin", Buffer.from("data"))]);

  assert.ok("files" in result);
  assert.equal(result.files[0].name, "../raw name.bin");
  assert.deepEqual(result.files[0].buffer, Buffer.from("data"));
});

test("rejects too many attachments before decoding any item", () => {
  const result = validateUploadedFiles(Array.from({ length: UPLOAD_MAX_FILES + 1 }, (_, index) => invalidFile(String(index))));

  assert.deepEqual(result, { error: { kind: "too-many-files", count: UPLOAD_MAX_FILES + 1 } });
});

test("accepts the file count limit and rejects one over", () => {
  const allowed = validateUploadedFiles(Array.from({ length: UPLOAD_MAX_FILES }, (_, index) => file(String(index), Buffer.from("x"))));
  const exceeded = validateUploadedFiles(Array.from({ length: UPLOAD_MAX_FILES + 1 }, (_, index) => file(String(index), Buffer.from("x"))));

  assert.ok("files" in allowed);
  assert.equal(allowed.files.length, UPLOAD_MAX_FILES);
  assert.deepEqual(exceeded, { error: { kind: "too-many-files", count: UPLOAD_MAX_FILES + 1 } });
});

test("rejects invalid data URLs", () => {
  assert.deepEqual(validateUploadedFiles([invalidFile("bad")]), { error: { kind: "parse-error" } });
});

test("accepts a file exactly at the byte limit and rejects one byte over", () => {
  const atLimit = validateUploadedFiles([file("limit.bin", Buffer.alloc(UPLOAD_MAX_FILE_BYTES))]);
  const overLimit = validateUploadedFiles([file("large.bin", Buffer.alloc(UPLOAD_MAX_FILE_BYTES + 1))]);

  assert.ok("files" in atLimit);
  assert.equal(atLimit.files[0].buffer.byteLength, UPLOAD_MAX_FILE_BYTES);
  assert.deepEqual(overLimit, {
    error: { kind: "file-too-large", fileName: "large.bin", size: UPLOAD_MAX_FILE_BYTES + 1 },
  });
});

test("reports the earliest invalid item in input order", () => {
  assert.deepEqual(validateUploadedFiles([
    invalidFile("first-bad.bin"),
    file("later-large.bin", Buffer.alloc(UPLOAD_MAX_FILE_BYTES + 1)),
  ]), { error: { kind: "parse-error" } });

  assert.deepEqual(validateUploadedFiles([
    file("first-large.bin", Buffer.alloc(UPLOAD_MAX_FILE_BYTES + 1)),
    invalidFile("later-bad.bin"),
  ]), {
    error: { kind: "file-too-large", fileName: "first-large.bin", size: UPLOAD_MAX_FILE_BYTES + 1 },
  });
});
