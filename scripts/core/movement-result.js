import { gmDcHandoff } from "./gm-dc-handoff.js";

const MODULE_ID = "pf2e-action-forge";
const PREFIX = "PF2EActionForge.Result.";
const DEGREES = ["criticalFailure", "failure", "success", "criticalSuccess"];
const JUMPS = new Set(["long-jump", "high-jump"]);

function speedFor(actor, type) {
  const current = actor.system?.movement?.speeds?.[type]?.value;
  const legacy = type === "land"
    ? actor.system?.attributes?.speed?.total
    : actor.system?.attributes?.speed?.otherSpeeds?.find((speed) => speed.type === type)?.total;
  const value = current ?? legacy;
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function hasFeat(actor, slug) {
  return actor.itemTypes?.feat?.some((feat) => feat.slug === slug) ?? false;
}

export function movementContext(action, actor) {
  if (action.visibility?.roll !== "public" || action.visibility?.outcome !== "public") return null;
  const id = action.id;
  const speed = speedFor(actor, "land");
  if (JUMPS.has(id)) {
    return {
      id, speed,
      quick: hasFeat(actor, "quick-jump"),
      powerful: hasFeat(actor, "powerful-leap"),
      cloud: hasFeat(actor, "cloud-jump")
    };
  }
  if (id === "climb" || id === "swim") {
    return { id, speed, alternateSpeed: speedFor(actor, id) > 0 };
  }
  return null;
}

export async function confirmJump(context, dc, action, actor, event) {
  if (!JUMPS.has(context?.id)) return { dc };
  const i18n = game.i18n;
  const isGM = game.user.isGM;
  const choice = await foundry.applications.api.DialogV2.input({
    window: { title: i18n.localize(PREFIX + "JumpSetup") },
    content: `
      <label>${i18n.localize(PREFIX + "Approach")}
        <select name="approach" required>
          <option value="" selected disabled>—</option>
          <option value="stride" ${context.speed !== null && context.speed < 10 ? "disabled" : ""}>${i18n.localize(PREFIX + "Stride")}</option>
          ${context.quick ? `<option value="quick">${i18n.localize(PREFIX + "Quick")}</option>` : ""}
          <option value="short">${i18n.localize(PREFIX + "Short")}</option>
        </select>
      </label>
      ${context.cloud ? `<label>${i18n.localize(PREFIX + "ExtraActions")}
        <select name="extra"><option value="0">0</option><option value="1">1</option><option value="2">2</option></select>
      </label>` : ""}
      ${isGM ? `<label>${i18n.localize(PREFIX + "SituationalDC")}
        <input type="number" name="dc" value="${dc}" min="0" max="60" step="1" required>
      </label>` : `<label>${i18n.localize(PREFIX + "SituationalDC")}<select name="dcMode"><option value="standard">${i18n.localize(PREFIX + "StandardDC")}</option><option value="request">${i18n.localize(PREFIX + "RequestDC")}</option></select></label>`}`,
    rejectClose: false,
    modal: true
  });
  const approach = choice?.approach;
  if (!["stride", "short", "quick"].includes(approach)) return null;
  if (approach === "quick" && !context.quick) return null;
  if (approach === "stride" && context.speed !== null && context.speed < 10) return null;
  const extra = Number(choice.extra ?? 0);
  if (!Number.isInteger(extra) || extra < 0 || extra > (context.cloud ? (approach === "quick" ? 2 : 1) : 0)) {
    ui.notifications.warn(i18n.localize(PREFIX + "InvalidActions"));
    return null;
  }
  let selectedDc = isGM ? Number(choice.dc) : dc;
  if (!Number.isInteger(selectedDc) || selectedDc < 0 || selectedDc > 60) return null;
  if (approach !== "short" && !isGM && choice.dcMode === "request") {
    const handoff = await gmDcHandoff.request({ definition: action, actor });
    if (!handoff.ok) {
      const key = handoff.reason === "rejected" ? "Rejected" : handoff.reason === "no-active-gm" ? "NoActiveGM" : "Unavailable";
      ui.notifications.warn(i18n.localize("PF2EActionForge.GMDC." + key));
      return null;
    }
    selectedDc = { value: handoff.dc, visible: false };
  }
  Object.assign(context, { approach, extra });
  if (approach === "short") {
    const mode = event?.ctrlKey || event?.metaKey
      ? (isGM ? "gm" : "blind")
      : game.settings.get("core", "messageMode");
    const data = {
      speaker: ChatMessage.getSpeaker({ actor }),
      content: foundry.utils.escapeHTML(i18n.format(PREFIX + "ShortResult", { action: i18n.localize(action.label) })),
      flags: { [MODULE_ID]: { movement: context } }
    };
    await ChatMessage.create(ChatMessage.applyMode(data, mode));
  }
  return { dc: selectedDc, automaticFailure: approach === "short" };
}

export function movementResult(context, outcome, total) {
  if (!context || !DEGREES.includes(outcome)) return null;
  const { id, speed, powerful, cloud, approach, extra = 0 } = context;
  const success = outcome === "success" || outcome === "criticalSuccess";
  const critical = outcome === "criticalSuccess";
  const prone = outcome === "criticalFailure";
  if (id === "climb" || id === "swim") {
    if (context.alternateSpeed) return null;
    if (!success) return { key: prone ? (id === "climb" ? "Fall" : "Breath") : "NoProgress" };
    if (speed === null) return null;
    return { key: "Move", horizontal: (id === "climb" ? 5 : 10) + 5 * Math.max(0, Math.floor((speed - 20) / 20)) + (critical ? 5 : 0) };
  }
  if (!JUMPS.has(id) || !["stride", "short", "quick"].includes(approach)) return null;
  const bonus = powerful ? 5 : 0;
  if (id === "long-jump") {
    if (speed === null) return { key: "UnknownSpeed" };
    if (success && !Number.isFinite(total)) return null;
    const horizontal = success
      ? Math.min(speed * (1 + extra), Math.max(0, Math.floor(total / 5) * 5) * (cloud ? 3 : 1) + bonus)
      : speed < 15 ? 0 : (speed >= 30 ? 15 : 10) + bonus;
    return { key: prone ? "LongProne" : success ? "Long" : "LongFallback", horizontal };
  }
  if (prone) return { key: "HighProne" };
  if (!success) return { key: "High", vertical: powerful ? 5 : 3, horizontal: 5 + bonus };
  if (cloud) {
    if (speed === null) return { key: "UnknownSpeed" };
    if (!Number.isFinite(total)) return null;
    return { key: "CloudHigh", vertical: Math.min(speed * (1 + extra), Math.max(0, Math.floor(total / 5) * 5)) };
  }
  return { key: "High", vertical: critical ? 8 : 5, horizontal: (critical ? 10 : 5) + bonus };
}

export async function attachMovementResult(message, context) {
  if (!context || !message?.id || !message.isAuthor || !message.setFlag) return;
  if (message.flags?.pf2e?.actionForgeMovement) return;
  // PF2e carries its own flag data forward when replacing a check after a reroll.
  await message.setFlag("pf2e", "actionForgeMovement", context);
}

export function renderMovementResult(message, html) {
  const context = message?.flags?.pf2e?.actionForgeMovement ?? message?.flags?.[MODULE_ID]?.movement;
  if (!context || !message.isContentVisible || (message.blind && !game.user.isGM)) return;
  const root = html?.querySelector ? html : html?.[0];
  const body = root?.querySelector(".message-content");
  if (!body || body.querySelector(".af-movement-result")) return;
  const roll = message.rolls?.[0];
  const outcome = context.approach === "short" ? "failure" : DEGREES[roll?.degreeOfSuccess];
  const result = movementResult(context, outcome, roll?.total);
  if (!result) return;

  const number = new Intl.NumberFormat(game.i18n.lang, { maximumFractionDigits: 2 });
  const distance = (feet) => game.i18n.format(PREFIX + "Distance", {
    feet: number.format(feet), meters: number.format(feet * 0.3048)
  });
  const squares = Math.floor((result.horizontal ?? 0) / 5);
  const paragraph = document.createElement("p");
  paragraph.className = "af-movement-result";
  paragraph.textContent = game.i18n.format(PREFIX + result.key, {
    horizontal: distance(result.horizontal ?? 0),
    vertical: distance(result.vertical ?? 0),
    squares: number.format(squares)
  });
  if (JUMPS.has(context.id) && squares > 0) {
    const key = squares === 1 ? "LandingAdjacent" : squares === 2 ? "LandingOneGap" : "LandingSeveralGaps";
    paragraph.textContent += " " + game.i18n.format(PREFIX + key, {
      landing: number.format(squares), gap: number.format(squares - 1)
    });
  }
  if (JUMPS.has(context.id) && context.approach !== "short") {
    const actions = (context.approach === "quick" ? 1 : 2) + (context.extra ?? 0);
    paragraph.textContent += " " + game.i18n.format(PREFIX + "Cost", { actions });
  }
  body.append(paragraph);
}
