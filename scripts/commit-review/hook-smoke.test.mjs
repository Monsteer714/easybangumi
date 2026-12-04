import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { computeBinding, sha256, subjectHash } from "./lib.mjs";

const hookDir = path.dirname(fileURLToPath(import.meta.url));
const hookPath = path.join(hookDir, "hook.mjs");
const stateRoot = ".agents/state/commit-review";

async function makeRepo() {
  const repo = await mkdtemp(path.join(os.tmpdir(), "easybangumi-hook-smoke-"));
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  execFileSync("git", ["-C", repo, "config", "user.name", "Test"]);
  execFileSync("git", ["-C", repo, "config", "user.email", "test@example.com"]);
  execFileSync("git", ["-C", repo, "config", "commit.gpgsign", "false"]);
  await writeFile(path.join(repo, "base.txt"), "base\n");
  execFileSync("git", ["-C", repo, "add", "base.txt"]);
  execFileSync("git", ["-C", repo, "commit", "-q", "-m", "init"]);
  await mkdir(path.join(repo, "src"), { recursive: true });
  await writeFile(path.join(repo, "src/index.ts"), "export const value = 1;\n");
  execFileSync("git", ["-C", repo, "add", "src/index.ts"]);
  return repo;
}

function runHook(repo, mode, args = [], env = {}) {
  const merged = { ...process.env, ...env };
  delete merged.OPENCODE;
  delete merged.AI_AGENT;
  delete merged.AGENT;
  try {
    const stdout = execFileSync(process.execPath, [hookPath, mode, ...args], {
      cwd: repo,
      env: merged,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, stdout, stderr: "" };
  } catch (error) {
    return {
      status: Number(error.status ?? 1),
      stdout: String(error.stdout ?? ""),
      stderr: String(error.stderr ?? ""),
    };
  }
}

async function writeMessage(repo, text) {
  const file = path.join(repo, "message.txt");
  await writeFile(file, text, "utf8");
  return file;
}

async function writeHandoff(repo, command) {
  const binding = computeBinding(repo, command);
  const now = Date.now();
  const dir = path.join(repo, stateRoot);
  await mkdir(dir, { recursive: true });
  const handoff = {
    schema_version: 1,
    verdict: "PASS",
    branch: binding.branch,
    head: binding.head,
    diff_hash: binding.diffHash,
    command_hash: sha256(command),
    command,
    files: binding.files,
    created_at: new Date(now).toISOString(),
    expires_at: new Date(now + 10 * 60 * 1000).toISOString(),
  };
  const file = path.join(dir, "handoff.json");
  await writeFile(file, `${JSON.stringify(handoff, null, 2)}\n`, "utf8");
  return { file, handoff, binding };
}

test("pre-commit allows a matching handoff and blocks a changed diff", async () => {
  const repo = await makeRepo();
  try {
    await writeHandoff(repo, 'git commit -m "feat: add index"');
    assert.equal(runHook(repo, "pre-commit").status, 0);

    await writeFile(path.join(repo, "src/index.ts"), "export const value = 2;\n");
    execFileSync("git", ["-C", repo, "add", "src/index.ts"]);
    const blocked = runHook(repo, "pre-commit");
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, /no bound PASS evidence|no valid PASS evidence/i);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("commit-msg consumes the handoff and publishes a receipt", async () => {
  const repo = await makeRepo();
  try {
    const { file: handoff } = await writeHandoff(
      repo,
      'git commit -m "feat: add index"',
    );
    const message = await writeMessage(repo, "feat: add index\n\nbody\n");
    assert.equal(runHook(repo, "commit-msg", [message]).status, 0);
    await assert.rejects(readFile(handoff));

    const receiptsDir = path.join(repo, stateRoot, "receipts");
    const receipts = (await readdir(receiptsDir)).filter((name) => name.endsWith(".json"));
    assert.equal(receipts.length, 1);
    const receipt = JSON.parse(await readFile(path.join(receiptsDir, receipts[0]), "utf8"));
    assert.equal(receipt.verdict, "PASS");
    assert.equal(receipt.subject_hash, subjectHash("feat: add index"));
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("prepare-commit-msg rejects amend and allows a normal -m message", async () => {
  const repo = await makeRepo();
  try {
    const message = await writeMessage(repo, "feat: add index\n");
    assert.equal(runHook(repo, "prepare-commit-msg", [message, "message", ""]).status, 0);
    const amend = runHook(repo, "prepare-commit-msg", [message, "commit", "HEAD"]);
    assert.equal(amend.status, 1);
    assert.match(amend.stderr, /history-producing commits are not supported/i);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});
