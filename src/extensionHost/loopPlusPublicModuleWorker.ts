import { readFile } from "node:fs/promises";
import { SourceTextModule } from "node:vm";

async function names(path: string): Promise<readonly string[] | undefined> {
  const module = new SourceTextModule(await readFile(path, "utf8"));
  if (module.dependencySpecifiers.length) return undefined;
  await module.link(() => { throw new Error(); });
  return Object.getOwnPropertyNames(module.namespace);
}

async function compare(slot: string) {
  if (!/^\d{1,2}$/u.test(slot)) return;
  const before = await names(`before-${slot}`);
  if (!before?.length) return;
  const after = await names(`after-${slot}`);
  if (!after) return;
  const kind = before.includes("default") ? before.length === 1 ? "default" : "both" : "named";
  process.stdout.write(`${kind} ${before.every(name => after.includes(name)) ? "pass" : "fail"}\n`);
}

void compare(process.argv[2]).catch(() => { process.exitCode = 1; });
