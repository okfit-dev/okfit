import { assert, describe, it } from "@effect/vitest";
import type { PublicationEnvelope, SyncResult } from "@okfit/engine";
import { humanClockWarning, humanPublication, humanSync, publicationNotes } from "../../src/render/sync.js";
import { HOSTILE, isCleanLine } from "../utils/picker.js";

const EMPTY_MODE = { selected: true, written: [], unchanged: [], migrated: [], skipped: [] } as const;

const baseResult: SyncResult = {
	bundleRoot: "/repo/okf",
	dryRun: false,
	generated: { ...EMPTY_MODE, written: ["decisions/x"] },
	index: { ...EMPTY_MODE, unchanged: ["modules/index.md"] },
	log: { ...EMPTY_MODE, written: ["log.md"] },
};

describe("humanSync", () => {
	it("renders one reason sentence per SkipReason member (contract §9.2's table)", () => {
		const result: SyncResult = {
			bundleRoot: "/repo/okf",
			dryRun: false,
			generated: {
				selected: true,
				written: [],
				unchanged: [],
				migrated: [],
				skipped: [
					{ id: "a", reason: "untracked" },
					{ id: "b", reason: "dirty" },
					{ id: "c", reason: "unborn" },
					{ id: "d", reason: "generated-missing" },
					{ id: "e", reason: "generated-unsupported" },
					{ id: "f", reason: "integrity-unsupported" },
				],
			},
			index: EMPTY_MODE,
			log: { ...EMPTY_MODE, skipped: [{ id: "log.md", reason: "log-unparseable" }] },
		};
		const lines = humanSync(result).join("\n");
		assert.isTrue(
			lines.includes("skipped a: not tracked by git; add the file to git and commit it, then run okfit sync again"),
		);
		assert.isTrue(lines.includes("skipped b: has uncommitted changes; commit the change, then run okfit sync again"));
		assert.isTrue(lines.includes("the repository has no commits yet"));
		assert.isTrue(lines.includes("has no generated block"));
		assert.isTrue(lines.includes("generated.at is a shape sync cannot edit; edit it by hand"));
		assert.isTrue(lines.includes("integrity is a shape sync cannot edit; edit it by hand"));
		assert.isTrue(lines.includes("log.md could not be parsed; see okfit validate"));
	});

	it("renders the index-unparseable sentence (#512)", () => {
		const lines = humanSync({
			...baseResult,
			index: { ...EMPTY_MODE, skipped: [{ id: "index.md", reason: "index-unparseable" }] },
		});
		assert.include(
			lines,
			"  skipped index.md: could not be read (its frontmatter does not close or does not parse); fix it by hand (see okfit validate), then run okfit sync again",
		);
	});

	it("renders the changed-during-read sentence as transient, never as an escape (#460)", () => {
		const lines = humanSync({
			...baseResult,
			index: { ...EMPTY_MODE, skipped: [{ id: "index.md", reason: "changed-during-read" }] },
		});
		assert.include(
			lines,
			"  skipped index.md: changed while it was read, so it was not rewritten; run okfit sync again",
		);
		assert.isFalse(lines.some((line) => line.includes("symbolic link")));
	});

	it("renders the symlinked sentence for an alias that stays inside the bundle (#534), apart from an escape", () => {
		const lines = humanSync({
			...baseResult,
			generated: { ...EMPTY_MODE, skipped: [{ id: "alias", reason: "symlinked" }] },
		});
		assert.include(
			lines,
			"  skipped alias: is, or sits under, a symbolic link that stays inside the bundle, so it is not read or written; sync never writes through a link, so sync the file it points to",
		);
		assert.isFalse(lines.some((line) => line.includes("leaves the bundle")));
	});

	it("names the two instants of a skipped repair that would revive a verification (#471)", () => {
		const lines = humanSync({
			...baseResult,
			generated: {
				...EMPTY_MODE,
				skipped: [
					{
						id: "a",
						reason: "verified-after-now",
						generatedAt: "2030-06-01T00:00:00Z",
						verifiedAt: "2029-01-01T00:00:00Z",
					},
				],
			},
		});
		assert.include(
			lines,
			"  skipped a: generated.at 2030-06-01T00:00:00Z is later than now, but re-stamping it would make the verification dated 2029-01-01T00:00:00Z count without a re-verification; a human must correct generated.at or that verification",
		);
	});

	it("summarizes a separate migrated total", () => {
		const lines = humanSync({ ...baseResult, generated: { ...EMPTY_MODE, migrated: ["a", "b"] } });
		assert.isTrue(lines.some((l) => l.startsWith("wrote 1, migrated 2, unchanged")));
	});

	it("says a skipped concept's old keys were still renamed when it is also migrated", () => {
		const lines = humanSync({
			...baseResult,
			generated: {
				...EMPTY_MODE,
				migrated: ["a"],
				skipped: [
					{ id: "a", reason: "dirty" },
					{ id: "b", reason: "dirty" },
				],
			},
		});
		assert.include(
			lines,
			"  skipped a: has uncommitted changes; commit the change, then run okfit sync again (its old okfit keys are still renamed)",
		);
		assert.include(lines, "  skipped b: has uncommitted changes; commit the change, then run okfit sync again");
		assert.isTrue(lines.some((l) => l.includes("migrated 1,") && l.includes("skipped 2")));
	});

	it("says would-be-renamed on a dry run", () => {
		const lines = humanSync({
			...baseResult,
			dryRun: true,
			generated: { ...EMPTY_MODE, migrated: ["a"], skipped: [{ id: "a", reason: "dirty" }] },
		});
		assert.include(
			lines,
			"  skipped a: has uncommitted changes; commit the change, then run okfit sync again (its old okfit keys would still be renamed)",
		);
	});

	it("says would write, not wrote, on a dry run's per-file lines, and wrote on a real run (#542)", () => {
		const real = humanSync(baseResult);
		assert.include(real, "  wrote decisions/x");
		assert.include(real, "  wrote log.md");
		assert.notInclude(real.join("\n"), "would write ");
		const dry = humanSync({ ...baseResult, dryRun: true });
		assert.include(dry, "  would write decisions/x");
		assert.include(dry, "  would write log.md");
		assert.isFalse(dry.some((line) => line.startsWith("  wrote ")));
		// The summary line is unchanged.
		assert.include(dry, "would write 2, migrated 0, unchanged 1, skipped 0 (dry run, nothing written)");
	});

	it("says would migrate, not migrated, on a dry run's per-file lines, and migrated on a real run", () => {
		const migrating = { ...baseResult, generated: { ...EMPTY_MODE, migrated: ["decisions/old"] } };
		assert.include(humanSync(migrating), "  migrated decisions/old");
		assert.notInclude(humanSync(migrating).join("\n"), "would migrate");
		const dry = humanSync({ ...migrating, dryRun: true });
		assert.include(dry, "  would migrate decisions/old");
		assert.isFalse(dry.some((line) => line.startsWith("  migrated ")));
	});

	it("names what legacy-key-unsupported refuses, and not a top-level merge key", () => {
		const lines = humanSync({
			...baseResult,
			generated: { ...EMPTY_MODE, skipped: [{ id: "a", reason: "legacy-key-unsupported" }] },
		}).join("\n");
		assert.include(lines, "an alias or a `<<` merge in the old block");
		assert.notInclude(lines, "merge key");
	});

	it("lists migrated ids", () => {
		const lines = humanSync({ ...baseResult, generated: { ...EMPTY_MODE, migrated: ["decisions/old"] } }).join("\n");
		assert.isTrue(lines.includes("migrated decisions/old"));
	});

	it("lists written and unchanged ids per mode", () => {
		const lines = humanSync(baseResult).join("\n");
		assert.isTrue(lines.includes("decisions/x"));
		assert.isTrue(lines.includes("modules/index.md"));
		assert.isTrue(lines.includes("log.md"));
	});
});

describe("humanClockWarning (#509)", () => {
	it("names the count, now and the latest stamp", () => {
		const result: SyncResult = {
			...baseResult,
			clockBehind: { now: "2026-09-10T00:00:00Z", latest: "2030-01-01T00:00:00Z", concepts: ["a", "b"] },
		};
		assert.strictEqual(
			humanClockWarning(result),
			"warning: 2 concept(s) carry a generated.at or commit date more than 5 minutes later than now (2026-09-10T00:00:00Z; the latest is 2030-01-01T00:00:00Z), so this machine's clock may be behind; when sync writes such a concept it re-stamps it to now, or lists it as skipped when re-stamping would make a verification count",
		);
	});

	it("is absent without clockBehind", () => {
		assert.isUndefined(humanClockWarning(baseResult));
	});
});

describe("humanPublication and publicationNotes (#606)", () => {
	const mounted: PublicationEnvelope = {
		id: "publications/p",
		written: true,
		digests: [
			{ path: "../modules/x.md", body: "0123456789abcdef" },
			{ path: "kit:x.md", body: "fedcba9876543210" },
		],
	};

	it("prints a stamped digest, a kept one and a source that was never stamped, each on its line", () => {
		const result: PublicationEnvelope = {
			id: "publications/p",
			written: true,
			digests: [
				{ path: "kit:x.md", body: "0123456789abcdef" },
				{ path: "gone:x.md", body: "fedcba9876543210", state: "not-mounted" },
				{ path: "gone:y.md", state: "not-mounted" },
			],
		};
		assert.deepStrictEqual(humanPublication(result, false), [
			"publication publications/p:",
			"  kit:x.md 0123456789abcdef",
			"  gone:x.md fedcba9876543210 (not mounted, kept)",
			"  gone:y.md (not mounted, never stamped)",
			"restamped publications/p",
		]);
		// one note per source left alone, and none for the stamped one
		assert.deepStrictEqual(publicationNotes(result), [
			'note: source "gone:x.md" of publications/p is not mounted here, so its digest was left as it was',
			'note: source "gone:y.md" of publications/p is not mounted here, so its digest was left as it was',
		]);
	});

	it("has no notes, and the lines it always had, when every source is mounted", () => {
		assert.deepStrictEqual(publicationNotes(mounted), []);
		assert.deepStrictEqual(humanPublication(mounted, false), [
			"publication publications/p:",
			"  ../modules/x.md 0123456789abcdef",
			"  kit:x.md fedcba9876543210",
			"restamped publications/p",
		]);
	});

	it("keeps a hostile path on one clean line, in the lines and in the note", () => {
		const result: PublicationEnvelope = {
			id: "publications/p",
			written: false,
			digests: [
				{ path: `kit:${HOSTILE}.md`, body: "0123456789abcdef" },
				{ path: `gone:${HOSTILE}.md`, body: HOSTILE, state: "not-mounted" },
				{ path: `gone:${HOSTILE}.md`, state: "not-mounted" },
			],
		};
		const lines = humanPublication(result, false);
		const notes = publicationNotes(result);
		assert.lengthOf(lines, 5);
		assert.lengthOf(notes, 2);
		for (const line of [...lines, ...notes]) assert.isTrue(isCleanLine(line), JSON.stringify(line));
		assert.include(notes[0], "gone:evil");
	});
});
