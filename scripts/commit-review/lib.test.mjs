import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  assessCommitCommand,
  computeBinding,
  countSourceLines,
  formatReviewMessage,
  hasNoVerify,
  isDocsOnly,
  isDocumentationPath,
  isGitCommit,
  parseSkipReason,
  sha256,
  splitShellSegments,
  validateDossier,
} from "./lib.mjs";

test("shell splitting respects quoted separators", () => {
  assert.equal(splitShellSegments('git commit -m "feat: a; b"').length, 1);
  assert.equal(splitShellSegments('git add . && git commit -m "feat: a"').length, 2);
});

test("shell splitting exposes single &, backticks, and command substitution", () => {
  assert.equal(splitShellSegments("git commit --dry-run & git commit -m x").length, 2);
  assert.equal(splitShellSegments("git commit --dry-run `git commit -m x`").length, 2);
  const substitution = splitShellSegments("git commit --dry-run $(git commit -m x)");
  assert.equal(substitution.length, 2);
  assert.match(substitution[1], /^git commit/);
  assert.equal(splitShellSegments('git commit -m "fix & $(x) `y`"').length, 1);
});

test("isGitCommit recognizes commit invocations and ignores lookalikes", () => {
  assert.equal(isGitCommit('git commit -m "feat: add API"'), true);
  assert.equal(isGitCommit("git -C /tmp/repo commit -m fix"), true);
  assert.equal(isGitCommit("git commit --amend --no-edit"), true);
  assert.equal(isGitCommit('echo "git commit"'), false);
  assert.equal(isGitCommit("git status"), false);
  assert.equal(isGitCommit("git commit --dry-run"), false);
  assert.equal(isGitCommit("git commit --help"), false);
  assert.equal(isGitCommit('git commit -m "--dry-run"'), true);
  assert.equal(isGitCommit("git commit -am'fix h'"), true);
});

test("assessCommitCommand rejects commit forms the gate cannot bind", () => {
  assert.deepEqual(assessCommitCommand('git commit -m "fix"'), { ok: true });
  assert.equal(assessCommitCommand('git commit -am "fix"').ok, false);
  assert.equal(assessCommitCommand('git commit -na -m "fix"').ok, false);
  assert.equal(assessCommitCommand('git commit -qa -m "fix"').ok, false);
  assert.equal(assessCommitCommand('git commit --all -m "fix"').ok, false);
  assert.equal(assessCommitCommand("git commit --amend --no-edit").ok, false);
  assert.equal(assessCommitCommand("git commit src/App.tsx").ok, false);
  assert.equal(assessCommitCommand("git commit -- src/App.tsx").ok, false);
  assert.equal(assessCommitCommand("git commit --pathspec-from-file=paths.txt -m x").ok, false);
  assert.equal(assessCommitCommand("git commit --pathspec-from-file paths.txt -m x").ok, false);
  assert.equal(assessCommitCommand("git commit --pathspec-from=paths.txt -m x").ok, false);
  assert.equal(assessCommitCommand("git commit --path=paths.txt -m x").ok, false);
  assert.equal(assessCommitCommand("git commit --amen -m x").ok, false);
  assert.equal(assessCommitCommand("git commit --only src/App.tsx -m x").ok, false);
  assert.deepEqual(assessCommitCommand("git commit --allow-empty -m x"), { ok: true });
  assert.deepEqual(assessCommitCommand("git commit --allow-empty-message -m x"), { ok: true });
  assert.deepEqual(assessCommitCommand("git commit --allow-empty-m -m x"), { ok: true });
  assert.deepEqual(assessCommitCommand('git commit -m "--dry-run"'), { ok: true });
  assert.deepEqual(assessCommitCommand('git commit -m "--all"'), { ok: true });
  assert.deepEqual(assessCommitCommand('git commit -m "--amend"'), { ok: true });
  assert.equal(assessCommitCommand("git commit -am'fix h'").ok, false);
  assert.equal(assessCommitCommand("git commit -F message.txt").ok, false);
  assert.equal(assessCommitCommand("git commit").ok, false);
  assert.deepEqual(assessCommitCommand("git commit -mfoo"), { ok: true });
  assert.deepEqual(assessCommitCommand("git commit --dry-run"), { ok: true, skipped: true });
});

test("global Git options with separate values still expose the commit", () => {
  assert.equal(isGitCommit("git --git-dir .git commit -m x"), true);
  assert.equal(isGitCommit("git --work-tree . commit -m x"), true);
  assert.equal(isGitCommit("git -C repo commit -m x"), true);
  assert.deepEqual(assessCommitCommand("git --git-dir .git commit -m x"), { ok: true });
});

test("computeBinding binds the staged diff and hashes it", async () => {
  const repo = await mkdtemp(path.join(os.tmpdir(), "easybangumi-review-"));
  try {
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    execFileSync("git", ["-C", repo, "config", "user.name", "Test"]);
    execFileSync("git", ["-C", repo, "config", "user.email", "test@example.com"]);
    await writeFile(path.join(repo, "index.ts"), "export const value = 1;\n");
    execFileSync("git", ["-C", repo, "add", "index.ts"]);

    const binding = computeBinding(repo, 'git commit -m "feat: add index"');
    assert.equal(binding.branch, "main");
    assert.equal(binding.head, "ROOT");
    assert.match(binding.diffHash, /^[0-9a-f]{64}$/);
    assert.match(binding.commandHash, /^[0-9a-f]{64}$/);
    assert.match(binding.diff, /index\.ts/);
    assert.equal(binding.diffHash, sha256(binding.diff));
    const other = computeBinding(repo, 'git commit -m "feat: different"');
    assert.notEqual(binding.commandHash, other.commandHash);
    assert.equal(binding.commandHash, sha256('git commit -m "feat: add index"'));
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("validateDossier accepts a bound PASS and rejects mismatches", () => {
  const binding = {
    branch: "main",
    head: "a".repeat(40),
    diffHash: "b".repeat(64),
    commandHash: "c".repeat(64),
  };
  const base = {
    schema_version: 1,
    verdict: "PASS",
    branch: binding.branch,
    head: binding.head,
    diff_hash: binding.diffHash,
    command_hash: binding.commandHash,
    findings: [],
    advisories: ["low: consider a smaller helper"],
  };

  assert.deepEqual(validateDossier(base, binding), {
    ok: true,
    verdict: "PASS",
    findings: [],
    advisories: ["low: consider a smaller helper"],
  });

  assert.equal(validateDossier({ ...base, findings: ["high: bug"] }, binding).ok, false);
  assert.equal(validateDossier({ ...base, diff_hash: "d".repeat(64) }, binding).ok, false);
  assert.equal(validateDossier({ ...base, branch: "other" }, binding).ok, false);
  assert.equal(validateDossier({ ...base, head: "e".repeat(40) }, binding).ok, false);
  assert.equal(validateDossier({ ...base, verdict: "FAIL" }, binding).ok, false);
});

test("validateDossier requires findings for FAIL and ignores advisories for PASS", () => {
  const binding = {
    branch: "main",
    head: "a".repeat(40),
    diffHash: "b".repeat(64),
    commandHash: "c".repeat(64),
  };
  const fail = {
    schema_version: 1,
    verdict: "FAIL",
    branch: binding.branch,
    head: binding.head,
    diff_hash: binding.diffHash,
    command_hash: binding.commandHash,
    findings: ["high: missing timeout"],
    advisories: [],
  };
  assert.equal(validateDossier(fail, binding).ok, true);
  assert.equal(validateDossier({ ...fail, findings: [] }, binding).ok, false);
});

test("formatReviewMessage keeps advisories non-blocking", () => {
  const message = formatReviewMessage({
    findings: ["high: missing retry bound"],
    advisories: ["low: rename helper"],
  });
  assert.match(message, /Commit review FAILED/);
  assert.match(message, /Findings \(blocking\)/);
  assert.match(message, /Advisories \(non-blocking\)/);
  assert.match(message, /missing retry bound/);
  assert.match(message, /rename helper/);
});

test("skip path requires --no-verify and an explicit reason", () => {
  assert.equal(hasNoVerify('git commit --no-verify -m "skip"'), true);
  assert.equal(hasNoVerify('git commit -n -m "skip"'), true);
  assert.equal(hasNoVerify('git commit -na -m "skip"'), true);
  assert.equal(hasNoVerify('git commit -m "skip"'), false);
  assert.equal(hasNoVerify('git commit -m "-n"'), false);
  assert.equal(hasNoVerify("git commit -am'fix n'"), false);
  assert.equal(
    parseSkipReason('COMMIT_REVIEW_SKIP_REASON="emergency rollback" git commit --no-verify -m x'),
    "emergency rollback",
  );
  assert.equal(parseSkipReason('git commit --no-verify -m x'), "");
  assert.equal(
    parseSkipReason('git commit --no-verify -m "COMMIT_REVIEW_SKIP_REASON=not-a-waiver"'),
    "",
  );
});

test("source-line counting excludes docs, lockfiles, data, and binary assets", () => {
  const diff = [
    "diff --git a/src/a.ts b/src/a.ts",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "+not-in-a-hunk",
    "@@ -1 +1 @@",
    "+const a = 1",
    "-const old = 1",
    "diff --git a/src/style.css b/src/style.css",
    "--- a/src/style.css",
    "+++ b/src/style.css",
    "+also-not-in-a-hunk",
    "@@ -0,0 +1 @@",
    "+.a { color: red; }",
    "diff --git a/README.md b/README.md",
    "--- a/README.md",
    "+++ b/README.md",
    "@@ -0,0 +1 @@",
    "+docs",
    "diff --git a/package-lock.json b/package-lock.json",
    "--- a/package-lock.json",
    "+++ b/package-lock.json",
    "@@ -0,0 +1 @@",
    "+lock",
    "diff --git a/public/a.png b/public/a.png",
    "Binary files a/public/a.png and b/public/a.png differ",
    "diff --git a/src/c.ts b/src/c.ts",
    "--- a/src/c.ts",
    "+++ b/src/c.ts",
    "+not-in-a-hunk-with-binary",
    "GIT binary patch",
    "+literal 3",
  ].join("\n");
  assert.equal(countSourceLines(diff), 3);
});

test("source-line counting tracks hunk counts and content starting with +++", () => {
  const diff = [
    "diff --git a/src/a.ts b/src/a.ts",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1,1 +1,2 @@",
    "-const old = 1",
    "+const next = 1",
    "+++ content that starts with plus-plus",
    "diff --git a/src/b.ts b/src/b.ts",
    "--- a/src/b.ts",
    "+++ b/src/b.ts",
    "@@ -1 +1 @@",
    "+const b = 1",
  ].join("\n");
  assert.equal(countSourceLines(diff), 4);
});

test("documentation paths are a narrow allowlist", () => {
  assert.equal(isDocumentationPath("docs/architecture/README.md"), true);
  assert.equal(isDocumentationPath("README.md"), true);
  assert.equal(isDocumentationPath("CHANGELOG.md"), true);
  assert.equal(isDocumentationPath("LICENSE"), true);
  assert.equal(isDocumentationPath("src/App.tsx"), false);
  assert.equal(isDocumentationPath("AGENTS.md"), false);
  assert.equal(isDocumentationPath(".opencode/agents/commit-reviewer.md"), false);
  assert.equal(isDocumentationPath("docs/../src/App.tsx"), false);
  assert.equal(isDocsOnly(["docs/a.md", "README.md"]), true);
  assert.equal(isDocsOnly(["docs/a.md", "src/App.tsx"]), false);
});
