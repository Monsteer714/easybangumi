import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  addTask,
  blockTask,
  claimTask,
  completeTask,
  dependencyWaves,
  emptyPlan,
  loadPlan,
  parallelTasks,
  parseDuration,
  pathsOverlap,
  readyTasks,
  releaseTask,
  unblockTask,
  updatePlan,
  validatePlan,
} from "./plan.mjs";

const planPath = fileURLToPath(new URL("./plan.mjs", import.meta.url));

function task(id, overrides = {}) {
  return {
    id,
    title: id,
    status: "pending",
    depends_on: [],
    touches: [],
    read_only: false,
    parallel_safe: false,
    exclusive: [],
    owner: null,
    lease_until: null,
    result: null,
    notes: "",
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  };
}

function plan(tasks) {
  return { schema_version: 1, updated_at: new Date().toISOString(), tasks };
}

test("readyTasks waits for dependencies and ignores active leases", () => {
  const value = plan([
    task("a"),
    task("b", { depends_on: ["a"] }),
    task("c", { status: "done" }),
    task("d", { depends_on: ["c"] }),
  ]);
  assert.deepEqual(readyTasks(value).map((item) => item.id), ["a", "d"]);
  value.tasks[0].owner = "worker";
  value.tasks[0].lease_until = new Date(Date.now() + 60_000).toISOString();
  assert.deepEqual(readyTasks(value).map((item) => item.id), ["d"]);
});

test("parallelTasks picks independent writers and a read-only audit", () => {
  const value = plan([
    task("writer-a", { parallel_safe: true, touches: ["src/a"] }),
    task("writer-b", { parallel_safe: true, touches: ["src/b"] }),
    task("audit", { read_only: true }),
    task("writer-c", { parallel_safe: true, touches: ["src/c"] }),
  ]);
  const result = parallelTasks(value, { limit: 3 });
  assert.deepEqual(result.tasks.map((item) => item.id), ["writer-a", "writer-b", "audit"]);
});

test("parallelTasks rejects overlapping touches", () => {
  const value = plan([
    task("writer-a", { parallel_safe: true, touches: ["src/a"] }),
    task("writer-a2", { parallel_safe: true, touches: ["src/a/sub"] }),
  ]);
  const result = parallelTasks(value, { limit: 4 });
  assert.deepEqual(result.tasks.map((item) => item.id), ["writer-a"]);
});

test("parallelTasks rejects a second task on the same exclusive resource", () => {
  const value = plan([
    task("git", { parallel_safe: true, touches: ["src/git"], exclusive: ["git-index"] }),
    task("git2", { parallel_safe: true, touches: ["src/git2"], exclusive: ["git-index"] }),
  ]);
  const result = parallelTasks(value, { limit: 4 });
  assert.deepEqual(result.tasks.map((item) => item.id), ["git"]);
});

test("a read-only task still reserves its exclusive resource", () => {
  const value = plan([
    task("audit", { read_only: true, exclusive: ["database"] }),
    task("migration", { parallel_safe: true, touches: ["server/prisma"], exclusive: ["database"] }),
  ]);
  const result = parallelTasks(value, { limit: 4 });
  assert.deepEqual(result.tasks.map((item) => item.id), ["audit"]);
});

test("a non-parallel-safe task runs alone", () => {
  const value = plan([
    task("writer", { parallel_safe: true, touches: ["src/a"] }),
    task("single", { parallel_safe: false }),
  ]);
  const result = parallelTasks(value, { limit: 4 });
  assert.deepEqual(result.tasks.map((item) => item.id), ["writer"]);
});

test("a non-parallel-safe task blocks later and active writers", () => {
  const ordered = plan([
    task("single", { parallel_safe: false }),
    task("writer", { parallel_safe: true, touches: ["src/a"] }),
  ]);
  assert.deepEqual(
    parallelTasks(ordered, { limit: 4 }).tasks.map((item) => item.id),
    ["single"],
  );

  const active = plan([
    task("single", {
      status: "active",
      owner: "agent-1",
      lease_until: new Date(Date.now() + 60_000).toISOString(),
    }),
    task("writer", { parallel_safe: true, touches: ["src/a"] }),
    task("audit", { read_only: true }),
  ]);
  assert.deepEqual(parallelTasks(active, { limit: 4 }).tasks, []);
});

test("claim, release, and expiry use a lease", () => {
  const value = plan([task("a")]);
  const claimed = claimTask(value, "a", { owner: "agent-1", ttlMs: 10_000 });
  assert.equal(claimed.status, "active");
  assert.equal(claimed.owner, "agent-1");
  assert.throws(() => claimTask(value, "a", { owner: "agent-2" }), /claimed by agent-1/);
  releaseTask(value, "a", { owner: "agent-1" });
  assert.equal(value.tasks[0].status, "pending");
  claimTask(value, "a", { owner: "agent-1", ttlMs: 10_000 });
  const expired = Date.parse(value.tasks[0].lease_until) + 1;
  claimTask(value, "a", { owner: "agent-2", now: expired });
  assert.equal(value.tasks[0].owner, "agent-2");
});

test("claim, release, block, and unblock enforce ownership and status", () => {
  const value = plan([task("a")]);
  assert.throws(() => claimTask(value, "a"), /owner is required/);
  claimTask(value, "a", { owner: "agent-1" });
  assert.throws(() => releaseTask(value, "a", { owner: "agent-2" }), /owned by agent-1/);
  blockTask(value, "a", { reason: "waiting for credentials" });
  assert.equal(value.tasks[0].status, "blocked");
  assert.equal(value.tasks[0].owner, null);
  unblockTask(value, "a");
  assert.equal(value.tasks[0].status, "pending");
});

test("updatePlan creates a missing plan and serializes concurrent writers", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "easybangumi-plan-update-"));
  const file = path.join(dir, "plan.json");
  try {
    await Promise.all([
      updatePlan(file, (value) => addTask(value, { id: "a", title: "A" }), { create: true }),
      updatePlan(file, (value) => addTask(value, { id: "b", title: "B" }), { create: true }),
    ]);
    const saved = await loadPlan(file);
    assert.deepEqual(
      saved.tasks.map((item) => item.id).sort(),
      ["a", "b"],
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("completing a dependency unblocks the next task", () => {
  const value = plan([task("a"), task("b", { depends_on: ["a"] })]);
  assert.throws(() => claimTask(value, "b", { owner: "agent-1" }), /not ready/);
  completeTask(value, "a");
  assert.deepEqual(readyTasks(value).map((item) => item.id), ["b"]);
});

test("a cancelled dependency is resolved for scheduling", () => {
  const value = plan([
    task("a", { status: "cancelled" }),
    task("b", { depends_on: ["a"] }),
  ]);
  assert.deepEqual(readyTasks(value).map((item) => item.id), ["b"]);
  claimTask(value, "b", { owner: "agent-1" });
  assert.equal(value.tasks[1].status, "active");
});

test("cancelled tasks cannot be completed or blocked", () => {
  const value = plan([task("a", { status: "cancelled" })]);
  assert.throws(() => completeTask(value, "a"), /cancelled/);
  assert.throws(() => blockTask(value, "a"), /already cancelled/);
});

test("validatePlan detects cycles, unknown dependencies, and duplicates", () => {
  const cyclic = plan([
    task("a", { depends_on: ["b"] }),
    task("b", { depends_on: ["a"] }),
  ]);
  assert.equal(validatePlan(cyclic).ok, false);
  assert.match(validatePlan(cyclic).errors.join("\n"), /cycle/);

  const unknown = plan([task("a", { depends_on: ["missing"] })]);
  assert.match(validatePlan(unknown).errors.join("\n"), /unknown dependency/);

  const duplicate = plan([task("a"), task("a")]);
  assert.match(validatePlan(duplicate).errors.join("\n"), /duplicate task id/);
});

test("validatePlan rejects a parallel_safe writer without touches", () => {
  const value = plan([task("writer", { parallel_safe: true })]);
  const validation = validatePlan(value);
  assert.equal(validation.ok, false);
  assert.match(validation.errors.join("\n"), /must declare touches/);
});

test("validatePlan reports malformed entries without throwing", () => {
  const value = plan([null, task("a", { touches: "bad", depends_on: "nope" })]);
  const validation = validatePlan(value);
  assert.equal(validation.ok, false);
  assert.match(validation.errors.join("\n"), /task must be an object/);
  assert.match(validation.errors.join("\n"), /touches must be an array/);
});

test("dependencyWaves groups independent tasks", () => {
  const value = plan([
    task("a"),
    task("b"),
    task("c", { depends_on: ["a", "b"] }),
    task("d", { depends_on: ["c"] }),
  ]);
  assert.deepEqual(
    dependencyWaves(value).map((wave) => wave.map((item) => item.id)),
    [["a", "b"], ["c"], ["d"]],
  );
});

test("pathsOverlap compares directory boundaries", () => {
  assert.equal(pathsOverlap("src/a", "src/a/sub"), true);
  assert.equal(pathsOverlap("src/a", "src/ab"), false);
  assert.equal(pathsOverlap("./src/a/", "src/a"), true);
  assert.equal(pathsOverlap("", "src/a"), false);
  assert.equal(pathsOverlap(".", "src/a"), true);
  assert.equal(pathsOverlap("./", "src/a"), true);
});

test("parseDuration accepts seconds, minutes, hours, and days", () => {
  assert.equal(parseDuration("30s"), 30_000);
  assert.equal(parseDuration("2m"), 120_000);
  assert.equal(parseDuration("1h"), 3_600_000);
  assert.equal(parseDuration("1d"), 86_400_000);
  assert.throws(() => parseDuration("soon"), /invalid duration/);
});

test("CLI add, ready, parallel, claim, and done work against a file", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "easybangumi-plan-"));
  const file = path.join(dir, "plan.json");
  const run = (...args) =>
    execFileSync(process.execPath, [planPath, ...args, "--file", file], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  const runFails = (...args) => {
    try {
      run(...args);
    } catch (error) {
      return String(error.stderr ?? error.message);
    }
    assert.fail(`expected failure: ${args.join(" ")}`);
  };
  try {
    await writeFile(file, JSON.stringify(emptyPlan(), null, 2));
    assert.match(runFails("init"), /already exists/);
    assert.match(runFails("init", "--force=false"), /already exists/);
    assert.match(runFails("add", "--id", "--title", "X"), /--id requires a value/);
    assert.match(runFails("claim", "a", "--owner"), /--owner requires a value/);
    run("init", "--force");
    assert.equal(JSON.parse(await readFile(file, "utf8")).tasks.length, 0);
    run(
      "add",
      "--id",
      "a",
      "--title",
      "A",
      "--touches",
      "src/a",
      "--parallel-safe",
      "--json",
    );
    run("add", "--id", "b", "--title", "B", "--depends", "a", "--json");
    assert.match(runFails("parallel", "--limit", "0"), /positive integer/);
    assert.match(run("ready"), /a/);
    assert.match(run("parallel", "--json"), /"a"/);
    assert.match(run("claim", "a", "--owner", "agent-1"), /claimed a/);
    assert.match(run("done", "a"), /done a/);
    assert.match(run("ready"), /b/);
    const saved = JSON.parse(await readFile(file, "utf8"));
    assert.equal(saved.tasks.find((item) => item.id === "a").status, "done");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("addTask rejects a dependency cycle without mutating the plan", () => {
  const value = plan([task("a")]);
  addTask(value, { id: "b", title: "B", depends_on: ["a"] });
  assert.throws(
    () => addTask(value, { id: "c", title: "C", depends_on: ["c"] }),
    /cannot depend on itself/,
  );
  assert.equal(value.tasks.length, 2);
});
