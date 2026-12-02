import { validateProfile, type IncomeProfile } from "./income";
import { isPurchaseSnapshotV2, type PurchaseSnapshotV2 } from "./purchase-snapshot";
import { LOCAL_DATA_LOCK, checkStorageBaseline, withStorageLock, type StorageBaseline } from "./local-storage";
import { storageBytes } from "./storage-bytes";

export const LOCAL_DATA_FORMAT = "zhiguan-local-backup@1" as const;
export const LOCAL_DATA_STORAGE_KEY = "zhiguan.local-data@1";

export interface FavoriteSnapshot {
  readonly id: string;
  readonly savedAt: string;
  readonly snapshot: PurchaseSnapshotV2;
}

export interface LocalDataDocument {
  readonly format: typeof LOCAL_DATA_FORMAT;
  readonly revision: string;
  readonly profile: IncomeProfile | null;
  readonly favorites: readonly FavoriteSnapshot[];
}

export interface LocalDataContent {
  readonly profile: IncomeProfile | null;
  readonly favorites: readonly FavoriteSnapshot[];
}

export type LocalDataReadResult =
  | { readonly status: "ready"; readonly document: LocalDataDocument; readonly raw: string }
  | { readonly status: "empty"; readonly document: null; readonly raw: null }
  | { readonly status: "invalid"; readonly document: null; readonly raw: string; readonly reason: "malformed" | "unsupported-version" }
  | { readonly status: "unavailable"; readonly document: null; readonly raw: null; readonly reason: "storage-unavailable" };

export type LocalDataWriteResult =
  | { readonly status: "saved"; readonly document: LocalDataDocument; readonly raw: string }
  | { readonly status: "conflict"; readonly currentRevision: string | null }
  | { readonly status: "not-found" }
  | { readonly status: "invalid"; readonly reason: "malformed" | "unsupported-version" | "invalid-document" }
  | { readonly status: "unavailable"; readonly reason: "storage-unavailable" | "locks-unavailable" | "write-failed" };

export type LocalDataClearResult =
  | { readonly status: "cleared" }
  | Exclude<LocalDataWriteResult, { readonly status: "saved" } | { readonly status: "not-found" }>;

export type LocalBackupParseResult =
  | { readonly status: "valid"; readonly document: LocalDataDocument }
  | { readonly status: "invalid"; readonly reason: "malformed" | "unsupported-version" };

export const MAX_LOCAL_DATA_CODE_UNITS = 5_000_000;
const MAX_DOCUMENT_STORAGE_BYTES = MAX_LOCAL_DATA_CODE_UNITS * 2;
// UTF-8 文件最多每个码元 3 字节，所以读文件的字节上限仍是 15_000_000。
const MAX_BACKUP_FILE_BYTES = MAX_LOCAL_DATA_CODE_UNITS * 3;
const MAX_CALENDAR_VALIDATION_WORK = 512;
const PROFILE_KEYS = ["income", "timeZone", "workDays", "periods", "exceptions", "updatedAt", "scheduleSource"] as const;

export function readLocalData(): LocalDataReadResult {
  try {
    const storage = globalThis.localStorage;
    const raw = storage.getItem(LOCAL_DATA_STORAGE_KEY);
    if (raw === null) return { status: "empty", document: null, raw: null };
    return parseStoredDocument(raw);
  } catch {
    return { status: "unavailable", document: null, raw: null, reason: "storage-unavailable" };
  }
}

export async function commitLocalData(content: LocalDataContent, expectedRevision: string | null): Promise<LocalDataWriteResult> {
  if (!isContent(content)) return { status: "invalid", reason: "invalid-document" };
  return withCurrentLocalData(expectedRevision, () => writeDocument(content));
}

export async function addFavorite(
  snapshot: PurchaseSnapshotV2,
  expectedRevision: string | null,
  savedAt = new Date(),
): Promise<LocalDataWriteResult> {
  if (!isPurchaseSnapshotV2(snapshot) || !Number.isFinite(savedAt.getTime())) return { status: "invalid", reason: "invalid-document" };
  return withCurrentLocalData(expectedRevision, (document) => {
    const favorite: FavoriteSnapshot = { id: globalThis.crypto.randomUUID(), savedAt: savedAt.toISOString(), snapshot };
    return writeDocument({ profile: document?.profile ?? null, favorites: [...(document?.favorites ?? []), favorite] });
  });
}

export async function deleteFavorite(id: string, expectedRevision: string | null): Promise<LocalDataWriteResult> {
  return withStorageLock(LOCAL_DATA_LOCK, () => {
    const current = readLocalData();
    if (current.status === "empty") return { status: "not-found" };
    if (current.status === "invalid") return { status: "invalid", reason: current.reason };
    if (current.status === "unavailable") return { status: "unavailable", reason: current.reason };
    const failure = checkStorageBaseline(current, expectedRevision);
    if (failure) return failure;
    const favorites = current.document.favorites.filter((favorite) => favorite.id !== id);
    if (favorites.length === current.document.favorites.length) return { status: "not-found" };
    return writeDocument({ profile: current.document.profile, favorites });
  });
}

export async function clearLocalData(expectedRevision: string | null): Promise<LocalDataClearResult> {
  return withCurrentLocalData(expectedRevision, removeDocument);
}

export async function restoreLocalData(source: LocalDataContent | LocalDataDocument, expectedRevision: string | null): Promise<LocalDataWriteResult> {
  const content = contentForRestore(source);
  if (!content) return { status: "invalid", reason: "invalid-document" };
  return withCurrentLocalData(expectedRevision, () => writeDocument(content));
}

export async function restoreInvalidLocalData(source: LocalDataContent | LocalDataDocument, expectedRaw: string): Promise<LocalDataWriteResult> {
  const content = contentForRestore(source);
  if (!content) return { status: "invalid", reason: "invalid-document" };
  return withCurrentLocalData({ damagedRaw: expectedRaw }, () => writeDocument(content));
}

export async function clearInvalidLocalData(expectedRaw: string): Promise<LocalDataClearResult> {
  return withCurrentLocalData({ damagedRaw: expectedRaw }, removeDocument);
}

export function createLocalBackup(document: LocalDataDocument, exportedAt = new Date()): string {
  if (!isLocalDataDocument(document) || !Number.isFinite(exportedAt.getTime())) throw new RangeError("invalid-local-data");
  return `${JSON.stringify({ ...document, exported_at: exportedAt.toISOString() }, null, 2)}\n`;
}

export async function parseLocalBackupFile(file: Pick<File, "size" | "text">): Promise<LocalBackupParseResult> {
  if (file.size > MAX_BACKUP_FILE_BYTES) return { status: "invalid", reason: "malformed" };
  return parseLocalBackup(await file.text());
}

export function parseLocalBackup(raw: string): LocalBackupParseResult {
  if (storageBytes(raw) > MAX_DOCUMENT_STORAGE_BYTES) return { status: "invalid", reason: "malformed" };
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { status: "invalid", reason: "malformed" };
  }
  return decodeLocalBackup(value);
}

export function decodeLocalBackup(value: unknown): LocalBackupParseResult {
  if (!isRecord(value)) return { status: "invalid", reason: "malformed" };
  if (typeof value.format === "string" && value.format !== LOCAL_DATA_FORMAT) return { status: "invalid", reason: "unsupported-version" };
  const allowedKeys = Object.hasOwn(value, "exported_at")
    ? ["format", "revision", "profile", "favorites", "exported_at"]
    : ["format", "revision", "profile", "favorites"];
  if (!hasExactKeys(value, allowedKeys) || value.format !== LOCAL_DATA_FORMAT || !isRevision(value.revision)) return { status: "invalid", reason: "malformed" };
  if (Object.hasOwn(value, "exported_at") && !isIsoDate(value.exported_at)) return { status: "invalid", reason: "malformed" };
  const document = { format: LOCAL_DATA_FORMAT, revision: value.revision, profile: value.profile, favorites: value.favorites };
  return isLocalDataDocument(document)
    ? { status: "valid", document }
    : { status: "invalid", reason: "malformed" };
}

function parseStoredDocument(raw: string): LocalDataReadResult {
  if (storageBytes(raw) > MAX_DOCUMENT_STORAGE_BYTES) return { status: "invalid", document: null, raw, reason: "malformed" };
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { status: "invalid", document: null, raw, reason: "malformed" };
  }
  if (!isRecord(value)) return { status: "invalid", document: null, raw, reason: "malformed" };
  if (typeof value.format === "string" && value.format !== LOCAL_DATA_FORMAT) {
    return { status: "invalid", document: null, raw, reason: "unsupported-version" };
  }
  if (!isLocalDataDocument(value)) return { status: "invalid", document: null, raw, reason: "malformed" };
  return { status: "ready", document: value, raw };
}

function withCurrentLocalData<const T extends { readonly status: string }>(
  expected: StorageBaseline,
  update: (document: LocalDataDocument | null) => T,
) {
  return withStorageLock(LOCAL_DATA_LOCK, () => {
    const current = readLocalData();
    return checkStorageBaseline(current, expected) ?? update(current.document);
  });
}

function removeDocument() {
  globalThis.localStorage.removeItem(LOCAL_DATA_STORAGE_KEY);
  return { status: "cleared" } as const;
}

export function prepareLocalData(content: LocalDataContent) {
  const document: LocalDataDocument = {
    format: LOCAL_DATA_FORMAT,
    revision: globalThis.crypto.randomUUID(),
    profile: content.profile,
    favorites: content.favorites,
  };
  if (!isLocalDataDocument(document)) return { status: "invalid", reason: "invalid-document" } as const;
  const raw = `${JSON.stringify(document)}\n`;
  if (storageBytes(raw) > MAX_DOCUMENT_STORAGE_BYTES) return { status: "unavailable", reason: "write-failed" } as const;
  return { status: "prepared", document, raw } as const;
}

function writeDocument(content: LocalDataContent): LocalDataWriteResult {
  const prepared = prepareLocalData(content);
  if (prepared.status !== "prepared") return prepared;
  globalThis.localStorage.setItem(LOCAL_DATA_STORAGE_KEY, prepared.raw);
  return { ...prepared, status: "saved" };
}

function isLocalDataDocument(value: unknown): value is LocalDataDocument {
  return hasExactKeys(value, ["format", "revision", "profile", "favorites"])
    && value.format === LOCAL_DATA_FORMAT && isRevision(value.revision)
    && isContent({ profile: value.profile, favorites: value.favorites });
}

function contentForRestore(source: LocalDataContent | LocalDataDocument): LocalDataContent | null {
  if (isLocalDataDocument(source)) return { profile: source.profile, favorites: source.favorites };
  return isContent(source) ? source : null;
}

function isContent(value: unknown): value is LocalDataContent {
  if (!hasExactKeys(value, ["profile", "favorites"])) return false;
  if (value.profile !== null && !isProfile(value.profile)) return false;
  if (!Array.isArray(value.favorites)) return false;
  // 先限制整份文档的日历计算量，再逐个校验收藏。
  let calendarWork = 0;
  for (const favorite of value.favorites) {
    if (!isRecord(favorite) || !isRecord(favorite.snapshot) || !isRecord(favorite.snapshot.inputs)
      || !isRecord(favorite.snapshot.inputs.work_time_basis)) return false;
    const basis = favorite.snapshot.inputs.work_time_basis;
    if (basis.mode === "calendar") {
      if (!Array.isArray(basis.periods)) return false;
      calendarWork += 1 + basis.periods.length;
      if (calendarWork > MAX_CALENDAR_VALIDATION_WORK) return false;
    }
  }
  return value.favorites.every(isFavorite)
    && new Set(value.favorites.map((favorite) => favorite.id)).size === value.favorites.length;
}

function isProfile(value: unknown): value is IncomeProfile {
  if (!hasExactKeys(value, PROFILE_KEYS)) return false;
  const validation = validateProfile(value);
  return validation.ok && Array.isArray(value.periods)
    && value.periods.every((period) => hasExactKeys(period, ["start", "end", "endDayOffset"]));
}

function isFavorite(value: unknown): value is FavoriteSnapshot {
  return hasExactKeys(value, ["id", "savedAt", "snapshot"])
    && typeof value.id === "string" && value.id.length > 0
    && isIsoDate(value.savedAt) && isPurchaseSnapshotV2(value.snapshot);
}

function isRevision(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128;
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
