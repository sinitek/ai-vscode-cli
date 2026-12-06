import type { Readable } from "stream";

export type AcpRunnerChild = {
  once(event: "error" | "close", listener: (...args: unknown[]) => void): unknown;
};

/** Assemble the child-process lifecycle shared by the DSH and Kimi ACP runners.
 * Protocol errors and shutdown policy stay with the provider that supplies them.
 */
export function createAcpRunnerLifecycle<
  TChild extends AcpRunnerChild,
  TTermination,
  TReader,
>(options: {
  child: TChild;
  stdout: Readable | null;
  createTermination: (child: TChild) => TTermination;
  createReader: (stdout: Readable) => TReader;
  onChildError: (error: Error) => void;
  onChildClose: () => void;
}): { childClose: Promise<void>; termination: TTermination; reader: TReader | null } {
  const { child } = options;
  const childClose = new Promise<void>((resolve) => child.once("close", () => resolve()));
  const termination = options.createTermination(child);
  child.once("error", (...args) => {
    const error = args[0];
    options.onChildError(error instanceof Error ? error : new Error(String(error)));
  });
  child.once("close", options.onChildClose);
  return {
    childClose,
    termination,
    reader: options.stdout ? options.createReader(options.stdout) : null,
  };
}
