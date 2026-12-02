import { commandExists } from "../git.js";
import { DevError } from "../log.js";
import type { AgentAdapter } from "./adapter.js";
import { claude } from "./claude.js";
import { copilot } from "./copilot.js";

/** All supported tools. To add one, write src/adapters/<tool>.ts and list it here. */
export const adapters: AgentAdapter[] = [copilot, claude];

/** The named adapter (from --backend or config), else the first one whose CLI is installed. */
export function pickAdapter(name: string | undefined): AgentAdapter {
  if (name) {
    const adapter = adapters.find((a) => a.name === name);
    if (!adapter) {
      throw new DevError(`unknown backend '${name}' (${adapters.map((a) => a.name).join(", ")})`);
    }
    if (!commandExists(adapter.binary)) throw new DevError(`${adapter.binary} CLI not found`);
    return adapter;
  }
  const installed = adapters.find((a) => commandExists(a.binary));
  if (!installed) {
    throw new DevError(`no agent CLI found (${adapters.map((a) => a.binary).join(" or ")})`);
  }
  return installed;
}
