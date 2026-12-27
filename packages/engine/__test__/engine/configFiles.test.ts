import { assert, describe, it } from "@effect/vitest";
import type { ConfigCodecError } from "@effected/config-file";
import { TomlCodec } from "@effected/config-file/toml";
import { MemoryFileSystem } from "@effected/memfs";
import { SpanCapture } from "@effected/plugin/testing";
import { TomlParseError } from "@effected/toml";
import { DiagnosticRange, OkfitConfig } from "@okfit/core";
import { Effect, FileSystem, Option, PlatformError } from "effect";
import { readConfigFile } from "../../src/config/set.js";
import type { ConfigAction, ConfigFilesShape } from "../../src/engine/configFiles.js";
import { stagedActions } from "../../src/engine/configFiles.js";
import { rejectionDiagnostics } from "../../src/engine/render.js";
import { ConfigMalformedError } from "../../src/errors.js";
import { COMPARED, DECODED, makeReadingFiles, watchedVolume } from "../utils/configFiles.js";

const PATH = "/repo/okfit.toml";
const GOOD = '[lint]\nbroken_links = "warn"\n';
const OTHER_GOOD = '[lint]\nbroken_links = "info"\n';
const BAD = "[lint\n";
const SCHEMA_BAD = '[lint]\nbroken_links = "loud"\n';

/** A volume with `PATH` seeded; the program inside one `Effect.provide` shares it. */
const volume = (text: string | undefined = undefined) =>
	MemoryFileSystem.layerWith(text === undefined ? { "/repo/.keep": "" } : { [PATH]: text });

const stateOf = (files: ConfigFilesShape, path = PATH) => files.states().find((state) => state.path === path);

const write = (text: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		yield* fs.writeFileString(PATH, text);
	});

const NO_DELTA = { accepted: [], rejected: [], decoded: [], removed: [] };

/** The failure the kit's TOML codec raises for `text`: a `ConfigCodecError` over a `TomlParseError`. */
const parseFailure = (text: string) => Effect.flip(TomlCodec.parse(text));

/** The kit's first diagnostic of a parse failure: where the parser says the text went wrong. */
const firstDiagnostic = (error: ConfigCodecError) => {
	const inner = error.cause;
	if (!(inner instanceof TomlParseError)) throw new Error("the cause is not a TomlParseError");
	const first = inner.diagnostics[0];
	if (first === undefined) throw new Error("a TomlParseError with no diagnostic");
	return first;
};

describe("config files", () => {
	it.effect("a file that decodes is accepted", () =>
		Effect.gen(function* () {
			const files = makeReadingFiles();
			const answer = yield* files.read("bundle", PATH);
			assert.isTrue(answer.ok);
			assert.deepStrictEqual(files.drain(), { accepted: [PATH], rejected: [], decoded: [PATH], removed: [] });
			const state = stateOf(files);
			assert.strictEqual(state?.kind, "config");
			assert.strictEqual(state?.revision, 1);
			assert.isTrue(Option.isNone(files.rejection(PATH)));
			assert.isTrue(Option.isSome(files.lastGood(PATH)));
		}).pipe(Effect.provide(volume(GOOD))),
	);

	it.effect("a file that fails to parse is rejected and the last good value stays", () =>
		Effect.gen(function* () {
			const files = makeReadingFiles();
			const first = yield* files.read("bundle", PATH);
			files.drain();
			yield* write(BAD);
			const second = yield* files.read("bundle", PATH);
			if (!first.ok || !second.ok) return assert.fail("both reads should answer a config");
			assert.strictEqual(second.config, first.config);
			assert.deepStrictEqual(files.drain(), { accepted: [], rejected: [PATH], decoded: [PATH], removed: [] });
			assert.strictEqual(stateOf(files)?.revision, 1);
			const rejection = Option.getOrThrow(files.rejection(PATH));
			assert.strictEqual(rejection.text, BAD);
			assert.strictEqual(rejection.role, "bundle");
			assert.strictEqual(rejection.path, PATH);
			// The message is the one `ConfigMalformedError` gives the error the kit raised.
			const raised = yield* Effect.flip(OkfitConfig.read(PATH));
			assert.strictEqual(rejection.message, new ConfigMalformedError({ path: PATH, cause: raised }).message);
			const location = Option.getOrThrow(rejection.location);
			assert.isAtLeast(location.offset, 0);
			assert.isAbove(location.length, 0);
			// Non-vacuity: the good value is still the one in force.
			assert.strictEqual(Option.getOrThrow(files.lastGood(PATH)), first.config);
		}).pipe(Effect.provide(volume(GOOD))),
	);

	it.effect("a schema failure has no location", () =>
		Effect.gen(function* () {
			const files = makeReadingFiles();
			yield* files.read("bundle", PATH);
			files.drain();
			yield* write(SCHEMA_BAD);
			yield* files.read("bundle", PATH);
			const rejection = Option.getOrThrow(files.rejection(PATH));
			assert.isTrue(Option.isNone(rejection.location));
			assert.include(rejection.message, "lint.broken_links");
			assert.strictEqual(rejection.text, SCHEMA_BAD);
		}).pipe(Effect.provide(volume(GOOD))),
	);

	it.effect("the same rejected text is not decoded again", () => {
		const watched = watchedVolume({ [PATH]: BAD }, PATH);
		return Effect.gen(function* () {
			const files = makeReadingFiles();
			yield* files.read("project", PATH);
			files.drain();
			const rejected = Option.getOrThrow(files.rejection(PATH));
			assert.strictEqual(watched.reads(), DECODED);
			yield* files.read("project", PATH);
			// Only the text was read to compare it with the record.
			assert.strictEqual(watched.reads(), DECODED + COMPARED);
			assert.deepStrictEqual(files.drain(), NO_DELTA);
			assert.strictEqual(Option.getOrThrow(files.rejection(PATH)), rejected);
			// Control: new text is decoded.
			yield* write(BAD.replace("lint", "lint2"));
			yield* files.read("project", PATH);
			assert.strictEqual(watched.reads(), 2 * DECODED + COMPARED);
		}).pipe(Effect.provide(watched.layer));
	});

	it.effect("the same accepted text is not decoded again", () => {
		const watched = watchedVolume({ [PATH]: GOOD }, PATH);
		return Effect.gen(function* () {
			const files = makeReadingFiles();
			const first = yield* files.read("local", PATH);
			files.drain();
			const second = yield* files.read("local", PATH);
			assert.strictEqual(watched.reads(), DECODED + COMPARED);
			assert.deepStrictEqual(files.drain(), NO_DELTA);
			if (!first.ok || !second.ok) return assert.fail("both reads should answer a config");
			assert.strictEqual(second.config, first.config);
			assert.strictEqual(stateOf(files)?.revision, 1);
			// A rewrite of the same text is still the same text.
			yield* write(GOOD);
			yield* files.read("local", PATH);
			assert.strictEqual(watched.reads(), DECODED + 2 * COMPARED);
			// Control: other text is decoded.
			yield* write(OTHER_GOOD);
			yield* files.read("local", PATH);
			assert.strictEqual(watched.reads(), 2 * DECODED + 2 * COMPARED);
		}).pipe(Effect.provide(watched.layer));
	});

	it.effect("fixing the file clears the rejection", () =>
		Effect.gen(function* () {
			const files = makeReadingFiles();
			yield* files.read("bundle", PATH);
			yield* write(BAD);
			yield* files.read("bundle", PATH);
			assert.isTrue(Option.isSome(files.rejection(PATH)));
			files.drain();
			yield* write(OTHER_GOOD);
			const answer = yield* files.read("bundle", PATH);
			assert.deepStrictEqual(files.drain(), { accepted: [PATH], rejected: [], decoded: [PATH], removed: [] });
			assert.strictEqual(stateOf(files)?.revision, 2);
			assert.isTrue(Option.isNone(files.rejection(PATH)));
			if (!answer.ok) return assert.fail("the fixed file should decode");
			assert.strictEqual(answer.config.lint?.broken_links, "info");
		}).pipe(Effect.provide(volume(GOOD))),
	);

	it.effect("a rejected file with no last good value answers the failed read", () =>
		Effect.gen(function* () {
			const files = makeReadingFiles();
			const answer = yield* files.read("bundle", PATH);
			const direct = yield* readConfigFile(PATH);
			assert.isFalse(answer.ok);
			if (answer.ok || direct.ok) return assert.fail("both reads should fail");
			assert.strictEqual(answer.message, direct.message);
			assert.include(answer.message, `malformed config ${PATH}`);
			const state = stateOf(files);
			assert.strictEqual(state?.revision, 0);
			assert.isTrue(Option.isSome(files.rejection(PATH)));
			assert.isTrue(Option.isNone(files.lastGood(PATH)));
			// A second read of the untouched file answers the same failure without decoding.
			const again = yield* files.read("bundle", PATH);
			assert.deepStrictEqual(again, answer);
		}).pipe(Effect.provide(volume(BAD))),
	);

	it.effect("a file that is gone is a removal", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const files = makeReadingFiles();
			yield* files.read("bundle", PATH);
			yield* write(BAD);
			yield* files.read("bundle", PATH);
			assert.isTrue(Option.isSome(files.rejection(PATH)));
			files.drain();
			yield* fs.remove(PATH);
			const gone = yield* files.read("bundle", PATH);
			// The answer for a file that is not there: a failed read naming it, with the `NotFound` error as its cause.
			if (gone.ok) return assert.fail("a missing file should not answer a config");
			assert.strictEqual(gone.message, `config file ${PATH} is not there`);
			assert.isTrue(PlatformError.isPlatformError(gone.cause));
			assert.strictEqual((gone.cause as PlatformError.PlatformError).reason._tag, "NotFound");
			assert.deepStrictEqual(files.drain(), { accepted: [], rejected: [], decoded: [], removed: [PATH] });
			assert.deepStrictEqual(files.states(), []);
			assert.isTrue(Option.isNone(files.lastGood(PATH)));
			assert.isTrue(Option.isNone(files.rejection(PATH)));

			// The same through a `remove` action.
			yield* write(GOOD);
			yield* files.read("bundle", PATH);
			assert.isTrue(Option.isSome(files.lastGood(PATH)));
			files.drain();
			files.apply({ _tag: "remove", path: PATH });
			assert.deepStrictEqual(files.drain(), { accepted: [], rejected: [], decoded: [], removed: [PATH] });
			assert.deepStrictEqual(files.states(), []);
			assert.isTrue(Option.isNone(files.lastGood(PATH)));

			// A file the component never held is not a removal.
			files.apply({ _tag: "remove", path: "/repo/other.toml" });
			assert.deepStrictEqual(files.drain(), NO_DELTA);
		}).pipe(Effect.provide(volume(GOOD))),
	);

	it.effect("differs sees a change, an appearance and a disappearance, and not a rewrite of the same text", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const files = makeReadingFiles();
			// Not there and never held: nothing differs.
			assert.isFalse(yield* files.differs(PATH));
			// Appeared.
			yield* write(GOOD);
			assert.isTrue(yield* files.differs(PATH));
			yield* files.read("bundle", PATH);
			assert.isFalse(yield* files.differs(PATH));
			// A rewrite of the same text.
			yield* write(GOOD);
			assert.isFalse(yield* files.differs(PATH));
			// Changed.
			yield* write(OTHER_GOOD);
			assert.isTrue(yield* files.differs(PATH));
			yield* files.read("bundle", PATH);
			assert.isFalse(yield* files.differs(PATH));
			// A rejected text is on record too.
			yield* write(BAD);
			assert.isTrue(yield* files.differs(PATH));
			yield* files.read("bundle", PATH);
			assert.isFalse(yield* files.differs(PATH));
			// Vanished.
			yield* fs.remove(PATH);
			assert.isTrue(yield* files.differs(PATH));
		}).pipe(Effect.provide(volume())),
	);

	it.effect("accept and reject record a file something else decoded", () =>
		Effect.gen(function* () {
			const files = makeReadingFiles();
			const value = { extensions: {} } satisfies OkfitConfig;
			files.reject("project", PATH, BAD, "msg", new Error("boom"));
			const rejection = Option.getOrThrow(files.rejection(PATH));
			assert.strictEqual(rejection.role, "project");
			assert.strictEqual(rejection.message, "msg");
			assert.strictEqual(rejection.text, BAD);
			assert.strictEqual(stateOf(files)?.revision, 0);
			assert.isTrue(Option.isNone(files.lastGood(PATH)));
			assert.deepStrictEqual(files.drain(), { accepted: [], rejected: [PATH], decoded: [], removed: [] });

			files.accept("project", PATH, GOOD, value);
			assert.isTrue(Option.isNone(files.rejection(PATH)));
			assert.strictEqual(stateOf(files)?.revision, 1);
			assert.strictEqual(Option.getOrThrow(files.lastGood(PATH)), value);
			assert.deepStrictEqual(files.drain(), { accepted: [PATH], rejected: [], decoded: [], removed: [] });

			// A later rejection keeps the value and the revision.
			files.reject("project", PATH, BAD, "again", new Error("boom"));
			assert.strictEqual(stateOf(files)?.revision, 1);
			assert.strictEqual(Option.getOrThrow(files.lastGood(PATH)), value);
			assert.strictEqual(Option.getOrThrow(files.rejection(PATH)).message, "again");

			// The text on record is the one `differs` compares with: the file there now is not it.
			yield* write(GOOD);
			assert.isTrue(yield* files.differs(PATH));
			files.reject("project", PATH, GOOD, "same text", new Error("boom"));
			assert.isFalse(yield* files.differs(PATH));
		}).pipe(Effect.provide(volume(GOOD))),
	);

	it.effect("a decode emits an Engine.decodeConfig span with a role and no path", () =>
		Effect.gen(function* () {
			const files = makeReadingFiles();
			const { spans } = yield* SpanCapture.run(files.read("local", PATH));
			const decode = spans.filter((span) => span.name === "Engine.decodeConfig");
			assert.strictEqual(decode.length, 1);
			// Positive control: the attribute is there to be read, and it is the only one.
			assert.strictEqual(decode[0]?.attributes.get("okfit.config.role"), "local");
			assert.deepStrictEqual([...(decode[0]?.attributes.keys() ?? [])], ["okfit.config.role"]);
			for (const value of decode[0]?.attributes.values() ?? []) assert.isFalse(String(value).includes(PATH));
			// An unchanged file is not decoded, so it has no span.
			const again = yield* SpanCapture.run(files.read("local", PATH));
			assert.strictEqual(again.spans.filter((span) => span.name === "Engine.decodeConfig").length, 0);
		}).pipe(Effect.provide(volume(GOOD))),
	);

	it("accept and reject of the text on record do nothing", () => {
		const files = makeReadingFiles();
		const value = { extensions: {} } satisfies OkfitConfig;
		const other = { extensions: {} } satisfies OkfitConfig;

		// `accept` of the accepted text: no revision, no listing, the first value stays.
		files.accept("project", PATH, GOOD, value);
		files.drain();
		files.accept("project", PATH, GOOD, other);
		assert.deepStrictEqual(files.drain(), NO_DELTA);
		assert.strictEqual(stateOf(files)?.revision, 1);
		assert.strictEqual(Option.getOrThrow(files.lastGood(PATH)), value);

		// `reject` of a text with the message on record: the rejection keeps its identity, nothing is listed.
		files.reject("project", PATH, BAD, "msg", new Error("boom"));
		files.drain();
		const rejection = Option.getOrThrow(files.rejection(PATH));
		files.reject("project", PATH, BAD, "msg", new Error("again"));
		assert.deepStrictEqual(files.drain(), NO_DELTA);
		assert.strictEqual(Option.getOrThrow(files.rejection(PATH)), rejection);
		assert.strictEqual(stateOf(files)?.revision, 1);

		// Another message for the same text replaces the rejection and lists the path.
		files.reject("project", PATH, BAD, "another message", new Error("again"));
		assert.deepStrictEqual(files.drain(), { accepted: [], rejected: [PATH], decoded: [], removed: [] });
		const replaced = Option.getOrThrow(files.rejection(PATH));
		assert.notStrictEqual(replaced, rejection);
		assert.strictEqual(replaced.message, "another message");

		// `accept` with the rejected text itself still accepts: the rejection clears and the revision moves.
		files.accept("project", PATH, BAD, other);
		assert.deepStrictEqual(files.drain(), { accepted: [PATH], rejected: [], decoded: [], removed: [] });
		assert.isTrue(Option.isNone(files.rejection(PATH)));
		assert.strictEqual(stateOf(files)?.revision, 2);
		assert.strictEqual(Option.getOrThrow(files.lastGood(PATH)), other);
		// Control: once accepted, the same text is again a no-op.
		files.accept("project", PATH, BAD, value);
		assert.deepStrictEqual(files.drain(), NO_DELTA);
	});

	it("the actions of one event are judged against the record before the event", () => {
		const files = makeReadingFiles();
		const value = { extensions: {} } satisfies OkfitConfig;
		const next = { extensions: {} } satisfies OkfitConfig;
		files.accept("bundle", PATH, GOOD, value);
		files.drain();

		// One folder takes the new text and another rejects it: the rejection wins, whichever came first, and keeps the
		// value on record before the event as the last good one.
		const take: ConfigAction = { _tag: "accept", role: "bundle", path: PATH, text: OTHER_GOOD, value: next };
		const refuse = (message: string): ConfigAction => ({
			_tag: "reject",
			role: "bundle",
			path: PATH,
			text: OTHER_GOOD,
			message,
			cause: new Error(message),
			setFailure: true,
		});
		for (const order of [
			[take, refuse("first")],
			[refuse("first"), take],
		]) {
			const revision = stateOf(files)?.revision;
			files.applyAll(order);
			assert.deepStrictEqual(files.drain(), { accepted: [], rejected: [PATH], decoded: [], removed: [] });
			assert.strictEqual(Option.getOrThrow(files.lastGood(PATH)), value);
			assert.strictEqual(Option.getOrThrow(files.rejection(PATH)).message, "first");
			assert.strictEqual(stateOf(files)?.revision, revision);
			files.accept("bundle", PATH, GOOD, value);
			files.drain();
		}

		// Two rejections of one text keep the first message; another event's message still replaces it.
		files.applyAll([refuse("first"), refuse("second")]);
		files.drain();
		assert.strictEqual(Option.getOrThrow(files.rejection(PATH)).message, "first");
		files.applyAll([refuse("later")]);
		assert.strictEqual(Option.getOrThrow(files.rejection(PATH)).message, "later");
	});

	it.effect("without reads the record as if the hidden files were not on it, and writes nothing", () =>
		Effect.gen(function* () {
			const files = makeReadingFiles();
			yield* files.read("bundle", PATH);
			files.drain();
			const hidden = new Set<string>();
			const reads = files.without(hidden);
			assert.isTrue(Option.isSome(reads.lastGood(PATH)));
			assert.isFalse(yield* reads.differs(PATH));
			hidden.add(PATH);
			assert.deepStrictEqual(reads.states(), []);
			assert.isTrue(Option.isNone(reads.lastGood(PATH)));
			assert.isTrue(yield* reads.differs(PATH));
			// The record itself is untouched.
			assert.isTrue(Option.isSome(files.lastGood(PATH)));
			assert.strictEqual(files.states().length, 1);
			assert.deepStrictEqual(files.drain(), NO_DELTA);
		}).pipe(Effect.provide(volume(GOOD))),
	);

	it.effect("a rejected file with no last good value answers the new failure when its text changes", () =>
		Effect.gen(function* () {
			const files = makeReadingFiles();
			const first = yield* files.read("bundle", PATH);
			files.drain();
			yield* write(SCHEMA_BAD);
			const second = yield* files.read("bundle", PATH);
			if (first.ok || second.ok) return assert.fail("both reads should fail");
			// The two failures read differently, so the answer following the new text is observable.
			assert.notStrictEqual(first.message, second.message);
			assert.include(second.message, "lint.broken_links");
			const rejection = Option.getOrThrow(files.rejection(PATH));
			assert.strictEqual(rejection.message, second.message);
			assert.strictEqual(rejection.text, SCHEMA_BAD);
			assert.strictEqual(stateOf(files)?.revision, 0);
			assert.deepStrictEqual(files.drain(), { accepted: [], rejected: [PATH], decoded: [PATH], removed: [] });
		}).pipe(Effect.provide(volume(BAD))),
	);

	it.effect("a file removed and recreated with the text that was on record is decoded again", () => {
		const watched = watchedVolume({ [PATH]: GOOD }, PATH);
		return Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const files = makeReadingFiles();
			yield* files.read("bundle", PATH);
			files.drain();
			yield* fs.remove(PATH);
			yield* files.read("bundle", PATH);
			assert.deepStrictEqual(files.drain(), { accepted: [], rejected: [], decoded: [], removed: [PATH] });
			yield* write(GOOD);
			const answer = yield* files.read("bundle", PATH);
			assert.isTrue(answer.ok);
			// Two decodes, and the one read that found the file gone.
			assert.strictEqual(watched.reads(), 2 * DECODED + COMPARED);
			assert.deepStrictEqual(files.drain(), { accepted: [PATH], rejected: [], decoded: [PATH], removed: [] });
			// A fresh record: the revision starts again.
			assert.strictEqual(stateOf(files)?.revision, 1);
		}).pipe(Effect.provide(watched.layer));
	});

	describe("a file that moves during the decode", () => {
		// A stage reads the file three times when it decodes: the text compared, the decode's own read, and the text again to
		// settle. The change lands in the decode's read, the second of the stage.
		const OVERWRITTEN = '[lint]\nbroken_links = "error"\n';

		it.effect("is not recorded when the file had no record, and is decoded again next time", () => {
			const watched = watchedVolume({ [PATH]: GOOD }, PATH, {
				nth: 2,
				run: (base, read) => base.writeFileString(PATH, OTHER_GOOD).pipe(Effect.andThen(read)),
			});
			return Effect.gen(function* () {
				const files = makeReadingFiles();
				// The text compared is GOOD; the decode sees OTHER_GOOD.
				const answer = yield* files.read("bundle", PATH);
				if (!answer.ok) return assert.fail("the decode should answer a config");
				assert.strictEqual(answer.config.lint?.broken_links, "info");
				assert.deepStrictEqual(files.drain(), { accepted: [], rejected: [], decoded: [PATH], removed: [] });
				assert.deepStrictEqual(files.states(), []);
				assert.isTrue(Option.isNone(files.lastGood(PATH)));
				// The next read sees a file with no record: it decodes and records the settled text.
				const next = yield* files.read("bundle", PATH);
				assert.strictEqual(watched.reads(), 2 * DECODED);
				if (!next.ok) return assert.fail("the settled file should decode");
				assert.strictEqual(next.config.lint?.broken_links, "info");
				assert.deepStrictEqual(files.drain(), { accepted: [PATH], rejected: [], decoded: [PATH], removed: [] });
				assert.strictEqual(stateOf(files)?.revision, 1);
				// Control: with the file settled, the text is on record and is not decoded again.
				yield* files.read("bundle", PATH);
				assert.strictEqual(watched.reads(), 2 * DECODED + COMPARED);
			}).pipe(Effect.provide(watched.layer));
		});

		it.effect("answers what is on record when the file had one, and is decoded again next time", () => {
			// The second stage's decode read is the fifth read of the file.
			const watched = watchedVolume({ [PATH]: GOOD }, PATH, {
				nth: DECODED + 2,
				run: (base, read) => base.writeFileString(PATH, OVERWRITTEN).pipe(Effect.andThen(read)),
			});
			return Effect.gen(function* () {
				const files = makeReadingFiles();
				const first = yield* files.read("bundle", PATH);
				files.drain();
				// The text compared is OTHER_GOOD; the decode sees the `error` text, which settles.
				yield* write(OTHER_GOOD);
				const during = yield* files.read("bundle", PATH);
				if (!first.ok || !during.ok) return assert.fail("both reads should answer a config");
				assert.strictEqual(watched.reads(), 2 * DECODED);
				assert.strictEqual(during.config, first.config);
				assert.deepStrictEqual(files.drain(), { accepted: [], rejected: [], decoded: [PATH], removed: [] });
				assert.strictEqual(stateOf(files)?.revision, 1);
				// The next read decodes the settled text and records it.
				const next = yield* files.read("bundle", PATH);
				assert.strictEqual(watched.reads(), 3 * DECODED);
				if (!next.ok) return assert.fail("the settled file should decode");
				assert.strictEqual(next.config.lint?.broken_links, "error");
				assert.deepStrictEqual(files.drain(), { accepted: [PATH], rejected: [], decoded: [PATH], removed: [] });
				assert.strictEqual(stateOf(files)?.revision, 2);
			}).pipe(Effect.provide(watched.layer));
		});

		it.effect("is not recorded when the file is gone, and the next read records the removal", () => {
			// The second stage's decode reads the file, which is then removed before the text is read a third time.
			const watched = watchedVolume({ [PATH]: GOOD }, PATH, {
				nth: DECODED + 2,
				run: (base, read) => read.pipe(Effect.tap(() => base.remove(PATH))),
			});
			return Effect.gen(function* () {
				const files = makeReadingFiles();
				const first = yield* files.read("bundle", PATH);
				files.drain();
				yield* write(OTHER_GOOD);
				const during = yield* files.read("bundle", PATH);
				if (!first.ok || !during.ok) return assert.fail("both reads should answer a config");
				assert.strictEqual(during.config, first.config);
				assert.deepStrictEqual(files.drain(), { accepted: [], rejected: [], decoded: [PATH], removed: [] });
				assert.strictEqual(stateOf(files)?.revision, 1);
				// The next read finds nothing there and records the removal.
				yield* files.read("bundle", PATH);
				assert.deepStrictEqual(files.drain(), { accepted: [], rejected: [], decoded: [], removed: [PATH] });
			}).pipe(Effect.provide(watched.layer));
		});
	});

	describe("a filesystem failure other than not-there", () => {
		const denied = PlatformError.systemError({
			_tag: "PermissionDenied",
			module: "FileSystem",
			method: "readFileString",
			pathOrDescriptor: PATH,
		});
		/** A volume whose text read of `PATH` fails once `broken.on` is set. */
		const faulty = (broken: { on: boolean }) =>
			MemoryFileSystem.layerWith(
				{ [PATH]: GOOD },
				{ faults: { readFileString: (file) => (broken.on && file === PATH ? Effect.fail(denied) : undefined) } },
			);

		it.effect("fails read and differs with that error and records nothing", () => {
			const broken = { on: false };
			return Effect.gen(function* () {
				const files = makeReadingFiles();
				// Control: the same volume reads while the fault is off.
				assert.isTrue((yield* files.read("bundle", PATH)).ok);
				files.drain();
				broken.on = true;
				const read = yield* Effect.flip(files.read("bundle", PATH));
				assert.strictEqual(read, denied);
				const differs = yield* Effect.flip(files.differs(PATH));
				assert.strictEqual(differs, denied);
				// Nothing was dropped: the file is still held, not removed.
				assert.deepStrictEqual(files.drain(), NO_DELTA);
				assert.strictEqual(stateOf(files)?.revision, 1);
				assert.isTrue(Option.isSome(files.lastGood(PATH)));
			}).pipe(Effect.provide(faulty(broken)));
		});

		it.effect("fails read with the error of the decode's own read", () => {
			// The text compared reads; the decode's read, the second, is refused.
			const watched = watchedVolume({ [PATH]: GOOD }, PATH, { nth: 2, run: () => Effect.fail(denied) });
			return Effect.gen(function* () {
				const files = makeReadingFiles();
				const failure = yield* Effect.flip(files.read("bundle", PATH));
				assert.strictEqual(failure, denied);
				assert.deepStrictEqual(files.states(), []);
				assert.deepStrictEqual(files.drain(), NO_DELTA);
			}).pipe(Effect.provide(watched.layer));
		});
	});
});

describe("staging a file", () => {
	it.effect("stage records and lists nothing, whatever it found", () =>
		Effect.gen(function* () {
			const files = makeReadingFiles();
			const staged = yield* files.stage("bundle", PATH);
			assert.strictEqual(staged._tag, "Judged");
			assert.deepStrictEqual(files.states(), []);
			assert.deepStrictEqual(files.drain(), NO_DELTA);
			// Nothing was recorded, so the same file is judged again; only applying the actions records it.
			assert.strictEqual((yield* files.stage("bundle", PATH))._tag, "Judged");
			for (const action of stagedActions(PATH, staged, { _tag: "Stands" })) files.apply(action);
			assert.deepStrictEqual(files.drain(), { accepted: [PATH], rejected: [], decoded: [PATH], removed: [] });
			assert.strictEqual((yield* files.stage("bundle", PATH))._tag, "Held");
		}).pipe(Effect.provide(volume(GOOD))),
	);

	it.effect("the actions of a staged file follow its fate", () =>
		Effect.gen(function* () {
			const files = makeReadingFiles();
			const good = yield* files.stage("bundle", PATH);
			const set = new Error("set");
			assert.deepStrictEqual(
				stagedActions(PATH, good, { _tag: "Stands" }).map((action) => action._tag),
				["decoded", "accept"],
			);
			const rejected = stagedActions(PATH, good, { _tag: "RejectedForSet", message: "no set", cause: set });
			assert.deepStrictEqual(
				rejected.map((action) => action._tag),
				["decoded", "reject"],
			);
			const [, reject] = rejected;
			assert.isTrue(reject?._tag === "reject" && reject.setFailure === true && reject.message === "no set");
			// A file that belongs to no set in force is only listed as decoded.
			assert.deepStrictEqual(stagedActions(PATH, good, { _tag: "Dropped" }), [{ _tag: "decoded", path: PATH }]);
		}).pipe(Effect.provide(volume(GOOD))),
	);

	it.effect("a text that failed to decode is rejected for itself, whatever the set does", () =>
		Effect.gen(function* () {
			const files = makeReadingFiles();
			const bad = yield* files.stage("bundle", PATH);
			for (const fate of [
				{ _tag: "Stands" },
				{ _tag: "RejectedForSet", message: "no set", cause: new Error("set") },
			] as const) {
				const actions = stagedActions(PATH, bad, fate);
				assert.deepStrictEqual(
					actions.map((action) => action._tag),
					["decoded", "reject"],
				);
				const [, reject] = actions;
				assert.isTrue(
					reject?._tag === "reject" && reject.setFailure === undefined && reject.message.includes("malformed"),
				);
			}
			assert.deepStrictEqual(stagedActions(PATH, bad, { _tag: "Dropped" }), [{ _tag: "decoded", path: PATH }]);
		}).pipe(Effect.provide(volume(BAD))),
	);

	it.effect("a text rejected for the set it makes is judged again, and a text rejected for itself is not", () => {
		const watched = watchedVolume({ [PATH]: GOOD }, PATH);
		return Effect.gen(function* () {
			const files = makeReadingFiles();
			const value = { extensions: {} } satisfies OkfitConfig;
			files.accept("bundle", PATH, GOOD, value);
			// The same text, rejected because the set around it cannot exist: the mark makes the next stage decode it.
			files.apply({
				_tag: "reject",
				role: "bundle",
				path: PATH,
				text: GOOD,
				message: "no set",
				cause: new Error("set"),
				setFailure: true,
			});
			const again = yield* files.stage("bundle", PATH);
			assert.strictEqual(again._tag, "Judged");
			assert.strictEqual(watched.reads(), DECODED);
			// Accepting it clears the rejection and the mark: the text is on record and is not decoded again.
			for (const action of stagedActions(PATH, again, { _tag: "Stands" })) files.apply(action);
			assert.isTrue(Option.isNone(files.rejection(PATH)));
			assert.strictEqual((yield* files.stage("bundle", PATH))._tag, "Held");
			assert.strictEqual(watched.reads(), DECODED + COMPARED);

			// Control: a rejection for the text itself carries no mark, so the same text is not decoded again.
			files.reject("bundle", PATH, GOOD, "itself", new Error("decode"));
			assert.strictEqual((yield* files.stage("bundle", PATH))._tag, "Held");
			assert.strictEqual(watched.reads(), DECODED + 2 * COMPARED);
		}).pipe(Effect.provide(watched.layer));
	});

	it.effect("a file that is not there stages as gone, and its fate is a removal", () =>
		Effect.gen(function* () {
			const files = makeReadingFiles();
			files.accept("bundle", PATH, GOOD, { extensions: {} } satisfies OkfitConfig);
			files.drain();
			const staged = yield* files.stage("bundle", PATH);
			assert.strictEqual(staged._tag, "Gone");
			assert.isFalse(staged.answer.ok);
			// Staging removed nothing.
			assert.strictEqual(files.states().length, 1);
			for (const fate of [{ _tag: "Stands" }, { _tag: "Dropped" }] as const) {
				assert.deepStrictEqual(stagedActions(PATH, staged, fate), [{ _tag: "remove", path: PATH }]);
			}
		}).pipe(Effect.provide(volume())),
	);
});

describe("a rejection as a diagnostic", () => {
	const FILE_START = DiagnosticRange.make({ offset: 0, length: 0, line: 0, character: 0 });

	it.effect("a rejection renders as one diagnostic on the file", () =>
		Effect.gen(function* () {
			const files = makeReadingFiles();
			const text = "a = 1\n[lint\n";
			const cause = yield* parseFailure(text);
			files.reject("bundle", PATH, text, "bad toml", cause);
			files.reject("project", "/repo/p.toml", text, "bad project", cause);
			files.reject("local", "/repo/l.toml", text, "bad local", new Error("no position"));

			// The expectation is built from the kit's own diagnostic, not from this component.
			const diagnostic = firstDiagnostic(cause);
			assert.strictEqual(diagnostic.line, 1);

			const bundle = rejectionDiagnostics(files.rejection(PATH), "error");
			assert.deepStrictEqual(bundle, [
				{
					source: "core.lint",
					file: PATH,
					code: "bundle-config-invalid",
					severity: "error",
					message: "bad toml",
					range: DiagnosticRange.fromOffset(text, diagnostic.offset, diagnostic.length),
				},
			]);
			assert.isAbove(diagnostic.length, 0);

			const project = rejectionDiagnostics(files.rejection("/repo/p.toml"), "error");
			assert.strictEqual(project[0]?.code, "config-invalid");
			assert.strictEqual(project[0]?.severity, "error");
			assert.strictEqual(project[0]?.file, "/repo/p.toml");
			assert.strictEqual(project[0]?.source, "core.lint");

			// No position from the parser: the same fallback range the session gives a range-less finding.
			const local = rejectionDiagnostics(files.rejection("/repo/l.toml"), "error");
			assert.strictEqual(local[0]?.code, "config-invalid");
			assert.deepStrictEqual(local[0]?.range, FILE_START);

			assert.deepStrictEqual(rejectionDiagnostics(Option.none(), "error"), []);
		}),
	);

	it.effect("a rendered range is core's range for the parser's own offset and length, whatever the line ending", () =>
		Effect.gen(function* () {
			for (const text of ["[lint\nx = 1\n", "[lint\r\nx = 1\r\n", "[lint"]) {
				const files = makeReadingFiles();
				const cause = yield* parseFailure(text);
				const diagnostic = firstDiagnostic(cause);
				files.reject("project", PATH, text, "bad toml", cause);
				const [rendered] = rejectionDiagnostics(files.rejection(PATH), "error");
				const label = JSON.stringify(text);
				// Non-vacuity: the parser reports a failure with a length, which the range must keep.
				assert.isAbove(diagnostic.length, 0, label);
				assert.deepStrictEqual(
					rendered?.range,
					DiagnosticRange.fromOffset(text, diagnostic.offset, diagnostic.length),
					label,
				);
				assert.strictEqual(rendered?.range?.length, diagnostic.length, label);
			}
		}),
	);
});
