import { UntrustedText } from "@effected/kit";
import { ToolFailure, ToolOutcome, ToolRefusal } from "@effected/mcp-kit";
import type { StyleNameError } from "@okfit/engine";
import { styleEnvelope, styleWordProblem } from "@okfit/engine";
import { Effect } from "effect";
import { Tool } from "effect/ai";
import { McpToolError } from "../errors.js";
import { answeredRoots } from "../internal/answeredRoots.js";
import { conflictingInputs, isBundleRefusal } from "../internal/bundleRefusal.js";
import { resolveProject, selectEntry } from "../internal/servedSet.js";
import type { FindStyleRulesParams as Params } from "../schema/tools.js";
import { FindStyleRulesParams, FindStyleRulesSuccess } from "../schema/tools.js";

const DESCRIPTION =
	"Looks up the writing-style rules of a bundle, while you write. With nothing: its style, the groups and their rules. With name: one rule, group or style (its id, or its bare name): guidance, what it checks, examples, related rules. With word: every rule that prefers, replaces or reports that word or phrase.";

/**
 * No `dependencies`: since Effect 4.1 a declared dependency becomes a
 * per-request `McpRequest<"Requires", S>` requirement. The platform services
 * the handler needs are captured once when `ToolsLayer` builds instead
 * (`toolkit.ts`), so the handler's own requirement channel is `never`.
 *
 * @internal
 */
export const findStyleRules = Tool.make("find_style_rules", {
	description: DESCRIPTION,
	parameters: FindStyleRulesParams,
	success: FindStyleRulesSuccess,
	failure: McpToolError,
})
	.annotate(Tool.Title, "Find writing-style rules")
	.annotate(Tool.Readonly, true)
	.annotate(Tool.Idempotent, true)
	.annotate(Tool.OpenWorld, false);

/** A name that is no one rule is an expected answer, with the ids to choose from. */
const notFound = (error: StyleNameError, roots: ReturnType<typeof answeredRoots<string>>) => ({
	name: ToolFailure.truncate(UntrustedText.verbatim(error.name)),
	reason: error.reason,
	candidates: error.candidates,
	...roots,
	message: error.problem,
	remediation: {
		hint: [
			...(error.candidates.length > 0 ? ["Pass one of candidates as name."] : []),
			...(error.reason === "unknown"
				? [
						"Call find_style_rules with only word to look a word up, or with neither to see the style's groups and rules.",
					]
				: []),
		].join(" "),
		suggestedTool: "find_style_rules",
	},
});

/**
 * Answers with the engine's `styleEnvelope`, the one `okfit style --format json` prints. Its texts are clean already. The
 * config and the set are enough: a rule is a plugin's, so no bundle is loaded.
 *
 * @internal
 */
export const handleFindStyleRules = (projectRoot: string, params: Params) =>
	Effect.gen(function* () {
		if (params.name !== undefined && params.word !== undefined) return conflictingInputs(["name", "word"]);
		const problem = params.word === undefined ? undefined : styleWordProblem(params.word);
		if (problem !== undefined) {
			return yield* Effect.fail(
				ToolRefusal.refuse(`word ${problem}`, {
					hint: "Give the word you want to write, or leave word out to see the whole style; validate_bundle checks whole concepts by the style.",
				}),
			);
		}
		const { set } = yield* resolveProject(projectRoot);
		const entry = yield* selectEntry(set, params.bundle, { allowAbsentOwn: true });
		if (isBundleRefusal(entry)) return entry;
		const roots = answeredRoots(entry, entry.root);
		const envelope = yield* Effect.fromResult(styleEnvelope(entry, params)).pipe(
			ToolOutcome.catchAsEnvelope({ StyleNameError: (error) => notFound(error, roots) }),
		);
		return ToolOutcome.isFailure(envelope)
			? envelope
			: { ok: true as const, bundle: entry.name, ...roots, ...envelope };
	});
