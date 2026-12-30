import { CliExit, CliPath } from "@effected/cli-kit";
import { Git } from "@effected/git";
import type { LoadedBundle } from "@okfit/core";
import { Bundle, ConceptId } from "@okfit/core";
import type {
	BundleEntry,
	BundleLoad,
	BundleRun,
	BundleSet,
	JsonBundle,
	RenderedDiagnostic,
	ResolvedProjectConfig,
	TargetResolutionError,
} from "@okfit/engine";
import {
	Targets,
	absenceOf,
	belongsToCodeRepository,
	chooseBundle,
	collect,
	describeListed,
	describesOwnBundle,
	enclosingCheckout,
	forDiagnostics,
	loadEach,
	loadSet,
	readOnlySource,
	resolveBundleSet,
	resolveDocumentPath,
	resolveProjectConfig,
	selectBundles,
	setDiagnostics,
	setLevelFindings,
	writableOf,
} from "@okfit/engine";
import { PUBLICATION_TYPE } from "@okfit/profiles";
import type { PlatformError } from "effect";
import { Console, Effect, FileSystem, Option, Path, Result } from "effect";
import { displayRoot, line } from "../render/human.js";
import { oneLine } from "../render/text.js";
import { aboutFiles, scopeTo } from "./scope.js";
import { usageError } from "./validate-usage.js";

/**
 * What every command that reads config needs, resolved once: the merged config, the bundle set it describes and
 * the bundles `--bundle` selects.
 *
 * @internal
 */
export interface ProjectSet {
	readonly resolved: ResolvedProjectConfig;
	readonly set: BundleSet;
	/** Every bundle of the set, or the one `--bundle` names. */
	readonly selected: ReadonlyArray<BundleEntry>;
	/** `--bundle` was given. */
	readonly named: boolean;
	/** The project's own `[bundle]` bundle, when it declares one. */
	readonly own: Option.Option<BundleEntry>;
	/** The default bundle directory that is not there, relative to the project root, when that is why the set is empty. */
	readonly absent?: string;
}

/** The one bundle `--bundle` names, when it was given. */
const namedOf = (project: ProjectSet): BundleEntry | undefined => (project.named ? project.selected[0] : undefined);

/**
 * Says on stderr that the project root lies inside a checkout another config declares, when it does: that config's
 * `access` is not consulted from here, so a command that writes needs it as much as one that reads. {@link selectSet}
 * prints it for every command that resolves a set.
 *
 * @internal
 */
export const printEnclosingNote = (projectRoot: string, input: { readonly cwd: string; readonly noLocal: boolean }) =>
	Effect.gen(function* () {
		const enclosing = yield* enclosingCheckout({ projectRoot, noLocal: input.noLocal });
		if (Option.isNone(enclosing)) return;
		const { checkout, config } = enclosing.value;
		yield* Console.error(
			oneLine(
				`note: ${displayRoot(input.cwd, projectRoot)} lies inside checkout "${checkout}", declared by ${displayRoot(input.cwd, config)}; okfit treats it as its own project`,
			),
		);
	});

/** Whether there is nothing at `file`: a link that leads nowhere is something, and so is what cannot be asked about. */
const isNothing = (file: string): Effect.Effect<boolean, never, FileSystem.FileSystem> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const there = yield* Effect.orElseSucceed(fs.exists(file), () => true);
		return !there && Option.isNone(yield* Effect.option(fs.readLink(file)));
	});

/**
 * Selects from a resolved `set` what `--bundle` names, and builds the {@link ProjectSet} every command takes from there.
 *
 * @remarks
 * A project whose only bundle is its own `[bundle]` and whose root is missing keeps today's failure (the load error
 * naming the root) instead of becoming a "not mounted" note: nothing declared a set, so nothing is optional. With
 * `allowNone` a project that declares no bundle, and has nothing at the default path, is a set with no bundle instead.
 * {@link resolveSet} is this after the CLI's own resolution; a command that gets its set from the engine's folder
 * recipe calls this with what the recipe resolved.
 *
 * @internal
 */
export const selectSet = (
	resolved: ResolvedProjectConfig,
	set: BundleSet,
	input: {
		readonly bundle: Option.Option<string>;
		/** Fail as a single-bundle project always did when its only bundle's root is missing (default). `context` reads no bundle and passes `false`. */
		readonly requireRoot?: boolean;
		/** Answer an empty set, not a failure, for a repository that has and declares no bundle. `validate` over a whole project passes `true`. */
		readonly allowNone?: boolean;
		readonly cwd: string;
		readonly noLocal: boolean;
		/** Print {@link printEnclosingNote} (default). A command that already printed it, and resolves again, passes `false`. */
		readonly enclosingNote?: boolean;
	},
) =>
	Effect.gen(function* () {
		// First, so a command that fails to select or load a bundle has still said which project it acts on.
		if (input.enclosingNote !== false) yield* printEnclosingNote(resolved.projectRoot, input);
		const selected = yield* selectBundles(set, input.bundle);
		const own = set.own;
		const only = selected[0];
		if (
			input.requireRoot !== false &&
			set.bundles.length === 1 &&
			only !== undefined &&
			only.state === "not-mounted" &&
			Option.isSome(own)
		) {
			const declared =
				resolved.fileConfig.bundle !== undefined ||
				Option.exists(resolved.localConfig, (local) => local.bundle !== undefined);
			if (input.allowNone === true && !declared && Option.isNone(input.bundle) && (yield* isNothing(only.root))) {
				const absent = relativeBundlePath(set, only);
				return {
					resolved,
					set: { ...set, bundles: [], own: Option.none() },
					selected: [],
					named: false,
					own: Option.none(),
					absent,
				} satisfies ProjectSet;
			}
			yield* Bundle.load({ root: only.root });
		}
		return { resolved, set, selected, named: Option.isSome(input.bundle), own } satisfies ProjectSet;
	});

/**
 * The one path every command takes to its bundles: resolve the config (`--no-local` skips the local file), resolve the
 * bundle set it describes, and select with `--bundle` ({@link selectSet}).
 *
 * @internal
 */
export const resolveSet = (input: {
	readonly root: Option.Option<string>;
	readonly config: Option.Option<string>;
	readonly bundle: Option.Option<string>;
	readonly noLocal: boolean;
	readonly cwd: string;
	/** Fail as a single-bundle project always did when its only bundle's root is missing (default). `context` reads no bundle and passes `false`. */
	readonly requireRoot?: boolean;
	/** Passed on to {@link selectSet}: `false` when the command already printed the note. */
	readonly enclosingNote?: boolean;
}) =>
	Effect.gen(function* () {
		const resolved = yield* resolveProjectConfig({
			pathArg: input.root,
			explicitConfigPath: input.config,
			cwd: input.cwd,
			noLocal: input.noLocal,
		});
		const set = yield* resolveBundleSet(resolved).pipe(Effect.provide(Git.layer));
		return yield* selectSet(resolved, set, input);
	});

/** The path of `entry` relative to the project root, with forward slashes (`.` for the root itself). */
export const relativeBundlePath = (set: BundleSet, entry: BundleEntry): string =>
	Option.getOrElse(CliPath.relative(set.projectRoot, entry.root), () => entry.root);

/**
 * `bundle <name> (<path>)`: the heading of a bundle's group in text output, on one line. The name and the path come
 * from config that may belong to another repository, so the whole heading passes through `oneLine`, as every other
 * bundle name printed from this module does; an ordinary heading is unchanged.
 */
export const bundleHeading = (set: BundleSet, entry: BundleEntry): string =>
	oneLine(`bundle ${entry.name} (${relativeBundlePath(set, entry)})`);

/** The one line a bundle that is not mounted gets in text output. */
export const notMountedLine = (set: BundleSet, entry: BundleEntry): string =>
	`${bundleHeading(set, entry)}: ${notMountedWords(absenceOf(entry))}`;

/** `not mounted`, with why when it is known. */
export const notMountedWords = (reason: string | undefined): string =>
	reason === undefined ? "not mounted" : `not mounted: ${oneLine(reason)}`;

/**
 * What a bundle that cannot be read prints in text output, one string per line: `not mounted`, or `invalid` followed by
 * its findings, as `validate` prints them. Nothing about the bundle is read.
 */
export const unavailableLines = (set: BundleSet, entry: BundleEntry): ReadonlyArray<string> =>
	entry.state === "invalid"
		? [
				`${bundleHeading(set, entry)}: invalid`,
				...collect([], entry.issues, [], [], entry.name).map((finding) => line(finding)),
			]
		: [entry.state === "present" ? `${bundleHeading(set, entry)}: could not be read` : notMountedLine(set, entry)];

/**
 * What a set that holds no bundle at all says, as one line. Pure: the caller hands it the config path as it is to be
 * shown and what the config says about discovery.
 *
 * @remarks
 * The cause is named, never guessed: no discovery pattern at all, patterns that match nothing, or checkouts that hold
 * none, or no bundle at the default path of a project that declares nothing. A set whose every bundle is merely not mounted is not this case (each has its own `not mounted` line).
 */
export const describeNoBundles = (input: {
	/** The config file as it is to be shown, or `undefined` when no file was found. */
	readonly config: string | undefined;
	readonly patterns: ReadonlyArray<string>;
	/** How many checkouts the config declares. */
	readonly checkouts: number;
	/** The default bundle directory that is not there, when the project declares neither a bundle nor a set. */
	readonly absent?: string | undefined;
}): string => {
	if (input.absent !== undefined) {
		const where = input.config === undefined ? "" : "the project ";
		return `no bundles: ${input.config ?? "this project"} declares none and ${where}has no ${oneLine(input.absent)} directory`;
	}
	const reason =
		input.patterns.length > 0
			? `its discovery patterns ${input.patterns.map((pattern) => `"${pattern}"`).join(", ")} match nothing`
			: input.checkouts > 0
				? "its checkouts hold none"
				: "sets no discovery patterns";
	return `no bundles: ${input.config ?? "this project"} declares none and ${reason}`;
};

/**
 * The one line `validate`, `lint`, `stale`, `sync`, `graph`, `query list` and `context` print in text output when the
 * set holds no bundle at all (a knowledge repository that has none yet), or `undefined` when it holds any, mounted or
 * not. A command prefixes it as its own output needs (`graph` as a comment); none changes an exit code, as an absent
 * bundle never does. A command that needs one bundle quotes it in its usage error instead (`noneAvailable`).
 *
 * @internal
 */
export const noBundlesLine = (
	project: {
		readonly set: Pick<BundleSet, "bundles" | "checkouts" | "config">;
		readonly resolved: Pick<ResolvedProjectConfig, "configPath">;
		readonly named: boolean;
		readonly absent?: string;
	},
	cwd: string,
): string | undefined =>
	project.named || project.set.bundles.length > 0
		? undefined
		: describeNoBundles({
				config: project.resolved.configPath === undefined ? undefined : displayRoot(cwd, project.resolved.configPath),
				patterns: project.set.config.bundle_set?.discover ?? [],
				checkouts: project.set.checkouts.length,
				absent: project.absent,
			});

/**
 * The findings of the set itself (`set.issues`: a checkout whose root config does not parse or cannot be read, a
 * hostile nested checkout, a rejected discovered name, an unknown key of a config with no bundle of its own), for
 * `stale`, `sync`, `graph`, `query list` and `context`: none when `--bundle` names one bundle. `validate` and `lint`
 * print the same findings through `reportOf`; no other command prints those of the project's set. `lines` is the
 * `project (<root>)` heading and one line per finding, as `validate`'s text prints them; `json` is the envelope's
 * `diagnostics` key; `code` is what they contribute to an exit code (`sync` and `stale` count it; the listings `graph`,
 * `query list` and `context` only print).
 *
 * @internal
 */
export const setLevel = (project: ProjectSet, cwd: string) => {
	const findings = setLevelFindings(project.set, project.named);
	return {
		findings,
		lines:
			findings.length === 0
				? []
				: [`project (${displayRoot(cwd, project.set.projectRoot)})`, ...findings.map((finding) => line(finding))],
		json: setDiagnostics(findings),
		code: forDiagnostics(findings),
		/** The `no bundles: ...` line when the set holds none (see {@link noBundlesLine}); a listing prints it. */
		noBundles: noBundlesLine(project, cwd),
	};
};

/**
 * A report command that names one bundle with `--bundle` and finds it `invalid` exits with the code its findings'
 * severity gives, as `validate` and `sync` do; `printFindings` also writes each finding to stderr, for an output that
 * does not carry them itself (JSON, or `context`). A named bundle that is merely not mounted, and a run over every
 * bundle, keep exit 0: an absent bundle never changes an exit code.
 */
export const exitForNamedInvalid = (project: ProjectSet, options: { readonly printFindings: boolean }) =>
	Effect.gen(function* () {
		const named = namedOf(project);
		if (named === undefined || named.state !== "invalid") return;
		const findings = collect([], named.issues, [], [], named.name);
		if (options.printFindings) for (const finding of findings) yield* Console.error(line(finding));
		const code = forDiagnostics(findings);
		if (code > 0) yield* CliExit.set(code);
	});

/**
 * The `bundles` array of a JSON envelope for `entries`, with each bundle's concept count and OKF version from `loaded`:
 * the engine's `describeListed` per entry, the one builder the validate envelope uses too.
 */
export const jsonBundles = (
	path: Path.Path,
	set: BundleSet,
	entries: ReadonlyArray<BundleEntry>,
	loaded: ReadonlyMap<string, LoadedBundle>,
): ReadonlyArray<JsonBundle> =>
	entries.map((entry) =>
		describeListed(path, set.projectRoot, entry, entry.state === "present" ? loaded.get(entry.name) : undefined),
	);

/** `--verbose`: each loaded config file and its tier, one line each, on stderr. */
export const printSources = (set: BundleSet) =>
	Effect.forEach(set.sources, (source) => Console.error(`config ${source.tier} ${source.path}`), { discard: true });

/** One note per read-only bundle a run over every bundle skipped, on stderr. */
export const printSkipped = (skipped: ReadonlyArray<BundleEntry>) =>
	Effect.forEach(
		skipped,
		(entry) => {
			const source = readOnlySource(entry);
			const reasons = [
				...(source.checkouts !== undefined
					? [`checkouts ${source.checkouts.map((name) => `"${oneLine(name)}"`).join(", ")}`]
					: source.checkout !== undefined
						? [`checkout "${oneLine(source.checkout)}"`]
						: []),
				...(source.codeRepository === true ? ["a code repository"] : []),
				...(source.table === true ? [`[bundles.${oneLine(entry.name)}]`] : []),
				...(source.ceiling === undefined
					? []
					: [
							`${source.ceilingRoot === undefined ? "its own okfit.toml" : `the okfit.toml in ${oneLine(source.ceilingRoot)}`}${source.ceiling === "declared" ? "" : ", which could not be read"}`,
						]),
			];
			const where = reasons.length === 0 ? "" : ` (${reasons.join(" and ")})`;
			return Console.error(`note: skipped bundle "${oneLine(entry.name)}": read-only${where}`);
		},
		{ discard: true },
	);

/**
 * Splits `entries` for a command that writes: the present ones it may change and the read-only ones it skips (each
 * of which gets a note). A bundle that is not mounted is neither: the caller reports it.
 */
export const writablePresent = (entries: ReadonlyArray<BundleEntry>) => writableOf(presentOf(entries));

/**
 * The entries a front end may load, stat or read: the `present` ones. A bundle that is `invalid` or `not-mounted` may
 * lead out of its checkout, so no loader, stat or read is ever handed one; every path from entries to the disk goes
 * through here (or an explicit `state === "present"` test on one entry).
 */
export const presentOf = (entries: ReadonlyArray<BundleEntry>): ReadonlyArray<BundleEntry> =>
	entries.filter((entry) => entry.state === "present");

/**
 * The one bundle a command that describes a bundle is about, and what governs it: the one named, else the project's own
 * `[bundle]`, else the first present one (an `invalid` or `not-mounted` one may lead out of its checkout, so a fallback is
 * present). `ownless` says that the project has no bundle of its own and none was named: its config describes no bundle. An
 * invalid bundle's config was never legitimately read, so it is empty.
 *
 * @internal
 */
export const describedBundle = (project: ProjectSet) => {
	const { resolved, selected } = project;
	const primary = project.named ? selected[0] : (Option.getOrUndefined(project.own) ?? presentOf(selected)[0]);
	const invalid = primary?.state === "invalid";
	return {
		primary,
		ownless: !project.named && !describesOwnBundle(resolved),
		config: invalid ? { extensions: {} } : (primary?.config ?? resolved.config),
		composition: primary === undefined ? resolved.composition : invalid ? undefined : primary.composition,
	};
};

const usage = usageError;

/**
 * A command that needs one bundle found none: a set that holds no bundle says so and why (there is no bundle to
 * resolve the target in; the config is shown as `displayRoot` shows it from `cwd`), where a set whose bundles are all not
 * mounted keeps its own wording.
 */
const noneAvailable = (project: ProjectSet, cwd: string, purpose: string) =>
	Effect.gen(function* () {
		const none = noBundlesLine(project, cwd);
		return yield* usage(
			none === undefined ? "no bundle of this project is mounted" : `there is no bundle ${purpose} (${none})`,
		);
	});

/** `--bundle X` was given and a target lies in bundle `owner`: names the flag, the target and the bundle it is in. */
const disagreement = (named: BundleEntry, target: string, owner: BundleEntry) =>
	usage(`--bundle ${named.name} disagrees with ${target}, which lies in bundle ${owner.name}`);

/** The entry with the longest root that holds `file` by name alone; a root does not hold itself. */
const longestHolder = (
	roots: ReadonlyArray<{ readonly entry: BundleEntry; readonly root: string }>,
	file: string,
	path: Path.Path,
): BundleEntry | undefined => {
	let best: { readonly entry: BundleEntry; readonly length: number } | undefined;
	for (const { entry, root } of roots) {
		const relative = path.relative(root, file);
		if (relative === "" || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
			continue;
		}
		if (best === undefined || root.length > best.length) best = { entry, length: root.length };
	}
	return best?.entry;
};

/**
 * The longest-rooted present bundle that holds the existing file `arg` names (absolute, or relative to `cwd`).
 *
 * @remarks
 * `arg` is compared by name with each bundle's `root` and `realRoot` first, but that never answers alone: a path inside
 * one bundle can be a link into another, a path outside every bundle can be an alias into one, and a missing path must
 * fall through to id lookup. So the disk is still asked about `arg` itself, and the match by name decides only when
 * `arg` exists and its real path cannot be resolved. A bundle root is resolved only when the set has no `realRoot`
 * for it.
 */
const ownerByPath = (entries: ReadonlyArray<BundleEntry>, arg: string, cwd: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const absolute = path.isAbsolute(arg) ? arg : path.resolve(cwd, arg);
		const named = longestHolder(
			entries.flatMap((entry) => [
				{ entry, root: entry.root },
				...(entry.realRoot === undefined ? [] : [{ entry, root: entry.realRoot }]),
			]),
			absolute,
			path,
		);
		if (!(yield* fs.exists(absolute).pipe(Effect.orElseSucceed(() => false)))) return undefined;
		const real = yield* Effect.option(fs.realPath(absolute));
		if (Option.isNone(real)) return named;
		const realRoots = yield* Effect.forEach(entries, (entry) =>
			Effect.map(
				entry.realRoot === undefined
					? fs.realPath(entry.root).pipe(Effect.orElseSucceed(() => entry.root))
					: Effect.succeed(entry.realRoot),
				(root) => ({ entry, root }),
			),
		);
		return longestHolder(realRoots, real.value, path);
	});

/** Whether `entry` has a file for every id in `args`; a file system that cannot say counts as yes. */
const hasFilesFor = (entry: BundleEntry, args: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		return yield* Effect.map(
			Effect.forEach(args, (arg) =>
				Option.match(ConceptId.normalize(arg.replace(/^\/+/, "")), {
					onNone: () => Effect.succeed(false),
					onSome: (id) => fs.exists(path.join(entry.root, ConceptId.toPath(id))).pipe(Effect.orElseSucceed(() => true)),
				}),
			),
			(found) => found.every(Boolean),
		);
	});

/**
 * The bundle that holds the concepts `args` name: the one `--bundle` names, else the one a path argument lies in,
 * else the only present one, else the one that resolves every argument as an id.
 *
 * @remarks
 * `--bundle` must agree with a path argument that lies in another bundle (a usage error). Arguments that lie in
 * different bundles are a usage error: a command acts on one bundle at a time. An id several bundles hold is
 * ambiguous and names the bundles, but a mounted code repository's own bundle gives way to the project's. An id none holds fails with the target error of the first bundle.
 *
 * An id only one present bundle has a file for is that bundle's, and no bundle is read to say so.
 *
 * Otherwise one bundle that cannot be read fails the id lookup. With `tolerant` it is passed over when a readable one holds the
 * target; when none does, its load failure is still the answer, since it may be the holder.
 */
export const holdingBundle = (
	project: ProjectSet,
	args: ReadonlyArray<string>,
	cwd: string,
	options?: {
		/** Pass over a bundle that cannot be read when a readable one holds the target. */
		readonly tolerant?: boolean;
	},
) =>
	Effect.gen(function* () {
		const present = presentOf(project.set.bundles);
		const owners = new Map<string, { readonly entry: BundleEntry; readonly arg: string }>();
		for (const arg of args) {
			const owner = yield* ownerByPath(present, arg, cwd);
			if (owner !== undefined && !owners.has(owner.name)) owners.set(owner.name, { entry: owner, arg });
		}
		if (owners.size > 1) {
			return yield* usage(
				`${[...owners.values()].map((o) => o.arg).join(", ")} lie in different bundles (${[...owners.keys()].join(", ")}); run one bundle at a time`,
			);
		}
		const byPath = [...owners.values()][0];
		const named = namedOf(project);
		if (named !== undefined) {
			if (byPath !== undefined && byPath.entry.name !== named.name) {
				return yield* disagreement(named, byPath.arg, byPath.entry);
			}
			if (named.state !== "present") return yield* usage(`bundle "${named.name}" is not mounted here (${named.state})`);
			return named;
		}
		if (byPath !== undefined) return byPath.entry;
		const candidates = presentOf(project.selected);
		const first = candidates[0];
		if (first === undefined) return yield* noneAvailable(project, cwd, "to resolve the target in");
		if (candidates.length === 1) return first;
		const [only, ...others] = yield* Effect.filter(candidates, (entry) => hasFilesFor(entry, args), {
			concurrency: "unbounded",
		});
		if (only !== undefined && others.length === 0) return only;
		const loads = options?.tolerant === true ? yield* loadEach(project.set) : undefined;
		const whole = loads === undefined ? yield* loadSet(project.set) : undefined;
		const unread = loads?.map(({ bundle }) => bundle).find(Result.isFailure)?.failure ?? whole?.unread?.[0]?.error;
		const loaded =
			loads === undefined
				? new Map([...(whole?.loaded ?? [])].map(([root, { bundle }]) => [root, bundle]))
				: new Map(
						loads.flatMap(({ entry, bundle }) =>
							Result.isSuccess(bundle) ? [[entry.root, bundle.success] as const] : [],
						),
					);
		const holders: Array<BundleEntry> = [];
		let failure: TargetResolutionError | PlatformError.PlatformError | undefined;
		// Which bundles hold each argument, to tell "no bundle holds them all" from "no bundle holds one of them".
		const heldBy = new Map<string, Array<string>>(args.map((arg) => [arg, []]));
		for (const entry of candidates) {
			const own = loaded.get(entry.root);
			if (own === undefined) continue;
			const found = yield* Effect.result(Targets.resolve(args, own, cwd));
			if (found._tag === "Success") holders.push(entry);
			else failure ??= found.failure;
			for (const arg of args) {
				if ((yield* Effect.result(Targets.resolve([arg], own, cwd)))._tag === "Success") {
					heldBy.get(arg)?.push(entry.name);
				}
			}
		}
		const competing = preferring(holders, (entry) => belongsToCodeRepository(project.set.projectRoot, entry));
		const [holder] = competing;
		if (holder !== undefined && competing.length === 1) {
			yield* printUnreadable((whole?.unread ?? []).map(({ entry }) => entry));
			return holder;
		}
		if (competing.length > 1) {
			return yield* usage(
				`${args.join(", ")} is held by bundles ${competing.map((h) => h.name).join(", ")}; name one with --bundle`,
			);
		}
		if (args.length > 1 && [...heldBy.values()].every((names) => names.length > 0)) {
			return yield* usage(
				`${args.join(", ")} lie in different bundles (${[...heldBy].map(([arg, names]) => `${arg}: ${names.join(", ")}`).join("; ")}); run one bundle at a time`,
			);
		}
		if (unread !== undefined) return yield* unread;
		if (failure !== undefined) return yield* failure;
		return yield* usage(`${args.join(", ")} is held by no bundle`);
	});

/** The usage error for a `--bundle` that names a bundle which is not present. */
const notMountedHere = (named: BundleEntry) =>
	usage(`bundle "${oneLine(named.name)}" is not mounted here (${named.state})`);

/**
 * The bundles a command with no target acts on: the one `--bundle` names, which must be present, or every present
 * bundle of the selection, read-only ones included (a writer splits them off with {@link writablePresent}).
 *
 * @remarks
 * A bundle that is not mounted or invalid is never returned: the command reports it with {@link unavailableLines}.
 * With none present it is the usage error {@link noneAvailable} gives.
 */
export const actingBundles = (project: ProjectSet, cwd: string) =>
	Effect.gen(function* () {
		const named = namedOf(project);
		if (named !== undefined) {
			if (named.state !== "present") return yield* notMountedHere(named);
			return [named];
		}
		const present = presentOf(project.selected);
		if (present.length === 0) return yield* noneAvailable(project, cwd, "to act on");
		return present;
	});

/**
 * The one bundle a command that makes a new file goes into, by the engine's `chooseBundle` (`preferOwn`): the one
 * `--bundle` names (it must be present), else the project's own bundle, else the only present one. With several present and none the project's own,
 * the target is a choice for the person, so it is a usage error naming the bundles.
 *
 * @remarks
 * Nothing is loaded: a new file has no id to look up, so the bundle cannot be found from it. The engine refuses a
 * read-only bundle.
 */
export const creatingBundle = (project: ProjectSet, cwd: string) =>
	Effect.gen(function* () {
		const named = namedOf(project);
		const choice = chooseBundle(project.set, Option.fromNullishOr(named?.name), { preferOwn: true });
		switch (choice._tag) {
			case "Chosen":
				return choice.entry;
			case "NotPresent":
				return yield* notMountedHere(choice.entry);
			case "Ambiguous":
				return yield* usage(
					`this project has no bundle of its own and holds several (${choice.present.map((name) => oneLine(name)).join(", ")}); name one with --bundle`,
				);
			case "Unknown":
			case "None":
				return yield* noneAvailable(project, cwd, "to make the concept in");
		}
	});

/**
 * A browse over several bundles reads them all or none (the set loader fails on one unreadable bundle). This probes each
 * of `acting` on its own and answers the set and the acting bundles without the ones that do not load, and those that
 * do not.
 *
 * @remarks
 * Only the answer's `set` is narrowed (a copy; `set` itself is untouched), so the graph built over it holds no edge into
 * a bundle that could not be read. Engine semantics are unchanged: callers that want the whole set to load keep calling
 * the engine as before.
 */
export const readableBundles = (set: BundleSet, acting: ReadonlyArray<BundleEntry>) =>
	Effect.gen(function* () {
		const unreadable: Array<BundleEntry> = [];
		for (const entry of presentOf(set.bundles)) {
			if (Result.isFailure(yield* Effect.result(Bundle.load({ root: entry.root })))) unreadable.push(entry);
		}
		const keep = (entry: BundleEntry) => !unreadable.includes(entry);
		return {
			set: { ...set, bundles: set.bundles.filter(keep) } satisfies BundleSet,
			acting: acting.filter(keep),
			unreadable,
		};
	});

/** One `note: could not read bundle "<name>"` line per bundle on stderr, the wording {@link publicationHolder} uses. */
export const printUnreadable = (unreadable: ReadonlyArray<BundleEntry>) =>
	Effect.forEach(unreadable, (entry) => Console.error(`note: could not read bundle "${oneLine(entry.name)}"`), {
		discard: true,
	});

/**
 * The line each bundle of `entries` that is not present gets in text output (`not mounted`, or `invalid` and its
 * findings), on stdout like every other command's: it is a result about the set, not a refusal.
 */
export const printUnavailable = (set: BundleSet, entries: ReadonlyArray<BundleEntry>) =>
	Effect.forEach(
		entries.filter((entry) => entry.state !== "present"),
		(entry) => Effect.forEach(unavailableLines(set, entry), (text) => Console.log(text), { discard: true }),
		{ discard: true },
	);

/**
 * The bundle that holds the Publication `id` names: the one `--bundle` names, else the one present bundle whose concept
 * at `id` has type `Publication`.
 *
 * @remarks
 * With exactly one candidate it is returned without loading anything, so a one-bundle project keeps the engine's own
 * report for a mistyped or non-Publication id. With several, each bundle is loaded on its own (the set loader
 * {@link loadSet} fails the whole call on one unreadable bundle, so it cannot be used here). A concept of another type at
 * that id does not make its bundle a holder. A bundle that cannot be loaded is not a holder either; when no bundle holds
 * the id, the error says which could not be read. When exactly one bundle holds the id and another could not be read,
 * the holder is returned and one `note: could not read bundle "<name>"` line per unreadable bundle goes to stderr: the
 * target finds its bundle, and the failure is reported as data, not swallowed.
 */
export const publicationHolder = (project: ProjectSet, id: string, cwd: string) =>
	Effect.gen(function* () {
		const named = namedOf(project);
		if (named !== undefined) {
			if (named.state !== "present") return yield* notMountedHere(named);
			return named;
		}
		const candidates = presentOf(project.selected);
		const first = candidates[0];
		if (first === undefined) return yield* noneAvailable(project, cwd, "to find the publication in");
		if (candidates.length === 1) return first;
		const key = ConceptId.normalize(id);
		const shown = oneLine(id);
		const holders: Array<BundleEntry> = [];
		const unreadable: Array<BundleEntry> = [];
		for (const entry of candidates) {
			const loaded = yield* Effect.result(Bundle.load({ root: entry.root }));
			if (Result.isFailure(loaded)) {
				unreadable.push(entry);
				continue;
			}
			const concept = Option.isSome(key) ? loaded.success.concepts.get(key.value) : undefined;
			if (concept?.frontmatter.type === PUBLICATION_TYPE) holders.push(entry);
		}
		const [holder] = holders;
		if (holder !== undefined && holders.length === 1) {
			yield* printUnreadable(unreadable);
			return holder;
		}
		if (holders.length > 1) {
			return yield* usage(
				`${shown} is held by bundles ${holders.map((h) => oneLine(h.name)).join(", ")}; name one with --bundle`,
			);
		}
		return yield* usage(
			`${shown} is held by no bundle${
				unreadable.length === 0 ? "" : ` (could not read bundle ${unreadable.map((e) => oneLine(e.name)).join(", ")})`
			}`,
		);
	});

/**
 * The bundle a `--document` path belongs to: the one `--bundle` names, else the only acting bundle, else the one the
 * path points into.
 *
 * @remarks
 * With several acting bundles the path is matched among those where {@link resolveDocumentPath} accepts it: the one
 * where the file exists; if none has it (an unsaved buffer), the one whose parent directory exists. Anything else is a
 * usage error that asks for `--bundle`, naming the bundles when several match. With exactly one acting bundle nothing is
 * checked, so a document that is not on disk yet validates as it always did.
 *
 * This is a selection decision only: the path check is lexical, and existence follows links. The document overlay
 * applies its own checks (`provideDocuments`) to the bundle chosen.
 */
export const documentBundle = (project: ProjectSet, documentPath: string, cwd: string) =>
	Effect.gen(function* () {
		const acting = yield* actingBundles(project, cwd);
		const [first] = acting;
		if (first !== undefined && (project.named || acting.length === 1)) return first;
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const resolvable: Array<{ readonly entry: BundleEntry; readonly absolute: string }> = [];
		for (const entry of acting) {
			const resolved = resolveDocumentPath(path, entry.root, documentPath);
			if (Result.isSuccess(resolved)) resolvable.push({ entry, absolute: resolved.success });
		}
		const matches: Array<BundleEntry> = [];
		for (const { entry, absolute } of resolvable) {
			if (yield* fs.exists(absolute).pipe(Effect.orElseSucceed(() => false))) matches.push(entry);
		}
		if (matches.length === 0) {
			for (const { entry, absolute } of resolvable) {
				const parent = yield* fs.stat(path.dirname(absolute)).pipe(Effect.option);
				if (Option.isSome(parent) && parent.value.type === "Directory") matches.push(entry);
			}
		}
		const [match] = matches;
		if (match !== undefined && matches.length === 1) return match;
		return yield* usage(
			`--document ${oneLine(documentPath)} matches ${
				matches.length === 0 ? "no bundle" : `bundles ${matches.map((m) => oneLine(m.name)).join(", ")}`
			}; name one with --bundle`,
		);
	});

/** A bundle of a run that targets are looked up in; `elsewhere` for a mounted code repository's own (`belongsToCodeRepository`). */
export interface ScopedBundle {
	readonly name: string;
	readonly bundle: LoadedBundle;
	readonly elsewhere?: boolean;
}

/** `all` without the ones `gives` picks, unless that leaves none. */
const preferring = <A>(all: ReadonlyArray<A>, gives: (one: A) => boolean): ReadonlyArray<A> => {
	const kept = all.filter((one) => !gives(one));
	return kept.length > 0 ? kept : all;
};

/**
 * The files each bundle of `ran` holds of the named `targets`, by bundle name (bundle-relative paths): a bundle that holds
 * none of them has no entry.
 *
 * @remarks
 * A target no bundle holds fails with the error the first bundle gives for it, as the single-bundle run does. An id both
 * a bundle of the project and a mounted code repository's own hold is the project's.
 */
export const targetScopes = (targets: ReadonlyArray<string>, ran: ReadonlyArray<ScopedBundle>, cwd: string) =>
	Effect.gen(function* () {
		const [only] = ran;
		const scopes = new Map<string, Set<string>>();
		if (only === undefined) return scopes;
		for (const target of targets) {
			const holders: Array<{ readonly of: ScopedBundle; readonly paths: ReadonlyArray<string> }> = [];
			for (const of of ran) {
				const found = yield* Effect.result(Targets.resolve([target], of.bundle, cwd, { files: true }));
				if (found._tag === "Success") holders.push({ of, paths: found.success.map((resolved) => resolved.path) });
			}
			for (const { of, paths } of preferring(holders, (holder) => holder.of.elsewhere === true)) {
				const { name } = of;
				const scope = scopes.get(name) ?? new Set<string>();
				for (const path of paths) scope.add(path);
				scopes.set(name, scope);
			}
			// A target none holds is the single-bundle error, from the first bundle.
			if (holders.length === 0) yield* Targets.resolve([target], only.bundle, cwd, { files: true });
		}
		return scopes;
	});

/**
 * Narrows `diagnostics` to the named targets, each resolved in the bundles that ran.
 *
 * @remarks
 * With one bundle this is the single-bundle narrowing over that bundle's findings. With several, a finding survives when it is
 * about a file its bundle resolved a target to (see {@link targetScopes} and `aboutFiles`). `refused` are the bundles that
 * were to run and could not be read: a target inside one, or any target when nothing ran, gives the finding that says why.
 */
export const scopeSet = (
	diagnostics: ReadonlyArray<RenderedDiagnostic>,
	targets: ReadonlyArray<string>,
	ran: ReadonlyArray<ScopedBundle>,
	cwd: string,
	refused: ReadonlyArray<BundleEntry> = [],
) =>
	Effect.gen(function* () {
		if (targets.length === 0) return diagnostics;
		const path = yield* Path.Path;
		const [only] = ran;
		const holding = refused.filter((entry) =>
			targets.some((target) => only === undefined || inside(path, entry.root, path.resolve(cwd, target))),
		);
		// Nobody can look a target up in a bundle that was not read, so why it was not is the answer.
		const why = diagnostics.filter(({ bundle }) => holding.some(({ name }) => name === bundle));
		const others = targets.filter(
			(target) => !holding.some((entry) => inside(path, entry.root, path.resolve(cwd, target))),
		);
		if (only === undefined || others.length === 0) return why;
		return [...why, ...(yield* scopeRan(diagnostics, others, only, ran, cwd))];
	});

const inside = (path: Path.Path, root: string, target: string): boolean => {
	const relative = path.relative(root, target);
	return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};

const scopeRan = (
	diagnostics: ReadonlyArray<RenderedDiagnostic>,
	targets: ReadonlyArray<string>,
	only: ScopedBundle,
	ran: ReadonlyArray<ScopedBundle>,
	cwd: string,
) =>
	Effect.gen(function* () {
		if (ran.length === 1) {
			// A finding of no bundle is about a file of the project, which can have the name of a file in the bundle.
			const inBundle = diagnostics.filter((diagnostic) => diagnostic.bundle !== undefined);
			return yield* scopeTo(inBundle, targets, only.bundle, cwd);
		}
		const scopes = yield* targetScopes(targets, ran, cwd);
		const about = new Map([...scopes].map(([name, files]) => [name, aboutFiles(files)]));
		return diagnostics.filter(
			(diagnostic) => diagnostic.bundle !== undefined && about.get(diagnostic.bundle)?.(diagnostic) === true,
		);
	});

/**
 * Every present bundle of the set, loaded, by name: what a JSON envelope's `bundles` counts concepts from. A mounted code
 * repository's own one that cannot be read is a note on stderr, unless `--bundle` names it.
 */
export const loadedByName = (project: ProjectSet) =>
	Effect.gen(function* () {
		const named = namedOf(project);
		const { loaded, unread = [] } = yield* loadSet(project.set, named === undefined ? [] : [named]);
		yield* printUnreadable(unread.map(({ entry }) => entry));
		return new Map([...loaded.values()].map(({ name, bundle }) => [name, bundle]));
	});

/**
 * With `--bundle X`, every positional target must be X's: a target that lies in another declared bundle (a path inside
 * it, or an id only it holds) is a usage error naming the target, that bundle and X, not a bare "not found".
 *
 * @remarks
 * X is not read for a path inside it, nor when `runs` (what the command already ran) holds it loaded. The other bundles
 * are loaded only for a target that is neither a path into a bundle nor held by X, and one that cannot be read is
 * passed over: only X itself must load, also before a disagreement is reported.
 */
export const targetsAgree = (
	project: ProjectSet,
	targets: ReadonlyArray<string>,
	cwd: string,
	runs: ReadonlyArray<BundleRun> = [],
) =>
	Effect.gen(function* () {
		const named = namedOf(project);
		if (named === undefined || named.state !== "present" || targets.length === 0) return;
		const everyone = presentOf(project.set.bundles);
		const ran = runs.find(({ entry }) => entry.name === named.name);
		let own = ran === undefined ? undefined : Option.getOrUndefined(ran.result)?.bundle;
		let others: ReadonlyArray<BundleLoad> | undefined;
		for (const target of targets) {
			const owner = yield* ownerByPath(everyone, target, cwd);
			if (owner?.name === named.name) continue;
			own ??= yield* Bundle.load({ root: named.root });
			if (owner !== undefined) return yield* disagreement(named, target, owner);
			if ((yield* Effect.result(Targets.resolve([target], own, cwd, { files: true })))._tag === "Success") continue;
			others ??= yield* loadEach({
				...project.set,
				bundles: everyone.filter((entry) => entry.name !== named.name),
			});
			for (const { entry, bundle } of others) {
				if (Result.isFailure(bundle)) continue;
				if (
					(yield* Effect.result(Targets.resolve([target], bundle.success, cwd, { files: true })))._tag === "Success"
				) {
					return yield* disagreement(named, target, entry);
				}
			}
		}
	});

/**
 * A move stays inside the bundle that holds the concept. A destination written as a path (absolute, or relative to
 * `cwd`) that lies in another declared bundle is a usage error naming it, rather than an id that lands in a nested
 * directory of this bundle by accident. The path need not exist yet.
 */
export const destinationStays = (project: ProjectSet, entry: BundleEntry, to: string, cwd: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const absolute = path.isAbsolute(to) ? to : path.resolve(cwd, to);
		const within = (root: string) => {
			const relative = path.relative(root, absolute);
			return (
				relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
			);
		};
		const inside = (candidate: BundleEntry) =>
			Effect.gen(function* () {
				const real = yield* fs.realPath(candidate.root).pipe(Effect.orElseSucceed(() => candidate.root));
				return within(candidate.root) || within(real);
			});
		if (yield* inside(entry)) return;
		for (const other of project.set.bundles) {
			if (other.name === entry.name || other.state !== "present") continue;
			if (yield* inside(other)) {
				return yield* usage(
					`${to} lies in bundle ${other.name}; a move stays inside bundle ${entry.name}, which holds the concept`,
				);
			}
		}
	});
