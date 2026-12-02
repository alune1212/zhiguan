import { useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, FormEvent } from "react";
import { Settings2 } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";

import { App as PurchaseWorkbench } from "./App";
import { IncomeDashboard } from "./IncomeDashboard";
import { currencyDisplay, dateTimeDisplay } from "./income-format";
import { useIncomeClock } from "./use-income-clock";
import { IncomeProfileForm } from "./IncomeProfileForm";
import { DiscussionPage } from "./DiscussionPage";
import { downloadJson } from "./download";
import {
  calculateIncome,
  calculateIncomeForMonth,
  defaultProfile,
  validateProfile,
  type IncomeCalculation,
  type IncomeProfile,
  type IncomeProfileIssue,
} from "../domain/income";
import {
  addFavorite,
  clearInvalidLocalData,
  clearLocalData,
  commitLocalData,
  deleteFavorite,
  LOCAL_DATA_STORAGE_KEY,
  readLocalData,
  restoreInvalidLocalData,
  restoreLocalData,
  type FavoriteSnapshot,
  type LocalDataContent,
  type LocalDataDocument,
  type LocalDataReadResult,
} from "../domain/local-data";
import { parseAmount, type DecisionInput } from "../domain/calculation";
import { clearDiscussions, clearInvalidDiscussions, readDiscussions, replaceDiscussions } from "../domain/discussion-store";
import { createPortableBackup, parsePortableBackupFile } from "../domain/portable-backup";
import { DECISION_OPTIONS } from "../domain/purchase-decision";
import { decisionInputFromSnapshot, type PurchaseSnapshotV2 } from "../domain/purchase-snapshot";

type Screen = "setup" | "discussion" | "dashboard" | "purchase" | "favorites";

type PendingConfirmation = {
  kind: "save" | "restore" | "clear" | "delete" | "reload";
  draft: IncomeProfile;
  raw: string | null;
  revision: string | null;
  run: () => void | Promise<void>;
};

const CONFIRM_COPY: Record<PendingConfirmation["kind"], { title: string; description: string; action: string }> = {
  save: { title: "保存并重算收入？", description: "今日和本月估算将按新资料重新计算；已收藏的结果保持原样。", action: "保存并重算" },
  restore: { title: "用备份替换本地资料？", description: "新版备份会替换收入资料、收藏和已保存的讨论。旧版备份只替换收入资料和收藏，不删除已保存的讨论。文件只作为数据读取，不会执行。", action: "导入并替换" },
  clear: { title: "清空本地资料？", description: "此浏览器中保存的基础资料、全部收藏、已保存的讨论和本页临时输入将被清空；已下载的备份文件不受影响。", action: "清空资料" },
  delete: { title: "删除这条收藏？", description: "仅删除这条收藏，基础资料和其他收藏不会改变。", action: "删除收藏" },
  reload: { title: "重新载入最新资料？", description: "当前未保存的编辑将被放弃，改为浏览器中最新保存的内容。", action: "放弃编辑并载入" },
};

const EMPTY_STORAGE: LocalDataReadResult = { status: "empty", document: null, raw: null };

export function isSuccessfulLocalDataRead(result: LocalDataReadResult): boolean {
  return result.status === "ready" || result.status === "empty";
}

function snapshotCurrencyDisplay(raw: string): string {
  const parsed = parseAmount(raw);
  if (!parsed.ok) return "资料不足";
  const yuan = parsed.value.cents / 100n;
  const fen = (parsed.value.cents % 100n).toString().padStart(2, "0");
  return currencyDisplay(`${yuan}.${fen}`);
}

function newPurchaseInput(profile: IncomeProfile, calculation: IncomeCalculation | null): DecisionInput {
  return {
    income: profile.income,
    workHours: "",
    workTime: calculation?.workTimeInput ?? { mode: "unselected" },
    fixedExpenses: "",
    purchaseAmount: "",
    taxBasis: "after-tax",
    fixedCostCoverage: "",
    purchaseIncluded: "",
    valueExpectation: "",
    evidence: {
      income: profile.income ? "user-confirmed" : "",
      workHours: "estimated",
      fixedExpenses: "user-confirmed",
      purchaseAmount: "user-confirmed",
    },
  };
}

export function favoriteRecalculationInput(
  snapshot: PurchaseSnapshotV2,
  profile: IncomeProfile | null,
  calculation: IncomeCalculation | null,
): DecisionInput | null {
  if (!profile) return null;
  const savedInput = decisionInputFromSnapshot(snapshot);
  const savedWorkTime = savedInput.workTime;
  const incompleteCustom = savedWorkTime.mode === "custom" && (!savedWorkTime.daysPerWeek || !savedWorkTime.hoursPerDay);
  const workTime = savedWorkTime.mode === "calendar"
    ? calculation?.workTimeInput ?? { mode: "unselected" as const }
    : incompleteCustom ? { mode: "unselected" as const } : savedWorkTime;
  const income = profile.income;
  return {
    ...savedInput,
    income,
    taxBasis: savedInput.taxBasis || "after-tax",
    workHours: workTime.mode === "monthly" ? savedInput.workHours : "",
    workTime,
    evidence: {
      ...savedInput.evidence,
      income: income ? "user-confirmed" : "",
      workHours: workTime.mode === "monthly" ? savedInput.evidence.workHours : workTime.mode === "unselected" ? "" : "estimated",
    },
  };
}

export function FavoriteCard({
  favorite,
  onRecalculate,
  onDelete,
  disabled,
}: {
  readonly favorite: FavoriteSnapshot;
  readonly onRecalculate: (snapshot: PurchaseSnapshotV2) => void;
  readonly onDelete: (favorite: FavoriteSnapshot) => void;
  readonly disabled: boolean;
}) {
  const { snapshot } = favorite;
  const workTimeResult = snapshot.results.find((result) => result.id === "work-time-equivalent");
  return (
    <article className="income-favorite-card">
      <div className="section-heading">
        <div>
          <p className="eyebrow">{snapshot.comparison_month} · 收藏于 {dateTimeDisplay(favorite.savedAt, snapshot.time_zone)}</p>
          <h2>{snapshot.inputs.value_expectation || "一笔购买"}</h2>
        </div>
        <Badge variant="secondary" className="income-decision-label">{DECISION_OPTIONS.find((option) => option.code === snapshot.decision.code)?.label ?? "尚未决定"}</Badge>
      </div>
      <p className="income-favorite-result"><span>当时工作时间等价</span><strong>{workTimeResult?.display ?? "资料不足"}</strong></p>
      <p>当时金额 {snapshotCurrencyDisplay(snapshot.inputs.purchase_amount)} · 这是收藏时的结果，不会自动重算。</p>
      <details className="income-snapshot-details">
        <summary>查看当时的结果与依据</summary>
        <dl className="income-snapshot-results">
          {snapshot.results.map((result) => (
            <div key={result.id}>
              <dt>{result.label}</dt>
              <dd>{result.display ?? "资料不足；当时缺少这项计算所需的条件。"}</dd>
            </div>
          ))}
        </dl>
        <p>当时收入 {snapshotCurrencyDisplay(snapshot.inputs.income)}；比较月份 {snapshot.comparison_month}；时区 {snapshot.time_zone}。</p>
        <p>{snapshot.inputs.work_time_basis.mode === "calendar" ? "按当月日历作息估算" : "使用当时选择的工作时间口径"}；规则版本 {snapshot.ruleset_version}。</p>
        <p>当时的决定依据：{snapshot.decision.rationale || "未填写"}</p>
        <div className="income-form-actions">
          <Button variant="secondary" type="button" disabled={disabled} onClick={() => onRecalculate(snapshot)}>用当前资料重新试算</Button>
          <Button variant="destructive" type="button" disabled={disabled} onClick={() => onDelete(favorite)}>删除收藏</Button>
        </div>
      </details>
    </article>
  );
}

export function IncomeApp() {
  const [stored, setStored] = useState<LocalDataReadResult>(EMPTY_STORAGE);
  const savedProfile = stored.document?.profile ?? null;
  const [temporaryProfile, setTemporaryProfile] = useState<IncomeProfile | null>(null);
  const profile = savedProfile ?? temporaryProfile;
  const [draft, setDraft] = useState<IncomeProfile>(() => defaultProfile());
  const [loaded, setLoaded] = useState(false);
  const [view, setView] = useState<Screen>("setup");
  const clock = useIncomeClock();
  const { now } = clock;
  const [notice, setNotice] = useState<string | null>(null);
  const [formIssues, setFormIssues] = useState<readonly IncomeProfileIssue[]>([]);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<PendingConfirmation | null>(null);
  const [settingsDrafting, setSettingsDrafting] = useState(false);
  const [basisOpen, setBasisOpen] = useState(false);
  const [purchaseInput, setPurchaseInput] = useState<DecisionInput | undefined>();
  const [purchaseKey, setPurchaseKey] = useState(0);
  const lastRawRef = useRef<string | null>(null);
  const operationGenerationRef = useRef(0);
  const mountedRef = useRef(false);
  const confirmationOriginRef = useRef<HTMLElement | null>(null);
  const previousViewRef = useRef<Screen | null>(null);
  const settingsRef = useRef<HTMLDetailsElement>(null);
  const settingsHeadingRef = useRef<HTMLElement>(null);
  useEffect(() => {
    mountedRef.current = true;
    applyReadResult(readLocalData());
    setLoaded(true);

    const onStorage = (event: StorageEvent) => {
      if (event.key !== LOCAL_DATA_STORAGE_KEY || event.newValue === lastRawRef.current) return;
      setConflict(true);
      setNotice("另一个页面保存了更新。当前内容仍保留；请重新载入后再保存，避免覆盖新资料。");
    };
    window.addEventListener("storage", onStorage);
    return () => {
      mountedRef.current = false;
      operationGenerationRef.current += 1;
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  useEffect(() => {
    if (!loaded) return;
    if (previousViewRef.current === null) {
      previousViewRef.current = view;
      return;
    }
    if (previousViewRef.current === view) return;
    previousViewRef.current = view;
    const headingId = view === "purchase" ? "page-title"
      : view === "discussion" ? "discussion-heading"
        : view === "dashboard" ? "income-today-heading"
          : view === "favorites" ? "favorites-heading" : "setup-heading";
    document.getElementById(headingId)?.focus();
  }, [loaded, view]);

  const calculation = useMemo(() => profile ? calculateIncome(profile, now) : null, [profile, now]);
  const favorites = stored.status === "ready" ? stored.document.favorites : [];
  const sortedFavorites = useMemo(
    () => favorites.slice().sort((left, right) => right.savedAt.localeCompare(left.savedAt)),
    [favorites],
  );
  const expectedRevision = stored.status === "ready" ? stored.document.revision : null;

  const requestConfirmation = (kind: PendingConfirmation["kind"], run: PendingConfirmation["run"]) => {
    if (busy) return;
    confirmationOriginRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setPending({ kind, run, draft, raw: stored.raw, revision: expectedRevision });
  };

  const confirmPending = () => {
    if (!pending) return;
    setPending(null);
    if (!mountedRef.current || busy || pending.draft !== draft || pending.revision !== expectedRevision) {
      setNotice("确认期间资料已变化，操作已取消；当前编辑仍保留。请重新检查后再试。");
      return;
    }
    if (pending.kind !== "reload" && (conflict || pending.raw !== readLocalData().raw)) {
      setConflict(true);
      setNotice("另一个页面保存了更新，操作已取消；当前编辑仍保留。请重新载入后再试。");
      return;
    }
    void pending.run();
  };

  const rememberWrite = (document: LocalDataDocument, raw: string) => {
    lastRawRef.current = raw;
    setStored({ status: "ready", document, raw });
    setConflict(false);
  };

  function applyReadResult(next: LocalDataReadResult, withProfile: "discussion" | "dashboard" = "discussion") {
    const nextProfile = next.document?.profile;
    lastRawRef.current = next.raw;
    setStored(next);
    setTemporaryProfile(null);
    setDraft(nextProfile ?? defaultProfile());
    setView(nextProfile ? withProfile : "setup");
    setFormIssues([]);
    setConflict(false);
    setSettingsDrafting(false);
  }

  const updateDraft = (next: IncomeProfile) => {
    setDraft(next);
    setFormIssues([]);
  };

  const commitProfile = async (value: IncomeProfile) => {
    const openingDiscussion = profile === null;
    setBusy(true);
    const operation = ++operationGenerationRef.current;
    const content: LocalDataContent = {
      profile: value,
      favorites: stored.status === "ready" ? stored.document.favorites : [],
    };
    const handleUnavailable = () => {
      if (profile === null) {
        setTemporaryProfile(value);
        setDraft(value);
        setView("discussion");
        setSettingsDrafting(false);
        setNotice("未保存，本次可以临时使用。浏览器里原有的资料没有被替换。");
      } else {
        setNotice("修改没有保存；看板仍使用原来已保存的资料。当前编辑仍保留，可检查存储后重试。");
      }
    };
    try {
      const result = await commitLocalData(content, expectedRevision);
      if (!mountedRef.current || operation !== operationGenerationRef.current) return;
      if (result.status === "saved") {
        applyReadResult({ status: "ready", document: result.document, raw: result.raw }, openingDiscussion ? "discussion" : "dashboard");
        setNotice("资料已保存在此浏览器。今日和本月估算已按新资料重算。");
      } else if (result.status === "unavailable") {
        handleUnavailable();
      } else if (result.status === "conflict") {
        setConflict(true);
        setNotice("另一个页面已经保存了更新。当前编辑仍保留，请重新载入后再保存。");
      } else {
        setNotice("资料未保存，原有内容保持不变。请导入备份或修正资料后重试。");
      }
    } catch {
      if (mountedRef.current && operation === operationGenerationRef.current) handleUnavailable();
    } finally {
      if (mountedRef.current && operation === operationGenerationRef.current) setBusy(false);
    }
  };

  const saveProfile = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const validation = validateProfile({ ...draft, updatedAt: new Date().toISOString() });
    if (!validation.ok) {
      setFormIssues(validation.issues);
      return;
    }
    if (conflict) {
      setNotice("资料已在另一个页面更新。先重新载入，再保存修改。");
      return;
    }
    if (stored.status === "invalid") {
      setNotice("浏览器中的资料损坏或版本不支持；原内容仍保留。请导入有效备份后再保存。");
      return;
    }
    const hasExistingData = profile !== null || stored.status === "ready";
    if (hasExistingData) requestConfirmation("save", () => commitProfile(validation.value));
    else void commitProfile(validation.value);
  };

  const startPurchase = (initialInput?: DecisionInput) => {
    if (!profile) {
      setNotice("当前还没有可用的基础资料，请先回到设置页填写收入与作息。");
      return;
    }
    setPurchaseInput(initialInput ?? newPurchaseInput(profile, calculation));
    setPurchaseKey((current) => current + 1);
    setView("purchase");
  };

  const saveFavorite = async (snapshot: PurchaseSnapshotV2) => {
    if (conflict) throw new Error("local-data-conflict");
    const operation = ++operationGenerationRef.current;
    setBusy(true);
    try {
    const result = await addFavorite(snapshot, expectedRevision);
    if (!mountedRef.current || operation !== operationGenerationRef.current) throw new Error("stale-favorite-save");
    if (result.status !== "saved") {
      if (result.status === "conflict") {
        setConflict(true);
        setNotice("另一个页面保存了更新，收藏尚未保存；请重新载入后再试。当前内容仍保留。");
      } else {
        setNotice("收藏未保存，原有资料保持不变。请检查浏览器存储后重试。");
      }
      throw new Error("favorite-save-failed");
    }
    rememberWrite(result.document, result.raw);
    setNotice(savedProfile ? "购买结果已收藏。" : "购买结果已收藏；基础资料仍未保存。当前资料只在本页面临时使用。");
    } finally {
      if (mountedRef.current && operation === operationGenerationRef.current) setBusy(false);
    }
  };

  const deleteFavoriteNow = async (favorite: FavoriteSnapshot) => {
    setBusy(true);
    const operation = ++operationGenerationRef.current;
    try {
      const result = await deleteFavorite(favorite.id, expectedRevision);
      if (!mountedRef.current || operation !== operationGenerationRef.current) return;
      if (result.status === "saved") {
        rememberWrite(result.document, result.raw);
        setNotice("收藏已删除。");
      } else if (result.status === "conflict") {
        setConflict(true);
        setNotice("另一个页面保存了更新，未删除收藏。请重新载入后再试。");
      } else {
        setNotice("未能删除收藏，原有资料保持不变。");
      }
    } catch {
      if (mountedRef.current && operation === operationGenerationRef.current) setNotice("未能删除收藏，原有资料保持不变。");
    } finally {
      if (mountedRef.current && operation === operationGenerationRef.current) setBusy(false);
    }
  };

  const removeFavorite = (favorite: FavoriteSnapshot) => {
    if (conflict) return;
    requestConfirmation("delete", () => deleteFavoriteNow(favorite));
  };

  const clearAllNow = async () => {
    setBusy(true);
    const operation = ++operationGenerationRef.current;
    try {
      const result = stored.status === "invalid"
        ? await clearInvalidLocalData(stored.raw)
        : await clearLocalData(expectedRevision);
      if (!mountedRef.current || operation !== operationGenerationRef.current) return;
      if (result.status === "cleared") {
        const discussions = readDiscussions();
        const discussionResult = discussions.status === "invalid"
          ? await clearInvalidDiscussions(discussions.raw)
          : discussions.status === "ready"
            ? await clearDiscussions(discussions.document.revision)
            : { status: "cleared" as const };
        const fresh = readLocalData();
        applyReadResult(fresh);
        setPurchaseInput(undefined);
        setPurchaseKey((current) => current + 1);
        const discussionsCleared = discussions.status === "empty" || discussionResult.status === "cleared";
        setNotice(discussions.status === "unavailable"
          ? "收入资料和收藏已清空。讨论记录暂时读不出来，没有确认是否删除。"
          : discussionsCleared
            ? "本地资料、收藏和已保存的讨论已清空。已下载的文件仍由你自行管理。"
            : "收入资料和收藏已清空，讨论记录没有删掉。请再试一次。");
      } else if (result.status === "conflict") {
        setConflict(true);
        setNotice("另一个页面保存了更新，资料没有清空。请重新载入后再试。");
      } else {
        setNotice("资料没有清空；原有内容仍保留。请先导出备份或检查浏览器存储。");
      }
    } catch {
      if (mountedRef.current && operation === operationGenerationRef.current) setNotice("资料没有清空；原有内容仍保留。请检查浏览器存储后重试。");
    } finally {
      if (mountedRef.current && operation === operationGenerationRef.current) setBusy(false);
    }
  };

  const clearAll = () => {
    if (conflict) {
      setNotice("另一个页面保存了更新。先重新载入，再清空资料。");
      return;
    }
    requestConfirmation("clear", clearAllNow);
  };

  const importBackup = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    setBusy(true);
    const operation = ++operationGenerationRef.current;
    try {
      const parsed = await parsePortableBackupFile(file);
      if (!mountedRef.current || operation !== operationGenerationRef.current) return;
      if (parsed.status === "invalid") {
        setNotice(parsed.reason === "unsupported-version"
          ? "这个备份版本暂不支持，原有资料没有变化。"
          : "文件不是有效的值观本地备份，原有资料没有变化。");
        return;
      }
      if (conflict) {
        setNotice("另一个页面保存了更新。先重新载入，再导入备份。");
        return;
      }
      const content: LocalDataContent = {
        profile: parsed.document.profile,
        favorites: parsed.document.favorites,
      };
      requestConfirmation("restore", async () => {
        setBusy(true);
        const restoreOperation = ++operationGenerationRef.current;
        try {
          const result = stored.status === "invalid"
            ? await restoreInvalidLocalData(content, stored.raw)
            : await restoreLocalData(content, expectedRevision);
          if (!mountedRef.current || restoreOperation !== operationGenerationRef.current) return;
          if (result.status === "saved") {
            applyReadResult({ status: "ready", document: result.document, raw: result.raw });
            setPurchaseInput(undefined);
            setPurchaseKey((current) => current + 1);
            if (parsed.kind === "v1") {
              setNotice("旧备份已恢复收入资料和收藏。已保存的讨论还留在此浏览器。");
            } else {
              const currentDiscussions = readDiscussions();
              const replaced = currentDiscussions.status === "invalid"
                ? { status: "invalid" as const }
                : await replaceDiscussions(parsed.discussions, currentDiscussions.status === "ready" ? currentDiscussions.document.revision : null);
              setNotice(replaced.status === "saved" || replaced.status === "cleared"
                ? "备份已恢复。新版备份里的讨论记录也已按文件替换。"
                : "收入资料已恢复，讨论记录没有替换。");
            }
          } else if (result.status === "conflict") {
            setConflict(true);
            setNotice("另一个页面保存了更新，备份没有导入。请重新载入后再试。");
          } else {
            setNotice("备份没有导入；原有资料保持不变。");
          }
        } catch {
          if (mountedRef.current && restoreOperation === operationGenerationRef.current) setNotice("无法恢复这个文件；原有资料保持不变。");
        } finally {
          if (mountedRef.current && restoreOperation === operationGenerationRef.current) setBusy(false);
        }
      });
    } catch {
      if (mountedRef.current && operation === operationGenerationRef.current) setNotice("无法读取或恢复这个文件；原有资料保持不变。");
    } finally {
      input.value = "";
      if (mountedRef.current && operation === operationGenerationRef.current) setBusy(false);
    }
  };

  const reloadChangedData = () => {
    requestConfirmation("reload", () => {
      const latest = readLocalData();
      if (!isSuccessfulLocalDataRead(latest)) {
        setConflict(true);
        setNotice(latest.status === "unavailable"
          ? "无法读取浏览器中的最新资料；当前编辑仍保留，请检查存储后重试。"
          : "浏览器中的最新资料损坏或版本不支持；当前编辑仍保留，请导入有效备份后重试。");
        return;
      }
      applyReadResult(latest);
      setNotice("已重新载入浏览器中的最新资料。");
    });
  };

  const exportBackup = () => {
    if (stored.status !== "ready") {
      setNotice("当前没有可导出的已保存资料。临时使用内容尚未写入浏览器。");
      return;
    }
    const discussions = readDiscussions();
    if (discussions.status === "invalid" || discussions.status === "unavailable") {
      setNotice("讨论记录读不出来，这次没有导出，避免做成一份缺记录的备份。");
      return;
    }
    try {
      downloadJson(createPortableBackup(stored.document, discussions.status === "ready" ? discussions.document : null), "zhiguan-local-backup-v2.json");
      setNotice("已生成备份下载；是否保存到磁盘由浏览器决定。");
    } catch {
      setNotice("无法生成备份文件；浏览器中的资料没有变化。");
    }
  };

  const openFavorite = (snapshot: PurchaseSnapshotV2) => {
    const input = favoriteRecalculationInput(snapshot, profile, calculation);
    if (!input) {
      setNotice("请先完成基础资料设置，再重新试算这笔收藏。");
      setView("setup");
      return;
    }
    startPurchase(input);
  };

  const adoptMonth = (month: string, input: DecisionInput) => {
    if (!profile) return;
    const inputWorkTime = input.workTime ?? { mode: "unselected" as const };
    if (inputWorkTime.mode !== "calendar") {
      setPurchaseInput(input);
    } else {
      const next = calculateIncomeForMonth(profile, month);
      setPurchaseInput(next.workTimeInput ? {
        ...input,
        workHours: "",
        workTime: next.workTimeInput,
        evidence: { ...input.evidence, workHours: "estimated" },
      } : input);
      if (!next.workTimeInput) setNotice("这个月份的作息暂时无法可靠计算，已保留当前试算内容。");
    }
    setPurchaseKey((current) => current + 1);
  };

  const openSettings = () => {
    setView("dashboard");
    window.requestAnimationFrame(() => {
      if (!settingsRef.current) return;
      settingsRef.current.open = true;
      settingsRef.current.scrollIntoView({ block: "start" });
      settingsHeadingRef.current?.focus();
    });
  };

  return (
    <>
      {view !== "purchase" ? <header className="app-shell topbar income-topbar">
        <a className="brand" href="/" onClick={(event) => { event.preventDefault(); setView(profile ? "discussion" : "setup"); }}>值观</a>
        <nav aria-label="主导航" className="income-navigation">
          {profile && view !== "discussion" ? <Button variant="ghost" type="button" onClick={() => setView("discussion")}>讨论这笔购买</Button> : null}
          {profile && view !== "dashboard" ? <Button variant="ghost" type="button" onClick={() => setView("dashboard")}>收入资料</Button> : null}
          {view !== "favorites" ? <Button variant="ghost" type="button" onClick={() => setView("favorites")}>收藏{favorites.length > 0 ? `（${favorites.length}）` : ""}</Button> : null}
          {profile && view !== "setup" ? <Button variant="ghost" type="button" onClick={openSettings}><Settings2 aria-hidden="true" />设置</Button> : null}
        </nav>
      </header> : null}

      {view === "purchase" && profile ? (
        <PurchaseWorkbench
          key={purchaseKey}
          initialInput={purchaseInput}
          comparisonMonth={calculation?.comparisonMonth ?? undefined}
          timeZone={profile.timeZone}
          onBack={() => setView("dashboard")}
          onFavorite={saveFavorite}
          onAdoptMonth={adoptMonth}
        />
      ) : (
        <main className="app-shell income-main">
          {view === "discussion" && profile ? (
            <DiscussionPage profile={profile} now={now} unsaved={!savedProfile} />
          ) : view === "setup" ? (
            <>
              <section className="intro income-intro income-setup-intro">
                <p className="eyebrow">个人价值流</p>
                <h1 id="setup-heading" tabIndex={-1}>先看见时间与收入</h1>
                <p>填一次到手月收入，就能看到按平时作息估算的今日收入变化。没有购买计划也可以直接使用。</p>
              </section>
              {stored.status === "invalid" ? (
                <Alert className="income-storage-warning" role="alert">
                  <h2>{stored.reason === "unsupported-version" ? "这份本地资料版本暂不支持" : "浏览器中的本地资料无法读取"}</h2>
                  <p>原内容仍保留，没有用默认值覆盖。可尝试导入之前下载的有效备份。</p>
                </Alert>
              ) : null}
              {stored.status === "unavailable" ? (
                <Alert className="income-storage-warning" role="status">当前浏览器存储不可用。可以临时使用，保存状态会明确显示。</Alert>
              ) : null}
              <IncomeProfileForm
                profile={draft}
                onChange={updateDraft}
                onSubmit={saveProfile}
                submitLabel={busy ? "正在保存…" : "保存并开始"}
                disabled={!loaded || busy}
                busy={busy}
                issues={formIssues}
              />
              <section className="income-data-actions">
                <h2>本地资料管理</h2>
                <p>可导出备份，或导入之前保存的值观备份。新版备份会连同讨论记录一起替换；旧版备份只替换基础资料和收藏。</p>
                <div className="income-form-actions">
                  <Button variant="secondary" type="button" onClick={exportBackup} disabled={busy || stored.status !== "ready"}>导出备份</Button>
                  <label className="secondary-button income-file-button">
                    导入备份
                    <input type="file" accept="application/json,.json" onChange={importBackup} disabled={busy} />
                  </label>
                  {stored.status === "ready" || stored.status === "invalid" || profile ? <Button variant="destructive" type="button" onClick={clearAll} disabled={busy}>清空资料</Button> : null}
                </div>
              </section>
              {favorites.length > 0 ? (
                <Button variant="secondary" className="income-open-favorites" type="button" onClick={() => setView("favorites")}>查看已收藏的购买结果（{favorites.length}）</Button>
              ) : null}
            </>
          ) : view === "favorites" ? (
            <section className="income-favorites-view">
              <div className="intro income-intro">
                <p className="eyebrow">仅保存你主动收藏的结果</p>
                <h1 id="favorites-heading" tabIndex={-1}>购买收藏</h1>
                <p>这里展示当时保存的金额、依据和决定，不会随当前资料变化而重算。</p>
              </div>
              <div className="income-form-actions">
                <Button variant="ghost" type="button" onClick={() => setView(profile ? "discussion" : "setup")}>{profile ? "返回讨论" : "返回基础设置"}</Button>
                {favorites.length > 0 ? <Button variant="secondary" type="button" onClick={() => profile ? startPurchase() : setView("setup")}>{profile ? "算一笔购买" : "先填写收入资料"}</Button> : null}
              </div>
              {favorites.length > 0 ? sortedFavorites.map((favorite) => (
                <FavoriteCard
                  key={favorite.id}
                  favorite={favorite}
                  onRecalculate={openFavorite}
                  onDelete={(value) => { void removeFavorite(value); }}
                  disabled={busy || conflict}
                />
              )) : <Empty className="income-favorites-empty"><EmptyHeader><EmptyTitle>还没有收藏</EmptyTitle><EmptyDescription>完成一笔购买计算后，可以主动保存结果，之后再回来查看。</EmptyDescription></EmptyHeader><Button type="button" onClick={() => profile ? startPurchase() : setView("setup")}>{profile ? "算一笔购买" : "先填写收入资料"}</Button></Empty>}
            </section>
          ) : view === "dashboard" && profile && calculation ? (
            <>
              {!savedProfile ? <Alert className="income-unsaved-warning" role="status">未保存，本次仅在当前页面临时使用；重新载入后可能无法恢复。</Alert> : null}
              {conflict ? <Alert className="income-storage-warning" role="alert">
                <p>{notice ?? "另一个页面已经保存了更新；当前编辑仍保留。"}</p>
                <Button variant="secondary" type="button" onClick={reloadChangedData} disabled={busy}>重新载入最新资料</Button>
              </Alert> : null}

              <IncomeDashboard
                profile={profile}
                calculation={calculation}
                clock={clock}
                basisOpen={basisOpen}
                onBasisOpenChange={setBasisOpen}
                onSettings={openSettings}
                onPurchase={() => startPurchase()}
              />
              {notice ? <p className="income-notice" role="status">{notice}</p> : null}

              <details className="income-settings" ref={settingsRef}>
                <summary ref={settingsHeadingRef}>调整收入与作息</summary>
                <p className="field-hint">保存修改前会说明重算范围；已收藏的结果保持原样。</p>
                <IncomeProfileForm
                  profile={settingsDrafting ? draft : profile}
                  onChange={(next) => { setSettingsDrafting(true); updateDraft(next); }}
                  onSubmit={saveProfile}
                  submitLabel={busy ? "正在保存…" : "保存修改并重算"}
                  disabled={busy || conflict}
                  busy={busy}
                  advancedDisclosure={false}
                  issues={formIssues}
                  onCancel={() => {
                    setDraft(profile);
                    setSettingsDrafting(false);
                    setFormIssues([]);
                    if (settingsRef.current) settingsRef.current.open = false;
                  }}
                />
                <section className="income-data-actions income-data-actions-compact">
                  <h3>备份与删除</h3>
                  <p>备份包含已保存的收入资料、收藏和讨论记录。还没完成的讨论不会写入。</p>
                  <div className="income-form-actions">
                    <Button variant="secondary" type="button" onClick={exportBackup} disabled={busy || stored.status !== "ready"}>导出备份</Button>
                    <label className="secondary-button income-file-button">
                      导入备份
                      <input type="file" accept="application/json,.json" onChange={importBackup} disabled={busy} />
                    </label>
                    <Button variant="destructive" type="button" onClick={clearAll} disabled={busy}>清空本地资料</Button>
                  </div>
                </section>
              </details>
            </>
          ) : null}

          {notice && view !== "dashboard" ? <p className="income-notice" role="status">{notice}</p> : null}
          {conflict && view !== "dashboard" ? <Alert className="income-storage-warning" role="alert">
            <p>另一个页面保存了更新；当前输入仍保留。重新载入会放弃未保存编辑。</p>
            <Button variant="secondary" type="button" onClick={reloadChangedData} disabled={busy}>重新载入最新资料</Button>
          </Alert> : null}

          {view === "favorites" ? <div className="income-backup-footer">
            <Button variant="secondary" type="button" onClick={exportBackup} disabled={busy || stored.status !== "ready"}>导出备份</Button>
            <label className="secondary-button income-file-button">导入备份<input type="file" accept="application/json,.json" onChange={importBackup} disabled={busy} /></label>
          </div> : null}
          <footer className="footer">
            <p>按当前设置估算，不代表工资单、实际到账或收入记录。</p>
            <p>主动保存的收入资料、收藏和已完成的讨论只保存在此浏览器；清除浏览器数据可能丢失。导出、恢复或删除资料，请在收入资料页展开“调整收入与作息”中的“备份与删除”。讨论这笔购买只有在预览并确认后，才会把这一次的事实卡发给 DeepSeek。未完成的讨论刷新后可能丢失。</p>
          </footer>
        </main>
      )}
      <AlertDialog open={pending !== null} onOpenChange={(open) => { if (!open) setPending(null); }}>
        <AlertDialogContent onCloseAutoFocus={(event) => {
          event.preventDefault();
          const origin = confirmationOriginRef.current;
          confirmationOriginRef.current = null;
          if (origin?.isConnected) origin.focus();
        }}>
          <AlertDialogHeader>
            <AlertDialogTitle>{pending ? CONFIRM_COPY[pending.kind].title : ""}</AlertDialogTitle>
            <AlertDialogDescription>{pending ? CONFIRM_COPY[pending.kind].description : ""}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消，保留当前内容</AlertDialogCancel>
            <AlertDialogAction variant={pending?.kind === "delete" || pending?.kind === "clear" ? "destructive" : "default"} onClick={confirmPending}>
              {pending ? CONFIRM_COPY[pending.kind].action : "继续"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
