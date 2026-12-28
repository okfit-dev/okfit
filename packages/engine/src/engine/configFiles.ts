import { ConfigCodecError } from "@effected/config-file";
import { AtomicFile } from "@effected/files";
import type { OkfitConfig } from "@okfit/core";
import type { PlatformError } from "effect";
import { Effect, FileSystem, Option, Result } from "effect";
import type { ConfigRead } from "../config/set.js";
import { isNotFound, readConfigFile } from "../config/set.js";

/**
 * Which config file of a project a path is: the project's own, its local override, a bundle's governing file, or a file an
 * external profile was loaded from (its manifest and code module: a source of the profile, never a config the user writes).
 *
 * @public
 */
export type ConfigRole = "project" | "local" | "bundle" | "profile" | "plugin" | "markdown-rules";

/**
 * Why a config file's text was not accepted. An ordinary value, never an error.
 *
 * @public
 */
export interface Rejection {
	readonly path: string;
	readonly role: ConfigRole;
	/** The rejected text, so identical text is not decoded again. */
	readonly text: string;
	/** `ConfigMalformedError.message` for a parse or decode failure; the resolver's message for a set that cannot exist. */
	readonly message: string;
	/**
	 * The parser's own `offset` and `length` into `text` (UTF-16 code units), when it gave a position (a TOML syntax
	 * error); absent for a schema failure.
	 */
	readonly location: Option.Option<ConfigLocation>;
}

/**
 * Where a parser says a text went wrong: an offset into the text and a length, in UTF-16 code units.
 *
 * @public
 */
export interface ConfigLocation {
	readonly offset: number;
	readonly length: number;
}

/**
 * What one event does to the config files on record, applied in the event's one apply turn.
 *
 * @internal
 */
export type ConfigAction =
	| {
			readonly _tag: "accept";
			readonly role: ConfigRole;
			readonly path: string;
			readonly text: string;
			readonly value: OkfitConfig;
	  }
	| {
			readonly _tag: "reject";
			readonly role: ConfigRole;
			readonly path: string;
			readonly text: string;
			readonly message: string;
			readonly cause: unknown;
			/** The text decoded and the set it makes cannot exist: a later resolution judges the same text again. */
			readonly setFailure?: boolean;
	  }
	| { readonly _tag: "remove"; readonly path: string }
	/** The file was decoded in this event: it is listed in `ConfigDelta.decoded`. */
	| { readonly _tag: "decoded"; readonly path: string };

/**
 * What staging one file found, before anything is recorded: the answer the resolution reads it by, and what the record
 * is to be told once the resolution's outcome is known.
 *
 * @internal
 */
export type Staged =
	/** The text is on record (and not marked to be judged again): the record's answer. */
	| { readonly _tag: "Held"; readonly answer: ConfigRead }
	/** The file is not there: the failed read. A record of it is to be removed. */
	| { readonly _tag: "Gone"; readonly answer: ConfigRead }
	/** The file moved while it was decoded: the record's answer, or the decode's when there is none; nothing to record. */
	| { readonly _tag: "Moved"; readonly answer: ConfigRead }
	/**
	 * The text is new, or is marked to be judged again, and was decoded. `answer` is what the resolution reads while it
	 * does not know the set can exist: the decode when it is good, the last good value (or the failed decode) when not.
	 */
	| {
			readonly _tag: "Judged";
			readonly role: ConfigRole;
			readonly text: string;
			readonly decode: ConfigRead;
			readonly answer: ConfigRead;
	  };

/** What becomes of a staged file once the resolution that read it is settled. */
export type Fate =
	/** The set it was read for is in force: the file is accepted (a decode failure is a rejection of its own). */
	| { readonly _tag: "Stands" }
	/** The set it was read for cannot exist, and this file is among the ones rejected for it. */
	| { readonly _tag: "RejectedForSet"; readonly message: string; readonly cause: unknown }
	/** Nothing is recorded: the file belongs to no set in force. */
	| { readonly _tag: "Dropped" };

/**
 * What the engine reports for one source: a config file on record, or the open documents.
 *
 * @public
 */
export interface SourceState {
	readonly kind: "config" | "documents";
	/** The absolute file path; `""` for `documents`. */
	readonly path: string;
	/**
	 * Moves on every accepted change. A file that was never accepted is at 0. It is this file's own count, one more on each
	 * accepted change, and is not a value of the fact graph's one counter that `Engine.configRevision` and every other
	 * node's revision draw from: compare it with the same file's earlier value, never with another node's revision.
	 */
	readonly revision: number;
	readonly rejection: Option.Option<Rejection>;
	/**
	 * For a `profile` source, the revision the files were last read at: the sha256 of the manifest and module text. Absent
	 * for every other source, whose revision is its count alone.
	 */
	readonly digest?: string;
}

/**
 * What the component did since the last `drain`: paths, each at most once, in the order first touched.
 *
 * `accepted` and `rejected` list every file a value or a rejection was recorded for; `decoded` lists the files an
 * applied `decoded` action names (the ones staging decoded); `removed` the files that held a record and lost it. The
 * lists are independent: a file accepted and then removed is in both. This is the component's own count; the one an
 * event reports is net for `accepted`, `rejected` and `removed` (a file read and pruned within the event was never
 * there) and gross for `decoded`.
 *
 * @internal
 */
export interface ConfigDelta {
	readonly accepted: ReadonlyArray<string>;
	readonly rejected: ReadonlyArray<string>;
	readonly decoded: ReadonlyArray<string>;
	readonly removed: ReadonlyArray<string>;
}

/**
 * What a resolution reads of the record: staging a file, comparing its text, the last good values and the rejections.
 * Nothing here writes.
 *
 * @internal
 */
export interface ConfigReads {
	/**
	 * Reads one file the kit's one-shot reader can decode, and answers what a resolution reads it by. Records nothing:
	 * the file's fate is applied through {@link ConfigFilesShape.apply} (see {@link stagedActions}) once the outcome of the
	 * resolution that read it is known.
	 */
	readonly stage: (
		role: ConfigRole,
		file: string,
	) => Effect.Effect<Staged, PlatformError.PlatformError, FileSystem.FileSystem>;
	/** Whether `file`'s text now differs from the text on record. A file that appeared or vanished differs. */
	readonly differs: (file: string) => Effect.Effect<boolean, PlatformError.PlatformError, FileSystem.FileSystem>;
	readonly lastGood: (file: string) => Option.Option<OkfitConfig>;
	readonly rejection: (file: string) => Option.Option<Rejection>;
	readonly states: () => ReadonlyArray<SourceState>;
}

/**
 * The commit rule over config files: a file is accepted whole or rejected whole, and a rejection leaves the last good
 * value in force. Plain state behind synchronous methods, apart from `stage` and `differs`, which read the file.
 *
 * @internal
 */
export interface ConfigFilesShape extends ConfigReads {
	/** Records what an action says: rules 3 and 4 for a file something else decoded, rule 5 and the `decoded` listing. */
	readonly apply: (action: ConfigAction) => void;
	/** Records the actions of one event, in order, after {@link judgedTogether} has judged them against one record. */
	readonly applyAll: (actions: ReadonlyArray<ConfigAction>) => void;
	/**
	 * The reads of the record with the files in `hidden` treated as not on record, whatever the record holds. `hidden` is
	 * read at every call, so a resolution that finds a file gone adds it and its later reads no longer see the file, while
	 * the record itself is left for the apply turn to change.
	 */
	readonly without: (hidden: ReadonlySet<string>) => ConfigReads;
	readonly drain: () => ConfigDelta;
}

/** What is on record for one file. */
interface Held {
	readonly text: string;
	readonly revision: number;
	/** What is in force: the accepted value, the last good one under a rejection, or the failed read of a file never accepted. */
	readonly answer: ConfigRead;
	readonly rejection: Option.Option<Rejection>;
	/** The text decoded and the set it made could not exist: a resolution that reaches the file judges it again. */
	readonly again: boolean;
}

/**
 * The first diagnostic's `offset` and `length` of a config file's parse failure: what a `ConfigCodecError` reports as its
 * `diagnostic`; `None` for any other cause, and for a failure that names no position.
 *
 * @internal
 */
export const locationOf = (cause: unknown): Option.Option<ConfigLocation> =>
	cause instanceof ConfigCodecError
		? Option.map(cause.diagnostic, ({ offset, length }) => ({ offset, length }))
		: Option.none();

/**
 * Reads `file`'s text: the text, or the `NotFound` failure as a value. Any other failure fails the effect.
 */
const readText = (
	file: string,
): Effect.Effect<
	Result.Result<string, PlatformError.PlatformError>,
	PlatformError.PlatformError,
	FileSystem.FileSystem
> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const read = yield* Effect.result(fs.readFileString(file));
		if (Result.isFailure(read) && !isNotFound(read.failure)) return yield* Effect.fail(read.failure);
		return read;
	});

/**
 * Runs `decode` of `file`, whose text was `before` when it began, then reads the text again: `text` is `Some(before)`
 * when both reads agree, and `None` when the file moved (or went) meanwhile, so a decode of one text is never recorded
 * under another. The one guard `read` and a caller that decodes a file on its own share.
 *
 * @internal
 */
export const decodeWhileSettled = <A, E, R>(
	file: string,
	before: string,
	decode: Effect.Effect<A, E, R>,
): Effect.Effect<
	{ readonly answer: A; readonly text: Option.Option<string> },
	E | PlatformError.PlatformError,
	R | FileSystem.FileSystem
> =>
	Effect.gen(function* () {
		const answer = yield* decode;
		const after = yield* AtomicFile.readFileStringOption(file);
		return {
			answer,
			text: Option.isSome(after) && after.value === before ? Option.some(before) : Option.none<string>(),
		};
	});

/**
 * The actions that record what staging one file found, once the resolution that read it is settled.
 *
 * - `Held`: nothing. `Gone`: the removal of a record, whatever the fate. `Moved`: the file is listed as decoded and
 *   nothing is recorded.
 * - `Judged` and `Stands`: a good decode is accepted, a failed one is rejected for its own text (the last good value
 *   stays). `RejectedForSet`: a good decode is rejected for the set it makes, marked to be judged again; a failed decode
 *   is still a rejection of its own text. `Dropped`: the file is only listed as decoded.
 *
 * @internal
 */
export const stagedActions = (file: string, staged: Staged, fate: Fate): ReadonlyArray<ConfigAction> => {
	switch (staged._tag) {
		case "Held":
			return [];
		case "Gone":
			return [{ _tag: "remove", path: file }];
		case "Moved":
			return [{ _tag: "decoded", path: file }];
		case "Judged": {
			const decoded: ConfigAction = { _tag: "decoded", path: file };
			if (fate._tag === "Dropped") return [decoded];
			const { role, text, decode } = staged;
			if (!decode.ok) {
				return [decoded, { _tag: "reject", role, path: file, text, message: decode.message, cause: decode.cause }];
			}
			return fate._tag === "Stands"
				? [decoded, { _tag: "accept", role, path: file, text, value: decode.config }]
				: [
						decoded,
						{ _tag: "reject", role, path: file, text, message: fate.message, cause: fate.cause, setFailure: true },
					];
		}
	}
};

/**
 * The actions of one event as the record is to take them, judged against the record as it stood before the event: the
 * folders of one event each staged the files against that record, so one folder's action is never the record another
 * folder's rejection is judged by.
 *
 * - A text one folder accepts and another rejects is rejected: the accept is dropped, so the rejection keeps the value
 *   that was on record before the event as the last good one (whichever folder came first).
 * - A text rejected by several folders is rejected once, with the message of the first.
 *
 * @internal
 */
export const judgedTogether = (actions: ReadonlyArray<ConfigAction>): ReadonlyArray<ConfigAction> => {
	const keyOf = (file: string, text: string) => `${file}\0${text}`;
	const rejected = new Set<string>();
	for (const action of actions) if (action._tag === "reject") rejected.add(keyOf(action.path, action.text));
	const kept = new Set<string>();
	return actions.filter((action) => {
		if (action._tag === "accept") return !rejected.has(keyOf(action.path, action.text));
		if (action._tag !== "reject") return true;
		const key = keyOf(action.path, action.text);
		if (kept.has(key)) return false;
		kept.add(key);
		return true;
	});
};

/**
 * The component. A decode is `readConfigFile`, the kit's one-shot reader.
 *
 * @remarks
 * For serial use: the engine calls it from one queue.
 *
 * `stage` and `differs` read the file's text to compare it with the text on record; `stage` then calls `decode` only
 * when the text differs, so a decode reads the file a second time, and then the text is read a third time. The text on
 * record is the text compared. If the third read differs from it (or the file is gone), the file moved during the
 * decode, so nothing from that decode may be recorded: the staging is `Moved`, a file with a record answers what is on
 * record, one without answers the decode's result, and the next `stage` or `differs` sees a difference and decodes
 * again. The guard cannot see a change and revert that fall entirely between the second and third reads: both texts are
 * then the one recorded, so the value is right for it.
 *
 * Contract for a caller:
 * - `stage` records nothing, not even that it decoded. A resolution stages the files it reads, learns whether the set
 *   they make can exist, and only then applies {@link stagedActions} (in the apply turn of its event). A resolution
 *   that is interrupted records nothing. One that fails with a read error still records the rejections of the consumer's
 *   own files (project and local) it had already judged, including the set rejections of a first attempt whose retry
 *   then hit the read error, and drops every bundle file it staged.
 * - `stage` of a file that is not there answers `ok: false` (`config file <path> is not there`, the `NotFound` error as
 *   `cause`); any other filesystem failure propagates.
 * - Identical text decodes nothing, with one exception: a text that decoded and was rejected because the set it makes
 *   cannot exist is marked, and `stage` judges it again on every resolution that reaches it, because the decode was
 *   never at fault, only the set around it, and the set is what changed. A rejection for a parse or decode failure is
 *   not marked: the same text fails the same way.
 * - The `accept` and `reject` actions are idempotent. `accept` of the text on record does nothing unless the file is
 *   rejected, and then it clears the rejection (and the mark) and moves the revision. `accept` of the recorded text
 *   ignores a different value. `reject` of the text on record with the message on record does nothing; another message
 *   replaces the rejection, and `reject` of the recorded text and message ignores a different role or cause.
 * - `apply` takes one action. `applyAll` takes the actions of one event: {@link judgedTogether} first, because the folders
 *   of one event staged their files against the record as it stood before the event, and `apply` one by one would judge
 *   one folder's rejection against another folder's accept.
 * - `without(hidden)` reads the record as if the hidden files were not on it: a resolution hides a file it found gone, so
 *   what it reads after that is what the record will say once the plan's removal is applied, though nothing is removed
 *   until then.
 * - `delta.decoded` lists only files a `decoded` action named.
 * - An `accept` action's `role` is not kept: only a rejection carries one.
 * - The messages and `Rejection.text` of a mounted bundle are another repository's content, and are not sanitised here;
 *   the message of a rejection for a set, whatever the file's role, may quote another repository's content too.
 *
 * @internal
 */
export const makeConfigFiles = (): ConfigFilesShape => {
	const held = new Map<string, Held>();
	const accepted = new Set<string>();
	const rejected = new Set<string>();
	const decoded = new Set<string>();
	const removed = new Set<string>();

	const accept = (file: string, text: string, config: OkfitConfig): Held => {
		const previous = held.get(file);
		if (previous !== undefined && previous.text === text && Option.isNone(previous.rejection)) return previous;
		const next: Held = {
			text,
			revision: (previous?.revision ?? 0) + 1,
			answer: { ok: true, config },
			rejection: Option.none(),
			again: false,
		};
		held.set(file, next);
		accepted.add(file);
		return next;
	};

	const reject = (
		role: ConfigRole,
		file: string,
		text: string,
		message: string,
		cause: unknown,
		again: boolean,
	): Held => {
		const previous = held.get(file);
		if (
			previous !== undefined &&
			previous.text === text &&
			Option.isSome(previous.rejection) &&
			previous.rejection.value.message === message
		) {
			return previous;
		}
		const next: Held = {
			text,
			revision: previous?.revision ?? 0,
			answer: previous?.answer.ok ? previous.answer : { ok: false, message, cause },
			rejection: Option.some({
				path: file,
				role,
				text,
				message,
				location: locationOf(cause),
			}),
			again,
		};
		held.set(file, next);
		rejected.add(file);
		return next;
	};

	const remove = (file: string): void => {
		if (held.delete(file)) removed.add(file);
	};

	/** The reads of the record, with the files in `hidden` read as if they were not on it. */
	const readsWithout = (hidden: ReadonlySet<string>): ConfigReads => {
		const recordOf = (file: string): Held | undefined => (hidden.has(file) ? undefined : held.get(file));
		return {
			stage: (role, file) =>
				Effect.gen(function* () {
					const text = yield* readText(file);
					if (Result.isFailure(text)) {
						return {
							_tag: "Gone",
							answer: { ok: false, message: `config file ${file} is not there`, cause: text.failure },
						} as const;
					}
					const record = recordOf(file);
					if (record !== undefined && record.text === text.success && !record.again) {
						return { _tag: "Held", answer: record.answer } as const;
					}
					// The decode read the file itself. If the file moved meanwhile, what it decoded is not the text compared.
					const { answer, text: settled } = yield* decodeWhileSettled(
						file,
						text.success,
						readConfigFile(file).pipe(
							Effect.withSpan("Engine.decodeConfig", { attributes: { "okfit.config.role": role } }),
						),
					);
					if (Option.isNone(settled)) return { _tag: "Moved", answer: record?.answer ?? answer } as const;
					return {
						_tag: "Judged",
						role,
						text: settled.value,
						decode: answer,
						answer: !answer.ok && record !== undefined && record.answer.ok ? record.answer : answer,
					} as const;
				}),
			differs: (file) =>
				Effect.map(readText(file), (text) => {
					const record = recordOf(file);
					return Result.isFailure(text) ? record !== undefined : record === undefined || record.text !== text.success;
				}),
			lastGood: (file) => {
				const answer = recordOf(file)?.answer;
				return answer?.ok ? Option.some(answer.config) : Option.none();
			},
			rejection: (file) => recordOf(file)?.rejection ?? Option.none(),
			states: () =>
				[...held]
					.filter(([path]) => !hidden.has(path))
					.map(([path, record]) => ({
						kind: "config" as const,
						path,
						revision: record.revision,
						rejection: record.rejection,
					})),
		};
	};

	const NOTHING_HIDDEN: ReadonlySet<string> = new Set();

	const apply = (action: ConfigAction): void => {
		switch (action._tag) {
			case "accept":
				accept(action.path, action.text, action.value);
				break;
			case "reject":
				reject(action.role, action.path, action.text, action.message, action.cause, action.setFailure === true);
				break;
			case "remove":
				remove(action.path);
				break;
			case "decoded":
				decoded.add(action.path);
				break;
		}
	};

	return {
		...readsWithout(NOTHING_HIDDEN),
		without: readsWithout,
		apply,
		applyAll: (actions) => {
			for (const action of judgedTogether(actions)) apply(action);
		},
		drain: () => {
			const delta: ConfigDelta = {
				accepted: [...accepted],
				rejected: [...rejected],
				decoded: [...decoded],
				removed: [...removed],
			};
			accepted.clear();
			rejected.clear();
			decoded.clear();
			removed.clear();
			return delta;
		},
	};
};
