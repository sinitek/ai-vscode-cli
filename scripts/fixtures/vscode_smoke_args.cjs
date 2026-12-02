"use strict";

// VS Code SecretStorage and Chromium's macOS encryption backend are separate.
function smokeSecretStorageArgs(platform = process.platform) {
  const args = ["--use-inmemory-secretstorage"];
  if (platform === "darwin") args.push("--use-mock-keychain");
  return args;
}

module.exports = { smokeSecretStorageArgs };
