import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  commitMessageFromCommand,
  computeBinding,
  repositoryOverrideReason,
  sha256,
  subjectHash,
} from "./lib.mjs";

const hookDir = path.dirname(fileURLToPath(import.meta.url));
const hookPath = path.join(hookDir, "hook.mjs");
const stateRoot = ".agents/state/commit-review";

async function makeRepo({ root = false } = {}) {
  const repo = await mkdtemp(path.join(os.tmpdir(), "easybangumi-hook-"));
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  execFileSync("git", ["-C", repo, "config", "user.name", "Test"]);
  execFileSync("git", ["-C", repo, "config", "user.email", "test@example.com"]);
  execFileSync("git", ["-C", repo, "config", "commit.gpgsign", "false"]);

  if (!root) {
    await writeFile(path.join(repo, "base.txt"), "base\n");
    execFileSync("git", ["-C", repo, "add", "base.txt"]);
    execFileSync("git", ["-C", repo, "commit", "-q", "-m", "init"]);
  }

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

function git(repo, args) {
  return execFileSync("git", ["-C", repo, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function runGitCommit(repo, args) {
  try {
    const stdout = execFileSync("git", ["-C", repo, "commit", ...args], {
      env: { ...process.env, OPENCODE: "1" },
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

async function writeHandoff(repo, command, overrides = {}) {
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
    ...overrides,
  };
  const file = path.join(dir, "handoff.json");
  await writeFile(file, `${JSON.stringify(handoff, null, 2)}\n`, "utf8");
  return { file, handoff, binding };
}

async function writeDossier(
  repo,
  command,
  {
    verdict = "PASS",
    findings = verdict === "FAIL" ? ["blocking finding at src/index.ts:1"] : [],
    advisories = [],
    mtimeMs,
    requestedAt,
    dossierOverrides = {},
    requestOverrides = {},
  } = {},
) {
  const binding = computeBinding(repo, command);
  const runId = `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const dir = path.join(repo, stateRoot, runId);
  const requestPath = path.join(dir, "request.json");
  const dossierPath = path.join(dir, "dossier.json");
  await mkdir(dir, { recursive: true });

  const request = {
    schema_version: 1,
    run_id: runId,
    repo_root: repo,
    branch: binding.branch,
    head: binding.head,
    command,
    command_hash: sha256(command),
    diff_hash: binding.diffHash,
    diff_path: path.join(stateRoot, runId, "diff.patch"),
    dossier_path: path.join(stateRoot, runId, "dossier.json"),
    diff_bytes: Buffer.byteLength(binding.diff, "utf8"),
    files: binding.files,
    oversized: false,
    requested_at: requestedAt ?? new Date().toISOString(),
    ...requestOverrides,
  };
  const dossier = {
    schema_version: 1,
    verdict,
    branch: binding.branch,
    head: binding.head,
    diff_hash: binding.diffHash,
    command_hash: sha256(command),
    findings,
    advisories,
    reviewed_files: binding.files,
    notes: "",
    ...dossierOverrides,
  };

  await writeFile(requestPath, `${JSON.stringify(request, null, 2)}\n`, "utf8");
  await writeFile(dossierPath, `${JSON.stringify(dossier, null, 2)}\n`, "utf8");
  if (typeof mtimeMs === "number") {
    await utimes(dossierPath, new Date(mtimeMs), new Date(mtimeMs));
  }
  return { dir, requestPath, dossierPath, request, dossier, binding };
}

async function receiptEntries(repo) {
  try {
    return (await readdir(path.join(repo, stateRoot, "receipts"))).sort();
  } catch {
    return [];
  }
}

async function receiptFiles(repo) {
  return (await receiptEntries(repo)).filter((file) => file.endsWith(".json"));
}

async function readReceipts(repo) {
  const dir = path.join(repo, stateRoot, "receipts");
  const files = await receiptFiles(repo);
  return Promise.all(
    files.map(async (file) => JSON.parse(await readFile(path.join(dir, file), "utf8"))),
  );
}

async function exists(file) {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

function resetToDocs(repo) {
  execFileSync("git", ["-C", repo, "reset", "-q"]);
}

async function hookWrapper(name) {
  for (const candidate of [
    path.join(hookDir, name),
    path.join(hookDir, "..", "..", ".githooks", name),
  ]) {
    if (await exists(candidate)) return candidate;
  }
  throw new Error(`missing hook wrapper ${name}`);
}

async function installHooks(repo) {
  const scripts = path.join(repo, "scripts/commit-review");
  await mkdir(scripts, { recursive: true });
  await copyFile(path.join(hookDir, "hook.mjs"), path.join(scripts, "hook.mjs"));
  await copyFile(path.join(hookDir, "lib.mjs"), path.join(scripts, "lib.mjs"));

  const hooks = path.join(repo, ".githooks");
  await mkdir(hooks, { recursive: true });
  for (const name of ["pre-commit", "commit-msg", "prepare-commit-msg"]) {
    const target = path.join(hooks, name);
    await copyFile(await hookWrapper(name), target);
    await chmod(target, 0o755);
  }
  execFileSync("git", ["-C", repo, "config", "core.hooksPath", ".githooks"]);
}

test("commitMessageFromCommand binds -m, --message=, attached -m, and multiple -m", () => {
  assert.equal(commitMessageFromCommand('git commit -m "feat: add index"'), "feat: add index");
  assert.equal(
    commitMessageFromCommand('git commit --message="feat: add index"'),
    "feat: add index",
  );
  assert.equal(commitMessageFromCommand('git commit -m"feat: add index"'), "feat: add index");
  assert.equal(
    commitMessageFromCommand('git commit -m "feat: add index" -m "body"'),
    "feat: add index\n\nbody",
  );
  assert.equal(commitMessageFromCommand("git commit -F message.txt"), null);
  assert.equal(commitMessageFromCommand("git commit"), null);
  assert.equal(commitMessageFromCommand("git commit -C HEAD"), null);
});

test("repositoryOverrideReason rejects repository, index, and hooksPath overrides", () => {
  const rejected = [
    'git -C /tmp/other commit -m "feat: x"',
    'git --git-dir=/tmp/other/.git commit -m "feat: x"',
    'git --git-dir /tmp/other/.git commit -m "feat: x"',
    'git --work-tree=/tmp/other commit -m "feat: x"',
    'GIT_DIR=/tmp/other git commit -m "feat: x"',
    'GIT_WORK_TREE=/tmp/other git commit -m "feat: x"',
    'GIT_INDEX_FILE=/tmp/other/index git commit -m "feat: x"',
    'git -c core.hooksPath=/dev/null commit -m "feat: x"',
    'git -ccore.hooksPath=/dev/null commit -m "feat: x"',
  ];
  for (const command of rejected) {
    assert.match(repositoryOverrideReason(command), /not allowed/, command);
  }
  assert.equal(repositoryOverrideReason('git commit -m "feat: x"'), null);
  assert.equal(repositoryOverrideReason('git -c core.autocrlf=false commit -m "feat: x"'), null);
});

test("pre-commit blocks a FAIL handoff", async () => {
  const repo = await makeRepo();
  try {
    await writeHandoff(repo, 'git commit -m "feat: add index"', { verdict: "FAIL" });
    const result = runHook(repo, "pre-commit");
    assert.equal(result.status, 1);
    assert.match(result.stderr, /no bound PASS evidence/i);
    assert.match(result.stderr, /handoff verdict must be PASS/i);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("commit-msg blocks a FAIL handoff without a receipt", async () => {
  const repo = await makeRepo();
  try {
    const { file } = await writeHandoff(repo, 'git commit -m "feat: add index"', {
      verdict: "FAIL",
    });
    const message = await writeMessage(repo, "feat: add index\n");
    const result = runHook(repo, "commit-msg", [message]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /no bound PASS evidence/i);
    assert.equal(await exists(file), true);
    assert.deepEqual(await receiptFiles(repo), []);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("handoff with a wrong command hash is rejected", async () => {
  const repo = await makeRepo();
  try {
    await writeHandoff(repo, 'git commit -m "feat: add index"', {
      command_hash: sha256('git commit -m "different"'),
    });
    const result = runHook(repo, "pre-commit");
    assert.equal(result.status, 1);
    assert.match(result.stderr, /command hash does not match/i);
    assert.deepEqual(await receiptFiles(repo), []);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("expired, overlong, and future handoffs are rejected", async () => {
  const repo = await makeRepo();
  try {
    const now = Date.now();
    const command = 'git commit -m "feat: add index"';

    await writeHandoff(repo, command, {
      created_at: new Date(now - 30 * 60 * 1000).toISOString(),
      expires_at: new Date(now - 20 * 60 * 1000).toISOString(),
    });
    let result = runHook(repo, "pre-commit");
    assert.equal(result.status, 1);
    assert.match(result.stderr, /expired/i);

    await writeHandoff(repo, command, {
      created_at: new Date(now).toISOString(),
      expires_at: new Date(now + 60 * 60 * 1000).toISOString(),
    });
    result = runHook(repo, "pre-commit");
    assert.equal(result.status, 1);
    assert.match(result.stderr, /lifetime exceeds/i);

    await writeHandoff(repo, command, {
      created_at: new Date(now + 60 * 60 * 1000).toISOString(),
      expires_at: new Date(now + 70 * 60 * 1000).toISOString(),
    });
    result = runHook(repo, "pre-commit");
    assert.equal(result.status, 1);
    assert.match(result.stderr, /created_at is in the future/i);

    await writeHandoff(repo, command, {
      created_at: "not-a-date",
      expires_at: "not-a-date",
    });
    result = runHook(repo, "pre-commit");
    assert.equal(result.status, 1);
    assert.match(result.stderr, /must be timestamps/i);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("handoff without a verdict is rejected", async () => {
  const repo = await makeRepo();
  try {
    await writeHandoff(repo, 'git commit -m "feat: add index"', { verdict: undefined });
    const result = runHook(repo, "pre-commit");
    assert.equal(result.status, 1);
    assert.match(result.stderr, /verdict must be PASS/i);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("FAIL-only dossier blocks pre-commit and commit-msg", async () => {
  const repo = await makeRepo();
  try {
    const failure = await writeDossier(repo, 'git commit -m "feat: add index"', {
      verdict: "FAIL",
      findings: ["missing boundary test at src/index.ts:1"],
    });
    const message = await writeMessage(repo, "feat: add index\n");

    const pre = runHook(repo, "pre-commit");
    assert.equal(pre.status, 1);
    assert.match(pre.stderr, /missing boundary test/i);

    const msg = runHook(repo, "commit-msg", [message]);
    assert.equal(msg.status, 1);
    assert.match(msg.stderr, /missing boundary test/i);

    assert.equal(await exists(failure.dossierPath), true);
    assert.deepEqual(await receiptFiles(repo), []);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("newer FAIL dossier blocks an older PASS dossier", async () => {
  const repo = await makeRepo();
  try {
    const now = Date.now();
    const command = 'git commit -m "feat: add index"';
    const olderPass = await writeDossier(repo, command, { mtimeMs: now - 10_000 });
    const newerFail = await writeDossier(repo, command, {
      verdict: "FAIL",
      findings: ["newer failure at src/index.ts:2"],
      mtimeMs: now - 1_000,
    });
    const message = await writeMessage(repo, "feat: add index\n");

    const pre = runHook(repo, "pre-commit");
    assert.equal(pre.status, 1);
    assert.match(pre.stderr, /newer failure/i);

    const msg = runHook(repo, "commit-msg", [message]);
    assert.equal(msg.status, 1);
    assert.match(msg.stderr, /newer failure/i);

    assert.equal(await exists(olderPass.dossierPath), true);
    assert.equal(await exists(newerFail.dossierPath), true);
    assert.deepEqual(await receiptFiles(repo), []);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("malformed FAIL dossier still blocks an older PASS dossier", async () => {
  const repo = await makeRepo();
  try {
    const now = Date.now();
    const command = 'git commit -m "feat: add index"';
    await writeDossier(repo, command, { mtimeMs: now - 10_000 });
    const malformed = await writeDossier(repo, command, {
      verdict: "FAIL",
      findings: [],
      mtimeMs: now - 1_000,
    });
    const message = await writeMessage(repo, "feat: add index\n");

    const pre = runHook(repo, "pre-commit");
    assert.equal(pre.status, 1);
    assert.match(pre.stderr, /without a usable finding list/i);

    const msg = runHook(repo, "commit-msg", [message]);
    assert.equal(msg.status, 1);
    assert.match(msg.stderr, /without a usable finding list/i);
    assert.equal(await exists(malformed.dossierPath), true);
    assert.deepEqual(await receiptFiles(repo), []);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("FAIL wins an equal-mtime tie against PASS", async () => {
  const repo = await makeRepo();
  try {
    const tie = Date.now() - 1_000;
    const command = 'git commit -m "feat: add index"';
    await writeDossier(repo, command, { mtimeMs: tie });
    await writeDossier(repo, command, {
      verdict: "FAIL",
      findings: ["tie failure at src/index.ts:3"],
      mtimeMs: tie,
    });

    const pre = runHook(repo, "pre-commit");
    assert.equal(pre.status, 1);
    assert.match(pre.stderr, /tie failure/i);
    assert.deepEqual(await receiptFiles(repo), []);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("newest PASS dossier is used and consumed", async () => {
  const repo = await makeRepo();
  try {
    const now = Date.now();
    const older = await writeDossier(repo, 'git commit -m "feat: older"', {
      mtimeMs: now - 10_000,
    });
    const newer = await writeDossier(repo, 'git commit -m "feat: newer"', {
      mtimeMs: now - 1_000,
    });
    const message = await writeMessage(repo, "feat: newer\n");

    assert.equal(runHook(repo, "pre-commit").status, 0);
    const result = runHook(repo, "commit-msg", [message]);
    assert.equal(result.status, 0);
    assert.equal(await exists(newer.dossierPath), false);
    assert.equal(await exists(older.dossierPath), true);

    const receipts = await readReceipts(repo);
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].verdict, "PASS");
    assert.equal(receipts[0].subject_hash, subjectHash("feat: newer"));
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("newer handoff wins over an older PASS dossier and pre-commit does not consume it", async () => {
  const repo = await makeRepo();
  try {
    const dossier = await writeDossier(repo, 'git commit -m "feat: dossier"', {
      mtimeMs: Date.now() - 10_000,
    });
    const { file } = await writeHandoff(repo, 'git commit -m "feat: handoff"');
    const message = await writeMessage(repo, "feat: handoff\n");

    assert.equal(runHook(repo, "pre-commit").status, 0);
    assert.equal(runHook(repo, "pre-commit").status, 0);
    assert.equal(await exists(file), true);

    const result = runHook(repo, "commit-msg", [message]);
    assert.equal(result.status, 0);
    assert.equal(await exists(file), false);
    assert.equal(await exists(dossier.dossierPath), true);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("stale PASS dossier is not evidence", async () => {
  const repo = await makeRepo();
  try {
    const stale = Date.now() - 6 * 60 * 60 * 1000;
    await writeDossier(repo, 'git commit -m "feat: add index"', {
      mtimeMs: stale,
      requestedAt: new Date(stale).toISOString(),
    });
    const result = runHook(repo, "pre-commit");
    assert.equal(result.status, 1);
    assert.match(result.stderr, /no bound PASS evidence/i);
    assert.deepEqual(await receiptFiles(repo), []);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("root commit uses ROOT for the receipt and does not crash", async () => {
  const repo = await makeRepo({ root: true });
  try {
    await writeHandoff(repo, 'git commit -m "feat: root"');
    assert.equal(runHook(repo, "pre-commit").status, 0);

    const message = await writeMessage(repo, "feat: root\n");
    const result = runHook(repo, "commit-msg", [message]);
    assert.equal(result.status, 0);

    const files = await receiptFiles(repo);
    assert.equal(files.length, 1);
    assert.ok((await receiptEntries(repo)).every((file) => !file.endsWith(".tmp")));
    const receipt = JSON.parse(
      await readFile(path.join(repo, stateRoot, "receipts", files[0]), "utf8"),
    );
    assert.equal(receipt.parent, "ROOT");
    assert.equal(receipt.verdict, "PASS");
    assert.equal(receipt.subject_hash, subjectHash("feat: root"));
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("docs-only commits are allowed and receipted without evidence", async () => {
  const repo = await makeRepo();
  try {
    resetToDocs(repo);
    await mkdir(path.join(repo, "docs"), { recursive: true });
    await writeFile(path.join(repo, "docs/guide.md"), "guide\n");
    execFileSync("git", ["-C", repo, "add", "docs/guide.md"]);

    assert.equal(runHook(repo, "pre-commit").status, 0);
    const message = await writeMessage(repo, "docs: add guide\n");
    assert.equal(runHook(repo, "commit-msg", [message]).status, 0);

    const receipts = await readReceipts(repo);
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].verdict, "DOCS");
    assert.equal(receipts[0].subject_hash, subjectHash("docs: add guide"));
    assert.equal(receipts[0].command_hash, null);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("commit-msg accepts -m, --message=, attached -m, and -mfoo forms", async () => {
  const repo = await makeRepo();
  try {
    const cases = [
      ['git commit -m "feat: add index"', "feat: add index\n\nbody\n"],
      ['git commit --message="feat: add index"', "feat: add index\n\nbody\n"],
      ['git commit -m"feat: add index"', "feat: add index\n\nbody\n"],
      ['git commit -m "feat: add index" -m "body"', "feat: add index\n\nbody\n"],
      ["git commit -mfoo", "foo\n"],
    ];

    for (const [command, text] of cases) {
      await writeHandoff(repo, command);
      const message = await writeMessage(repo, text);
      const result = runHook(repo, "commit-msg", [message]);
      assert.equal(result.status, 0, `${command}: ${result.stderr}`);
    }

    const files = await receiptFiles(repo);
    assert.equal(files.length, 2);
    assert.ok((await receiptEntries(repo)).every((file) => !file.endsWith(".tmp")));
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("commit-msg blocks a different subject and keeps the handoff", async () => {
  const repo = await makeRepo();
  try {
    const { file } = await writeHandoff(repo, 'git commit -m "feat: add index"');
    const message = await writeMessage(repo, "feat: something else\n");

    const result = runHook(repo, "commit-msg", [message]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /does not match/i);
    assert.equal(await exists(file), true);
    assert.deepEqual(await receiptFiles(repo), []);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("commit-msg and pre-commit reject -F and editor commits", async () => {
  const repo = await makeRepo();
  try {
    const message = await writeMessage(repo, "feat: add index\n");
    for (const command of ["git commit -F message.txt", "git commit"]) {
      await writeHandoff(repo, command);
      const pre = runHook(repo, "pre-commit");
      assert.equal(pre.status, 1);
      assert.match(pre.stderr, /does not bind a `-m` message/i);

      const msg = runHook(repo, "commit-msg", [message]);
      assert.equal(msg.status, 1);
      assert.match(msg.stderr, /does not bind a `-m` message/i);
    }
    assert.deepEqual(await receiptFiles(repo), []);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("prepare-commit-msg rejects amend, merge, squash, template, and history markers", async () => {
  const repo = await makeRepo();
  try {
    const message = await writeMessage(repo, "feat: add index\n");
    const cases = [
      ["commit", "HEAD"],
      ["merge", ""],
      ["squash", ""],
      ["template", ""],
    ];
    for (const [source, sha] of cases) {
      const result = runHook(repo, "prepare-commit-msg", [message, source, sha]);
      assert.equal(result.status, 1, source);
      assert.match(result.stderr, /history-producing commits are not supported/i);
    }

    for (const marker of [
      "CHERRY_PICK_HEAD",
      "REVERT_HEAD",
      "MERGE_HEAD",
      "AUTO_MERGE",
      "sequencer",
    ]) {
      const target = path.join(repo, ".git", marker);
      if (marker === "sequencer") await mkdir(target, { recursive: true });
      else await writeFile(target, "deadbeef\n");
      const marked = runHook(repo, "prepare-commit-msg", [message, "message", ""]);
      assert.equal(marked.status, 1, marker);
      assert.match(marked.stderr, /history operation is in progress/i);
      await rm(target, { recursive: true, force: true });
    }
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("prepare-commit-msg allows -m and rejects editor commits", async () => {
  const repo = await makeRepo();
  try {
    const message = await writeMessage(repo, "feat: add index\n");
    assert.equal(runHook(repo, "prepare-commit-msg", [message, "message", ""]).status, 0);

    const editor = runHook(repo, "prepare-commit-msg", [message]);
    assert.equal(editor.status, 1);
    assert.match(editor.stderr, /editor commits are not supported/i);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("Git hooks enforce without agent environment markers", async () => {
  const repo = await makeRepo();
  try {
    const env = { ...process.env };
    delete env.OPENCODE;
    delete env.AI_AGENT;
    delete env.AGENT;
    try {
      execFileSync(process.execPath, [hookPath, "pre-commit"], {
        cwd: repo,
        env,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      assert.fail("expected the hook to block an unreviewed commit");
    } catch (error) {
      assert.equal(Number(error.status), 1);
      assert.match(String(error.stderr), /no bound PASS evidence/i);
    }
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("handoff with a repository override is rejected", async () => {
  const repo = await makeRepo();
  try {
    await writeHandoff(repo, 'git -c core.hooksPath=/dev/null commit -m "feat: add index"');
    const result = runHook(repo, "pre-commit");
    assert.equal(result.status, 1);
    assert.match(result.stderr, /core\.hooksPath/i);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("real Git hooks allow reviewed commits, block unreviewed ones, and reject amend", async () => {
  const repo = await makeRepo({ root: true });
  try {
    await installHooks(repo);

    await writeHandoff(repo, 'git commit -m "feat: root"');
    const first = runGitCommit(repo, ["-m", "feat: root"]);
    assert.equal(first.status, 0, first.stderr);
    const firstHead = git(repo, ["rev-parse", "HEAD"]);
    assert.match(firstHead, /^[0-9a-f]{40}$/);

    const firstReceipts = await readReceipts(repo);
    assert.equal(firstReceipts.length, 1);
    assert.equal(firstReceipts[0].parent, "ROOT");
    assert.equal(firstReceipts[0].subject_hash, subjectHash("feat: root"));

    await writeFile(path.join(repo, "src/index.ts"), "export const value = 2;\n");
    execFileSync("git", ["-C", repo, "add", "src/index.ts"]);
    const denied = runGitCommit(repo, ["-m", "feat: second"]);
    assert.notEqual(denied.status, 0);
    assert.match(denied.stderr, /no bound PASS evidence/i);
    assert.equal(git(repo, ["rev-parse", "HEAD"]), firstHead);

    await writeHandoff(repo, 'git commit -m "feat: second"');
    const second = runGitCommit(repo, ["-m", "feat: second"]);
    assert.equal(second.status, 0, second.stderr);
    const secondHead = git(repo, ["rev-parse", "HEAD"]);
    assert.notEqual(secondHead, firstHead);

    const receipts = await readReceipts(repo);
    assert.equal(receipts.length, 2);
    assert.ok(receipts.some((receipt) => receipt.parent === firstHead));

    const amend = runGitCommit(repo, ["--amend", "--no-edit"]);
    assert.notEqual(amend.status, 0);
    assert.match(amend.stderr, /history-producing commits are not supported/i);
    assert.equal(git(repo, ["rev-parse", "HEAD"]), secondHead);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});
