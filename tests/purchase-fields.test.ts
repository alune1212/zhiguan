import { expect, it, vi } from "vitest";
import { parsePurchaseSentence } from "../src/app/discussion-client";

it("一句话预填只接受合规字段，超长价格保留为空", async () => {
  const category = "🛒".repeat(40);
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json({
      item: "  椅子  ",
      price: "9".repeat(33),
      category,
      priceApproximate: "是",
      advice: "额外文字",
    }),
  );
  expect(await parsePurchaseSentence("想买椅子")).toEqual({ item: "椅子", price: null, category, priceApproximate: false });
});
