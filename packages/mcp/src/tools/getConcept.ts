import { UntrustedText } from "@effected/kit";
import { ToolOutcome } from "@effected/mcp-kit";

import { Derive } from "@okfit/core";

import { ConceptQuery, rawStatusOf, signalFor, toTrustDrift } from "@okfit/engine";

import { DateTime, Effect } from "effect";

import { Tool } from "effect/ai";

import { McpToolError } from "../errors.js";

import { isBundleRefusal } from "../internal/bundleRefusal.js";

import { conceptNotFound } from "../internal/conceptNotFound.js";

import { loadContext } from "../internal/servedSet.js";

import { toolSignals } from "../internal/toolSignals.js";

import { cleanTags } from "../schema/ConceptSummary.js";

import type { GetConceptParams } from "../schema/tools.js";
import { GetConceptSuccess, GetConceptParams as Params } from "../schema/tools.js";

const DESCRIPTION =
	"Returns one concept by id: decoded frontmatter, raw markdown, bundle-relative path, every outgoing link (where written; target is a concept, file or missing), its trust signal (tier, integrity, stale, drift) and, when deprecated, the id of its current replacement or null. Accepts a tolerant id, with or without a leading slash or trailing .md.";

/**
 * No `dependencies`: since Effect 4.1 a declared dependency becomes a
 * per-request `McpRequest<"Requires", S>` requirement. The platform services
 * the handler needs are captured once when `ToolsLayer` builds instead
 * (`toolkit.ts`), so the handler's own requirement channel is `never`.
 *
 * @public
 */
export const getConcept = Tool.make("get_concept", {
	description: DESCRIPTION,
	parameters: Params,
	success: GetConceptSuccess,
	failure: McpToolError,
})
	.annotate(Tool.Title, "Get one OKF concept")
	.annotate(Tool.Readonly, true)
	.annotate(Tool.Idempotent, true)
	.annotate(Tool.OpenWorld, false);

/**
 * An unknown or empty id, or a bundle the call cannot choose, is an expected outcome, not a wrong call: it is
 * answered on the success channel as `ToolOutcome`'s `{ ok: false, error }`
 * envelope (`ConceptNotFound`), so the agent reads `_tag`, `reason` and the
 * remediation from `structuredContent`. Infrastructure failures (no config,
 * an unreadable bundle) stay declared `McpToolError` refusals.
 *
 * @public
 */
export const handleGetConcept = (projectRoot: string, params: GetConceptParams) =>
	Effect.gen(function* () {
		const ctx = yield* loadContext(projectRoot, params.bundle);
		if (isBundleRefusal(ctx)) return ctx;
		const found = yield* ConceptQuery.get(ctx.bundle, params.id).pipe(
			ToolOutcome.catchAsEnvelope({ QueryConceptNotFoundError: (e) => conceptNotFound(params.id, e) }),
		);
		if (ToolOutcome.isFailure(found)) return found;
		const { concept, links, replacement } = found;

		const signals = yield* toolSignals(ctx.bundle, ctx.config, yield* DateTime.now, ctx.own);
		const signal = signalFor(signals, concept.id);

		return {
			ok: true as const,
			bundle: ctx.name,
			id: UntrustedText.verbatim(concept.id),
			type: UntrustedText.verbatim(concept.frontmatter.type),
			title: Derive.title(concept),
			description: concept.frontmatter.description ?? null,
			status: Derive.status(concept.frontmatter),
			raw_status: rawStatusOf(concept),
			tags: cleanTags(concept.frontmatter.tags ?? []),
			path: UntrustedText.verbatim(concept.path),
			frontmatter: concept.frontmatter.raw,
			raw: concept.document.source,
			links: links.map((link) => ({ ...link, to: UntrustedText.verbatim(link.to) })),
			tier: signal.tier,
			integrity: signal.integrity,
			stale: signal.stale,
			staleness: signal.staleness,
			drift: toTrustDrift(signal),
			replacement: replacement === null ? null : UntrustedText.verbatim(replacement),
		};
	});
