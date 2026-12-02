"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { smokeSecretStorageArgs } = require("./fixtures/vscode_smoke_args.cjs");

test("macOS smoke isolates both extension secrets and Chromium keychain access", () => {
  assert.deepEqual(smokeSecretStorageArgs("darwin"), [
    "--use-inmemory-secretstorage",
    "--use-mock-keychain",
  ]);
});

for (const platform of ["linux", "win32"]) {
  test(`${platform} smoke uses in-memory extension secrets`, () => {
    assert.deepEqual(smokeSecretStorageArgs(platform), ["--use-inmemory-secretstorage"]);
  });
}
