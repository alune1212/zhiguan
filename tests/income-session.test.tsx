// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IncomeApp } from "../src/app/IncomeApp";
import { downloadJson } from "../src/app/download";
import { DISCUSSIONS_FORMAT, DISCUSSIONS_STORAGE_KEY } from "../src/domain/discussion-store";
import * as incomeDomain from "../src/domain/income";
import * as factDomain from "../src/domain/fact-card";
import { LOCAL_DATA_FORMAT, LOCAL_DATA_STORAGE_KEY } from "../src/domain/local-data";
import { defaultPersonas } from "../src/domain/personas";

// 模拟浏览器减少动态时的静态金额路径。
vi.mock("@number-flow/react", () => ({ useCanAnimate: () => false, default: () => null }));
vi.mock("../src/app/download", () => ({ downloadJson: vi.fn() }));

describe("收入资料会话", () => {
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
    localStorage.clear();
    root = createRoot(document.body.appendChild(document.createElement("div")));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.replaceChildren();
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  async function click(label: string) {
    const button = [...document.querySelectorAll("button")].find((item) => item.textContent === label);
    expect(button).toBeDefined();
    await act(async () => button!.click());
  }

  async function setInput(id: string, value: string) {
    const input = document.getElementById(id) as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  it("讨论页空闲时每秒只检查一次收入日历，频率不变时保留现有事实卡", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-09-23T02:00:00Z"));
      const profile = { ...incomeDomain.defaultProfile(), income: "8400", timeZone: "UTC" };
      localStorage.setItem(LOCAL_DATA_STORAGE_KEY, JSON.stringify({ format: LOCAL_DATA_FORMAT, revision: "r1", profile, favorites: [] }));
      const calendar = vi.spyOn(incomeDomain, "calculateIncome");
      const facts = vi.spyOn(factDomain, "buildFactCard");
      await act(async () => root.render(<IncomeApp />));
      const sampleTicks = async () => {
        calendar.mockClear();
        facts.mockClear();
        for (let second = 0; second < 3; second += 1) {
          await act(async () => vi.advanceTimersByTimeAsync(1000));
        }
        return { calendars: calendar.mock.calls.length, cards: facts.mock.calls.length };
      };
      const empty = await sampleTicks();
      await setInput("purchase-price", "420");
      await act(async () => {
        const period = document.querySelector<HTMLSelectElement>("#frequency-period")!;
        period.value = "day";
        period.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await setInput("frequency-count", "2");
      expect(document.querySelector(".fact-list")).toBeTruthy();
      const withFrequency = await sampleTicks();
      for (const sample of [empty, withFrequency]) {
        expect(sample.calendars).toBeLessThanOrEqual(3);
        expect(sample.cards).toBe(0);
      }
      vi.setSystemTime(new Date("2026-10-01T01:00:00Z"));
      await act(async () => window.dispatchEvent(new Event("focus")));
      expect(facts.mock.lastCall?.[0].now.toISOString()).toBe("2026-10-01T01:00:00.000Z");
    } finally {
      vi.useRealTimers();
    }
  });

  it("首次无法保存时仍可从讨论进入看板，并始终标明临时资料", async () => {
    await act(async () => root.render(<IncomeApp />));
    await setInput("income-monthly", "8400");
    await click("保存并开始");
    expect(document.querySelector("#discussion-heading")).toBeTruthy();
    expect(document.querySelector(".income-unsaved-warning")?.textContent).toContain("临时");
    await click("收入资料");
    expect(document.querySelector<HTMLInputElement>("#income-monthly")?.value).toBe("8400");
    expect(document.querySelector(".income-unsaved-warning")?.textContent).toContain("临时");
    await setInput("income-monthly", "9600");
    await click("保存修改并重算");
    await click("保存并重算");
    expect(document.querySelector(".income-notice")?.textContent).toContain("看板仍使用本次临时资料");
    expect(document.querySelector<HTMLInputElement>("#income-monthly")?.value).toBe("9600");
    await click("取消修改");
    expect(document.querySelector<HTMLInputElement>("#income-monthly")?.value).toBe("8400");
    expect(localStorage.getItem(LOCAL_DATA_STORAGE_KEY)).toBeNull();
  });

  it("从本地资料进入看板后，暂停只作用于当次看板展示", async () => {
    const profile = { ...incomeDomain.defaultProfile(), income: "8400", timeZone: "Asia/Shanghai" };
    const raw = JSON.stringify({ format: LOCAL_DATA_FORMAT, revision: "r1", profile, favorites: [] });
    localStorage.setItem(LOCAL_DATA_STORAGE_KEY, raw);
    await act(async () => root.render(<IncomeApp />));
    expect(document.querySelector("#discussion-heading")).toBeTruthy();
    await click("收入资料");
    expect(document.querySelector(".income-unsaved-warning")).toBeNull();
    await click("暂停实时展示");
    expect(document.querySelector(".income-pause-note")).toBeTruthy();
    await click("讨论这笔购买");
    await click("收入资料");
    expect(document.querySelector(".income-pause-note")).toBeNull();
    expect(localStorage.getItem(LOCAL_DATA_STORAGE_KEY)).toBe(raw);
  });

  it("打开清空确认后若有新讨论写入，保留两个文档", async () => {
    const profile = { ...incomeDomain.defaultProfile(), income: "8400" };
    const raw = JSON.stringify({ format: LOCAL_DATA_FORMAT, revision: "r1", profile, favorites: [] });
    localStorage.setItem(LOCAL_DATA_STORAGE_KEY, raw);
    const pending = JSON.stringify({ format: DISCUSSIONS_FORMAT, revision: "r2", personas: defaultPersonas(), records: [] });
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: { request: async (_name: string, _options: unknown, callback: () => Promise<unknown>) => callback() },
    });
    try {
      await act(async () => root.render(<IncomeApp />));
      await click("收入资料");
      await click("清空本地资料");
      localStorage.setItem(DISCUSSIONS_STORAGE_KEY, pending);
      await click("清空资料");
      expect(document.body.textContent).toContain("资料没有清空");
      expect(localStorage.getItem(LOCAL_DATA_STORAGE_KEY)).toBe(raw);
      expect(localStorage.getItem(DISCUSSIONS_STORAGE_KEY)).toBe(pending);
    } finally {
      Reflect.deleteProperty(navigator, "locks");
    }
  });

  it("备份点击时读取另一个标签页更新的资料，清空后不再下载旧版本", async () => {
    const profile = { ...incomeDomain.defaultProfile(), income: "8400" };
    const original = { format: LOCAL_DATA_FORMAT, revision: "r1", profile, favorites: [] };
    localStorage.setItem(LOCAL_DATA_STORAGE_KEY, JSON.stringify(original));
    await act(async () => root.render(<IncomeApp />));
    await click("收入资料");
    const updated = { ...original, revision: "r2", profile: { ...profile, income: "9600" } };
    localStorage.setItem(LOCAL_DATA_STORAGE_KEY, JSON.stringify(updated));
    await click("导出备份");
    expect(JSON.parse(vi.mocked(downloadJson).mock.calls[0]![0]).profile).toEqual(updated);
    localStorage.removeItem(LOCAL_DATA_STORAGE_KEY);
    await click("导出备份");
    expect(downloadJson).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".income-notice")?.textContent).toContain("没有可导出");
  });

  it("仅有讨论记录时也能从首次设置下载，临时收入不会写入备份", async () => {
    const discussions = { format: DISCUSSIONS_FORMAT, revision: "r1", personas: defaultPersonas(), records: [] };
    localStorage.setItem(DISCUSSIONS_STORAGE_KEY, JSON.stringify(discussions));
    await act(async () => root.render(<IncomeApp />));
    expect([...document.querySelectorAll("button")].some((button) => button.textContent === "清空资料")).toBe(true);
    await setInput("income-monthly", "8400");
    await click("导出备份");
    expect(JSON.parse(vi.mocked(downloadJson).mock.calls[0]![0])).toMatchObject({
      profile: { profile: null, favorites: [] },
      discussions,
    });
    expect(localStorage.getItem(LOCAL_DATA_STORAGE_KEY)).toBeNull();
  });

  it("首次设置在出现讨论数据后提供清空，确认前保留讨论", async () => {
    await act(async () => root.render(<IncomeApp />));
    expect([...document.querySelectorAll("button")].some((button) => button.textContent === "清空资料")).toBe(false);
    const raw = JSON.stringify({ format: DISCUSSIONS_FORMAT, revision: "r1", personas: defaultPersonas(), records: [] });
    localStorage.setItem(DISCUSSIONS_STORAGE_KEY, raw);
    await act(async () => window.dispatchEvent(new StorageEvent("storage", { key: DISCUSSIONS_STORAGE_KEY, newValue: raw })));
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: { request: async (_name: string, _options: unknown, callback: () => Promise<unknown>) => callback() },
    });
    try {
      await click("清空资料");
      expect(localStorage.getItem(DISCUSSIONS_STORAGE_KEY)).toBe(raw);
      const confirm = document.querySelector("[role=alertdialog]")?.querySelector<HTMLButtonElement>("[data-slot=alert-dialog-action]");
      expect(confirm).toBeTruthy();
      await act(async () => confirm!.click());
      expect(localStorage.getItem(DISCUSSIONS_STORAGE_KEY)).toBeNull();
      expect(localStorage.getItem(LOCAL_DATA_STORAGE_KEY)).toBeNull();
      expect([...document.querySelectorAll("button")].some((button) => button.textContent === "清空资料")).toBe(false);
    } finally {
      Reflect.deleteProperty(navigator, "locks");
    }
  });
});
