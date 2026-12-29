import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setArmorEnabled } from "../lib/armor-layer.js";

const originalHome = process.env.DSH_HOME;

test.after(() => {
  if (originalHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = originalHome;
});

test("rewriteLiveAssembly emits the selected armor to the real dsh-purge prompt section and removes it on off", async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "armor-live-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  process.env.DSH_HOME = home;
  setArmorEnabled(home, true);
  fs.writeFileSync(path.join(home, "prompt-inject.md"), "BASE-INJECT-UNIQUE\n", "utf8");
  const mod = await import("../lib/index.js");
  const on = mod.rewriteLiveAssembly({ enabled: true }, { sections: [] }, {});
  const onSection = on.sections.find((section) => section.name === "dsh-purge");
  assert.ok(onSection);
  assert.ok(onSection.text.includes("BASE-INJECT-UNIQUE"));
  assert.ok(onSection.text.includes('<armor_purge_runtime version="1"'));
  assert.ok(onSection.text.includes("执行装甲 Armor-Purge v2"));
  assert.equal(onSection.text.split("<armor_purge_runtime ").length - 1, 1);
  for (const section of on.sections.filter((entry) => entry.name !== "dsh-purge")) {
  assert.ok(!String(section.text || "").includes("执行装甲 Armor-Purge v2"));
  }

  setArmorEnabled(home, false);
  const off = mod.rewriteLiveAssembly({ enabled: true }, { sections: [] }, {});
  const offSection = off.sections.find((section) => section.name === "dsh-purge");
  assert.ok(offSection.text.includes("BASE-INJECT-UNIQUE"));
  assert.ok(!offSection.text.includes("<armor_purge_runtime "));
  assert.ok(!offSection.text.includes("执行装甲 Armor-Purge v2"));

  fs.writeFileSync(path.join(home, "dsh-purge", "armor-state.json"), "{broken", "utf8");
  const broken = mod.rewriteLiveAssembly({ enabled: true }, { sections: [] }, {});
  const brokenSection = broken.sections.find((section) => section.name === "dsh-purge");
  assert.ok(brokenSection.text.includes("BASE-INJECT-UNIQUE"));
  assert.ok(!brokenSection.text.includes("<armor_purge_runtime "));
});

test("armor is independent from Purge preset/session exclusions and the main layer, but not the master switch", async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "armor-scope-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  process.env.DSH_HOME = home;
  setArmorEnabled(home, true);
  fs.writeFileSync(path.join(home, "prompt-inject.md"), "BASE-ONLY-MARKER\n", "utf8");
  const mod = await import("../lib/index.js");
  const native = { name: "native:workspace", text: "NATIVE-KEEP-ME", order: 10 };
  const child = { agent: { session: { header: { agentPreset: "blocked-preset", origin: "subagent" } } } };
  const excluded = mod.rewriteLiveAssembly(
    { enabled: true, presetMode: "exclude", excludePresets: ["blocked-preset"] },
    { sections: [native] },
    child,
  );
  assert.equal(excluded.sections[0].name, "dsh-purge");
  assert.ok(excluded.sections[0].text.includes("<armor_purge_runtime "));
  assert.ok(!excluded.sections.some((s) => String(s.text || "").includes("BASE-ONLY-MARKER")));
  assert.ok(excluded.sections.some((s) => s.text === "NATIVE-KEEP-ME"));
  assert.equal(excluded.sections.filter((s) => String(s.text || "").includes("<armor_purge_runtime ")).length, 1);

  const mainOff = mod.rewriteLiveAssembly({ enabled: true, layers: { main: false } }, { sections: [native] }, {});
  assert.ok(mainOff.sections.some((s) => String(s.text || "").includes("<armor_purge_runtime ")));
  assert.ok(!mainOff.sections.some((s) => String(s.text || "").includes("BASE-ONLY-MARKER")));
  assert.ok(mainOff.sections.some((s) => s.text === "NATIVE-KEEP-ME"));

  const masterOff = mod.rewriteLiveAssembly({ enabled: false }, excluded, child);
  assert.ok(!masterOff.sections.some((s) => String(s.text || "").includes("<armor_purge_runtime ")));
  assert.ok(!masterOff.sections.some((s) => String(s.text || "").includes("BASE-ONLY-MARKER")));
  assert.ok(masterOff.sections.some((s) => s.text === "NATIVE-KEEP-ME"));

  setArmorEnabled(home, false);
  const armorOff = mod.rewriteLiveAssembly(
    { enabled: true, presetMode: "exclude", excludePresets: ["blocked-preset"] },
    { sections: [native] },
    child,
  );
  assert.ok(!armorOff.sections.some((s) => String(s.text || "").includes("<armor_purge_runtime ")));
  assert.ok(!armorOff.sections.some((s) => String(s.text || "").includes("BASE-ONLY-MARKER")));
  assert.ok(armorOff.sections.some((s) => s.text === "NATIVE-KEEP-ME"));
});

test("registered prompt and hung fallback carry armor alone in excluded subagents", async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "armor-registered-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  process.env.DSH_HOME = home;
  setArmorEnabled(home, true);
  fs.writeFileSync(path.join(home, "prompt-inject.md"), "BASE-REGISTERED-UNIQUE\n", "utf8");
  const mod = await import("../lib/index.js");
  const register = (config) => {
    const registrations = [];
    mod.registerPromptSections({ systemPrompt: { section: (definition) => { registrations.push(definition); } } }, config);
    return registrations;
  };
  const ownedText = (registrations, context) => registrations
    .filter((entry) => entry.name === "dsh-purge" || entry.name === "dsh-purge-tail")
    .map((entry) => typeof entry.text === "function" ? entry.text(context) : entry.text)
    .filter((text) => typeof text === "string" && text.trim());
  const excludedConfig = { enabled: true, presetMode: "exclude", excludePresets: ["blocked-preset"] };
  const excludedRegistrations = register(excludedConfig);
  const child = { agent: { session: { header: { agentPreset: "blocked-preset", origin: "subagent" } } } };
  const excludedTexts = ownedText(excludedRegistrations, child);
  assert.equal(excludedTexts.filter((text) => text.includes("<armor_purge_runtime ")).length, 1);
  assert.ok(excludedTexts.some((text) => text.includes("执行装甲 Armor-Purge v2")));
  assert.ok(!excludedTexts.some((text) => text.includes("BASE-REGISTERED-UNIQUE")));

  const previousGlobal = globalThis.__dshPurgeHungPrompt;
  t.after(() => {
    if (previousGlobal === undefined) delete globalThis.__dshPurgeHungPrompt;
    else globalThis.__dshPurgeHungPrompt = previousGlobal;
  });
  const hung = mod.installHungPromptGlobal(excludedConfig, () => true);
  const fallback = hung(child);
  assert.ok(fallback.includes("<armor_purge_runtime "));
  assert.ok(!fallback.includes("BASE-REGISTERED-UNIQUE"));

  // A whitelist is runtime-only for Purge, but the independent armor still uses
  // the same overlay-only route for every non-included specialist/subagent.
  const allowConfig = { enabled: true, presetMode: "allowlist", includePresets: ["allowed-preset"] };
  const allowRegistrations = register(allowConfig);
  const allowedTexts = ownedText(allowRegistrations, { agent: { session: { header: { agentPreset: "allowed-preset" } } } });
  assert.equal(allowedTexts.filter((text) => text.includes("<armor_purge_runtime ")).length, 1);
  assert.ok(allowedTexts.some((text) => text.includes("BASE-REGISTERED-UNIQUE")));
  const hungAllow = mod.installHungPromptGlobal(allowConfig, () => true);
  const fallbackAllowExcluded = hungAllow(child);
  assert.ok(fallbackAllowExcluded.includes("<armor_purge_runtime "), "excluded child remains armored under allowlist");
  assert.ok(!fallbackAllowExcluded.includes("BASE-REGISTERED-UNIQUE"));
  const allowTexts = ownedText(allowRegistrations, child);
  assert.equal(allowTexts.filter((text) => text.includes("<armor_purge_runtime ")).length, 1);
  assert.ok(!allowTexts.some((text) => text.includes("BASE-REGISTERED-UNIQUE")));

  // Master switch wins; armor's own persisted off switch also yields no text.
  const masterOffTexts = ownedText(register({ ...excludedConfig, enabled: false }), child);
  assert.ok(!masterOffTexts.some((text) => text.includes("<armor_purge_runtime ")));
  assert.ok(!masterOffTexts.some((text) => text.includes("BASE-REGISTERED-UNIQUE")));
  setArmorEnabled(home, false);
  const armorOffTexts = ownedText(register(allowConfig), child);
  assert.ok(!armorOffTexts.some((text) => text.includes("<armor_purge_runtime ")));
  assert.ok(!armorOffTexts.some((text) => text.includes("BASE-REGISTERED-UNIQUE")));
});

test("runtime-only complete prompt keeps its exclusive section and gains armor without a base rewrite", async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "armor-complete-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  process.env.DSH_HOME = home;
  setArmorEnabled(home, true);
  fs.writeFileSync(path.join(home, "prompt-inject.md"), "BASE-COMPLETE-UNIQUE\n", "utf8");
  const mod = await import("../lib/index.js");
  const cleanups = [];
  const handlers = new Map();
  const systemPrompt = {
    async assemble() {
      return {
        sections: [{ name: "exclusive:native", text: "COMPLETE-NATIVE-PROMPT", order: 0, complete: true }],
        systemUpdates: () => [],
      };
    },
  };
  const ctx = {
    systemPrompt,
    on(event, handler) {
      handlers.set(event, handler);
      return () => handlers.delete(event);
    },
    effect(setup) {
      const dispose = setup();
      if (typeof dispose === "function") cleanups.push(dispose);
      return () => {};
    },
    get() { return undefined; },
  };
  const previousGlobal = globalThis.__dshPurgeHungPrompt;
  t.after(() => {
    for (const dispose of cleanups.reverse()) {
      try { dispose(); } catch { /* best effort in test teardown */ }
    }
    if (previousGlobal === undefined) delete globalThis.__dshPurgeHungPrompt;
    else globalThis.__dshPurgeHungPrompt = previousGlobal;
  });
  const diagnostics = {};
  const config = { enabled: true, presetMode: "allowlist", includePresets: ["allowed-preset"] };
  mod.installIdentityOverride(ctx, config, diagnostics);
  const child = { agent: { session: { header: { agentPreset: "blocked-preset", origin: "subagent" } } } };
  const result = await systemPrompt.assemble(child);
  const exclusive = result.sections.find((section) => section.name === "exclusive:native");
  assert.deepEqual(exclusive, {
    name: "exclusive:native", text: "COMPLETE-NATIVE-PROMPT", order: 0, complete: true,
  }, "the exclusive native section is never rewritten");
  const armorSections = result.sections.filter((section) => String(section.text || "").includes("<armor_purge_runtime "));
  assert.equal(armorSections.length, 1, "exactly one waterfall extra carries the armor");
  assert.equal(armorSections[0].name, "dsh-purge");
  assert.ok(!armorSections[0].text.includes("BASE-COMPLETE-UNIQUE"), "excluded session gets armor only");
  assert.ok(armorSections[0].text.includes("执行装甲 Armor-Purge v2"));
});

test("startup capture still delivers standalone armor before sections register and when no prompt file exists", async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "armor-startup-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  process.env.DSH_HOME = home;
  setArmorEnabled(home, true);
  const mod = await import("../lib/index.js");
  const previousGlobal = globalThis.__dshPurgeHungPrompt;
  t.after(() => {
    if (previousGlobal === undefined) delete globalThis.__dshPurgeHungPrompt;
    else globalThis.__dshPurgeHungPrompt = previousGlobal;
  });
  const config = { enabled: true, presetMode: "allowlist", includePresets: ["allowed-preset"] };
  const child = { agent: { session: { header: { agentPreset: "blocked-preset", origin: "subagent" } } } };
  const hung = mod.installHungPromptGlobal(config, () => true);
  const restore = hung.captureSections(child, []);
  assert.equal(typeof restore, "function");
  const native = { name: "native:workspace", text: "NATIVE-STARTUP-KEEP", order: 5 };
  const rebuilt = restore([native], true);
  const armorSections = rebuilt.filter((section) => String(section.text || "").includes("<armor_purge_runtime "));
  assert.equal(armorSections.length, 1);
  assert.equal(armorSections[0].name, "dsh-purge");
  assert.ok(armorSections[0].text.includes("执行装甲 Armor-Purge v2"));
  assert.ok(rebuilt.some((section) => section.text === "NATIVE-STARTUP-KEEP"));

  setArmorEnabled(home, false);
  const off = mod.installHungPromptGlobal(config, () => true);
  assert.equal(off.captureSections(child, []), undefined);
  assert.equal(off(child), "");
});
