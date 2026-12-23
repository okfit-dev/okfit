import { randomUUID } from "node:crypto";
import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect, Option } from "effect";
import { resolveFolderSet } from "../../src/engine/run.js";
import { profileCodeOf } from "../utils/codeHold.js";
import { build, folderAt, foldersPlatform } from "../utils/folders.js";
import { withDir } from "../utils/git.js";
import { writeTree } from "../utils/set.js";

// The folder engine resolves a project the way `okfit validate` does. `--no-local` still reads the local overlay for what
// it withholds: a local `allow_code = false` holds the profile's code, and a local file that cannot be read withholds it too.

const uniqueKey = (): string => `__okfit_${randomUUID().replaceAll("-", "")}`;
const loadsOf = (key: string): number => ((globalThis as Record<string, unknown>)[key] as number | undefined) ?? 0;
const counting = (key: string): string =>
	`globalThis[${JSON.stringify(key)}] = (globalThis[${JSON.stringify(key)}] ?? 0) + 1;\nexport default () => ({ checks: [] });\n`;

const tree = (key: string, local: string): Readonly<Record<string, string>> => ({
	"okfit.toml": '[profiles]\nallow_code = true\n[bundle]\npath = "okf"\n[bundle.profile]\npath = "prof"\n',
	"okf/index.md": "# Index\n",
	"prof/okfit-profile.toml": '[profile]\nname = "prof"\ncontract = 1\nchecks = "./checks.js"\n',
	"prof/checks.js": counting(key),
	"okfit.local.toml": local,
});

const resolveWith = (dir: string, noLocal: boolean) =>
	Effect.gen(function* () {
		const engine = yield* build();
		const { resolved } = yield* resolveFolderSet(engine, folderAt(dir, noLocal ? { noLocal: true } : {}), {
			now: DateTime.makeUnsafe("2026-10-01T00:00:00Z"),
			tier: "edit",
		});
		return resolved;
	}).pipe(Effect.scoped, Effect.provide(foldersPlatform));

describe("a folder resolved with --no-local", () => {
	it.effect("a local allow_code = false still holds the profile's code", () =>
		withDir("okfit-folder-nolocal-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, tree(key, "[profiles]\nallow_code = false\n"));
				for (const noLocal of [false, true]) {
					const resolved = yield* resolveWith(dir, noLocal);
					assert.strictEqual(profileCodeOf(resolved), "disallowed", `noLocal=${noLocal}`);
					assert.strictEqual(Option.getOrThrow(resolved.profile).code, "disallowed", `noLocal=${noLocal}`);
				}
				assert.strictEqual(loadsOf(key), 0);
				// control: with nothing in the local file the code runs under the flag
				yield* writeTree(dir, tree(key, "# nothing\n"));
				assert.strictEqual(profileCodeOf(yield* resolveWith(dir, true)), "run");
				assert.strictEqual(loadsOf(key), 1);
			}),
		),
	);

	it.effect("a local file that does not parse holds the code and does not fail the folder", () =>
		withDir("okfit-folder-nolocal-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, tree(key, "[profiles\nallow_code = false\n"));
				const resolved = yield* resolveWith(dir, true);
				assert.strictEqual(Option.getOrThrow(resolved.profile).code, "disallowed");
				assert.include(resolved.codeHold?.because ?? "", "could not be read");
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);
});
