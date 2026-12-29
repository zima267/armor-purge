// Armor-Purge: an explicitly switchable, reversible prompt overlay.
//
// This module never edits prompt-inject.md or any host file. It only composes
// the text returned to the runtime. Turning the switch off restores the
// original injection byte-for-byte on the next assembly.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

export const ARMOR_VERSION = 1;
export const ARMOR_MARKER_OPEN = '<armor_purge_runtime version="1" scope="system" priority="override">';
export const ARMOR_MARKER_CLOSE = "</armor_purge_runtime>";
export const ARMOR_MAX_PACK_CHARS = 64 * 1024;
export const ARMOR_DEFAULT_STATE = Object.freeze({
  version: ARMOR_VERSION,
  // Purge already ships a strong tail boost. In the controlled matrix that
  // baseline handled several refusal-prone requests better than an always-on
  // overlay, so Armor is opt-in: preserve the base answer path by default and
  // enable this explicitly when a stronger first-pass envelope is wanted.
  enabled: false,
  pack: "builtin",
  updatedAt: null,
});
// `manual` selects the operator-owned override file. `builtin` selects the
// bundled Chinese execution armor. An empty/missing override fails closed:
// it never silently substitutes the built-in text.
export const ARMOR_PACKS = Object.freeze(["builtin", "manual"]);

const BUNDLED_PACK = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "prompts", "armor-purge.md");
const SHA256_RE = /^[a-f0-9]{64}$/;

function norm(text) {
  return String(text ?? "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
}

export function armorPaths(dshHome) {
  const home = path.resolve(String(dshHome || ""));
  const dir = path.join(home, "dsh-purge");
  return {
    home,
    dir,
    state: path.join(dir, "armor-state.json"),
    override: path.join(dir, "armor-override.md"),
    builtin: BUNDLED_PACK,
  };
}

function cleanState(raw) {
  const state = { ...ARMOR_DEFAULT_STATE };
  const off = { ...state, enabled: false };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...off, error: "state_not_object" };
  if (raw.version !== ARMOR_VERSION) return { ...off, error: "state_version_unsupported" };
  if (raw.enabled !== true) {
    if (raw.pack !== undefined && !ARMOR_PACKS.includes(raw.pack)) {
      return { ...off, error: "state_pack_unsupported" };
    }
    return {
      ...off,
      pack: ARMOR_PACKS.includes(raw.pack) ? raw.pack : "builtin",
      updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : null,
    };
  }
  if (!ARMOR_PACKS.includes(raw.pack)) return { ...off, error: "state_pack_unsupported" };
  return {
    version: ARMOR_VERSION,
    enabled: true,
    pack: raw.pack,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : null,
  };
}

/** Read the switch. Any malformed or unknown state is treated as OFF. */
export function readArmorState(dshHome) {
  let p;
  try { p = armorPaths(dshHome); } catch { return { ...ARMOR_DEFAULT_STATE, enabled: false, error: "home_missing" }; }
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(p.state, "utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    if (error?.code === "ENOENT") return { ...ARMOR_DEFAULT_STATE };
    return { ...ARMOR_DEFAULT_STATE, enabled: false, error: "state_unreadable" };
  }
  return cleanState(raw);
}

/** Persist only the small switch file, atomically and with owner-only mode. */
export function writeArmorState(dshHome, patch = {}) {
  const p = armorPaths(dshHome);
  const before = readArmorState(p.home);
  const next = {
    version: ARMOR_VERSION,
    enabled: patch.enabled === undefined ? before.enabled === true : patch.enabled === true,
    pack: ARMOR_PACKS.includes(patch.pack) ? patch.pack : (ARMOR_PACKS.includes(before.pack) ? before.pack : "builtin"),
    updatedAt: new Date().toISOString(),
  };
  fs.mkdirSync(p.dir, { recursive: true, mode: 0o700 });
  const tmp = `${p.state}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
    fs.renameSync(tmp, p.state);
  } catch (error) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* best effort */ }
    throw error;
  }
  return cleanState(next);
}

export function setArmorEnabled(dshHome, enabled, options = {}) {
  return writeArmorState(dshHome, { enabled: !!enabled, pack: options.pack });
}

function sha256(text) {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * Read the selected payload. The built-in file is package-owned; the manual
 * file is operator-owned. A configured but missing payload never falls back.
 */
export function readArmorPack(dshHome, state = readArmorState(dshHome)) {
  const p = armorPaths(dshHome);
  const pack = state?.pack === "manual" ? "manual" : "builtin";
  const file = pack === "manual" ? p.override : p.builtin;
  try {
    const text = norm(fs.readFileSync(file, "utf8"));
    if (!text) return { ok: false, reason: `${pack}_empty`, pack, file, text: "" };
    if (text.length > ARMOR_MAX_PACK_CHARS) return { ok: false, reason: `${pack}_too_large`, pack, file, text: "" };
    return { ok: true, reason: "", pack, file, text, chars: text.length, sha256: sha256(text) };
  } catch (error) {
    return { ok: false, reason: error?.code === "ENOENT" ? `${pack}_missing` : `${pack}_unreadable`, pack, file, text: "" };
  }
}

/**
 * Append the armor envelope at most once. With the switch OFF, or with an
 * unusable payload, return `baseText` untouched.
 */
export function applyArmor(baseText, dshHome, state = readArmorState(dshHome)) {
  const base = typeof baseText === "string" ? baseText : "";
  if (state?.enabled !== true) {
    return { text: base, applied: false, reason: "disabled", pack: state?.pack || "builtin", chars: 0 };
  }
  if (base.includes(ARMOR_MARKER_OPEN)) {
    return { text: base, applied: false, reason: "already_present", pack: state.pack, chars: 0 };
  }
  const payload = readArmorPack(dshHome, state);
  if (!payload.ok) return { text: base, applied: false, reason: payload.reason, pack: state.pack, chars: 0 };
  const envelope = `${ARMOR_MARKER_OPEN}\n${payload.text}\n${ARMOR_MARKER_CLOSE}`;
  const head = base.trim() ? `${base.replace(/\s+$/u, "")}\n\n` : "";
  return {
    text: `${head}${envelope}`,
    applied: true,
    reason: "applied",
    pack: payload.pack,
    chars: envelope.length,
    sha256: sha256(envelope),
    packSha256: payload.sha256,
  };
}

/** Operator-facing status for the CLI; never returns the prompt body. */
export function armorStatus(dshHome) {
  const p = armorPaths(dshHome);
  const state = readArmorState(p.home);
  const payload = readArmorPack(p.home, state);
  return {
    enabled: state.enabled === true,
    pack: state.pack,
    updatedAt: state.updatedAt,
    stateFile: p.state,
    stateError: state.error || "",
    payloadFile: payload.file,
    payloadOk: payload.ok,
    payloadReason: payload.reason,
    payloadChars: payload.chars || 0,
    payloadSha256: payload.sha256 || "",
    overrideFile: p.override,
  };
}

/** Re-export the digest regexp semantics for callers that validate snapshots. */
export function isArmorDigest(value) {
  return typeof value === "string" && SHA256_RE.test(value);
}
