#!/usr/bin/env node
// npm test: runs every *.test.ts under src/ with Node's built-in test runner
// (through tsx for TypeScript). Works on Node 20+, which can't glob itself.
import { spawnSync } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import path from "node:path";

function find(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? find(full) : name.endsWith(".test.ts") ? [full] : [];
  });
}

const files = find("src").sort();
const result = spawnSync(process.execPath, [path.join("node_modules", "tsx", "dist", "cli.mjs"), "--test", ...files, ...process.argv.slice(2)], { stdio: "inherit" });
process.exit(result.status ?? 1);

