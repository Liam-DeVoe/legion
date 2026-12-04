import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { linkedStylesheets, rootTokenNames } from "./built-css-tokens";
import * as classes from "./classes";
import { ruleDeclarations, topLevelBlocks, withoutComments } from "./css-source";
import * as shellClasses from "./shell-classes";

/**
 * The exact regression this check exists to catch: a class string in `classes.ts` or
 * `shell-classes.ts` that Tailwind's static content scanner cannot see (because it was
 * assembled at runtime instead of written as a literal) silently produces no CSS rule.
 * `no-raw-colors.test.ts` rejects the construction pattern that causes this; this script
 * independently verifies the *outcome* — every class token every export of either module can
 * produce must have a matching rule in the real, currently-built stylesheet the page links.
 *
 * It holds the build's colour tokens to `styles.css` too: Tailwind writes a `@theme` token only
 * where a class or a `var()` reads it, so a token a script alone reads (`getComputedStyle`) is
 * pruned from the build unless it is in `@theme static`, and the script then reads an empty
 * string. Each `--color-*` token `styles.css` declares must be in the built sheet by name, in the
 * light scheme's theme layer and in the dark scheme's `:root`; the values are not compared,
 * since the minifier rewrites them (`#ffffff` is `#fff`).
 */
const DIST_DIR = join(import.meta.dir, "..", "..", "dist");
const STYLES_CSS = join(import.meta.dir, "..", "styles.css");

/** The exports of the modules of classes that hold no class: the colour tables, whose values are
 *  the colour pairs each token renders. */
const COLOUR_TABLES: ReadonlySet<string> = new Set(["PAGE_COLORS", "THEME_COLORS"]);

/** Adds to `tokens` each class token of `value`: a class string, or a plain record of them at
 *  any depth (`pageComposer.chipOff.ask`). An array (the contrast checks, the tints, a list of
 *  other exports), a colour pair and a swatch hold no class. */
function addClassTokens(value: unknown, tokens: Set<string>): void {
  if (typeof value === "string") {
    for (const token of value.split(/\s+/)) {
      if (token.length > 0) {
        tokens.add(token);
      }
    }
  } else if (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !("oklch" in value) &&
    !("light" in value && "dark" in value)
  ) {
    for (const nested of Object.values(value)) {
      addClassTokens(nested, tokens);
    }
  }
}

/** Every class token an export of `classes.ts` or `shell-classes.ts` can produce. */
export function collectClassTokens(): Set<string> {
  const tokens = new Set<string>();
  for (const [name, value] of [...Object.entries(classes), ...Object.entries(shellClasses)]) {
    if (!COLOUR_TABLES.has(name)) {
      addClassTokens(value, tokens);
    }
  }
  // `inputClasses(recessed)` returns one of two literal strings chosen at runtime — both are
  // static text in shell-classes.ts (Tailwind's scanner sees both), but neither is reachable by
  // iterating the module's own exports, since the function itself is the export.
  for (const recessed of [true, false]) {
    addClassTokens(shellClasses.inputClasses(recessed), tokens);
  }
  return tokens;
}

/**
 * A class name as the stylesheet spells it: a CSS identifier escapes every character outside
 * `[A-Za-z0-9_-]`, which for Tailwind's output is the colon of a variant, the slash of an
 * opacity, and every bracket, paren, comma, hash and percent an arbitrary property carries.
 * Escaping only `:` and `/` would look for `[mask-image:linear-gradient(...)]` verbatim and never
 * find the rule Tailwind emits.
 */
function escapeClassName(token: string): string {
  return token.replace(/[^A-Za-z0-9_-]/g, "\\$&");
}

/** The `--color-*` tokens `styles.css` declares: `light`, each of a top-level `@theme` or
 *  `@theme static` block; `dark`, each of the `:root` of a top-level dark-scheme block, whose
 *  shape the build keeps as written, so `rootTokenNames` reads it in either. */
function sourceTokenNames(css: string): {
  readonly light: ReadonlySet<string>;
  readonly dark: ReadonlySet<string>;
} {
  const light = new Set<string>();
  for (const block of topLevelBlocks(withoutComments(css))) {
    const prelude = block.prelude.replace(/\s+/g, " ");
    if (prelude !== "@theme" && prelude !== "@theme static") {
      continue;
    }
    for (const { property } of ruleDeclarations(block.body)) {
      if (property.startsWith("--color-")) {
        light.add(property);
      }
    }
  }
  return { dark: rootTokenNames(css).dark, light };
}

function main(): void {
  const indexHtml = join(DIST_DIR, "index.html");
  if (!existsSync(indexHtml)) {
    throw new Error(
      `No built page found at ${indexHtml}. Run "bun run build:web" before "bun run check:classes".`
    );
  }
  const hrefs = linkedStylesheets(readFileSync(indexHtml, "utf8"));
  assert.ok(hrefs.length > 0, `${indexHtml} links no stylesheet.`);
  const css = hrefs
    .map((href) => {
      assert.ok(
        !/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href),
        `${indexHtml} links the stylesheet ${href}, which is no file of this build.`
      );
      return readFileSync(join(DIST_DIR, href), "utf8");
    })
    .join("\n");

  const tokens = [...collectClassTokens()].sort();
  assert.ok(
    tokens.length > 50,
    "Expected classes.ts and shell-classes.ts to expose more than 50 class tokens."
  );
  for (const token of tokens) {
    assert.ok(
      css.includes(escapeClassName(token)),
      `"${token}" has no rule in the built stylesheet.`
    );
  }

  const source = sourceTokenNames(readFileSync(STYLES_CSS, "utf8"));
  const built = rootTokenNames(css);
  const missing = [
    ...[...source.light]
      .filter((token) => !built.light.has(token))
      .map((token) => `${token}, of a @theme block, is not in the built @layer theme`),
    ...[...source.dark]
      .filter((token) => !built.dark.has(token))
      .map((token) => `${token}, of the dark scheme's :root, is not in the built dark scheme`),
  ];
  assert.deepEqual(
    missing,
    [],
    `The built stylesheet lacks colour tokens styles.css declares; a @theme token no class or var() reads is kept only under @theme static:\n${missing.join("\n")}`
  );

  console.log(
    `Checked ${tokens.length} class tokens, ${source.light.size} light and ${source.dark.size} dark colour tokens across ${hrefs.length} linked stylesheet(s).`
  );
}

if (import.meta.main) {
  main();
}
