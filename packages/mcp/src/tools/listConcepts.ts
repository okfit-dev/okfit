import { ConceptQuery, citedFor, citedSignals, signalFor } from "@okfit/engine";

import { Effect } from "effect";

import { Tool } from "effect/ai";

import { McpToolError } from "../errors.js";

import { answeredRoots } from "../internal/answeredRoots.js";
import { isBundleRefusal } from "../internal/bundleRefusal.js";

import { declaredKey, unknownName } from "../internal/declaredNames.js";

import { resolveNow } from "../internal/resolveNow.js";

import { loadContext } from "../internal/servedSet.js";

import { toolSignals } from "../internal/toolSignals.js";

import { toConceptSummary } from "../schema/ConceptSummary.js";

import type { ListConceptsParams } from "../schema/tools.js";
import { ListConceptsSuccess, ListConceptsParams as Params } from "../schema/tools.js";

const DESCRIPTION =
	"Lists concept summaries by type, tags (all must match), status, verified (true: human verification current; false: tier unverified), drifted, code_changed (a file it cites changed since a human verified it), stale, or current (true: drops deprecated and unknown-status, so a replacement is listed only if it passes the other filters). now sets staleness. Pages by limit/offset, with total.";

/**
 * No `dependencies`: since Effect 4.1 a declared dependency becomes a
 * per-request `McpRequest<"Requires", S>` requirement. The platform services
 * the handler needs are captured once when `ToolsLayer` builds instead
 * (`toolkit.ts`), so the handler's own requirement channel is `never`.
 *
 * @internal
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

/** @internal */
export const handleListConcepts = (projectRoot: string, params: ListConceptsParams) =>
	Effect.gen(function* () {
		const ctx = yield* loadContext(projectRoot, params.bundle);
		if (isBundleRefusal(ctx)) return ctx;
		const now = yield* resolveNow(params.now);
		// An ambiguous name fails here, before the costly trust signals are computed.
		const types =
			params.type === undefined ? undefined : [yield* declaredKey("type", ctx.config.types, params.type, ctx)];
		const tags =
			params.tags === undefined
				? undefined
				: yield* Effect.forEach(params.tags, (tag) => declaredKey("tag", ctx.config.tags, tag, ctx));
		const signals = yield* toolSignals(ctx.bundle, ctx.config, now, ctx.own);
		const cited = yield* citedSignals(ctx.entry, ctx.bundle, signals);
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
				...(params.code_changed === undefined ? {} : { codeChanged: params.code_changed }),
				...(params.stale === undefined ? {} : { stale: params.stale }),
				...(params.current === undefined ? {} : { current: params.current }),
			},
			signals,
			cited,
		).pipe(
			Effect.catchTag("QueryUnknownVocabularyError", (e) =>
				Effect.fail(unknownName(e.kind, e.requested, e.valid, ctx)),
			),
		);

		const limit = params.limit ?? 200;
		const offset = params.offset ?? 0;
		return {
			ok: true as const,
			bundle: ctx.name,
			...answeredRoots(ctx, ctx.bundleRoot),
			items: filtered
				.slice(offset, offset + limit)
				.map((c) => toConceptSummary(c, signalFor(signals, c.id), citedFor(cited, c.id).state)),
			total: filtered.length,
		};
	});
