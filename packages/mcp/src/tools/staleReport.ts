import { ErrorText, UntrustedText } from "@effected/kit";

import { ToolRefusal } from "@effected/mcp-kit";

import { Derive } from "@okfit/core";

import type { Distribution } from "@okfit/engine";
import {
	belongsToCodeRepository,
	citedFor,
	citedSignals,
	runStale,
	signalFor,
	staleSetReport,
	toTrustDrift,
} from "@okfit/engine";

import { DateTime, Effect, Path } from "effect";

import { Tool } from "effect/ai";

import { McpToolError } from "../errors.js";

import { answeredRoots } from "../internal/answeredRoots.js";
import { conflictingInputs, isBundleRefusal } from "../internal/bundleRefusal.js";

import { resolveNow } from "../internal/resolveNow.js";

import { isOwnName, loadContext, ownNameOf, resolveSet } from "../internal/servedSet.js";

import { toolSignals } from "../internal/toolSignals.js";

import { bundleText, cleanEnvelopePaths, cleanFinding } from "../internal/untrustedText.js";
import { toConceptSummary } from "../schema/ConceptSummary.js";

import type { StaleReportParams } from "../schema/tools.js";
import { StaleReportParams as Params, StaleReportSuccess } from "../schema/tools.js";

import { MCP_VERSION } from "../version.js";

const DESCRIPTION =
	"Lists stale or drifted concepts of one bundle (bundle, default the project's own), or with all: true of every bundle in `okfit stale --format json`'s shape. items: stale_after passed. malformed: stale_after unreadable (never fresh). drifted: human-verified, content changed since, with the reason and last editor. now: ISO-8601 with an offset, default the current time.";

/**
 * No `dependencies`: since Effect 4.1 a declared dependency becomes a
 * per-request `McpRequest<"Requires", S>` requirement. The platform services
 * the handler needs are captured once when `ToolsLayer` builds instead
 * (`toolkit.ts`), so the handler's own requirement channel is `never`.
 *
 * @internal
 */
export const staleReport = Tool.make("stale_report", {
	description: DESCRIPTION,
	parameters: Params,
	success: StaleReportSuccess,
	failure: McpToolError,
})
	.annotate(Tool.Title, "Stale concepts")
	.annotate(Tool.Readonly, true)
	.annotate(Tool.Idempotent, true)
	.annotate(Tool.OpenWorld, false);

/**
 * The set's stale report: the engine's `staleSetReport` over every bundle, the builder `okfit stale --format json`
 * calls too. A bundle that fails to load is a refused call naming it, but for a mounted code repository's own one, whose
 * row then has the `reason`.
 */
const staleSet = (projectRoot: string, params: StaleReportParams, distribution: Distribution | undefined) =>
	Effect.gen(function* () {
		const set = yield* resolveSet(projectRoot);
		const now = yield* resolveNow(params.now);
		const reports = yield* Effect.forEach(
			set.bundles.filter((entry) => entry.state === "present"),
			(entry) =>
				runStale({ root: entry.root, now }).pipe(
					Effect.map((result) => [{ entry, result }]),
					Effect.catch((cause) =>
						belongsToCodeRepository(set.projectRoot, entry) ? Effect.succeed([]) : Effect.fail(cause),
					),
					Effect.mapError((cause) =>
						ToolRefusal.refuse(
							`bundle "${entry.name}": ${bundleText(ErrorText.describe(cause), isOwnName(set, entry.name))}`,
							{
								hint: `The bundle root "${UntrustedText.verbatim(entry.root)}" could not be read; check the checkout holding bundle "${entry.name}".`,
							},
						),
					),
				),
		);
		const ran = reports.flat();
		const report = staleSetReport({
			okfitVersion: MCP_VERSION,
			producer: "@okfit/mcp",
			set,
			entries: set.bundles,
			ran,
			now,
			named: false,
			path: yield* Path.Path,
			// exactOptionalPropertyTypes: omit the key rather than set it to undefined.
			...(distribution === undefined ? {} : { distribution }),
		});
		// The findings of the set itself quote the project's config and may quote keys and paths from the checkouts' files.
		return cleanEnvelopePaths(
			report.diagnostics === undefined
				? report
				: { ...report, diagnostics: report.diagnostics.map(cleanFinding(ownNameOf(set))) },
		);
	});

/** @internal */
export const handleStaleReport = (projectRoot: string, params: StaleReportParams, distribution?: Distribution) =>
	Effect.gen(function* () {
		if (params.all === true) {
			if (params.bundle !== undefined) return conflictingInputs(["all", "bundle"]);
			return yield* staleSet(projectRoot, params, distribution);
		}
		const ctx = yield* loadContext(projectRoot, params.bundle);
		if (isBundleRefusal(ctx)) return ctx;
		const now = yield* resolveNow(params.now);
		const signals = yield* toolSignals(ctx.bundle, ctx.config, now, ctx.own);
		const cited = yield* citedSignals(ctx.entry, ctx.bundle, signals);
		const items = Derive.staleReport(ctx.bundle, now).flatMap((entry) => {
			const concept = ctx.bundle.concepts.get(entry.id);
			return concept === undefined
				? []
				: [
						{
							summary: toConceptSummary(concept, signalFor(signals, concept.id), citedFor(cited, concept.id).state),
							stale_after: DateTime.formatIso(entry.staleAfter),
							days_past: entry.daysPast,
						},
					];
		});
		const drifted = [...ctx.bundle.concepts.values()].flatMap((concept) => {
			const signal = signalFor(signals, concept.id);
			const drift = toTrustDrift(signal);
			return drift === null
				? []
				: [
						{
							summary: toConceptSummary(concept, signal, citedFor(cited, concept.id).state),
							reason: drift.reason,
							edited_by: drift.edited_by,
							edited_at: drift.edited_at,
						},
					];
		});
		const malformed = Derive.malformedStaleAfter(ctx.bundle).map((entry) => ({
			id: UntrustedText.verbatim(entry.id),
			stale_after: UntrustedText.verbatim(entry.raw),
		}));
		return {
			ok: true as const,
			bundle: ctx.name,
			...answeredRoots(ctx, ctx.bundleRoot),
			as_of: DateTime.formatIso(now),
			items,
			malformed,
			drifted,
		};
	});
