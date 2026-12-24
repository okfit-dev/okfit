import { UntrustedText } from "@effected/kit";
import { ToolRefusal } from "@effected/mcp-kit";
import type { Diagnostic } from "@okfit/core";
import { Bundle } from "@okfit/core";
import type { BundleEntry, BundleSet } from "@okfit/engine";
import { bundleForPath, collect, setDiagnostics, textLinter } from "@okfit/engine";
import { Effect, Path, Result } from "effect";
import { Tool } from "effect/ai";
import { McpToolError } from "../errors.js";
import { answeredRoots } from "../internal/answeredRoots.js";
import { isBundleRefusal } from "../internal/bundleRefusal.js";
import { redactText } from "../internal/secretMask.js";
import { ownNameOf, resolveSet, selectEntry } from "../internal/servedSet.js";
import { cleanFinding } from "../internal/untrustedText.js";
import type { LintTextParams, LintTextSuccess } from "../schema/tools.js";
import {
	LINT_TEXT_FINDINGS,
	LINT_TEXT_LIMIT,
	LINT_TEXT_PATH_LIMIT,
	LintTextParams as Params,
	LintTextSuccess as Success,
} from "../schema/tools.js";

const DESCRIPTION =
	"Judges a Markdown text by the project's markdown rules and returns the findings, without writing or reading a file: check a README, a comment or a concept's body before you write it. path says which file it is meant for, which picks the rules, levels and overrides. Only markdown/* and hard-wrapped-paragraph run: no front matter, link or secret check. rules_on 0 means nothing was judged.";

/** @internal */
export const lintText = Tool.make("lint_text", {
	description: DESCRIPTION,
	parameters: Params,
	success: Success,
	failure: McpToolError,
})
	.annotate(Tool.Title, "Lint a Markdown text")
	.annotate(Tool.Readonly, true)
	.annotate(Tool.Idempotent, true)
	.annotate(Tool.OpenWorld, false);

/** The path as the rules know it, or `undefined` for one that names no place below its root. */
const normalized = (path: string): string | undefined => {
	const segments = path.split("/").filter((segment) => segment !== "" && segment !== ".");
	// A backslash is a separator on one system and part of a name on another: a `..` beside one leads out on the first.
	return segments.length === 0 || /^(?:[/\\]|[A-Za-z]:)/.test(path) || path.split(/[/\\]/).includes("..")
		? undefined
		: segments.join("/");
};

/** The bundle whose root holds `file` of the project and the file's path in it, mounted or not: no disk is asked. */
const holderOf = (set: BundleSet, file: string, path: Path.Path) => {
	// The lookup passes over a bundle that is not there, and the rules of a file meant for one are still that bundle's.
	const bundles = set.bundles.map((entry) => ({ ...entry, state: "present" as const }));
	const choice = bundleForPath({ ...set, bundles }, path.join(set.projectRoot, file), path);
	if (choice._tag !== "Chosen") return undefined;
	const inside = path.relative(choice.entry.root, choice.path).split(path.sep).join("/");
	return inside === "" ? undefined : { name: choice.entry.name, inside };
};

/** The name a text with no path is judged under: no override by path selects it. */
const UNNAMED = "";

/** Where a finding starts, to know one of the redacted text again. */
const placeOf = ({ code, range }: Diagnostic): string => `${code} ${range?.offset ?? -1}`;

/**
 * Judges `text` with the config the project has now, as a file outside the bundles, or as one of the bundle that is named or
 * that `path` lies in. The config is read; the file `path` names never is, and nothing is written.
 *
 * @remarks
 * A message can quote the text. When the text holds a secret, each message is taken from a run over the text with the
 * secret crossed out, and a finding that run does not have says only its code.
 *
 * @internal
 */
export const handleLintText = (projectRoot: string, params: LintTextParams) =>
	Effect.gen(function* () {
		const { text } = params;
		if (text.length > LINT_TEXT_LIMIT) {
			return yield* ToolRefusal.refuse(`The text has ${text.length} characters, more than ${LINT_TEXT_LIMIT}`, {
				hint: "Write the file and run `okfit lint` on it, or send a part of the text.",
			});
		}
		if (params.path !== undefined && params.path.length > LINT_TEXT_PATH_LIMIT) {
			return yield* ToolRefusal.refuse(`path has ${params.path.length} characters, more than ${LINT_TEXT_PATH_LIMIT}`, {
				hint: "Give the path of a file, for example docs/guide.md, or leave it out.",
			});
		}
		const given = params.path === undefined ? undefined : normalized(params.path);
		if (params.path !== undefined && given === undefined) {
			return yield* ToolRefusal.refuse("path is absolute, empty or leads out of its root", {
				hint: "Give path relative to the project root, or to the bundle's root with bundle, for example docs/guide.md.",
			});
		}
		const path = yield* Path.Path;
		const set = yield* resolveSet(projectRoot);
		const holder = params.bundle === undefined && given !== undefined ? holderOf(set, given, path) : undefined;
		const name = params.bundle ?? holder?.name;
		// The bundle's config is all that is read of it, so it need not be there yet.
		const chosen = name === undefined ? undefined : yield* selectEntry(set, name, { allowAbsentOwn: true });
		if (chosen !== undefined && isBundleRefusal(chosen)) return chosen;
		const entry: BundleEntry | undefined = chosen;
		const file = holder?.inside ?? given ?? UNNAMED;

		const linter = textLinter(set, path, entry);
		const judged = yield* linter.lint(file, text);
		if (Result.isFailure(judged)) {
			return yield* ToolRefusal.refuse(`The text could not be judged: ${judged.failure.reason}`, {
				hint: "For a text nested too deep, take levels of its lists or quotes out and call the tool again. Any other reason is a fault of okfit: report it.",
			});
		}
		const found = judged.success;
		const shown = found.slice(0, LINT_TEXT_FINDINGS);
		const redacted = yield* redactText(
			entry ?? { root: set.projectRoot, projectRoot: set.projectRoot, config: set.config },
			file,
			text,
			Bundle.parseFile(file, text).concept !== undefined,
		);
		const quoted = (): Effect.Effect<ReadonlyArray<Diagnostic>> => {
			if (redacted.text === text) return Effect.succeed(shown);
			return Effect.map(
				redacted.text === undefined ? Effect.succeed(undefined) : linter.lint(file, redacted.text),
				(again) => {
					const messages = new Map(
						again === undefined || Result.isFailure(again)
							? []
							: again.success.map((finding) => [placeOf(finding), finding.message] as const),
					);
					return shown.map((finding) => ({
						...finding,
						message:
							messages.get(placeOf(finding)) ?? "The message quotes a text that holds a secret, so it is not shown.",
					}));
				},
			);
		};
		const clean = cleanFinding(ownNameOf(set));
		const rendered = collect([], yield* quoted(), [], [], entry?.name).map(clean);
		return {
			ok: true as const,
			bundle: entry?.name ?? null,
			...answeredRoots(set, entry?.root ?? null),
			path: given === undefined ? null : UntrustedText.verbatim(file),
			rules_on: linter.rulesOn(file, text),
			total: found.length,
			fixable: found.filter(({ fix }) => fix?.safe === true).length,
			diagnostics: setDiagnostics(rendered).diagnostics ?? [],
			secrets: redacted.secrets,
		} satisfies LintTextSuccess;
	});
