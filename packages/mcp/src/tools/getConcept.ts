import { UntrustedText } from "@effected/kit";
import { ToolOutcome } from "@effected/mcp-kit";

import { Bundle, Derive, LoadedBundle } from "@okfit/core";

import { ConceptQuery, SECRET_MASK, citedFor, citedSignals, rawStatusOf, signalFor, toTrustDrift } from "@okfit/engine";

import { DateTime, Effect } from "effect";

import { Tool } from "effect/ai";

import { McpToolError } from "../errors.js";

import { answeredRoots } from "../internal/answeredRoots.js";
import { isBundleRefusal } from "../internal/bundleRefusal.js";

import { conceptNotFound } from "../internal/conceptNotFound.js";

import { maskText } from "../internal/secretMask.js";

import { loadContext } from "../internal/servedSet.js";

import { toolSignals } from "../internal/toolSignals.js";

import { cleanTags } from "../schema/ConceptSummary.js";

import type { GetConceptParams } from "../schema/tools.js";
import { GetConceptSuccess, GetConceptParams as Params } from "../schema/tools.js";

const DESCRIPTION =
	"Returns one concept by id (leading slash, .md optional): frontmatter, raw markdown, path, outgoing links (concept, file or missing), its trust signal (cited_changed: cited files changed since a human verified it) and, when deprecated, its current replacement's id or null. Secrets are masked: secrets.masked counts them, secrets.checked false means unchecked. Never write masked text back.";

/**
 * No `dependencies`: since Effect 4.1 a declared dependency becomes a
 * per-request `McpRequest<"Requires", S>` requirement. The platform services
 * the handler needs are captured once when `ToolsLayer` builds instead
 * (`toolkit.ts`), so the handler's own requirement channel is `never`.
 *
 * @internal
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
 * @internal
 */
export const handleGetConcept = (projectRoot: string, params: GetConceptParams) =>
	Effect.gen(function* () {
		const ctx = yield* loadContext(projectRoot, params.bundle);
		if (isBundleRefusal(ctx)) return ctx;
		const asked = yield* ConceptQuery.get(ctx.bundle, params.id).pipe(
			ToolOutcome.catchAsEnvelope({ QueryConceptNotFoundError: (e) => conceptNotFound(params.id, e, ctx) }),
		);
		if (ToolOutcome.isFailure(asked)) return asked;
		// Everything the answer quotes of the file is read again from the masked text, so no field can hold what `raw` hides.
		const { text, secrets } = yield* maskText(ctx.entry, asked.concept.path, asked.concept.document.source, true);
		const masked = secrets.masked === 0 ? asked.concept : Bundle.parseFile(asked.concept.path, text).concept;
		const { concept, links, replacement } =
			masked === undefined || masked === asked.concept
				? asked
				: yield* ConceptQuery.get(
						LoadedBundle.make({ ...ctx.bundle, concepts: new Map([...ctx.bundle.concepts, [masked.id, masked]]) }),
						masked.id,
					).pipe(Effect.orDie);

		const signals = yield* toolSignals(ctx.bundle, ctx.config, yield* DateTime.now, ctx.own);
		const signal = signalFor(signals, concept.id);
		const drift = toTrustDrift(signal);
		// Compared over the file's own text, since a masked one may cite something else; a value is told only where it is not hidden.
		const cited = citedFor(yield* citedSignals(ctx.entry, ctx.bundle, signals, [asked.concept.id]), asked.concept.id);
		const shared = {
			ok: true as const,
			bundle: ctx.name,
			...answeredRoots(ctx, ctx.bundleRoot),
			tier: signal.tier,
			integrity: signal.integrity,
			stale: signal.stale,
			staleness: signal.staleness,
			cited: cited.state,
			cited_changed: cited.changed.flatMap((value) =>
				secrets.masked > 0 && !text.includes(value) ? [] : [UntrustedText.verbatim(value)],
			),
			// The signal is the file's own, since a mask would change its digest; the editor's name is text the file holds.
			drift:
				drift === null || secrets.masked === 0
					? drift
					: { ...drift, edited_by: drift.edited_by === null ? null : (masked?.frontmatter.generated?.by ?? null) },
			secrets,
		};
		// The masked text no longer reads as a concept, so nothing the file says of itself can be told from the secret.
		if (masked === undefined)
			return {
				...shared,
				id: UntrustedText.verbatim(concept.id),
				type: SECRET_MASK,
				title: SECRET_MASK,
				description: null,
				status: "unknown" as const,
				raw_status: null,
				tags: [],
				path: UntrustedText.verbatim(concept.path),
				frontmatter: {},
				raw: text,
				links: [],
				replacement: null,
			};

		return {
			...shared,
			id: UntrustedText.verbatim(concept.id),
			type: UntrustedText.verbatim(concept.frontmatter.type),
			title: Derive.title(concept),
			description: concept.frontmatter.description ?? null,
			status: Derive.status(concept.frontmatter),
			raw_status: rawStatusOf(concept),
			tags: cleanTags(concept.frontmatter.tags ?? []),
			path: UntrustedText.verbatim(concept.path),
			frontmatter: concept.frontmatter.raw,
			raw: text,
			links: links.map((link) => ({ ...link, to: UntrustedText.verbatim(link.to) })),
			replacement: replacement === null ? null : UntrustedText.verbatim(replacement),
		};
	});
