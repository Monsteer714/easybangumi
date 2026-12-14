#!/usr/bin/env node
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const SCHEMA_VERSION = 1;
export const DEFAULT_PLAN_FILE = ".agents/state/plan.json";
export const DEFAULT_LEASE_MS = 30 * 60 * 1000;
export const DEFAULT_PARALLEL_LIMIT = 3;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LOCK_TIMEOUT_MS = 5_000;
const STATUSES = new Set(["pending", "active", "blocked", "done", "cancelled"]);
const VALUE_FLAGS = new Set([
  "file",
  "id",
  "title",
  "depends",
  "touches",
  "exclusive",
  "notes",
  "owner",
  "ttl",
  "reason",
  "result",
  "limit",
]);

function nowIso() {
  return new Date().toISOString();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeTouch(value) {
  const raw = String(value).trim().replaceAll("\\", "/");
  if (raw === "." || raw === "./" || raw === ".//") return ".";
  return raw.replace(/^\.\//, "").replace(/\/+$/, "");
}

export function pathsOverlap(left, right) {
  const a = normalizeTouch(left);
  const b = normalizeTouch(right);
  if (!a || !b) return false;
  if (a === "." || b === ".") return true;
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

export function parseDuration(value, fallback = DEFAULT_LEASE_MS) {
  if (value === undefined || value === null || String(value).trim() === "") return fallback;
  const match = String(value).trim().match(/^(\d+(?:\.\d+)?)(s|m|h|d)?$/i);
  if (!match) throw new Error(`invalid duration: ${value}`);
  const amount = Number(match[1]);
  const unit = (match[2] ?? "m").toLowerCase();
  const multiplier = unit === "s" ? 1000 : unit === "m" ? 60_000 : unit === "h" ? 3_600_000 : 86_400_000;
  return Math.round(amount * multiplier);
}

export function emptyPlan() {
  return {
    schema_version: SCHEMA_VERSION,
    updated_at: nowIso(),
    tasks: [],
  };
}

function ensurePlanShape(plan) {
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) {
    throw new Error("plan must be a JSON object");
  }
  if (plan.schema_version !== SCHEMA_VERSION) {
    throw new Error(`unsupported plan schema_version: ${plan.schema_version}`);
  }
  if (!Array.isArray(plan.tasks)) throw new Error("plan.tasks must be an array");
  return plan;
}

function taskMap(plan) {
  return new Map(
    plan.tasks
      .filter((task) => task && typeof task === "object" && typeof task.id === "string")
      .map((task) => [task.id, task]),
  );
}

function dependenciesOf(task) {
  return Array.isArray(task?.depends_on) ? task.depends_on : [];
}

function arrayOf(value) {
  return Array.isArray(value) ? value : [];
}

function activeLease(task, now = Date.now()) {
  if (!task.owner || !task.lease_until) return false;
  const until = Date.parse(task.lease_until);
  return Number.isFinite(until) && until > now;
}

function isResolved(task) {
  return task?.status === "done" || task?.status === "cancelled";
}

function finishTask(task) {
  task.updated_at = nowIso();
  return task;
}

export function validatePlan(plan) {
  ensurePlanShape(plan);
  const errors = [];
  const warnings = [];
  const ids = new Set();
  for (const task of plan.tasks) {
    if (!task || typeof task !== "object") {
      errors.push("task must be an object");
      continue;
    }
    if (typeof task.id !== "string" || !/^[A-Za-z0-9._-]+$/.test(task.id)) {
      errors.push(`invalid task id: ${JSON.stringify(task.id)}`);
      continue;
    }
    if (ids.has(task.id)) errors.push(`duplicate task id: ${task.id}`);
    ids.add(task.id);
    if (typeof task.title !== "string" || !task.title.trim()) {
      errors.push(`${task.id}: title is required`);
    }
    if (!STATUSES.has(task.status)) {
      errors.push(`${task.id}: invalid status ${JSON.stringify(task.status)}`);
    }
    for (const field of ["depends_on", "touches", "exclusive"]) {
      if (!Array.isArray(task[field] ?? [])) errors.push(`${task.id}: ${field} must be an array`);
    }
    if (dependenciesOf(task).includes(task.id)) errors.push(`${task.id}: cannot depend on itself`);
    if (task.owner && !task.lease_until) warnings.push(`${task.id}: owner has no lease_until`);
    if (task.lease_until && Number.isNaN(Date.parse(task.lease_until))) {
      errors.push(`${task.id}: invalid lease_until`);
    }
    if (task.read_only && Array.isArray(task.touches) && task.touches.length > 0) {
      warnings.push(`${task.id}: read_only task declares touches; they are ignored for scheduling`);
    }
    if (task.parallel_safe && !task.read_only && (!Array.isArray(task.touches) || task.touches.length === 0)) {
      errors.push(`${task.id}: parallel_safe writer must declare touches`);
    }
    for (const touch of Array.isArray(task.touches) ? task.touches : []) {
      if (normalizeTouch(touch).split("/").includes("..")) {
        errors.push(`${task.id}: touch path may not contain .. (${touch})`);
      }
    }
  }
  for (const task of plan.tasks) {
    if (!task || typeof task !== "object") continue;
    for (const dependency of dependenciesOf(task)) {
      if (!ids.has(dependency)) errors.push(`${task.id}: unknown dependency ${dependency}`);
    }
  }
  const visiting = new Set();
  const visited = new Set();
  const byId = taskMap(plan);
  const visit = (id, trail) => {
    if (visiting.has(id)) {
      errors.push(`dependency cycle: ${[...trail, id].join(" -> ")}`);
      return;
    }
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dependency of dependenciesOf(byId.get(id))) {
      if (byId.has(dependency)) visit(dependency, [...trail, id]);
    }
    visiting.delete(id);
    visited.add(id);
  };
  for (const id of ids) visit(id, []);
  return { ok: errors.length === 0, errors, warnings };
}

export function readyTasks(plan, now = Date.now()) {
  ensurePlanShape(plan);
  const byId = taskMap(plan);
  return plan.tasks.filter((task) => {
    if (task.status !== "pending") return false;
    if (activeLease(task, now)) return false;
    return dependenciesOf(task).every((id) => isResolved(byId.get(id)));
  });
}

function inFlightTasks(plan, now = Date.now()) {
  return plan.tasks.filter(
    (task) => task.status === "active" || (task.status === "pending" && activeLease(task, now)),
  );
}

export function parallelTasks(plan, { limit = DEFAULT_PARALLEL_LIMIT, now = Date.now() } = {}) {
  ensurePlanShape(plan);
  const inFlight = inFlightTasks(plan, now);
  const accepted = [];
  const acceptedWriters = inFlight.filter((task) => !task.read_only);
  const acceptedExclusive = new Set(inFlight.flatMap((task) => arrayOf(task.exclusive)));
  const candidates = readyTasks(plan, now);

  const soloBlocker = () =>
    [...inFlight, ...accepted].find((task) => !task.read_only && !task.parallel_safe);

  const conflicts = (task) => {
    const exclusive = arrayOf(task.exclusive);
    if (exclusive.some((resource) => acceptedExclusive.has(resource))) {
      return "exclusive resource is in use";
    }
    const solo = soloBlocker();
    if (solo) return `${solo.id} is not parallel_safe and must run alone`;
    if (task.read_only) return null;
    if (!task.parallel_safe) {
      if (inFlight.length > 0 || accepted.length > 0) return "task is not marked parallel_safe";
      return null;
    }
    const touches = arrayOf(task.touches);
    if (touches.length === 0) return "parallel_safe writer has no touches";
    for (const other of acceptedWriters) {
      for (const left of touches) {
        for (const right of arrayOf(other.touches)) {
          if (pathsOverlap(left, right)) return `touches overlap with ${other.id}: ${left} / ${right}`;
        }
      }
    }
    return null;
  };

  for (const task of candidates) {
    if (accepted.length >= limit) break;
    const reason = conflicts(task);
    if (reason) continue;
    accepted.push(task);
    if (!task.read_only) acceptedWriters.push(task);
    for (const resource of task.exclusive ?? []) acceptedExclusive.add(resource);
  }

  return {
    generated_at: nowIso(),
    in_flight: inFlight.map((task) => task.id),
    tasks: accepted,
  };
}

export function dependencyWaves(plan) {
  ensurePlanShape(plan);
  const remaining = new Map(plan.tasks.map((task) => [task.id, task]));
  const done = new Set(
    plan.tasks.filter((task) => task.status === "done" || task.status === "cancelled").map((task) => task.id),
  );
  const waves = [];
  while (remaining.size > 0) {
    const wave = [...remaining.values()].filter((task) =>
      dependenciesOf(task).every((id) => done.has(id) || !remaining.has(id)),
    );
    if (wave.length === 0) {
      waves.push([...remaining.values()]);
      break;
    }
    waves.push(wave);
    for (const task of wave) {
      done.add(task.id);
      remaining.delete(task.id);
    }
  }
  return waves;
}

async function withLock(file, callback) {
  const lock = `${file}.lock`;
  await mkdir(path.dirname(file), { recursive: true });
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      await mkdir(lock);
      break;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (Date.now() > deadline) {
        throw new Error(`timed out waiting for ${lock}`, { cause: error });
      }
      await sleep(50);
    }
  }
  try {
    return await callback();
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
}

export async function loadPlan(file = DEFAULT_PLAN_FILE) {
  const raw = await readFile(file, "utf8");
  return ensurePlanShape(JSON.parse(raw));
}

async function savePlan(file, plan) {
  plan.updated_at = nowIso();
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temp, `${JSON.stringify(plan, null, 2)}\n`, "utf8");
  await rename(temp, file);
}

export async function updatePlan(file, callback, { create = false } = {}) {
  return withLock(file, async () => {
    let plan;
    try {
      plan = await loadPlan(file);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      if (!create) {
        throw new Error(`plan not found: ${file}; run init first`, { cause: error });
      }
      plan = emptyPlan();
    }
    const result = await callback(plan);
    await savePlan(file, plan);
    return result;
  });
}

function findTask(plan, id) {
  const task = plan.tasks.find((item) => item.id === id);
  if (!task) throw new Error(`unknown task: ${id}`);
  return task;
}

export function addTask(plan, input) {
  ensurePlanShape(plan);
  const id = String(input.id ?? "").trim();
  if (!/^[A-Za-z0-9._-]+$/.test(id)) throw new Error(`invalid task id: ${id || "(empty)"}`);
  if (plan.tasks.some((task) => task.id === id)) throw new Error(`task already exists: ${id}`);
  const task = {
    id,
    title: String(input.title ?? "").trim(),
    status: "pending",
    depends_on: [...new Set(input.depends_on ?? [])],
    touches: [...new Set((input.touches ?? []).map(normalizeTouch).filter(Boolean))],
    read_only: Boolean(input.read_only),
    parallel_safe: Boolean(input.parallel_safe),
    exclusive: [...new Set(input.exclusive ?? [])],
    owner: null,
    lease_until: null,
    result: null,
    notes: input.notes ?? "",
    created_at: nowIso(),
    updated_at: nowIso(),
  };
  if (!task.title) throw new Error("title is required");
  plan.tasks.push(task);
  const validation = validatePlan(plan);
  if (!validation.ok) {
    plan.tasks.pop();
    throw new Error(validation.errors.join("\n"));
  }
  return task;
}

export function claimTask(plan, id, { owner, ttlMs = DEFAULT_LEASE_MS, now = Date.now() } = {}) {
  ensurePlanShape(plan);
  if (!owner) throw new Error("owner is required");
  const task = findTask(plan, id);
  if (task.status === "done" || task.status === "cancelled") throw new Error(`${id} is already ${task.status}`);
  if (task.status === "blocked") throw new Error(`${id} is blocked`);
  const byId = taskMap(plan);
  if (!dependenciesOf(task).every((dep) => isResolved(byId.get(dep)))) {
    throw new Error(`${id} is not ready: dependencies are not done`);
  }
  if (activeLease(task, now) && task.owner !== owner) {
    throw new Error(`${id} is claimed by ${task.owner} until ${task.lease_until}`);
  }
  task.status = "active";
  task.owner = owner;
  task.lease_until = new Date(now + ttlMs).toISOString();
  return finishTask(task);
}

export function releaseTask(plan, id, { owner } = {}) {
  ensurePlanShape(plan);
  const task = findTask(plan, id);
  if (owner && task.owner && task.owner !== owner) {
    throw new Error(`${id} is owned by ${task.owner}`);
  }
  task.owner = null;
  task.lease_until = null;
  if (task.status === "active") task.status = "pending";
  return finishTask(task);
}

export function completeTask(plan, id, { result = null } = {}) {
  ensurePlanShape(plan);
  const task = findTask(plan, id);
  if (task.status === "cancelled") throw new Error(`${id} is cancelled`);
  task.status = "done";
  task.result = result;
  task.owner = null;
  task.lease_until = null;
  return finishTask(task);
}

export function blockTask(plan, id, { reason = "" } = {}) {
  ensurePlanShape(plan);
  const task = findTask(plan, id);
  if (isResolved(task)) throw new Error(`${id} is already ${task.status}`);
  task.status = "blocked";
  task.notes = reason || task.notes;
  task.owner = null;
  task.lease_until = null;
  return finishTask(task);
}

export function unblockTask(plan, id) {
  ensurePlanShape(plan);
  const task = findTask(plan, id);
  if (task.status !== "blocked") throw new Error(`${id} is not blocked`);
  task.status = "pending";
  return finishTask(task);
}

function formatTask(task) {
  const owner = task.owner ? ` @${task.owner}` : "";
  return `${task.id} [${task.status}]${owner} ${task.title}`;
}

function printPlan(plan) {
  if (plan.tasks.length === 0) {
    console.log("plan is empty");
    return;
  }
  for (const task of plan.tasks) {
    console.log(formatTask(task));
    if (task.depends_on?.length) console.log(`  depends: ${task.depends_on.join(", ")}`);
    if (task.touches?.length) console.log(`  touches: ${task.touches.join(", ")}`);
    if (task.exclusive?.length) console.log(`  exclusive: ${task.exclusive.join(", ")}`);
    if (task.read_only) console.log("  read-only");
    if (task.parallel_safe) console.log("  parallel-safe");
    if (task.notes) console.log(`  notes: ${task.notes}`);
  }
}

function parseList(value) {
  if (value === undefined) return [];
  return String(value)
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (!value.startsWith("--")) {
      args._.push(value);
      continue;
    }
    const [key, inline] = value.slice(2).split("=", 2);
    if (inline !== undefined) {
      args[key] = inline;
      continue;
    }
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) {
      if (VALUE_FLAGS.has(key)) throw new Error(`--${key} requires a value`);
      args[key] = true;
      continue;
    }
    args[key] = next;
    index += 1;
  }
  return args;
}

function listArg(args, key) {
  const values = [];
  for (const [name, value] of Object.entries(args)) {
    if (name === key || name.startsWith(`${key}-`)) {
      if (typeof value === "string") values.push(...parseList(value));
    }
  }
  return [...new Set(values)];
}

function booleanArg(args, key) {
  return args[key] === true || args[key] === "true" || args[key] === "1";
}

async function commandInit(args, file) {
  if (!booleanArg(args, "force")) {
    let exists = true;
    try {
      await loadPlan(file);
    } catch (error) {
      if (error.code === "ENOENT") exists = false;
      else throw error;
    }
    if (exists) throw new Error(`${file} already exists; pass --force to overwrite`);
  }
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(emptyPlan(), null, 2)}\n`, "utf8");
  console.log(`initialized ${file}`);
}

async function commandAdd(args, file) {
  const task = await updatePlan(
    file,
    (plan) =>
      addTask(plan, {
        id: args.id ?? args._[1],
        title: args.title,
        depends_on: listArg(args, "depends"),
        touches: listArg(args, "touches"),
        read_only: booleanArg(args, "read-only") || booleanArg(args, "read_only"),
        parallel_safe: booleanArg(args, "parallel-safe") || booleanArg(args, "parallel_safe"),
        exclusive: listArg(args, "exclusive"),
        notes: args.notes,
      }),
    { create: true },
  );
  if (args.json) console.log(JSON.stringify(task, null, 2));
  else console.log(`added ${task.id}: ${task.title}`);
}

async function commandList(args, file) {
  const plan = await loadPlan(file);
  if (args.json) console.log(JSON.stringify(plan, null, 2));
  else printPlan(plan);
}

async function commandReady(args, file) {
  const plan = await loadPlan(file);
  const ready = readyTasks(plan);
  if (args.json) console.log(JSON.stringify({ generated_at: nowIso(), tasks: ready }, null, 2));
  else if (ready.length === 0) console.log("no ready tasks");
  else for (const task of ready) console.log(formatTask(task));
}

function parseLimit(value) {
  if (value === undefined) return DEFAULT_PARALLEL_LIMIT;
  if (value === true) throw new Error("--limit requires a positive integer");
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit < 1) throw new Error("--limit must be a positive integer");
  return limit;
}

async function commandParallel(args, file) {
  const plan = await loadPlan(file);
  const result = parallelTasks(plan, { limit: parseLimit(args.limit) });
  if (args.json) console.log(JSON.stringify(result, null, 2));
  else if (result.tasks.length === 0) console.log("no parallel-ready tasks");
  else for (const task of result.tasks) console.log(formatTask(task));
}

async function commandShow(args, file) {
  const plan = await loadPlan(file);
  const task = findTask(plan, args.id ?? args._[1]);
  if (args.json) console.log(JSON.stringify(task, null, 2));
  else printPlan({ ...plan, tasks: [task] });
}

async function commandClaim(args, file) {
  const owner = args.owner;
  if (!owner) throw new Error("--owner is required");
  const ttlMs = parseDuration(args.ttl, DEFAULT_LEASE_MS);
  const task = await updatePlan(file, (plan) =>
    claimTask(plan, args.id ?? args._[1], { owner, ttlMs }),
  );
  if (args.json) console.log(JSON.stringify(task, null, 2));
  else console.log(`claimed ${task.id} for ${task.owner} until ${task.lease_until}`);
}

async function commandRelease(args, file) {
  const task = await updatePlan(file, (plan) =>
    releaseTask(plan, args.id ?? args._[1], { owner: args.owner }),
  );
  if (args.json) console.log(JSON.stringify(task, null, 2));
  else console.log(`released ${task.id}`);
}

async function commandDone(args, file) {
  const task = await updatePlan(file, (plan) =>
    completeTask(plan, args.id ?? args._[1], { result: args.result ?? null }),
  );
  if (args.json) console.log(JSON.stringify(task, null, 2));
  else console.log(`done ${task.id}`);
}

async function commandBlock(args, file) {
  const task = await updatePlan(file, (plan) =>
    blockTask(plan, args.id ?? args._[1], { reason: args.reason ?? "" }),
  );
  if (args.json) console.log(JSON.stringify(task, null, 2));
  else console.log(`blocked ${task.id}`);
}

async function commandUnblock(args, file) {
  const task = await updatePlan(file, (plan) => unblockTask(plan, args.id ?? args._[1]));
  if (args.json) console.log(JSON.stringify(task, null, 2));
  else console.log(`unblocked ${task.id}`);
}

async function commandValidate(args, file) {
  const plan = await loadPlan(file);
  const validation = validatePlan(plan);
  if (args.json) console.log(JSON.stringify(validation, null, 2));
  else {
    for (const warning of validation.warnings) console.warn(`warning: ${warning}`);
    for (const error of validation.errors) console.error(`error: ${error}`);
    console.log(validation.ok ? "plan is valid" : "plan is invalid");
  }
  if (!validation.ok) process.exitCode = 1;
}

async function commandGraph(args, file) {
  const plan = await loadPlan(file);
  const waves = dependencyWaves(plan);
  if (args.json) {
    console.log(
      JSON.stringify(
        { generated_at: nowIso(), waves: waves.map((wave) => wave.map((task) => task.id)) },
        null,
        2,
      ),
    );
    return;
  }
  waves.forEach((wave, index) => {
    console.log(`Wave ${index + 1}${wave.length > 1 ? ` (${wave.length} parallel)` : ""}`);
    for (const task of wave) console.log(`  ${formatTask(task)}`);
  });
}

const COMMANDS = {
  init: commandInit,
  add: commandAdd,
  list: commandList,
  ready: commandReady,
  parallel: commandParallel,
  show: commandShow,
  claim: commandClaim,
  release: commandRelease,
  done: commandDone,
  block: commandBlock,
  unblock: commandUnblock,
  validate: commandValidate,
  graph: commandGraph,
};

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const command = args._[0];
  if (!command || command === "help" || args.help) {
    console.log(
      [
        "Usage: node scripts/plan.mjs <command> [flags]",
        "",
        "Commands: init, add, list, ready, parallel, show, claim, release, done, block, unblock, validate, graph",
        "Global: --file <path> (default .agents/state/plan.json), --json",
        "init: --force (overwrite an existing plan)",
        "add: --id --title --depends a,b --touches a,b --exclusive x,y --read-only --parallel-safe --notes",
        "parallel: --limit n",
        "claim: --owner <name> --ttl 30m",
      ].join("\n"),
    );
    return;
  }
  const handler = COMMANDS[command];
  if (!handler) throw new Error(`unknown command: ${command}`);
  const file = args.file ? path.resolve(args.file) : path.join(ROOT, DEFAULT_PLAN_FILE);
  await handler(args, file);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((error) => {
    console.error(`plan: ${error.message}`);
    process.exitCode = 1;
  });
}
