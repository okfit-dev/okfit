// `declareCheckoutText` (pure), the confined write, and the validation that runs before it, over real temp directories.

import { mkdir, readFile, readdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import type { Git } from "@effected/git";
import type { CheckoutDeclaration, MountPlumbing, PluginResolver } from "@okfit/engine";
import {
	CheckoutConfigIoError,
	CheckoutConfigLockedError,
	DeclareCheckoutError,
	declarationHoldsCredential,
	declareCheckout,
	declareCheckoutText,
	validateDeclaration,
} from "@okfit/engine";
import type { FileSystem, Path } from "effect";
import { Effect, Layer, Option, Result } from "effect";
import type { Digest } from "effect/crypto";
import { initRepo, withDir } from "../utils/git.js";
import { GitAndPlatform, recordingMounts } from "../utils/mountRun.js";
import { resolvedAt, setAt, writeTree } from "../utils/set.js";

const declaration = (over: Partial<CheckoutDeclaration> = {}): CheckoutDeclaration => ({
	name: "shared",
	repo: "acme/shared",
	url: Option.none(),
	path: "bundles/shared",
	kind: "submodule",
	branch: Option.none(),
	bundles: Option.none(),
	sparse: Option.none(),
	access: Option.none(),
	purpose: Option.none(),
	...over,
});

const TABLE = '[checkouts.shared]\nrepo = "acme/shared"\npath = "bundles/shared"\nkind = "submodule"\n';

const ok = (text: string, over: Partial<CheckoutDeclaration> = {}): string => {
	const result = declareCheckoutText(text, declaration(over));
	if (Result.isFailure(result)) throw new Error(`refused: ${result.failure.message}`);
	return result.success;
};

const refusal = (text: string, over: Partial<CheckoutDeclaration> = {}): DeclareCheckoutError => {
	const result = declareCheckoutText(text, declaration(over));
	if (Result.isSuccess(result)) throw new Error(`expected a refusal, got ${JSON.stringify(result.success)}`);
	return result.failure;
};

describe("declareCheckoutText: placement and bytes", () => {
	it("an empty text becomes the table alone", () => {
		assert.strictEqual(ok(""), TABLE);
	});

	it("appends at the end after one blank line and keeps every byte before it", () => {
		const old = '# top comment\nrepo = "acme/app" # inline\n\n[bundle]\npath = "okf"\n';
		const next = ok(old);
		assert.strictEqual(next, `${old}\n${TABLE}`);
		assert.isTrue(next.startsWith(old));
	});

	it("does not add a second blank line when the text already ends with one", () => {
		const old = '[bundle]\npath = "okf"\n\n';
		assert.strictEqual(ok(old), `${old}${TABLE}`);
	});

	it("a trailing comment at the end of the file stays above the table", () => {
		const old = '[bundle]\npath = "okf"\n# the end\n';
		assert.strictEqual(ok(old), `${old}\n${TABLE}`);
	});

	it("a file without a final newline gets one before the blank line", () => {
		assert.strictEqual(ok('[bundle]\npath = "okf"'), `[bundle]\npath = "okf"\n\n${TABLE}`);
	});

	it("goes after the last [checkouts.*] table and before the table that follows it", () => {
		const old =
			'[checkouts.a]\nrepo = "o/a"\npath = "a"\n\n[checkouts.b]\nrepo = "o/b"\npath = "b"\n\n# about references\n[references.x]\nrepo = "o/x"\n';
		const next = ok(old);
		const at = old.indexOf("\n# about references");
		assert.strictEqual(next, `${old.slice(0, at)}\n${TABLE}${old.slice(at)}`);
		// Removing the inserted block gives the old text back byte for byte.
		assert.strictEqual(next.replace(`\n${TABLE}`, ""), old);
	});

	it("keeps a leading byte order mark and writes none of its own", () => {
		const old = '﻿[bundle]\npath = "okf"\n';
		const next = ok(old);
		assert.isTrue(next.startsWith("﻿[bundle]"));
		assert.strictEqual(next.indexOf("﻿", 1), -1);
		assert.strictEqual(next, `${old}\n${TABLE}`);
	});

	it("keeps CRLF line endings: no bare LF is added", () => {
		const old = '[bundle]\r\npath = "okf"\r\n';
		const next = ok(old);
		assert.strictEqual(next, `${old}\r\n${TABLE.replaceAll("\n", "\r\n")}`);
		assert.strictEqual(next.replaceAll("\r\n", "").includes("\n"), false);
	});

	it("keeps CRLF in a file with no final newline", () => {
		const next = ok('[bundle]\r\npath = "okf"');
		assert.strictEqual(next, `[bundle]\r\npath = "okf"\r\n\r\n${TABLE.replaceAll("\n", "\r\n")}`);
	});

	it("a mostly-LF file with one CRLF line stays LF", () => {
		const next = ok("a = 1\nb = 2\r\nc = 3\nd = 4\n");
		assert.isFalse(next.slice("a = 1\nb = 2\r\nc = 3\nd = 4\n".length).includes("\r"));
	});
});

describe("declareCheckoutText: the written keys", () => {
	it("writes keys in the order repo, url, path, kind, branch, bundles, sparse, access, purpose and omits absent ones", () => {
		const next = ok("", {
			url: Option.some("file:///srv/shared.git"),
			branch: Option.some("main"),
			bundles: Option.some(["patterns", "kit"]),
			sparse: Option.some(["bundles", "CLAUDE.md"]),
			access: Option.some("read"),
			purpose: Option.some("Shared patterns"),
		});
		assert.strictEqual(
			next,
			[
				"[checkouts.shared]",
				'repo = "acme/shared"',
				'url = "file:///srv/shared.git"',
				'path = "bundles/shared"',
				'kind = "submodule"',
				'branch = "main"',
				'bundles = ["patterns", "kit"]',
				'sparse = ["bundles", "CLAUDE.md"]',
				'access = "read"',
				'purpose = "Shared patterns"',
				"",
			].join("\n"),
		);
	});

	it("escapes quotes, a backslash, control characters and keeps non-ASCII as written, and the value reads back", () => {
		const purpose = 'say "hi" \\ café 日本 \t tab\nnewline \u0007';
		const next = ok("", { purpose: Option.some(purpose) });
		assert.include(next, String.raw`purpose = "say \"hi\" \\ café 日本 \t tab\nnewline \u0007"`);
	});

	it("refuses a value that holds a lone surrogate", () => {
		assert.strictEqual(refusal("", { purpose: Option.some("a\uD800b") }).code, "value-invalid");
	});
});

describe("declareCheckoutText: layouts and refusals", () => {
	it("an existing [checkouts] parent table keeps its inline entries and takes the new header after it", () => {
		const old = '[checkouts]\nx = { repo = "o/x", path = "p" }\n';
		assert.strictEqual(ok(old), `${old}\n${TABLE}`);
	});

	it("a dotted checkouts.x.* layout is handled: the new table follows it", () => {
		const old = 'checkouts.x.repo = "o/x"\ncheckouts.x.path = "p"\n';
		assert.strictEqual(ok(old), `${old}\n${TABLE}`);
	});

	it("an inline checkouts table cannot take a header: refused, layout-unsupported", () => {
		const error = refusal('checkouts = { x = { repo = "o/x", path = "p" } }\n');
		assert.strictEqual(error.code, "layout-unsupported");
		assert.strictEqual(error._tag, "DeclareCheckoutError");
	});

	it("text that is not TOML is refused as config-unparseable", () => {
		assert.strictEqual(refusal("this is = = not toml\n").code, "config-unparseable");
	});

	it("a name already in the file is refused as name-exists", () => {
		const error = refusal('[checkouts.shared]\nrepo = "o/s"\npath = "p"\n');
		assert.strictEqual(error.code, "name-exists");
	});
});

const GitLayer = GitAndPlatform;

/** Runs `effect` with the recording plumbing (no git writes) over the real Git and platform. */
const provided = <A, E>(
	effect: Effect.Effect<A, E, MountPlumbing | Git | FileSystem.FileSystem | Path.Path | Digest.Digest | PluginResolver>,
) => effect.pipe(Effect.provide(Layer.mergeAll(recordingMounts().layer, GitLayer)));

const PROJECT = '[bundle]\npath = "okf"\nprofile = "none"\n';

describe("the write", () => {
	it.effect("creates an absent file and replaces a present one, leaving no temp or lock file behind", () =>
		withDir("okfit-declare-", (dir) =>
			Effect.gen(function* () {
				const file = join(dir, "okfit.local.toml");
				yield* declareCheckout({ file, declaration: declaration() });
				assert.strictEqual(yield* Effect.promise(() => readFile(file, "utf8")), TABLE);
				yield* declareCheckout({ file, declaration: declaration({ name: "second", path: "second" }) });
				assert.strictEqual(
					yield* Effect.promise(() => readFile(file, "utf8")),
					`${TABLE}\n[checkouts.second]\nrepo = "acme/shared"\npath = "second"\nkind = "submodule"\n`,
				);
				assert.deepStrictEqual(yield* Effect.promise(() => readdir(dir)), ["okfit.local.toml"]);
			}).pipe(Effect.provide(GitLayer)),
		),
	);

	it.effect("a config path that is a link is refused (config-link), and nothing is written", () =>
		withDir("okfit-declare-", (dir) =>
			Effect.gen(function* () {
				yield* Effect.promise(async () => {
					await mkdir(join(dir, "outside"));
					await mkdir(join(dir, "project"));
					await writeFile(join(dir, "outside", "real.toml"), PROJECT);
					await symlink(join(dir, "outside", "real.toml"), join(dir, "project", "okfit.toml"));
				});
				const file = join(dir, "project", "okfit.toml");
				const error = yield* Effect.flip(declareCheckout({ file, declaration: declaration() }));
				assert.instanceOf(error, DeclareCheckoutError);
				if (error instanceof DeclareCheckoutError) assert.strictEqual(error.code, "config-link");
				assert.strictEqual(yield* Effect.promise(() => readFile(join(dir, "outside", "real.toml"), "utf8")), PROJECT);
			}).pipe(Effect.provide(GitLayer)),
		),
	);

	// The kit's `isConfinementRefusal` is the test for "the confinement refused this path", on the read and on the
	// update alike. `operation === "confine"` is wider (a root that does not exist is a "confine" failure too) and
	// `update` reports a refused lock path as `operation: "lock"`: each direction is pinned at both call sites.
	describe("what counts as a confinement refusal", () => {
		const setup = (dir: string) =>
			Effect.promise(async () => {
				await mkdir(join(dir, "project"));
				await mkdir(join(dir, "outside"));
				await writeFile(join(dir, "outside", "real.toml"), PROJECT);
			});

		it.effect("the read of a project config that is a link is a refusal: config-link, nothing written", () =>
			withDir("okfit-declare-", (dir) =>
				Effect.gen(function* () {
					yield* setup(dir);
					const project = join(dir, "project", "okfit.toml");
					yield* Effect.promise(() => symlink(join(dir, "outside", "real.toml"), project));
					const local = join(dir, "project", "okfit.local.toml");
					const error = yield* Effect.flip(
						declareCheckout({ file: local, lockFile: project, declaration: declaration() }),
					);
					assert.instanceOf(error, DeclareCheckoutError);
					if (error instanceof DeclareCheckoutError) assert.strictEqual(error.code, "config-link");
					assert.deepStrictEqual(yield* Effect.promise(() => readdir(join(dir, "project"))), ["okfit.toml"]);
				}).pipe(Effect.provide(GitLayer)),
			),
		);

		it.effect("a lock path the confinement refuses is the update's refusal at the lock: locked, not config-link", () =>
			withDir("okfit-declare-", (dir) =>
				Effect.gen(function* () {
					yield* setup(dir);
					// The lock lives beside the project config, outside the local file's directory, which is the confinement root.
					const project = join(dir, "outside", "okfit.toml");
					yield* Effect.promise(() => writeFile(project, PROJECT));
					const local = join(dir, "project", "okfit.local.toml");
					const error = yield* Effect.flip(
						declareCheckout({ file: local, lockFile: project, declaration: declaration() }),
					);
					assert.instanceOf(error, CheckoutConfigLockedError);
					assert.deepStrictEqual(yield* Effect.promise(() => readdir(join(dir, "project"))), []);
				}).pipe(Effect.provide(GitLayer)),
			),
		);

		it.effect(
			"a directory that does not exist is not a refusal, at the lock or the write: an I/O failure, not config-link or locked",
			() =>
				withDir("okfit-declare-", (dir) =>
					Effect.gen(function* () {
						const file = join(dir, "missing", "okfit.local.toml");
						const error = yield* Effect.flip(declareCheckout({ file, declaration: declaration() }));
						assert.instanceOf(error, CheckoutConfigIoError);
						assert.isFalse(error instanceof CheckoutConfigLockedError);
					}).pipe(Effect.provide(GitLayer)),
				),
		);
	});
});

describe("validateDeclaration: refusals leave a config the engine would accept untouched", () => {
	const validate = (dir: string, over: Partial<CheckoutDeclaration>, local = false) =>
		Effect.gen(function* () {
			const resolved = yield* resolvedAt(dir);
			return yield* validateDeclaration({ resolved, declaration: declaration(over), local });
		});

	const refusalOf = (dir: string, over: Partial<CheckoutDeclaration>, local = false) =>
		provided(validate(dir, over, local)).pipe(Effect.flip);

	it.effect("a valid declaration passes", () =>
		withDir("okfit-declare-", (dir) =>
			Effect.gen(function* () {
				initRepo(dir);
				yield* writeTree(dir, { "okfit.toml": PROJECT });
				yield* provided(validate(dir, {}));
			}),
		),
	);

	it.effect("__proto__, a one-letter name, an upper-case name and a URL scheme fail the name rule", () =>
		withDir("okfit-declare-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": PROJECT });
				for (const name of ["__proto__", "constructor_", "x", "My.Repo", "file", "http"]) {
					const error = yield* refusalOf(dir, { name });
					assert.instanceOf(error, DeclareCheckoutError);
					if (error instanceof DeclareCheckoutError) assert.strictEqual(error.code, "name-invalid", name);
				}
			}),
		),
	);

	it.effect("constructor and prototype are ordinary names: validation accepts them", () =>
		withDir("okfit-declare-", (dir) =>
			Effect.gen(function* () {
				initRepo(dir);
				yield* writeTree(dir, { "okfit.toml": PROJECT });
				for (const name of ["constructor", "prototype"]) yield* provided(validate(dir, { name }));
			}),
		),
	);

	it.effect("add, mount, settle, submit and update are reserved names", () =>
		withDir("okfit-declare-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": PROJECT });
				for (const name of ["add", "mount", "settle", "submit", "update"]) {
					const error = yield* refusalOf(dir, { name });
					if (error instanceof DeclareCheckoutError) assert.strictEqual(error.code, "name-reserved", name);
					else assert.fail("expected a DeclareCheckoutError");
				}
			}),
		),
	);

	it.effect("a name declared in the project file or in the local file is refused", () =>
		withDir("okfit-declare-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": `${PROJECT}\n[checkouts.shared]\nrepo = "o/s"\npath = "s"\nkind = "clone"\n`,
					"okfit.local.toml": '[checkouts.mine]\nrepo = "o/m"\npath = "m"\nkind = "clone"\n',
				});
				for (const [name, local] of [
					["shared", false],
					["shared", true],
					["mine", false],
					["mine", true],
				] as const) {
					const error = yield* refusalOf(dir, { name, kind: "clone" }, local);
					if (error instanceof DeclareCheckoutError)
						assert.strictEqual(error.code, "name-exists", `${name} ${String(local)}`);
					else assert.fail("expected a DeclareCheckoutError");
				}
			}),
		),
	);

	it.effect(
		"a credential in the url is refused for the project config without echoing it, and allowed for the local one",
		() =>
			withDir("okfit-declare-", (dir) =>
				Effect.gen(function* () {
					initRepo(dir);
					yield* writeTree(dir, { "okfit.toml": PROJECT });
					const url = Option.some("https://user:s3cr3t@example.invalid/a/b.git");
					const error = yield* refusalOf(dir, { url });
					assert.instanceOf(error, DeclareCheckoutError);
					if (error instanceof DeclareCheckoutError) {
						assert.strictEqual(error.code, "credential");
						assert.notInclude(error.message, "s3cr3t");
						assert.include(error.message, "--local");
					}
					yield* provided(validate(dir, { url, kind: "clone" }, true));
				}),
			),
	);

	it.effect("a user name alone in an https URL is refused for the project config, and the message says so", () =>
		withDir("okfit-declare-", (dir) =>
			Effect.gen(function* () {
				initRepo(dir);
				yield* writeTree(dir, { "okfit.toml": PROJECT });
				const error = yield* refusalOf(dir, { url: Option.some("https://alice@example.invalid/a/b.git") });
				assert.instanceOf(error, DeclareCheckoutError);
				if (error instanceof DeclareCheckoutError) {
					assert.strictEqual(error.code, "credential");
					assert.include(
						error.message,
						"a user name in an https URL counts: use a credential helper, an ssh URL, or --local",
					);
					assert.notInclude(error.message, "alice");
				}
			}),
		),
	);

	it.effect("a schema refusal names the flag, not a document path", () =>
		withDir("okfit-declare-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": PROJECT });
				for (const [over, flag] of [
					[{ branch: Option.some("a b") }, "--branch"],
					[{ bundles: Option.some(["Bad Name"]) }, "--bundles"],
					[{ sparse: Option.some(["../up"]) }, "--sparse"],
					[{ url: Option.some("-oProxyCommand=x") }, "--url"],
					[{ path: "a\nb" }, "--path"],
				] as const) {
					const error = yield* refusalOf(dir, over);
					assert.instanceOf(error, DeclareCheckoutError);
					if (error instanceof DeclareCheckoutError) {
						assert.isTrue(error.message.startsWith(`${flag}: `), error.message);
						assert.notInclude(error.message, 'at ["checkouts"]');
						assert.notInclude(error.message, "\n");
					}
				}
			}),
		),
	);

	it.effect("a refusal of several keys reads one `--flag: message` per key, joined with `; `", () =>
		withDir("okfit-declare-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": PROJECT });
				const error = yield* refusalOf(dir, { branch: Option.some("a b"), path: "a\nb" });
				assert.instanceOf(error, DeclareCheckoutError);
				if (error instanceof DeclareCheckoutError) {
					assert.isTrue(error.message.startsWith("--path: ") || error.message.startsWith("--branch: "), error.message);
					assert.notInclude(error.message, 'at ["checkouts"]');
					assert.notInclude(error.message, "\n");
					const parts = error.message.split("; ");
					assert.isTrue(
						parts.some((part) => part.startsWith("--branch: ")),
						error.message,
					);
					assert.isTrue(
						parts.some((part) => part.startsWith("--path: ")),
						error.message,
					);
				}
			}),
		),
	);

	it.effect("a submodule cannot be declared in the local file", () =>
		withDir("okfit-declare-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": PROJECT });
				const error = yield* refusalOf(dir, { kind: "submodule" }, true);
				assert.instanceOf(error, DeclareCheckoutError);
				if (error instanceof DeclareCheckoutError) {
					assert.strictEqual(error.code, "not-declarable");
					assert.include(error.message, "local config");
				}
			}),
		),
	);

	it.effect("a path under .git, inside another checkout, or inside the project's own bundle is refused", () =>
		withDir("okfit-declare-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": `${PROJECT}\n[checkouts.other]\nrepo = "o/o"\npath = "bundles/other"\nkind = "clone"\n`,
					"okf/index.md": "# i\n",
				});
				for (const path of [".git/modules/x", ".GIT /x", "bundles/other/inner", "okf/inner"]) {
					const error = yield* refusalOf(dir, { path, kind: "clone" });
					if (error instanceof DeclareCheckoutError) assert.strictEqual(error.code, "not-declarable", path);
					else assert.fail(`expected a DeclareCheckoutError for ${path}`);
				}
			}),
		),
	);

	it.effect("a clone that is, or contains, the project root is refused", () =>
		withDir("okfit-declare-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": PROJECT });
				for (const path of [".", ".."]) {
					const error = yield* refusalOf(dir, { path, kind: "clone" });
					if (error instanceof DeclareCheckoutError) assert.strictEqual(error.code, "not-declarable", path);
					else assert.fail(`expected a DeclareCheckoutError for ${path}`);
				}
			}),
		),
	);

	it.effect(
		"a value the schema refuses (a branch with a space, a bad bundle name, a leading-dash url) is value-invalid",
		() =>
			withDir("okfit-declare-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, { "okfit.toml": PROJECT });
					for (const over of [
						{ branch: Option.some("a b") },
						{ bundles: Option.some(["Bad Name"]) },
						{ url: Option.some("-oProxyCommand=x") },
						{ repo: "not a repo" },
						{ path: "a\nb" },
					] satisfies ReadonlyArray<Partial<CheckoutDeclaration>>) {
						const error = yield* refusalOf(dir, over);
						if (error instanceof DeclareCheckoutError)
							assert.strictEqual(error.code, "value-invalid", JSON.stringify(over));
						else assert.fail("expected a DeclareCheckoutError");
					}
				}),
			),
	);

	it.effect("validation writes nothing: the directory is byte-identical before and after a refusal", () =>
		withDir("okfit-declare-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": PROJECT, "okf/index.md": "# i\n" });
				const before = yield* Effect.promise(() => readdir(dir, { recursive: true }));
				yield* refusalOf(dir, { path: "okf/inner", kind: "clone" });
				assert.deepStrictEqual(yield* Effect.promise(() => readdir(dir, { recursive: true })), before);
			}),
		),
	);
});

describe("round trip: declare, write, resolve", () => {
	it.effect("the written table resolves to the entry the declaration described", () =>
		withDir("okfit-declare-", (dir) =>
			Effect.gen(function* () {
				const file = join(dir, "okfit.toml");
				yield* writeTree(dir, { "okfit.toml": PROJECT });
				yield* declareCheckout({
					file,
					declaration: declaration({
						bundles: Option.some(["patterns"]),
						sparse: Option.some(["patterns"]),
						access: Option.some("read"),
						purpose: Option.some('a "quoted" purpose'),
					}),
				}).pipe(Effect.provide(GitLayer));
				const set = yield* setAt(dir);
				const entry = set.checkouts.find((checkout) => checkout.name === "shared");
				assert.isDefined(entry);
				assert.strictEqual(entry?.kind, "submodule");
				assert.strictEqual(entry?.access, "read");
				assert.deepStrictEqual(entry?.purpose, Option.some('a "quoted" purpose'));
				assert.deepStrictEqual(entry?.bundles, Option.some(["patterns"]));
				assert.deepStrictEqual(entry?.sparse, Option.some(["patterns"]));
			}),
		),
	);

	it.effect("the local file: created with only the table, and resolves as a local clone", () =>
		withDir("okfit-declare-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": PROJECT });
				const file = join(dir, "okfit.local.toml");
				yield* declareCheckout({ file, declaration: declaration({ kind: "clone", path: "shared" }) }).pipe(
					Effect.provide(GitLayer),
				);
				assert.strictEqual(
					yield* Effect.promise(() => readFile(file, "utf8")),
					'[checkouts.shared]\nrepo = "acme/shared"\npath = "shared"\nkind = "clone"\n',
				);
				const set = yield* setAt(dir);
				const entry = set.checkouts.find((checkout) => checkout.name === "shared");
				assert.strictEqual(entry?.declaredIn, "local");
				assert.strictEqual(entry?.kind, "clone");
			}),
		),
	);
});

describe("declareCheckoutText: where the table goes", () => {
	it("a comment directly under the last key of the last checkouts table stays with that table: the new table follows it, a blank line before the next table", () => {
		const old = '[checkouts.a]\nrepo = "o/a"\npath = "a"\nkind = "clone"\n# about a\n[lint]\nx = 1\n';
		assert.strictEqual(
			ok(old),
			`[checkouts.a]\nrepo = "o/a"\npath = "a"\nkind = "clone"\n# about a\n\n${TABLE}\n[lint]\nx = 1\n`,
		);
	});

	it("never glues the new table to a following header", () => {
		const old = '[checkouts.a]\nrepo = "o/a"\npath = "a"\nkind = "clone"\n[lint]\nx = 1\n';
		const next = ok(old);
		assert.strictEqual(next, `[checkouts.a]\nrepo = "o/a"\npath = "a"\nkind = "clone"\n\n${TABLE}\n[lint]\nx = 1\n`);
	});

	it("comments under the last key and then the end of the file: the table goes after the comments", () => {
		const old = '[checkouts.a]\nrepo = "o/a"\npath = "a"\n# one\n# two\n';
		assert.strictEqual(ok(old), `${old}\n${TABLE}`);
	});

	it("a comment separated from the last key by a blank line belongs to what follows: the table goes before it", () => {
		const old = '[checkouts.a]\nrepo = "o/a"\npath = "a"\n\n# about lint\n[lint]\nx = 1\n';
		assert.strictEqual(ok(old), `[checkouts.a]\nrepo = "o/a"\npath = "a"\n\n${TABLE}\n# about lint\n[lint]\nx = 1\n`);
	});

	it("outside the inserted block the text is byte-identical (checked by removing the block)", () => {
		const olds = [
			'[checkouts.a]\nrepo = "o/a"\npath = "a"\n# c\n[lint]\nx = 1\n',
			'[checkouts.a]\nrepo = "o/a"\npath = "a"\n\n# about lint\n[lint]\nx = 1\n',
			"# only a comment",
			"x = 1\n\n\n",
		];
		for (const old of olds) {
			const next = ok(old);
			// the block is the table plus the blank line(s) the splice added around it
			const start = next.indexOf("[checkouts.shared]");
			const end = start + TABLE.length;
			const removed = `${next.slice(0, start)}${next.slice(end)}`;
			assert.strictEqual(removed.replace(/\n+/g, "\n").trimEnd(), old.replace(/\n+/g, "\n").trimEnd(), old);
		}
	});
});

describe("declareCheckoutText: lines and look-alikes", () => {
	it("a file of mixed line endings keeps every one of them; the table uses the dominant one", () => {
		const lfDominant = "a = 1\nb = 2\r\nc = 3\nd = 4\n";
		assert.strictEqual(ok(lfDominant), `${lfDominant}\n${TABLE}`);
		const crlfDominant = "a = 1\r\nb = 2\nc = 3\r\nd = 4\r\n";
		assert.strictEqual(ok(crlfDominant), `${crlfDominant}\r\n${TABLE.replaceAll("\n", "\r\n")}`);
	});

	it("header-looking text in a multi-line string or a comment is not a checkouts table", () => {
		const inString = 'note = """\n[checkouts.zzz]\nrepo = "x"\n"""\n';
		assert.strictEqual(ok(inString), `${inString}\n${TABLE}`);
		const inComment = '[bundle]\npath = "okf"\n# [checkouts.fake]\n';
		assert.strictEqual(ok(inComment), `${inComment}\n${TABLE}`);
	});

	it("a key named checkouts inside another table is not the checkouts table", () => {
		const old = "[other]\ncheckouts = 1\n";
		assert.strictEqual(ok(old), `${old}\n${TABLE}`);
	});

	it("a value with a lone surrogate is refused, not written (the kit renders it as is)", () => {
		assert.strictEqual(refusal("", { purpose: Option.some("a\uD800b") }).code, "value-invalid");
	});
});

describe("declarationHoldsCredential", () => {
	const holds = (over: Partial<CheckoutDeclaration>) => declarationHoldsCredential(declaration(over));

	it("an https URL with user and password, or a token alone, is a credential", () => {
		assert.isTrue(holds({ url: Option.some("https://user:tok@github.com/o/n.git") }));
		assert.isTrue(holds({ url: Option.some("https://ghp_token@github.com/o/n.git") }));
		assert.isTrue(holds({ url: Option.some("https://github.com/o/n.git?token=abc") }));
		assert.isTrue(holds({ repo: "https://user:tok@github.com/o/n.git" }));
	});

	it("a fragment, a user on a non-ssh scheme, and an ssh user with a password are credentials", () => {
		assert.isTrue(holds({ url: Option.some("https://example.invalid/a/b#TOKXYZ") }));
		assert.isTrue(holds({ url: Option.some("git+https://TOKXYZ@example.invalid/a/b") }));
		assert.isTrue(holds({ url: Option.some("ssh://git:pw@example.invalid/a/b") }));
		assert.isTrue(holds({ url: Option.some("git://TOKXYZ@example.invalid/a/b") }));
		assert.isTrue(holds({ url: Option.some("u:s3cret@example.invalid:a/b") }));
	});

	it("a user on the ssh family and the scp form are not credentials", () => {
		for (const url of [
			"ssh://git@example.invalid/a/b",
			"git+ssh://git@example.invalid/a/b",
			"ssh+git://git@example.invalid/a/b",
			"git@example.invalid:a/b",
		]) {
			assert.isFalse(holds({ url: Option.some(url) }), url);
		}
	});

	it("an scp address, an ssh URL with a user, a file URL and a plain identity are not", () => {
		assert.isFalse(holds({ url: Option.some("git@host:a/b") }));
		assert.isFalse(holds({ url: Option.some("ssh://git@host/a/b") }));
		assert.isFalse(holds({ url: Option.some("file:///srv/r.git") }));
		assert.isFalse(holds({ repo: "acme/shared" }));
		assert.isFalse(holds({ url: Option.none() }));
	});

	it("the pinned matrix: refused and allowed addresses", () => {
		for (const url of [
			"https://user:tok@h/a/b",
			"https://tok@h/a/b",
			"https://alice@h/a/b",
			"https://h/a/b?x=1",
			"https://h/a/b#x",
			"git+https://tok@h/a/b",
			"git://tok@h/a/b",
			"ssh://git@h/a/b?x=1",
			"ssh://user:pw@h/a/b",
			"u:pw@h:a/b",
		]) {
			assert.isTrue(holds({ url: Option.some(url) }), `${url} holds a credential`);
		}
		for (const url of [
			"ssh://git@h/a/b",
			"git+ssh://git@h/a/b",
			"ssh+git://git@h/a/b",
			"git@h:a/b",
			"file:///srv/a/b.git",
			"https://h/a/b",
			"owner/name",
			"host/owner/name",
			"C:\\srv\\repo.git",
		]) {
			assert.isFalse(holds({ url: Option.some(url) }), `${url} holds none`);
		}
	});
});
