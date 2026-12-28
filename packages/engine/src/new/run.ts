import { posix } from "node:path";
import { AtomicFile } from "@effected/files";
import type { OkfitConfig, ScaffoldError } from "@okfit/core";
import { Scaffold } from "@okfit/core";
import type { DateTime, PlatformError } from "effect";
import { Effect, FileSystem, Option, Path, Result } from "effect";
import { guardFiles, guardWrite } from "../config/access.js";
import { scaffoldOf } from "../config/scaffolds.js";
import type { BundleEntry } from "../config/set.js";
import type { LinkClassification } from "../confinement.js";
import { classifyLink } from "../confinement.js";
import type { BundleReadOnlyError } from "../errors.js";
import { NewError } from "../errors.js";
import type { LoadedProfile } from "../plugins/compose.js";

/**
 * What `okfit new` makes, before anything is written: the new concept's bundle-relative `file` and `path` (absolute), the
 * full `text`, and the `pending` keys the type requires that the file lacks (a list or structured key, or one the
 * scaffold leaves out), for the author to add by hand. `generatedBy` is the actor the file's `generated` block names, the
 * config's `[actors] agent`; absent when none is set (the file then carries no `generated` block).
 *
 * @public
 */
export interface NewPlan {
	readonly type: string;
	readonly file: string;
	readonly path: string;
	readonly text: string;
	readonly pending: ReadonlyArray<string>;
	readonly generatedBy?: string;
}

/** @public */
export interface PlanNewOptions {
	/** The concept type to make; it must be one `config` declares. */
	readonly type: string;
	/** The option values, `--set name=value`: what the type's scaffold takes. */
	readonly options: Readonly<Record<string, string>>;
	readonly bundleRoot: string;
	/** `DEFAULTS < profile < the bundle's governing file`, the bundle's own config. */
	readonly config: OkfitConfig;
	/** The bundle's profile: where the layout puts the type's derived file pattern. */
	readonly profile: Option.Option<LoadedProfile>;
	/** `generated.at`, when a `generated` block is written. */
	readonly now: DateTime.Utc;
}

/** @public */
export interface RunNewOptions extends PlanNewOptions {
	readonly dryRun: boolean;
	/** The bundle this writes into: a `read` one is refused ({@link BundleReadOnlyError}) before anything is made, a dry run never. */
	readonly entry: BundleEntry;
}

/** Every failure {@link planNew} and {@link runNew} can raise. @public */
export type NewFailure = NewError | PlatformError.PlatformError;

/**
 * What stands at `file` under `root`, or at the nearest of its directories that exists when `file` or some of them are
 * not made yet (the kit's check fails `NotFound` at the first missing level, and a directory that is not made cannot be a
 * link). A link on the way is found wherever it is, so nothing is made through it.
 */
const classifyNearest = (
	root: string,
	file: string,
): Effect.Effect<LinkClassification, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
	classifyLink(root, file).pipe(
		Effect.catchIf(
			(error) => error.reason._tag === "NotFound",
			() =>
				posix.dirname(file) === "."
					? Effect.succeed({ _tag: "Confined" } as const)
					: classifyNearest(root, posix.dirname(file)),
		),
	);

/** The one letter whose capital is another letter's: a dotless i is no `i`, though both are `I` in upper case. */
const DOTLESS_I = "\u0131";

/**
 * A name as a case-insensitive, normalizing file system compares it: decomposed, each character case-folded, composed. The
 * full case fold, as APFS has it: a final sigma is a sigma, and a sharp s is `ss`. JavaScript has no such fold, so it is the
 * lower case of the upper case (of the lower case, for a capital sharp s), taken one character at a time, because the lower
 * case of a sigma depends on what follows it.
 */
const folded = (name: string): string =>
	[...name.normalize("NFD")]
		.map((char) => (char === DOTLESS_I ? char : char.toLowerCase().toUpperCase().toLowerCase()))
		.join("")
		.normalize("NFC");

/**
 * The entry of `directory` whose name is `name` in another letter case or Unicode form, or `undefined`: the kit has no
 * such check, so the directory is read and each name compared folded. An absent directory has none. A name equal to
 * `name` itself is the exists refusal's, not a twin.
 */
const twinOf = (
	fs: FileSystem.FileSystem,
	directory: string,
	name: string,
): Effect.Effect<string | undefined, PlatformError.PlatformError> =>
	fs.readDirectory(directory).pipe(
		Effect.catchIf(
			(error) => error.reason._tag === "NotFound",
			() => Effect.succeed([] as ReadonlyArray<string>),
		),
		Effect.map((names) => names.find((other) => other !== name && folded(other) === folded(name))),
	);

/**
 * The first twin along `file` (bundle-relative, `/`-separated) under `root`: at each segment, the entry of the directory
 * above it that differs from it only in letter case or Unicode form, as its bundle-relative path. A directory that does
 * not exist yet has no entries, so only the twin of the first missing segment can be found; one beside the file or beside
 * any directory the file would need to make is.
 */
const firstTwin = (
	fs: FileSystem.FileSystem,
	path: Path.Path,
	root: string,
	file: string,
): Effect.Effect<string | undefined, PlatformError.PlatformError> =>
	Effect.gen(function* () {
		const segments = file.split("/");
		for (let depth = 0; depth < segments.length; depth += 1) {
			const above = segments.slice(0, depth);
			const twin = yield* twinOf(fs, path.join(root, ...above), segments[depth] ?? "");
			if (twin !== undefined) return [...above, twin].join("/");
		}
		return undefined;
	});

const scaffoldFailure = (type: string, failure: ScaffoldError): NewError =>
	new NewError({ reason: "scaffold", type, problem: failure._tag, detail: failure.message });

/**
 * Whether the path itself cannot be used, as a refusal and not an infrastructure failure: a regular file where a directory
 * is needed (`BadResource`, ENOTDIR) or a path over the file system's limit (`ENAMETOOLONG`, which Node reports as
 * `Unknown`, or as `NotFound` where the system answers ENOENT: the next check then sees it). Nothing else is claimed: a
 * directory okfit may not write stays the raw failure it is.
 */
const unusablePath = (error: PlatformError.PlatformError): boolean => {
	if (error.reason._tag === "BadResource") return true;
	const { cause } = error.reason;
	return (
		error.reason._tag === "Unknown" &&
		typeof cause === "object" &&
		cause !== null &&
		"code" in cause &&
		cause.code === "ENAMETOOLONG"
	);
};

/** A failure of the destination or the write as the {@link NewError} that says it, `undefined` for any other failure. */
const refusalOf = (type: string, file: string, error: PlatformError.PlatformError): NewError | undefined => {
	if (AtomicFile.isConfinementRefusal(error)) {
		return new NewError({
			reason: Option.contains(AtomicFile.linkLeads(error), "inside") ? "symlinked" : "symlink-escape",
			type,
			file,
		});
	}
	return unusablePath(error) ? new NewError({ reason: "path-unusable", type, file }) : undefined;
};

/**
 * Plan making one concept: the type's scaffold (the declared pieces over the derived ones, `Facts.Scaffolds`' own),
 * rendered with the options, the config's actor and the clock, and the destination checked, with nothing written. Refuses
 * with {@link NewError}: a type the config does not declare, a scaffold that cannot make the concept (a required option
 * left out, an option it does not take, a value it refuses, a file name that cannot be written: `index.md` or `log.md`
 * in any letter case, a segment that climbs out of the bundle, an absolute path, a control character), a link at the
 * destination or above it, a file already there, or one in the destination directory whose name differs only in letter
 * case or Unicode form (compared by the full case fold: the same file on macOS, and mostly on Windows). Never reads a concept: the destination
 * and its directory are looked at, nothing else.
 *
 * @public
 */
export const planNew = Effect.fn("New.plan")(function* (
	options: PlanNewOptions,
): Effect.fn.Return<NewPlan, NewFailure, FileSystem.FileSystem | Path.Path> {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const { type, config } = options;
	if (config.types === undefined || !Object.hasOwn(config.types, type)) {
		return yield* new NewError({ reason: "unknown-type", type, known: Object.keys(config.types ?? {}) });
	}
	const built = scaffoldOf(config, options.profile, type);
	if (Result.isFailure(built)) return yield* scaffoldFailure(type, built.failure);
	const actor = config.actors?.agent;
	const rendered = Scaffold.render(built.success, options.options, {
		now: options.now,
		...(actor === undefined ? {} : { actor }),
	});
	if (Result.isFailure(rendered)) return yield* scaffoldFailure(type, rendered.failure);
	const { file, text, pending } = rendered.success;

	// A link at the destination or at a directory above it is refused, whatever it leads to: okfit new never writes through one.
	const unusable = Effect.mapError((error: PlatformError.PlatformError) => refusalOf(type, file, error) ?? error);
	const classified = yield* classifyNearest(options.bundleRoot, file).pipe(unusable);
	if (classified._tag === "Inside") return yield* new NewError({ reason: "symlinked", type, file });
	if (classified._tag === "Outside") return yield* new NewError({ reason: "symlink-escape", type, file });
	const target = path.join(options.bundleRoot, file);
	if (yield* fs.exists(target).pipe(unusable)) return yield* new NewError({ reason: "destination-exists", type, file });
	const twin = yield* firstTwin(fs, path, options.bundleRoot, file).pipe(unusable);
	if (twin !== undefined) return yield* new NewError({ reason: "name-clash", type, file, detail: twin });
	return { type, file, path: target, text, pending, ...(actor === undefined ? {} : { generatedBy: actor }) };
});

/**
 * Plan the concept, then (unless `dryRun`) write it: the missing directories above it, then the file itself, both confined
 * to the bundle root (`AtomicFile.makeParents`, `AtomicFile.create`): never through a link, never outside the bundle, never over
 * an existing entry. The file appears whole or not at all (the kit publishes it with a hard link, so the file system
 * must support them). A link, or a file, that appears after the plan is refused with {@link NewError} and nothing is
 * written, though directories made before the refusal stay. A link swapped in between the kit's last check and its
 * call can still redirect that one call: the file system names files by path.
 *
 * @public
 */
export const runNew = Effect.fn("New.run")(function* (
	options: RunNewOptions,
): Effect.fn.Return<
	{ readonly plan: NewPlan; readonly bundleRoot: string; readonly dryRun: boolean },
	NewFailure | BundleReadOnlyError,
	FileSystem.FileSystem | Path.Path
> {
	yield* guardWrite(options.entry, options.dryRun);
	const plan = yield* planNew(options);
	if (!options.dryRun) {
		const { type, file } = plan;
		yield* guardFiles(options.entry, [plan.path], false);
		yield* AtomicFile.makeParents(plan.path, { confineTo: options.bundleRoot }).pipe(
			Effect.mapError((error) => refusalOf(type, file, error) ?? error),
		);
		yield* AtomicFile.create(plan.path, plan.text, { confineTo: options.bundleRoot }).pipe(
			Effect.catchTag("AtomicFileExistsError", () =>
				Effect.fail(new NewError({ reason: "destination-exists", type, file })),
			),
			Effect.catchTag("AtomicFileCreateError", (error) =>
				Effect.fail(refusalOf(type, file, error.cause) ?? error.cause),
			),
		);
	}
	return { plan, bundleRoot: options.bundleRoot, dryRun: options.dryRun };
});
