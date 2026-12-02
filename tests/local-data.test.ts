import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { calculateDecision, type DecisionInput } from "../src/domain/calculation";
import { createPurchaseSnapshot } from "../src/domain/purchase-snapshot";
import * as snapshotValidation from "../src/domain/purchase-snapshot";
import {
  addFavorite,
  commitLocalData,
  deleteFavorite,
  LOCAL_DATA_FORMAT,
  LOCAL_DATA_STORAGE_KEY,
  readLocalData,
  restoreInvalidLocalData,
  restoreLocalData,
  type LocalDataContent,
} from "../src/domain/local-data";
import { calculateIncome, defaultProfile, type IncomeProfile } from "../src/domain/income";
import {
  clearAllLocalData,
  createPortableBackup,
  parsePortableBackup,
  parsePortableBackupFile,
  PORTABLE_BACKUP_FORMAT,
  readPortableBackup,
  restorePortableBackup,
} from "../src/domain/portable-backup";
import { DISCUSSIONS_FORMAT, DISCUSSIONS_STORAGE_KEY, readDiscussions } from "../src/domain/discussion-store";
import { defaultPersonas } from "../src/domain/personas";
import { storageBytes } from "../src/domain/storage-bytes";

class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>();
  failGet = false;
  failSet = false;
  failRemove = false;

  get length(): number {
    return this.values.size;
  }
  clear(): void {
    this.values.clear();
  }
  getItem(key: string): string | null {
    if (this.failGet) throw new Error("storage-blocked");
    return this.values.get(key) ?? null;
  }
  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    if (this.failRemove) throw new Error("storage-blocked");
    this.values.delete(key);
  }
  setItem(key: string, value: string): void {
    if (this.failSet) throw new Error("quota-exceeded");
    this.values.set(key, String(value));
  }
}

const profile: IncomeProfile = {
  income: "8000",
  timeZone: "Asia/Shanghai",
  workDays: [1, 2, 3, 4, 5],
  periods: [
    { start: "09:00", end: "12:00", endDayOffset: 0 },
    { start: "13:00", end: "18:00", endDayOffset: 0 },
  ],
  exceptions: {},
  updatedAt: "2026-09-22T00:00:00.000Z",
  scheduleSource: "default",
};

const input: DecisionInput = {
  income: "8000",
  workHours: "160",
  fixedExpenses: "3000",
  purchaseAmount: "800",
  taxBasis: "after-tax",
  fixedCostCoverage: "complete",
  purchaseIncluded: "included",
  valueExpectation: "减少通勤时间",
  evidence: { income: "estimated", workHours: "user-confirmed", fixedExpenses: "user-confirmed", purchaseAmount: "user-confirmed" },
};

const snapshot = createPurchaseSnapshot(
  input,
  calculateDecision(input),
  { code: "", rationale: "", reviewCondition: "" },
  {
    comparisonMonth: "2026-09",
    timeZone: "Asia/Shanghai",
  },
  new Date("2026-09-22T10:00:00.000Z"),
);

let storage: MemoryStorage;
let revision = 0;

describe("backup file read boundary", () => {
  it("retains the decoded character limit after the bounded read", async () => {
    const text = vi.fn(async () => " ".repeat(5_000_001));
    expect(await parsePortableBackupFile({ size: 5_000_001, text })).toEqual({ status: "invalid", reason: "malformed" });
    expect(text).toHaveBeenCalledOnce();
    expect(storageBytes(" ".repeat(5_000_001))).toBe(10_000_002);
    expect(parsePortableBackup(" ".repeat(5_000_001))).toEqual({ status: "invalid", reason: "malformed" });
  });

  it("整库文件先检查物理字节上限", async () => {
    const text = vi.fn(async () => "{}");
    expect(await parsePortableBackupFile({ size: 50_000_000, text })).toEqual({ status: "invalid", reason: "malformed" });
    expect(text).not.toHaveBeenCalled();
  });

  it("accepts a valid UTF-8 backup with multibyte text", async () => {
    const raw = JSON.stringify({
      format: LOCAL_DATA_FORMAT,
      revision: "备份",
      profile,
      favorites: [{ id: "收藏", savedAt: snapshot.exported_at, snapshot }],
    });
    const file = new File([raw], "备份.json", { type: "application/json" });
    expect(file.size).toBeGreaterThan(raw.length);
    expect(await parsePortableBackupFile(file)).toEqual(parsePortableBackup(raw));
    expect((await parsePortableBackupFile(file)).status).toBe("valid");
  });
});

function resetEnvironment(): void {
  storage = new MemoryStorage();
  revision = 0;
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("navigator", {
    locks: {
      request: async (_name: string, _options: { mode: "exclusive" }, callback: () => Promise<unknown>) => callback(),
    },
  });
  vi.stubGlobal("crypto", { randomUUID: () => `revision-${++revision}` });
}

function validContent(overrides: Partial<LocalDataContent> = {}): LocalDataContent {
  return { profile, favorites: [], ...overrides };
}

function writeRaw(value: unknown): string {
  const raw = JSON.stringify(value);
  storage.setItem(LOCAL_DATA_STORAGE_KEY, raw);
  return raw;
}

describe("local document size", () => {
  beforeEach(resetEnvironment);
  afterEach(() => vi.unstubAllGlobals());

  it("仍能读回 500 万码元以内的资料，哪怕 UTF-8 已经超过 1000 万字节", () => {
    const id = "字".repeat(3_400_000);
    const raw = JSON.stringify({
      format: LOCAL_DATA_FORMAT,
      revision: "rev-large",
      profile: null,
      favorites: [{ id, savedAt: "2026-09-22T10:00:00.000Z", snapshot }],
    });
    expect(raw.length).toBeLessThanOrEqual(5_000_000);
    expect(storageBytes(raw)).toBeLessThanOrEqual(10_000_000);
    expect(new TextEncoder().encode(raw).length).toBeGreaterThan(10_000_000);
    expect(parsePortableBackup(raw)).toMatchObject({ status: "valid", kind: "v1" });
    storage.setItem(LOCAL_DATA_STORAGE_KEY, raw);
    const read = readLocalData();
    expect(read.status).toBe("ready");
    if (read.status === "ready") expect(read.document.favorites[0]?.id).toBe(id);

    const core = JSON.stringify({ format: LOCAL_DATA_FORMAT, revision: "rev-boundary", profile: null, favorites: [] });
    const atLimit = `${core}${" ".repeat(5_000_000 - core.length)}`;
    expect(atLimit.length).toBe(5_000_000);
    expect(storageBytes(atLimit)).toBe(10_000_000);
    expect(parsePortableBackup(atLimit).status).toBe("valid");
    expect(parsePortableBackup(`${atLimit} `)).toEqual({ status: "invalid", reason: "malformed" });
  });
});

describe("整库备份容量", () => {
  const at = new Date("2026-09-22T10:00:00.000Z");
  const discussions = { format: DISCUSSIONS_FORMAT, revision: "旧讨论", personas: defaultPersonas(), records: [] };
  const favorite = { id: "演示", savedAt: at.toISOString(), snapshot };

  it("此前的缩进备份超过单文档上限时仍可导入", () => {
    const document = {
      format: LOCAL_DATA_FORMAT,
      revision: "旧资料",
      profile,
      favorites: Array.from({ length: 1100 }, (_, index) => ({ ...favorite, id: String(index) })),
    };
    const previous = JSON.stringify(
      { format: PORTABLE_BACKUP_FORMAT, exported_at: at.toISOString(), profile: document, discussions },
      null,
      2,
    );
    expect(JSON.stringify(document).length).toBeLessThan(5_000_000);
    expect(previous.length).toBeGreaterThan(5_000_000);
    const parsed = parsePortableBackup(previous);
    expect(parsed.status).toBe("valid");
    if (parsed.status === "valid") expect(parsed.document.favorites.length).toBe(1100);
  });

  it("从文件恢复原程序生成的大型 @1 缩进备份，额外堆叠空白仍超限", async () => {
    const document = {
      format: LOCAL_DATA_FORMAT,
      revision: "旧资料",
      profile,
      favorites: Array.from({ length: 1250 }, (_, index) => ({ ...favorite, id: String(index) })),
    };
    const previous = `${JSON.stringify({ ...document, exported_at: at.toISOString() }, null, 2)}\n`;
    expect(JSON.stringify(document).length).toBeLessThan(5_000_000);
    expect(previous.length).toBeGreaterThan(5_000_000);
    const file = new File([previous], "历史备份.json", { type: "application/json" });
    const parsed = await parsePortableBackupFile(file);
    expect(parsed.status).toBe("valid");
    if (parsed.status === "valid") {
      expect(parsed.kind).toBe("v1");
      expect(parsed.document.favorites).toHaveLength(1250);
    }
    expect(parsePortableBackup(`${previous} `)).toEqual({ status: "invalid", reason: "malformed" });
  });

  it("两份文档均合规时允许合计超过单文档上限，超限的子文档仍被拒绝", () => {
    const document = { format: LOCAL_DATA_FORMAT, revision: "资料", profile, favorites: [favorite] };
    const spare = 5_000_000 - JSON.stringify(document).length - 128;
    const large = { ...document, favorites: [{ ...favorite, id: "字".repeat(spare) }] };
    const raw = createPortableBackup(large, discussions, at);
    expect(raw.length).toBeGreaterThan(5_000_000);
    expect(parsePortableBackup(raw).status).toBe("valid");

    const oversized = { ...large, favorites: [{ ...favorite, id: "字".repeat(5_000_000) }] };
    expect(() => createPortableBackup(oversized, discussions, at)).toThrow("invalid-local-data");
    expect(
      parsePortableBackup(
        JSON.stringify({ format: PORTABLE_BACKUP_FORMAT, exported_at: at.toISOString(), profile: oversized, discussions }),
      ),
    ).toEqual({ status: "invalid", reason: "malformed" });
  });
});

describe("local data and backups", () => {
  beforeEach(resetEnvironment);
  afterEach(() => vi.unstubAllGlobals());

  it("distinguishes empty, valid, corrupt, unsupported, and unavailable reads", async () => {
    expect(readLocalData()).toEqual({ status: "empty", document: null, raw: null });

    const corruptRaw = "not-json";
    storage.setItem(LOCAL_DATA_STORAGE_KEY, corruptRaw);
    expect(readLocalData()).toEqual({ status: "invalid", document: null, raw: corruptRaw, reason: "malformed" });

    const unsupportedRaw = JSON.stringify({ format: "zhiguan-local-backup@99" });
    storage.setItem(LOCAL_DATA_STORAGE_KEY, unsupportedRaw);
    expect(readLocalData()).toEqual({ status: "invalid", document: null, raw: unsupportedRaw, reason: "unsupported-version" });

    storage.clear();
    const saved = await commitLocalData(validContent(), null);
    expect(saved.status).toBe("saved");
    expect(readLocalData()).toMatchObject({ status: "ready", document: saved.status === "saved" ? saved.document : null });

    storage.failGet = true;
    expect(readLocalData()).toEqual({ status: "unavailable", document: null, raw: null, reason: "storage-unavailable" });
  });

  it("rejects a forged favorite before parsing or restoring can replace existing data", async () => {
    const content = validContent({ favorites: [{ id: "favorite", savedAt: snapshot.exported_at, snapshot }] });
    const saved = await commitLocalData(content, null);
    expect(saved.status).toBe("saved");
    if (saved.status !== "saved") return;
    const backup = JSON.parse(saved.raw);
    backup.favorites[0].snapshot.results[0].display = "0.00";

    expect(parsePortableBackup(JSON.stringify(backup))).toEqual({ status: "invalid", reason: "malformed" });
    expect(await restoreLocalData({ profile: backup.profile, favorites: backup.favorites }, saved.document.revision)).toEqual({
      status: "invalid",
      reason: "invalid-document",
    });
    expect(storage.getItem(LOCAL_DATA_STORAGE_KEY)).toBe(saved.raw);
  });

  it("rejects excessive aggregate calendar work before recomputing any favorite", async () => {
    const now = new Date("2026-09-15T12:00:00.000Z");
    const timeAt = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
    const calculation = calculateIncome(
      {
        ...defaultProfile(now, "UTC"),
        income: "8000",
        workDays: [1, 2, 3, 4, 5, 6, 7],
        periods: Array.from({ length: 48 }, (_, index) => ({ start: timeAt(index * 2), end: timeAt(index * 2 + 1), endDayOffset: 0 })),
      },
      now,
    );
    if (!calculation.workTimeInput) throw new Error("invalid-calendar-fixture");
    const calendarInput = { ...input, workHours: "", workTime: calculation.workTimeInput };
    const calendarSnapshot = createPurchaseSnapshot(
      calendarInput,
      calculateDecision(calendarInput),
      { code: "", rationale: "", reviewCondition: "" },
      { comparisonMonth: "2026-09", timeZone: "UTC" },
      now,
    );
    const favorites = Array.from({ length: 20 }, (_, index) => ({
      id: `calendar-${index}`,
      savedAt: now.toISOString(),
      snapshot: { ...calendarSnapshot, exported_at: new Date(now.getTime() + index).toISOString() },
    }));
    const backup = { format: LOCAL_DATA_FORMAT, revision: "calendar-backup", profile: null, favorites };
    const validate = vi.spyOn(snapshotValidation, "isPurchaseSnapshotV2");
    try {
      expect(parsePortableBackup(JSON.stringify({ ...backup, favorites: favorites.slice(0, 1) })).status).toBe("valid");
      expect(validate).toHaveBeenCalledOnce();
      validate.mockClear();
      expect(parsePortableBackup(JSON.stringify(backup))).toEqual({ status: "invalid", reason: "malformed" });
      expect(await restoreLocalData(backup, null)).toEqual({ status: "invalid", reason: "invalid-document" });
      expect(validate).not.toHaveBeenCalled();
      expect(storage.getItem(LOCAL_DATA_STORAGE_KEY)).toBeNull();
      const raw = JSON.stringify(backup);
      storage.setItem(LOCAL_DATA_STORAGE_KEY, raw);
      expect(readLocalData()).toMatchObject({ status: "invalid", raw, reason: "malformed" });
      expect(validate).not.toHaveBeenCalled();
      expect(storage.getItem(LOCAL_DATA_STORAGE_KEY)).toBe(raw);
    } finally {
      validate.mockRestore();
    }
  });

  it("counts empty calendars toward the aggregate validation budget", () => {
    const calendarInput: DecisionInput = {
      ...input,
      workHours: "",
      workTime: {
        mode: "calendar",
        comparisonMonth: "2026-09",
        timeZone: "UTC",
        totalWorkSeconds: "0",
        workDays: [],
        periods: [],
        exceptions: {},
        scheduleSource: "user-confirmed",
      },
    };
    const emptySnapshot = createPurchaseSnapshot(
      calendarInput,
      calculateDecision(calendarInput),
      { code: "", rationale: "", reviewCondition: "" },
      { comparisonMonth: "2026-09", timeZone: "UTC" },
    );
    const favorites = Array.from({ length: 513 }, (_, index) => ({
      id: `empty-${index}`,
      savedAt: emptySnapshot.exported_at,
      snapshot: emptySnapshot,
    }));
    expect(
      parsePortableBackup(
        JSON.stringify({ format: LOCAL_DATA_FORMAT, revision: "empty-calendars", profile: null, favorites: favorites.slice(0, 1) }),
      ).status,
    ).toBe("valid");
    const validate = vi.spyOn(snapshotValidation, "isPurchaseSnapshotV2");
    try {
      expect(
        parsePortableBackup(JSON.stringify({ format: LOCAL_DATA_FORMAT, revision: "empty-calendars", profile: null, favorites })),
      ).toEqual({ status: "invalid", reason: "malformed" });
      expect(validate).not.toHaveBeenCalled();
    } finally {
      validate.mockRestore();
    }
  });

  it("refuses a favorite that would make the saved document exceed its calendar validation budget", async () => {
    const now = new Date("2026-09-22T10:00:00.000Z");
    const calculation = calculateIncome({ ...defaultProfile(now, "UTC"), income: "8000" }, now);
    if (!calculation.workTimeInput) throw new Error("invalid-calendar-fixture");
    const calendarInput = { ...input, workHours: "", workTime: calculation.workTimeInput };
    const calendarSnapshot = createPurchaseSnapshot(
      calendarInput,
      calculateDecision(calendarInput),
      {
        code: "",
        rationale: "",
        reviewCondition: "",
      },
      { comparisonMonth: "2026-09", timeZone: "UTC" },
      now,
    );
    expect(calendarSnapshot.inputs.work_time_basis.mode).toBe("calendar");
    if (calendarSnapshot.inputs.work_time_basis.mode !== "calendar") return;
    expect(calendarSnapshot.inputs.work_time_basis.periods).toHaveLength(2);
    const favorites = Array.from({ length: 170 }, (_, index) => ({
      id: `calendar-${index}`,
      savedAt: now.toISOString(),
      snapshot: calendarSnapshot,
    }));
    const originalRaw = writeRaw({ format: LOCAL_DATA_FORMAT, revision: "near-budget", profile: null, favorites });

    expect(readLocalData().status).toBe("ready");
    const added = await addFavorite(calendarSnapshot, "near-budget", now);
    expect(added.status).toBe("invalid");
    if (added.status !== "invalid") return;
    expect(added.reason).toBe("invalid-document");
    expect(storage.getItem(LOCAL_DATA_STORAGE_KEY)).toBe(originalRaw);

    const restored = readLocalData();
    expect(restored.status).toBe("ready");
    if (restored.status === "ready") {
      expect(restored.document.favorites).toHaveLength(170);
      expect(parsePortableBackup(createPortableBackup(restored.document, null)).status).toBe("valid");
    }
  });

  it("commits under a revision check and leaves the previous record on conflict or write failure", async () => {
    const first = await commitLocalData(validContent(), null);
    expect(first.status).toBe("saved");
    if (first.status !== "saved") return;
    const firstRaw = storage.getItem(LOCAL_DATA_STORAGE_KEY);

    expect(await commitLocalData(validContent({ profile: { ...profile, income: "9000" } }), "stale-revision")).toEqual({
      status: "conflict",
      currentRevision: first.document.revision,
    });
    expect(storage.getItem(LOCAL_DATA_STORAGE_KEY)).toBe(firstRaw);

    storage.failSet = true;
    expect(await commitLocalData(validContent({ profile: { ...profile, income: "9000" } }), first.document.revision)).toEqual({
      status: "unavailable",
      reason: "write-failed",
    });
    expect(storage.getItem(LOCAL_DATA_STORAGE_KEY)).toBe(firstRaw);
  });

  it("preserves existing bytes when favorite deletion, backup restore, or clearing fails", async () => {
    const saved = await commitLocalData(validContent(), null);
    expect(saved.status).toBe("saved");
    if (saved.status !== "saved") return;
    const favorited = await addFavorite(snapshot, saved.document.revision);
    expect(favorited.status).toBe("saved");
    if (favorited.status !== "saved") return;
    const beforeFailure = storage.getItem(LOCAL_DATA_STORAGE_KEY);

    storage.failSet = true;
    expect(await deleteFavorite(favorited.document.favorites[0]!.id, favorited.document.revision)).toEqual({
      status: "unavailable",
      reason: "write-failed",
    });
    expect(await restoreLocalData({ profile: null, favorites: [] }, favorited.document.revision)).toEqual({
      status: "unavailable",
      reason: "write-failed",
    });
    expect(storage.getItem(LOCAL_DATA_STORAGE_KEY)).toBe(beforeFailure);

    storage.failSet = false;
    storage.failRemove = true;
    expect(await clearAllLocalData(readLocalData(), readDiscussions())).toEqual({ status: "unavailable", reason: "write-failed" });
    expect(storage.getItem(LOCAL_DATA_STORAGE_KEY)).toBe(beforeFailure);
  });

  it("preserves damaged bytes when explicit recovery or clearing fails", async () => {
    const damagedRaw = writeRaw({ format: "zhiguan-local-backup@99", data: "keep on failed recovery" });

    storage.failSet = true;
    expect(await restoreInvalidLocalData(validContent(), damagedRaw)).toEqual({ status: "unavailable", reason: "write-failed" });
    expect(storage.getItem(LOCAL_DATA_STORAGE_KEY)).toBe(damagedRaw);

    storage.failSet = false;
    storage.failRemove = true;
    expect(await clearAllLocalData(readLocalData(), readDiscussions())).toEqual({ status: "unavailable", reason: "write-failed" });
    expect(storage.getItem(LOCAL_DATA_STORAGE_KEY)).toBe(damagedRaw);
  });

  it("refuses writes when Web Locks are unavailable", async () => {
    vi.stubGlobal("navigator", {});
    expect(await commitLocalData(validContent(), null)).toEqual({ status: "unavailable", reason: "locks-unavailable" });
    expect(storage.getItem(LOCAL_DATA_STORAGE_KEY)).toBeNull();
  });

  it("keeps favorites immutable when profile data changes and deletes only the selected favorite", async () => {
    const first = await commitLocalData(validContent(), null);
    expect(first.status).toBe("saved");
    if (first.status !== "saved") return;
    const added = await addFavorite(snapshot, first.document.revision, new Date("2026-09-22T10:01:00.000Z"));
    expect(added.status).toBe("saved");
    if (added.status !== "saved") return;

    const update = await commitLocalData(
      { profile: { ...profile, income: "9000" }, favorites: added.document.favorites },
      added.document.revision,
    );
    expect(update.status).toBe("saved");
    if (update.status !== "saved") return;
    expect(update.document.profile?.income).toBe("9000");
    expect(update.document.favorites[0]?.snapshot.inputs.income).toBe("8000");

    const removed = await deleteFavorite(update.document.favorites[0]!.id, update.document.revision);
    expect(removed.status).toBe("saved");
    if (removed.status === "saved") {
      expect(removed.document.profile?.income).toBe("9000");
      expect(removed.document.favorites).toEqual([]);
      expect(await deleteFavorite("missing", removed.document.revision)).toEqual({ status: "not-found" });
    }
  });

  it("allows favorites containing invalid input when calculation results honestly remain insufficient", async () => {
    const incomplete: DecisionInput = {
      ...input,
      income: "bad-income",
      purchaseAmount: "",
      evidence: { ...input.evidence, income: "", purchaseAmount: "" },
    };
    const insufficient = createPurchaseSnapshot(
      incomplete,
      calculateDecision(incomplete),
      { code: "", rationale: "", reviewCondition: "" },
      {
        comparisonMonth: "2026-09",
        timeZone: "Asia/Shanghai",
      },
    );
    expect(insufficient.results[0]?.availability).toBe("insufficient-data");
    const result = await addFavorite(insufficient, null);
    expect(result.status).toBe("saved");
    if (result.status === "saved") {
      expect(result.document.favorites[0]?.snapshot.inputs.income).toBe("bad-income");
      expect(parsePortableBackup(createPortableBackup(result.document, null)).status).toBe("valid");
    }
  });

  it("rejects a backup whose available result depends on an invalid purchase amount", () => {
    const malformedSnapshot = { ...snapshot, inputs: { ...snapshot.inputs, purchase_amount: "bad-money" } };
    const backup = {
      format: LOCAL_DATA_FORMAT,
      revision: "r1",
      profile: null,
      favorites: [{ id: "favorite", savedAt: "2026-09-22T10:00:00.000Z", snapshot: malformedSnapshot }],
    };
    expect(parsePortableBackup(JSON.stringify(backup))).toEqual({ status: "invalid", reason: "malformed" });
  });

  it("round-trips the versioned backup and rejects bad versions or extra fields", async () => {
    const first = await commitLocalData(validContent(), null);
    expect(first.status).toBe("saved");
    if (first.status !== "saved") return;
    const added = await addFavorite(snapshot, first.document.revision);
    expect(added.status).toBe("saved");
    if (added.status !== "saved") return;

    const backup = JSON.stringify({ ...added.document, exported_at: "2026-09-22T10:05:00.000Z" });
    const parsed = parsePortableBackup(backup);
    expect(parsed.status).toBe("valid");
    if (parsed.status === "valid") {
      expect(parsed.document.profile).toEqual(profile);
      expect(parsed.document.favorites).toEqual(added.document.favorites);
    }
    expect(parsePortableBackup(JSON.stringify({ format: "zhiguan-purchase-decision@1" }))).toEqual({
      status: "invalid",
      reason: "unsupported-version",
    });
    expect(parsePortableBackup(JSON.stringify({ format: "zhiguan-local-backup@99" }))).toEqual({
      status: "invalid",
      reason: "unsupported-version",
    });
    expect(parsePortableBackup("{")).toEqual({ status: "invalid", reason: "malformed" });

    const withUnknownField = JSON.parse(backup) as Record<string, unknown>;
    withUnknownField.transcript = "must not enter local data";
    expect(parsePortableBackup(JSON.stringify(withUnknownField))).toEqual({ status: "invalid", reason: "malformed" });

    const restored = await restoreLocalData(parsed.status === "valid" ? parsed.document : validContent(), added.document.revision);
    expect(restored.status).toBe("saved");
    if (restored.status === "saved") expect(restored.document.favorites).toEqual(added.document.favorites);
  });

  it("requires the exact damaged raw value before explicit restore or clear", async () => {
    const damagedRaw = writeRaw({ format: "zhiguan-local-backup@99", data: "keep until confirmed" });
    expect(readLocalData().status).toBe("invalid");
    expect(await commitLocalData(validContent(), null)).toMatchObject({ status: "invalid", reason: "unsupported-version" });

    const restored = await restoreInvalidLocalData(validContent(), damagedRaw);
    expect(restored.status).toBe("saved");
    if (restored.status !== "saved") return;

    const nextDamagedRaw = writeRaw({ format: "unknown-version" });
    const staleRestore = await restoreInvalidLocalData(validContent(), "different-raw");
    expect(staleRestore.status).toBe("conflict");
    expect(storage.getItem(LOCAL_DATA_STORAGE_KEY)).toBe(nextDamagedRaw);

    expect(await clearAllLocalData(readLocalData(), readDiscussions())).toEqual({ status: "cleared" });
    expect(readLocalData().status).toBe("empty");
  });

  it("clears valid data only when its current revision still matches", async () => {
    const beforeSave = readLocalData();
    const saved = await commitLocalData(validContent(), null);
    expect(saved.status).toBe("saved");
    if (saved.status !== "saved") return;
    expect(await clearAllLocalData(beforeSave, readDiscussions())).toEqual({
      status: "conflict",
      currentRevision: saved.document.revision,
    });
    expect(readLocalData().status).toBe("ready");
    expect(await clearAllLocalData(readLocalData(), readDiscussions())).toEqual({ status: "cleared" });
    expect(readLocalData().status).toBe("empty");
  });

  it("does not silently accept unknown stored document keys", () => {
    const raw = writeRaw({ format: LOCAL_DATA_FORMAT, revision: "r1", profile: null, favorites: [], conversation: "private" });
    expect(readLocalData()).toEqual({ status: "invalid", document: null, raw, reason: "malformed" });
  });
});

describe("整库恢复与清空", () => {
  beforeEach(resetEnvironment);
  afterEach(() => vi.unstubAllGlobals());

  const discussions = { format: DISCUSSIONS_FORMAT, revision: "讨论基线", personas: [], records: [] };
  const document = { format: LOCAL_DATA_FORMAT, revision: "备份基线", profile, favorites: [] };
  const backup = { status: "valid", kind: "v2", document, discussions } as const;

  it("在两把原有锁内同步恢复且按文档重建版本，清空可用损坏原文作基线", async () => {
    const held: string[] = [];
    vi.stubGlobal("navigator", {
      locks: {
        request: async (name: string, _options: unknown, run: () => Promise<unknown>) => {
          held.push(name);
          try {
            return await run();
          } finally {
            held.pop();
          }
        },
      },
    });
    const setItem = storage.setItem.bind(storage);
    vi.spyOn(storage, "setItem").mockImplementation((key, value) => {
      expect(held).toEqual(["zhiguan-local-data", "zhiguan-discussions"]);
      setItem(key, value);
    });
    expect((await restorePortableBackup(backup, readLocalData(), readDiscussions())).status).toBe("saved");
    const discussion = readDiscussions();
    expect(discussion.status).toBe("ready");
    if (discussion.status === "ready") expect(discussion.document.revision).not.toBe(discussions.revision);
    const income = readLocalData();
    expect(income.status).toBe("ready");
    if (income.status === "ready") expect(income.document.revision).not.toBe(document.revision);
    setItem(DISCUSSIONS_STORAGE_KEY, "损坏的原文");
    expect(await clearAllLocalData(income, readDiscussions())).toEqual({ status: "cleared" });
    expect(storage.length).toBe(0);
  });

  it("等待期间任一记录变更会阻止恢复或清空，不能覆盖后来写入的资料", async () => {
    const expected = readDiscussions();
    storage.setItem(DISCUSSIONS_STORAGE_KEY, JSON.stringify(discussions));
    const income = readLocalData();
    expect(await restorePortableBackup(backup, income, expected)).toEqual({ status: "conflict", currentRevision: discussions.revision });
    expect(await clearAllLocalData(income, expected)).toEqual({ status: "conflict", currentRevision: discussions.revision });
    expect(storage.getItem(LOCAL_DATA_STORAGE_KEY)).toBeNull();
    expect(storage.getItem(DISCUSSIONS_STORAGE_KEY)).toBe(JSON.stringify(discussions));
  });

  it("第二键写入失败将第一键逐字节还原，包括文件原有的空白", async () => {
    const previous = JSON.stringify(discussions, null, 2);
    storage.setItem(DISCUSSIONS_STORAGE_KEY, previous);
    const setItem = storage.setItem.bind(storage);
    const writes: string[] = [];
    vi.spyOn(storage, "setItem").mockImplementation((key, value) => {
      writes.push(key);
      if (key === LOCAL_DATA_STORAGE_KEY) throw new Error("合成配额失败");
      setItem(key, value);
    });
    expect(await restorePortableBackup(backup, readLocalData(), readDiscussions())).toEqual({
      status: "unavailable",
      reason: "write-failed",
    });
    expect(writes).toEqual([DISCUSSIONS_STORAGE_KEY, LOCAL_DATA_STORAGE_KEY, DISCUSSIONS_STORAGE_KEY]);
    expect(storage.getItem(DISCUSSIONS_STORAGE_KEY)).toBe(previous);
    expect(storage.getItem(LOCAL_DATA_STORAGE_KEY)).toBeNull();
  });

  it("最后一份资料删除失败时恢复已删除文档，若连撤回也失败则明确报告", async () => {
    const incomeRaw = JSON.stringify(document, null, 2);
    storage.setItem(LOCAL_DATA_STORAGE_KEY, incomeRaw);
    storage.setItem(DISCUSSIONS_STORAGE_KEY, JSON.stringify(discussions));
    const expectedIncome = readLocalData();
    const expectedDiscussions = readDiscussions();
    const removeItem = storage.removeItem.bind(storage);
    vi.spyOn(storage, "removeItem").mockImplementation((key) => {
      if (key === DISCUSSIONS_STORAGE_KEY) throw new Error("合成删除失败");
      removeItem(key);
    });
    expect(await clearAllLocalData(expectedIncome, expectedDiscussions)).toEqual({ status: "unavailable", reason: "write-failed" });
    expect(storage.getItem(LOCAL_DATA_STORAGE_KEY)).toBe(incomeRaw);
    storage.failSet = true;
    expect(await clearAllLocalData(expectedIncome, expectedDiscussions)).toEqual({ status: "rollback-failed" });
    expect(storage.getItem(DISCUSSIONS_STORAGE_KEY)).toBe(JSON.stringify(discussions));
  });

  it("旧备份恢复不读取或锁定讨论，即使讨论已损坏", async () => {
    storage.setItem(DISCUSSIONS_STORAGE_KEY, "损坏的讨论原文");
    const getItem = vi.spyOn(storage, "getItem");
    const locks = vi.spyOn(navigator.locks, "request");
    expect((await restorePortableBackup({ ...backup, kind: "v1" }, readLocalData())).status).toBe("saved");
    expect(getItem.mock.calls.every(([key]) => key === LOCAL_DATA_STORAGE_KEY)).toBe(true);
    expect(locks.mock.calls.every(([name]) => name === "zhiguan-local-data")).toBe(true);
    expect(storage.getItem(DISCUSSIONS_STORAGE_KEY)).toBe("损坏的讨论原文");
  });
});

describe("导出当前存储的整库快照", () => {
  beforeEach(resetEnvironment);
  afterEach(() => vi.unstubAllGlobals());

  it("仅有讨论且不支持 Web Locks 时仍能导出，收入文档只出现在下载中", async () => {
    const discussions = { format: DISCUSSIONS_FORMAT, revision: "讨论", personas: [], records: [] };
    storage.setItem(DISCUSSIONS_STORAGE_KEY, JSON.stringify(discussions));
    vi.stubGlobal("navigator", {});
    const exported = await readPortableBackup();
    expect(exported.status).toBe("ready");
    if (exported.status === "ready") {
      expect(parsePortableBackup(exported.raw)).toMatchObject({
        status: "valid",
        kind: "v2",
        document: { profile: null, favorites: [] },
        discussions,
      });
    }
    expect(storage.getItem(LOCAL_DATA_STORAGE_KEY)).toBeNull();
  });

  it("读取空、损坏或不可用时返回对应结果，避免导出残缺备份", async () => {
    expect(await readPortableBackup()).toEqual({ status: "empty" });
    storage.setItem(DISCUSSIONS_STORAGE_KEY, "损坏的讨论");
    expect(await readPortableBackup()).toEqual({ status: "invalid" });
    storage.failGet = true;
    expect(await readPortableBackup()).toEqual({ status: "unavailable" });
  });

  it("浏览器支持锁但获取失败时，不降级为可能混合两个版本的快照", async () => {
    vi.stubGlobal("navigator", {
      locks: {
        request: async () => {
          throw new Error("测试用锁失败");
        },
      },
    });
    const read = vi.spyOn(storage, "getItem");
    expect(await readPortableBackup()).toEqual({ status: "unavailable", reason: "locks-unavailable" });
    expect(read).not.toHaveBeenCalled();
  });

  it("在两个独占锁内读取收入与讨论的同一快照", async () => {
    const held: string[] = [];
    vi.stubGlobal("navigator", {
      locks: {
        request: async (name: string, _options: unknown, run: () => Promise<unknown>) => {
          held.push(name);
          try {
            return await run();
          } finally {
            held.pop();
          }
        },
      },
    });
    const getItem = storage.getItem.bind(storage);
    vi.spyOn(storage, "getItem").mockImplementation((key) => {
      expect(held).toEqual(["zhiguan-local-data", "zhiguan-discussions"]);
      return getItem(key);
    });
    expect(await readPortableBackup()).toEqual({ status: "empty" });
  });
});
