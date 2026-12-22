import { CliFormat, Doc } from "@effected/cli-kit";
import { CurrentDistribution } from "@effected/kit";
import { MoveEnvelope, Now, jsonError, moveEnvelope, provideConfig, runMove } from "@okfit/engine";
import { ProfileKeys } from "@okfit/profiles";
import { Console, Effect, Option, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { bundleFlag, configFlag, noLocalFlag, verboseFlag } from "../internal/bundle-flag.js";
import { destinationStays, holdingBundle, printSources, resolveSet } from "../internal/bundle-set.js";
import { Format, withFormat } from "../internal/format.js";
import { rootFlag } from "../internal/root.js";
import { dataRoot } from "../render/human.js";
import { humanMoveDoc } from "../render/move.js";
import { oneLine } from "../render/text.js";
import { CLI_VERSION } from "../version.js";

const fromArg = Argument.String("from").pipe(Argument.withDescription("the concept to move: an id or a path"));

const toArg = Argument.String("to").pipe(
	Argument.withDescription("where to move it: an id or a path inside the bundle; .md is added when missing"),
);

const dryRunFlag = Flag.Boolean("dry-run").pipe(
	Flag.withDefault(false),
	Flag.withDescription("print the plan; write nothing"),
);

/**
 * `okfit mv <from> <to> [--root <dir>] [--config <file>] [--dry-run] [--format human|json]`.
 *
 * @public
 */
export const mvCommand = Command.make(
	"mv",
	{
		from: fromArg,
		to: toArg,
		root: rootFlag,
		config: configFlag,
		bundle: bundleFlag,
		noLocal: noLocalFlag,
		verbose: verboseFlag,
		dryRun: dryRunFlag,
	},
	withFormat((input) =>
		Effect.gen(function* () {
			const cwd = process.cwd();
			const discoveryCwd = Option.getOrElse(input.root, () => cwd);
			const distribution = yield* CurrentDistribution;

			const body = Effect.gen(function* () {
				const project = yield* resolveSet({
					root: input.root,
					config: input.config,
					bundle: input.bundle,
					noLocal: input.noLocal,
					cwd,
				});
				if (input.verbose) yield* printSources(project.set);
				// The concept moves within the bundle that holds it, which the engine refuses when it is read-only. A bundle that
				// cannot be read does not stop the move: the plan reports it as left.
				const entry = yield* holdingBundle(project, [input.from], cwd, { tolerant: true });
				yield* destinationStays(project, entry, input.to, cwd);
				const now = yield* Now;
				const result = yield* runMove({
					from: input.from,
					to: input.to,
					cwd,
					bundleRoot: entry.root,
					config: entry.config,
					now,
					dryRun: input.dryRun,
					entry,
					set: project.set,
				});
				const { plan } = result;
				const from = plan.from.slice(0, -3);
				const to = plan.to.slice(0, -3);
				if (input.format === "json") {
					const envelope = moveEnvelope({
						okfitVersion: CLI_VERSION,
						from: plan.from,
						to: plan.to,
						path: `${dataRoot(cwd, result.bundleRoot)}/${plan.to}`,
						dryRun: result.dryRun,
						edits: plan.edits.map(({ path: editPath, count }) => ({ path: editPath, count })),
						drifts: plan.drifts,
						others: plan.others,
						left: plan.left,
						// exactOptionalPropertyTypes: omit the key rather than set it to undefined.
						...(Option.isSome(distribution) ? { distribution: distribution.value } : {}),
					});
					yield* CliFormat.printJson(Schema.encodeSync(MoveEnvelope)(envelope), { indent: 0 });
				} else {
					const { edits, drifts, others, left } = plan;
					yield* Doc.print(humanMoveDoc({ from, to, edits, drifts, others, left, dryRun: result.dryRun }));
				}
				if (plan.notMounted.length > 0) {
					yield* Console.error(
						`note: not mounted here, so any reference to the moved concept in them was not checked: ${plan.notMounted.map(oneLine).join(", ")}`,
					);
				}
			}).pipe(provideConfig({ explicitConfigPath: input.config, discoveryCwd }));

			// K-22: under --format json an infrastructure failure ALSO gets a stdout envelope.
			if (input.format === "json") {
				return yield* body.pipe(
					Effect.tapError((error) =>
						CliFormat.printJson(jsonError(error, CLI_VERSION, Option.getOrUndefined(distribution)), { indent: 0 }),
					),
				);
			}
			return yield* body;
		}),
	),
).pipe(
	Command.withGlobalFlags([Format]),
	Command.withDescription(
		"Move a concept to a new path and rewrite every reference to it across the bundle and in the other writable bundles of the project (body links, " +
			`path fields including superseded_by, ${ProfileKeys.supersedes}, Publication ${ProfileKeys.renders}, and links in Markdown files that are not concepts). ` +
			"A rewritten concept that a human had verified drifts and needs re-verifying (okfit verify); run okfit sync afterwards to regenerate index.md and the generated stamps.",
	),
);
