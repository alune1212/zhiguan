import { isBuiltin } from "node:module";
import { dirname, relative, resolve } from "node:path";
import { parseSync, Visitor } from "vite";
import coreConfig from "../tsconfig.core.json" with { type: "json" };

// 从 TS/TSX 语法树读取依赖，保留构建时会擦除的类型引用。
function importsOf(file, source) {
  const parsed = parseSync(file, source);
  if (parsed.errors.length) throw new Error(`${file} 无法解析：${parsed.errors[0].message}`);
  const imports = new Set();
  const record = (source) => {
    if (!source) return;
    if (source.type === "Literal" && typeof source.value === "string") imports.add(source.value);
    else if (source.type === "TemplateLiteral" && !source.expressions.length) imports.add(source.quasis[0].value.cooked);
    else throw new Error(`${file} 的动态模块路径无法静态解析`);
  };
  new Visitor({
    ImportDeclaration: (node) => record(node.source),
    ExportNamedDeclaration: (node) => record(node.source),
    ExportAllDeclaration: (node) => record(node.source),
    TSImportType: (node) => record(node.source),
    ImportExpression: (node) => record(node.source),
    TSExternalModuleReference: (node) => record(node.expression),
    CallExpression(node) {
      if (node.callee.type === "Identifier" && node.callee.name === "require") record(node.arguments[0]);
    },
  }).visit(parsed.program);
  return imports;
}

function allowedLocal(source, target) {
  if (source.startsWith("src/domain/")) return target.startsWith("src/domain/");
  if (source.startsWith("src/lib/")) return target.startsWith("src/lib/");
  if (source.startsWith("src/components/")) {
    return ["src/components/", "src/lib/", "src/styles/"].some((prefix) => target.startsWith(prefix));
  }
  if (source.startsWith("server/")) {
    return target.startsWith("server/") || (target.startsWith("src/domain/") && !coreConfig.exclude.includes(target));
  }
  if (source === "vite.config.ts") return target.startsWith("src/") || target.startsWith("server/");
  return target.startsWith("src/");
}

const graph = new Map();
const errors = [];
const glob = new Bun.Glob("{src,server}/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}");
const files = [...glob.scanSync(".")];
if (!files.length) throw new Error("找不到应用模块，请在仓库根目录运行检查。");
if (await Bun.file("vite.config.ts").exists()) files.push("vite.config.ts");
for (const file of files.sort()) {
  const edges = new Set();
  graph.set(file, edges);
  for (const specifier of importsOf(file, await Bun.file(file).text())) {
    if (!specifier.startsWith(".") && !specifier.startsWith("@/") && !specifier.startsWith("/")) {
      const serverOnly = isBuiltin(specifier) || specifier === "hono" || specifier.startsWith("hono/");
      if (file.startsWith("src/domain/") || (file.startsWith("src/") && serverOnly)) {
        errors.push(`外部依赖越界：${file} → ${specifier}`);
      }
      continue;
    }
    const target = relative(process.cwd(), Bun.resolveSync(specifier, dirname(resolve(file))));
    if (!allowedLocal(file, target)) errors.push(`模块依赖越界：${file} → ${target}`);
    edges.add(target);
  }
}

const path = [];
const visited = new Set();
function visit(file) {
  const index = path.indexOf(file);
  if (index !== -1) {
    errors.push(`模块循环：${[...path.slice(index), file].join(" → ")}`);
    return;
  }
  if (visited.has(file)) return;
  visited.add(file);
  path.push(file);
  for (const target of graph.get(file) ?? []) visit(target);
  path.pop();
}
for (const file of graph.keys()) visit(file);

if (process.argv.includes("--graph")) {
  for (const [file, edges] of graph) console.log(`${file} → ${[...edges].sort().join("、") || "无本地依赖"}`);
}
if (errors.length) {
  console.error(errors.join("\n"));
  process.exitCode = 1;
} else {
  console.log(`已检查 ${graph.size} 个源码与构建配置模块的依赖方向和循环。`);
}
