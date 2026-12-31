import { accessSync, constants, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";

/** Match the installed package's declared CLI entry point without starting Pi. */
export function readPiDelegationEntrypoint(resolvedCommand: string | undefined): { entrypoint: string; supportsNoMcp: boolean } | undefined {
  if (!resolvedCommand || !isAbsolute(resolvedCommand)) return undefined;
  try {
    const entrypoint = realpathSync.native(resolvedCommand);
    if (!statSync(entrypoint).isFile()) return undefined;
    accessSync(entrypoint, constants.X_OK);
    let directory = dirname(entrypoint);
    for (let depth = 0; depth < 6; depth++) {
      try {
        const manifest = JSON.parse(readFileSync(resolve(directory, "package.json"), "utf8")) as {
          name?: unknown; version?: unknown; bin?: string | { pi?: unknown };
        };
        if (manifest.name === "@earendil-works/pi-coding-agent" || manifest.name === "@mariozechner/pi-coding-agent") {
          const version = manifest.name === "@earendil-works/pi-coding-agent" ? "1.10.0" : "0.73.1";
          const bin = typeof manifest.bin === "object" ? manifest.bin?.pi : manifest.bin;
          if (manifest.version === version && typeof bin === "string"
            && realpathSync.native(resolve(directory, bin)) === entrypoint) return { entrypoint, supportsNoMcp: version === "1.10.0" };
          return undefined;
        }
      } catch {
        // The executable can be in a nested package directory.
      }
      const parent = dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
  } catch {
    return undefined;
  }
  return undefined;
}
