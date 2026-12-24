import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { Digest } from "effect/crypto";
import type { GrantLookup } from "../../src/grants/reference.js";
import type { ExternalOutcome } from "../../src/profiles/external.js";
import { ProfileResolver } from "../../src/profiles/resolver.js";
import { withDir } from "../utils/git.js";
import { resolveUnder } from "../utils/grantRun.js";
import { grantPinnedValue, pinnedGrant, trackedGrant } from "../utils/grants.js";
import { testOwner } from "../utils/owner.js";
import { PlainPlatform } from "../utils/platform.js";
import { loadsOf, manifestText, moduleText, projectConfig, realIn, uniqueKey } from "../utils/profileReload.js";
import { resolverOver } from "../utils/profiles.js";
import { entryNamed, writeTree } from "../utils/set.js";

// The digest a grant is judged by is of the text okfit read; the import reads the file again. A file swapped between the two
// runs text nobody granted. That cannot be undone, so it is told, nothing more of it is used, and it stays held.

const KEY = "prof/okfit-profile.toml";
const REASON = "changed-while-loading";

/** A `Digest` that runs `swap` once, right after it hashes a text equal to `text`: between the digest and the import. */
const swapping = (text: string, swap: () => void): Layer.Layer<Digest.Digest> =>
	Layer.effect(
		Digest.Digest,
		Digest.Digest.use((digest) => {
			let done = false;
			return Effect.succeed({
				...digest,
				digestHex: (algorithm: Digest.Algorithm, data: Uint8Array) =>
					Effect.tap(digest.digestHex(algorithm, data), () =>
						Effect.sync(() => {
							if (done || new TextDecoder().decode(data) !== text) return;
							done = true;
							swap();
						}),
					),
			});
		}),
	).pipe(Layer.provide(PlainPlatform));

const NO_SWAP = swapping("\0never", () => undefined);

const resolve = (dir: string, grant: GrantLookup, digest: Layer.Layer<Digest.Digest> = NO_SWAP) =>
	Effect.gen(function* () {
		const resolver = yield* ProfileResolver;
		return yield* resolver
			.resolveExternal({ path: "prof" }, { projectRoot: dir, confineRoot: dir, code: "run", owner: testOwner, grant })
			.pipe(Effect.provide(digest), Effect.provide(PlainPlatform));
	});

const said = (
	outcome: ExternalOutcome,
): { readonly code: string; readonly reason: string | undefined; readonly checks: number } =>
	outcome._tag === "Loaded"
		? { code: outcome.profile.code, reason: outcome.heldReason, checks: outcome.profile.checks.length }
		: { code: "refused", reason: undefined, checks: 0 };
const HELD = { code: "untrusted", reason: REASON, checks: 0 };

/** A profile on disk under a pinned grant, and the two texts of its module: the granted one and the one put in its place. */
const project = (dir: string) =>
	Effect.gen(function* () {
		const granted = uniqueKey();
		const swapped = uniqueKey();
		const text = moduleText(granted);
		yield* writeTree(dir, { "prof/okfit-profile.toml": manifestText(), "prof/checks.js": text });
		const held = yield* resolve(dir, { ...pinnedGrant(dir, {}), state: "absent" });
		const digest = held._tag === "Loaded" ? held.sources.digest : "";
		const file = join(dir, "prof", "checks.js");
		return {
			granted,
			swapped,
			text,
			other: moduleText(swapped),
			file,
			digest,
			pin: pinnedGrant(dir, { [KEY]: digest }),
			put: (content: string) => writeFileSync(file, content, "utf8"),
		};
	});

describe("a profile's code module that changes while it is loading", { timeout: 60_000 }, () => {
	it.effect("control: a file that does not change runs, with no hold", () =>
		withDir("okfit-swap-", (dir) =>
			Effect.gen(function* () {
				const p = yield* project(dir);
				assert.deepStrictEqual(said(yield* resolve(dir, p.pin)), { code: "ran", reason: undefined, checks: 1 });
			}),
		).pipe(Effect.provide(resolverOver([]))),
	);

	it.effect("is held although its code ran, none of its checks is used, and the words say so", () =>
		withDir("okfit-swap-", (dir) =>
			Effect.gen(function* () {
				const p = yield* project(dir);
				const outcome = yield* resolve(
					dir,
					p.pin,
					swapping(p.text, () => p.put(p.other)),
				);
				assert.strictEqual(loadsOf(p.swapped), 1, "the swap did not reach the import");
				assert.deepStrictEqual(said(outcome), HELD);
				const because = outcome._tag === "Loaded" ? (outcome.heldBecause ?? "") : "";
				assert.include(because, "changed while it was loading");
				assert.include(because, "code from it has already run");
				assert.notInclude(because, dir);
				// The next resolution reads the new text, which the grant does not cover: nothing is imported again.
				assert.deepStrictEqual(said(yield* resolve(dir, p.pin)), {
					code: "untrusted",
					reason: "grant-stale",
					checks: 0,
				});
				assert.strictEqual(loadsOf(p.swapped), 1);
			}),
		).pipe(Effect.provide(resolverOver([]))),
	);

	it.effect("stays held in this process when the granted text is put back, for any resolver and any manifest", () =>
		withDir("okfit-swap-", (dir) =>
			Effect.gen(function* () {
				const p = yield* project(dir);
				yield* resolve(
					dir,
					p.pin,
					swapping(p.text, () => p.put(p.other)),
				);
				p.put(p.text);
				assert.deepStrictEqual(said(yield* resolve(dir, p.pin)), HELD);
				// Another revision and back drops what the resolver kept; the module imported under the granted digest is the other one.
				yield* writeTree(dir, { "prof/okfit-profile.toml": manifestText("error") });
				assert.deepStrictEqual(said(yield* resolve(dir, trackedGrant(dir))), HELD);
				yield* writeTree(dir, { "prof/okfit-profile.toml": manifestText() });
				assert.deepStrictEqual(said(yield* resolve(dir, p.pin)), HELD);
				const fresh = yield* resolve(dir, p.pin).pipe(Effect.provide(resolverOver([])));
				assert.deepStrictEqual(said(fresh), HELD);
				assert.strictEqual(loadsOf(p.granted), 0);
				assert.strictEqual(loadsOf(p.swapped), 1);
			}),
		).pipe(Effect.provide(resolverOver([]))),
	);

	it.effect("a file that cannot be read again counts as changed: gone, a link out, a pipe, too large", () =>
		Effect.forEach(
			[
				["gone", (file: string) => rmSync(file)],
				[
					"a link out of the profile",
					(file: string) => {
						writeFileSync(join(file, "..", "..", "outside.js"), readFileSync(file));
						rmSync(file);
						symlinkSync("../outside.js", file);
					},
				],
				[
					"a pipe",
					(file: string) => {
						rmSync(file);
						execFileSync("mkfifo", [file]);
					},
				],
				[
					"too large",
					(file: string) => writeFileSync(file, `${readFileSync(file, "utf8")}//${"x".repeat(1024 * 1024)}`),
				],
			] as const,
			([name, after]) =>
				withDir("okfit-swap-", (dir) =>
					Effect.gen(function* () {
						const p = yield* project(dir);
						// The granted text is what runs, and it is what takes the file away as it loads.
						const hook = uniqueKey();
						(globalThis as Record<string, unknown>)[hook] = () => after(p.file);
						const text = `globalThis[${JSON.stringify(hook)}]();\n${p.text}`;
						p.put(text);
						const digest = yield* resolve(dir, { ...p.pin, state: "absent" });
						const pin = pinnedGrant(dir, { [KEY]: digest._tag === "Loaded" ? digest.sources.digest : "" });
						assert.deepStrictEqual(said(yield* resolve(dir, pin)), HELD, name);
						assert.strictEqual(loadsOf(p.granted), 1, name);
					}),
				).pipe(Effect.provide(resolverOver([]))),
			{ discard: true },
		),
	);

	it.effect(
		"a swapped file that throws, exports nothing or does not parse is held too, and not served as the last good one",
		() =>
			Effect.forEach(
				[
					["throw new Error('no');\n", "may already have run"],
					["export const nothing = 1;\n", "has already run"],
					["export default (\n", "may already have run"],
				] as const,
				([other, words]) =>
					withDir("okfit-swap-", (dir) =>
						Effect.gen(function* () {
							const p = yield* project(dir);
							// A good load of another revision is there to fall back to.
							p.put(`${p.text}// first\n`);
							assert.strictEqual(said(yield* resolve(dir, trackedGrant(dir))).code, "ran");
							p.put(p.text);
							const outcome = yield* resolve(
								dir,
								p.pin,
								swapping(p.text, () => p.put(other)),
							);
							assert.deepStrictEqual(said(outcome), HELD, other);
							assert.include(outcome._tag === "Loaded" ? outcome.heldBecause : "", words);
						}),
					).pipe(Effect.provide(resolverOver([]))),
				{ discard: true },
			),
	);

	it.effect("under a tracked grant the swapped load is held, and the text now on disk runs next as any edit does", () =>
		withDir("okfit-swap-", (dir) =>
			Effect.gen(function* () {
				const p = yield* project(dir);
				const first = yield* resolve(
					dir,
					trackedGrant(dir),
					swapping(p.text, () => p.put(p.other)),
				);
				assert.deepStrictEqual(said(first), HELD);
				assert.strictEqual(said(yield* resolve(dir, trackedGrant(dir))).code, "ran");
			}),
		).pipe(Effect.provide(resolverOver([]))),
	);

	it.effect(
		"reaches the project as a hold with no command to run, and one error that never says the code did not run",
		() =>
			withDir("okfit-swap-", (dir) =>
				Effect.gen(function* () {
					const p = yield* project(dir);
					yield* writeTree(dir, {
						".git/HEAD": "ref: refs/heads/main\n",
						"okfit.toml": projectConfig(),
						"okf/index.md": "# Index\n",
					});
					// The module takes itself away as it runs, which is a swap with no seam at all.
					const text = `import { rmSync } from "node:fs";\nrmSync(${JSON.stringify(p.file)});\n${p.text}`;
					p.put(text);
					const real = yield* realIn(dir, ".");
					const probe = yield* resolve(dir, { ...p.pin, state: "absent" });
					const digest = probe._tag === "Loaded" ? probe.sources.digest : "";
					const { resolved, set } = yield* resolveUnder(dir, { grants: grantPinnedValue(real, { [KEY]: digest }) });
					assert.strictEqual(resolved.codeHold?.reason, REASON);
					assert.isNull(resolved.codeHold?.remedy);
					const entry = entryNamed(set, "okf");
					assert.strictEqual(entry.held?.reason, REASON);
					const issues = set.bundles.flatMap(({ issues: own }) => own);
					assert.deepStrictEqual(
						issues.map(({ code, severity }) => [code, severity]),
						[["profile-unloadable", "error"]],
					);
					assert.include(issues[0]?.message, "code from it has already run");
					assert.notInclude(issues[0]?.message, "did not run");
				}),
			).pipe(Effect.provide(resolverOver([]))),
	);
});
