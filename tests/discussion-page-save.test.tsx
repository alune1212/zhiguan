// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DiscussionPage } from "../src/app/DiscussionPage";
import { DISCUSSIONS_STORAGE_KEY, readDiscussions } from "../src/domain/discussion-store";
import { defaultProfile } from "../src/domain/income";

const now = new Date("2026-09-23T01:00:00.000Z");
const profile = { ...defaultProfile(now), income: "10000", timeZone: "Asia/Shanghai" };

function fill(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

function click(selector: string) {
  const element = document.querySelector(selector);
  if (!(element instanceof HTMLElement)) throw new Error(`missing ${selector}`);
  element.click();
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function press(label: string) {
  const button = [...document.querySelectorAll("button")].find((item) => item.textContent === label);
  if (!button) throw new Error(`找不到按钮：${label}`);
  button.click();
}

function mount() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  act(() => {
    root.render(<DiscussionPage profile={profile} now={now} unsaved={false} />);
  });
  return {
    changeDate(date: Date) {
      act(() => root.render(<DiscussionPage profile={profile} now={date} unsaved={false} />));
    },
    unmount() {
      act(() => root.unmount());
      container.remove();
    },
  };
}

async function preparePurchase() {
  await settle();
  await act(async () => {
    fill(document.querySelector("#purchase-price") as HTMLInputElement, "1000");
    fill(document.querySelector("#purchase-category") as HTMLInputElement, "家电");
    fill(document.querySelector("#purchase-reason") as HTMLTextAreaElement, "旧的坏了");
  });
  await vi.waitFor(() => {
    expect(document.body.textContent).toContain("事实卡");
    expect(document.body.textContent).not.toContain("填入有效且已确认的价格后");
  });
}

function storedRecords(): Array<{ id: string; rationale: string | null }> {
  const raw = localStorage.getItem(DISCUSSIONS_STORAGE_KEY);
  if (!raw) return [];
  const document = JSON.parse(raw) as { records: Array<{ id: string; decision: { rationale: string } | null }> };
  return document.records.map((record) => ({ id: record.id, rationale: record.decision?.rationale ?? null }));
}

describe("discussion page save", () => {
  const roots: Array<{ unmount(): void }> = [];

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    localStorage.clear();
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: async (_name: string, _options: unknown, callback: () => Promise<unknown>) => callback(),
      },
    });
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(null, { status: 404 })));
  });

  afterEach(() => {
    for (const view of roots.splice(0)) view.unmount();
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    Reflect.deleteProperty(document, "visibilityState");
    if (document.visibilityState !== "visible") {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    }
  });

  it("预览期间跨月须重新确认新的事实卡，取消或更新预览不会发送", async () => {
    const request = vi.fn(async () => Response.json({ provider: "DeepSeek", host: "mock.invalid", available: true }));
    vi.stubGlobal("fetch", request);
    const view = mount();
    roots.push(view);
    await preparePurchase();
    await act(async () => press("预览第一轮全文"));
    expect(document.querySelector(".discussion-preview")?.textContent).toContain("2026-09");
    view.changeDate(new Date("2026-10-01T02:00:00Z"));
    expect(document.querySelector(".discussion-preview")).toBeNull();
    await act(async () => press("预览第一轮全文"));
    expect(document.querySelector(".discussion-preview")?.textContent).toContain("2026-10");
    await act(async () => press("先不发送"));
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each(["persona", "synthesis"])("%s 请求发现主机变更后，保留表单并仅在重新确认后发送", async (changedAt) => {
    const posts: { path: string; host: string | null }[] = [];
    let reportChange: () => void = () => {};
    const changed = new Promise<void>((resolve) => {
      reportChange = resolve;
    });
    const request = vi.fn(async (path: string, init?: RequestInit) => {
      const provider = { provider: "DeepSeek", host: "old.invalid", available: true };
      if (path === "/api/provider") return Response.json(provider);
      const host = new Headers(init?.headers).get("X-Zhiguan-Provider-Host");
      posts.push({ path, host });
      const { persona } = JSON.parse(String(init?.body));
      if (host !== "new.invalid" && path === `/api/discussion/${changedAt}` && persona?.id !== "family") {
        await changed;
        return Response.json({ error: "provider_changed", provider: { ...provider, host: "new.invalid" } }, { status: 409 });
      }
      if (path === "/api/discussion/persona") {
        return Response.json({
          personaId: persona.id,
          points: ["先看用途"],
          ...(persona.stance === "pushback" ? { pushback: "再等等" } : {}),
        });
      }
      return Response.json({
        leaning: "lean-wait",
        reasons: ["先看用途"],
        risks: ["可能闲置"],
        changeConditions: ["如果现有设备坏了就买"],
        disagreements: [],
      });
    });
    vi.stubGlobal("fetch", request);
    const view = mount();
    roots.push(view);
    await preparePurchase();
    await act(async () => press("预览第一轮全文"));
    expect(document.querySelector(".discussion-preview")?.textContent).toContain("主机名：old.invalid");
    expect(posts).toEqual([]);
    await act(async () => press("确认发送"));
    // 先完成正常返回的人物，再让同轮其他人物或综合报告主机变更。
    await settle();
    await act(async () => {
      reportChange();
    });
    expect(posts.length).toBeGreaterThan(0);
    expect(posts.every((post) => post.host === "old.invalid")).toBe(true);
    expect(posts.some((post) => post.path === "/api/discussion/synthesis")).toBe(changedAt === "synthesis");
    expect(document.querySelector<HTMLInputElement>("#purchase-price")?.value).toBe("1000");
    expect(document.querySelector<HTMLTextAreaElement>("#purchase-reason")?.value).toBe("旧的坏了");
    const articles = [...document.querySelectorAll("article")];
    const requested = posts.filter((post) => post.path === "/api/discussion/persona").length;
    const expectedDone = changedAt === "persona" ? 1 : requested;
    expect(requested).toBeGreaterThan(1);
    expect(articles).toHaveLength(requested);
    expect(articles.filter((article) => article.textContent?.includes("先看用途"))).toHaveLength(expectedDone);
    expect(articles.filter((article) => article.textContent?.includes("这次没生成"))).toHaveLength(articles.length - expectedDone);
    expect(storedRecords()).toEqual([]);
    await act(async () => click("#discussion-decision-wait"));
    await vi.waitFor(() => {
      const library = readDiscussions();
      expect(library.status).toBe("ready");
      if (library.status !== "ready") return;
      const record = library.document.records[0];
      expect(record.decision?.code).toBe("wait");
      expect(record.round1.speeches).toHaveLength(articles.length);
      const done = record.round1.speeches.filter((speech) => speech.status === "done");
      expect(done).toHaveLength(expectedDone);
      expect(done.find((speech) => speech.personaId === "family")?.usableText).toBe("先看用途");
      expect(record.round1.speeches.filter((speech) => speech.status === "failed")).toHaveLength(articles.length - expectedDone);
      expect(record.round1.synthesis?.status).toBe("failed");
    });
    const previousCount = posts.length;
    await act(async () => press(changedAt === "persona" ? "重试这一位" : "预览第一轮全文"));
    expect(document.querySelector(".discussion-preview")?.textContent).toContain("主机名：new.invalid");
    expect(posts).toHaveLength(previousCount);
    await act(async () => press("确认发送"));
    const confirmed = posts.slice(previousCount);
    expect(confirmed.some((post) => post.path === "/api/discussion/synthesis")).toBe(true);
    expect(confirmed.every((post) => post.host === "new.invalid")).toBe(true);
  });

  it("重开已有轮次时所有人物均因主机变更被拒，恢复上一轮完整发言和综合", async () => {
    let changed = false;
    let denials = 0;
    const provider = { provider: "DeepSeek", host: "old.invalid", available: true };
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      if (path === "/api/provider") return Response.json(provider);
      if (changed) {
        denials += 1;
        return Response.json({ error: "provider_changed", provider: { ...provider, host: "new.invalid" } }, { status: 409 });
      }
      if (path.endsWith("/persona")) {
        const { persona } = JSON.parse(String(init?.body));
        return Response.json({
          personaId: persona.id,
          points: ["先用现有工具"],
          ...(persona.stance === "pushback" ? { pushback: "可以等等" } : {}),
        });
      }
      return Response.json({
        leaning: "lean-wait",
        reasons: ["先确认用途"],
        risks: ["可能闲置"],
        changeConditions: ["如果现有设备坏了就买"],
        disagreements: [],
      });
    });
    const view = mount();
    roots.push(view);
    await preparePurchase();
    await act(async () => press("预览第一轮全文"));
    await act(async () => press("确认发送"));
    await vi.waitFor(() => expect(storedRecords()).toHaveLength(1));
    const before = readDiscussions();
    if (before.status !== "ready") throw new Error("缺少前一轮的记录");
    const original = before.document.records[0];
    expect(original.round1.synthesis?.status).toBe("done");
    changed = true;
    await act(async () => press("预览第一轮全文"));
    await act(async () => press("确认发送"));
    expect(denials).toBe(original.round1.speeches.length);
    expect(document.body.textContent).toContain("先确认用途");
    await act(async () => click("#discussion-decision-wait"));
    await vi.waitFor(() => {
      const after = readDiscussions();
      expect(after.status).toBe("ready");
      if (after.status !== "ready") return;
      expect(after.document.records).toHaveLength(1);
      expect(after.document.records[0]).toMatchObject({ id: original.id, decision: { code: "wait" }, round1: original.round1 });
    });
  });

  it("第二轮重试使用原始载荷；第一轮可引用发言改变后需重新预览第二轮", async () => {
    const secondRoundAttempts: { body: string; host: string | null }[] = [];
    let firstSpeech = "先看用途";
    const request = vi.fn(async (path: string, init?: RequestInit) => {
      if (path === "/api/provider") return Response.json({ provider: "DeepSeek", host: "mock.invalid", available: true });
      if (path === "/api/discussion/persona") {
        const raw = String(init?.body);
        const { persona, round } = JSON.parse(raw);
        if (round === 2 && persona.id === "family") {
          secondRoundAttempts.push({ body: raw, host: new Headers(init?.headers).get("X-Zhiguan-Provider-Host") });
          if (secondRoundAttempts.length === 1) return new Response(null, { status: 503 });
        }
        return Response.json({
          personaId: persona.id,
          points: [firstSpeech],
          ...(persona.stance === "pushback" ? { pushback: "再等等" } : {}),
        });
      }
      return Response.json({
        leaning: "lean-wait",
        reasons: ["先看用途"],
        risks: ["可能闲置"],
        changeConditions: ["如果现有设备坏了就买"],
        disagreements: [],
      });
    });
    vi.stubGlobal("fetch", request);
    const view = mount();
    roots.push(view);
    await preparePurchase();
    await act(async () => press("预览第一轮全文"));
    await act(async () => press("确认发送"));
    await act(async () => press("让他们回应彼此"));
    expect(document.querySelector(".discussion-preview")?.textContent).toContain('"ownSpeech": "先看用途"');
    await act(async () => press("确认发送"));
    for (const article of document.querySelectorAll("article[aria-labelledby]")) {
      const heading = article.querySelector("h3");
      expect(document.getElementById(article.getAttribute("aria-labelledby") ?? "")).toBe(heading);
    }
    await act(async () => press("预览第一轮全文"));
    await act(async () => press("确认发送"));
    await act(async () => press("重试这一位"));
    expect(secondRoundAttempts).toHaveLength(2);
    expect(secondRoundAttempts[0].host).toBe("mock.invalid");
    expect(secondRoundAttempts[1]).toEqual(secondRoundAttempts[0]);
    firstSpeech = "重新看用途";
    await act(async () => press("预览第一轮全文"));
    await act(async () => press("确认发送"));
    expect(document.getElementById("第二轮-heading")).toBeNull();
    await act(async () => press("让他们回应彼此"));
    expect(document.querySelector(".discussion-preview")?.textContent).toContain('"ownSpeech": "重新看用途"');
    expect(secondRoundAttempts).toHaveLength(2);
  });

  it.each(["卸载", "pagehide"])("人物发言返回前%s，停止后续综合和保存", async (event) => {
    let finish: () => void = () => {};
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const request = vi.fn(async (path: string, init?: RequestInit) => {
      if (path === "/api/provider") return Response.json({ provider: "DeepSeek", host: "mock.invalid", available: true });
      if (path === "/api/discussion/persona") {
        const { persona } = JSON.parse(String(init?.body));
        await pending;
        return Response.json({
          personaId: persona.id,
          points: ["先看用途"],
          ...(persona.stance === "pushback" ? { pushback: "可以再等等" } : {}),
        });
      }
      return new Response(null, { status: 503 });
    });
    vi.stubGlobal("fetch", request);
    const view = mount();
    roots.push(view);
    await preparePurchase();
    await act(async () => press("预览第一轮全文"));
    await act(async () => press("确认发送"));
    expect(request.mock.calls.some(([path]) => path === "/api/discussion/persona")).toBe(true);
    if (event === "卸载") {
      view.unmount();
      roots.pop();
    } else {
      await act(async () => {
        window.dispatchEvent(new Event("pagehide"));
      });
    }
    finish();
    await settle();
    expect(request.mock.calls.some(([path]) => path === "/api/discussion/synthesis")).toBe(false);
    expect(storedRecords()).toEqual([]);
    if (event === "pagehide") {
      window.dispatchEvent(new Event("pageshow"));
      await act(async () => press("预览第一轮全文"));
      expect(document.querySelector(".discussion-preview")).not.toBeNull();
    }
  });

  it("正在查询服务时选择决定并离开，未完成的讨论不会写入", async () => {
    vi.stubGlobal("fetch", () => new Promise<Response>(() => {}));
    const view = mount();
    roots.push(view);
    await preparePurchase();
    expect(document.body.textContent).toContain("正在查看讨论服务");
    await act(async () => click("#discussion-decision-wait"));
    view.unmount();
    roots.pop();
    await settle();
    expect(storedRecords()).toEqual([]);
  });

  it("连续编辑人物字段能保留各自的值", async () => {
    const view = mount();
    roots.push(view);
    await settle();
    const name = document.querySelector("#family-name") as HTMLInputElement;
    const relation = document.querySelector("#family-relationship") as HTMLInputElement;
    await act(async () => {
      fill(name, "长辈");
      fill(relation, "亲友");
    });
    expect(name.value).toBe("长辈");
    expect(relation.value).toBe("亲友");
  });

  it("后提交的识别只补空栏，较早的响应不会抢填或覆盖用户输入", async () => {
    const finishes = new Map<string, (value: Response) => void>();
    vi.stubGlobal("fetch", (path: string, init?: RequestInit) => {
      if (path === "/api/provider") return Promise.resolve(Response.json({ provider: "DeepSeek", host: "mock.invalid", available: true }));
      const { text } = JSON.parse(String(init?.body));
      return new Promise<Response>((resolve) => finishes.set(text, resolve));
    });
    const view = mount();
    roots.push(view);
    await settle();
    const sentence = document.querySelector("#purchase-sentence") as HTMLTextAreaElement;
    const price = document.querySelector("#purchase-price") as HTMLInputElement;
    const category = document.querySelector("#purchase-category") as HTMLInputElement;
    await act(async () => fill(sentence, "第一句话"));
    await act(async () => press("识别价格和类别"));
    await act(async () => fill(sentence, "第二句话"));
    await act(async () => press("识别价格和类别"));
    await act(async () => fill(price, "80"));
    await act(async () => finishes.get("第一句话")?.(Response.json({ price: "20", category: "家电" })));
    expect(category.value).toBe("");
    await act(async () => finishes.get("第二句话")?.(Response.json({ price: "30", category: "书籍" })));
    expect(category.value).toBe("书籍");
    expect(price.value).toBe("80");
    expect(document.body.textContent).toContain("确认类别");
  });

  it("选完决定后 400ms 内卸载，讨论已经写进本地", async () => {
    const view = mount();
    roots.push(view);
    await preparePurchase();
    await act(async () => {
      click("#discussion-decision-wait");
    });
    view.unmount();
    roots.splice(0, roots.length);
    await vi.waitFor(() => {
      expect(storedRecords()).toEqual([expect.objectContaining({ rationale: "" })]);
    });
    const raw = localStorage.getItem(DISCUSSIONS_STORAGE_KEY) ?? "";
    expect(raw).toContain("家电");
    expect(raw).toContain("wait");
  });

  it("选完决定后页面变为不可见，不等 400ms 定时器就已经写入", async () => {
    vi.useFakeTimers();
    const view = mount();
    roots.push(view);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      fill(document.querySelector("#purchase-price") as HTMLInputElement, "1000");
      fill(document.querySelector("#purchase-category") as HTMLInputElement, "家电");
      fill(document.querySelector("#purchase-reason") as HTMLTextAreaElement, "旧的坏了");
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(document.body.textContent).toContain("事实卡");
    await act(async () => {
      click("#discussion-decision-wait");
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(storedRecords()).toEqual([]);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    await act(async () => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(storedRecords().length).toBe(1);
    expect(localStorage.getItem(DISCUSSIONS_STORAGE_KEY)).toContain("家电");
  });

  it("删除当前讨论后再改依据，不会写回去，并说明不会保存", async () => {
    const view = mount();
    roots.push(view);
    await preparePurchase();
    await act(async () => {
      click("#discussion-decision-wait");
    });
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("这次讨论已保存在此浏览器");
    });
    const savedId = storedRecords()[0]?.id;
    const deleteButton = [...document.querySelectorAll("button")].find((button) => button.textContent === "删除这条讨论");
    if (!deleteButton) throw new Error("missing delete");
    await act(async () => {
      deleteButton.click();
    });
    const confirm = [...document.querySelectorAll("button")].find((button) => button.textContent === "确认删除");
    if (!confirm) throw new Error("missing confirm");
    await act(async () => {
      confirm.click();
    });
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("已删除这一条讨论");
    });
    await act(async () => {
      fill(document.querySelector("#decision-note") as HTMLTextAreaElement, "改了依据，不该再写回去");
    });
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("这条讨论已删除，之后的修改不会保存");
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    const records = storedRecords();
    expect(records.map((record) => record.id)).not.toContain(savedId);
    expect(JSON.stringify(records)).not.toContain("不该再写回去");
  });

  it("删除失败后，继续修改仍然能保存", async () => {
    const view = mount();
    roots.push(view);
    await preparePurchase();
    await act(async () => {
      click("#discussion-decision-wait");
    });
    await vi.waitFor(() => {
      expect(storedRecords().length).toBe(1);
      expect([...document.querySelectorAll("button")].some((button) => button.textContent === "删除这条讨论")).toBe(true);
    });
    const workingLocks = navigator.locks;
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: async () => ({ status: "unavailable", reason: "write-failed" }),
      },
    });
    const deleteButton = [...document.querySelectorAll("button")].find((button) => button.textContent === "删除这条讨论");
    if (!deleteButton) throw new Error("missing delete");
    await act(async () => {
      deleteButton.click();
    });
    const confirm = [...document.querySelectorAll("button")].find((button) => button.textContent === "确认删除");
    if (!confirm) throw new Error("missing confirm");
    await act(async () => {
      confirm.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.body.textContent).toContain("没有删成");
    expect(storedRecords().length).toBe(1);
    Object.defineProperty(navigator, "locks", { configurable: true, value: workingLocks });
    await act(async () => {
      fill(document.querySelector("#decision-note") as HTMLTextAreaElement, "删除没成功，这条要留下");
    });
    await vi.waitFor(() => {
      expect(storedRecords()).toEqual([expect.objectContaining({ rationale: "删除没成功，这条要留下" })]);
    });
  });

  it("删除等待期间改了类别，删除失败后新讨论不会覆盖旧记录", async () => {
    const view = mount();
    roots.push(view);
    await preparePurchase();
    await act(async () => {
      click("#discussion-decision-wait");
    });
    await vi.waitFor(() => {
      expect(storedRecords().length).toBe(1);
      expect([...document.querySelectorAll("button")].some((button) => button.textContent === "删除这条讨论")).toBe(true);
    });
    const savedId = storedRecords()[0]?.id;
    if (!savedId) throw new Error("missing saved id");
    let release: (value: unknown) => void = () => undefined;
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      },
    });
    const deleteButton = [...document.querySelectorAll("button")].find((button) => button.textContent === "删除这条讨论");
    if (!deleteButton) throw new Error("missing delete");
    await act(async () => {
      deleteButton.click();
    });
    const confirm = [...document.querySelectorAll("button")].find((button) => button.textContent === "确认删除");
    if (!confirm) throw new Error("missing confirm");
    await act(async () => {
      confirm.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      fill(document.querySelector("#purchase-category") as HTMLInputElement, "书籍");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      release({ status: "unavailable", reason: "write-failed" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.body.textContent).toContain("没有删成");
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: async (_name: string, _options: unknown, callback: () => Promise<unknown>) => callback(),
      },
    });
    await act(async () => {
      click("#discussion-decision-wait");
    });
    await vi.waitFor(() => {
      expect(storedRecords()).toHaveLength(2);
    });
    const saved = JSON.parse(localStorage.getItem(DISCUSSIONS_STORAGE_KEY) ?? "") as { records: Array<{ id: string; category: string }> };
    expect(saved.records.find((item) => item.id === savedId)?.category).toBe("家电");
    expect(saved.records.find((item) => item.id !== savedId)?.category).toBe("书籍");
  });

  it("记录已经不在时，提示已不存在并刷新列表", async () => {
    const view = mount();
    roots.push(view);
    await preparePurchase();
    await act(async () => {
      click("#discussion-decision-wait");
    });
    await vi.waitFor(() => {
      expect(document.querySelector(".saved-discussions")?.textContent).toContain("家电");
    });
    const raw = localStorage.getItem(DISCUSSIONS_STORAGE_KEY);
    if (!raw) throw new Error("missing stored discussion");
    const stored = JSON.parse(raw) as { records: Array<{ id: string; category: string }> };
    const savedId = stored.records[0]?.id;
    if (!savedId) throw new Error("missing saved id");
    stored.records[0] = { ...stored.records[0], id: "other-tab-record", category: "另一标签页留下的" };
    localStorage.setItem(DISCUSSIONS_STORAGE_KEY, JSON.stringify(stored));
    const deleteButton = [...document.querySelectorAll("button")].find((button) => button.textContent === "删除这条讨论");
    if (!deleteButton) throw new Error("missing delete");
    await act(async () => {
      deleteButton.click();
    });
    const confirm = [...document.querySelectorAll("button")].find((button) => button.textContent === "确认删除");
    if (!confirm) throw new Error("missing confirm");
    await act(async () => {
      confirm.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.body.textContent).toContain("这条讨论已经不在了");
    expect(document.body.textContent).not.toContain("没有删成");
    const savedList = document.querySelector(".saved-discussions");
    expect(savedList?.textContent).toContain("另一标签页留下的");
    expect(savedList?.textContent).not.toContain("家电");
    const current = JSON.parse(localStorage.getItem(DISCUSSIONS_STORAGE_KEY) ?? "{}") as { records: Array<{ id: string }> };
    expect(current.records.map((item) => item.id)).toEqual(["other-tab-record"]);
    expect(current.records.map((item) => item.id)).not.toContain(savedId);
  });

  it("删除一条记录等待期间打开另一条，删除完成后仍保持打开", async () => {
    const view = mount();
    roots.push(view);
    await preparePurchase();
    await act(async () => {
      click("#discussion-decision-wait");
    });
    await vi.waitFor(() => {
      expect(storedRecords()).toHaveLength(1);
    });
    await act(async () => {
      fill(document.querySelector("#purchase-category") as HTMLInputElement, "书籍");
    });
    await act(async () => {
      click("#discussion-decision-wait");
    });
    await vi.waitFor(() => {
      expect(document.querySelectorAll(".saved-discussions li")).toHaveLength(2);
    });
    const row = (category: string) => {
      const item = [...document.querySelectorAll(".saved-discussions li")].find((entry) => entry.textContent?.includes(category));
      if (!(item instanceof HTMLElement)) throw new Error(`missing ${category}`);
      return item;
    };
    const press = (item: HTMLElement, label: string) => {
      const button = [...item.querySelectorAll("button")].find((entry) => entry.textContent === label);
      if (!(button instanceof HTMLElement)) throw new Error(`missing ${label}`);
      button.click();
    };
    await act(async () => {
      press(row("家电"), "查看这条讨论");
    });
    expect(document.querySelector(".saved-detail")?.textContent).toContain("家电");
    let finishDelete: (() => Promise<unknown>) | undefined;
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: (_name: string, _options: unknown, callback: () => Promise<unknown>) =>
          new Promise((resolve, reject) => {
            finishDelete = () => Promise.resolve(callback()).then(resolve, reject);
          }),
      },
    });
    await act(async () => {
      press(row("家电"), "删除这条讨论");
    });
    const confirm = [...document.querySelectorAll("button")].find((button) => button.textContent === "确认删除");
    if (!confirm) throw new Error("missing confirm");
    await act(async () => {
      confirm.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    if (!finishDelete) throw new Error("delete did not request the lock");
    await act(async () => {
      press(row("书籍"), "查看这条讨论");
    });
    expect(document.querySelector(".saved-detail")?.textContent).toContain("书籍");
    await act(async () => {
      await finishDelete?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.body.textContent).toContain("已删除这一条讨论");
    expect(document.querySelector(".saved-discussions")?.textContent).not.toContain("家电");
    expect(document.querySelector(".saved-detail")?.textContent ?? "").toContain("书籍");
  });
});
