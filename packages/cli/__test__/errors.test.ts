import { assert, describe, it } from "@effect/vitest";
import { Cancelled, ConfigIssueRenderer, NotInteractive } from "@effected/cli-kit";
import { ConfigValidationError } from "@effected/config-file";
import {
	BundleReadOnlyError,
	BundleSetConfigError,
	ConfigMalformedError,
	ConfigPathNotFoundError,
	DocumentPathError,
	InitOverwriteError,
	MoveError,
	NotAPublicationError,
	ProjectGitError,
	PublicationNotFoundError,
	QueryConceptNotFoundError,
	QuerySelectionError,
	QueryUnknownVocabularyError,
	SyncPlanStaleError,
	SyncPublicationConflictError,
	TargetResolutionError,
	UnknownBundleError,
	UnknownCheckoutError,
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
import { InitAddBundleError, InitUsageError } from "../src/internal/init-usage.js";
import { InitBundleDirError } from "../src/internal/initWizard.js";
import { DocumentStdinIsTerminalError } from "../src/internal/stdin.js";
import { ValidateUsageError } from "../src/internal/validate-usage.js";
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
		assert.strictEqual(lines.at(-1), "Please report at https://github.com/spencerbeggs/okfit/issues");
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
		["DocumentStdinIsTerminalError", new DocumentStdinIsTerminalError({ path: hostile })],
		["InitOverwriteError", new InitOverwriteError({ cwd: "/p", paths: [`/p/${hostile}`] })],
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
