import {
  LOCAL_DATA_FORMAT, LOCAL_DATA_STORAGE_KEY, MAX_LOCAL_DATA_CODE_UNITS, decodeLocalBackup, prepareLocalData,
  readLocalData, restoreInvalidLocalData, restoreLocalData, type LocalDataDocument, type LocalDataReadResult,
} from "./local-data";
import {
  DISCUSSIONS_STORAGE_KEY, MAX_DISCUSSIONS_CODE_UNITS, isDiscussionsDocument, prepareDiscussions, readDiscussions,
  type DiscussionsDocument, type DiscussionsReadResult,
} from "./discussion-store";
import { DISCUSSIONS_LOCK, LOCAL_DATA_LOCK, checkStorageBaseline, withStorageLock } from "./local-storage";

export const PORTABLE_BACKUP_FORMAT = "zhiguan-local-backup@2" as const;

// 包络只有固定的格式、导出时间和两个键。额外空间兼容旧程序输出的两空格缩进。
const MAX_COMPACT_CODE_UNITS = MAX_LOCAL_DATA_CODE_UNITS + MAX_DISCUSSIONS_CODE_UNITS + 256;
const MAX_PRETTY_CODE_UNITS = MAX_COMPACT_CODE_UNITS * 4;
// 每码元最多占三个 UTF-8 字节，额外缩进仅有 ASCII 字节。
const MAX_BACKUP_FILE_BYTES = MAX_COMPACT_CODE_UNITS * 3 + (MAX_PRETTY_CODE_UNITS - MAX_COMPACT_CODE_UNITS);

export type PortableBackup =
  | { readonly status: "valid"; readonly kind: "v1"; readonly document: LocalDataDocument }
  | { readonly status: "valid"; readonly kind: "v2"; readonly document: LocalDataDocument; readonly discussions: DiscussionsDocument | null }
  | { readonly status: "invalid"; readonly reason: "malformed" | "unsupported-version" };

export function createPortableBackup(
  document: LocalDataDocument,
  discussions: DiscussionsDocument | null,
  exportedAt = new Date(),
): string {
  if (discussions !== null && !isDiscussionsDocument(discussions)) throw new RangeError("invalid-discussions");
  if (!Number.isFinite(exportedAt.getTime())) throw new RangeError("invalid-local-data");
  const profile = decodeLocalBackup(document);
  if (profile.status !== "valid" || !fitsDocument(profile.document, MAX_LOCAL_DATA_CODE_UNITS)) throw new RangeError("invalid-local-data");
  if (discussions && !fitsDocument(discussions, MAX_DISCUSSIONS_CODE_UNITS)) throw new RangeError("invalid-discussions");
  const value = { format: PORTABLE_BACKUP_FORMAT, exported_at: exportedAt.toISOString(), profile: profile.document, discussions };
  return `${JSON.stringify(value)}\n`;
}

export async function parsePortableBackupFile(file: Pick<File, "size" | "text">): Promise<PortableBackup> {
  if (file.size > MAX_BACKUP_FILE_BYTES) return { status: "invalid", reason: "malformed" };
  return parsePortableBackup(await file.text());
}

export function parsePortableBackup(raw: string): PortableBackup {
  if (raw.length > MAX_PRETTY_CODE_UNITS) return { status: "invalid", reason: "malformed" };
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { status: "invalid", reason: "malformed" };
  }
  if (!isRecord(value) || typeof value.format !== "string") return { status: "invalid", reason: "malformed" };
  if (value.format === LOCAL_DATA_FORMAT) {
    const oversized = raw.length > MAX_LOCAL_DATA_CODE_UNITS;
    if (oversized && typeof value.exported_at !== "string") return { status: "invalid", reason: "malformed" };
    const parsed = decodeLocalBackup(value);
    if (parsed.status !== "valid") return parsed;
    // @1 曾按两空格缩进导出。只给这类历史文件扣除排版开销，裸文档仍按原长校验。
    if (oversized && (!fitsDocument(parsed.document, MAX_LOCAL_DATA_CODE_UNITS) || raw !== `${JSON.stringify(value, null, 2)}\n`)) {
      return { status: "invalid", reason: "malformed" };
    }
    return { status: "valid", kind: "v1", document: parsed.document };
  }
  if (value.format !== PORTABLE_BACKUP_FORMAT) return { status: "invalid", reason: "unsupported-version" };
  if (!hasExactKeys(value, ["format", "exported_at", "profile", "discussions"])) return { status: "invalid", reason: "malformed" };
  if (!isIsoDate(value.exported_at)) return { status: "invalid", reason: "malformed" };
  const profile = decodeLocalBackup(value.profile);
  if (profile.status !== "valid" || !fitsDocument(profile.document, MAX_LOCAL_DATA_CODE_UNITS)) return { status: "invalid", reason: "malformed" };
  if (value.discussions !== null && (!isDiscussionsDocument(value.discussions) || !fitsDocument(value.discussions, MAX_DISCUSSIONS_CODE_UNITS))) return { status: "invalid", reason: "malformed" };
  return { status: "valid", kind: "v2", document: profile.document, discussions: value.discussions };
}

function fitsDocument(value: LocalDataDocument | DiscussionsDocument, maxCodeUnits: number): boolean {
  try {
    return JSON.stringify(value).length <= maxCodeUnits;
  } catch {
    return false;
  }
}

type ReadDocument = LocalDataReadResult | DiscussionsReadResult;

function observedBaseline(read: Exclude<ReadDocument, { status: "unavailable" }>) {
  if (read.status === "invalid") return { damagedRaw: read.raw };
  return read.status === "ready" ? read.document.revision : null;
}

function withCurrentDocuments<const T extends { readonly status: string }>(
  income: LocalDataReadResult,
  discussions: DiscussionsReadResult | undefined,
  operation: (incomeRaw: string | null, discussionsRaw: string | null) => T,
) {
  if (income.status === "unavailable" || !discussions || discussions.status === "unavailable") {
    return { status: "unavailable", reason: "storage-unavailable" } as const;
  }
  // 两类写入者仍使用各自原有的锁，跨文档操作统一先锁收入、再锁讨论。
  return withStorageLock(LOCAL_DATA_LOCK, () => withStorageLock(DISCUSSIONS_LOCK, () => {
    const currentIncome = readLocalData();
    const incomeFailure = checkStorageBaseline(currentIncome, observedBaseline(income));
    if (incomeFailure) return incomeFailure;
    const currentDiscussions = readDiscussions();
    const discussionFailure = checkStorageBaseline(currentDiscussions, observedBaseline(discussions));
    if (discussionFailure) return discussionFailure;
    const discussionsRaw = currentDiscussions.status === "ready" || currentDiscussions.status === "invalid"
      ? currentDiscussions.raw : null;
    return operation(currentIncome.raw, discussionsRaw);
  }));
}

interface StorageChange {
  readonly key: string;
  readonly before: string | null;
  readonly after: string | null;
}

function writeRaw(key: string, raw: string | null) {
  if (raw === null) globalThis.localStorage.removeItem(key);
  else globalThis.localStorage.setItem(key, raw);
}

function replaceBoth(income: StorageChange, discussions: StorageChange) {
  // 先腾出空间，第二次写入失败时在同一临界区按原字节撤回第一次写入。
  const delta = (change: StorageChange) => (change.after?.length ?? 0) - (change.before?.length ?? 0);
  const [first, second] = delta(income) <= delta(discussions) ? [income, discussions] : [discussions, income];
  if (first.before !== first.after) writeRaw(first.key, first.after);
  try {
    if (second.before !== second.after) writeRaw(second.key, second.after);
  } catch {
    if (first.before !== first.after) {
      try {
        writeRaw(first.key, first.before);
      } catch {
        return { status: "rollback-failed" } as const;
      }
    }
    return { status: "unavailable", reason: "write-failed" } as const;
  }
  return null;
}

export async function restorePortableBackup(
  backup: Extract<PortableBackup, { status: "valid" }>,
  income: LocalDataReadResult,
  discussions?: DiscussionsReadResult,
) {
  if (income.status === "unavailable") return { status: "unavailable", reason: income.reason } as const;
  if (backup.kind === "v1") {
    return income.status === "invalid"
      ? restoreInvalidLocalData(backup.document, income.raw)
      : restoreLocalData(backup.document, income.document?.revision ?? null);
  }
  if (discussions?.status === "invalid") return { status: "invalid", reason: discussions.reason } as const;
  return withCurrentDocuments(income, discussions, (incomeRaw, discussionsRaw) => {
    const nextIncome = prepareLocalData(backup.document);
    if (nextIncome.status !== "prepared") return nextIncome;
    const nextDiscussions = backup.discussions && prepareDiscussions(backup.discussions);
    if (nextDiscussions && nextDiscussions.status !== "prepared") return nextDiscussions;
    return replaceBoth(
      { key: LOCAL_DATA_STORAGE_KEY, before: incomeRaw, after: nextIncome.raw },
      { key: DISCUSSIONS_STORAGE_KEY, before: discussionsRaw, after: nextDiscussions?.raw ?? null },
    ) ?? { ...nextIncome, status: "saved" as const };
  });
}

export async function clearAllLocalData(income: LocalDataReadResult, discussions: DiscussionsReadResult) {
  return withCurrentDocuments(income, discussions, (incomeRaw, discussionsRaw) =>
    replaceBoth(
      { key: LOCAL_DATA_STORAGE_KEY, before: incomeRaw, after: null },
      { key: DISCUSSIONS_STORAGE_KEY, before: discussionsRaw, after: null },
    ) ?? { status: "cleared" as const });
}

function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys<const K extends string>(value: unknown, keys: readonly K[]): value is Record<K, unknown> {
  return isRecord(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function backupFromCurrentStorage() {
  const income = readLocalData();
  const discussions = readDiscussions();
  if (income.status === "unavailable" || discussions.status === "unavailable") return { status: "unavailable" } as const;
  if (income.status === "invalid" || discussions.status === "invalid") return { status: "invalid" } as const;
  if (income.status === "empty" && discussions.status === "empty") return { status: "empty" } as const;
  // 只有讨论时，@2 仍要求一个合法的收入文档。导入会为它另建本地版本。
  const document = income.document ?? { format: LOCAL_DATA_FORMAT, revision: "empty", profile: null, favorites: [] };
  try {
    const raw = createPortableBackup(document, discussions.status === "ready" ? discussions.document : null);
    return { status: "ready", raw } as const;
  } catch {
    return { status: "invalid" } as const;
  }
}

export async function readPortableBackup() {
  // 没有锁能力的浏览器不能写入，但仍允许用户取回资料。
  try {
    if (!globalThis.navigator?.locks) return backupFromCurrentStorage();
  } catch {
    return { status: "unavailable" } as const;
  }
  return withStorageLock(LOCAL_DATA_LOCK, () => withStorageLock(DISCUSSIONS_LOCK, backupFromCurrentStorage));
}
