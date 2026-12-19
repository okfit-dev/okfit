import { UntrustedText } from "@effected/kit";
import { ToolFailure, ToolRefusal } from "@effected/mcp-kit";

import { ConceptQuery, signalFor } from "@okfit/engine";

import { Effect } from "effect";

import { Tool } from "effect/ai";

import { McpToolError } from "../errors.js";

import { isBundleRefusal } from "../internal/bundleRefusal.js";

import { resolveNow } from "../internal/resolveNow.js";

import { loadContext } from "../internal/servedSet.js";

import { toolSignals } from "../internal/toolSignals.js";

import { toConceptSummary } from "../schema/ConceptSummary.js";

import type { ListConceptsParams } from "../schema/tools.js";
import { ListConceptsSuccess, ListConceptsParams as Params } from "../schema/tools.js";

const DESCRIPTION =
	"Lists concept summaries by type, tags (all must match), status, verified (true: human verification current and bound; false: no current verification, tier unverified), drifted, stale, or current (true: keeps draft and stable only, dropping deprecated and unknown-status, so a replacement is listed only if it passes the other filters). now sets staleness. Pages by limit/offset, with total.";

/**
 * No `dependencies`: since Effect 4.1 a declared dependency becomes a
 * per-request `McpRequest<"Requires", S>` requirement. The platform services
 * the handler needs are captured once when `ToolsLayer` builds instead
 * (`toolkit.ts`), so the handler's own requirement channel is `never`.
 *
 * @public
 */
export const listConcepts = Tool.make("list_concepts", {
	description: DESCRIPTION,
	parameters: Params,
	success: ListConceptsSuccess,
	failure: McpToolError,
})
	.annotate(Tool.Title, "List OKF concepts")
	.annotate(Tool.Readonly, true)
	.annotate(Tool.Idempotent, true)
	.annotate(Tool.OpenWorld, false);

/**
 * Deviation from the brief's literal snippet: `message` is composed through
 * `ToolFailure.message` (`@effected/mcp-kit`), and the raw message embeds the
 * full `valid` list rather than leaving it only on the schema's `valid`
 * field — a declared typed failure under `failureMode: "error"` never
 * reaches the wire with `structuredContent` (B1's finding), so `valid`
 * would otherwise be unreachable to a real caller reading only
 * `content[0].text`.
 */
const unknown = (kind: "type" | "tag", requested: string, valid: ReadonlyArray<string>) => {
	const remediation = {
		hint: "Use one of the listed type names, or call describe_vocabulary.",
		suggestedTool: "describe_vocabulary",
	};
	const rawMessage = `"${ToolFailure.truncate(requested)}" is not a ${kind} declared by this project's okfit config. Valid ${kind}s: ${ToolFailure.truncate(valid.map((name) => ToolFailure.truncate(UntrustedText.verbatim(name))).join(", "), ToolFailure.ENGINE_ECHO_LIMIT)}.`;
	return ToolRefusal.refuse(rawMessage, remediation);
};

/**
 * The declared key a requested name stands for. An agent only ever sees a vocabulary name cleaned by `UntrustedText.verbatim`
 * (`describe_vocabulary`, the refusal below), so the request is matched against the cleaned declared names. A declared
 * key that is exactly the request wins over one that only cleans to it. A request that matches nothing is left as it
 * is for the engine to refuse. Two declared keys that clean to the request, neither exact, are a true collision: the
 * request cannot say which was meant, so it is refused naming both, written with their hidden characters revealed.
 */
const declaredKey = (
	kind: "type" | "tag",
	declared: Readonly<Record<string, unknown>> | undefined,
	requested: string,
): Effect.Effect<string, ToolRefusal> => {
	const keys = Object.keys(declared ?? {});
	if (keys.includes(requested)) return Effect.succeed(requested);
	const matches = keys.filter((key) => UntrustedText.verbatim(key) === requested);
	if (matches.length < 2) return Effect.succeed(matches[0] ?? requested);
	const named = matches.map((key) => `"${ToolFailure.truncate(revealed(key))}"`).join(" and ");
	return Effect.fail(
		ToolRefusal.refuse(
			`"${ToolFailure.truncate(requested)}" is ambiguous: this project's okfit config declares ${named}, which read the same once their hidden characters are removed.`,
			{
				hint: `Pass one of the ${kind} names exactly as declared (its hidden characters included), or rename one in the config.`,
				suggestedTool: "describe_vocabulary",
			},
		),
	);
};

/** A name with each hidden character written as a visible `<U+XXXX>` marker, so two names that read alike differ. */
const revealed = (name: string): string =>
	UntrustedText.revealed(name)
		.map((span) => span.text)
		.join("");

/** @public */
export const handleListConcepts = (projectRoot: string, params: ListConceptsParams) =>
	Effect.gen(function* () {
		const ctx = yield* loadContext(projectRoot, params.bundle);
		if (isBundleRefusal(ctx)) return ctx;
		const now = yield* resolveNow(params.now);
		const signals = yield* toolSignals(ctx.bundle, ctx.config, now, ctx.own);
		const types = params.type === undefined ? undefined : [yield* declaredKey("type", ctx.config.types, params.type)];
		const tags =
			params.tags === undefined
				? undefined
				: yield* Effect.forEach(params.tags, (tag) => declaredKey("tag", ctx.config.tags, tag));
		const filtered = yield* ConceptQuery.list(
			ctx.bundle,
			ctx.config,
			{
				...(types === undefined ? {} : { types }),
				...(tags === undefined ? {} : { tags }),
				...(params.status === undefined ? {} : { statuses: [params.status] }),
				...(params.verified === undefined
					? {}
					: { verified: params.verified ? ("current" as const) : ("unverified" as const) }),
				...(params.drifted === undefined ? {} : { drifted: params.drifted }),
				...(params.stale === undefined ? {} : { stale: params.stale }),
				...(params.current === undefined ? {} : { current: params.current }),
			},
			signals,
		).pipe(Effect.catchTag("QueryUnknownVocabularyError", (e) => Effect.fail(unknown(e.kind, e.requested, e.valid))));

		const limit = params.limit ?? 200;
		const offset = params.offset ?? 0;
		return {
			ok: true as const,
			bundle: ctx.name,
			items: filtered.slice(offset, offset + limit).map((c) => toConceptSummary(c, signalFor(signals, c.id))),
			total: filtered.length,
		};
	});
