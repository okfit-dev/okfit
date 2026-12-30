import { readFileSync } from "node:fs";
import { assert, describe, it } from "@effect/vitest";
import { Cancelled, ConfigIssueRenderer, NotInteractive } from "@effected/cli-kit";
import { ConfigValidationError } from "@effected/config-file";
import {
	BundleReadOnlyError,
	BundleSetConfigError,
	ConfigMalformedError,
	ConfigPathNotFoundError,
	DeclareCheckoutError,
	DocumentPathError,
	InitOverwriteError,
	MarkdownImportError,
	MoveError,
	MoveWriteError,
	NewError,
	NotAPublicationError,
	ProjectGitError,
	PublicationNotFoundError,
	QueryConceptNotFoundError,
	QuerySelectionError,
	QueryUnknownVocabularyError,
	RepositoryConfigRefusedError,
	StyleNameError,
	SyncPlanStaleError,
	SyncPublicationConflictError,
	TargetResolutionError,
	UnknownBundleError,
	UnknownCheckoutError,
	UnknownPluginError,
	VerifyConceptNotFoundError,
	VerifyContentUnhashableError,
	VerifyNotCurrentError,
	VerifyNothingToRevokeError,
	VerifySelectionError,
	VerifyStatusUnknownError,
	VerifyUnsupportedFrontmatterError,
} from "@okfit/engine";
import { Cause, Option, PlatformError, Result, Runtime, Schema, SchemaIssue } from "effect";
import { renderFailure } from "../src/errors.js";
import {
	InitAddBundleError,
	InitNestedError,
	InitReadOnlyCheckoutError,
	InitUsageError,
} from "../src/internal/init-usage.js";
import { InitBoundaryError } from "../src/internal/initBoundary.js";
import { InitLinkError } from "../src/internal/initLinks.js";
import { InitBundleDirError } from "../src/internal/initWizard.js";
import { DocumentStdinIsTerminalError } from "../src/internal/stdin.js";
import { ValidateUsageError, usageError } from "../src/internal/validate-usage.js";
import { detailsOf, renderDefect, renderTyped } from "./utils/failureDetails.js";

describe("renderFailure", () => {
	it("renders the kit's Cancelled and NotInteractive as their own fixed line, unprefixed (#217)", () => {
		assert.deepStrictEqual(renderTyped(new Cancelled({ reason: "escape" })), ["cancelled; nothing written"]);
		assert.deepStrictEqual(renderTyped(new Cancelled({ reason: "interrupt" })), ["cancelled; nothing written"]);
		assert.deepStrictEqual(renderTyped(new NotInteractive({})), [
			"not interactive: run in a terminal or pass the flag",
		]);
	});

	it("renders AtomicFile.readText's InvalidData as a file that is not valid UTF-8, and no other InvalidData", () => {
		const invalid = (module: string, method: string) =>
			PlatformError.systemError({
				_tag: "InvalidData",
				module,
				method,
				pathOrDescriptor: "/p/okf/a.md",
				description: "the file is not valid UTF-8",
			});
		assert.deepStrictEqual(renderTyped(invalid("AtomicFile", "readText")), [
			"error: /p/okf/a.md is not valid UTF-8, so it was not read as text and was not changed",
		]);
		for (const other of [invalid("FileSystem", "readFile"), invalid("AtomicFile", "write")]) {
			const lines = renderTyped(other);
			assert.strictEqual(lines.length, 1);
			assert.notInclude(lines[0] ?? "", "so it was not read as text");
			assert.include(lines[0] ?? "", "InvalidData");
		}
	});

	it("gives the publication-list hint only to an unknown sync --publication id", () => {
		const hint = "hint: run okfit query list --type Publication to list publication ids";
		assert.deepStrictEqual(renderTyped(new PublicationNotFoundError({ id: "publications/x" })), [
			'error: no concept "publications/x" in the bundle',
			hint,
		]);
		assert.notInclude(
			renderTyped(new PublicationNotFoundError({ id: "decisions/y", publication: "publications/x" })),
			hint,
		);
		assert.deepStrictEqual(
			renderTyped(new PublicationNotFoundError({ id: "publications/x", reason: "changed-during-read" })),
			['error: "publications/x.md" changed while it was read; try again'],
		);
	});

	it("renders a publication source in another bundle that cannot be stamped as one error line with no hint", () => {
		const wording = {
			"reference-undeclared":
				"whose name is not declared under [references]; declare it or fix that x-okfit-renders entry",
			"reference-missing": "which does not exist there; fix that x-okfit-renders entry",
			"reference-not-a-concept": "which is not a concept of a bundle okfit loads here; fix that x-okfit-renders entry",
		} as const;
		for (const reason of ["reference-undeclared", "reference-missing", "reference-not-a-concept"] as const) {
			const error = new PublicationNotFoundError({ id: "kit:y.md", publication: "publications/x", reason });
			assert.deepStrictEqual(renderTyped(error), [
				`error: a x-okfit-renders entry of "publications/x" points at "kit:y.md", ${wording[reason]}`,
			]);
			assert.strictEqual(error[Runtime.errorExitCode], 64);
		}
	});

	it("says a link out of the bundle leaves it, and does not send the user to the file it points to", () => {
		assert.deepStrictEqual(
			renderTyped(new PublicationNotFoundError({ id: "publications/x", reason: "symlink-escape" })),
			[
				'error: "publications/x" is, or sits under, a symbolic link that leaves the bundle, so okfit never reads or writes through it',
			],
		);
		assert.deepStrictEqual(
			renderTyped(new VerifyConceptNotFoundError({ id: "decisions/x", root: "/abs/okf", reason: "symlink-escape" })),
			[
				'error: "decisions/x" is, or sits under, a symbolic link that leaves the bundle, so okfit never reads or writes through it',
			],
		);
		assert.deepStrictEqual(
			renderTyped(
				new VerifyConceptNotFoundError({ id: "decisions/x", root: "/abs/okf", reason: "changed-since-shown" }),
			),
			[
				'error: "decisions/x" changed or was removed since it was shown, or code it cites did, so nothing was written; run okfit verify again',
			],
		);
	});

	it("renders a refused request about the bundle set as one error line, and each exits 64", () => {
		const unknown = new UnknownBundleError({ name: "nope", declared: ["okf", "kit"] });
		assert.deepStrictEqual(renderTyped(unknown), ['error: unknown bundle "nope"; declared: okf, kit']);
		assert.deepStrictEqual(renderTyped(new UnknownBundleError({ name: "nope", declared: [] })), [
			'error: unknown bundle "nope"; declared: none',
		]);
		const readOnly = new BundleReadOnlyError({ bundle: "kit", root: "/p/kit", checkout: "shared" });
		assert.deepStrictEqual(renderTyped(readOnly), [
			'error: Bundle "kit" is read-only in this repository. It comes from checkout "shared".',
		]);
		const duplicate = new BundleSetConfigError({
			reason: 'bundle name "aa" is declared more than once',
			declarations: ["[bundle]", "[bundles.aa]"],
		});
		assert.deepStrictEqual(renderTyped(duplicate), [
			'error: bundle name "aa" is declared more than once: [bundle]; [bundles.aa]',
		]);
		for (const error of [unknown, readOnly, duplicate]) {
			assert.strictEqual(error[Runtime.errorExitCode], 64, error._tag);
		}
	});

	it("renders an unknown checkout name as one error line listing the declared ones, and exits 64", () => {
		const unknown = new UnknownCheckoutError({ name: "nope", declared: ["shared", "private"] });
		assert.deepStrictEqual(renderTyped(unknown), ['error: unknown checkout "nope"; declared: shared, private']);
		assert.deepStrictEqual(renderTyped(new UnknownCheckoutError({ name: "nope\nfake", declared: [] })), [
			'error: unknown checkout "nope fake"; declared: none',
		]);
		assert.strictEqual(unknown[Runtime.errorExitCode], 64);
	});

	it("renders an unknown plugin name as one error line listing the declared ones, and exits 64", () => {
		const unknown = new UnknownPluginError({ names: ["nope"], declared: ["food", "recipes"] });
		assert.deepStrictEqual(renderTyped(unknown), [
			"error: no config declares the plugin nope (declared: food, recipes)",
		]);
		assert.strictEqual(unknown[Runtime.errorExitCode], 64);
	});

	it("renders a name no style rule has with its message alone, the name not repeated in front, and exits 64", () => {
		const error = new StyleNameError({ name: "repo", reason: "unknown", candidates: [] });
		assert.deepStrictEqual(renderTyped(error), [`error: ${error.message}`]);
		assert.strictEqual(error[Runtime.errorExitCode], 64);
	});

	it("renders a git failure on the project's own repository as one error line, and exits 1", () => {
		const error = new ProjectGitError({ message: "fatal: not a git repository\nsecond line" });
		assert.deepStrictEqual(renderTyped(error), ["error: fatal: not a git repository second line"]);
		assert.strictEqual(error[Runtime.errorExitCode], 1);
	});

	it("draws a bundle-set config error on one line, whatever its declarations hold", () => {
		const error = new BundleSetConfigError({
			reason: "a clash",
			declarations: ["[checkouts.a]\nforged", "[checkouts.b]"],
		});
		assert.deepStrictEqual(renderTyped(error), ["error: a clash: [checkouts.a] forged; [checkouts.b]"]);
	});

	it("renders ConfigPathNotFoundError as one error line", () => {
		const error = new ConfigPathNotFoundError({ path: "/abs/ci-config.toml" });
		assert.deepStrictEqual(renderTyped(error), ["error: config path not found: /abs/ci-config.toml"]);
	});

	it("renders ConfigMalformedError as one error line naming the path and the cause (K-46)", () => {
		const error = new ConfigMalformedError({ path: "/abs/ci-config.toml", cause: new Error("toml parse failed") });
		assert.deepStrictEqual(renderTyped(error), ["error: malformed config /abs/ci-config.toml: toml parse failed"]);
	});

	it("renders a ConfigMalformedError with a validation cause as one line naming the key", () => {
		const issue = new SchemaIssue.Pointer(
			["lint", "missing_index"],
			new SchemaIssue.InvalidValue({ message: "bad level" }),
		);
		const cause = new ConfigValidationError({ path: Option.none(), issue });
		const error = new ConfigMalformedError({ path: "/abs/okfit.toml", cause });
		assert.deepStrictEqual(renderTyped(error), [
			"error: malformed config /abs/okfit.toml: lint.missing_index: bad level",
		]);
	});

	it("renders InitOverwriteError as the header, one indented path per conflict, and the footer, relativised to cwd", () => {
		const error = new InitOverwriteError({
			paths: ["/root/.config/okfit.toml", "/root/okf/index.md", "/elsewhere/stray.md"],
			cwd: "/root",
		});
		assert.deepStrictEqual(renderTyped(error), [
			"error: refusing to overwrite existing files:",
			"  .config/okfit.toml",
			"  okf/index.md",
			"  /elsewhere/stray.md",
			"Nothing was written.",
		]);
	});

	it("renders a ConfigValidationError as its own message plus one indented ConfigIssueRenderer line per issue", () => {
		const decoded = Schema.decodeUnknownResult(Schema.Struct({ a: Schema.String }))({ a: 42 });
		const issue = Result.isFailure(decoded)
			? decoded.failure.issue
			: (() => {
					throw new Error("expected the decode to fail");
				})();
		const error = new ConfigValidationError({ path: Option.none(), issue });
		const expected = [`error: ${String(error)}`, ...ConfigIssueRenderer.render(error).map((line) => `  ${line}`)];
		assert.deepStrictEqual(renderTyped(error), expected);
	});

	it("renders the okfit query errors as one error line, without the class name", () => {
		for (const error of [
			new QueryConceptNotFoundError({ id: "nope", reason: "not-a-concept" }),
			new QueryUnknownVocabularyError({ kind: "type", requested: "Nope", valid: ["Decision"] }),
			new QuerySelectionError({ reason: "verified-conflict" }),
		]) {
			assert.deepStrictEqual(renderTyped(error), [`error: ${error.message}`]);
		}
	});

	it("renders any other typed failure as a single error line, with no issue link", () => {
		assert.deepStrictEqual(renderTyped(new Error("boom")), ["error: Error: boom"]);
	});

	it("renders a defect as the kit's report plus the issue link", () => {
		const lines = renderDefect(new Error("boom"));
		assert.isTrue(lines[0]?.startsWith("error: "));
		assert.isTrue(lines[0]?.includes("boom"));
		assert.strictEqual(lines.at(-1), "Please report at https://github.com/okfit-dev/okfit/issues");
	});

	it("indents the later lines of a defect's message, so a quoted line cannot pass for okfit's own output", () => {
		const lines = renderDefect(new Error("first line\nsecond line\nerror: forged"));
		assert.strictEqual(lines[0], "error: Error: first line");
		assert.deepStrictEqual(lines.slice(1, 3), ["  second line", "  error: forged"]);
	});

	it("keeps Cancelled unprefixed even though a cancel arrives as a defect", () => {
		const cancelled = new Cancelled({ reason: "escape" });
		assert.deepStrictEqual(renderFailure(cancelled, detailsOf(cancelled, Cause.die(cancelled), true)), [
			"cancelled; nothing written",
		]);
	});

	it("gives a known typed error its own line even when it arrives as a defect", () => {
		const error = new QuerySelectionError({ reason: "verified-conflict" });
		assert.deepStrictEqual(renderDefect(error), [`error: ${error.message}`]);
	});
});

describe("renderFailure for the verify errors", () => {
	it("renders each as one lowercase error: line with no tag prefix (contract §12 note 6)", () => {
		const notFound = new VerifyConceptNotFoundError({
			id: "decisions/no-such-thing",
			root: "/abs/repo/okf",
			reason: "not-a-concept",
		});
		const unsupported = new VerifyUnsupportedFrontmatterError({ id: "decisions/alias-case", shape: "alias" });
		assert.deepStrictEqual(renderTyped(notFound), [
			'error: no concept "decisions/no-such-thing" in this bundle (not-a-concept)',
		]);
		assert.deepStrictEqual(renderTyped(unsupported), [
			'error: "decisions/alias-case"\'s verified value is a shape okfit verify cannot edit (alias); edit it by hand',
		]);
		// The discriminating control: without a dedicated branch the catch-all
		// would prefix the tag, which is exactly what these branches exist to
		// prevent.
		assert.isFalse(renderTyped(notFound)[0]?.includes("VerifyConceptNotFoundError"));
		assert.isFalse(renderTyped(unsupported)[0]?.includes("VerifyUnsupportedFrontmatterError"));
	});

	it("renders VerifyStatusUnknownError as one error: line with no tag prefix", () => {
		const error = new VerifyStatusUnknownError({ id: "metrics/margin", status: "bogus" });
		const lines = renderTyped(error);
		assert.deepStrictEqual(lines, [
			'error: "metrics/margin" has status "bogus", which is not draft, stable or deprecated; fix the status (or pass --stable or --draft) before verifying',
		]);
		assert.isFalse(lines[0]?.includes("VerifyStatusUnknownError"));
	});

	it("renders VerifyNotCurrentError as one error: line with no tag prefix", () => {
		const error = new VerifyNotCurrentError({
			id: "metrics/margin",
			at: "2026-09-16T11:59:59Z",
			generatedAt: "2026-09-16T12:00:00Z",
		});
		const lines = renderTyped(error);
		assert.deepStrictEqual(lines, [`error: ${error.message}`]);
		assert.isTrue(lines[0]?.includes("after the verification time 2026-09-16T11:59:59Z"));
		assert.isFalse(lines[0]?.includes("VerifyNotCurrentError"));
	});

	it("a verify refusal quoting a status with line breaks is one line (#511)", () => {
		const lines = renderTyped(new VerifyStatusUnknownError({ id: "decisions/c", status: "x\nerror: forged\rY\tT" }));
		assert.strictEqual(lines.length, 1);
		assert.include(lines[0], 'status "x error: forged Y T"');
		assert.notMatch(lines[0] ?? "", /[\r\n\t]/);
	});

	it("a verify refusal quoting a frontmatter key or a detail with line breaks is one line (#511)", () => {
		const unhashable = renderTyped(
			new VerifyContentUnhashableError({ id: "decisions/c", path: ["a\nb"], detail: "c\rd" }),
		);
		assert.deepStrictEqual(unhashable, [
			'error: "decisions/c" cannot be verified: a b cannot be hashed (c d); fix the value, then re-run okfit verify',
		]);
		const selection = renderTyped(new VerifySelectionError({ reason: "unknown-type", detail: "T\nx" }));
		assert.deepStrictEqual(selection, ['error: type "T x" is not declared in the config']);
	});

	it("renders VerifyNothingToRevokeError as one error: line with no class name, line breaks as spaces (#511)", () => {
		const lines = renderTyped(new VerifyNothingToRevokeError({ id: "decisions/c\nerror: forged", actor: "human:ada" }));
		assert.deepStrictEqual(lines, ['error: "decisions/c error: forged" has no verified entry by human:ada to revoke']);
	});

	it("renders DocumentPathError as one error line", () => {
		const error = new DocumentPathError({ path: "../x.md", reason: "escapes-bundle" });
		assert.deepStrictEqual(renderTyped(error), ['error: document path "../x.md" resolves outside the bundle root']);
	});
});

describe("renderFailure cleans every branch of what a bundle or a repository could have written", () => {
	const ESC = String.fromCodePoint(0x1b);
	const BIDI = String.fromCodePoint(0x202e);
	const TAG = String.fromCodePoint(0xe0041);
	/** An escape sequence, a bidi override and a TAG character around a word, so each is visible once cleaned. */
	const hostile = `evil${ESC}[31m${BIDI}${TAG}name`;
	/** No control, format, line or paragraph separator character survives on any line. */
	const clean = (lines: ReadonlyArray<string>) => {
		for (const line of lines) assert.notMatch(line, /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u, JSON.stringify(line));
	};

	const cases: ReadonlyArray<readonly [string, unknown]> = [
		["ConfigPathNotFoundError", new ConfigPathNotFoundError({ path: hostile })],
		["UnknownBundleError", new UnknownBundleError({ name: hostile, declared: [hostile] })],
		["InitBundleDirError", new InitBundleDirError({ value: hostile, reason: hostile })],
		["InitUsageError", new InitUsageError({ flag: hostile, other: hostile })],
		["InitAddBundleError", new InitAddBundleError({ name: hostile, reason: hostile })],
		["ValidateUsageError", new ValidateUsageError({ reason: hostile })],
		["SyncPlanStaleError", new SyncPlanStaleError({ paths: [hostile] })],
		["SyncPublicationConflictError", new SyncPublicationConflictError({ flags: [hostile] })],
		["PublicationNotFoundError", new PublicationNotFoundError({ id: hostile })],
		["PublicationNotFoundError (entry)", new PublicationNotFoundError({ id: hostile, publication: hostile })],
		["NotAPublicationError", new NotAPublicationError({ id: hostile, type: hostile })],
		["QueryConceptNotFoundError", new QueryConceptNotFoundError({ id: hostile, reason: "not-a-concept" })],
		[
			"QueryUnknownVocabularyError",
			new QueryUnknownVocabularyError({ kind: "type", requested: hostile, valid: [hostile] }),
		],
		["DocumentPathError", new DocumentPathError({ path: hostile, reason: "not-markdown" })],
		["MarkdownImportError", new MarkdownImportError({ path: hostile, reason: "malformed" })],
		["DocumentStdinIsTerminalError", new DocumentStdinIsTerminalError({ path: hostile })],
		["InitOverwriteError", new InitOverwriteError({ cwd: "/p", paths: [`/p/${hostile}`] })],
		["InitLinkError", new InitLinkError({ cwd: "/p", path: `/p/${hostile}` })],
	];
	for (const [name, error] of cases) {
		it(`${name}: a hostile field prints on clean lines`, () => {
			const lines = renderTyped(error);
			clean(lines);
			assert.include(lines.join("\n"), "evil", name);
			assert.include(lines.join("\n"), "name", name);
		});
	}

	it("a ConfigValidationError whose path holds hostile text prints on clean lines", () => {
		const decoded = Schema.decodeUnknownResult(Schema.Struct({ [hostile]: Schema.String }))({ [hostile]: 42 });
		const issue = Result.isFailure(decoded)
			? decoded.failure.issue
			: (() => {
					throw new Error("expected the decode to fail");
				})();
		const lines = renderTyped(new ConfigValidationError({ path: Option.some(hostile), issue }));
		clean(lines);
		assert.include(lines.join("\n"), "evil");
	});

	it("keeps the line structure of a multi-line message, cleaning each line", () => {
		const lines = renderTyped(new ValidateUsageError({ reason: `first ${hostile}\nsecond ${hostile}` }));
		assert.strictEqual(lines.length, 2);
		assert.strictEqual(lines[0], "error: first evilname");
		assert.strictEqual(lines[1], "second evilname");
		clean(lines);
	});

	it("leaves ordinary one-line text as it was", () => {
		assert.deepStrictEqual(renderTyped(new ValidateUsageError({ reason: "a  padded   reason: 1, 2" })), [
			"error: a  padded   reason: 1, 2",
		]);
	});
});

/** #521: a line break in an argument (LF, CR or both) must not start a second line, least of all one that begins `error:`. */
describe("renderFailure keeps a line break taken from an argument on one line (#521)", () => {
	const forged = "a\nerror: forged\rb\r\nc";
	const shown = "a error: forged b c";
	/** Exactly one `error:` line, and no line or character break anywhere in the output but between lines. */
	const oneErrorLine = (lines: ReadonlyArray<string>) => {
		assert.strictEqual(lines.filter((line) => line.startsWith("error:")).length, 1, JSON.stringify(lines));
		for (const line of lines) assert.notMatch(line, /[\r\n\u2028\u2029]/u, JSON.stringify(line));
	};

	it("QueryConceptNotFoundError", () => {
		const lines = renderTyped(new QueryConceptNotFoundError({ id: forged, reason: "not-a-concept" }));
		assert.deepStrictEqual(lines, [`error: no concept "${shown}" in this bundle`]);
		oneErrorLine(lines);
	});

	it("QuerySelectionError", () => {
		const lines = renderTyped(new QuerySelectionError({ reason: "verified-conflict" }));
		assert.deepStrictEqual(lines, ["error: query list takes --verified or --unverified, not both"]);
	});

	it("DocumentPathError", () => {
		const lines = renderTyped(new DocumentPathError({ path: forged, reason: "not-markdown" }));
		assert.strictEqual(lines.length, 1);
		assert.include(lines[0] ?? "", `document path "${shown}" `);
		oneErrorLine(lines);
	});

	it("PublicationNotFoundError, with and without the hint", () => {
		const hint = "hint: run okfit query list --type Publication to list publication ids";
		const plain = renderTyped(new PublicationNotFoundError({ id: forged }));
		assert.deepStrictEqual(plain, [`error: no concept "${shown}" in the bundle`, hint]);
		oneErrorLine(plain);
		const entry = renderTyped(new PublicationNotFoundError({ id: forged, publication: forged }));
		assert.strictEqual(entry.length, 1);
		assert.include(entry[0] ?? "", `"${shown}"`);
		oneErrorLine(entry);
	});

	it("NotAPublicationError", () => {
		const lines = renderTyped(new NotAPublicationError({ id: forged, type: forged }));
		assert.deepStrictEqual(lines[0], `error: "${shown}" is a ${shown}, not a Publication`);
		oneErrorLine(lines);
	});

	it("TargetResolutionError: one line per failed argument, the class name gone, each quoted value on one line", () => {
		const lines = renderTyped(
			new TargetResolutionError({
				failures: [
					{ arg: forged, reason: "not-found", suggestion: "decisions/x" },
					{ arg: "plain", reason: "not-found" },
				],
			}),
		);
		assert.deepStrictEqual(lines, [`error: no concept "${shown}" (did you mean decisions/x?)`, 'no concept "plain"']);
		assert.isFalse(lines.join("\n").includes("TargetResolutionError"));
		oneErrorLine(lines);
	});

	it("NewError: every reason is one error line, with the type, the file and the listed names cleaned", () => {
		const reasons = [
			new NewError({ reason: "unknown-type", type: forged, known: [forged, "Decision"] }),
			new NewError({
				reason: "scaffold",
				type: forged,
				problem: "ScaffoldOptionInvalid",
				detail: `the option ${forged}`,
			}),
			new NewError({ reason: "destination-exists", type: forged, file: forged }),
			new NewError({ reason: "symlinked", type: forged, file: forged }),
			new NewError({ reason: "symlink-escape", type: forged, file: forged }),
		];
		for (const error of reasons) {
			const lines = renderTyped(error);
			assert.strictEqual(lines.length, 1, error.reason);
			assert.isTrue((lines[0] ?? "").startsWith("error: "), error.reason);
			oneErrorLine(lines);
		}
		assert.include(renderTyped(reasons[0] as NewError)[0] ?? "", `no concept type "${shown}"`);
		assert.isFalse(
			renderTyped(reasons[2] as NewError)
				.join("\n")
				.includes("NewError"),
		);
	});

	it("MoveError: a destination on one line, a list of files kept as lines", () => {
		const reserved = renderTyped(new MoveError({ reason: "reserved", detail: forged }));
		assert.deepStrictEqual(reserved, [`error: ${shown} is a reserved file name`]);
		oneErrorLine(reserved);
		const outside = renderTyped(new MoveError({ reason: "outside-bundle", detail: forged }));
		assert.deepStrictEqual(outside, [`error: destination ${shown} is outside the bundle`]);
		const list = renderTyped(new MoveError({ reason: "unloaded-files", detail: "modules/a.md\nmodules/b.md" }));
		assert.strictEqual(list.length, 3);
		assert.deepStrictEqual(list.slice(1), ["modules/a.md", "modules/b.md"]);
		assert.isTrue((list[0] ?? "").startsWith("error: these Markdown files are in the bundle"));
		assert.isFalse(list.join("\n").includes("MoveError"));
	});
});

/**
 * #521's "Done when": no CLI refusal prints a line break taken from an argument, a config value or a file name. Every
 * class `renderFailure` names is built here with LF, CR and CRLF in each of its string fields; a class added to
 * `errors.ts` without a row fails the first test.
 */
describe("renderFailure: no refusal starts a line from a break inside a value (#521)", () => {
	const breaks = [
		["LF", "\n"],
		["CR", "\r"],
		["CRLF", "\r\n"],
	] as const;
	/** A value with a line break inside it; text after the break is `FORGED...`, which no output line may begin with. */
	const valueWith = (brk: string, tag: string) => `lead-${tag}${brk}FORGED-${tag} tail`;

	const failure = (v: (tag: string) => string): Record<string, unknown> => {
		const decoded = Schema.decodeUnknownResult(Schema.Struct({ [v("key")]: Schema.String }))({ [v("key")]: 42 });
		const issue = Result.isFailure(decoded)
			? decoded.failure.issue
			: (() => {
					throw new Error("expected the decode to fail");
				})();
		return { issue };
	};

	/** One row per class: how to build it with `v(tag)` in every string field. A list row builds its items with `v` too. */
	const rows: Record<string, (v: (tag: string) => string) => unknown> = {
		ConfigPathNotFoundError: (v) => new ConfigPathNotFoundError({ path: v("a") }),
		ConfigMalformedError: (v) => new ConfigMalformedError({ path: v("a"), cause: new Error(v("b")) }),
		UnknownBundleError: (v) => new UnknownBundleError({ name: v("a"), declared: [v("b"), v("c")] }),
		BundleReadOnlyError: (v) =>
			new BundleReadOnlyError({ bundle: v("a"), root: v("b"), checkout: v("c"), checkouts: [v("d"), v("e")] }),
		BundleSetConfigError: (v) =>
			new BundleSetConfigError({
				reason: v("a"),
				declarations: [v("b"), v("c")],
				holders: [{ checkout: v("d"), path: v("e") }],
			}),
		ProjectGitError: (v) => new ProjectGitError({ message: v("a") }),
		UnknownCheckoutError: (v) => new UnknownCheckoutError({ name: v("a"), declared: [v("b")] }),
		UnknownPluginError: (v) => new UnknownPluginError({ names: [v("a")], declared: [v("b")] }),
		StyleNameError: (v) => new StyleNameError({ name: v("a"), reason: "unknown", candidates: [v("b")] }),
		DeclareCheckoutError: (v) => new DeclareCheckoutError({ code: "name-invalid", checkout: v("a"), detail: v("b") }),
		InitOverwriteError: (v) => new InitOverwriteError({ cwd: v("a"), paths: [v("b"), v("c")] }),
		InitLinkError: (v) => new InitLinkError({ cwd: v("a"), path: v("b") }),
		InitBundleDirError: (v) => new InitBundleDirError({ value: v("a"), reason: v("b") }),
		InitUsageError: (v) => new InitUsageError({ flag: v("a"), other: v("b") }),
		InitAddBundleError: (v) => new InitAddBundleError({ name: v("a"), reason: v("b") }),
		InitNestedError: (v) =>
			new InitNestedError({ config: v("a"), projectRoot: v("b"), directory: v("c"), knowledgeRepository: false }),
		InitReadOnlyCheckoutError: (v) => new InitReadOnlyCheckoutError({ checkout: v("a"), config: v("b") }),
		InitBoundaryError: (v) =>
			new InitBoundaryError({ subject: v("a"), what: "path", checkout: v("b"), link: v("c"), reason: "link" }),
		// The commands build it one line; the class prints a `reason` of several lines as lines on purpose.
		ValidateUsageError: (v) => usageError(`a ${v("a")} b ${v("b")}`),
		VerifyConceptNotFoundError: (v) =>
			new VerifyConceptNotFoundError({ id: v("a"), root: v("b"), reason: "undecodable", diagnosticCode: v("c") }),
		VerifyUnsupportedFrontmatterError: (v) => new VerifyUnsupportedFrontmatterError({ id: v("a"), shape: v("b") }),
		VerifyContentUnhashableError: (v) =>
			new VerifyContentUnhashableError({ id: v("a"), path: [v("b"), 1], detail: v("c") }),
		VerifyStatusUnknownError: (v) => new VerifyStatusUnknownError({ id: v("a"), status: v("b") }),
		VerifyNotCurrentError: (v) =>
			new VerifyNotCurrentError({ id: v("a"), at: v("b"), generatedAt: v("c"), kind: "blocked", blockedBy: v("d") }),
		VerifyNothingToRevokeError: (v) => new VerifyNothingToRevokeError({ id: v("a"), actor: v("b") }),
		VerifySelectionError: (v) => new VerifySelectionError({ reason: "unknown-type", detail: v("a") }),
		SyncPlanStaleError: (v) => new SyncPlanStaleError({ paths: [v("a"), v("b")] }),
		SyncPublicationConflictError: (v) => new SyncPublicationConflictError({ flags: [v("a"), v("b")] }),
		PublicationNotFoundError: (v) => new PublicationNotFoundError({ id: v("a"), publication: v("b") }),
		NotAPublicationError: (v) => new NotAPublicationError({ id: v("a"), type: v("b") }),
		QueryUnknownVocabularyError: (v) =>
			new QueryUnknownVocabularyError({ kind: "type", requested: v("a"), valid: [v("b"), v("c")] }),
		QueryConceptNotFoundError: (v) => new QueryConceptNotFoundError({ id: v("a"), reason: "not-a-concept" }),
		QuerySelectionError: () => new QuerySelectionError({ reason: "verified-conflict" }),
		DocumentPathError: (v) => new DocumentPathError({ path: v("a"), reason: "not-markdown" }),
		MarkdownImportError: (v) => new MarkdownImportError({ path: v("a"), reason: "malformed" }),
		DocumentStdinIsTerminalError: (v) => new DocumentStdinIsTerminalError({ path: v("a") }),
		TargetResolutionError: (v) =>
			new TargetResolutionError({
				failures: [
					{ arg: v("a"), reason: "not-found", suggestion: v("b") },
					{ arg: v("c"), reason: "ambiguous", candidates: [v("d"), v("e")] },
				],
			}),
		// The lists keep a line per item; each item is cleaned where the list is built.
		"MoveError (a destination)": (v) => new MoveError({ reason: "outside-bundle", detail: v("a") }),
		"MoveError (unloaded-files)": (v) =>
			new MoveError({ reason: "unloaded-files", detail: MoveError.list([v("a"), v("b")]) }),
		"MoveError (changed-during-read)": (v) =>
			new MoveError({ reason: "changed-during-read", detail: MoveError.list([v("a"), v("b")]) }),
		"MoveError (unrewritable)": (v) =>
			new MoveError({ reason: "unrewritable", detail: MoveError.list([v("a"), v("b")]) }),
		"MoveError (symlinked)": (v) => new MoveError({ reason: "symlinked", detail: MoveError.list([v("a"), v("b")]) }),
		"MoveError (aliased)": (v) => new MoveError({ reason: "aliased", detail: MoveError.list([v("a"), v("b")]) }),
		"MoveError (write-refused)": (v) =>
			new MoveError({ reason: "write-refused", detail: MoveError.list([v("a"), v("b")]) }),
		MoveWriteError: (v) =>
			new MoveWriteError({
				file: v("a"),
				reason: v("b"),
				written: [v("c")],
				from: "x.md",
				to: "y.md",
				finish: "run-again",
			}),
		"NewError (unknown-type)": (v) => new NewError({ reason: "unknown-type", type: v("a"), known: [v("b"), v("c")] }),
		"NewError (destination-exists)": (v) => new NewError({ reason: "destination-exists", type: v("a"), file: v("b") }),
		"NewError (symlinked)": (v) => new NewError({ reason: "symlinked", type: v("a"), file: v("b") }),
		"NewError (symlink-escape)": (v) => new NewError({ reason: "symlink-escape", type: v("a"), file: v("b") }),
		RepositoryConfigRefusedError: (v) => new RepositoryConfigRefusedError({ directory: v("a"), keys: [v("b")] }),
	};

	/** The class names `instanceof`-tested in `errors.ts`, which a row must cover. */
	const named = [
		...new Set(
			[...readFileSync(new URL("../src/errors.ts", import.meta.url), "utf8").matchAll(/instanceof (\w+)/g)].map(
				(match) => match[1] ?? "",
			),
		),
	];
	const covered = (name: string) => Object.keys(rows).some((row) => row === name || row.startsWith(`${name} (`));

	it("has a row for every class errors.ts renders", () => {
		// Non-vacuity: the scan found the classes it should.
		assert.include(named, "MoveError");
		assert.include(named, "ConfigPathNotFoundError");
		assert.isAbove(named.length, 30);
		assert.deepStrictEqual(
			named.filter((name) => !covered(name)),
			[],
		);
	});

	/** Classes with no string field: nothing to show, so the control that the value is shown does not apply. */
	const noValue = new Set(["QuerySelectionError"]);
	const check = (label: string, make: (v: (tag: string) => string) => ReadonlyArray<string>) => {
		for (const [kind, brk] of breaks) {
			it(`${label}: a ${kind} inside a value stays on its line`, () => {
				const lines = make((tag) => valueWith(brk, tag));
				for (const line of lines) {
					assert.notMatch(line, /[\r\n\u2028\u2029]/u, JSON.stringify(lines));
					assert.isFalse(line.startsWith("FORGED"), JSON.stringify(lines));
				}
				assert.strictEqual(lines.filter((line) => line.startsWith("error:")).length, 1, JSON.stringify(lines));
				// Control: the value is shown, with its break turned into a space.
				if (!noValue.has(label))
					assert.isTrue(
						lines.some((line) => line.includes("FORGED")),
						JSON.stringify(lines),
					);
			});
		}
	};

	for (const [name, make] of Object.entries(rows)) check(name, (v) => renderTyped(make(v)));
	check("ConfigValidationError", (v) =>
		renderTyped(
			new ConfigValidationError({ path: Option.some(v("p")), ...(failure(v) as { issue: SchemaIssue.Issue }) }),
		),
	);
	check("InvalidData PlatformError", (v) =>
		renderTyped(
			PlatformError.systemError({
				_tag: "InvalidData",
				module: "AtomicFile",
				method: "readText",
				pathOrDescriptor: v("a"),
				description: v("b"),
			}),
		),
	);
	check("a typed failure no branch claims", (v) => renderTyped(new Error(v("a"))));

	// A defect is a bug report, not a refusal, so the kit prints its message's lines as written, but each line after
	// the first indented by two spaces (@effected/cli-kit 0.42.1): a value the message quotes cannot start a line at the
	// first column, where a reader looks for the program's own lines.
	for (const [kind, brk] of breaks) {
		it(`a defect: a ${kind} inside the message stays indented under the first line`, () => {
			const lines = renderDefect(new Error(valueWith(brk, "a")));
			assert.strictEqual(lines[0], "error: Error: lead-a", JSON.stringify(lines));
			assert.strictEqual(lines[1], "  FORGED-a tail", JSON.stringify(lines));
			assert.isFalse(
				lines.some((line) => line.startsWith("FORGED")),
				JSON.stringify(lines),
			);
			assert.strictEqual(lines.filter((line) => line.startsWith("error:")).length, 1, JSON.stringify(lines));
			assert.strictEqual(lines.at(-1), "Please report at https://github.com/okfit-dev/okfit/issues");
		});
	}
});
