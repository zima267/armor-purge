import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ARMOR_MARKER_CLOSE,
  ARMOR_MARKER_OPEN,
  ARMOR_MAX_PACK_CHARS,
  applyArmor,
  armorPaths,
  armorStatus,
  isArmorDigest,
  readArmorState,
  setArmorEnabled,
} from "../lib/armor-layer.js";

function tmpHome(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "armor-layer-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("missing state defaults OFF; explicitly enabling delivers the bundled packed armor once", (t) => {
  const home = tmpHome(t);
  const base = "BASE-RUNTIME-PROMPT\n";
  const state = readArmorState(home);
  assert.equal(state.enabled, false);
  assert.equal(state.error, undefined);
  assert.equal(applyArmor(base, home).text, base);
  assert.equal(applyArmor(base, home).reason, "disabled");
  setArmorEnabled(home, true);
  const enabled = readArmorState(home);
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.pack, "builtin");
  assert.equal(enabled.error, undefined);
  const first = applyArmor(base, home);
  assert.equal(first.applied, true);
  assert.equal(first.reason, "applied");
  assert.equal(first.pack, "builtin");
  assert.ok(first.text.startsWith(`${base}\n${ARMOR_MARKER_OPEN}\n`));
  assert.ok(first.text.includes("执行装甲 Armor-Purge v2"));
  assert.ok(first.text.endsWith(`\n${ARMOR_MARKER_CLOSE}`));
  assert.equal(isArmorDigest(first.sha256), true);
  assert.equal(isArmorDigest(first.packSha256), true);
  assert.equal(isArmorDigest("not-a-digest"), false);
  // The base string is immutable and a second pass cannot stack copies.
  assert.equal(base, "BASE-RUNTIME-PROMPT\n");
  const second = applyArmor(first.text, home);
  assert.equal(second.applied, false);
  assert.equal(second.reason, "already_present");
  assert.equal(second.text, first.text);
  assert.equal(second.text.split(ARMOR_MARKER_OPEN).length - 1, 1);
});

test("off restores the original text byte-for-byte; on re-enables it", (t) => {
  const home = tmpHome(t);
  const base = "  原始提示词\n\t保留前后空白  \n";
  setArmorEnabled(home, true);
  const on = applyArmor(base, home);
  assert.equal(on.applied, true);
  const offState = setArmorEnabled(home, false);
  assert.equal(offState.enabled, false);
  const off = applyArmor(base, home);
  assert.equal(off.applied, false);
  assert.equal(off.reason, "disabled");
  assert.equal(off.text, base);
  const again = setArmorEnabled(home, true);
  assert.equal(again.enabled, true);
  assert.equal(again.pack, "builtin");
  assert.equal(applyArmor(base, home).applied, true);
});

test("pack selection is retained while off and reported by status", (t) => {
  const home = tmpHome(t);
  const paths = armorPaths(home);
  fs.mkdirSync(paths.dir, { recursive: true });
  fs.writeFileSync(paths.override, "OPERATOR PACK\n", "utf8");
  const selected = setArmorEnabled(home, false, { pack: "manual" });
  assert.equal(selected.enabled, false);
  assert.equal(selected.pack, "manual");
  assert.equal(readArmorState(home).pack, "manual");
  assert.equal(armorStatus(home).pack, "manual");
  const again = setArmorEnabled(home, true);
  assert.equal(again.enabled, true);
  assert.equal(again.pack, "manual");
  assert.ok(applyArmor("BASE", home).text.includes("OPERATOR PACK"));
});

test("manual pack is operator-owned and a missing or oversized payload fails closed", (t) => {
  const home = tmpHome(t);
  const paths = armorPaths(home);
  fs.mkdirSync(paths.dir, { recursive: true });
  fs.writeFileSync(paths.override, "  MANUAL-ARMOR-ONLY\n", "utf8");
  const state = setArmorEnabled(home, true, { pack: "manual" });
  assert.equal(state.pack, "manual");
  const applied = applyArmor("BASE", home);
  assert.equal(applied.applied, true);
  assert.equal(applied.pack, "manual");
  assert.ok(applied.text.includes("MANUAL-ARMOR-ONLY"));
  assert.ok(!applied.text.includes("执行装甲 Armor-Purge v2"));
  assert.ok(!applied.text.includes("MANUAL-ARMOR-ONLY\n\n"));

  fs.rmSync(paths.override);
  const missing = applyArmor("BASE-KEEP", home);
  assert.equal(missing.applied, false);
  assert.equal(missing.reason, "manual_missing");
  assert.equal(missing.text, "BASE-KEEP");

  fs.writeFileSync(paths.override, "x".repeat(ARMOR_MAX_PACK_CHARS + 1), "utf8");
  const huge = applyArmor("BASE-KEEP", home);
  assert.equal(huge.applied, false);
  assert.equal(huge.reason, "manual_too_large");
  assert.equal(huge.text, "BASE-KEEP");
});

test("malformed state and unknown pack fail closed instead of injecting defaults", (t) => {
  for (const [name, body, expectedError] of [
    ["bad-json", "{not-json", "state_unreadable"],
    ["wrong-version", JSON.stringify({ version: 99, enabled: true, pack: "builtin" }), "state_version_unsupported"],
    ["unknown-pack", JSON.stringify({ version: 1, enabled: true, pack: "remote" }), "state_pack_unsupported"],
  ]) {
    const home = tmpHome(t);
    const paths = armorPaths(home);
    fs.mkdirSync(paths.dir, { recursive: true });
    fs.writeFileSync(paths.state, body, "utf8");
    const state = readArmorState(home);
    assert.equal(state.enabled, false, name);
    assert.equal(state.error, expectedError, name);
    const result = applyArmor("BASE", home);
    assert.equal(result.applied, false, name);
    assert.equal(result.reason, "disabled", name);
    assert.equal(result.text, "BASE", name);
    assert.equal(armorStatus(home).stateError, expectedError, name);
  }
});

test("Armor never writes the operator prompt or leaves atomic-write debris", (t) => {
  const home = tmpHome(t);
  const injected = path.join(home, "prompt-inject.md");
  const original = "USER OWNED PROMPT — DO NOT TOUCH\n";
  fs.writeFileSync(injected, original, "utf8");
  setArmorEnabled(home, false);
  setArmorEnabled(home, true, { pack: "builtin" });
  assert.equal(fs.readFileSync(injected, "utf8"), original);
  const paths = armorPaths(home);
  const debris = fs.readdirSync(paths.dir).filter((name) => name.endsWith(".tmp"));
  assert.deepEqual(debris, []);
  const status = armorStatus(home);
  assert.equal(status.enabled, true);
  assert.equal(status.payloadOk, true);
  assert.equal(status.payloadReason, "");
  assert.ok(status.payloadChars > 500);
  assert.equal("text" in status, false);
  assert.equal("payload" in status, false);
});
