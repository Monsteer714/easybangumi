import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  CLOCK_SKEW_MS,
  HANDOFF_FILE,
  MAX_DOSSIER_AGE_MS,
  MAX_HANDOFF_TTL_MS,
  RECEIPT_DIR,
  STATE_DIR,
  commitMessageFromCommand,
  computeBinding,
  formatReviewMessage,
  isDocsOnly,
  repositoryOverrideReason,
  sha256,
  subjectHash,
  validateDossier,
} from "./lib.mjs";

const HISTORY_MARKERS = [
  "CHERRY_PICK_HEAD",
  "REVERT_HEAD",
  "MERGE_HEAD",
  "AUTO_MERGE",
  "sequencer",
];

function fail(lines) {
  console.error(Array.isArray(lines) ? lines.join("\n") : String(lines));
  return 1;
}

function resolveRepoRoot() {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: process.cwd(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    console.error("Commit review gate: not inside a Git worktree.");
    process.exit(2);
  }
}

function runGit(args) {
  return execFileSync("git", ["-C", repoRoot, ...args], {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

/**
 * The first commit has no HEAD. `--verify --quiet` makes this an ordinary
 * empty result instead of an exception or a crash.
 */
function headOrRoot() {
  try {
    const head = execFileSync(
      "git",
      ["-C", repoRoot, "rev-parse", "--verify", "--quiet", "HEAD"],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      },
    ).trim();
    return head || "ROOT";
  } catch {
    return "ROOT";
  }
}

function firstLine(value) {
  return String(value ?? "").split("\n", 1)[0].trim();
}

function timestamp(value) {
  return typeof value === "string" ? Date.parse(value) : Number.NaN;
}

function sameFiles(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right)) return false;
  if (left.length !== right.length) return false;
  return left.every((file, index) => typeof file === "string" && file === right[index]);
}

async function readJsonFile(file) {
  let raw;
  try {
    raw = await readFile(file, "utf8");
  } catch (error) {
    if (error && error.code === "ENOENT") return { ok: false, missing: true };
    return { ok: false, reason: "file is unreadable" };
  }
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false, reason: "file is not valid JSON" };
  }
}

async function writeJsonAtomic(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, {
      encoding: "utf8",
      flag: "wx",
    });
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

function validateHandoff(value, binding, now) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, reason: "handoff is not a JSON object" };
  }
  if (value.schema_version !== 1) {
    return { ok: false, reason: "handoff schema_version must be 1" };
  }
  if (value.verdict !== "PASS") {
    return { ok: false, reason: "handoff verdict must be PASS" };
  }
  for (const field of ["branch", "head", "diff_hash", "command_hash", "command"]) {
    if (typeof value[field] !== "string" || !value[field].trim()) {
      return { ok: false, reason: `handoff ${field} is missing` };
    }
  }
  if (value.branch !== binding.branch) {
    return { ok: false, reason: "handoff branch does not match the current branch" };
  }
  if (value.head !== binding.head) {
    return { ok: false, reason: "handoff HEAD does not match the current HEAD" };
  }
  if (value.diff_hash !== binding.diffHash) {
    return { ok: false, reason: "handoff diff hash does not match the staged diff" };
  }
  if (sha256(value.command) !== value.command_hash) {
    return { ok: false, reason: "handoff command hash does not match the command" };
  }
  const override = repositoryOverrideReason(value.command);
  if (override) {
    return { ok: false, reason: override };
  }
  if (!Array.isArray(value.files) || !value.files.every((file) => typeof file === "string")) {
    return { ok: false, reason: "handoff files must be an array of strings" };
  }
  if (!sameFiles(value.files, binding.files)) {
    return { ok: false, reason: "handoff files do not match the staged files" };
  }

  const created = timestamp(value.created_at);
  const expires = timestamp(value.expires_at);
  if (!Number.isFinite(created) || !Number.isFinite(expires)) {
    return { ok: false, reason: "handoff created_at and expires_at must be timestamps" };
  }
  if (expires <= created) {
    return { ok: false, reason: "handoff expires_at must be after created_at" };
  }
  if (expires - created > MAX_HANDOFF_TTL_MS) {
    return { ok: false, reason: "handoff lifetime exceeds the maximum" };
  }
  if (created > now + CLOCK_SKEW_MS) {
    return { ok: false, reason: "handoff created_at is in the future" };
  }
  if (expires > now + MAX_HANDOFF_TTL_MS + CLOCK_SKEW_MS) {
    return { ok: false, reason: "handoff expires_at is too far in the future" };
  }
  if (expires <= now) {
    return { ok: false, reason: "handoff has expired" };
  }

  return {
    ok: true,
    kind: "handoff",
    verdict: "PASS",
    command: value.command,
    commandHash: value.command_hash,
    message: commitMessageFromCommand(value.command),
    timestamp: created,
  };
}

function dossierBindingMatches(dossier, request) {
  return (
    dossier &&
    typeof dossier === "object" &&
    !Array.isArray(dossier) &&
    dossier.schema_version === 1 &&
    dossier.branch === request.branch &&
    dossier.head === request.head &&
    dossier.diff_hash === request.diff_hash &&
    dossier.command_hash === request.command_hash
  );
}

async function dossierCandidates(binding, now) {
  const root = path.join(repoRoot, STATE_DIR);
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }

  const candidates = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name === "pending" || entry.name === "waivers" || entry.name === "receipts") {
      continue;
    }
    const dir = path.join(root, entry.name);
    const requestRead = await readJsonFile(path.join(dir, "request.json"));
    if (!requestRead.ok || !requestRead.value || typeof requestRead.value !== "object") {
      continue;
    }
    const request = requestRead.value;
    if (request.schema_version !== 1) continue;
    if (typeof request.command !== "string" || !request.command.trim()) continue;
    if (typeof request.command_hash !== "string") continue;
    if (sha256(request.command) !== request.command_hash) continue;
    if (repositoryOverrideReason(request.command)) continue;
    if (request.branch !== binding.branch) continue;
    if (request.head !== binding.head) continue;
    if (request.diff_hash !== binding.diffHash) continue;
    if (!sameFiles(request.files, binding.files)) continue;

    const requestedAt = timestamp(request.requested_at);
    if (!Number.isFinite(requestedAt)) continue;
    if (requestedAt > now + CLOCK_SKEW_MS) continue;
    if (now - requestedAt > MAX_DOSSIER_AGE_MS) continue;

    const dossierPath = path.join(dir, "dossier.json");
    let details;
    try {
      details = await stat(dossierPath);
    } catch {
      continue;
    }
    if (!details.isFile()) continue;
    if (details.mtimeMs > now + CLOCK_SKEW_MS) continue;
    if (now - details.mtimeMs > MAX_DOSSIER_AGE_MS) continue;

    const dossierRead = await readJsonFile(dossierPath);
    if (!dossierRead.ok || !dossierRead.value || typeof dossierRead.value !== "object") {
      continue;
    }
    const dossier = dossierRead.value;
    if (dossier.verdict !== "PASS" && dossier.verdict !== "FAIL") continue;

    const result = validateDossier(dossier, {
      branch: request.branch,
      head: request.head,
      diffHash: request.diff_hash,
      commandHash: request.command_hash,
    });

    if (dossier.verdict === "FAIL") {
      // A FAIL with broken findings still blocks, but only when its binding
      // fields point at this exact review state.
      if (!dossierBindingMatches(dossier, request)) continue;
      candidates.push({
        kind: "dossier",
        verdict: "FAIL",
        findings: result.ok
          ? result.findings
          : ["The reviewer reported FAIL without a usable finding list."],
        advisories: result.ok ? result.advisories : [],
        command: request.command,
        commandHash: request.command_hash,
        message: commitMessageFromCommand(request.command),
        path: dossierPath,
        timestamp: details.mtimeMs,
      });
      continue;
    }

    if (!result.ok) continue;
    candidates.push({
      kind: "dossier",
      verdict: "PASS",
      findings: [],
      advisories: result.advisories,
      command: request.command,
      commandHash: request.command_hash,
      message: commitMessageFromCommand(request.command),
      path: dossierPath,
      timestamp: details.mtimeMs,
    });
  }

  return candidates;
}

/**
 * Select the newest piece of matching evidence. Handoffs and dossiers compete
 * on one timeline so a newer FAIL cannot be hidden behind an older PASS.
 */
async function selectEvidence(binding, now = Date.now()) {
  const candidates = [];
  let handoffIssue = null;

  const handoffPath = path.join(repoRoot, HANDOFF_FILE);
  const handoffRead = await readJsonFile(handoffPath);
  if (handoffRead.ok) {
    const handoff = validateHandoff(handoffRead.value, binding, now);
    if (handoff.ok) {
      candidates.push({ ...handoff, path: handoffPath });
    } else {
      handoffIssue = handoff.reason;
    }
  } else if (!handoffRead.missing) {
    handoffIssue = `handoff ${handoffRead.reason}`;
  }

  candidates.push(...(await dossierCandidates(binding, now)));

  if (candidates.length === 0) {
    return { ok: false, handoffIssue };
  }

  candidates.sort((left, right) => {
    if (right.timestamp !== left.timestamp) return right.timestamp - left.timestamp;
    if (left.verdict === right.verdict) return 0;
    return left.verdict === "FAIL" ? -1 : 1;
  });

  return { ok: true, evidence: candidates[0], handoffIssue };
}

function denyNoEvidence(selection) {
  const lines = [
    "Commit review gate: no bound PASS evidence exists for this staged diff.",
    "Run the commit through OpenCode so the permission hook can review it and write a handoff, then retry the exact command.",
    "A PASS dossier is valid for 5 hours; a handoff is valid for 10 minutes.",
  ];
  if (selection.handoffIssue) {
    lines.push(`Handoff issue: ${selection.handoffIssue}.`);
  }
  return fail(lines);
}

function formatEvidenceFailure(evidence) {
  const findings =
    Array.isArray(evidence.findings) && evidence.findings.length > 0
      ? evidence.findings
      : ["The reviewer reported FAIL without a usable finding list."];
  const advisories = Array.isArray(evidence.advisories) ? evidence.advisories : [];
  return fail(formatReviewMessage({ findings, advisories }));
}

function messageBindingFailure() {
  return fail([
    "Commit review gate: the reviewed command does not bind a `-m` message.",
    "`-F`, `-c`, `-C`, and editor commits are not supported because the Git hook cannot verify their message.",
    'Run a fresh review for a command of the form `git commit -m "..."`.',
  ]);
}

async function writeReceipt(binding, subject, verdict, { commandHash = null, evidence = null } = {}) {
  const parent = headOrRoot();
  const tree = runGit(["write-tree"]);
  const receipt = {
    schema_version: 1,
    verdict,
    branch: binding.branch,
    parent,
    tree,
    subject_hash: subjectHash(subject),
    diff_hash: binding.diffHash,
    files: binding.files,
    command_hash: commandHash,
    evidence,
    created_at: new Date().toISOString(),
  };
  const file = path.join(repoRoot, RECEIPT_DIR, `${parent}-${tree}-${receipt.subject_hash}.json`);
  await writeJsonAtomic(file, receipt);
  return receipt;
}

async function consumeEvidence(evidence) {
  if (!evidence.path) return;
  await rm(evidence.path, { force: true });
}

async function preCommit() {
  const binding = computeBinding(repoRoot, "git commit");
  if (!binding.diff.trim()) return 0;
  if (isDocsOnly(binding.files)) return 0;

  const selection = await selectEvidence(binding);
  if (!selection.ok) return denyNoEvidence(selection);
  if (selection.evidence.verdict !== "PASS") return formatEvidenceFailure(selection.evidence);
  if (!selection.evidence.message) return messageBindingFailure();
  return 0;
}

async function commitMsg(messageFile) {
  const binding = computeBinding(repoRoot, "git commit");
  if (!binding.diff.trim()) return 0;

  let rawMessage;
  try {
    rawMessage = await readFile(messageFile, "utf8");
  } catch {
    return fail("Commit review gate: the commit-msg hook could not read the message file.");
  }
  const subject = firstLine(rawMessage);
  if (!subject) {
    return fail("Commit review gate: the commit message subject is empty.");
  }

  if (isDocsOnly(binding.files)) {
    try {
      await writeReceipt(binding, subject, "DOCS", { evidence: "docs-only" });
    } catch (error) {
      return fail(
        `Commit review gate: could not write the docs receipt: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    return 0;
  }

  const selection = await selectEvidence(binding);
  if (!selection.ok) return denyNoEvidence(selection);
  const evidence = selection.evidence;
  if (evidence.verdict !== "PASS") return formatEvidenceFailure(evidence);
  if (!evidence.message) return messageBindingFailure();

  const reviewedSubject = firstLine(evidence.message);
  if (!reviewedSubject) {
    return fail("Commit review gate: the reviewed command has an empty subject.");
  }
  if (reviewedSubject !== subject) {
    return fail([
      "Commit review gate: the commit message subject does not match the reviewed command.",
      `Reviewed subject: ${JSON.stringify(reviewedSubject)}`,
      `Provided subject: ${JSON.stringify(subject)}`,
      "Retry the exact reviewed command, or run a fresh review for the new message.",
    ]);
  }

  try {
    await writeReceipt(binding, subject, "PASS", {
      commandHash: evidence.commandHash,
      evidence: evidence.kind,
    });
  } catch (error) {
    return fail(
      `Commit review gate: could not write the PASS receipt: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  await consumeEvidence(evidence);
  return 0;
}

async function historyMarker() {
  for (const marker of HISTORY_MARKERS) {
    let gitPath;
    try {
      gitPath = runGit(["rev-parse", "--git-path", marker]);
    } catch {
      continue;
    }
    const target = path.resolve(repoRoot, gitPath);
    try {
      await stat(target);
      return marker;
    } catch {
      // The marker is absent.
    }
  }
  return null;
}

/**
 * Reject history-producing commits and editor commits that Git exposes to
 * prepare-commit-msg.
 *
 * Git reports both `-m` and `-F` as source "message" with no marker, so this
 * hook cannot distinguish them. A handoff for `-F` is unusable because
 * commit-msg requires a reviewed `-m` message, and the OpenCode permission hook
 * rejects `-F` before Git runs. A terminal agent that bypasses the permission
 * hook is covered only after the pre-push check is added.
 *
 * Git reports `--amend -m` as source "message" with no marker too. The
 * permission hook rejects `--amend` first; the pre-push check is the remaining
 * backstop for a terminal bypass.
 */
async function prepareCommitMsg(source, sourceSha) {
  const normalizedSource = String(source ?? "").trim();
  const normalizedSha = String(sourceSha ?? "").trim();

  if (normalizedSha) {
    return fail([
      "Commit review gate: history-producing commits are not supported.",
      `Git supplied the source commit ${normalizedSha} for ${normalizedSource || "an unknown source"}.`,
      "Amend, cherry-pick, revert, and merge commits must be performed outside the agent workflow.",
    ]);
  }

  if (!normalizedSource) {
    return fail([
      "Commit review gate: editor commits are not supported.",
      "Only a plain `git commit -m \"...\"` command binds a reviewed message.",
      "Re-run the reviewed command with `-m`.",
    ]);
  }

  if (normalizedSource !== "message") {
    return fail([
      "Commit review gate: history-producing commits are not supported.",
      `Git supplied prepare-commit-msg source "${normalizedSource}".`,
      "Amend, cherry-pick, revert, and merge commits must be performed outside the agent workflow.",
    ]);
  }

  const marker = await historyMarker();
  if (marker) {
    return fail([
      "Commit review gate: a history operation is in progress.",
      `Git marker ${marker} is present, so amend, cherry-pick, revert, and merge commits are blocked.`,
      "Finish or abort the operation outside the agent workflow.",
    ]);
  }

  return 0;
}

const mode = process.argv[2] ?? "";

const repoRoot = resolveRepoRoot();

let exitCode = 2;
try {
  if (mode === "pre-commit") {
    exitCode = await preCommit();
  } else if (mode === "commit-msg") {
    const messageFile = process.argv[3];
    if (!messageFile) {
      console.error("Commit review gate: commit-msg hook requires the message file path.");
      exitCode = 1;
    } else {
      exitCode = await commitMsg(messageFile);
    }
  } else if (mode === "prepare-commit-msg") {
    exitCode = await prepareCommitMsg(process.argv[4] ?? "", process.argv[5] ?? "");
  } else {
    console.error(`Commit review gate: unknown hook "${mode}".`);
  }
} catch (error) {
  console.error(
    `Commit review gate failed: ${error instanceof Error ? error.message : String(error)}`,
  );
  exitCode = 1;
}
process.exit(exitCode);
