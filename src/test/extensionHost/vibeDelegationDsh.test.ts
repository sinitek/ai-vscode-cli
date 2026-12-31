import assert = require("node:assert/strict");
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import test = require("node:test");
import type { InteractiveTurnAttemptPort } from "../../extensionHost/interactiveTurnStrategy";
import type { DshVibeChildAttempt } from "../../extensionHost/vibeDelegationDsh";
import { installVscodeMock } from "../vscodeMock";

installVscodeMock();

const { createDshInteractiveTurnStrategy } = require("../../extensionHost/interactiveTurnDsh") as typeof import("../../extensionHost/interactiveTurnDsh");
const {
  DSH_VIBE_DELEGATION_PERMISSION_REASON,
  resolveDshVibeDelegationBoundary,
} = require("../../extensionHost/vibeDelegationDsh") as typeof import("../../extensionHost/vibeDelegationDsh");

test("DSH grants a read-only boundary only to the measured ACP version", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sinitek-dsh-delegation-"));
  try {
    const packageRoot = path.join(directory, "@deepseek-ai", "dsh");
    const executable = path.join(packageRoot, "lib", "bin.js");
    await fs.mkdir(path.dirname(executable), { recursive: true });
    await fs.writeFile(path.join(packageRoot, "package.json"), JSON.stringify({
      name: "@deepseek-ai/dsh",
      version: "0.2.2-rc.5",
    }));
    await fs.writeFile(executable, "", { mode: 0o700 });

    const target = { cli: "dsh" as const, workspaceKey: "workspace", configId: "profile" };
    assert.deepEqual(resolveDshVibeDelegationBoundary({ ...target, permission: "read" }, executable), { kind: "read-only" });
    assert.equal(resolveDshVibeDelegationBoundary({ ...target, permission: "write" }, executable), undefined);
    await fs.writeFile(path.join(packageRoot, "package.json"), JSON.stringify({
      name: "@deepseek-ai/dsh",
      version: "0.2.2-rc.4",
    }));
    assert.equal(resolveDshVibeDelegationBoundary({ ...target, permission: "read" }, executable), undefined);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("DSH rejects a previously prepared read-only child before touching the normal launch port", async () => {
  const unexpectedWork = () => assert.fail("A rejected DSH child must not proceed toward launch or send");
  const child: DshVibeChildAttempt = {
    workspaceKey: "workspace",
    workspaceCwd: "/workspace",
    profileRevision: "revision-1",
    readSelection: async () => ({ ready: true, configId: "profile", revision: "revision-1" }),
    isCurrent: () => true,
    binding: {
      workspaceKey: "workspace",
      configId: "profile",
      permission: "write",
      boundary: { kind: "read-only" },
      requiresSessionVerification: false,
      recheckGrant: async () => undefined,
      verifyBeforeSend: unexpectedWork,
      onStarted: unexpectedWork,
      onWaitingUser: unexpectedWork,
    },
  };
  const port = new Proxy({ vibeDshChild: child } as InteractiveTurnAttemptPort, {
    get(target, property, receiver) {
      if (property !== "vibeDshChild") unexpectedWork();
      return Reflect.get(target, property, receiver);
    },
  });
  await assert.rejects(createDshInteractiveTurnStrategy().runAttempt(port), {
    code: "PERMISSION_UNAVAILABLE",
    message: DSH_VIBE_DELEGATION_PERMISSION_REASON,
  });
});

test("DSH rejects a stale delegated profile revision before starting the child session", async () => {
  let launchTouched = false;
  const child: DshVibeChildAttempt = {
    workspaceKey: "workspace",
    workspaceCwd: "/workspace",
    profileRevision: "revision-1",
    readSelection: async () => ({ ready: true, configId: "profile", revision: "revision-2" }),
    isCurrent: () => true,
    binding: {
      workspaceKey: "workspace",
      configId: "profile",
      permission: "read",
      boundary: { kind: "read-only" },
      requiresSessionVerification: true,
      recheckGrant: async () => undefined,
      verifyBeforeSend: async () => undefined,
      onStarted: () => undefined,
      onWaitingUser: () => undefined,
    },
  };
  const port = new Proxy({ vibeDshChild: child } as InteractiveTurnAttemptPort, {
    get(target, property, receiver) {
      if (property !== "vibeDshChild") launchTouched = true;
      if (property === "commandForRunner") return "dsh";
      return Reflect.get(target, property, receiver);
    },
  });

  await assert.rejects(createDshInteractiveTurnStrategy().runAttempt(port), { code: "STALE_OPTIONS" });
  assert.equal(launchTouched, false);
});
