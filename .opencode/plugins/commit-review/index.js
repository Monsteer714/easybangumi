import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  HANDOFF_FILE,
  HANDOFF_TTL_MS,
  MAX_DIFF_BYTES,
  MAX_DOSSIER_AGE_MS,
  MAX_SOURCE_LINES,
  REVIEW_AGENT,
  STATE_DIR,
  assessCommitCommand,
  buildPrompt,
  computeBinding,
  countSourceLines,
  formatReviewMessage,
  gitCommitInvocations,
  hasNoVerify,
  isDocsOnly,
  parseSkipReason,
  repositoryOverrideReason,
  sha256,
  shellWords,
  splitShellSegments,
  validateDossier,
} from "../../../scripts/commit-review/lib.mjs";

const PENDING_TTL_MS = 10 * 60 * 1000;
const SPLIT_WAIVER_TTL_MS = 30 * 60 * 1000;
const WAIVER_DIR = path.join(STATE_DIR, "waivers");
const PENDING_DIR = path.join(STATE_DIR, "pending");

function deny(event, message) {
  event.effect = "deny";
  event.message = message;
}

async function recordWaiver(repoRoot, kind, reason, binding, extra = {}) {
  const waiversDir = path.join(repoRoot, WAIVER_DIR);
  const waiverPath = path.join(
    waiversDir,
    `${kind}-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}.json`,
  );
  await mkdir(waiversDir, { recursive: true });
  const record = {
    schema_version: 1,
    kind,
    reason,
    branch: binding?.branch ?? "unknown",
    head: binding?.head ?? "unknown",
    diff_hash: binding?.diffHash ?? "",
    command_hash: binding?.commandHash ?? "",
    files: binding?.files ?? [],
    created_at: new Date().toISOString(),
    ...extra,
  };
  await writeFile(waiverPath, `${JSON.stringify(record, null, 2)}\n`, "utf8");
  return path.relative(repoRoot, waiverPath);
}

async function findMatchingDossier(repoRoot, binding) {
  const root = path.join(repoRoot, STATE_DIR);
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return null;
  }

  const matches = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name === "pending" || entry.name === "waivers" || entry.name === "receipts") {
      continue;
    }
    const dir = path.join(root, entry.name);
    const requestPath = path.join(dir, "request.json");
    const dossierPath = path.join(dir, "dossier.json");
    try {
      const [requestRaw, raw, details] = await Promise.all([
        readFile(requestPath, "utf8"),
        readFile(dossierPath, "utf8"),
        stat(dossierPath),
      ]);
      if (Date.now() - details.mtimeMs > MAX_DOSSIER_AGE_MS) continue;
      const request = JSON.parse(requestRaw);
      if (!request || typeof request.command !== "string" || !request.command.trim()) continue;
      if (request.command_hash !== sha256(request.command)) continue;
      if (request.branch !== binding.branch) continue;
      if (request.head !== binding.head) continue;
      if (request.diff_hash !== binding.diffHash) continue;
      if (repositoryOverrideReason(request.command)) continue;
      const requestedAt = Date.parse(request.requested_at);
      if (!Number.isFinite(requestedAt)) continue;
      if (Date.now() - requestedAt > MAX_DOSSIER_AGE_MS) continue;
      if (!Array.isArray(request.files) || request.files.length !== binding.files.length) {
        continue;
      }
      if (request.files.some((file, index) => file !== binding.files[index])) continue;
      const dossier = JSON.parse(raw);
      const result = validateDossier(dossier, {
        ...binding,
        commandHash: request.command_hash,
      });
      if (!result.ok) {
        // A FAIL bound to this staged diff must block even when its findings
        // are missing or malformed. The Git hook applies the same rule.
        const boundToRequest =
          dossier &&
          dossier.branch === request.branch &&
          dossier.head === request.head &&
          dossier.diff_hash === request.diff_hash &&
          dossier.command_hash === request.command_hash;
        if (dossier?.verdict === "FAIL" && boundToRequest) {
          matches.push({
            dossierPath,
            result: {
              ok: true,
              verdict: "FAIL",
              findings: ["The reviewer reported FAIL without a usable finding list."],
              advisories: [],
            },
            mtime: details.mtimeMs,
            commandMatches: request.command_hash === binding.commandHash,
          });
        }
        continue;
      }
      matches.push({
        dossierPath,
        result,
        mtime: details.mtimeMs,
        commandMatches: request.command_hash === binding.commandHash,
      });
    } catch {
      // A missing, unreadable, or malformed dossier is not evidence.
    }
  }

  matches.sort((left, right) => {
    if (right.mtime !== left.mtime) return right.mtime - left.mtime;
    if (left.result.verdict === right.result.verdict) return 0;
    return left.result.verdict === "FAIL" ? -1 : 1;
  });
  const newest = matches[0];
  if (!newest) return null;
  // A newer FAIL applies to the staged diff even when it was produced for a
  // different command. A PASS must still bind the exact command being retried.
  if (newest.result.verdict === "FAIL") return newest;
  if (!newest.commandMatches) return null;
  return newest;
}

async function writeHandoff(repoRoot, command, binding) {
  const file = path.join(repoRoot, HANDOFF_FILE);
  const now = Date.now();
  const handoff = {
    schema_version: 1,
    verdict: "PASS",
    branch: binding.branch,
    head: binding.head,
    diff_hash: binding.diffHash,
    command_hash: binding.commandHash,
    command,
    files: binding.files,
    created_at: new Date(now).toISOString(),
    expires_at: new Date(now + HANDOFF_TTL_MS).toISOString(),
  };
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(handoff, null, 2)}\n`, {
      encoding: "utf8",
      flag: "wx",
    });
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
  return { file, handoff };
}

async function findSplitWaiver(repoRoot, binding) {
  const dir = path.join(repoRoot, WAIVER_DIR);
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    try {
      const [raw, details] = await Promise.all([
        readFile(path.join(dir, entry.name), "utf8"),
        stat(path.join(dir, entry.name)),
      ]);
      if (Date.now() - details.mtimeMs > SPLIT_WAIVER_TTL_MS) continue;
      const waiver = JSON.parse(raw);
      if (waiver.kind !== "split") continue;
      if (
        waiver.branch === binding.branch &&
        waiver.head === binding.head &&
        waiver.diff_hash === binding.diffHash &&
        waiver.command_hash === binding.commandHash
      ) {
        return waiver;
      }
    } catch {
      // Ignore malformed waiver records.
    }
  }
  return null;
}

async function writeReviewTask(repoRoot, binding, command, { oversized = false } = {}) {
  const runId = `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
  const runDir = path.join(repoRoot, STATE_DIR, runId);
  const diffPath = path.join(runDir, "diff.patch");
  const requestPath = path.join(runDir, "request.json");
  const dossierPath = path.join(runDir, "dossier.json");
  const taskPath = path.join(runDir, "task.md");

  await mkdir(runDir, { recursive: true });
  await writeFile(diffPath, binding.diff, "utf8");

  const request = {
    schema_version: 1,
    run_id: runId,
    repo_root: repoRoot,
    branch: binding.branch,
    head: binding.head,
    command,
    command_hash: binding.commandHash,
    diff_hash: binding.diffHash,
    diff_path: path.relative(repoRoot, diffPath),
    dossier_path: path.relative(repoRoot, dossierPath),
    diff_bytes: Buffer.byteLength(binding.diff, "utf8"),
    files: binding.files,
    oversized,
    requested_at: new Date().toISOString(),
  };
  await writeFile(requestPath, `${JSON.stringify(request, null, 2)}\n`, "utf8");

  const prompt = buildPrompt({
    requestPath: path.relative(repoRoot, requestPath),
    diffPath: path.relative(repoRoot, diffPath),
    dossierPath: path.relative(repoRoot, dossierPath),
    binding,
    oversized,
  });
  await writeFile(taskPath, prompt, "utf8");

  return {
    runDir,
    taskPath: path.relative(repoRoot, taskPath),
    dossierPath: path.relative(repoRoot, dossierPath),
  };
}

function handoffMessage(review) {
  return [
    "Commit review required before this commit.",
    "",
    `1. Read ${review.taskPath}.`,
    `2. Send its contents to the ${REVIEW_AGENT} subagent (subagent tool, agent "${REVIEW_AGENT}").`,
    "3. After the reviewer writes PASS, retry the exact same commit command.",
    "",
    "The gate consumes a PASS once. A FAIL returns findings; fix them, stage the changes, and retry.",
    `Dossier: ${review.dossierPath}`,
  ].join("\n");
}

async function writePendingSplitRequest(repoRoot, binding, command) {
  const id = `split-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
  const dir = path.join(repoRoot, PENDING_DIR, id);
  const diffPath = path.join(dir, "diff.patch");
  const requestPath = path.join(dir, "request.json");
  await mkdir(dir, { recursive: true });
  await writeFile(diffPath, binding.diff, "utf8");
  const request = {
    schema_version: 1,
    id,
    repo_root: repoRoot,
    branch: binding.branch,
    head: binding.head,
    command,
    command_hash: binding.commandHash,
    diff_hash: binding.diffHash,
    diff_path: path.relative(repoRoot, diffPath),
    diff_bytes: Buffer.byteLength(binding.diff, "utf8"),
    files: binding.files,
    created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + PENDING_TTL_MS).toISOString(),
  };
  await writeFile(requestPath, `${JSON.stringify(request, null, 2)}\n`, "utf8");
  return { id, dir, requestPath };
}

async function readPendingSplitRequest(repoRoot, id) {
  if (!/^split-[a-z0-9-]+$/.test(id)) {
    return { ok: false, reason: "invalid waiver id" };
  }
  const dir = path.join(repoRoot, PENDING_DIR, id);
  try {
    const request = JSON.parse(await readFile(path.join(dir, "request.json"), "utf8"));
    if (request.id !== id) return { ok: false, reason: "waiver id mismatch" };
    if (Date.parse(request.expires_at) < Date.now()) {
      return { ok: false, reason: "waiver request expired" };
    }
    return { ok: true, request, dir };
  } catch {
    return { ok: false, reason: "waiver request not found" };
  }
}

function splitPromptMessage(id, diffBytes, sourceLines) {
  const reasons = [];
  if (diffBytes > MAX_DIFF_BYTES) {
    reasons.push(`the staged diff is ${diffBytes.toLocaleString("en-US")} bytes, above the ${MAX_DIFF_BYTES.toLocaleString("en-US")}-byte cap`);
  }
  const sourceNote =
    sourceLines > MAX_SOURCE_LINES
      ? `Source lines: ${sourceLines.toLocaleString("en-US")}; this is a non-blocking guideline, not a split reason.`
      : "";
  return [
    `Commit review gate: ${reasons.join("; ") || "the staged diff is too large"}. This exceeds the 512 KiB split threshold.`,
    sourceNote,
    "",
    "Option A: split the commit into smaller commits and review each one.",
    "Option B: have the user send this prompt to waive the split check for this exact diff:",
    "",
    `  /commit-review waive split ${id} <one-line reason>`,
    "",
    `The request expires in 10 minutes. It skips only the split check; the independent review still runs.`,
  ]
    .filter(Boolean)
    .join("\n");
}

const COMMIT_WRAPPERS = new Set([
  "bash",
  "sh",
  "zsh",
  "dash",
  "fish",
  "env",
  "sudo",
  "doas",
  "command",
  "exec",
  "nohup",
  "time",
  "nice",
  "stdbuf",
  "timeout",
  "eval",
  "xargs",
]);

/**
 * Reject unquoted shell operators, command substitutions, and redirections.
 * Double-quoted `$(...)` and backticks still execute, so they are unsafe too.
 * Single-quoted content is literal and remains allowed in commit messages.
 */
function hasUnsafeShellSyntax(command) {
  let quote = null;
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index];
    if (quote === "'") {
      if (char === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      if (char === '"') {
        quote = null;
        continue;
      }
      if (char === "\\") {
        index += 1;
        continue;
      }
      if (char === "`" || (char === "$" && command[index + 1] === "(")) return true;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (";&|`$()<>\\\n\r".includes(char)) return true;
  }
  return false;
}

/**
 * The permission hook intentionally supports one narrow form: a plain
 * `git commit ...`. Anything that can hide a second command is denied rather
 * than parsed. This keeps the host gate fail-closed; the installed Git hooks
 * are authoritative for the actual commit.
 */
function normalizeIntent(command) {
  return command
    .replace(/\\\r?\n/g, " ")
    .replace(/\\/g, "")
    .replace(/['"]/g, "");
}

function looksLikeCommitCommand(command) {
  if (typeof command !== "string") return false;
  const normalized = normalizeIntent(command);
  const mentionsCommit = () => /\bgit\b[\s\S]*\bcommit\b/.test(normalized);
  if (hasUnsafeShellSyntax(command)) return mentionsCommit();

  const words = shellWords(command);
  let start = 0;
  while (start < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[start])) {
    start += 1;
  }
  if (start >= words.length) return false;

  const rawFirst = words[start];
  if (rawFirst === "!") return mentionsCommit();
  const pathFirst = rawFirst.split("/").pop();
  if (pathFirst === "git") {
    let scan = start + 1;
    let sawGlobal = false;
    while (scan < words.length) {
      const arg = words[scan];
      if (
        arg === "-C" ||
        arg === "-c" ||
        arg === "--git-dir" ||
        arg === "--work-tree" ||
        arg === "--namespace" ||
        arg === "--config-env"
      ) {
        sawGlobal = true;
        scan += 2;
        continue;
      }
      if (
        arg.startsWith("--git-dir=") ||
        arg.startsWith("--work-tree=") ||
        arg.startsWith("--namespace=") ||
        arg.startsWith("--config-env=")
      ) {
        sawGlobal = true;
        scan += 1;
        continue;
      }
      if (arg.startsWith("-")) {
        sawGlobal = true;
        scan += 1;
        continue;
      }
      break;
    }
    if (sawGlobal) return true;
    return words[scan] === "commit";
  }
  if (COMMIT_WRAPPERS.has(pathFirst)) return mentionsCommit();
  return false;
}

function isPlainCommitCommand(command) {
  if (hasUnsafeShellSyntax(command)) return false;
  const words = shellWords(command);
  let start = 0;
  while (start < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[start])) {
    if (!words[start].startsWith("COMMIT_REVIEW_SKIP_REASON=")) return false;
    start += 1;
  }
  const args = words.slice(start);
  if (args.length < 2 || args[0] !== "git" || args[1] !== "commit") return false;
  let hasMessage = false;
  let skipped = false;
  for (let index = 2; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "-m" || arg === "--message") {
      index += 1;
      if (index >= args.length) return false;
      hasMessage = true;
      continue;
    }
    if (arg.startsWith("--message=") || (arg.startsWith("-m") && arg.length > 2)) {
      hasMessage = true;
      continue;
    }
    if (arg === "--allow-empty" || arg === "--allow-empty-message") continue;
    if (arg === "--no-verify") continue;
    if (arg === "--dry-run" || arg === "--help" || arg === "-h") {
      skipped = true;
      continue;
    }
    return false;
  }
  return hasMessage || skipped;
}

async function gateCommit(event, command, repoRoot) {
  const override = repositoryOverrideReason(command);
  if (override) {
    return deny(
      event,
      `Commit review gate: ${override}. Run one plain \`git commit -m ...\` from the repository root.`,
    );
  }

  if (hasNoVerify(command)) {
    const reason = parseSkipReason(command);
    if (!reason) {
      return deny(
        event,
        [
          "Commit review skip requires an explicit reason.",
          "",
          "Retry with:",
          '  COMMIT_REVIEW_SKIP_REASON="why this commit must skip review" git commit --no-verify ...',
          "",
          "The skip is recorded under .agents/state/commit-review/waivers/.",
        ].join("\n"),
      );
    }
    let binding = null;
    try {
      binding = computeBinding(repoRoot, command);
    } catch {
      // A skip is still recorded when the diff cannot be bound.
    }
    const waiver = await recordWaiver(repoRoot, "skip", reason, binding, {
      source: "command",
    });
    console.log(`[commit-review] SKIP (${reason}) waiver=${waiver}`);
    return;
  }

  const assessment = assessCommitCommand(command);
  if (!assessment.ok) {
    return deny(event, `Commit review gate: ${assessment.reason}`);
  }
  if (assessment.skipped) return;

  let binding;
  try {
    binding = computeBinding(repoRoot, command);
  } catch (error) {
    return deny(
      event,
      `Commit review gate could not read the staged diff: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  if (!binding.diff.trim()) return;

  if (isDocsOnly(binding.files)) {
    const waiver = await recordWaiver(
      repoRoot,
      "docs",
      "documentation-only commit",
      binding,
      { source: "automatic" },
    );
    console.log(`[commit-review] DOCS waiver=${waiver} files=${binding.files.length}`);
    return;
  }

  const diffBytes = Buffer.byteLength(binding.diff, "utf8");
  const sourceLines = countSourceLines(binding.diff);
  // The source-line budget is a non-blocking guideline. Only the total diff
  // size remains a hard split threshold.
  const oversized = diffBytes > MAX_DIFF_BYTES;
  if (sourceLines > MAX_SOURCE_LINES) {
    console.log(
      `[commit-review] WARN source lines ${sourceLines} exceed the ${MAX_SOURCE_LINES} guideline (non-blocking)`,
    );
  }

  const existing = await findMatchingDossier(repoRoot, binding);
  if (existing) {
    if (existing.result.verdict === "PASS") {
      // Write the handoff before removing the dossier. If the atomic write
      // fails, the outer catch denies and the dossier remains as evidence.
      const handoff = await writeHandoff(repoRoot, command, binding);
      await rm(existing.dossierPath, { force: true }).catch(() => {});
      console.log(
        `[commit-review] PASS for ${binding.branch}@${binding.head.slice(0, 7)} ` +
          `(${existing.result.advisories.length} advisory(ies)) ` +
          `handoff=${path.relative(repoRoot, handoff.file)}`,
      );
      return;
    }
    return deny(event, formatReviewMessage(existing.result));
  }

  if (oversized) {
    const waiver = await findSplitWaiver(repoRoot, binding);
    if (!waiver) {
      const pending = await writePendingSplitRequest(repoRoot, binding, command);
      return deny(event, splitPromptMessage(pending.id, diffBytes, sourceLines));
    }
  }

  const review = await writeReviewTask(repoRoot, binding, command, { oversized });
  return deny(event, handoffMessage(review));
}

async function handleWaiverPrompt(event, ctx) {
  const text = event.prompt?.text ?? "";
  const match = text.match(/^\s*\/?commit-review\s+waive\s+split\s+(\S+)\s+(.+?)\s*$/is);
  if (!match) return;

  const [, id, rawReason] = match;
  const reason = rawReason.trim();
  const repoRoot = ctx.location?.directory;
  if (!repoRoot) return;
  if (reason.length < 3) {
    event.prompt.text = "Split waiver rejected: include a one-line reason after the waiver id.";
    return;
  }

  const pending = await readPendingSplitRequest(repoRoot, id);
  if (!pending.ok) {
    event.prompt.text = `Split waiver ${id} is not available: ${pending.reason}. Retry the commit to create a new request.`;
    return;
  }

  let binding;
  try {
    binding = computeBinding(repoRoot, pending.request.command);
  } catch (error) {
    event.prompt.text =
      "Split waiver rejected: the staged diff cannot be read. Retry the commit to create a new request.\n" +
      `${error instanceof Error ? error.message : String(error)}`;
    return;
  }
  if (
    binding.branch !== pending.request.branch ||
    binding.head !== pending.request.head ||
    binding.diffHash !== pending.request.diff_hash ||
    binding.commandHash !== pending.request.command_hash
  ) {
    event.prompt.text =
      "Split waiver rejected: the staged diff or commit command changed. Retry the commit to create a new request.";
    return;
  }

  const waiver = await recordWaiver(repoRoot, "split", reason, binding, {
    source: "user-prompt",
    pending_id: id,
  });
  await rm(pending.dir, { recursive: true, force: true }).catch(() => {});
  event.metadata = {
    ...(event.metadata ?? {}),
    commitReviewWaiver: { id, kind: "split", path: waiver },
  };
  event.prompt.text = [
    `Split waiver ${id} recorded for the staged diff.`,
    "",
    "Retry the exact commit command:",
    "",
    `  ${pending.request.command}`,
    "",
    "The independent review still runs. The gate will hand off the review task.",
  ].join("\n");
}

export default {
  id: "commit-review",
  async setup(ctx) {
    await ctx.permission.hook("evaluate", async (event) => {
      if (event.action !== "shell") return;
      if (event.agent === REVIEW_AGENT) return;

      const resources = event.resources ?? [];
      const intentResources = resources.filter((resource) => looksLikeCommitCommand(resource));
      if (intentResources.length === 0) return;
      if (resources.length !== 1 || intentResources.length !== 1) {
        deny(
          event,
          "Commit review gate: commit-like commands must be exactly one plain `git commit` resource. Shell wrappers, substitutions, environment prefixes, and compound commands are not supported.",
        );
        return;
      }

      const command = intentResources[0];
      const repoRoot = ctx.location?.directory;
      if (!repoRoot) {
        deny(event, "Commit review gate: the OpenCode location has no directory.");
        return;
      }

      try {
        // The explicit emergency skip path is checked before the strict form
        // allowlist so `-a`/other forms can still be skipped with a reason.
        if (hasNoVerify(command)) {
          await gateCommit(event, command, repoRoot);
          return;
        }
        if (!isPlainCommitCommand(command)) {
          const assessment = assessCommitCommand(command);
          const reason =
            !assessment.ok && assessment.reason !== "not a git commit command"
              ? assessment.reason
              : "Only one plain `git commit -m ...` command is supported; shell wrappers, substitutions, environment prefixes, global Git options, and history commands are not supported.";
          deny(event, `Commit review gate: ${reason}`);
          return;
        }
        if (splitShellSegments(command).length !== 1 || gitCommitInvocations(command).length !== 1) {
          deny(
            event,
            "Commit review gate: a commit must be the only command in its shell request. Stage files first, then run a plain `git commit -m ...`.",
          );
          return;
        }

        await gateCommit(event, command, repoRoot);
      } catch (error) {
        deny(
          event,
          "Commit review gate failed: " +
            `${error instanceof Error ? error.message : String(error)}. ` +
            "Fix the gate or use the explicit skip path.",
        );
      }
    });

    await ctx.session.hook("prompt", async (event) => {
      try {
        await handleWaiverPrompt(event, ctx);
      } catch (error) {
        event.prompt.text =
          "Commit review waiver failed: " +
          `${error instanceof Error ? error.message : String(error)}. ` +
          "Retry the waiver prompt or use the explicit skip path.";
      }
    });
  },
};
