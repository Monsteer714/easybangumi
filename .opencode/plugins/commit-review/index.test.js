import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import plugin from "./index.js";
import { computeBinding, sha256 } from "../../../scripts/commit-review/lib.mjs";

async function makeRepoWith(files) {
  const repo = await mkdtemp(path.join(os.tmpdir(), "easybangumi-plugin-"));
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  execFileSync("git", ["-C", repo, "config", "user.name", "Test"]);
  execFileSync("git", ["-C", repo, "config", "user.email", "test@example.com"]);
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(repo, name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  execFileSync("git", ["-C", repo, "add", "."]);
  return repo;
}

async function makeRepo() {
  return makeRepoWith({ "src/index.ts": "export const value = 1;\n" });
}

async function setup(repo) {
  let permission;
  let prompt;
  const ctx = {
    location: { directory: repo },
    permission: {
      hook: async (name, callback) => {
        assert.equal(name, "evaluate");
        permission = callback;
      },
    },
    session: {
      hook: async (name, callback) => {
        assert.equal(name, "prompt");
        prompt = callback;
      },
    },
  };
  await plugin.setup(ctx);
  return { permission, prompt };
}

function commitEvent() {
  return {
    action: "shell",
    agent: "build",
    sessionID: "ses_parent",
    resources: ['git commit -m "feat: add index"'],
    effect: "allow",
  };
}

async function latestRun(repo) {
  const root = path.join(repo, ".agents/state/commit-review");
  const entries = await readdir(root, { withFileTypes: true });
  const runs = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name === "pending" || entry.name === "waivers") continue;
    try {
      await readFile(path.join(root, entry.name, "request.json"));
      runs.push(entry.name);
    } catch {
      // Not a review run.
    }
  }
  runs.sort();
  const run = runs.at(-1);
  assert.ok(run, "expected a review run directory");
  const request = JSON.parse(await readFile(path.join(root, run, "request.json"), "utf8"));
  return { run, root, request, dir: path.join(root, run) };
}

async function latestWaiver(repo) {
  const dir = path.join(repo, ".agents/state/commit-review/waivers");
  const files = (await readdir(dir)).filter((file) => file.endsWith(".json")).sort();
  assert.ok(files.length > 0, "expected a waiver record");
  return JSON.parse(await readFile(path.join(dir, files.at(-1)), "utf8"));
}

async function writeDossier(repo, overrides = {}) {
  const { run, request, dir } = await latestRun(repo);
  const dossier = {
    schema_version: 1,
    verdict: "PASS",
    branch: request.branch,
    head: request.head,
    diff_hash: request.diff_hash,
    command_hash: request.command_hash,
    findings: [],
    advisories: [],
    reviewed_files: ["src/index.ts"],
    ...overrides,
  };
  await writeFile(path.join(dir, "dossier.json"), JSON.stringify(dossier, null, 2));
  return { run, dossier, dir };
}

async function writeFailDossier(
  repo,
  command,
  { findings = ["high: newer FAIL must beat an older PASS"], mtimeOffset = 1_000 } = {},
) {
  const root = path.join(repo, ".agents/state/commit-review");
  const run = `manual-fail-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const dir = path.join(root, run);
  await mkdir(dir, { recursive: true });
  const binding = computeBinding(repo, command);
  const request = {
    schema_version: 1,
    run_id: run,
    repo_root: repo,
    branch: binding.branch,
    head: binding.head,
    command,
    command_hash: binding.commandHash,
    diff_hash: binding.diffHash,
    diff_path: "",
    dossier_path: "",
    diff_bytes: 0,
    files: binding.files,
    oversized: false,
    requested_at: new Date().toISOString(),
  };
  await writeFile(path.join(dir, "request.json"), `${JSON.stringify(request, null, 2)}\n`);
  const dossier = {
    schema_version: 1,
    verdict: "FAIL",
    branch: binding.branch,
    head: binding.head,
    diff_hash: binding.diffHash,
    command_hash: binding.commandHash,
    findings,
    advisories: [],
    reviewed_files: binding.files,
  };
  const dossierPath = path.join(dir, "dossier.json");
  await writeFile(dossierPath, `${JSON.stringify(dossier, null, 2)}\n`);
  // Force the newest-evidence comparison to be deterministic even on a
  // filesystem with coarse mtime resolution.
  await utimes(dossierPath, new Date(), new Date(Date.now() + mtimeOffset));
  return { dir, request, binding, dossierPath };
}

test("first commit is denied with a reviewer task", async () => {
  const repo = await makeRepo();
  try {
    const hooks = await setup(repo);
    const event = commitEvent();
    await hooks.permission(event);
    assert.equal(event.effect, "deny");
    assert.match(event.message, /Commit review required/);
    assert.match(event.message, /commit-reviewer/);
    assert.match(event.message, /task\.md/);

    const { dir, request } = await latestRun(repo);
    const task = await readFile(path.join(dir, "task.md"), "utf8");
    const diff = await readFile(path.join(dir, "diff.patch"), "utf8");
    assert.match(task, /independent commit reviewer/);
    assert.ok(task.includes(request.diff_hash));
    assert.match(diff, /src\/index\.ts/);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("a bound PASS is consumed once and allows the retry", async () => {
  const repo = await makeRepo();
  try {
    const hooks = await setup(repo);
    const first = commitEvent();
    await hooks.permission(first);
    assert.equal(first.effect, "deny");
    await writeDossier(repo);

    const retry = commitEvent();
    await hooks.permission(retry);
    assert.equal(retry.effect, "allow");

    const handoff = JSON.parse(
      await readFile(path.join(repo, ".agents/state/commit-review/handoff.json"), "utf8"),
    );
    assert.equal(handoff.schema_version, 1);
    assert.equal(handoff.verdict, "PASS");
    assert.equal(handoff.command, 'git commit -m "feat: add index"');
    assert.equal(handoff.command_hash, sha256(handoff.command));
    assert.ok(Date.parse(handoff.expires_at) > Date.now());

    const again = commitEvent();
    await hooks.permission(again);
    assert.equal(again.effect, "deny");
    assert.match(again.message, /Commit review required/);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("a newer FAIL dossier blocks an older PASS", async () => {
  const repo = await makeRepo();
  try {
    const hooks = await setup(repo);
    const first = commitEvent();
    await hooks.permission(first);
    await writeDossier(repo);
    await writeFailDossier(repo, 'git commit -m "feat: different command"');

    const retry = commitEvent();
    await hooks.permission(retry);
    assert.equal(retry.effect, "deny");
    assert.match(retry.message, /FAILED/);
    assert.match(retry.message, /newer FAIL must beat an older PASS/);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("a malformed newer FAIL still blocks an older PASS", async () => {
  const repo = await makeRepo();
  try {
    const hooks = await setup(repo);
    const first = commitEvent();
    await hooks.permission(first);
    await writeDossier(repo);
    await writeFailDossier(repo, 'git commit -m "feat: different command"', {
      findings: [],
    });

    const retry = commitEvent();
    await hooks.permission(retry);
    assert.equal(retry.effect, "deny");
    assert.match(retry.message, /FAILED|usable finding/i);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("a FAIL wins an mtime tie against a PASS", async () => {
  const repo = await makeRepo();
  try {
    const hooks = await setup(repo);
    const first = commitEvent();
    await hooks.permission(first);
    const pass = await writeDossier(repo);
    const fail = await writeFailDossier(repo, 'git commit -m "feat: different command"', {
      mtimeOffset: 0,
    });
    const tie = new Date(Date.now() + 2_000);
    await utimes(path.join(pass.dir, "dossier.json"), tie, tie);
    await utimes(fail.dossierPath, tie, tie);

    const retry = commitEvent();
    await hooks.permission(retry);
    assert.equal(retry.effect, "deny");
    assert.match(retry.message, /FAILED/);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("a FAIL dossier denies with findings and advisories", async () => {
  const repo = await makeRepo();
  try {
    const hooks = await setup(repo);
    const first = commitEvent();
    await hooks.permission(first);
    await writeDossier(repo, {
      verdict: "FAIL",
      findings: ["high: src/index.ts:1 does not validate input"],
      advisories: ["low: add a table test later"],
    });

    const retry = commitEvent();
    await hooks.permission(retry);
    assert.equal(retry.effect, "deny");
    assert.match(retry.message, /Commit review FAILED/);
    assert.match(retry.message, /does not validate input/);
    assert.match(retry.message, /add a table test later/);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("a dossier bound to another diff is ignored", async () => {
  const repo = await makeRepo();
  try {
    const hooks = await setup(repo);
    const first = commitEvent();
    await hooks.permission(first);
    await writeDossier(repo, { diff_hash: "d".repeat(64) });

    const retry = commitEvent();
    await hooks.permission(retry);
    assert.equal(retry.effect, "deny");
    assert.match(retry.message, /Commit review required/);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("unsupported commit forms are rejected without creating a review", async () => {
  const repo = await makeRepo();
  try {
    const hooks = await setup(repo);
    const event = {
      ...commitEvent(),
      resources: ['git commit -am "feat: add index"'],
    };
    await hooks.permission(event);
    assert.equal(event.effect, "deny");
    assert.match(event.message, /git commit -a/);
    const runs = await readdir(path.join(repo, ".agents/state/commit-review")).catch(() => []);
    assert.equal(runs.length, 0);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("the reviewer agent is ignored to avoid recursion", async () => {
  const repo = await makeRepo();
  try {
    const hooks = await setup(repo);
    const event = { ...commitEvent(), agent: "commit-reviewer" };
    await hooks.permission(event);
    assert.equal(event.effect, "allow");
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("--no-verify without a reason is denied", async () => {
  const repo = await makeRepo();
  try {
    const hooks = await setup(repo);
    const event = {
      ...commitEvent(),
      resources: ['git commit --no-verify -m "feat: add index"'],
    };
    await hooks.permission(event);
    assert.equal(event.effect, "deny");
    assert.match(event.message, /explicit reason/);
    const waivers = await readdir(
      path.join(repo, ".agents/state/commit-review/waivers"),
    ).catch(() => []);
    assert.equal(waivers.length, 0);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("--no-verify with a reason records a skip waiver", async () => {
  const repo = await makeRepo();
  try {
    const hooks = await setup(repo);
    const event = {
      ...commitEvent(),
      resources: [
        'COMMIT_REVIEW_SKIP_REASON="emergency rollback" git commit --no-verify -m "feat: add index"',
      ],
    };
    await hooks.permission(event);
    assert.equal(event.effect, "allow");
    const waiver = await latestWaiver(repo);
    assert.equal(waiver.kind, "skip");
    assert.equal(waiver.reason, "emergency rollback");
    assert.equal(waiver.source, "command");
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("--no-verify with a reason also covers -a", async () => {
  const repo = await makeRepo();
  try {
    const hooks = await setup(repo);
    const event = {
      ...commitEvent(),
      resources: [
        'COMMIT_REVIEW_SKIP_REASON="emergency rollback" git commit -a --no-verify -m "feat: add index"',
      ],
    };
    await hooks.permission(event);
    assert.equal(event.effect, "allow");
    const waiver = await latestWaiver(repo);
    assert.equal(waiver.kind, "skip");
    assert.equal(waiver.reason, "emergency rollback");
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("documentation-only commits are exempt and recorded", async () => {
  const repo = await makeRepoWith({
    "README.md": "hello\n",
    "docs/architecture/README.md": "design\n",
  });
  try {
    const hooks = await setup(repo);
    const event = commitEvent();
    await hooks.permission(event);
    assert.equal(event.effect, "allow");
    const waiver = await latestWaiver(repo);
    assert.equal(waiver.kind, "docs");
    assert.equal(waiver.source, "automatic");
    assert.deepEqual(waiver.files.sort(), ["README.md", "docs/architecture/README.md"]);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("mixed documentation and code still requires review", async () => {
  const repo = await makeRepoWith({
    "README.md": "hello\n",
    "src/index.ts": "export const value = 1;\n",
  });
  try {
    const hooks = await setup(repo);
    const event = commitEvent();
    await hooks.permission(event);
    assert.equal(event.effect, "deny");
    assert.match(event.message, /Commit review required/);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});


test("compound shell commands containing a commit are rejected", async () => {
  const repo = await makeRepo();
  try {
    const hooks = await setup(repo);
    const event = {
      ...commitEvent(),
      resources: ['git add src/index.ts && git commit -m "feat: add index"'],
    };
    await hooks.permission(event);
    assert.equal(event.effect, "deny");
    assert.match(event.message, /only command|only one/i);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});


test("subshells, wrappers, and multiple resources cannot hide commits", async () => {
  const repo = await makeRepo();
  try {
    const hooks = await setup(repo);
    const resources = [
      ['(git commit -m "feat: hidden")'],
      ["bash -c 'git commit -m \"feat: hidden\"'"],
      ["env git commit -m 'feat: hidden'"],
      ['git commit -m "feat: visible"', '(git commit -m "feat: hidden")'],
    ];
    for (const value of resources) {
      const event = { ...commitEvent(), resources: value };
      await hooks.permission(event);
      assert.equal(event.effect, "deny", `expected deny for ${JSON.stringify(value)}`);
      assert.match(event.message, /plain|only one|not supported/i);
    }
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("read-only commit forms and git lookalikes are not blocked", async () => {
  const repo = await makeRepo();
  try {
    const hooks = await setup(repo);
    for (const command of [
      "git commit --dry-run",
      "git commit --help",
      "git log --grep commit",
      "git grep commit",
      'echo "git commit"',
    ]) {
      const event = { ...commitEvent(), resources: [command] };
      await hooks.permission(event);
      assert.equal(event.effect, "allow", `expected allow for ${command}`);
    }
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("a message that looks like a skip flag is still a reviewed commit", async () => {
  const repo = await makeRepo();
  try {
    const hooks = await setup(repo);
    const event = { ...commitEvent(), resources: ['git commit -m "--dry-run"'] };
    await hooks.permission(event);
    assert.equal(event.effect, "deny");
    assert.match(event.message, /Commit review required/);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("a compound dry-run cannot hide another commit", async () => {
  const repo = await makeRepo();
  try {
    const hooks = await setup(repo);
    const event = {
      ...commitEvent(),
      resources: ['git commit --dry-run && (git commit -m "feat: hidden")'],
    };
    await hooks.permission(event);
    assert.equal(event.effect, "deny");
    assert.match(event.message, /only command|only one|not supported/i);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("clustered flags and other shell separators cannot hide a commit", async () => {
  const repo = await makeRepo();
  try {
    const hooks = await setup(repo);
    for (const command of [
      "git commit -am'fix h'",
      "git commit --dry-run & git commit -m x",
      "git commit --dry-run $(git commit -m x)",
    ]) {
      const event = { ...commitEvent(), resources: [command] };
      await hooks.permission(event);
      assert.equal(event.effect, "deny", `expected deny for ${command}`);
    }
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("wrapper options cannot hide a commit", async () => {
  const repo = await makeRepo();
  try {
    const hooks = await setup(repo);
    for (const command of [
      "env -i git commit -m x",
      "sudo -n git commit -m x",
      "time -p git commit -m x",
    ]) {
      const event = { ...commitEvent(), resources: [command] };
      await hooks.permission(event);
      assert.equal(event.effect, "deny", `expected deny for ${command}`);
      assert.match(event.message, /Commit review required|plain|not supported/i);
    }
    const nested = { ...commitEvent(), resources: ["env -i bash -c 'git commit -m x'"] };
    await hooks.permission(nested);
    assert.equal(nested.effect, "deny");
    assert.match(nested.message, /plain|not supported/i);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("wrapper commands and argument text containing a commit are denied", async () => {
  const repo = await makeRepo();
  try {
    const hooks = await setup(repo);
    for (const command of [
      "sudo -u git commit --help",
      "env FOO=1 rg 'git commit'",
      "env -i FOO=1 git commit -m x",
      "sudo env git commit -m x",
    ]) {
      const event = { ...commitEvent(), resources: [command] };
      await hooks.permission(event);
      assert.equal(event.effect, "deny", `expected deny for ${command}`);
      assert.match(event.message, /plain|not supported/i);
    }
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("abbreviated flags, global options, and quoted substitutions are denied", async () => {
  const repo = await makeRepo();
  try {
    const hooks = await setup(repo);
    for (const command of [
      "git commit --mes --dry-run",
      'git status "$(git commit -m x)"',
      "git status $(git commit -m x)",
      "git -C /tmp/other commit -m x",
      "git --git-dir=/tmp/other/.git commit -m x",
      "git --work-tree=/tmp/other commit -m x",
      "GIT_INDEX_FILE=/tmp/other git commit -m x",
      "GIT_DIR=/tmp/other git commit -m x",
      "GIT_WORK_TREE=/tmp/other git commit -m x",
      "git -c core.hooksPath=/dev/null commit -m x",
      "git commit -F message.txt",
      "git commit",
    ]) {
      const event = { ...commitEvent(), resources: [command] };
      await hooks.permission(event);
      assert.equal(event.effect, "deny", `expected deny for ${command}`);
    }
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("quoted shell operators in a commit message are still a reviewed commit", async () => {
  const repo = await makeRepo();
  try {
    const hooks = await setup(repo);
    const event = {
      ...commitEvent(),
      resources: ['git commit -m "fix; a & b"'],
    };
    await hooks.permission(event);
    assert.equal(event.effect, "deny");
    assert.match(event.message, /Commit review required/);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("file, editor, and missing-message commits are denied", async () => {
  const repo = await makeRepo();
  try {
    const hooks = await setup(repo);
    for (const command of [
      "git commit -F message.txt",
      "git commit --file=message.txt",
      "git commit",
    ]) {
      const event = { ...commitEvent(), resources: [command] };
      await hooks.permission(event);
      assert.equal(event.effect, "deny", `expected deny for ${command}`);
      assert.match(event.message, /message|plain|not supported/i);
    }
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("escaped, negated, and absolute git commit forms are denied", async () => {
  const repo = await makeRepo();
  try {
    const hooks = await setup(repo);
    for (const command of [
      "git comm\\it -m x",
      "g\\it commit -m x",
      "! git commit -m x",
      "/usr/bin/git commit -m x",
      "git commit -mfoo",
    ]) {
      const event = { ...commitEvent(), resources: [command] };
      await hooks.permission(event);
      assert.equal(event.effect, "deny", `expected deny for ${command}`);
    }
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("path-qualified wrappers, aliases, and split words are denied", async () => {
  const repo = await makeRepo();
  try {
    const hooks = await setup(repo);
    for (const command of [
      "/usr/bin/env git commit -m x",
      "/bin/bash -c 'git commit -m x'",
      "/usr/bin/sudo git commit -m x",
      "timeout 5 git commit -m x",
      'eval "git commit -m x"',
      "git comm'it' -m x; true",
      "env git comm'it' -m x",
      'bash -c "git comm\'it\'"',
      "git -c alias.ci=commit ci -m x",
    ]) {
      const event = { ...commitEvent(), resources: [command] };
      await hooks.permission(event);
      assert.equal(event.effect, "deny", `expected deny for ${command}`);
    }
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("a commit above the 2,000-source-line guideline enters normal review", async () => {
  const source = Array.from({ length: 2_100 }, (_, index) => `export const value${index} = ${index};`).join("\n");
  const repo = await makeRepoWith({ "src/large.ts": `${source}\n` });
  try {
    const hooks = await setup(repo);
    const event = commitEvent();
    await hooks.permission(event);
    assert.equal(event.effect, "deny");
    assert.match(event.message, /Commit review required/);
    assert.doesNotMatch(event.message, /waive split/);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("an oversized commit asks the user for a split waiver, then reviews", async () => {
  const repo = await makeRepoWith({
    "a.txt": "a".repeat(300 * 1024),
    "b.txt": "b".repeat(300 * 1024),
  });
  try {
    const hooks = await setup(repo);
    const first = commitEvent();
    await hooks.permission(first);
    assert.equal(first.effect, "deny");
    assert.match(first.message, /split threshold/);
    const match = first.message.match(/\/commit-review waive split (\S+)/);
    assert.ok(match, "expected a waiver prompt");
    const id = match[1];

    const prompt = {
      prompt: { text: `/commit-review waive split ${id} benchmark data` },
      metadata: {},
    };
    await hooks.prompt(prompt);
    assert.match(prompt.prompt.text, /Split waiver/);
    assert.match(prompt.prompt.text, /Retry the exact commit command/);

    const retry = commitEvent();
    await hooks.permission(retry);
    assert.equal(retry.effect, "deny");
    assert.match(retry.message, /Commit review required/);
    assert.match(retry.message, /task\.md/);

    await writeDossier(repo);
    const final = commitEvent();
    await hooks.permission(final);
    assert.equal(final.effect, "allow");

    const waiver = await latestWaiver(repo);
    assert.equal(waiver.kind, "split");
    assert.equal(waiver.reason, "benchmark data");
    assert.equal(waiver.source, "user-prompt");
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("a split waiver for a changed diff is rejected", async () => {
  const repo = await makeRepoWith({
    "a.txt": "a".repeat(300 * 1024),
    "b.txt": "b".repeat(300 * 1024),
  });
  try {
    const hooks = await setup(repo);
    const first = commitEvent();
    await hooks.permission(first);
    const id = first.message.match(/\/commit-review waive split (\S+)/)?.[1];
    assert.ok(id);

    await writeFile(path.join(repo, "a.txt"), "changed\n");
    execFileSync("git", ["-C", repo, "add", "a.txt"]);

    const prompt = {
      prompt: { text: `/commit-review waive split ${id} stale request` },
      metadata: {},
    };
    await hooks.prompt(prompt);
    assert.match(prompt.prompt.text, /staged diff or commit command changed/);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});
