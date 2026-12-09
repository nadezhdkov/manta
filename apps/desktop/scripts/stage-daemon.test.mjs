// Run with `node --test apps/desktop/scripts` (not part of `make verify`, which does not need Rust).
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { convertPackage, rewriteSpecifiers } from "./stage-daemon.mjs";

test("rewrites relative .ts specifiers and leaves the rest alone", () => {
  const src = 'import a from "./a.ts";\nexport * from "../b.ts";\nconst c = await import("./c.ts");\nimport "./d.ts";\nimport x from "zod";\nimport y from "node:fs";\nconst s = "./not-an-import.ts";';
  const out = rewriteSpecifiers(src);
  assert.match(out, /from "\.\/a\.js"/);
  assert.match(out, /from "\.\.\/b\.js"/);
  assert.match(out, /import\("\.\/c\.js"\)/);
  assert.match(out, /import "\.\/d\.js"/);
  assert.match(out, /from "zod"/);
  assert.match(out, /const s = "\.\/not-an-import\.ts"/);
});

test("converts a package: types stripped, .ts renamed, exports rewritten", () => {
  const dir = mkdtempSync(join(tmpdir(), "stage-"));
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@manta/x", exports: { ".": "./src/index.ts" } }));
  writeFileSync(join(dir, "src/index.ts"), 'import { n } from "./n.ts";\nexport const twice = (x: number): number => x * n;\n');
  writeFileSync(join(dir, "src/n.ts"), "export const n: number = 2;\n");
  convertPackage(dir);
  assert.equal(existsSync(join(dir, "src/index.ts")), false);
  const js = readFileSync(join(dir, "src/index.js"), "utf8");
  assert.doesNotMatch(js, /: number/);
  assert.match(js, /"\.\/n\.js"/);
  assert.equal(JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).exports["."], "./src/index.js");
});
