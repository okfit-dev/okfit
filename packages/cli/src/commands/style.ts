import { CliExit } from "@effected/cli-kit";
import { CurrentDistribution } from "@effected/kit";
import { StyleBook } from "@okfit/core";
import { StyleEnvelope, jsonError, provideConfig, styleEnvelope, styleWordProblem } from "@okfit/engine";
import { Console, Effect, Option, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { configFlag, noLocalFlag, oneBundleFlag } from "../internal/bundle-flag.js";
import {
	describedBundle,
	exitForNamedInvalid,
	notMountedLine,
	resolveSet,
	unavailableLines,
} from "../internal/bundle-set.js";
import { Format, withFormat } from "../internal/format.js";
import { printJson } from "../internal/printJson.js";
import { rootFlag } from "../internal/root.js";
import { usageError } from "../internal/validate-usage.js";
import { humanExamples, humanStyle } from "../render/style.js";
import { CLI_VERSION } from "../version.js";

const nameArg = Argument.String("name").pipe(
	Argument.optional,
	Argument.withDescription("a rule, a group or a style: <plugin>/<name>, or its name alone"),
);

const wordFlag = Flag.String("word").pipe(
	Flag.optional,
	Flag.withDescription("the rules that prefer or replace this word or phrase, in any letter case"),
);

const graphFlag = Flag.Literals("graph", ["mermaid", "dot"] as const).pipe(
	Flag.optional,
	Flag.withDescription("print only the graph of every plugin's rules, styles, groups and words: mermaid or dot"),
);

const checkFlag = Flag.Boolean("check").pipe(
	Flag.withDefault(false),
	Flag.withDescription(
		"run the examples of the style's rules, or of a named rule, style, or group (the rules of it the style has); exit 1 when one is wrong or the style cannot be used",
	),
);

/** Why the options cannot go together; `undefined` when they can. */
const conflictOf = (input: {
	readonly name: Option.Option<string>;
	readonly word: Option.Option<string>;
	readonly graph: Option.Option<string>;
	readonly check: boolean;
	readonly format: string;
}): string | undefined => {
	const { word } = input;
	const problem = Option.isSome(word) ? styleWordProblem(word.value) : undefined;
	if (problem !== undefined) return `--word ${problem}; okfit lint checks a text`;
	const asked = [
		...(Option.isSome(input.name) ? ["a name"] : []),
		...(Option.isSome(word) ? ["--word"] : []),
		...(input.check ? ["--check"] : []),
		...(input.format === "json" ? ["--format json"] : []),
	];
	if (Option.isSome(input.graph) && asked.length > 0) return `--graph cannot be combined with ${asked[0]}`;
	if (Option.isSome(word) && (Option.isSome(input.name) || input.check)) {
		return `--word cannot be combined with ${asked.find((one) => one !== "--word")}`;
	}
	return undefined;
};

/**
 * `okfit style [name] [--word <text>] [--graph mermaid|dot] [--check] [--root <dir>] [--config <file>] [--bundle <name>]
 * [--no-local] [--format human|json]`: looks up the writing-style rules of one bundle's plugins, the bundle `okfit context`
 * describes. It reads the config and the plugins, loads no bundle and writes nothing. It exits `0`, also when no style is
 * selected, when no rule knows the word and for a named bundle that is not mounted; `1` when `--check` finds a wrong example
 * or the style cannot be used; `64` for a name that no rule, group or style has, or that several have.
 *
 * @internal
 */
export const styleCommand = Command.make(
	"style",
	{
		name: nameArg,
		root: rootFlag,
		config: configFlag,
		bundle: oneBundleFlag,
		noLocal: noLocalFlag,
		word: wordFlag,
		graph: graphFlag,
		check: checkFlag,
	},
	withFormat((input) =>
		Effect.gen(function* () {
			const cwd = process.cwd();
			const discoveryCwd = Option.getOrElse(input.root, () => cwd);
			const distribution = yield* CurrentDistribution;

			const body = Effect.gen(function* () {
				const conflict = conflictOf(input);
				if (conflict !== undefined) return yield* usageError(conflict);
				const project = yield* resolveSet({
					root: input.root,
					config: input.config,
					bundle: input.bundle,
					noLocal: input.noLocal,
					cwd,
					// No bundle is read: a project that has not made one yet still has the rules of its plugins.
					requireRoot: false,
				});
				const { set } = project;
				yield* exitForNamedInvalid(project, { printFindings: true });
				const { primary, ownless, config, composition } = describedBundle(project);
				const isOwn = Option.isSome(project.own) && primary?.name === project.own.value.name;
				// A mounted bundle that is not there has no rules to look up; the own one has those of its plugins. The one line
				// is on stderr beside a JSON envelope or a graph.
				if (project.named && !isOwn && primary?.state === "not-mounted") {
					const text = notMountedLine(set, primary);
					if (input.format !== "json" && Option.isNone(input.graph)) return yield* Console.log(text);
					yield* Console.error(text);
				}
				if (ownless && set.bundles.length > 0) {
					const names = set.bundles.map(({ name }) => name).join(", ");
					yield* Console.error(`this project has no bundle of its own; name one with --bundle: ${names}`);
				} else if (!project.named && primary?.state === "invalid") {
					for (const line of unavailableLines(set, primary)) yield* Console.error(line);
				}
				// The config of a project with no bundle of its own describes none, as `okfit context` has it.
				const described = ownless ? { config: { extensions: {} }, composition: undefined } : { config, composition };

				if (Option.isSome(input.graph)) {
					const styles = described.composition?.styles ?? StyleBook.empty;
					return yield* Console.log(input.graph.value === "dot" ? styles.toGraphViz() : styles.toMermaid());
				}
				const envelope = yield* Effect.fromResult(
					styleEnvelope(described, {
						name: Option.getOrUndefined(input.name),
						word: Option.getOrUndefined(input.word),
						check: input.check,
					}),
				);
				if (input.format === "json") yield* printJson(Schema.encodeSync(StyleEnvelope)(envelope));
				else {
					for (const line of input.check ? humanExamples(envelope) : humanStyle(envelope)) {
						yield* Console.log(line);
					}
				}
				const { examples, note, named_style } = envelope;
				if (input.check && (note !== null || named_style?.usable === false || (examples?.failures.length ?? 0) > 0)) {
					yield* CliExit.set(1);
				}
			}).pipe(Effect.scoped, provideConfig({ explicitConfigPath: input.config, discoveryCwd }));

			// K-22: under --format json, a failure ALSO gets a stdout envelope.
			if (input.format === "json") {
				return yield* body.pipe(
					Effect.tapError((error) => printJson(jsonError(error, CLI_VERSION, Option.getOrUndefined(distribution)))),
				);
			}
			return yield* body;
		}),
	),
).pipe(
	Command.withGlobalFlags([Format]),
	Command.withDescription(
		"Look up the writing-style rules of a bundle: its style, one rule, group or style, or the rules that know a word. Reads only; loads no bundle.",
	),
);
