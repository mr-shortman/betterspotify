/**
 * Adds .pi/guardrails/small-models.md to the system prompt, but only for models that need it. Checked before every run, so
 * switching the model in a session switches the rules too. Models that are not listed count as small.
 *
 * GUARDRAILS=on or GUARDRAILS=off overrides the list.
 */
import { readFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const FRONTIER = [/claude-(fable|opus|sonnet)/i, /gpt-[5-9]/i, /gemini-[3-9].*pro/i, /deepseek-v[4-9].*pro/i];
const SMALL_VARIANT = /mini|nano|lite|flash|haiku|distill/i;
const RULES = new URL("../guardrails/small-models.md", import.meta.url);

export function needsGuardrails(model: string, override = process.env.GUARDRAILS): boolean {
  if (override === "on" || override === "off") return override === "on";
  return SMALL_VARIANT.test(model) || !FRONTIER.some((pattern) => pattern.test(model));
}

export default function guardrails(pi: ExtensionAPI) {
  pi.on("before_agent_start", (event, ctx) => {
    const sections = event.systemPromptOptions.sections;
    const active = needsGuardrails(ctx.model?.id ?? "");
    if (active) sections.guardrails = readFileSync(RULES, "utf8");
    else delete sections.guardrails;
    if (ctx.hasUI) ctx.ui.setStatus("guardrails", active ? "guardrails on" : undefined);
  });
}
