import { gmDcHandoff } from "../scripts/core/gm-dc-handoff.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { attachMovementResult, confirmJump, movementContext, movementResult, renderMovementResult } from "../scripts/core/movement-result.js";
import { PF2eActionAdapter } from "../scripts/core/pf2e-action-adapter.js";

const action = (id) => ({ id, label: id, visibility: { roll: "public", outcome: "public" }, execution: { enabled: true, mode: "system", statistic: "athletics" } });
const jumper = { id: "long-jump", speed: 25, approach: "stride" };

test("Long Jump uses the kept total, rounded down, capped by land Speed", () => {
  assert.deepEqual(movementResult(jumper, "success", 23), { key: "Long", horizontal: 20 });
  assert.deepEqual(movementResult(jumper, "criticalSuccess", 42), { key: "Long", horizontal: 25 });
  assert.deepEqual(movementResult(jumper, "failure", 39), { key: "LongFallback", horizontal: 10 });
  assert.deepEqual(movementResult({ ...jumper, speed: 30 }, "criticalFailure", 8), { key: "LongProne", horizontal: 15 });
  assert.equal(movementResult({ ...jumper, speed: 10 }, "failure").horizontal, 0);
  assert.equal(movementResult({ ...jumper, speed: null }, "success", 23).key, "UnknownSpeed");
  assert.equal(movementResult({ ...jumper, approach: undefined }, "success", 23), null);
});

test("High Jump distinguishes all four degrees and applies Powerful Leap to horizontal distance and ordinary vertical Leap", () => {
  const high = { ...jumper, id: "high-jump", powerful: true };
  assert.deepEqual(movementResult(high, "criticalSuccess", 40), { key: "High", vertical: 8, horizontal: 15 });
  assert.deepEqual(movementResult(high, "success", 32), { key: "High", vertical: 5, horizontal: 10 });
  assert.deepEqual(movementResult(high, "failure", 29), { key: "High", vertical: 5, horizontal: 10 });
  assert.deepEqual(movementResult({ ...high, powerful: false }, "failure", 29), { key: "High", vertical: 3, horizontal: 5 });
  assert.deepEqual(movementResult(high, "criticalFailure", 10), { key: "HighProne" });
});

test("Cloud Jump multiplies successful Long Jump distance only and extends the cap for confirmed extra actions", () => {
  const cloud = { ...jumper, speed: 35, cloud: true, approach: "quick", extra: 2 };
  assert.equal(movementResult(cloud, "success", 33).horizontal, 90);
  assert.equal(movementResult({ ...cloud, extra: 0 }, "success", 33).horizontal, 35);
  assert.equal(movementResult(cloud, "failure", 33).horizontal, 15);
  assert.deepEqual(movementResult({ ...cloud, id: "high-jump" }, "success", 33), { key: "CloudHigh", vertical: 30 });
});

test("Climb and Swim use land Speed bands and leave alternate movement speeds outside the check calculation", () => {
  assert.equal(movementResult({ id: "climb", speed: 39 }, "success").horizontal, 5);
  assert.equal(movementResult({ id: "climb", speed: 40 }, "criticalSuccess").horizontal, 15);
  assert.equal(movementResult({ id: "swim", speed: 61 }, "criticalSuccess").horizontal, 25);
  assert.equal(movementResult({ id: "swim", speed: 25, alternateSpeed: true }, "success"), null);
  assert.equal(movementResult({ id: "climb", speed: 25 }, "criticalFailure").key, "Fall");
});

test("movement context reads prepared PF2e speeds and ignores secret or unrelated actions", () => {
  const actor = { system: { movement: { speeds: { land: { base: 25, value: 35 }, swim: { value: 15 } } } }, itemTypes: { feat: [{ slug: "quick-jump" }] } };
  assert.equal(movementContext(action("long-jump"), actor).speed, 35);
  assert.equal(movementContext(action("long-jump"), actor).quick, true);
  assert.equal(movementContext(action("swim"), actor).alternateSpeed, true);
  assert.equal(movementContext({ ...action("swim"), visibility: { roll: "blind", outcome: "gm" } }, actor), null);
  assert.equal(movementContext(action("seek"), actor), null);
});

test("short run-up produces one appropriately private non-roll message and forged player DCs are ignored", async () => {
  let choice = { approach: "short", dc: 1 };
  const minted = [];
  globalThis.game = { user: { isGM: false }, i18n: { localize: String, format: String }, settings: { get: () => "public" } };
  globalThis.foundry = { utils: { escapeHTML: String }, applications: { api: { DialogV2: { input: async () => choice } } } };
  globalThis.ChatMessage = {
    getSpeaker: () => ({}), applyMode: (data, mode) => ({ ...data, blind: mode === "blind" }), create: async (data) => minted.push(data)
  };
  assert.deepEqual(await confirmJump({ ...jumper }, 15, action("long-jump"), {}, { ctrlKey: true }), { dc: 15, automaticFailure: true });
  assert.equal(minted.length, 1);
  assert.equal(minted[0].blind, true);
  assert.equal(minted[0].flags["pf2e-action-forge"].movement.approach, "short");
  choice = { approach: "quick" };
  assert.equal(await confirmJump({ ...jumper }, 15, action("long-jump"), {}), null);
});

test("Quick Jump uses the PF2e Athletics check without enabling Stride roll options", async () => {
  let captured;
  const roll = { total: 25, degreeOfSuccess: 2 };
  globalThis.game = { i18n: { localize: String } };
  const result = await new PF2eActionAdapter().execute({
    definition: action("long-jump"), difficultyClass: { value: 20, visible: false }, jumpWithoutStride: true,
    actor: { getStatistic: () => ({ roll: async (options) => { captured = options; return roll; } }) }
  });
  assert.equal(result.results[0].outcome, "success");
  assert.deepEqual(captured.dc, { value: 20, visible: false });
  assert.deepEqual(captured.extraRollOptions, ["action:leap", "action:long-jump"]);
});

test("interprets the current roll once per rendered card and keeps blind results hidden from players", async () => {
  let updates = 0;
  let message = { id: "example", isAuthor: true, isContentVisible: true, blind: true, rolls: [{ total: 23, degreeOfSuccess: 2 }],
    setFlag: async (module, key, value) => { updates++; message.flags = { [module]: { [key]: value } }; }
  };
  await attachMovementResult(message, jumper);
  await attachMovementResult(message, jumper);
  assert.equal(updates, 1);
  const items = [];
  const content = { querySelector: () => items[0], append: (p) => items.push(p) };
  const html = { querySelector: () => content };
  globalThis.document = { createElement: () => ({}) };
  globalThis.game = { user: { isGM: false }, i18n: { lang: "en", format: (key, values) => key + " " + Object.values(values).join(" ") } };
  renderMovementResult(message, html);
  assert.equal(items.length, 0);
  game.user.isGM = true;
  renderMovementResult(message, html);
  renderMovementResult(message, html);
  assert.equal(items.length, 1);
  assert.match(items[0].textContent, /Distance 20 6\.1/);
  items.pop();
  message = { ...message, id: "reroll", flags: { pf2e: message.flags.pf2e }, rolls: [{ total: 41, degreeOfSuccess: 3 }] };
  renderMovementResult(message, html);
  assert.match(items[0].textContent, /Distance 25 7\.62/);
});

test("movement interpretation localization contains matching keys and interpolation placeholders", async () => {
  const read = async (lang) => Object.fromEntries(Object.entries(JSON.parse(await readFile(new URL(`../lang/${lang}.json`, import.meta.url), "utf8"))).filter(([key]) => key.startsWith("PF2EActionForge.Result.")));
  const en = await read("en");
  const de = await read("de");
  assert.deepEqual(Object.keys(en).sort(), Object.keys(de).sort());
  for (const [key, value] of Object.entries(en)) {
    assert.deepEqual(value.match(/\{[^}]+\}/g)?.sort(), de[key].match(/\{[^}]+\}/g)?.sort(), key);
  }
});

test("a player requests an adjusted jump DC through the current GM handoff", async (t) => {
  let choice = { approach: "stride", dcMode: "request", dc: 1 };
  globalThis.game = { user: { isGM: false }, i18n: { localize: String } };
  globalThis.foundry = { applications: { api: { DialogV2: { input: async () => choice } } } };
  const request = t.mock.method(gmDcHandoff, "request", async () => ({ ok: true, dc: 19 }));
  const definition = action("long-jump");
  const actor = {};
  assert.deepEqual(await confirmJump({ ...jumper }, 15, definition, actor), { dc: { value: 19, visible: false }, automaticFailure: false });
  assert.deepEqual(request.mock.calls[0].arguments, [{ definition, actor }]);
  choice = { ...choice, dcMode: "standard" };
  assert.deepEqual(await confirmJump({ ...jumper }, 15, definition, actor), { dc: 15, automaticFailure: false });
  assert.equal(request.mock.callCount(), 1);
});

test("German jump cards count whole gap squares and the landing square from takeoff", async () => {
  const de = JSON.parse(await readFile(new URL("../lang/de.json", import.meta.url), "utf8"));
  globalThis.document = { createElement: () => ({}) };
  globalThis.game = {
    user: { isGM: false },
    i18n: { lang: "de", format: (key, values) => de[key].replace(/\{(\w+)\}/g, (_match, field) => values[field]) }
  };
  const display = (context, total, degreeOfSuccess) => {
    let output = "";
    renderMovementResult({
      flags: { pf2e: { actionForgeMovement: context } }, isContentVisible: true,
      rolls: [{ total, degreeOfSuccess }]
    }, { querySelector: () => ({ querySelector: () => null, append: p => { output = p.textContent; } }) });
    return output;
  };
  assert.match(display(jumper, 18, 2), /4,57 m.*überspringst du bei voller Weite 2 Felder und landest im 3\. Feld/);
  const high = { ...jumper, id: "high-jump" };
  assert.match(display(high, 41, 3), /hoch und.*überspringst du bei voller Weite ein Feld und landest im 2\. Feld/);
  assert.match(display(high, 31, 2), /kein ganzes Feld und landest im ersten Feld/);
  assert.doesNotMatch(display(high, 8, 0), /Standardraster/);
  assert.doesNotMatch(display({ ...high, cloud: true }, 33, 2), /Standardraster/);
});
