import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const checker = fileURLToPath(new URL("../scripts/check-architecture.mjs", import.meta.url));

it("从 TS 语法树识别别名、重导出、类型引用和动态导入的分层与循环", () => {
  const root = mkdtempSync(join(tmpdir(), "zhiguan-architecture-"));
  const write = (file: string, source: string) => {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, source);
  };
  const check = () => spawnSync("bun", [checker], { cwd: root, encoding: "utf8" });
  try {
    write("tsconfig.json", JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } }));
    write("src/domain/a.ts", "export type A = string;");
    write("src/app/page.tsx", 'export const load = () => import("@/domain/a");');
    write("server/api.ts", 'export type { A } from "../src/domain/a";');
    expect(check().status).toBe(0);

    write("src/domain/a.ts", 'export type A = import("./b").B;');
    write("src/domain/b.ts", 'export type { A as B } from "./a";');
    write("src/domain/local-storage.ts", "export type Adapter = string;");
    write("server/io.ts", 'export type { Adapter } from "../src/domain/local-storage";');
    write("src/components/widget.tsx", 'import type { A } from "@/domain/a";');
    write("src/app/page.tsx", 'export const load = () => import(`../../server/api`);');
    write("src/app/fs.ts", 'import type { Stats } from "node:fs";');
    const result = check();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("src/domain/a.ts → src/domain/b.ts → src/domain/a.ts");
    expect(result.stderr).toContain("src/components/widget.tsx → src/domain/a.ts");
    expect(result.stderr).toContain("src/app/page.tsx → server/api.ts");
    expect(result.stderr).toContain("src/app/fs.ts → node:fs");
    expect(result.stderr).toContain("server/io.ts → src/domain/local-storage.ts");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("新领域文件即使还没有调用方也不能读取浏览器存储或发送请求", () => {
  const root = mkdtempSync(join(tmpdir(), "zhiguan-core-"));
  try {
    for (const file of ["tsconfig.json", "tsconfig.core.json"]) {
      copyFileSync(new URL(`../${file}`, import.meta.url), join(root, file));
    }
    mkdirSync(join(root, "src/domain"), { recursive: true });
    writeFileSync(join(root, "src/domain/new-rule.ts"), 'localStorage.getItem("example");\nfetch("/");');
    const tsc = fileURLToPath(new URL("../node_modules/typescript/bin/tsc", import.meta.url));
    const result = spawnSync("bun", [tsc, "--noEmit", "-p", "tsconfig.core.json"], { cwd: root, encoding: "utf8" });
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain("Cannot find name 'localStorage'");
    expect(result.stdout).toContain("Cannot find name 'fetch'");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
