import { ErrorText, UntrustedText } from "@effected/kit";

import { ToolOutcome, ToolRefusal } from "@effected/mcp-kit";

import type { ConceptId } from "@okfit/core";
import type { ConceptNeighbor } from "@okfit/engine";
import { ConceptQuery, citedFor, citedSignals, referenceValues, resolveReference, signalFor } from "@okfit/engine";

import { DateTime, Effect, Path } from "effect";

import { Tool } from "effect/ai";

import { McpToolError } from "../errors.js";

import { answeredRoots } from "../internal/answeredRoots.js";
import { isBundleRefusal } from "../internal/bundleRefusal.js";

import { conceptNotFound } from "../internal/conceptNotFound.js";

import { bundleAtRoot } from "../internal/referenceLanding.js";

import { loadContextWithReferences } from "../internal/servedSet.js";

import { toolSignals } from "../internal/toolSignals.js";

import { untrustedLine } from "../internal/untrustedText.js";
import { toConceptSummary } from "../schema/ConceptSummary.js";

import type { ConceptNeighborsParams as Params } from "../schema/tools.js";
import { ConceptNeighborsParams, ConceptNeighborsSuccess } from "../schema/tools.js";

const DESCRIPTION =
	"Returns the graph neighbours of one concept: everything it links to (outgoing) and everything that links to it (incoming), each with the node kind and, for a concept target, its full summary. Use it after get_concept to walk the link graph one hop at a time. cross_bundle lists the concept's own references into other bundles of the set and whether each resolved.";

/**
 * No `dependencies`: since Effect 4.1 a declared dependency becomes a
 * per-request `McpRequest<"Requires", S>` requirement. The platform services
 * the handler needs are captured once when `ToolsLayer` builds instead
 * (`toolkit.ts`), so the handler's own requirement channel is `never`.
 *
 * @internal
 */
export const conceptNeighbors = Tool.make("concept_neighbors", {
	description: DESCRIPTION,
	parameters: ConceptNeighborsParams,
	success: ConceptNeighborsSuccess,
	failure: McpToolError,
})
	.annotate(Tool.Title, "Concept graph neighbors")
	.annotate(Tool.Readonly, true)
	.annotate(Tool.Idempotent, true)
	.annotate(Tool.OpenWorld, false);

/**
 * An unknown or empty id is an expected outcome, not a wrong call: it is
 * answered on the success channel as `ToolOutcome`'s `{ ok: false, error }`
 * envelope (`ConceptNotFound`), so the agent reads `_tag`, `reason` and the
 * remediation from `structuredContent`. Infrastructure failures (no config,
 * an unreadable bundle) stay declared `McpToolError` refusals.
 *
 * @internal
 */
export const handleConceptNeighbors = (projectRoot: string, params: Params) =>
	Effect.gen(function* () {
		const ctx = yield* loadContextWithReferences(projectRoot, params.bundle);
		if (isBundleRefusal(ctx)) return ctx;
		const result = yield* ConceptQuery.neighbors(ctx.bundle, params.id).pipe(
			ToolOutcome.catchAsEnvelope({ QueryConceptNotFoundError: (e) => conceptNotFound(params.id, e, ctx) }),
		);
		if (ToolOutcome.isFailure(result)) return result;

		const signals = yield* toolSignals(ctx.bundle, ctx.config, yield* DateTime.now, ctx.own);

		const cited = yield* citedSignals(
			ctx.entry,
			ctx.bundle,
			signals,
			[...result.outgoing, ...result.incoming].map(({ id }) => id),
		);

		const project = (neighbor: ConceptNeighbor) => ({
			id: UntrustedText.verbatim(neighbor.id),
			kind: neighbor.kind,
			summary:
				neighbor.concept === null
					? null
					: toConceptSummary(
							neighbor.concept,
							signalFor(signals, neighbor.concept.id),
							citedFor(cited, neighbor.concept.id).state,
						),
		});

		// Only this concept's own written references; each is judged by the engine against the whole loaded set.
		const concept = ctx.bundle.concepts.get(result.id as ConceptId);
		if (concept === undefined) {
			return yield* ToolRefusal.refuse(`concept "${result.id}" left bundle "${ctx.name}" while it was read`, {
				hint: "Call the tool again; the bundle changed during the call.",
			});
		}
		const path = yield* Path.Path;
		const crossBundle: Array<{ written: string; bundle: string | null; id: string | null; state: string }> = [];
		for (const found of referenceValues(ctx.bundle, ctx.config, [concept])) {
			const resolution = yield* resolveReference(ctx.references, found.value).pipe(
				Effect.mapError((cause) =>
					ToolRefusal.refuse(`bundle "${ctx.name}": ${untrustedLine(ErrorText.describe(cause))}`, {
						hint: "A reference root could not be read; check the checkout it names.",
					}),
				),
			);
			if (resolution._tag === "none") continue;
			const landed =
				resolution._tag === "concept"
					? resolution.bundle
					: "root" in resolution
						? bundleAtRoot(path, ctx.set, resolution.root)
						: null;
			crossBundle.push({
				written: UntrustedText.verbatim(found.value),
				bundle: landed,
				id: resolution._tag === "concept" ? UntrustedText.verbatim(resolution.id) : null,
				state: resolution._tag,
			});
		}

		return {
			ok: true as const,
			bundle: ctx.name,
			...answeredRoots(ctx, ctx.bundleRoot),
			cross_bundle: crossBundle,
			outgoing: result.outgoing.map(project),
			incoming: result.incoming.map(project),
		};
	});
