import { CliInteractive } from "@effected/cli-kit";
import { CliUi } from "@effected/cli-kit/ui";
import { CurrentDistribution } from "@effected/kit";
import type { LoadedConcept } from "@okfit/core";
import { Bundle, Timestamp } from "@okfit/core";
import type { CitedSignal, ConceptFilter, ConceptSummary, Distribution, SetConceptMember } from "@okfit/engine";
import {
	ConceptQuery,
	Now,
	QueryConceptNotFoundError,
	QueryGetEnvelope,
	QueryListEnvelope,
	QueryNeighborsEnvelope,
	QuerySelectionError,
	Targets,
	citedFor,
	citedSignals,
	jsonError,
	provideConfig,
	queryGetEnvelope,
	queryListEnvelope,
	queryNeighborsEnvelope,
	runSetGraph,
	signalFor,
	toConceptSummary,
	toTrustDrift,
} from "@okfit/engine";
import { Trust } from "@okfit/profiles";
import type { DateTime } from "effect";
import { Console, Effect, Option, Path, Result, Schema } from "effect";
import { Argument, CliError, Command, Flag } from "effect/cli";
import { bundleFlag, configFlag, noLocalFlag } from "../internal/bundle-flag.js";
import type { ProjectSet } from "../internal/bundle-set.js";
import {
	actingBundles,
	bundleHeading,
	exitForNamedInvalid,
	holdingBundle,
	jsonBundles,
	loadedByName,
	printUnavailable,
	printUnreadable,
	readableBundles,
	resolveSet,
	setLevel,
	unavailableLines,
} from "../internal/bundle-set.js";
import { Format, withFormat } from "../internal/format.js";
import { printJson } from "../internal/printJson.js";
import { rootFlag } from "../internal/root.js";
import { displayRoot } from "../render/human.js";
import { humanQueryGet, humanQueryList, humanQueryNeighbors, queryListSummary } from "../render/query.js";
import { CLI_VERSION } from "../version.js";
import type { BrowserData, BrowserDetail, BrowserNeighbor } from "./query-browser-state.js";
import { bodyOf, rowKey } from "./query-browser-state.js";

const idArg = Argument.String("target").pipe(
	Argument.withDescription("concept: an id (leading / and trailing .md tolerated) or a path to its file"),
);

const targetsArg = Argument.String("targets").pipe(
	Argument.variadic({ min: 1 }),
	Argument.withDescription("one or more concepts: ids or paths to concept files"),
);

const typeFlag = Flag.String("type").pipe(
	Flag.atLeast(0),
	Flag.withDescription("only concepts of this type (repeatable; any match)"),
);

const tagFlag = Flag.String("tag").pipe(
	Flag.atLeast(0),
	Flag.withDescription("only concepts carrying this tag (repeatable; all must match)"),
);

const statusFlag = Flag.Literals("status", ["draft", "stable", "deprecated", "unknown"] as const).pipe(
	Flag.atLeast(0),
	Flag.withDescription("only concepts with this status (repeatable; any match)"),
);

const verifiedFlag = Flag.Boolean("verified").pipe(
	Flag.withDefault(false),
	Flag.withDescription("only concepts whose latest human verification is current"),
);

const unverifiedFlag = Flag.Boolean("unverified").pipe(
	Flag.withDefault(false),
	Flag.withDescription("only concepts with no current verification (tier unverified)"),
);

const driftedFlag = Flag.Boolean("drifted").pipe(
	Flag.withDefault(false),
	Flag.withDescription("only concepts whose human verification no longer matches their content"),
);

const codeChangedFlag = Flag.Boolean("code-changed").pipe(
	Flag.withDefault(false),
	Flag.withDescription("only concepts that cite a file that changed since a human verified them"),
);

const staleFlag = Flag.Boolean("stale").pipe(
	Flag.withDefault(false),
	Flag.withDescription("only concepts whose stale_after has passed"),
);

const currentFlag = Flag.Boolean("current").pipe(
	Flag.withDefault(false),
	Flag.withDescription(
		"only draft and stable concepts; deprecated and unknown-status concepts are dropped, so a replacement is listed only if it passes the other filters",
	),
);

/** The bundle flags every query subcommand takes beside `--root` and `--config`. */
interface QueryInput {
	readonly root: Option.Option<string>;
	readonly config: Option.Option<string>;
	readonly bundle: Option.Option<string>;
	readonly noLocal: boolean;
	readonly format: "auto" | "json";
}

/**
 * Shared skeleton: resolve the config and the bundle set, run `use`, and, under `--format json`, apply the K-22
 * stdout error envelope. `precheck` runs first, before any config discovery, so an invalid flag combination fails fast.
 */
const run = <A, E, R>(
	input: QueryInput,
	use: (ctx: {
		readonly project: ProjectSet;
		readonly now: DateTime.Utc;
		readonly cwd: string;
		readonly path: Path.Path;
		readonly distribution: Option.Option<Distribution>;
	}) => Effect.Effect<A, E, R>,
	precheck?: Effect.Effect<void, QuerySelectionError>,
) =>
	Effect.gen(function* () {
		const cwd = process.cwd();
		const discoveryCwd = Option.getOrElse(input.root, () => cwd);
		const path = yield* Path.Path;
		const distribution = yield* CurrentDistribution;

		const body = Effect.gen(function* () {
			if (precheck !== undefined) yield* precheck;
			const project = yield* resolveSet({
				root: input.root,
				config: input.config,
				bundle: input.bundle,
				noLocal: input.noLocal,
				cwd,
			});
			const now = yield* Now;
			yield* use({ project, now, cwd, path, distribution });
		}).pipe(provideConfig({ explicitConfigPath: input.config, discoveryCwd }));

		// K-22: under --format json, an infrastructure failure ALSO gets a stdout envelope.
		if (input.format === "json") {
			return yield* body.pipe(
				Effect.tapError((error) => printJson(jsonError(error, CLI_VERSION, Option.getOrUndefined(distribution)))),
			);
		}
		return yield* body;
	});

/** The present bundles of the run, each loaded, with its trust signals: what `listInSet` takes. */
const membersOf = (project: ProjectSet, now: DateTime.Utc) =>
	Effect.gen(function* () {
		const loaded = yield* loadedByName(project);
		const members: Array<SetConceptMember> = [];
		for (const entry of project.selected) {
			const bundle = loaded.get(entry.name);
			if (entry.state !== "present" || bundle === undefined) continue;
			const signals = yield* Trust.signals(bundle, entry.config, now);
			members.push({
				name: entry.name,
				bundle,
				config: entry.config,
				signals,
				cited: yield* citedSignals(entry, bundle, signals),
			});
		}
		return { members, loaded };
	});

const distributionOf = (distribution: Option.Option<Distribution>) =>
	Option.isSome(distribution) ? { distribution: distribution.value } : {};

/**
 * `okfit query list [--root <dir>] [--type <T>]... [--tag <t>]... [--status <s>]...
 * [--verified|--unverified] [--drifted] [--code-changed] [--stale] [--config <file>] [--format human|json]`.
 *
 * @internal
 */
export const queryListCommand = Command.make(
	"list",
	{
		root: rootFlag,
		config: configFlag,
		bundle: bundleFlag,
		noLocal: noLocalFlag,
		type: typeFlag,
		tag: tagFlag,
		status: statusFlag,
		verified: verifiedFlag,
		unverified: unverifiedFlag,
		drifted: driftedFlag,
		codeChanged: codeChangedFlag,
		stale: staleFlag,
		current: currentFlag,
	},
	withFormat((input) => {
		const filter: ConceptFilter = {
			...(input.type.length > 0 ? { types: input.type } : {}),
			...(input.tag.length > 0 ? { tags: input.tag } : {}),
			...(input.status.length > 0 ? { statuses: input.status } : {}),
			...(input.verified ? { verified: "current" as const } : {}),
			...(input.unverified ? { verified: "unverified" as const } : {}),
			...(input.drifted ? { drifted: true } : {}),
			...(input.codeChanged ? { codeChanged: true } : {}),
			...(input.stale ? { stale: true } : {}),
			...(input.current ? { current: true } : {}),
		};
		return run(
			input,
			({ project, now, cwd, path, distribution }) =>
				Effect.gen(function* () {
					const { set, selected } = project;
					const { members, loaded } = yield* membersOf(project, now);
					const found = yield* ConceptQuery.listInSet(members, filter);
					yield* exitForNamedInvalid(project, { printFindings: input.format === "json" });
					// A listing: the set's own findings are shown and leave the exit code alone.
					const setFindings = setLevel(project, cwd);
					const byName = new Map(members.map((member) => [member.name, member]));
					const items = found.map(({ bundle, concept }) => {
						const member = byName.get(bundle);
						return toConceptSummary(
							concept,
							signalFor(member?.signals ?? new Map(), concept.id),
							citedFor(member?.cited, concept.id).state,
							bundle,
						);
					});
					if (input.format === "json") {
						const envelope = queryListEnvelope({
							okfitVersion: CLI_VERSION,
							total: items.length,
							items,
							bundles: jsonBundles(path, set, selected, loaded),
							configSources: set.sources,
							...distributionOf(distribution),
						});
						yield* printJson(Schema.encodeSync(QueryListEnvelope)({ ...envelope, ...setFindings.json }));
						return;
					}
					for (const text of setFindings.lines) yield* Console.log(text);
					if (setFindings.noBundles !== undefined) yield* Console.log(setFindings.noBundles);
					const grouped = selected.length > 1;
					for (const entry of selected) {
						if (entry.state !== "present") {
							for (const text of unavailableLines(set, entry)) yield* Console.log(text);
							continue;
						}
						if (grouped) yield* Console.log(bundleHeading(set, entry));
						for (const line of humanQueryList(items.filter((item) => item.bundle === entry.name))) {
							yield* Console.log(line);
						}
					}
					const [only] = selected;
					yield* Console.error(
						grouped || only === undefined
							? `${items.length} ${items.length === 1 ? "concept" : "concepts"} in ${members.length} bundles`
							: queryListSummary(items.length, displayRoot(cwd, only.root)),
					);
				}),
			input.verified && input.unverified
				? Effect.fail(new QuerySelectionError({ reason: "verified-conflict" }))
				: undefined,
		);
	}),
).pipe(
	Command.withGlobalFlags([Format]),
	Command.withDescription("List concepts, sorted by id, optionally filtered by type, tag, status, or trust signal."),
);

/**
 * `okfit query get <targets...> [--root <dir>] [--config <file>] [--format human|json]`.
 *
 * @internal
 */
export const queryGetCommand = Command.make(
	"get",
	{ targets: targetsArg, root: rootFlag, config: configFlag, bundle: bundleFlag, noLocal: noLocalFlag },
	withFormat((input) =>
		run(input, ({ project, now, cwd, distribution }) =>
			Effect.gen(function* () {
				const entry = yield* holdingBundle(project, input.targets, cwd);
				const bundle = yield* Bundle.load({ root: entry.root });
				const signals = yield* Trust.signals(bundle, entry.config, now);
				const resolved = yield* Targets.resolve(input.targets, bundle, cwd);
				const found = [];
				for (const target of resolved) found.push(yield* ConceptQuery.get(bundle, target.id as string));
				const cited = yield* citedSignals(
					entry,
					bundle,
					signals,
					found.map(({ concept }) => concept.id),
				);
				const views = found.map(({ concept, links, replacement }) => {
					const signal = signalFor(signals, concept.id);
					const { state, changed } = citedFor(cited, concept.id);
					return {
						concept,
						links,
						replacement,
						signal,
						changed,
						summary: toConceptSummary(concept, signal, state, entry.name),
					};
				});
				if (input.format === "json") {
					const bundles = jsonBundles(yield* Path.Path, project.set, [entry], new Map([[entry.name, bundle]]));
					const encoded = views.map(({ concept, links, replacement, signal, changed, summary }) =>
						Schema.encodeSync(QueryGetEnvelope)(
							queryGetEnvelope({
								okfitVersion: CLI_VERSION,
								concept: summary,
								drift: toTrustDrift(signal),
								citedChanged: changed,
								replacement,
								frontmatter: concept.frontmatter.raw,
								links,
								bundles,
								configSources: project.set.sources,
								...distributionOf(distribution),
							}),
						),
					);
					yield* printJson(encoded.length === 1 ? encoded[0] : encoded);
				} else {
					let first = true;
					for (const { concept, links, replacement, signal, changed, summary } of views) {
						if (!first) yield* Console.log("");
						first = false;
						for (const line of humanQueryGet({
							summary,
							drift: toTrustDrift(signal),
							changed,
							verified: concept.frontmatter.verified ?? [],
							links,
							replacement,
						})) {
							yield* Console.log(line);
						}
					}
				}
			}),
		),
	),
).pipe(
	Command.withGlobalFlags([Format]),
	Command.withDescription("Show one or more concepts: their fields, verified entries, and outgoing links."),
);

/**
 * `okfit query neighbors <target> [--root <dir>] [--config <file>] [--format human|json]`.
 *
 * @internal
 */
export const queryNeighborsCommand = Command.make(
	"neighbors",
	{ id: idArg, root: rootFlag, config: configFlag, bundle: bundleFlag, noLocal: noLocalFlag },
	withFormat((input) =>
		run(input, ({ project, now, cwd, distribution }) =>
			Effect.gen(function* () {
				const { set } = project;
				const entry = yield* holdingBundle(project, [input.id], cwd);
				// Every present bundle is in the graph, so a concept in another bundle that points here is an incoming edge.
				const graph = yield* runSetGraph({ set, bundles: set.bundles });
				const failed = graph.unread.find((one) => one.entry === entry);
				if (failed !== undefined) return yield* failed.error;
				const home = graph.present.get(entry.name);
				if (home === undefined) return yield* new QueryConceptNotFoundError({ id: input.id, reason: "not-a-concept" });
				const [target] = yield* Targets.resolve([input.id], home, cwd);
				const result = yield* ConceptQuery.neighborsInSet(graph, {
					bundle: entry.name,
					id: (target as { id: string }).id,
				});
				// Both signals per bundle, computed once for the bundles a neighbour sits in, and the files of the neighbours alone.
				type Signals = Pick<SetConceptMember, "signals"> & { readonly cited: ReadonlyMap<string, CitedSignal> };
				const known = new Map<string, Signals>();
				const signalsIn = (name: string) =>
					Effect.gen(function* () {
						const cached = known.get(name);
						if (cached !== undefined) return cached;
						const bundle = graph.present.get(name);
						const member = set.bundles.find((candidate) => candidate.name === name);
						if (bundle === undefined || member === undefined)
							return { signals: new Map(), cited: new Map() } satisfies Signals;
						const signals = yield* Trust.signals(bundle, member.config, now);
						const ids = [...result.outgoing, ...result.incoming].flatMap((n) => (n.bundle === name ? [n.id] : []));
						const computed: Signals = { signals, cited: yield* citedSignals(member, bundle, signals, ids) };
						known.set(name, computed);
						return computed;
					});
				const project_ = (neighbors: typeof result.outgoing) =>
					Effect.forEach(neighbors, (n) =>
						Effect.gen(function* () {
							const concept = n.concept;
							if (concept === null) return { id: n.id, kind: n.kind, summary: null, bundle: n.bundle };
							const { signals, cited } = yield* signalsIn(n.bundle);
							const summary = toConceptSummary(
								concept,
								signalFor(signals, concept.id),
								citedFor(cited, concept.id).state,
								n.bundle,
							);
							return { id: n.id, kind: n.kind, summary, bundle: n.bundle };
						}),
					);
				const outgoing = yield* project_(result.outgoing);
				const incoming = yield* project_(result.incoming);
				if (input.format === "json") {
					const envelope = queryNeighborsEnvelope({
						okfitVersion: CLI_VERSION,
						id: result.ref.id,
						bundle: entry.name,
						outgoing,
						incoming,
						bundles: jsonBundles(yield* Path.Path, set, [entry], graph.present),
						configSources: set.sources,
						...distributionOf(distribution),
					});
					yield* printJson(Schema.encodeSync(QueryNeighborsEnvelope)(envelope));
				} else {
					for (const line of humanQueryNeighbors({ outgoing, incoming, bundle: entry.name })) yield* Console.log(line);
				}
			}),
		),
	),
).pipe(
	Command.withGlobalFlags([Format]),
	Command.withDescription("Show the concepts a concept links to and the ones that link to it."),
);

const browseNeedsTerminal = () => new QuerySelectionError({ reason: "browse-needs-terminal" });

/** Mounts the browser over `data`; a session that cannot mount a screen is the usage error. */
const mountBrowser = (data: BrowserData) =>
	CliUi.prompt(
		CliUi.lazy(() => import("./query-browser.js").then((module) => ({ default: module.browserScreen(data) }))),
	).pipe(Effect.catchTag("NotInteractive", () => Effect.fail(browseNeedsTerminal())));

/**
 * The interactive browser's handler. Decides before touching the bundle: a run
 * that cannot mount a screen is a plain usage error (64). The rows, every
 * concept's body and every concept's neighbours are read before the screen
 * mounts, so no Effect runs while a frame is drawn. The screen resolves on Esc
 * or `q` (exit 0); Ctrl-C keeps the kit's 130.
 *
 * With one bundle to act on it is the browser it always was. With several (read-only ones included, since it only
 * reads) the rows are grouped under a heading per bundle, a row is keyed by its bundle and its id, and a neighbour in
 * another bundle is read from the set graph and shown as `<bundle>: <id>`.
 */
const browse = (input: Omit<QueryInput, "format">) =>
	Effect.gen(function* () {
		if (!(yield* CliInteractive)) return yield* browseNeedsTerminal();
		yield* run({ ...input, format: "auto" }, ({ project, now, cwd }) =>
			Effect.gen(function* () {
				const acting = yield* actingBundles(project, cwd);
				const [entry, ...others] = acting;
				if (entry !== undefined && others.length === 0) {
					const bundle = yield* Bundle.load({ root: entry.root });
					const { config } = entry;
					const signals = yield* Trust.signals(bundle, config, now);
					const cited = yield* citedSignals(entry, bundle, signals);
					const root = displayRoot(cwd, entry.root);
					const concepts = yield* ConceptQuery.list(bundle, config, {}, signals);
					if (concepts.length === 0) {
						yield* Console.log(`no concepts in ${root}`);
						return;
					}
					const rows = concepts.map((c) => toConceptSummary(c, signalFor(signals, c.id), citedFor(cited, c.id).state));
					const titles = new Map(rows.map((row) => [row.id, row.title]));
					const toNeighbor = (n: { readonly id: string; readonly kind: string }): BrowserNeighbor => ({
						id: n.id,
						kind: n.kind,
						title: titles.get(n.id) ?? null,
					});
					const details = new Map<string, BrowserDetail>();
					for (const [index, concept] of concepts.entries()) {
						const { outgoing, incoming } = yield* ConceptQuery.neighbors(bundle, concept.id);
						details.set(concept.id, {
							summary: rows[index] as (typeof rows)[number],
							body: bodyOf(concept.document.source),
							verified: (concept.frontmatter.verified ?? []).map((entry) => ({
								by: entry.by,
								at: Schema.encodeSync(Timestamp)(entry.at),
							})),
							outgoing: outgoing.map(toNeighbor),
							incoming: incoming.map(toNeighbor),
						});
					}
					yield* mountBrowser({ rows, details });
					return;
				}

				// Several bundles: a bundle that is not mounted or invalid is a line on stdout, as for every command that lists.
				yield* printUnavailable(project.set, project.selected);
				// The set loads all or none, so one unreadable bundle would stop the browser. When the set does not load, the
				// bundles that do are browsed and each one that does not is a note on stderr, before the screen opens; when
				// none loads (or the failure is not a bundle's), the failure is the one it always was.
				const whole = yield* Effect.result(runSetGraph({ set: project.set, bundles: acting }));
				const graph = Result.isSuccess(whole)
					? whole.success
					: yield* Effect.gen(function* () {
							const readable = yield* readableBundles(project.set, acting);
							if (readable.unreadable.length === 0 || readable.acting.length === 0) return yield* whole.failure;
							yield* printUnreadable(readable.unreadable);
							return yield* runSetGraph({ set: readable.set, bundles: readable.acting });
						});
				yield* printUnreadable(graph.unread.map((one) => one.entry));
				const rows: Array<ConceptSummary> = [];
				const members: Array<{
					readonly name: string;
					readonly bundle: (typeof graph.loaded)[number]["bundle"];
					readonly concepts: ReadonlyArray<LoadedConcept>;
					readonly summaries: ReadonlyArray<ConceptSummary>;
				}> = [];
				for (const { entry: member, bundle } of graph.loaded) {
					const signals = yield* Trust.signals(bundle, member.config, now);
					const cited = yield* citedSignals(member, bundle, signals);
					const concepts = yield* ConceptQuery.list(bundle, member.config, {}, signals);
					const summaries = concepts.map((c) =>
						toConceptSummary(c, signalFor(signals, c.id), citedFor(cited, c.id).state, member.name),
					);
					rows.push(...summaries);
					members.push({ name: member.name, bundle, concepts, summaries });
				}
				if (rows.length === 0) {
					yield* Console.log(`no concepts in ${acting.map((e) => displayRoot(cwd, e.root)).join(", ")}`);
					return;
				}
				const titles = new Map(rows.map((row) => [rowKey(row), row.title]));
				const toNeighbor = (n: {
					readonly id: string;
					readonly kind: string;
					readonly bundle: string;
				}): BrowserNeighbor => ({
					id: n.id,
					kind: n.kind,
					title: titles.get(rowKey(n)) ?? null,
					bundle: n.bundle,
				});
				const details = new Map<string, BrowserDetail>();
				for (const member of members) {
					for (const [index, concept] of member.concepts.entries()) {
						const { outgoing, incoming } = yield* ConceptQuery.neighborsInSet(graph, {
							bundle: member.name,
							id: concept.id,
						});
						const summary = member.summaries[index] as ConceptSummary;
						details.set(rowKey(summary), {
							summary,
							body: bodyOf(concept.document.source),
							verified: (concept.frontmatter.verified ?? []).map((entry) => ({
								by: entry.by,
								at: Schema.encodeSync(Timestamp)(entry.at),
							})),
							outgoing: outgoing.map(toNeighbor),
							incoming: incoming.map(toNeighbor),
						});
					}
				}
				const headings = new Map(
					graph.loaded.map(({ entry: member }) => [member.name, bundleHeading(project.set, member)]),
				);
				yield* mountBrowser({ rows, details, headings });
			}),
		);
	});

/**
 * `okfit query browse [--root <dir>] [--config <file>]`: an interactive
 * browser over the bundle (list by type, filters, detail and neighbours
 * tabs). Needs a terminal: otherwise a usage error, exit 64.
 *
 * @internal
 */
export const queryBrowseCommand = Command.make(
	"browse",
	{ root: rootFlag, config: configFlag, bundle: bundleFlag, noLocal: noLocalFlag },
	browse,
).pipe(
	Command.withDescription("Browse the bundle interactively (terminal only): concepts by type, detail, neighbours."),
);

/**
 * `okfit query`: read-only questions about the bundle, one subcommand per
 * MCP query tool (`list_concepts`, `get_concept`, `concept_neighbors`) over
 * the same `@okfit/engine` `ConceptQuery`, plus `browse`. Bare `okfit query`
 * opens the browser on a terminal; otherwise it prints help and exits 0.
 *
 * @internal
 */
export const queryCommand = Command.make(
	"query",
	{ root: rootFlag, config: configFlag, bundle: bundleFlag, noLocal: noLocalFlag },
	(input) =>
		Effect.gen(function* () {
			if (yield* CliInteractive) return yield* browse(input);
			return yield* new CliError.ShowHelp({ commandPath: ["okfit", "query"], errors: [] });
		}),
).pipe(
	Command.withDescription("Read-only queries over the bundle: list, get, neighbors, browse."),
	Command.withSubcommands([queryListCommand, queryGetCommand, queryNeighborsCommand, queryBrowseCommand]),
);
