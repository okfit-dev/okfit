/**
 * @module-tag e2e
 */

// `okfit sync` over a bundle set (multi-bundle slice 1, task 10): per-bundle runs, the read-only guard and the JSON
// envelope's `by_bundle`. Spawns the built bin over the scenario of `utils/set.ts` in a git repository.

import { chmod, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { HOSTILE, isCleanLine } from "../utils/picker.js";
import { makeSandbox, writeSeedInto } from "./utils/fixtures.js";
import { runOkfit } from "./utils/okfit.js";
import { TestPlatform } from "./utils/platform.js";
import { commit, initRepo } from "./utils/repo.js";
import { note, setProject } from "./utils/set.js";

interface Mode {
	readonly selected: boolean;
	readonly written: ReadonlyArray<string>;
	readonly unchanged?: ReadonlyArray<string>;
	readonly migrated?: ReadonlyArray<string>;
	readonly skipped?: ReadonlyArray<unknown>;
}
interface SyncJson {
	readonly index: Mode;
	readonly generated: Mode;
	readonly bundles: ReadonlyArray<{ readonly name: string }>;
	readonly by_bundle: ReadonlyArray<{ readonly bundle: string; readonly index: Mode }>;
}

const withOwnSubdir = { "okf/sub/other.md": note() };

const repoWith = (seed: Record<string, string>) =>
	Effect.gen(function* () {
		const sandbox = yield* Effect.promise(() => makeSandbox());
		yield* Effect.promise(() => writeSeedInto(sandbox.cwd, seed));
		yield* Effect.promise(async () => {
			await initRepo(sandbox.cwd, sandbox.env);
			await commit(sandbox.cwd, { message: "seed", authoredAt: "2026-09-02T00:00:00+00:00" }, sandbox.env);
		});
		return sandbox;
	});

const read = (sandbox: { readonly cwd: string }, file: string) =>
	Effect.promise(() => readFile(join(sandbox.cwd, file), "utf8"));

/** A Publication (and the surface and source it renders) in one bundle of the scenario, as seed files. */
const publicationIn = (bundle: "kit" | "patterns"): Record<string, string> => {
	const root = `bundles/shared/${bundle}`;
	return {
		"bundles/shared/README.md": "# page\n",
		[`${root}/surfaces/docs.md`]: [
			"---",
			"type: Surface",
			"title: Docs",
			"description: The docs site.",
			"x-okfit-kind: site",
			"x-okfit-audience: users",
			"resource: ../README.md",
			"---",
			"",
			"# Docs",
			"",
		].join("\n"),
		[`${root}/modules/x.md`]: note(),
		[`${root}/publications/p.md`]: [
			"---",
			"type: Publication",
			"title: PR",
			"description: The page.",
			"resource: ../README.md",
			"x-okfit-surface: ../surfaces/docs.md",
			"x-okfit-renders:",
			"  - path: ../modules/x.md",
			"---",
			"",
			"Notes.",
			"",
		].join("\n"),
	};
};

const withPublication = (bundle: "kit" | "patterns"): Record<string, string> => ({
	...setProject(),
	...publicationIn(bundle),
});

/** A Publication of the own bundle `okf` that renders `sources`, with a reference `gone` that is mounted nowhere. */
const crossPublication = (
	sources: ReadonlyArray<string>,
	options?: { readonly sharedAccess?: "read" | "read-write" },
): Record<string, string> => ({
	...setProject(options),
	"okfit.toml": (setProject(options)["okfit.toml"] ?? "").replace(
		"[checkouts.shared]",
		'[references.gone]\nrepo = "acme/gone"\n\n[checkouts.shared]',
	),
	"README.md": "# page\n",
	"okf/publications/p.md": [
		"---",
		"type: Publication",
		"title: P",
		"description: The page.",
		"resource: ../README.md",
		"x-okfit-renders:",
		...sources.map((source) => `  - path: ${source}`),
		"---",
		"",
		"Notes.",
		"",
	].join("\n"),
});

const GONE_NOTE = 'note: source "gone:y.md" of publications/p is not mounted here, so its digest was left as it was';

describe("okfit sync over a bundle set", () => {
	it.effect("skips a read-only bundle with a note and writes the others", () =>
		Effect.gen(function* () {
			const sandbox = yield* repoWith(setProject({ sharedAccess: "read" }));
			const result = yield* runOkfit(["sync", "--only", "index"], sandbox);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			assert.include(result.stderr, 'note: skipped bundle "kit": read-only (checkout "shared")');
			assert.include(result.stderr, 'note: skipped bundle "patterns": read-only (checkout "shared")');
			// the writable bundles were regenerated, the read-only ones left as they were
			assert.notStrictEqual(yield* read(sandbox, "okf/index.md"), "# Index\n");
			assert.notStrictEqual(yield* read(sandbox, "private/index.md"), "# Index\n");
			assert.strictEqual(yield* read(sandbox, "bundles/shared/kit/index.md"), "# Index\n");
			assert.strictEqual(yield* read(sandbox, "bundles/shared/patterns/index.md"), "# Index\n");
			assert.include(result.stdout, "bundle okf (okf)");
			assert.notInclude(result.stdout, "bundle kit");

			// control: when the checkout is read-write the same run writes kit too
			const open = yield* repoWith(setProject());
			const wrote = yield* runOkfit(["sync", "--only", "index"], open);
			assert.notInclude(wrote.stderr, "skipped");
			assert.notStrictEqual(yield* read(open, "bundles/shared/kit/index.md"), "# Index\n");
		}).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("--bundle <read-only> is refused and writes nothing", () =>
		Effect.gen(function* () {
			const sandbox = yield* repoWith(setProject({ sharedAccess: "read" }));
			const result = yield* runOkfit(["sync", "--only", "index", "--bundle", "kit"], sandbox);
			assert.strictEqual(result.exitCode, 64);
			assert.include(result.stderr, 'Bundle "kit" is read-only');
			assert.strictEqual(result.stdout, "");
			assert.strictEqual(yield* read(sandbox, "bundles/shared/kit/index.md"), "# Index\n");
			assert.strictEqual(yield* read(sandbox, "okf/index.md"), "# Index\n");

			const json = yield* runOkfit(["sync", "--bundle", "kit", "--format", "json"], sandbox);
			assert.strictEqual(json.exitCode, 64);
			const envelope = JSON.parse(json.stdout) as {
				readonly exit_code: number;
				readonly error: { readonly tag: string };
			};
			assert.strictEqual(envelope.exit_code, 64);
			assert.strictEqual(envelope.error.tag, "BundleReadOnlyError");

			// a dry run writes nothing, so it is not refused
			const dry = yield* runOkfit(["sync", "--only", "index", "--bundle", "kit", "--dry-run"], sandbox);
			assert.strictEqual(dry.exitCode, 0, dry.stderr);
		}).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("--format json: the top level is the own bundle's, by_bundle carries every bundle that ran", () =>
		Effect.gen(function* () {
			const sandbox = yield* repoWith({ ...setProject(), ...withOwnSubdir });
			const result = yield* runOkfit(["sync", "--only", "index", "--dry-run", "--format", "json"], sandbox);
			const envelope = JSON.parse(result.stdout) as SyncJson;
			assert.deepStrictEqual(
				envelope.by_bundle.map((b) => b.bundle),
				["okf", "private", "kit", "patterns"],
			);
			// okf has a second directory, so its own result (not kit's) is what the top level holds
			assert.deepStrictEqual(envelope.index.written, ["index.md", "sub/index.md"]);
			assert.deepStrictEqual(envelope.by_bundle[0]?.index.written, ["index.md", "sub/index.md"]);
			assert.deepStrictEqual(envelope.by_bundle[2]?.index.written, ["index.md"]);

			// with exactly one bundle in the run they are that bundle's
			const one = yield* runOkfit(
				["sync", "--only", "index", "--dry-run", "--bundle", "kit", "--format", "json"],
				sandbox,
			);
			const single = JSON.parse(one.stdout) as SyncJson;
			assert.deepStrictEqual(single.index.written, ["index.md"]);
			assert.deepStrictEqual(
				single.by_bundle.map((b) => b.bundle),
				["kit"],
			);
		}).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("--format json: with no own bundle in the run the top level is the not-selected value", () =>
		Effect.gen(function* () {
			const noOwn = {
				...setProject(),
				"okfit.toml": [
					'repo = "acme/app"',
					"[checkouts.shared]",
					'repo = "acme/shared"',
					'path = "bundles/shared"',
					'access = "read-write"',
					"",
				].join("\n"),
			};
			const sandbox = yield* repoWith(noOwn);
			const result = yield* runOkfit(["sync", "--only", "index", "--dry-run", "--format", "json"], sandbox);
			const envelope = JSON.parse(result.stdout) as SyncJson;
			assert.deepStrictEqual(
				envelope.bundles.map((b) => b.name),
				["private", "kit", "patterns"],
			);
			assert.deepStrictEqual(envelope.index, {
				selected: false,
				written: [],
				unchanged: [],
				migrated: [],
				skipped: [],
			});
			assert.deepStrictEqual(
				envelope.by_bundle.map((b) => [b.bundle, b.index.selected]),
				[
					["private", true],
					["kit", true],
					["patterns", true],
				],
			);
		}).pipe(Effect.provide(TestPlatform)),
	);
	it.effect("a declared bundle that is not mounted is a note on stderr, so --format json is one document", () =>
		Effect.gen(function* () {
			const sandbox = yield* repoWith(setProject());
			yield* Effect.promise(() => rm(join(sandbox.cwd, "private"), { recursive: true }));
			const result = yield* runOkfit(["sync", "--only", "index", "--dry-run", "--format", "json"], sandbox);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			const envelope = JSON.parse(result.stdout) as SyncJson;
			assert.deepStrictEqual(
				envelope.by_bundle.map((b) => b.bundle),
				["okf", "kit", "patterns"],
			);
			assert.include(result.stderr, "bundle private (private): not mounted");
			// control: in text the same line is still there, on stderr
			const text = yield* runOkfit(["sync", "--only", "index", "--dry-run"], sandbox);
			assert.include(text.stderr, "bundle private (private): not mounted");
			assert.notInclude(text.stdout, "not mounted");
		}).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("the top level is the own bundle's even when the other bundles were skipped as read-only", () =>
		Effect.gen(function* () {
			const sandbox = yield* repoWith({ ...setProject({ sharedAccess: "read" }), ...withOwnSubdir });
			const result = yield* runOkfit(["sync", "--only", "index", "--dry-run", "--format", "json"], sandbox);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			const envelope = JSON.parse(result.stdout) as SyncJson;
			// okf and private ran; kit and patterns were skipped
			assert.deepStrictEqual(
				envelope.by_bundle.map((b) => b.bundle),
				["okf", "private"],
			);
			assert.deepStrictEqual(envelope.index.written, ["index.md", "sub/index.md"]);
		}).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("with no own bundle all three top-level keys are the not-selected value, even with bundles skipped", () =>
		Effect.gen(function* () {
			const noOwn = {
				...setProject({ sharedAccess: "read" }),
				"okfit.toml": [
					'repo = "acme/app"',
					"[checkouts.shared]",
					'repo = "acme/shared"',
					'path = "bundles/shared"',
					'access = "read"',
					"",
				].join("\n"),
			};
			const sandbox = yield* repoWith(noOwn);
			const result = yield* runOkfit(["sync", "--dry-run", "--format", "json"], sandbox);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			const envelope = JSON.parse(result.stdout) as SyncJson;
			const notSelected = { selected: false, written: [], unchanged: [], migrated: [], skipped: [] };
			for (const mode of [envelope.generated, envelope.index, (envelope as unknown as { log: Mode }).log]) {
				assert.deepStrictEqual(mode, notSelected);
			}
			// only the local bundle ran, and it is not the project's own
			assert.deepStrictEqual(
				envelope.by_bundle.map((b) => b.bundle),
				["private"],
			);
		}).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("one writable bundle running beside skipped read-only ones prints no heading", () =>
		Effect.gen(function* () {
			const sandbox = yield* repoWith(setProject({ sharedAccess: "read" }));
			const one = yield* runOkfit(["sync", "--only", "index", "--dry-run", "--no-local"], sandbox);
			assert.strictEqual(one.exitCode, 0, one.stderr);
			assert.notInclude(one.stdout, "bundle okf");
			assert.include(one.stdout, "index:");
			assert.include(one.stderr, 'note: skipped bundle "kit"');
			// control: with two writable bundles the headings are there
			const two = yield* runOkfit(["sync", "--only", "index", "--dry-run"], sandbox);
			assert.include(two.stdout, "bundle okf (okf)");
			assert.include(two.stdout, "bundle private (private)");
		}).pipe(Effect.provide(TestPlatform)),
	);
	it.effect("--publication stamps the Publication in the one bundle that holds it", () =>
		Effect.gen(function* () {
			const sandbox = yield* repoWith(withPublication("kit"));
			const result = yield* runOkfit(["sync", "--publication", "publications/p"], sandbox);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			assert.match(yield* read(sandbox, "bundles/shared/kit/publications/p.md"), / body: [0-9a-f]{16}/);
			assert.include(result.stdout, "publications/p");
			// nothing is printed to say which bundle held it, and no other bundle was touched
			assert.strictEqual(yield* read(sandbox, "okf/idea.md"), note("resource: kit:x.md\n"));
			assert.strictEqual(result.stderr, "");
			const json = yield* runOkfit(["sync", "--publication", "publications/p", "--format", "json"], sandbox);
			assert.strictEqual(json.exitCode, 0, json.stderr);
			const parsed = JSON.parse(json.stdout) as {
				readonly publication: { readonly id: string; readonly written: boolean };
			};
			assert.strictEqual(parsed.publication.id, "publications/p");
			// the dry run is read-only and never refused
			assert.strictEqual(
				(yield* runOkfit(["sync", "--publication", "publications/p", "--dry-run"], sandbox)).exitCode,
				0,
			);
		}).pipe(Effect.provide(TestPlatform)),
	);
	it.effect("--publication in a read-only bundle is refused with exit 64 and writes nothing; a dry run is not", () =>
		Effect.gen(function* () {
			const seed = { ...setProject({ sharedAccess: "read" }), ...publicationIn("kit") };
			const sandbox = yield* repoWith(seed);
			const file = "bundles/shared/kit/publications/p.md";
			const before = yield* read(sandbox, file);
			const refused = yield* runOkfit(["sync", "--publication", "publications/p"], sandbox);
			assert.strictEqual(refused.exitCode, 64, refused.stderr);
			assert.include(refused.stderr, "kit");
			assert.strictEqual(yield* read(sandbox, file), before);
			const dry = yield* runOkfit(["sync", "--publication", "publications/p", "--dry-run"], sandbox);
			assert.strictEqual(dry.exitCode, 0, dry.stderr);
			assert.strictEqual(yield* read(sandbox, file), before);
		}).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("a renders entry naming a missing id with hostile characters prints one clean stderr line", () =>
		Effect.gen(function* () {
			// YAML double-quoted escapes: an escape sequence, a bidi override and a TAG character in the missing id.
			const hostileId = "ev\\e[31m\\u202e\\U000E0041il";
			const seed = withPublication("kit");
			const pub = seed["bundles/shared/kit/publications/p.md"] ?? "";
			const sandbox = yield* repoWith({
				...seed,
				"bundles/shared/kit/publications/p.md": pub.replace(
					"  - path: ../modules/x.md",
					`  - path: "../modules/${hostileId}.md"`,
				),
			});
			const result = yield* runOkfit(["sync", "--publication", "publications/p"], sandbox);
			assert.strictEqual(result.exitCode, 64, result.stderr);
			assert.include(result.stderr, "points at");
			assert.include(result.stderr, "evil");
			for (const line of `${result.stdout}\n${result.stderr}`.split("\n")) {
				assert.isTrue(isCleanLine(line), JSON.stringify(line));
			}
		}).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("an id two bundles hold as Publications is exit 64 naming both, and --bundle chooses", () =>
		Effect.gen(function* () {
			const sandbox = yield* repoWith({ ...withPublication("kit"), ...publicationIn("patterns") });
			const result = yield* runOkfit(["sync", "--publication", "publications/p"], sandbox);
			assert.strictEqual(result.exitCode, 64, result.stderr);
			assert.include(result.stderr, "publications/p is held by bundles kit, patterns; name one with --bundle");
			assert.notMatch(yield* read(sandbox, "bundles/shared/kit/publications/p.md"), / body: [0-9a-f]{16}/);
			const chosen = yield* runOkfit(["sync", "--publication", "publications/p", "--bundle", "patterns"], sandbox);
			assert.strictEqual(chosen.exitCode, 0, chosen.stderr);
			assert.match(yield* read(sandbox, "bundles/shared/patterns/publications/p.md"), / body: [0-9a-f]{16}/);
			assert.notMatch(yield* read(sandbox, "bundles/shared/kit/publications/p.md"), / body: [0-9a-f]{16}/);
		}).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("a concept of another type at the id in another bundle does not count as a holder", () =>
		Effect.gen(function* () {
			const sandbox = yield* repoWith({
				...withPublication("kit"),
				"bundles/shared/patterns/publications/p.md": note(),
			});
			const result = yield* runOkfit(["sync", "--publication", "publications/p"], sandbox);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			assert.match(yield* read(sandbox, "bundles/shared/kit/publications/p.md"), / body: [0-9a-f]{16}/);
			// and with no Publication at all it is held by no bundle
			const none = yield* repoWith(setProject());
			const missing = yield* runOkfit(["sync", "--publication", "publications/p"], none);
			assert.strictEqual(missing.exitCode, 64, missing.stderr);
			assert.include(missing.stderr, "publications/p is held by no bundle");
		}).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("a read-only holder is refused (64) unless --dry-run, and nothing is written", () =>
		Effect.gen(function* () {
			const sandbox = yield* repoWith({ ...setProject({ sharedAccess: "read" }), ...publicationIn("kit") });
			const refused = yield* runOkfit(["sync", "--publication", "publications/p"], sandbox);
			assert.strictEqual(refused.exitCode, 64, refused.stderr);
			assert.include(refused.stderr, 'Bundle "kit" is read-only');
			assert.notMatch(yield* read(sandbox, "bundles/shared/kit/publications/p.md"), / body: [0-9a-f]{16}/);
			const dry = yield* runOkfit(["sync", "--publication", "publications/p", "--dry-run"], sandbox);
			assert.strictEqual(dry.exitCode, 0, dry.stderr);
			// a named read-only bundle is refused as before
			const named = yield* runOkfit(["sync", "--publication", "publications/p", "--bundle", "kit"], sandbox);
			assert.strictEqual(named.exitCode, 64, named.stderr);
			assert.include(named.stderr, 'Bundle "kit" is read-only');
		}).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("a bundle that cannot be read is a note while the holder is found, and a hostile id is cleaned", () =>
		Effect.gen(function* () {
			const sandbox = yield* repoWith(withPublication("kit"));
			const locked = join(sandbox.cwd, "bundles", "shared", "patterns", "a.md");
			yield* Effect.promise(() => chmod(locked, 0o000));
			const result = yield* runOkfit(["sync", "--publication", "publications/p"], sandbox).pipe(
				Effect.ensuring(Effect.promise(() => chmod(locked, 0o644))),
			);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			assert.include(result.stderr, 'note: could not read bundle "patterns"');
			assert.match(yield* read(sandbox, "bundles/shared/kit/publications/p.md"), / body: [0-9a-f]{16}/);
			// a hostile id is cleaned wherever it is echoed
			const hostile = yield* runOkfit(["sync", "--publication", `publications/p${HOSTILE}`], sandbox);
			assert.strictEqual(hostile.exitCode, 64, hostile.stderr);
			assert.include(hostile.stderr, "publications/pevil");
			for (const line of `${hostile.stdout}\n${hostile.stderr}`.split("\n")) {
				assert.isTrue(isCleanLine(line), JSON.stringify(line));
			}
		}).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("names an invalid bundle on stderr and exits with its finding's code instead of doing nothing", () =>
		Effect.gen(function* () {
			const sandbox = yield* repoWith({
				"okfit.toml": '[bundles.mm]\npath = "mm"\n',
				"mm/okfit.toml": "this is = = not toml\n",
				"mm/index.md": "# Index\n",
			});
			const result = yield* runOkfit(["sync", "--bundle", "mm"], sandbox);
			assert.strictEqual(result.exitCode, 1, result.stderr);
			assert.include(result.stderr, "bundle-config-invalid");
			assert.include(result.stderr, "mm/okfit.toml");
			assert.strictEqual(yield* read(sandbox, "mm/index.md"), "# Index\n");
		}).pipe(Effect.provide(TestPlatform)),
	);

	for (const sharedAccess of ["read-write", "read"] as const) {
		it.effect(`--publication stamps a source in a mounted ${sharedAccess} bundle and leaves an unmounted one`, () =>
			Effect.gen(function* () {
				const sandbox = yield* repoWith(crossPublication(["kit:x.md", "gone:y.md"], { sharedAccess }));
				const result = yield* runOkfit(["sync", "--publication", "publications/p"], sandbox);
				assert.strictEqual(result.exitCode, 0, result.stderr);
				assert.match(
					yield* read(sandbox, "okf/publications/p.md"),
					/ {2}- path: kit:x\.md\n {4}body: "?[0-9a-f]{16}"?\n {2}- path: gone:y\.md\n---\n/,
				);
				assert.strictEqual(result.stderr, `${GONE_NOTE}\n`);
				assert.include(result.stdout, "restamped publications/p");
				assert.include(result.stdout, "  gone:y.md (not mounted, never stamped)");
				// only the Publication is written, never the bundle its source is in
				assert.strictEqual(yield* read(sandbox, "bundles/shared/kit/x.md"), note());
			}).pipe(Effect.provide(TestPlatform)),
		);
	}

	it.effect("--publication --format json is one document with both sources, and the note stays on stderr", () =>
		Effect.gen(function* () {
			const sandbox = yield* repoWith(crossPublication(["kit:x.md", "gone:y.md"]));
			const result = yield* runOkfit(["sync", "--publication", "publications/p", "--format", "json"], sandbox);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			const { publication } = JSON.parse(result.stdout) as {
				readonly publication: { readonly digests: ReadonlyArray<{ readonly path: string; readonly body?: string }> };
			};
			const body = publication.digests[0]?.body ?? "";
			assert.match(body, /^[0-9a-f]{16}$/);
			assert.deepStrictEqual(publication.digests, [
				{ path: "kit:x.md", body },
				{ path: "gone:y.md", state: "not-mounted" },
			] as ReadonlyArray<{ readonly path: string; readonly body?: string }>);
			assert.strictEqual(result.stderr, `${GONE_NOTE}\n`);
		}).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("--publication refuses a source that is missing in a mounted bundle and writes nothing", () =>
		Effect.gen(function* () {
			const sandbox = yield* repoWith(crossPublication(["kit:nope.md"]));
			const before = yield* read(sandbox, "okf/publications/p.md");
			const result = yield* runOkfit(["sync", "--publication", "publications/p"], sandbox);
			assert.strictEqual(result.exitCode, 64, result.stderr);
			assert.include(result.stderr, "which does not exist there");
			assert.strictEqual(yield* read(sandbox, "okf/publications/p.md"), before);
		}).pipe(Effect.provide(TestPlatform)),
	);
});
