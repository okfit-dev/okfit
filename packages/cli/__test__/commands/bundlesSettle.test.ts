import { readFileSync } from "node:fs";
import { assert, describe, it } from "@effect/vitest";
import type { SettleOutcome, SettleReport } from "@okfit/engine";
import { REASONS, REASON_NEXT } from "@okfit/engine";
import { Effect, Option, Schema } from "effect";
import { bundlesCommand, bundlesSettleCommand, settleUsage } from "../../src/commands/bundles.js";
import { SettleEnvelope, humanSettle, settleEnvelope, settleExitCode } from "../../src/render/settle.js";
import { nameOf } from "../utils/params.js";
import { EVERY_OUTCOME, hasControl, settled } from "../utils/settle.js";

const out = (reports: ReadonlyArray<SettleReport>) => humanSettle(reports).stdout;
const err = (reports: ReadonlyArray<SettleReport>) => humanSettle(reports).stderr;

/** The document a reader of `--format json` sees: it must round-trip through its own schema. */
const documentOf = (reports: ReadonlyArray<SettleReport>) => {
	const envelope = settleEnvelope(reports);
	const encoded = JSON.parse(JSON.stringify(Schema.encodeSync(SettleEnvelope)(envelope)));
	Schema.decodeUnknownSync(SettleEnvelope)(encoded);
	return encoded as {
		checkouts: ReadonlyArray<Record<string, unknown> & { outcomes?: ReadonlyArray<Record<string, unknown>> }>;
	};
};

const needsResolution = (over: Partial<Extract<SettleOutcome, { _tag: "NeedsResolution" }>> = {}): SettleOutcome => ({
	_tag: "NeedsResolution",
	topic: "fix-a",
	pr: 12,
	reason: REASONS.conflict,
	paths: ["alpha/idea.md", "beta/other.md"],
	check: Option.none(),
	...over,
});

describe("bundlesSettleCommand", () => {
	it("is a subcommand of bundles with the documented flags", () => {
		assert.include(
			bundlesCommand.subcommands.flatMap((group) => group.commands.map((command) => command.name)),
			"settle",
		);
		const config = (bundlesSettleCommand as unknown as { config: { flags: ReadonlyArray<unknown> } }).config;
		const flags = config.flags.map((flag) => nameOf(flag));
		for (const name of ["check", "remote-only", "drop", "restore", "root", "config", "no-local"])
			assert.include(flags, name);
		assert.notInclude(flags, "token");
	});

	it("the help says --drop also takes out a commit left behind with no entry", () => {
		assert.include(
			bundlesSettleCommand.description,
			"or takes out a commit an earlier update left behind with no entry; the change is saved as a patch when it has a commit",
		);
	});
});

describe("settleUsage", () => {
	const usage = (over: Partial<Parameters<typeof settleUsage>[0]> = {}) =>
		Effect.flip(settleUsage({ check: false, remoteOnly: false, drop: [], names: [], ...over }));

	it.effect("refuses --check with --remote-only", () =>
		Effect.gen(function* () {
			const error = yield* usage({ check: true, remoteOnly: true });
			assert.include(error.message, "--check");
			assert.include(error.message, "--remote-only");
		}),
	);

	it.effect("refuses --drop with --check or --remote-only", () =>
		Effect.gen(function* () {
			assert.include((yield* usage({ check: true, drop: ["fix-a"], names: ["kb"] })).message, "--drop");
			assert.include((yield* usage({ remoteOnly: true, drop: ["fix-a"], names: ["kb"] })).message, "--drop");
		}),
	);

	it.effect("refuses --drop without exactly one checkout", () =>
		Effect.gen(function* () {
			assert.include((yield* usage({ drop: ["fix-a"], names: [] })).message, "exactly one checkout");
			assert.include((yield* usage({ drop: ["fix-a"], names: ["a", "b"] })).message, "exactly one checkout");
		}),
	);

	it.effect("refuses a --drop value that is neither a topic nor '#n'", () =>
		Effect.gen(function* () {
			const error = yield* usage({ drop: ["Fix A"], names: ["kb"] });
			assert.include(error.message, "--drop");
			assert.include(error.message, "'#12'");
			assert.notInclude((yield* usage({ drop: ["#0"], names: ["kb"] })).message, "undefined");
		}),
	);

	it.effect("refuses --restore on the terms of --drop, and any value but a topic", () =>
		Effect.gen(function* () {
			const restore = (value: string, over: Partial<Parameters<typeof settleUsage>[0]> = {}) =>
				usage({ restore: Option.some(value), names: ["kb"], ...over });
			assert.include((yield* restore("fix-a", { check: true })).message, "leave out --check and --remote-only");
			assert.include((yield* restore("fix-a", { remoteOnly: true })).message, "leave out --check and --remote-only");
			assert.include((yield* restore("fix-a", { names: [] })).message, "exactly one checkout");
			assert.include((yield* restore("fix-a", { names: ["a", "b"] })).message, "exactly one checkout");
			for (const bad of ["Fix A", "#2", ""]) assert.include((yield* restore(bad)).message, "is not a topic", bad);
			const accepted = { check: false, remoteOnly: false, drop: [], names: ["kb"], restore: Option.some("fix-a") };
			assert.strictEqual(yield* settleUsage(accepted), "foreground");
		}),
	);

	it.effect("accepts a plain run, each mode, and a drop of one checkout by topic or position", () =>
		Effect.gen(function* () {
			const ok = (input: Parameters<typeof settleUsage>[0]) => settleUsage(input);
			assert.deepStrictEqual(yield* ok({ check: false, remoteOnly: false, drop: [], names: [] }), "foreground");
			assert.deepStrictEqual(yield* ok({ check: true, remoteOnly: false, drop: [], names: ["kb"] }), "check");
			assert.deepStrictEqual(yield* ok({ check: false, remoteOnly: true, drop: [], names: [] }), "remote-only");
			assert.deepStrictEqual(
				yield* ok({ check: false, remoteOnly: false, drop: ["fix-a", "#2"], names: ["kb"] }),
				"foreground",
			);
		}),
	);
});

describe("settleExitCode", () => {
	it("is 0 for landed, repaired, requeued, waiting, withdrawn, needs-foreground, dropped, busy and nothing", () => {
		for (const outcome of EVERY_OUTCOME.filter((o) => o._tag !== "NeedsResolution" && o._tag !== "Failed")) {
			assert.strictEqual(settleExitCode([settled([outcome])]), 0, outcome._tag);
		}
		assert.strictEqual(settleExitCode([{ _tag: "Busy", checkout: "kb" }]), 0);
		assert.strictEqual(settleExitCode([]), 0);
		assert.strictEqual(settleExitCode([settled([])]), 0);
	});

	it("is 1 for needs-resolution and for a failed step, a drop miss included", () => {
		assert.strictEqual(settleExitCode([settled([needsResolution()])]), 1);
		assert.strictEqual(settleExitCode([settled([{ _tag: "Failed", topic: "", operation: "drop", message: "m" }])]), 1);
		assert.strictEqual(settleExitCode([settled([{ _tag: "Failed", topic: "x", operation: "push", message: "m" }])]), 1);
	});

	it("is 64 for a refusal, and the refusal wins over a failure", () => {
		const refused: SettleReport = { _tag: "Refused", checkout: "a", code: "no-token", message: "no" };
		assert.strictEqual(settleExitCode([refused]), 64);
		assert.strictEqual(settleExitCode([settled([needsResolution()]), refused]), 64);
		assert.strictEqual(settleExitCode([refused, settled([needsResolution()])]), 64);
	});
});

describe("humanSettle", () => {
	it("says nothing in flight, on stdout, when there is no report", () => {
		assert.deepStrictEqual(humanSettle([]), { stdout: ["nothing in flight"], stderr: [] });
	});

	it("prints one line per outcome", () => {
		assert.deepStrictEqual(out([settled([{ _tag: "Landed", topic: "fix-a", pr: 12 }])]), [
			"kb: landed fix-a (#12): merged; the change is on the followed branch",
		]);
		assert.deepStrictEqual(out([settled([{ _tag: "Repaired", topic: "fix-a", pr: 12 }])]), [
			"kb: repaired fix-a (#12): rebuilt on the followed branch and pushed",
		]);
		assert.deepStrictEqual(out([settled([{ _tag: "Requeued", topic: "fix-a", pr: 12 }])]), [
			"kb: requeued fix-a (#12): asked GitHub to merge it again",
		]);
		const waiting = (on: "queue" | "checks" | "approval") =>
			out([settled([{ _tag: "Waiting", topic: "fix-a", pr: 12, on }])]);
		assert.deepStrictEqual(waiting("queue"), ["kb: waiting fix-a (#12): in the merge queue"]);
		assert.deepStrictEqual(waiting("checks"), ["kb: waiting fix-a (#12): for its required checks"]);
		assert.deepStrictEqual(waiting("approval"), ["kb: waiting fix-a (#12): for a review"]);
	});

	it("restored names the files and the submit that comes next; nothing to restore says so", () => {
		const restored = (paths: ReadonlyArray<string>): SettleOutcome => ({
			_tag: "Restored",
			topic: "fix-a",
			pr: 12,
			paths,
			conflicted: [],
		});
		assert.deepStrictEqual(out([settled([restored(["alpha/idea.md"])])]), [
			"kb: restored fix-a (#12): what the pull request changes is back in alpha/idea.md; check it before you submit",
			'  next: okfit bundles submit kb --topic fix-a --title "<text>"',
		]);
		assert.include(
			out([settled([restored([])])])[0] ?? "",
			"kb: nothing to restore fix-a (#12): the files hold the pull request's whole change",
		);
	});

	it("needs-resolution: the reason, the paths and the exact next command", () => {
		assert.deepStrictEqual(out([settled([needsResolution()])]), [
			"kb: needs-resolution fix-a (#12)",
			`  reason: ${REASONS.conflict}`,
			"  files: alpha/idea.md, beta/other.md",
			'  next: okfit bundles submit kb --topic fix-a --title "<text>"',
		]);
	});

	it("needs-resolution names a failed check", () => {
		const lines = out([
			settled([needsResolution({ reason: REASONS.checkFailed, paths: [], check: Option.some("ci / test") })]),
		]);
		assert.include(lines, "  check: ci / test");
		assert.notInclude(lines.join("\n"), "files:");
	});

	it("needs-resolution names the next command its next word gives, for every reason, and never the other", () => {
		for (const key of Object.keys(REASONS) as Array<keyof typeof REASONS>) {
			const reason = REASONS[key];
			const lines = out([settled([needsResolution({ reason })])]).join("\n");
			const json = documentOf([settled([needsResolution({ reason })])]).checkouts[0]?.outcomes?.[0];
			const next = REASON_NEXT[key];
			assert.strictEqual(json?.next, next, key);
			const submitLine = '  next: okfit bundles submit kb --topic fix-a --title "<text>"';
			const dropLine = "  next: okfit bundles settle kb --drop fix-a";
			if (next === "submit") {
				assert.include(lines, submitLine, key);
				assert.notInclude(lines, dropLine, key);
			} else if (next === "drop") {
				assert.include(lines, dropLine, key);
				assert.notInclude(lines, "bundles submit", key);
			} else {
				assert.notInclude(lines, submitLine, key);
				assert.notInclude(lines, dropLine, key);
			}
		}
	});

	it("every JSON row carries next, one of the four words", () => {
		const rows = documentOf([settled(EVERY_OUTCOME)]).checkouts[0]?.outcomes ?? [];
		assert.isAbove(rows.length, 0);
		for (const row of rows) assert.include(["submit", "drop", "settle", "none"], row.next, JSON.stringify(row));
		const byStatus = Object.fromEntries(rows.map((row) => [row.status, row.next]));
		assert.strictEqual(byStatus.landed, "none");
		assert.strictEqual(byStatus["needs-foreground"], "settle");
		assert.strictEqual(byStatus.failed, "settle");
	});

	it("an entry whose topic is not a topic is dropped by position, never submitted", () => {
		const lines = out([settled([needsResolution({ topic: "#2", reason: REASONS.badEntry })])]);
		assert.notInclude(lines.join("\n"), "bundles submit");
		assert.include(lines.join("\n"), "okfit bundles settle kb --drop '#2'");
	});

	it("withdrawn names the patch relative to the checkout", () => {
		assert.deepStrictEqual(
			out([settled([{ _tag: "Withdrawn", topic: "fix-a", pr: 12, patch: "okfit-settle/fix-a-12.patch" }])]),
			[
				"kb: withdrawn fix-a (#12): the pull request was closed; its change is saved as .git/okfit-settle/fix-a-12.patch",
			],
		);
	});

	it("needs-foreground names the command, and says why for finish and sign", () => {
		const line = (action: "land" | "resolve" | "withdraw" | "sign" | "finish") =>
			out([settled([{ _tag: "NeedsForeground", topic: "fix-a", pr: 12, action }])]).join("\n");
		for (const action of ["land", "resolve", "withdraw", "sign", "finish"] as const) {
			assert.include(line(action), "  next: okfit bundles settle kb", action);
		}
		assert.include(line("finish"), "an earlier update's checkout move is unfinished");
		assert.include(line("sign"), "needs a signature okfit could not make in the background");
	});

	it("a failed step prints its operation on stdout and its message on stderr only", () => {
		const reports = [settled([{ _tag: "Failed", topic: "fix-a", operation: "push", message: "git said: boom" }])];
		assert.deepStrictEqual(out(reports), ["kb: failed fix-a (push)", "  next: okfit bundles settle kb"]);
		assert.deepStrictEqual(err(reports), ["kb: failed fix-a (push): git said: boom"]);
		const miss = [settled([{ _tag: "Failed", topic: "", operation: "drop", message: REASONS.dropMiss }])];
		assert.deepStrictEqual(out(miss), ["kb: failed (drop)"]);
	});

	it("dropped says the pull request was left open and where the patch was saved", () => {
		assert.deepStrictEqual(
			out([settled([{ _tag: "Dropped", topic: "fix-a", patch: Option.some("okfit-settle/fix-a.patch") }])]),
			["kb: dropped fix-a: the pull request was left open; its change is saved as .git/okfit-settle/fix-a.patch"],
		);
		assert.deepStrictEqual(out([settled([{ _tag: "Dropped", topic: "fix-a", patch: Option.none() }])]), [
			"kb: dropped fix-a: the pull request was left open",
		]);
	});

	it("dropped with nothing saved says so, in text and JSON; a plain drop has no such key", () => {
		const lost = settled([{ _tag: "Dropped", topic: "fix-a", patch: Option.none(), unsaved: true }]);
		assert.deepStrictEqual(out([lost]), [
			"kb: dropped fix-a: the pull request was left open; its commit could not be read, so nothing was saved",
		]);
		assert.isTrue(documentOf([lost]).checkouts[0]?.outcomes?.[0]?.unsaved);
		const plain = settled([{ _tag: "Dropped", topic: "fix-a", patch: Option.none() }]);
		assert.notProperty(documentOf([plain]).checkouts[0]?.outcomes?.[0], "unsaved");
		assert.notProperty(documentOf([plain]).checkouts[0]?.outcomes?.[0], "from");
		assert.strictEqual(settleExitCode([lost]), 0);
	});

	it("dropped with a patch from a commit okfit did not make names that commit", () => {
		const from = "a".repeat(40);
		const report = settled([{ _tag: "Dropped", topic: "fix-a", patch: Option.some("okfit-settle/fix-a.patch"), from }]);
		assert.deepStrictEqual(out([report]), [
			"kb: dropped fix-a: the pull request was left open; its change is saved as .git/okfit-settle/fix-a.patch, read from commit aaaaaaaaaaaa, which okfit did not make: check that it is yours",
		]);
		assert.strictEqual(documentOf([report]).checkouts[0]?.outcomes?.[0]?.from, from);
	});

	it("the two record reasons print, with a drop as the next step", () => {
		for (const reason of [REASONS.untrustedCommit, REASONS.orphanCommit]) {
			const report = settled([needsResolution({ reason, paths: [], pr: 0 })]);
			assert.include(out([report]).join("\n"), reason);
			assert.strictEqual(documentOf([report]).checkouts[0]?.outcomes?.[0]?.next, "drop");
		}
	});

	it("busy says another okfit run holds the checkout", () => {
		assert.deepStrictEqual(out([{ _tag: "Busy", checkout: "kb" }]), [
			"kb: busy: another okfit run holds this checkout",
		]);
	});

	it("a refusal prints its code on stdout and its message on stderr; no checkout name when there is none", () => {
		const named: SettleReport = { _tag: "Refused", checkout: "kb", code: "no-token", message: "no GitHub token" };
		assert.deepStrictEqual(humanSettle([named]), {
			stdout: ["kb: refused (no-token)"],
			stderr: ["kb: refused (no-token): no GitHub token"],
		});
		const nameless: SettleReport = {
			_tag: "Refused",
			checkout: "",
			code: "drop-needs-one-checkout",
			message: REASONS.dropNeedsOne,
		};
		assert.deepStrictEqual(humanSettle([nameless]), {
			stdout: ["refused (drop-needs-one-checkout)"],
			stderr: [`refused (drop-needs-one-checkout): ${REASONS.dropNeedsOne}`],
		});
	});

	it("lists saved patches and leftover ones separately, the leftover ones with no command", () => {
		const lines = out([
			settled([], {
				saved: ["okfit-settle/a.patch"],
				leftover: ["okfit-settle/old.patch"],
			}),
		]);
		assert.deepStrictEqual(lines, [
			"kb: saved by this run: .git/okfit-settle/a.patch (git apply <path> from the checkout to take it back, then delete the file)",
			"kb: backups left behind: .git/okfit-settle/old.patch (may hold edits that are not in the checkout; okfit keeps these files until you delete them)",
		]);
	});

	it("a backup whose name holds a topic is listed with it; one without is listed as before", () => {
		const tip = "a".repeat(40);
		const lines = out([
			settled([], {
				saved: [`okfit-settle/unsubmitted-fix-b-${tip}.patch`],
				leftover: [`okfit-settle/unsubmitted-${tip}.patch`, `okfit-settle/unsubmitted-fix-a-${tip}.patch`],
			}),
		]);
		assert.deepStrictEqual(lines, [
			`kb: saved by this run: .git/okfit-settle/unsubmitted-fix-b-${tip}.patch for fix-b (git apply <path> from the checkout to take it back, then delete the file)`,
			`kb: backups left behind: .git/okfit-settle/unsubmitted-${tip}.patch, .git/okfit-settle/unsubmitted-fix-a-${tip}.patch for fix-a (may hold edits that are not in the checkout; okfit keeps these files until you delete them)`,
		]);
	});

	it("nothing in flight but a backup left behind: that one line, exit 0", () => {
		const report = settled([], { leftover: ["okfit-settle/old.patch"] });
		assert.deepStrictEqual(humanSettle([report]), {
			stdout: [
				"kb: backups left behind: .git/okfit-settle/old.patch (may hold edits that are not in the checkout; okfit keeps these files until you delete them)",
			],
			stderr: [],
		});
		assert.strictEqual(settleExitCode([report]), 0);
	});

	it("unapplied is saved, check it, never lost", () => {
		const text = out([settled([], { unapplied: ["alpha/idea.md"] })]).join("\n");
		assert.include(text, "saved, check it: alpha/idea.md");
		assert.notInclude(text.toLowerCase(), "lost");
	});

	it("names conflicted paths, replaced generated files, the commits behind and pin drift", () => {
		const text = out([
			settled([], {
				conflicted: ["alpha/idea.md"],
				overwrittenGenerated: ["alpha/index.md"],
				behind: 3,
				pinDrift: true,
			}),
		]).join("\n");
		assert.include(text, "kb: conflict markers in: alpha/idea.md");
		assert.include(text, "kb: generated files whose working edits were replaced: alpha/index.md");
		assert.include(text, "kb: 3 commits behind the followed branch");
		assert.include(text, "okfit bundles update kb");
	});

	it("a checkout with nothing to say prints nothing", () => {
		assert.deepStrictEqual(humanSettle([settled([])]), { stdout: [], stderr: [] });
	});

	it("a patch path with a git directory elsewhere uses the directory the caller names", () => {
		const view = { gitDir: () => "<the checkout's git directory>" };
		const lines = humanSettle(
			[settled([{ _tag: "Withdrawn", topic: "fix-a", pr: 12, patch: "okfit-settle/x.patch" }])],
			view,
		).stdout;
		assert.include(lines[0], "<the checkout's git directory>/okfit-settle/x.patch");
	});
});

describe("next: lines, once per checkout", () => {
	const failed = (topic: string): SettleOutcome => ({ _tag: "Failed", topic, operation: "push", message: "boom" });
	const settleLine = "  next: okfit bundles settle kb";
	const nextLines = (lines: ReadonlyArray<string>) => lines.filter((line) => line.startsWith("  next:"));

	it("one command asked for by several outcomes is printed under the last of them", () => {
		assert.deepStrictEqual(out([settled([failed("fix-a"), failed("fix-b"), failed("")])]), [
			"kb: failed fix-a (push)",
			"kb: failed fix-b (push)",
			"kb: failed (push)",
			settleLine,
		]);
	});

	it("different commands are all printed", () => {
		const lines = out([settled([needsResolution({ reason: REASONS.unfinished }), failed("fix-b")])]);
		assert.deepStrictEqual(nextLines(lines), ["  next: okfit bundles settle kb --drop fix-a", settleLine]);
	});

	it("commits of earlier updates left behind share one command that drops them all", () => {
		const orphan = (topic: string) => needsResolution({ topic, reason: REASONS.orphanCommit, paths: [], pr: 0 });
		const lines = out([
			settled([orphan("fix-a"), orphan("#2"), needsResolution({ topic: "fix-c", reason: REASONS.unfinished })]),
		]);
		assert.deepStrictEqual(nextLines(lines), [
			"  next: okfit bundles settle kb --drop fix-a --drop '#2'",
			"  next: okfit bundles settle kb --drop fix-a --drop '#2' --drop fix-c",
		]);
	});

	it("two commits left behind under one topic are named once in the shared command", () => {
		const orphan = needsResolution({ reason: REASONS.orphanCommit, paths: [], pr: 0 });
		assert.deepStrictEqual(nextLines(out([settled([orphan, orphan])])), [
			"  next: okfit bundles settle kb --drop fix-a",
		]);
	});

	it("invalid entries and untrusted commits share it too: one that stays keeps the others from being dropped", () => {
		const row = (topic: string, reason: string) => needsResolution({ topic, reason, paths: [] });
		const lines = out([
			settled([
				row("fix-a", REASONS.badEntry),
				row("#2", REASONS.badEntry),
				row("fix-c", REASONS.untrustedCommit),
				row("fix-d", REASONS.orphanCommit),
			]),
		]);
		assert.deepStrictEqual(nextLines(lines), [
			"  next: okfit bundles settle kb --drop fix-a --drop '#2' --drop fix-c --drop fix-d",
		]);
		const patternless = out([settled([row("fix-a", REASONS.noNamespace), row("fix-b", REASONS.noNamespace)])]);
		assert.deepStrictEqual(nextLines(patternless), ["  next: okfit bundles settle kb --drop fix-a --drop fix-b"]);
	});

	it("an unfinished entry's drop names each of the others too: it never goes while one of them stays", () => {
		const row = (topic: string, reason: string) => needsResolution({ topic, reason, paths: [] });
		const others = [REASONS.orphanCommit, REASONS.badEntry, REASONS.noNamespace, REASONS.untrustedCommit];
		for (const reason of others) {
			const lines = out([settled([row("fix-b", REASONS.unfinished), row("fix-a", reason)])]);
			assert.deepStrictEqual(
				nextLines(lines),
				["  next: okfit bundles settle kb --drop fix-a", "  next: okfit bundles settle kb --drop fix-a --drop fix-b"],
				reason,
			);
		}
	});

	it("the shared drop comes before every other command: none of them works while an entry it names stays", () => {
		const row = (topic: string, reason: string) => needsResolution({ topic, reason, paths: [] });
		const reports = [
			settled([
				row("fix-a", REASONS.unfinished),
				failed("fix-b"),
				row("#3", REASONS.badEntry),
				row("fix-d", REASONS.foreign),
			]),
		];
		const lines = out(reports);
		assert.deepStrictEqual(nextLines(lines), [
			"  next: okfit bundles settle kb --drop '#3'",
			"  next: okfit bundles settle kb --drop '#3' --drop fix-a",
			settleLine,
			"  next: okfit bundles settle kb --drop fix-d",
		]);
		assert.strictEqual(lines[0], "kb: needs-resolution #3 (#12)");
		assert.deepStrictEqual(
			documentOf(reports).checkouts[0]?.outcomes?.map(({ topic }) => topic),
			["fix-a", "fix-b", "#3", "fix-d"],
			"the document keeps the record's order",
		);
	});

	it("each checkout has its own", () => {
		const lines = out([settled([failed("fix-a")]), settled([failed("fix-a")], { checkout: "docs" })]);
		assert.include(lines, settleLine);
		assert.include(lines, "  next: okfit bundles settle docs");
	});

	it("JSON keeps next on every row", () => {
		const rows = documentOf([settled([failed("fix-a"), failed("fix-b")])]).checkouts[0]?.outcomes ?? [];
		assert.deepStrictEqual(
			rows.map((row) => row.next),
			["settle", "settle"],
		);
	});
});

it("both drop refusals keep their code", () => {
	for (const code of ["drop-needs-foreground", "drop-needs-one-checkout"] as const) {
		assert.deepStrictEqual(out([{ _tag: "Refused", checkout: "", code, message: "why" }]), [`refused (${code})`]);
	}
});

describe("settleEnvelope", () => {
	it("is { checkouts: [...] } with a kebab-case status per outcome and per checkout, in snake_case keys", () => {
		const doc = documentOf([
			settled(EVERY_OUTCOME, { behind: 2, pinDrift: true, conflicted: ["a.md"], saved: ["okfit-settle/x.patch"] }),
		]);
		assert.deepStrictEqual(Object.keys(doc), ["schema", "checkouts"]);
		const checkout = doc.checkouts[0] as Record<string, unknown>;
		assert.deepStrictEqual(Object.keys(checkout), [
			"checkout",
			"status",
			"outcomes",
			"behind",
			"pin_drift",
			"on_followed",
			"conflicted",
			"saved",
			"unapplied",
			"leftover",
			"overwritten_generated",
		]);
		assert.strictEqual(checkout.status, "settled");
		assert.deepStrictEqual(
			(checkout.outcomes as ReadonlyArray<{ status: string }>).map((o) => o.status),
			[
				"landed",
				"repaired",
				"requeued",
				"waiting",
				"needs-resolution",
				"withdrawn",
				"needs-foreground",
				"failed",
				"dropped",
				"restored",
			],
		);
	});

	it("put_back is there only when a stopped run's edits came back, in the document and first in the text", () => {
		const report = settled([], { putBack: ["alpha/idea.md", "beta/two words.md"] });
		assert.deepStrictEqual(documentOf([report]).checkouts[0]?.put_back, ["alpha/idea.md", "beta/two words.md"]);
		assert.notProperty(documentOf([settled([])]).checkouts[0], "put_back");
		assert.deepStrictEqual(out([report]), [
			"kb: edits an earlier run had set aside when it stopped are back in: alpha/idea.md, beta/two words.md",
		]);
	});

	it("each outcome carries exactly its own keys, and never a free-form message", () => {
		const rows = (documentOf([settled(EVERY_OUTCOME)]).checkouts[0]?.outcomes ?? []) as ReadonlyArray<
			Record<string, unknown>
		>;
		const keys = rows.map((row) => Object.keys(row));
		assert.deepStrictEqual(keys, [
			["status", "topic", "pr", "next"],
			["status", "topic", "pr", "next"],
			["status", "topic", "pr", "next"],
			["status", "topic", "pr", "on", "next"],
			["status", "topic", "pr", "reason", "paths", "check", "next"],
			["status", "topic", "pr", "patch", "next"],
			["status", "topic", "pr", "action", "next"],
			["status", "topic", "operation", "next"],
			["status", "topic", "patch", "next"],
			["status", "topic", "pr", "paths", "conflicted", "next"],
		]);
		assert.notInclude(JSON.stringify(rows), "boom");
		assert.deepStrictEqual(rows[4], {
			status: "needs-resolution",
			topic: "fix-e",
			next: "submit",
			pr: 16,
			reason: REASONS.checkFailed,
			paths: ["alpha/idea.md"],
			check: "ci / test",
		});
		assert.deepStrictEqual(rows[7], { status: "failed", topic: "fix-h", next: "settle", operation: "push" });
	});

	it("busy and refused rows carry a status, the checkout and (refused) the code, nothing free-form", () => {
		const doc = documentOf([
			{ _tag: "Busy", checkout: "kb" },
			{ _tag: "Refused", checkout: "", code: "drop-needs-one-checkout", message: "secret detail" },
		]);
		assert.deepStrictEqual(doc.checkouts, [
			{ checkout: "kb", status: "busy" },
			{ checkout: "", status: "refused", code: "drop-needs-one-checkout" },
		]);
		assert.notInclude(JSON.stringify(doc), "secret detail");
	});

	it("an empty run is an empty list", () => {
		assert.deepStrictEqual(documentOf([]).checkouts, []);
	});
});

describe("a hostile in-flight record never reaches a renderer's output", () => {
	const ESC = String.fromCharCode(27);
	const hostile: ReadonlyArray<SettleReport> = [
		settled(
			[
				needsResolution({
					topic: `fix${ESC}[31ma\nforged: landed`,
					reason: `a reason\nforged line ${ESC}]8;;http://evil.example\u0007x`,
					paths: [
						`${ESC}[2Jclear\nforged-path`,
						"/Users/victim/secret.md",
						"../../../etc/passwd",
						"C:\\Windows\\win.ini",
					],
					check: Option.some(`ci${ESC}[2J\nforged check ${"x".repeat(200)}`),
				}),
				{ _tag: "Withdrawn", topic: "ok-topic", pr: 3, patch: "/Users/victim/patch\n.patch" },
				{ _tag: "Failed", topic: "ok-topic", operation: `push\nforged ${ESC}[0m`, message: "diagnostic-secret" },
				{ _tag: "Landed", topic: "ok-topic", pr: Number.NaN },
				{
					_tag: "Dropped",
					topic: "ok-topic",
					patch: Option.some("okfit-settle/ok.patch"),
					from: `${ESC}[2J\nforged line`,
				},
			],
			{
				conflicted: [`${ESC}[31mred\nforged`],
				saved: ["/Users/victim/saved.patch"],
				leftover: ["okfit-settle/ok.patch\nforged"],
				unapplied: [`${ESC}[1mx`],
				overwrittenGenerated: ["/abs/index.md"],
			},
		),
		{ _tag: "Refused", checkout: `kb${ESC}[2J\nnamed`, code: "no-token", message: `m\n${ESC}[0m` },
	];

	it("the human renderer prints no escape, no line break inside a line, no absolute path and no forged text", () => {
		const { stdout, stderr } = humanSettle(hostile);
		for (const line of [...stdout, ...stderr]) {
			assert.isFalse(hasControl(line), JSON.stringify(line));
		}
		const text = stdout.join("\n");
		for (const bad of [
			"evil.example",
			"forged: landed",
			"forged line",
			"/Users/victim",
			"/etc/passwd",
			"C:\\Windows",
			"/abs/",
			"diagnostic-secret",
		]) {
			assert.notInclude(text, bad);
		}
		// the stderr detail line may hold diagnostic text, but it is one clean line too
		assert.isTrue(stderr.some((line) => line.includes("diagnostic-secret")));
		// a check name is one line of at most 80 characters
		const check = stdout.find((line) => line.startsWith("  check: ")) ?? "";
		assert.isAtMost(check.length - "  check: ".length, 80);
		assert.include(text, "(invalid topic)");
	});

	it("the JSON renderer carries none of it either", () => {
		const text = JSON.stringify(documentOf(hostile));
		for (const bad of [
			"evil.example",
			"forged: landed",
			"forged line",
			"/Users/victim",
			"/etc/passwd",
			"C:\\\\Windows",
			"/abs/",
			"diagnostic-secret",
		]) {
			assert.notInclude(text, bad);
		}
		assert.notInclude(text, "u001b", "an escape sequence survives as text");
		const doc = documentOf(hostile);
		const first = (doc.checkouts[0]?.outcomes ?? [])[0] as Record<string, unknown>;
		assert.strictEqual(first.topic, "(invalid topic)");
		assert.isAtMost(String(first.check).length, 80);
		assert.strictEqual(first.reason, "(okfit does not recognise the recorded reason)");
		assert.strictEqual(((doc.checkouts[0]?.outcomes ?? [])[3] as Record<string, unknown>).pr, 0);
	});

	it("a recorded reason is printed only when it is one of okfit's own", () => {
		for (const reason of Object.values(REASONS)) {
			assert.include(out([settled([needsResolution({ reason })])]).join("\n"), reason);
		}
		const lines = out([settled([needsResolution({ reason: "the change conflicts with the followed branch" })])]);
		assert.notInclude(lines.join("\n"), "the change conflicts with the followed branch");
	});
});

describe("the checkout lock process", () => {
	it("both commands run on the layer that provides it", () => {
		const source = readFileSync(new URL("../../src/commands/bundles.ts", import.meta.url), "utf8");
		const provided = source.split("\n").filter((line) => line.trim() === "Effect.provide(CheckoutLayer),");
		assert.lengthOf(provided, 2, "bundles settle and bundles submit each provide CheckoutLayer");
	});
});
