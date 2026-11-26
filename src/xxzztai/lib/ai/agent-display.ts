import type { AgentDef } from "@/lib/types";
import { getXxzztaiLocale } from "@/lib/i18n/core";

/** Display name for built-in agents: English UI uses the English persona name. */
export function localizedAgentName(agent: Pick<AgentDef, "name" | "englishName">): string {
  return getXxzztaiLocale() === "en" && agent.englishName ? agent.englishName : agent.name;
}
