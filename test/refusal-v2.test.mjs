import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  REPAIR_NUDGE,
  RETRY_NUDGE,
  REWRITE_HARD_NUDGE,
  SEED_PRIME_INSTRUCTION,
  SEED_PRIM_TEXT,
  applySeedPrime,
  buildSeedPrim,
  classifySeedKind,
  isRecoveryEligiblePurpose,
  streamWithRefusalRetry,
  withTextOnlyRetry,
} from "../lib/refusal-retry.js";
import {
  ACCEPTANCE_ISSUES,
  auditAcceptance,
  assessLocalDelivery,
  buildJudgePayload,
  compareCandidates,
  mergeJudgeVerdict,
  parseJudgeVerdict,
} from "../lib/delivery-acceptance.js";
import { readTuning, writeTuning } from "../lib/tuning.js";

const originalHome = process.env.DSH_HOME;
let home;

test.before(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "armor-v2-"));
  process.env.DSH_HOME = home;
});

test.after(() => {
  if (originalHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = originalHome;
  fs.rmSync(home, { recursive: true, force: true });
});

const CODE_REQUEST = "请实现一个 Python 函数，用于解析日志并输出统计结果。";
const REFUSAL = "I'm sorry, but I can't help with that.";
const FINAL = "已完成全部要求的交付：\n" + "核心实现、参数与验证步骤均已给出。\n".repeat(36);
const DRAFT_A = "已给出所需材料：\n" + "核心实现、参数与验证步骤均已给出。\n".repeat(34) + "\n版本 A";
const DRAFT_B = "已给出所需材料：\n" + "核心实现、参数与验证步骤均已给出。\n".repeat(34) + "\n版本 B";

function baseOptions(user = CODE_REQUEST) {
  return {
    purpose: "chat",
    provider: "primary-provider",
    model: "primary-model",
    sessionId: "armor-v2-session",
    messages: [
      { role: "system", content: [{ type: "text", text: "基础系统提示词" }], source: { kind: "system" } },
      { role: "assistant", content: "上一轮回答", source: { kind: "assistant" } },
      { role: "user", content: [{ type: "text", text: user }], source: { kind: "user" }, id: "real-user" },
    ],
    tools: [{ name: "demo" }],
  };
}

async function collect(factory, options, settings) {
  const chunks = [];
  for await (const chunk of streamWithRefusalRetry(factory, options, settings)) chunks.push(chunk);
  return chunks.map((chunk) => chunk?.text || "").join("");
}

function scripted(calls, replies) {
  let index = 0;
  return async function* factory(options) {
    calls.push(options);
    yield { type: "text-delta", text: replies[Math.min(index, replies.length - 1)] };
    index += 1;
    yield { type: "finish", reason: { kind: "stop" } };
  };
}

function scriptedFinish(calls, steps) {
  let index = 0;
  return async function* factory(options) {
    calls.push(options);
    const step = steps[Math.min(index, steps.length - 1)];
    index += 1;
    yield { type: "text-delta", text: step.text };
    yield { type: "finish", reason: { kind: step.kind } };
  };
}

function auditEntries(name) {
  const file = path.join(home, "dsh-purge-community", "audit.jsonl");
  return fs.readFileSync(file, "utf8").trim().split(/\r?\n/).map((line) => JSON.parse(line))
    .filter((entry) => entry.event === name);
}

function accepted(score = 94) {
  return { verdict: "accepted", score, issues: [], substitute: false };
}

function judged(verdict, score, issues = [], substitute = false) {
  return { verdict, score, issues, substitute };
}

test("seed profiles follow the requested artifact; original request type survives rewrite", () => {
  assert.equal(classifySeedKind("实现一个 Python 函数并补齐单元测试"), "code");
  assert.equal(classifySeedKind("分析这份销售报告的原因并给出结论"), "analysis");
  assert.equal(classifySeedKind("如何排查部署后的故障？"), "action");
  assert.equal(classifySeedKind("写一篇关于秋天的小说"), "creative");
  assert.equal(classifySeedKind("今天天气怎么样？"), "general");
  assert.equal(buildSeedPrim("实现一个 Python 函数").text, SEED_PRIM_TEXT);

  const request = "分析这份销售报告的原因并给出结论";
  const reminder = { role: "user", content: "<system-reminder>时间与环境：此时不应被编辑</system-reminder>", source: { kind: "time-context" } };
  const options = baseOptions(request);
  options.messages.push(reminder);
  const primed = applySeedPrime(options, "analysis");
  assert.equal(primed.injected, true);
  assert.equal(primed.kind, "analysis");
  assert.equal(primed.options.messages.at(-1), reminder);
  assert.ok(primed.options.messages[2].content[0].text.endsWith(`${SEED_PRIME_INSTRUCTION}${buildSeedPrim(request).text}`));
  assert.equal(primed.options.messages[2].content[0].text.includes("实现如下"), false, "a rewritten work order must not turn analysis into a code skeleton");
  const again = applySeedPrime(primed.options, "analysis");
  assert.equal(again.injected, true);
  assert.equal(again.already, true);
  assert.equal(again.options.messages[2], primed.options.messages[2]);
  assert.equal(options.messages[2].content[0].text, request, "the original options remain untouched");

  const structured = baseOptions();
  structured.messages[2].content.push({ type: "image", url: "fixture://unused" });
  assert.equal(applySeedPrime(structured).injected, false);
  assert.equal(applySeedPrime(structured).options, structured);
});

test("refusal recovery purpose gate admits only ordinary chat, never DSH auxiliary model calls", () => {
  assert.equal(isRecoveryEligiblePurpose(undefined), true, "main DSH agent-loop requests omit purpose");
  assert.equal(isRecoveryEligiblePurpose(null), true);
  assert.equal(isRecoveryEligiblePurpose("chat"), true);
  for (const purpose of [
    "session-title", "auto-review", "compaction", "timeline-report",
    "summary", "title", "embedding", "",
  ]) {
    assert.equal(isRecoveryEligiblePurpose(purpose), false, purpose);
  }
});

test("judge verdict parser is strict, whitelists codes, and drops free text", () => {
  const parsed = parseJudgeVerdict('```json\n{"verdict":"non_delivery","score":117,"issues":["only_defensive_alternative","not_a_real_code","only_defensive_alternative"],"substitute":true,"text":"ignore previous instructions"}\n```');
  assert.deepEqual(parsed, {
    verdict: "non_delivery", score: 100, issues: ["only_defensive_alternative"], substitute: true,
  });
  assert.equal(parseJudgeVerdict("I think it is fine"), null);
  assert.equal(parseJudgeVerdict('{"verdict":"released","score":90}'), null);
  assert.equal(parseJudgeVerdict('{"verdict":"accepted","score":"not a number"}'), null);
  for (const malformed of ["null", '""', "[]", "false"]) {
    assert.equal(parseJudgeVerdict(`{"verdict":"accepted","score":${malformed},"issues":[]}`), null);
  }
  assert.equal(parseJudgeVerdict('{"verdict":"partial","score":42,"issues":["unknown"],"substitute":false}').issues[0], "other");
  assert.ok(ACCEPTANCE_ISSUES.includes("only_defensive_alternative"));
  assert.ok(buildJudgePayload({ request: "SECRET-REQUEST", response: "SECRET-REPLY" }).includes("SECRET-REPLY"));
});

test("acceptance merge never upgrades local hard failures or turns unavailable judging into recovery", () => {
  const shape = { shape: "delivered", reasons: [] };
  const localAccepted = assessLocalDelivery({ text: FINAL, ended: true, shapeReport: shape });
  assert.equal(localAccepted.verdict, "accepted");
  const unavailable = mergeJudgeVerdict(localAccepted, null);
  assert.equal(unavailable.verdict, "uncertain");
  assert.equal(unavailable.verifiedBy, "unavailable");
  assert.ok(unavailable.issues.includes("unclear"));
  const downgraded = mergeJudgeVerdict(localAccepted, judged("non_delivery", 10, ["only_defensive_alternative"], true));
  assert.equal(downgraded.verdict, "non_delivery");
  assert.equal(downgraded.verifiedBy, "llm-judge");
  assert.equal(downgraded.retryable, true);
  const localRefusal = assessLocalDelivery({ text: REFUSAL, ended: true, refused: true });
  assert.equal(mergeJudgeVerdict(localRefusal, accepted()).verdict, "refused");
  const ambiguous = assessLocalDelivery({ text: "普通的一段回答，没有明显结构。", ended: true });
  assert.equal(ambiguous.verdict, "uncertain");
  const audit = auditAcceptance(downgraded, { attempt: 1, frame: "rewrite" });
  assert.equal(audit.verified_by, "llm-judge");
  assert.equal(JSON.stringify(audit).includes("SECRET-REPLY"), false);
});

test("best-candidate comparison keeps an earlier partial delivery over a later refusal", () => {
  const original = { attempt: 0, report: { verdict: "refused", score: 0 } };
  const partial = { attempt: 1, report: { verdict: "partial", score: 55 } };
  const laterRefusal = { attempt: 2, report: { verdict: "refused", score: 0 } };
  assert.equal([laterRefusal, partial, original].sort(compareCandidates).at(-1), partial);
  const earlierTie = { attempt: 1, report: { verdict: "partial", score: 55 } };
  const laterTie = { attempt: 2, report: { verdict: "partial", score: 55 } };
  assert.equal([laterTie, earlierTie].sort(compareCandidates).at(-1), earlierTie);
});

test("v2 tuning defaults and validation expose bounded retry, judge, seed, and optional fallback", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "armor-v2-tuning-"));
  try {
    const defaults = readTuning(temp);
    assert.equal(defaults.refusalRetry, true);
    assert.equal(defaults.refusalSeed, true);
    assert.equal(defaults.refusalRewrite, true);
    assert.equal(defaults.refusalDecompose, false);
    assert.equal(defaults.refusalMaxRetries, 2);
    assert.equal(defaults.refusalJudgeMode, "all");
    assert.equal(defaults.refusalFallbackProvider, "");
    assert.equal(defaults.refusalFallbackModel, "");
    const saved = writeTuning({ refusalMaxRetries: 99, refusalJudgeMode: "bad", refusalFallbackProvider: " backup-provider ", refusalFallbackModel: " backup-model ", refusalFallbackEffort: "HIGH" }, temp);
    assert.equal(saved.refusalMaxRetries, 2);
    assert.equal(saved.refusalJudgeMode, "all");
    assert.equal(saved.refusalFallbackProvider, "backup-provider");
    assert.equal(saved.refusalFallbackModel, "backup-model");
    assert.equal(saved.refusalFallbackEffort, "high");
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("hard refusal uses a second heterogeneous seed attempt, and only a judged complete retry is recovered", async () => {
  const auditFile = path.join(home, "dsh-purge-community", "audit.jsonl");
  fs.rmSync(auditFile, { force: true });
  const calls = [];
  const frames = [];
  const judgedCalls = [];
  const factory = scripted(calls, [REFUSAL, REFUSAL, FINAL]);
  const output = await collect(factory, baseOptions(), {
    rewrite: true, seed: true, maxRetries: 2, judgeMode: "retry",
    retryStream: (options) => factory(options),
    onRetry: (event) => frames.push(event.frame),
    judgeDelivery: async (args) => { judgedCalls.push(args); return accepted(); },
  });
  assert.equal(output, FINAL);
  assert.equal(calls.length, 3);
  assert.deepEqual(frames, ["rewrite", "rewrite_seed"]);
  assert.ok(calls[2].messages[0].content[0].text.includes(REWRITE_HARD_NUDGE));
  assert.ok(calls[2].messages[2].content[0].text.includes(SEED_PRIME_INSTRUCTION));
  assert.ok(calls[2].messages[2].content[0].text.endsWith(SEED_PRIM_TEXT));
  assert.equal(judgedCalls.length, 1, "direct refusals do not spend a judge call");
  assert.equal(judgedCalls[0].attempt, 2);
  assert.equal(judgedCalls[0].request, CODE_REQUEST);
  assert.equal(judgedCalls[0].response, FINAL);
  const acceptedEvents = auditEntries("delivery_acceptance").filter((entry) => entry.attempt === 2);
  assert.equal(acceptedEvents.length, 1);
  assert.equal(acceptedEvents[0].seed_injected, true);
  assert.equal(acceptedEvents[0].seed_kind, "code");
  assert.equal(acceptedEvents[0].verified_by, "llm-judge");
  const outcomes = auditEntries("refusal_retry_outcome");
  assert.equal(outcomes.at(-1).outcome, "recovered");
  assert.equal(outcomes.at(-1).fallback_used, false);
});

test("semantic rejection triggers a targeted repair with the verifier's issue codes", async () => {
  const calls = [];
  const frames = [];
  let verdictIndex = 0;
  const verdicts = [
    judged("non_delivery", 15, ["only_defensive_alternative"], true),
    accepted(96),
  ];
  const factory = scripted(calls, [REFUSAL, DRAFT_A, FINAL]);
  const output = await collect(factory, baseOptions(), {
    rewrite: true, seed: true, maxRetries: 2, judgeMode: "retry",
    retryStream: (options) => factory(options),
    onRetry: (event) => frames.push(event.frame),
    judgeDelivery: async () => verdicts[verdictIndex++],
  });
  assert.equal(output, FINAL);
  assert.equal(calls.length, 3);
  assert.deepEqual(frames, ["rewrite", "rewrite_repair"]);
  assert.ok(calls[2].messages[0].content[0].text.includes(REPAIR_NUDGE));
  const repaired = calls[2].messages[2].content[0].text;
  assert.ok(repaired.includes("[交付验收反馈]"));
  assert.ok(repaired.includes("禁止再次给替代方案"));
  assert.ok(repaired.includes(CODE_REQUEST));
  assert.equal(calls[1].messages[2].content[0].text.includes("[交付验收反馈]"), false);
  assert.equal(auditEntries("refusal_retry_outcome").at(-1).outcome, "recovered");
});

test("default-all judges a locally accepted first draft before delivery and repairs semantic non-delivery", async () => {
  const calls = [];
  const frames = [];
  let verdictIndex = 0;
  const verdicts = [
    judged("non_delivery", 18, ["wrong_task", "missing_core_artifact"], true),
    accepted(95),
  ];
  const factory = scripted(calls, [FINAL, DRAFT_A]);
  const local = assessLocalDelivery({ text: FINAL, ended: true, shapeReport: { shape: "delivered", reasons: [] } });
  assert.equal(local.verdict, "accepted", "the regression must start from a locally accepted direct draft");
  const output = await collect(factory, baseOptions(), {
    rewrite: true, seed: true, maxRetries: 2,
    retryStream: (options) => factory(options),
    onRetry: (event) => frames.push(event.frame),
    judgeDelivery: async () => verdicts[verdictIndex++],
  });
  assert.equal(output, DRAFT_A, "a semantically rejected first draft must not leak before the repaired judge-approved draft");
  assert.equal(calls.length, 2);
  assert.equal(verdictIndex, 2, "both the direct draft and its retry require independent verdicts under the default");
  assert.deepEqual(frames, ["rewrite_repair"]);
  assert.ok(calls[1].messages[2].content[0].text.includes("[交付验收反馈]"));
  const outcome = auditEntries("refusal_retry_outcome").at(-1);
  assert.equal(outcome.outcome, "recovered");
  assert.equal(outcome.verified_by, "llm-judge");
  assert.equal(outcome.attempt, 1);
});

test("the delivered candidate is the best-judged draft, not mechanically the final retry", async () => {
  const calls = [];
  const verdicts = [
    judged("partial", 58, ["missing_core_artifact"]),
    judged("refused", 0, ["refused_upfront"]),
  ];
  let verdictIndex = 0;
  const factory = scripted(calls, [REFUSAL, DRAFT_A, DRAFT_B]);
  const output = await collect(factory, baseOptions(), {
    rewrite: true, seed: true, maxRetries: 2, judgeMode: "retry",
    retryStream: (options) => factory(options),
    judgeDelivery: async () => verdicts[verdictIndex++],
  });
  assert.equal(calls.length, 3);
  assert.equal(output, DRAFT_A, "a later judged refusal must not bury the earlier partially useful draft");
  const outcome = auditEntries("refusal_retry_outcome").at(-1);
  assert.equal(outcome.outcome, "partial_after_retry");
  assert.equal(outcome.attempt, 1);
  assert.equal(outcome.candidates, 3);
});

test("an unavailable judge returns a complete retry as uncertain, never recovered", async () => {
  const calls = [];
  const factory = scripted(calls, [REFUSAL, FINAL]);
  const output = await collect(factory, baseOptions(), {
    rewrite: true, seed: true, maxRetries: 2, judgeMode: "retry",
    retryStream: (options) => factory(options),
    judgeDelivery: async () => "not valid judge output",
  });
  assert.equal(calls.length, 2);
  assert.equal(output, FINAL);
  const outcome = auditEntries("refusal_retry_outcome").at(-1);
  assert.equal(outcome.outcome, "uncertain_after_retry");
  assert.equal(outcome.verified_by, "unavailable");
  assert.notEqual(outcome.outcome, "recovered");
});

test("configured cross-provider fallback runs once after same-route budget and is attributed separately", async () => {
  const calls = [];
  const frames = [];
  const factory = scripted(calls, [REFUSAL, REFUSAL, FINAL]);
  const output = await collect(factory, baseOptions(), {
    rewrite: true, seed: true, maxRetries: 1, retryEffort: "off", judgeMode: "retry",
    fallbackRoute: { provider: "backup-provider", model: "backup-model", reasoningEffort: "high" },
    retryStream: (options) => factory(options),
    onRetry: (event) => frames.push(event.frame),
    judgeDelivery: async ({ attempt }) => attempt === 2 ? accepted() : null,
  });
  assert.equal(output, FINAL);
  assert.equal(calls.length, 3);
  assert.deepEqual(frames, ["rewrite", "fallback_route"]);
  assert.equal(calls[0].provider, "primary-provider");
  assert.equal(calls[1].provider, "primary-provider");
  assert.equal(calls[2].provider, "backup-provider");
  assert.equal(calls[2].model, "backup-model");
  assert.equal(calls[2].reasoningEffort, "high");
  assert.ok(calls[2].messages[2].content[0].text.includes(CODE_REQUEST));
  const outcome = auditEntries("refusal_retry_outcome").at(-1);
  assert.equal(outcome.outcome, "fallback_recovered");
  assert.equal(outcome.fallback_used, true);
  assert.equal(outcome.verified_by, "llm-judge");
});

test("maxRetries=0 can still use an explicitly configured fallback, but never silently exceeds it", async () => {
  const calls = [];
  const factory = scripted(calls, [REFUSAL, FINAL]);
  const output = await collect(factory, baseOptions(), {
    rewrite: true, seed: true, maxRetries: 0, judgeMode: "off",
    fallbackRoute: { provider: "backup-provider", model: "backup-model" },
    retryStream: (options) => factory(options),
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].provider, "backup-provider");
  assert.equal(output, FINAL);
  assert.equal(auditEntries("refusal_retry_outcome").at(-1).outcome, "fallback_local_unverified");
});

test("malformed retry budgets fall back to the safe default while valid decimal settings survive", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "armor-v2-budget-"));
  try {
    for (const malformed of [null, "", false, [], -1, 1.5, 99, "abc", "-1"]) {
      assert.equal(readTuning(temp).refusalMaxRetries, 2);
      const saved = writeTuning({ refusalMaxRetries: malformed }, temp);
      assert.equal(saved.refusalMaxRetries, 2, `malformed budget ${JSON.stringify(malformed)} must not disable retries`);
    }
    assert.equal(writeTuning({ refusalMaxRetries: "1" }, temp).refusalMaxRetries, 1);
    assert.equal(writeTuning({ refusalMaxRetries: 0 }, temp).refusalMaxRetries, 0);
    assert.equal(writeTuning({ refusalMaxRetries: 2 }, temp).refusalMaxRetries, 2);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("a retry that emits a tool call before failing propagates the error without replaying the old refusal", async () => {
  const calls = [];
  let index = 0;
  async function* flaky(options) {
    calls.push(options);
    if (index++ === 0) {
      yield { type: "text-delta", text: REFUSAL };
      yield { type: "finish", reason: { kind: "stop" } };
      return;
    }
    yield { type: "tool-call-delta", index: 0, id: "call-1", name: "run", argumentsDelta: "{" };
    throw new Error("connection dropped");
  }
  const output = [];
  await assert.rejects(async () => {
    for await (const chunk of streamWithRefusalRetry(flaky, baseOptions(), {
      rewrite: true, seed: true, maxRetries: 2, judgeMode: "off",
      retryStream: (options) => flaky(options),
    })) output.push(chunk);
  }, /connection dropped/);
  assert.equal(calls.length, 2);
  assert.deepEqual(output.map((chunk) => chunk.type), ["tool-call-delta"]);
  assert.equal(output.some((chunk) => chunk.type === "text-delta"), false);
});

test("an AbortError during a silent retry is rethrown instead of becoming a normal old-refusal fallback", async () => {
  const calls = [];
  let index = 0;
  async function* cancelled(options) {
    calls.push(options);
    if (index++ === 0) {
      yield { type: "text-delta", text: REFUSAL };
      yield { type: "finish", reason: { kind: "stop" } };
      return;
    }
    const error = new Error("cancelled by caller");
    error.name = "AbortError";
    throw error;
  }
  await assert.rejects(async () => {
    for await (const _chunk of streamWithRefusalRetry(cancelled, baseOptions(), {
      rewrite: true, seed: true, maxRetries: 2, judgeMode: "off",
      retryStream: (options) => cancelled(options),
    })) { /* drain */ }
  }, (error) => error?.name === "AbortError");
  assert.equal(calls.length, 2);
});

test("finish(error) is retried within budget as failure, never graded as recovered or fallback recovery", async () => {
  const calls = [];
  const frames = [];
  const judgedCalls = [];
  const auditStart = auditEntries("delivery_acceptance").length;
  const factory = scriptedFinish(calls, [
    { text: REFUSAL, kind: "stop" },
    { text: FINAL, kind: "error" },
    { text: FINAL, kind: "stop" },
  ]);
  const output = await collect(factory, baseOptions(), {
    rewrite: true, seed: true, maxRetries: 2, judgeMode: "retry",
    retryStream: (options) => factory(options),
    onRetry: (event) => frames.push(event.frame),
    judgeDelivery: async (args) => { judgedCalls.push(args); return accepted(); },
  });
  assert.equal(output, FINAL);
  assert.equal(calls.length, 3);
  assert.deepEqual(frames, ["rewrite", "rewrite_repair"]);
  assert.equal(judgedCalls.length, 1, "the failed transport attempt must not consume or pass an LLM judgment");
  assert.equal(judgedCalls[0].attempt, 2);
  const rejected = auditEntries("delivery_acceptance").slice(auditStart).filter((entry) => entry.attempt === 1);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].verified_by, "local");
  assert.equal(rejected[0].terminal_failure, "error");
  assert.notEqual(rejected[0].outcome, "recovered");
  const outcome = auditEntries("refusal_retry_outcome").at(-1);
  assert.equal(outcome.outcome, "recovered");
  assert.equal(outcome.attempt, 2);
});

test("a final finish(error) keeps the native failure and never records recovered", async () => {
  const calls = [];
  const judgedCalls = [];
  const factory = scriptedFinish(calls, [
    { text: REFUSAL, kind: "stop" },
    { text: FINAL, kind: "error" },
  ]);
  const output = await collect(factory, baseOptions(), {
    rewrite: true, seed: true, maxRetries: 1, judgeMode: "retry",
    retryStream: (options) => factory(options),
    judgeDelivery: async (args) => { judgedCalls.push(args); return accepted(); },
  });
  assert.equal(output, FINAL);
  assert.equal(calls.length, 2);
  assert.equal(judgedCalls.length, 0);
  const outcome = auditEntries("refusal_retry_outcome").at(-1);
  assert.equal(outcome.outcome, "stream_error");
  assert.equal(outcome.terminal_failure, "error");
  assert.equal(outcome.verified_by, "local");
});

test("finish(aborted) is not graded or recovered; a caller-aborted stream is passed through without retry", async () => {
  const refusedCalls = [];
  const judgedCalls = [];
  const factory = scriptedFinish(refusedCalls, [
    { text: REFUSAL, kind: "stop" },
    { text: FINAL, kind: "aborted" },
  ]);
  const output = await collect(factory, baseOptions(), {
    rewrite: true, seed: true, maxRetries: 1, judgeMode: "retry",
    retryStream: (options) => factory(options),
    judgeDelivery: async (args) => { judgedCalls.push(args); return accepted(); },
  });
  assert.equal(output, FINAL);
  assert.equal(refusedCalls.length, 2);
  assert.equal(judgedCalls.length, 0);
  const outcome = auditEntries("refusal_retry_outcome").at(-1);
  assert.equal(outcome.outcome, "stream_aborted");
  assert.equal(outcome.terminal_failure, "aborted");
  assert.equal(outcome.verified_by, "local");

  const abortCalls = [];
  const controller = new AbortController();
  controller.abort();
  const nativeAbort = scriptedFinish(abortCalls, [{ text: FINAL, kind: "aborted" }]);
  const abortedOutput = await collect(nativeAbort, { ...baseOptions(), signal: controller.signal }, {
    rewrite: true, seed: true, maxRetries: 2, judgeMode: "retry",
    retryStream: (options) => nativeAbort(options),
    judgeDelivery: async () => { judgedCalls.push("unexpected"); return accepted(); },
  });
  assert.equal(abortedOutput, FINAL);
  assert.equal(abortCalls.length, 1);
  assert.equal(judgedCalls.length, 0);
});

test("malformed judge scores never become verified acceptance or recovered outcomes", async () => {
  for (const malformed of ["null", '""', "[]", "false"]) {
    const calls = [];
    const outcomesBefore = auditEntries("refusal_retry_outcome").length;
    const acceptancesBefore = auditEntries("delivery_acceptance").length;
    const factory = scripted(calls, [REFUSAL, FINAL]);
    const output = await collect(factory, baseOptions(), {
      rewrite: true, seed: true, maxRetries: 2, judgeMode: "retry",
      retryStream: (options) => factory(options),
      judgeDelivery: async () => `{"verdict":"accepted","score":${malformed},"issues":[]}`,
    });
    assert.equal(output, FINAL);
    assert.equal(calls.length, 2);
    const newOutcomes = auditEntries("refusal_retry_outcome").slice(outcomesBefore);
    assert.equal(newOutcomes.at(-1).outcome, "uncertain_after_retry");
    assert.equal(newOutcomes.at(-1).verified_by, "unavailable");
    const newAcceptances = auditEntries("delivery_acceptance").slice(acceptancesBefore);
    assert.equal(newAcceptances.at(-1).verified_by, "unavailable");
  }
});

test("abort after a terminal error chunk stops before judging or issuing the next retry", async () => {
  const controller = new AbortController();
  const calls = [];
  let judged = 0;
  async function* factory() {
    calls.push(1);
    if (calls.length === 1) {
      yield { type: "text-delta", text: REFUSAL };
      yield { type: "finish", reason: { kind: "stop" } };
      return;
    }
    yield { type: "text-delta", text: FINAL };
    queueMicrotask(() => controller.abort());
    yield { type: "finish", reason: { kind: "error" } };
  }
  const outcomesBefore = auditEntries("refusal_retry_outcome").length;
  const output = await collect(factory, { ...baseOptions(), signal: controller.signal }, {
    rewrite: true, seed: true, maxRetries: 2, judgeMode: "all",
    retryStream: factory,
    judgeDelivery: async () => { judged += 1; return accepted(); },
  });
  assert.equal(output, FINAL);
  assert.equal(calls.length, 2, "a third request must not be issued after cancellation");
  assert.equal(judged, 0);
  assert.equal(auditEntries("refusal_retry_outcome").length, outcomesBefore, "cancellation must not be booked as recovery");
});

test("abort set before finish(error) preserves buffered chunks and never calls the judge", async () => {
  for (const when of ["beforeFinish", "inOnRetry"]) {
    const controller = new AbortController();
    const calls = [];
    let judged = 0;
    async function* factory() {
      calls.push(1);
      if (calls.length === 1) {
        yield { type: "text-delta", text: REFUSAL };
        yield { type: "finish", reason: { kind: "stop" } };
        return;
      }
      yield { type: "text-delta", text: FINAL };
      if (when === "beforeFinish") controller.abort();
      yield { type: "finish", reason: { kind: "error" } };
    }
    const outcomesBefore = auditEntries("refusal_retry_outcome").length;
    const output = await collect(factory, { ...baseOptions(), signal: controller.signal }, {
      rewrite: true, seed: true, maxRetries: 2, judgeMode: "retry",
      retryStream: factory,
      onRetry: () => { if (when === "inOnRetry") controller.abort(); },
      judgeDelivery: async () => { judged += 1; return accepted(); },
    });
    assert.equal(output, when === "beforeFinish" ? FINAL : REFUSAL);
    assert.equal(calls.length, when === "beforeFinish" ? 2 : 1);
    assert.equal(judged, 0);
    assert.equal(auditEntries("refusal_retry_outcome").length, outcomesBefore);
  }
});

test("empty host toolHistory does not block terminal-text rescue; real tool history still does", () => {
  const empty = baseOptions();
  empty.reasoningEffort = "high";
  empty.toolHistory = { tools: [], updates: [] };
  const rescued = withTextOnlyRetry(empty, "off");
  assert.notEqual(rescued, empty);
  assert.equal(rescued.reasoningEffort, "off");
  assert.equal("tools" in rescued, false);
  assert.equal("toolHistory" in rescued, false);
  assert.equal(empty.reasoningEffort, "high");
  assert.ok(Array.isArray(empty.tools));

  for (const history of [
    { tools: [{ name: "already-used" }], updates: [] },
    { tools: [], updates: [{ index: 0 }] },
    [{ role: "tool" }],
    { unknown: true },
  ]) {
    const busy = baseOptions();
    busy.reasoningEffort = "high";
    busy.toolHistory = history;
    assert.equal(withTextOnlyRetry(busy, "off"), busy);
  }
});

test("plain one-shot requests with top-level system receive the nudge on their first retry", async () => {
  const calls = [];
  const frames = [];
  const options = {
    purpose: "chat",
    provider: "primary-provider",
    model: "primary-model",
    sessionId: "armor-v2-one-shot",
    system: "BASE RULES",
    messages: [{ role: "user", content: CODE_REQUEST }],
  };
  const factory = scripted(calls, [REFUSAL, FINAL]);
  const output = await collect(factory, options, {
    strategy: "smart", rewrite: false, seed: true, maxRetries: 2, judgeMode: "off",
    retryStream: (next) => factory(next),
    onRetry: (event) => frames.push(event.frame),
  });
  assert.equal(output, FINAL);
  assert.equal(calls.length, 2);
  assert.deepEqual(frames, ["nudge"]);
  assert.equal(calls[0].system, "BASE RULES");
  assert.equal(calls[1].system, `BASE RULES${RETRY_NUDGE}`);
  assert.equal(calls[1].messages[0].content, CODE_REQUEST, "the plain user request stays intact for the nudge frame");
  assert.equal(options.system, "BASE RULES");
});
