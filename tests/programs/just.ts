/**
 * A `just` that notes what it is asked for, then runs the code that the test gives for that recipe.
 *
 * The tests copy it as `just.ts` beside `wanted.json`, which holds a `Wanted`.
 */

import { join } from "node:path";
import { pathToFileURL } from "node:url";

export interface Wanted {
  readonly recipes: readonly string[];
  /** For each recipe, the TypeScript code of its next runs. After them, it passes. */
  readonly turns: Readonly<Record<string, readonly string[]>>;
}

function isWanted(value: unknown): value is Wanted {
  return typeof value === "object" && value !== null &&
    "recipes" in value && isTexts(value.recipes) &&
    "turns" in value && typeof value.turns === "object" && value.turns !== null &&
    Object.values(value.turns).every(isTexts);
}

function isTexts(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((one) => typeof one === "string");
}

async function main(): Promise<void> {
  const tools = import.meta.dirname ?? "";
  const file = join(tools, "wanted.json");
  const wanted: unknown = JSON.parse(Deno.readTextFileSync(file));
  if (!isWanted(wanted)) throw new Error(`${file} holds no recipes and turns`);
  const asked = Deno.args.join(" ");
  if (asked === "--summary") {
    console.log(wanted.recipes.join(" "));
    return;
  }
  Deno.writeTextFileSync(join(tools, "asked"), `${asked}\n`, { append: true });
  const [turn, ...later] = wanted.turns[asked] ?? [];
  if (turn === undefined) return;
  const turns = { ...wanted.turns, [asked]: later };
  Deno.writeTextFileSync(file, JSON.stringify({ ...wanted, turns }));
  const code = join(tools, `turn-${Deno.pid}.ts`);
  Deno.writeTextFileSync(code, turn);
  await import(pathToFileURL(code).href);
}

if (import.meta.main) await main();
