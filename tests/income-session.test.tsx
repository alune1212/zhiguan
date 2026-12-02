// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IncomeApp } from "../src/app/IncomeApp";
import { defaultProfile } from "../src/domain/income";
import { LOCAL_DATA_FORMAT, LOCAL_DATA_STORAGE_KEY } from "../src/domain/local-data";

// 模拟浏览器减少动态时的静态金额路径。
vi.mock("@number-flow/react", () => ({ useCanAnimate: () => false, default: () => null }));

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

  it("首次无法保存时仍可从讨论进入看板，并始终标明临时资料", async () => {
    await act(async () => root.render(<IncomeApp />));
    const income = document.querySelector<HTMLInputElement>("#income-monthly")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(income, "8400");
      income.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("保存并开始");
    expect(document.querySelector("#discussion-heading")).toBeTruthy();
    expect(document.querySelector(".income-unsaved-warning")?.textContent).toContain("临时");
    await click("收入资料");
    expect(document.querySelector<HTMLInputElement>("#income-monthly")?.value).toBe("8400");
    expect(document.querySelector(".income-unsaved-warning")?.textContent).toContain("临时");
    expect(localStorage.getItem(LOCAL_DATA_STORAGE_KEY)).toBeNull();
  });

  it("从本地资料进入看板后，暂停只作用于当次看板展示", async () => {
    const profile = { ...defaultProfile(), income: "8400", timeZone: "Asia/Shanghai" };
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
});
