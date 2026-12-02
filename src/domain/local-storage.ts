export const LOCAL_DATA_LOCK = "zhiguan-local-data";
export const DISCUSSIONS_LOCK = "zhiguan-discussions";

type StorageFailure = { readonly status: "unavailable"; readonly reason: "locks-unavailable" | "write-failed" };

export async function withStorageLock<const T extends { readonly status: string }>(
  name: string,
  operation: () => T | Promise<T>,
): Promise<T | StorageFailure> {
  try {
    const locks = globalThis.navigator?.locks;
    if (!locks) return { status: "unavailable", reason: "locks-unavailable" };
    return await locks.request(name, { mode: "exclusive" }, async (): Promise<T | StorageFailure> => {
      try {
        return await operation();
      } catch {
        return { status: "unavailable", reason: "write-failed" };
      }
    });
  } catch {
    return { status: "unavailable", reason: "locks-unavailable" };
  }
}

type StoredRead =
  | { readonly status: "empty" }
  | { readonly status: "ready"; readonly document: { readonly revision: string } }
  | { readonly status: "invalid"; readonly raw: string; readonly reason: "malformed" | "unsupported-version" }
  | { readonly status: "unavailable"; readonly reason: "storage-unavailable" };

export type StorageBaseline = string | null | { readonly damagedRaw: string };

export function checkStorageBaseline(current: StoredRead, expected: StorageBaseline) {
  if (current.status === "unavailable") return { status: "unavailable", reason: current.reason } as const;
  const revision = current.status === "ready" ? current.document.revision : null;
  if (expected !== null && typeof expected === "object") {
    if (current.status === "invalid" && current.raw === expected.damagedRaw) return null;
  } else {
    if (current.status === "invalid") return { status: "invalid", reason: current.reason } as const;
    if (revision === expected) return null;
  }
  return { status: "conflict", currentRevision: revision } as const;
}

export function isRevision(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128;
}
