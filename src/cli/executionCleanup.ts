export type CleanupResult =
  | { status: "confirmed"; evidence: string }
  | { status: "not-applicable"; reason: string }
  | { status: "failed" | "unobservable"; reason: string };
