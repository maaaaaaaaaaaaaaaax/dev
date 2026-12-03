import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { lookup } from "./config.js";

// Built-in prompt templates live in prompts/<name>.md of this package.
// {{name}} placeholders are filled from the run's variables.
// Override one by writing prompts/<name>.md in <repo>/.dev/ or ~/.config/dev/.
const BUILT_IN = join(dirname(fileURLToPath(import.meta.url)), "..", "prompts");

/** The names of the built-in templates, sorted. */
export function templateNames(): string[] {
  return readdirSync(BUILT_IN)
    .filter((file) => file.endsWith(".md"))
    .map((file) => file.slice(0, -".md".length))
    .sort();
}

/** The template text: a user override if one exists, else the built-in one. */
export function template(name: string, repo: string | undefined): string {
  const file = lookup(`prompts/${name}.md`, repo) ?? join(BUILT_IN, `${name}.md`);
  return readFileSync(file, "utf8").replace(/\n+$/, "");
}

/** Replaces {{key}} placeholders. Two passes, so values may contain placeholders themselves. */
export function fill(text: string, vars: Record<string, string>): string {
  let out = text;
  for (let pass = 0; pass < 2; pass++) {
    for (const [key, value] of Object.entries(vars)) out = out.split(`{{${key}}}`).join(value);
  }
  return out;
}

/** The full prompt of a stage: its template with the common block and all variables filled in. */
export function renderPrompt(
  name: string,
  vars: Record<string, string>,
  repo: string | undefined,
): string {
  return fill(template(name, repo), { ...vars, common: template("common", repo) });
}
