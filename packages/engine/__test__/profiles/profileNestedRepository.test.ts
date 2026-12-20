import { randomUUID } from "node:crypto";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { withDir } from "../utils/git.js";
import { testProfiles } from "../utils/profiles.js";
import { entryNamed, setAt, writeTree } from "../utils/set.js";

// A bundle that lies in a git repository of its own (a gitignored clone below the working repository, or a submodule no
// `[checkouts]` table declares) is another repository's content: its profile's code runs only when a declared checkout
// that holds it is trusted. Naming it as a bundle is not trust.

const uniqueKey = (): string => `__okfit_${randomUUID().replaceAll("-", "")}`;
const loadsOf = (key: string): number => ((globalThis as Record<string, unknown>)[key] as number | undefined) ?? 0;
const counting = (key: string): string =>
	`globalThis[${JSON.stringify(key)}] = (globalThis[${JSON.stringify(key)}] ?? 0) + 1;\nexport default () => ({ checks: [] });\n`;
const MANIFEST = '[profile]\nname = "prof"\ncontract = 1\nchecks = "./checks.js"\n';

/** A project (a git repository, code allowed) with one own bundle and a bundle `clone` that names the profile `prof` beside it. */
const tree = (key: string, extra: Readonly<Record<string, string>> = {}): Readonly<Record<string, string>> => ({
	".git/HEAD": "ref: refs/heads/main\n",
	"okfit.toml": '[profiles]\nallow_code = true\n\n[bundle]\npath = "okf"\n\n[bundles.clone]\npath = "clone"\n',
	"okf/index.md": "# Index\n",
	"clone/okfit.toml": '[bundle]\npath = "."\n\n[bundle.profile]\npath = "prof"\n',
	"clone/index.md": "# Index\n",
	"clone/prof/okfit-profile.toml": MANIFEST,
	"clone/prof/checks.js": counting(key),
	...extra,
});

describe("a bundle in a repository nested in the working one", () => {
	it.effect("a gitignored clone below the working repository holds the code of the profile it names", () =>
		withDir("okfit-nested-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, tree(key, { "clone/.git/HEAD": "ref: refs/heads/main\n", ".gitignore": "clone/\n" }));
				const clone = entryNamed(yield* setAt(dir), "clone");
				assert.strictEqual(Option.getOrThrow(clone.profile).code, "untrusted");
				assert.strictEqual(Option.getOrThrow(clone.profile).name, "prof");
				assert.strictEqual(loadsOf(key), 0);
				const skipped = clone.issues.filter((d) => d.code === "profile-code-skipped");
				assert.strictEqual(skipped.length, 1);
				assert.include(skipped[0]?.message ?? "", "nested git repository");
				assert.include(skipped[0]?.message ?? "", "trusted = true");
			}).pipe(Effect.provide(testProfiles)),
		),
	);

	it.effect("an undeclared submodule (a .git file) holds it the same way", () =>
		withDir("okfit-nested-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(
					dir,
					tree(key, {
						"clone/.git": "gitdir: ../.git/modules/clone\n",
						".gitmodules": '[submodule "clone"]\n\tpath = clone\n\turl = https://example.test/o/clone.git\n',
					}),
				);
				const clone = entryNamed(yield* setAt(dir), "clone");
				assert.strictEqual(Option.getOrThrow(clone.profile).code, "untrusted");
				assert.strictEqual(loadsOf(key), 0);
			}).pipe(Effect.provide(testProfiles)),
		),
	);

	it.effect(
		"controls: a bundle with no repository of its own runs, and so does one in a trusted declared checkout",
		() =>
			withDir("okfit-nested-", (dir) =>
				Effect.gen(function* () {
					const plain = uniqueKey();
					yield* writeTree(dir, tree(plain));
					const own = entryNamed(yield* setAt(dir), "clone");
					assert.strictEqual(Option.getOrThrow(own.profile).code, "ran");
					assert.strictEqual(loadsOf(plain), 1);
					// a clone declared as a checkout the consumer trusts keeps the trust rule it always had
					const declared = uniqueKey();
					yield* writeTree(dir, {
						".git/HEAD": "ref: refs/heads/main\n",
						"okfit.toml":
							'[profiles]\nallow_code = true\n\n[checkouts.ss]\nrepo = "o/n"\npath = "ss"\nkind = "path"\nbundles = ["aa"]\ntrusted = true\n',
						"ss/.git/HEAD": "ref: refs/heads/main\n",
						"ss/aa/okfit.toml": '[bundle]\npath = "."\n\n[bundle.profile]\npath = "../prof"\n',
						"ss/aa/index.md": "# Index\n",
						"ss/prof/okfit-profile.toml": MANIFEST,
						"ss/prof/checks.js": counting(declared),
					});
					const trusted = entryNamed(yield* setAt(dir), "aa");
					assert.strictEqual(Option.getOrThrow(trusted.profile).code, "ran");
					assert.strictEqual(loadsOf(declared), 1);
				}).pipe(Effect.provide(testProfiles)),
			),
	);
});
