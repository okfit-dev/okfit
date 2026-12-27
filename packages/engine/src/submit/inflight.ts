import { AtomicFile } from "@effected/files";
import { Context, Effect, FileSystem, Layer, Option, Path, Schema } from "effect";
import { OBJECT_ID } from "./edits.js";
import { isTopic } from "./policy.js";

/**
 * The in-flight record could not be read or written: the path, and why.
 *
 * @public
 */
export class InFlightRecordError extends Schema.TaggedError<InFlightRecordError>()("InFlightRecordError", {
	path: Schema.String,
	message: Schema.String,
}) {}

/**
 * Where an in-flight entry stands: `open` while its pull request is moving, `needs-resolution` once settle found
 * something a person must decide.
 *
 * @public
 */
export type InFlightState = "open" | "needs-resolution";

/**
 * One submission still open: what was submitted, on which branch and PR, and what settle has done to it since.
 *
 * @public
 */
export interface InFlightEntry {
	readonly topic: string;
	readonly branch: string;
	readonly pr: Option.Option<number>;
	readonly localCommit: string;
	readonly paths: ReadonlyArray<string>;
	readonly submittedAt: string;
	readonly pushedCommit: Option.Option<string>;
	readonly state: InFlightState;
	readonly reason: Option.Option<string>;
	readonly conflictPaths: ReadonlyArray<string>;
	readonly repairs: number;
	readonly requeues: number;
	/** Consecutive rebuild attempts settle made for this entry that pushed nothing; a push resets it. */
	readonly rejections: number;
	/**
	 * The commit settle last tried to push for this entry, written before the push and dropped once the push is known to
	 * have landed. It tells a branch holding it, after a push whose answer never came, from one someone else pushed to.
	 */
	readonly attemptedCommit: Option.Option<string>;
	/**
	 * The commits an update of okfit's replaced on the pull request, the oldest first, the last 20: what a file that holds
	 * the change as it was before an update is told by. Absent for none.
	 */
	readonly replaced?: ReadonlyArray<string>;
}

/**
 * A checkout path settle wrote conflict markers into, and `baseline`: how many marker lines (a line starting `<<<<<<<`
 * or `>>>>>>>`) the file held before settle's apply wrote into it, as the switch checked it out. A document that shows a
 * conflict as an example holds some of its own; the path is resolved once the file holds no more than `baseline`.
 *
 * @public
 */
export interface ConflictedPath {
	readonly path: string;
	readonly baseline: number;
}

/**
 * A local commit okfit retired from an entry (a submit replaced the entry's change and pushed it) while the checkout
 * still holds it: recorded, so no move treats it as a stray, until a checkout rebuild leaves it out of `HEAD`'s
 * history. `commit` is a full object id.
 *
 * @public
 */
export interface RetiredCommit {
	readonly topic: string;
	readonly commit: string;
}

/**
 * The checkout's working edits, set aside as a commit while a move switches the checkout: `commit` (a full object id,
 * unsigned, on no branch, never pushed), and `switched`, whether a switch was made or failed half way as far as the run
 * could tell. The next foreground settle puts back what of them the checkout lacks.
 *
 * @public
 */
export interface CarriedEdits {
	readonly commit: string;
	readonly switched: boolean;
}

/**
 * The whole in-flight record: its entries, the paths of the checkout that settle found conflicted, the local commits
 * okfit retired that the checkout may still hold, and `built`: the local commits a checkout rebuild made, written
 * before its switch (full object ids), so a run that stops after the switch leaves no commit okfit made unrecorded.
 * A successful move's record write empties `built`. `carried` is there while a checkout move is being made, or after one
 * that stopped.
 *
 * @public
 */
export interface InFlightFile {
	readonly entries: ReadonlyArray<InFlightEntry>;
	readonly conflicted: ReadonlyArray<ConflictedPath>;
	readonly retired: ReadonlyArray<RetiredCommit>;
	readonly built: ReadonlyArray<string>;
	readonly carried?: CarriedEdits;
}

/**
 * The topic an outcome names: the record's own when it is a topic, else `#<n>`, the entry's position in the record
 * from 1 (what `drop` takes for it).
 *
 * @internal
 */
export const shownTopic = (entry: InFlightEntry, index: number): string =>
	isTopic(entry.topic) ? entry.topic : `#${index + 1}`;

/**
 * The pull request number an outcome names: a positive safe integer, else `0`.
 *
 * @internal
 */
export const shownPr = (entry: InFlightEntry): number =>
	Option.match(entry.pr, { onNone: () => 0, onSome: (n) => (Number.isSafeInteger(n) && n > 0 ? n : 0) });

/**
 * A local commit as the record may hold it: `""` (the entry's edits are working changes) or a full object id. Anything
 * else (a ref name, an option-like string) fails the decode, so no reader ever hands git a record value as a name.
 */
const LocalCommit = Schema.String.check(
	Schema.makeFilter((text) => text === "" || OBJECT_ID.test(text), {
		expected: "an empty string or a full object id",
	}),
);

const EntryV1 = Schema.Struct({
	topic: Schema.String,
	branch: Schema.String,
	pr: Schema.OptionFromNullOr(Schema.Number),
	localCommit: LocalCommit,
	paths: Schema.Array(Schema.String),
	submittedAt: Schema.String,
});

const EntryV2 = Schema.Struct({
	...EntryV1.fields,
	pushedCommit: Schema.OptionFromNullOr(Schema.String),
	state: Schema.Literals(["open", "needs-resolution"]),
	reason: Schema.OptionFromNullOr(Schema.String),
	conflictPaths: Schema.Array(Schema.String),
	repairs: Schema.Natural,
	requeues: Schema.Natural,
	// Added to version 2 before its release: a record written without it reads as 0.
	rejections: Schema.Natural.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
	// A record written without it names no attempt.
	attemptedCommit: Schema.OptionFromNullOr(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
	replaced: Schema.optionalKey(
		Schema.Array(
			Schema.String.check(Schema.makeFilter((text) => OBJECT_ID.test(text), { expected: "a full object id" })),
		),
	),
});

const Envelope = Schema.fromJsonString(
	Schema.Struct({
		version: Schema.Number,
		entries: Schema.Unknown,
		conflicted: Schema.optionalKey(Schema.Unknown),
		retired: Schema.optionalKey(Schema.Unknown),
		built: Schema.optionalKey(Schema.Unknown),
		carried: Schema.optionalKey(Schema.Unknown),
	}),
);
const EntriesV1 = Schema.Array(EntryV1);
const EntriesV2 = Schema.Array(EntryV2);
const Retired = Schema.Array(
	Schema.Struct({
		topic: Schema.String,
		commit: Schema.String.check(Schema.makeFilter((text) => OBJECT_ID.test(text), { expected: "a full object id" })),
	}),
);
const Built = Schema.Array(
	Schema.String.check(Schema.makeFilter((text) => OBJECT_ID.test(text), { expected: "a full object id" })),
);
const Carried = Schema.Struct({
	commit: Schema.String.check(Schema.makeFilter((text) => OBJECT_ID.test(text), { expected: "a full object id" })),
	switched: Schema.Boolean,
});
// A record written before baselines lists plain paths: each reads with baseline 0.
const Conflicted = Schema.Array(
	Schema.Union([Schema.String, Schema.Struct({ path: Schema.String, baseline: Schema.Natural })]),
);

const VERSION = 2;
/**
 * The in-flight record's file name in the git directory.
 *
 * @internal
 */
export const IN_FLIGHT_FILE = "okfit-submit.json";

/**
 * The in-flight record kept in a repository's git directory (`okfit-submit.json`, `{ version: 2, entries, conflicted, retired, built }`, and `carried` while a move is being made; a version 1 file reads with the settle fields at their defaults, and a `conflicted` of plain paths with baseline 0). The
 * caller supplies the git directory; this service runs no git. The file is confined to it and never followed through
 * a link.
 *
 * @public
 */
export class InFlightRecord extends Context.Service<
	InFlightRecord,
	{
		readonly read: (gitDir: string) => Effect.Effect<InFlightFile, InFlightRecordError>;
		readonly write: (gitDir: string, file: InFlightFile) => Effect.Effect<void, InFlightRecordError>;
	}
>()("okfit/InFlightRecord") {
	/** Bind to a const once; each call of a layer-returning function would build twice. */
	static readonly layer: Layer.Layer<InFlightRecord, never, FileSystem.FileSystem | Path.Path> = Layer.effect(
		this,
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const path = yield* Path.Path;
			const provide = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>) =>
				effect.pipe(Effect.provideService(FileSystem.FileSystem, fs), Effect.provideService(Path.Path, path));
			const fail = (file: string, message: string) => new InFlightRecordError({ path: file, message });

			const read = Effect.fn("InFlightRecord.read")(function* (gitDir: string) {
				const file = path.join(gitDir, IN_FLIGHT_FILE);
				const text = yield* provide(AtomicFile.readText(file, { confineTo: gitDir })).pipe(
					Effect.map(({ text }) => Option.some(text)),
					Effect.catchTag("AtomicFileReadError", ({ cause }) =>
						cause.reason._tag === "NotFound"
							? Effect.succeed(Option.none<string>())
							: Effect.fail(fail(file, `cannot read the in-flight record: ${cause.message}`)),
					),
				);
				if (Option.isNone(text)) return { entries: [], conflicted: [], retired: [], built: [] };
				const envelope = yield* Schema.decodeUnknownEffect(Envelope)(text.value).pipe(
					Effect.mapError(() => fail(file, "the in-flight record is not a { version, entries } JSON document")),
				);
				if (envelope.version !== 1 && envelope.version !== VERSION) {
					return yield* Effect.fail(
						fail(file, `the in-flight record is version ${envelope.version}; this okfit reads version ${VERSION}`),
					);
				}
				const malformed = () =>
					fail(
						file,
						"the in-flight record's entries are malformed; fix or remove okfit-submit.json in the checkout's git directory (okfit then no longer knows what it has in flight there)",
					);
				// Submit never writes two entries for one topic, and settle matches entries by topic: a record that holds two
				// is not okfit's.
				const twice = (entries: ReadonlyArray<{ readonly topic: string }>) => {
					const topics = entries.map((entry) => entry.topic).filter(isTopic);
					return new Set(topics).size !== topics.length;
				};
				if (envelope.version === 1) {
					const old = yield* Schema.decodeUnknownEffect(EntriesV1)(envelope.entries).pipe(Effect.mapError(malformed));
					if (twice(old)) return yield* Effect.fail(malformed());
					return {
						entries: old.map(
							(entry): InFlightEntry => ({
								...entry,
								pushedCommit: Option.none(),
								state: "open",
								reason: Option.none(),
								conflictPaths: [],
								repairs: 0,
								requeues: 0,
								rejections: 0,
								attemptedCommit: Option.none(),
							}),
						),
						conflicted: [],
						retired: [],
						built: [],
					};
				}
				const entries = yield* Schema.decodeUnknownEffect(EntriesV2)(envelope.entries).pipe(Effect.mapError(malformed));
				if (twice(entries)) return yield* Effect.fail(malformed());
				const listed = yield* Schema.decodeUnknownEffect(Conflicted)(envelope.conflicted ?? []).pipe(
					Effect.mapError(malformed),
				);
				const conflicted = listed.map(
					(item): ConflictedPath =>
						typeof item === "string" ? { path: item, baseline: 0 } : { path: item.path, baseline: item.baseline },
				);
				const retired = yield* Schema.decodeUnknownEffect(Retired)(envelope.retired ?? []).pipe(
					Effect.mapError(malformed),
				);
				const built = yield* Schema.decodeUnknownEffect(Built)(envelope.built ?? []).pipe(Effect.mapError(malformed));
				const carried =
					envelope.carried === undefined
						? undefined
						: yield* Schema.decodeUnknownEffect(Carried)(envelope.carried).pipe(Effect.mapError(malformed));
				return {
					entries,
					conflicted,
					retired: retired.map(({ topic, commit }) => ({ topic, commit })),
					built: [...built],
					...(carried === undefined ? {} : { carried: { commit: carried.commit, switched: carried.switched } }),
				};
			});

			const write = Effect.fn("InFlightRecord.write")(function* (gitDir: string, value: InFlightFile) {
				const file = path.join(gitDir, IN_FLIGHT_FILE);
				const entries = yield* Schema.encodeEffect(EntriesV2)(value.entries).pipe(
					Effect.mapError(() => fail(file, "the in-flight entries cannot be encoded")),
				);
				const conflicted = value.conflicted.map(({ path, baseline }) => ({ path, baseline }));
				const retired = value.retired.map(({ topic, commit }) => ({ topic, commit }));
				const built = [...value.built];
				const carried =
					value.carried === undefined
						? {}
						: { carried: { commit: value.carried.commit, switched: value.carried.switched } };
				const envelope = { version: VERSION, entries, conflicted, retired, built, ...carried };
				const body = `${JSON.stringify(envelope, null, "\t")}\n`;
				yield* provide(AtomicFile.write(file, body, { confineTo: gitDir })).pipe(
					Effect.mapError(({ cause }) => fail(file, `cannot write the in-flight record: ${cause.message}`)),
				);
			});

			return InFlightRecord.of({ read, write });
		}),
	);
}
