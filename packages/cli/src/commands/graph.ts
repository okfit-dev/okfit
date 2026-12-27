import { CliFormat } from "@effected/cli-kit";
import { CurrentDistribution } from "@effected/kit";
import { OkfVersion } from "@okfit/core";
import { GraphEnvelope, graphSetEnvelope, jsonError, provideConfig, runSetGraph } from "@okfit/engine";
import { Console, Effect, Graph as EffectGraph, Option, Path, Schema } from "effect";
import { Command } from "effect/cli";
import { bundleFlag, configFlag, noLocalFlag, verboseFlag } from "../internal/bundle-flag.js";
import {
	bundleHeading,
	exitForNamedInvalid,
	jsonBundles,
	printSources,
	printUnreadable,
	resolveSet,
	setLevel,
	unavailableLines,
} from "../internal/bundle-set.js";
import { printJson } from "../internal/printJson.js";
import { rootFlag } from "../internal/root.js";
import { CLI_VERSION } from "../version.js";

/**
 * What a set that holds no bundle prints: the renderer's own empty graph with the `no bundles` note inside it as a
 * comment, so the output is still a graph a renderer accepts.
 */
const emptyGraphText = (format: "dot" | "mermaid", note: string): string => {
	const empty = EffectGraph.directed<never, never>(() => {});
	if (format === "dot") {
		const lines = EffectGraph.toGraphViz(empty).split("\n");
		return [...lines.slice(0, -1), `  // ${note}`, ...lines.slice(-1)].join("\n");
	}
	return [EffectGraph.toMermaid(empty), `  %% ${note}`].join("\n");
};

/** Default `mermaid`, unlike every other command's `--format` (which defaults `human`). */
const formatFlag = CliFormat.flag<"json", Record<never, never>, "mermaid" | "dot">(["json"], {
	custom: ["mermaid", "dot"],
	default: "mermaid",
	description: "output format: mermaid (default), dot, or json",
});

/**
 * `okfit graph [--root <dir>] [--config <file>] [--format mermaid|dot|json]`.
 *
 * Same handler skeleton as `commands/validate.ts`/`commands/context.ts` —
 * stat `--config` (K-1) via `provideConfig`, resolve the project and
 * bundle roots through `resolveProjectConfig` — then it diverges:
 * `@okfit/engine`'s `runGraph` (`Bundle.load` then `Graph.fromBundle`),
 * render, and always exit `0`. `mermaid`/`dot` print the graph's own
 * `toMermaid()`/`toGraphViz()` text raw to stdout — nothing else on
 * stdout, no summary line — since either is meant to be piped straight
 * into a renderer. Only `--format json` failures get the K-22 `jsonError`
 * envelope; a `mermaid`/`dot` failure renders the usual way through
 * `bin.ts`'s `CliRuntime.reportFailures` and carries no stdout envelope.
 *
 * @internal
 */
export const graphCommand = Command.make(
	"graph",
	{
		root: rootFlag,
		config: configFlag,
		bundle: bundleFlag,
		noLocal: noLocalFlag,
		verbose: verboseFlag,
		format: formatFlag,
	},
	(input) =>
		Effect.gen(function* () {
			const cwd = process.cwd();
			const discoveryCwd = Option.getOrElse(input.root, () => cwd);
			const distribution = yield* CurrentDistribution;

			const body = Effect.gen(function* () {
				const path = yield* Path.Path;
				const project = yield* resolveSet({
					root: input.root,
					config: input.config,
					bundle: input.bundle,
					noLocal: input.noLocal,
					cwd,
				});
				const { set, selected } = project;
				if (input.verbose) yield* printSources(set);
				yield* exitForNamedInvalid(project, { printFindings: input.format === "json" });

				// A listing: the set's own findings are shown and leave the exit code alone.
				const setFindings = setLevel(project, cwd);
				const result = yield* runSetGraph({ set, bundles: selected, ...(project.named ? { asked: selected } : {}) });
				yield* printUnreadable(result.unread.map(({ entry }) => entry));
				const loaded = new Map(result.loaded.map(({ entry, bundle }) => [entry.name, bundle]));

				if (input.format === "json") {
					// One bundle in the run: its root, profile and OKF version, as for a single-bundle project.
					const [sole] = selected.length === 1 ? selected : [];
					const soleLoaded = sole === undefined ? undefined : loaded.get(sole.name);
					const envelope = graphSetEnvelope({
						okfitVersion: CLI_VERSION,
						producer: "okfit",
						okfVersion: soleLoaded === undefined ? null : Option.getOrNull(OkfVersion.declared(soleLoaded)),
						root: sole === undefined ? set.projectRoot : sole.root,
						profile:
							sole === undefined || soleLoaded === undefined
								? null
								: Option.match(sole.profile, { onNone: () => null, onSome: (p) => p.name }),
						graph: result.graph,
						bundles: jsonBundles(path, set, selected, loaded),
						configSources: set.sources,
						// exactOptionalPropertyTypes: omit the key rather than set it to undefined.
						...(Option.isSome(distribution) ? { distribution: distribution.value } : {}),
					});
					yield* printJson(Schema.encodeSync(GraphEnvelope)({ ...envelope, ...setFindings.json }));
					return;
				}

				// The graph text is meant to be piped into a renderer: with several bundles each is introduced by a comment
				// line, and the edges that cross bundles follow in a section of their own, also as comments.
				const comment = input.format === "dot" ? "//" : "%%";
				for (const text of setFindings.lines) yield* Console.log(`${comment} ${text}`);
				if (setFindings.noBundles !== undefined) {
					yield* Console.log(emptyGraphText(input.format === "dot" ? "dot" : "mermaid", setFindings.noBundles));
				}
				const grouped = selected.length > 1;
				for (const entry of selected) {
					if (entry.state !== "present") {
						for (const text of unavailableLines(set, entry)) yield* Console.log(`${comment} ${text}`);
						continue;
					}
					const graph = result.graph.graphs.get(entry.name);
					if (graph === undefined) continue;
					if (grouped) yield* Console.log(`${comment} ${bundleHeading(set, entry)}`);
					yield* Console.log(input.format === "dot" ? graph.toGraphViz() : graph.toMermaid());
				}
				if (result.graph.cross.length > 0) {
					yield* Console.log(`${comment} cross-bundle edges`);
					for (const edge of result.graph.cross) {
						yield* Console.log(
							`${comment} ${edge.from.bundle}:${edge.from.id} -> ${edge.to.bundle}:${edge.to.id} (${edge.via})`,
						);
					}
				}
			}).pipe(provideConfig({ explicitConfigPath: input.config, discoveryCwd }));

			// K-22: under --format json, an infrastructure failure ALSO gets a stdout
			// envelope; mermaid/dot failures do not — they render the usual way only.
			if (input.format === "json") {
				return yield* body.pipe(
					Effect.tapError((error) => printJson(jsonError(error, CLI_VERSION, Option.getOrUndefined(distribution)))),
				);
			}
			return yield* body;
		}),
).pipe(
	Command.withDescription(
		"Render the bundle's link graph: frontmatter path fields and body links, as Mermaid, DOT, or JSON.",
	),
);
