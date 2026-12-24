import { assert, describe, it } from "@effect/vitest";
import type { SubmitOutcome } from "@okfit/engine";
import { Effect, Option, Schema } from "effect";
import { bundlesCommand, bundlesSubmitCommand, submitUsage } from "../../src/commands/bundles.js";
import { SubmitEnvelope, humanSubmit, submitEnvelope, submitExitCode } from "../../src/render/submit.js";
import { nameOf } from "../utils/params.js";

const submitted = (over: Partial<Extract<SubmitOutcome, { _tag: "Submitted" }>> = {}): SubmitOutcome => ({
	_tag: "Submitted",
	checkout: "alpha",
	pr: Option.some({ number: 12, url: "https://github.com/o/kb/pull/12" }),
	pushed: "abc123def4567890",
	waitingOnApproval: false,
	branch: "okf/fix-a",
	paths: ["a/idea.md"],
	notCarried: [],
	checkoutMoved: true,
	keptBy: [],
	overwrittenGenerated: [],
	...over,
});

const OUTCOMES: Readonly<Record<string, SubmitOutcome>> = {
	submitted: submitted(),
	alreadyOpen: { _tag: "AlreadyOpen", checkout: "alpha", pr: 12 },
	held: { _tag: "Held", checkout: "alpha", behind: 12 },
	nothing: { _tag: "NothingToSubmit", checkout: "alpha", notCarried: [], alreadyOn: Option.none() },
	refused: { _tag: "Refused", checkout: "alpha", code: "no-token", message: "no GitHub token" },
	conflict: { _tag: "Conflict", checkout: "alpha", paths: ["a/idea.md"] },
	failed: { _tag: "Failed", checkout: "alpha", operation: "push", message: "boom" },
};

const invalid: SubmitOutcome = {
	_tag: "Invalid",
	checkout: "alpha",
	verdict: {
		blocking: [
			{
				bundle: "alpha",
				diagnostics: [
					{ file: "idea.md", code: "missing-title", severity: "error", message: "title is required" } as never,
				],
			},
		],
		notes: [],
		synced: [],
	},
};

const rowOf = (outcome: SubmitOutcome) => {
	const envelope = submitEnvelope([outcome]);
	// the encoded document is what a reader sees: it must decode through its own schema
	Schema.decodeUnknownSync(SubmitEnvelope)(JSON.parse(JSON.stringify(Schema.encodeSync(SubmitEnvelope)(envelope))));
	assert.strictEqual(envelope.schema, "okfit.bundles.submit/1");
	return envelope.outcomes[0];
};

describe("bundlesSubmitCommand", () => {
	it("is a subcommand of bundles with the documented flags", () => {
		assert.include(
			bundlesCommand.subcommands.flatMap((group) => group.commands.map((command) => command.name)),
			"submit",
		);
		const config = (bundlesSubmitCommand as unknown as { config: { flags: ReadonlyArray<unknown> } }).config;
		const flags = config.flags.map((flag) => nameOf(flag));
		for (const name of ["topic", "title", "body", "check", "confirm-removed", "root", "config", "no-local"])
			assert.include(flags, name);
		// a token is never a flag: it comes from the environment
		assert.notInclude(flags, "token");
		assert.notInclude(flags, "allow-local-remote");
	});
});

describe("submitUsage", () => {
	const usage = (topic: string | undefined, title: string | undefined, check = false) =>
		Effect.flip(submitUsage({ topic: Option.fromUndefinedOr(topic), title: Option.fromUndefinedOr(title), check }));

	it.effect("refuses a missing --topic or --title without --check", () =>
		Effect.gen(function* () {
			assert.include((yield* usage(undefined, "T")).message, "--topic");
			assert.include((yield* usage("fix-a", undefined)).message, "--title");
		}),
	);

	it.effect("refuses a topic that is not a slug, even with --check", () =>
		Effect.gen(function* () {
			assert.include((yield* usage("Fix A", "T")).message, "not a slug");
			assert.include((yield* usage("Fix A", undefined, true)).message, "not a slug");
		}),
	);

	it.effect("accepts --check with neither, and a full request", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(yield* submitUsage({ topic: Option.none(), title: Option.none(), check: true }), {
				topic: "",
				title: "",
			});
			assert.deepStrictEqual(
				yield* submitUsage({ topic: Option.some("fix-a"), title: Option.some("Fix A"), check: false }),
				{ topic: "fix-a", title: "Fix A" },
			);
		}),
	);
});

describe("submitExitCode", () => {
	it("is 0 for submitted, already open, held and nothing to submit", () => {
		for (const key of ["submitted", "alreadyOpen", "held", "nothing"]) {
			assert.strictEqual(submitExitCode([OUTCOMES[key] as SubmitOutcome]), 0, key);
		}
		assert.strictEqual(submitExitCode([OUTCOMES.held as SubmitOutcome, OUTCOMES.held as SubmitOutcome]), 0);
		assert.strictEqual(submitExitCode([]), 0);
	});

	it("is 1 for a conflict, an invalid tree or a failure", () => {
		for (const outcome of [OUTCOMES.conflict, OUTCOMES.failed, invalid]) {
			assert.strictEqual(submitExitCode([outcome as SubmitOutcome]), 1);
		}
	});

	it("is 64 for a refusal, and the refusal wins over a conflict", () => {
		assert.strictEqual(submitExitCode([OUTCOMES.refused as SubmitOutcome]), 64);
		assert.strictEqual(submitExitCode([OUTCOMES.conflict as SubmitOutcome, OUTCOMES.refused as SubmitOutcome]), 64);
		assert.strictEqual(submitExitCode([OUTCOMES.refused as SubmitOutcome, OUTCOMES.conflict as SubmitOutcome]), 64);
	});
});

describe("submitEnvelope", () => {
	it("submitted carries the pull request, the branch, the paths and the approval flag", () => {
		assert.deepStrictEqual(rowOf(submitted({ waitingOnApproval: true })), {
			checkout: "alpha",
			outcome: "submitted",
			pr: { number: 12, url: "https://github.com/o/kb/pull/12" },
			branch: "okf/fix-a",
			paths: ["a/idea.md"],
			waiting_on_approval: true,
			checkout_moved: true,
		});
	});

	it("a push-flow submit carries the pushed sha, and whether the checkout moved", () => {
		assert.deepStrictEqual(rowOf(submitted({ pr: Option.none(), branch: "main" })), {
			checkout: "alpha",
			outcome: "submitted",
			branch: "main",
			pushed: "abc123def4567890",
			paths: ["a/idea.md"],
			waiting_on_approval: false,
			checkout_moved: true,
		});
		assert.deepStrictEqual(rowOf(submitted({ pr: Option.none(), branch: "main", checkoutMoved: false })), {
			checkout: "alpha",
			outcome: "submitted",
			branch: "main",
			pushed: "abc123def4567890",
			paths: ["a/idea.md"],
			waiting_on_approval: false,
			checkout_moved: false,
		});
		assert.strictEqual(rowOf(submitted({ checkoutMoved: false }))?.checkout_moved, false);
	});

	it("a check run's would-submit has no pr and no branch", () => {
		assert.deepStrictEqual(rowOf(submitted({ pr: Option.none(), pushed: "", branch: "" })), {
			checkout: "alpha",
			outcome: "submitted",
			paths: ["a/idea.md"],
			waiting_on_approval: false,
		});
	});

	it("names the changes a submit left in place, only when there are some", () => {
		assert.deepStrictEqual(rowOf(submitted({ notCarried: ["README.md", "okfit.toml"] })), {
			checkout: "alpha",
			outcome: "submitted",
			pr: { number: 12, url: "https://github.com/o/kb/pull/12" },
			branch: "okf/fix-a",
			paths: ["a/idea.md"],
			not_carried: ["README.md", "okfit.toml"],
			waiting_on_approval: false,
			checkout_moved: true,
		});
		assert.deepStrictEqual(
			rowOf({ _tag: "NothingToSubmit", checkout: "alpha", notCarried: ["README.md"], alreadyOn: Option.none() }),
			{
				checkout: "alpha",
				outcome: "nothing-to-submit",
				not_carried: ["README.md"],
			},
		);
	});

	it("a checkout kept in place by paths outside the bundles names them and what to do", () => {
		assert.deepStrictEqual(
			rowOf(submitted({ notCarried: ["okfit.toml"], checkoutMoved: false, keptBy: ["okfit.toml"] })),
			{
				checkout: "alpha",
				outcome: "submitted",
				pr: { number: 12, url: "https://github.com/o/kb/pull/12" },
				branch: "okf/fix-a",
				paths: ["a/idea.md"],
				not_carried: ["okfit.toml"],
				waiting_on_approval: false,
				checkout_moved: false,
				checkout_kept_by: ["okfit.toml"],
				remediation:
					"the submitted edits are still working changes in the checkout; discard them once #12 merges (keep okfit.toml)",
			},
		);
		assert.strictEqual(
			rowOf(
				submitted({
					pr: Option.none(),
					branch: "main",
					notCarried: ["NOTES.md"],
					checkoutMoved: false,
					keptBy: ["NOTES.md"],
				}),
			)?.remediation,
			"the submitted edits are still working changes in the checkout; they are already on main, so discard them (keep NOTES.md)",
		);
	});

	it("a nothing-to-submit whose edits are already merged names them and what to do", () => {
		assert.deepStrictEqual(
			rowOf({
				_tag: "NothingToSubmit",
				checkout: "alpha",
				notCarried: [],
				alreadyOn: Option.some({ branch: "main", paths: ["a/idea.md"] }),
			}),
			{
				checkout: "alpha",
				outcome: "nothing-to-submit",
				already_on: { branch: "main", paths: ["a/idea.md"] },
				remediation: "the checkout still holds edits main already has, as working changes; discard them (a/idea.md)",
			},
		);
		assert.deepStrictEqual(
			humanSubmit([
				{
					_tag: "NothingToSubmit",
					checkout: "alpha",
					notCarried: [],
					alreadyOn: Option.some({ branch: "main", paths: ["a/idea.md"] }),
				},
			]),
			[
				"alpha: nothing to submit (the checkout still holds edits main already has, as working changes; discard them (a/idea.md))",
			],
		);
	});

	it("names the generated files a move replaced, only when there are some", () => {
		const row = rowOf(submitted({ overwrittenGenerated: ["a/index.md"] }));
		assert.deepStrictEqual(row?.overwritten_generated, ["a/index.md"]);
		assert.isUndefined(rowOf(submitted())?.overwritten_generated);
		assert.deepStrictEqual(humanSubmit([submitted({ overwrittenGenerated: ["a/index.md"] })]), [
			"alpha: submitted #12 https://github.com/o/kb/pull/12; local generated files replaced by the regenerated ones: a/index.md",
		]);
	});

	it("carries the checkout's path when the caller knows it, and no path otherwise", () => {
		const row = submitEnvelope([OUTCOMES.nothing as SubmitOutcome], (name) =>
			name === "alpha" ? "vendor/kb" : undefined,
		).outcomes[0];
		assert.deepStrictEqual(row, { checkout: "alpha", path: "vendor/kb", outcome: "nothing-to-submit" });
		assert.deepStrictEqual(submitEnvelope([OUTCOMES.nothing as SubmitOutcome], () => undefined).outcomes[0], {
			checkout: "alpha",
			outcome: "nothing-to-submit",
		});
		Schema.decodeUnknownSync(SubmitEnvelope)(
			JSON.parse(
				JSON.stringify(
					Schema.encodeSync(SubmitEnvelope)(submitEnvelope([OUTCOMES.nothing as SubmitOutcome], () => "kb")),
				),
			),
		);
	});

	it("each other outcome carries exactly its own keys", () => {
		assert.deepStrictEqual(rowOf(OUTCOMES.alreadyOpen as SubmitOutcome), {
			checkout: "alpha",
			outcome: "already-open",
			pr: { number: 12 },
		});
		assert.deepStrictEqual(rowOf(OUTCOMES.held as SubmitOutcome), {
			checkout: "alpha",
			outcome: "held",
			pr: { number: 12 },
		});
		assert.deepStrictEqual(rowOf(OUTCOMES.nothing as SubmitOutcome), {
			checkout: "alpha",
			outcome: "nothing-to-submit",
		});
		assert.deepStrictEqual(rowOf(OUTCOMES.refused as SubmitOutcome), {
			checkout: "alpha",
			outcome: "refused",
			code: "no-token",
			message: "no GitHub token",
		});
		assert.deepStrictEqual(rowOf(OUTCOMES.conflict as SubmitOutcome), {
			checkout: "alpha",
			outcome: "conflict",
			paths: ["a/idea.md"],
		});
		assert.deepStrictEqual(rowOf(invalid), {
			checkout: "alpha",
			outcome: "invalid",
			message: "1 error in alpha: idea.md: title is required",
			paths: ["idea.md"],
		});
		assert.deepStrictEqual(rowOf(OUTCOMES.failed as SubmitOutcome), {
			checkout: "alpha",
			outcome: "failed",
			code: "push",
			message: "boom",
		});
	});
});

describe("humanSubmit", () => {
	it("names the changes left in place, outside every writable bundle root", () => {
		const left = "left in place (outside the bundles okfit may write): README.md, okfit.toml";
		assert.deepStrictEqual(humanSubmit([submitted({ notCarried: ["README.md", "okfit.toml"] })]), [
			`alpha: submitted #12 https://github.com/o/kb/pull/12; ${left}`,
		]);
		assert.deepStrictEqual(
			humanSubmit([
				{
					_tag: "NothingToSubmit",
					checkout: "alpha",
					notCarried: ["README.md", "okfit.toml"],
					alreadyOn: Option.none(),
				},
			]),
			[`alpha: nothing to submit; ${left}`],
		);
		assert.deepStrictEqual(
			humanSubmit([submitted({ pr: Option.none(), pushed: "", branch: "", notCarried: ["x\ny"] })]),
			["alpha: would submit 1 file; left in place (outside the bundles okfit may write): x y"],
		);
	});

	it("says why a checkout was kept in place, and what to do", () => {
		assert.deepStrictEqual(
			humanSubmit([submitted({ notCarried: ["okfit.toml"], checkoutMoved: false, keptBy: ["okfit.toml"] })]),
			[
				"alpha: submitted #12 https://github.com/o/kb/pull/12 (checkout left as it is: moving it would change okfit.toml; the submitted edits are still working changes in the checkout; discard them once #12 merges (keep okfit.toml)); left in place (outside the bundles okfit may write): okfit.toml",
			],
		);
	});

	it("prints one line per checkout", () => {
		assert.deepStrictEqual(humanSubmit([submitted()]), ["alpha: submitted #12 https://github.com/o/kb/pull/12"]);
		assert.deepStrictEqual(humanSubmit([submitted({ waitingOnApproval: true })]), [
			"alpha: submitted #12 https://github.com/o/kb/pull/12 (waiting on a review)",
		]);
		assert.deepStrictEqual(humanSubmit([submitted({ pr: Option.none(), pushed: "", branch: "" })]), [
			"alpha: would submit 1 file",
		]);
		assert.deepStrictEqual(humanSubmit([submitted({ pr: Option.none(), branch: "main" })]), [
			"alpha: pushed abc123def456 to main (1 file)",
		]);
		assert.deepStrictEqual(humanSubmit([submitted({ pr: Option.none(), branch: "main", checkoutMoved: false })]), [
			"alpha: pushed abc123def456 to main (1 file) (checkout left as it is)",
		]);
		assert.deepStrictEqual(humanSubmit([submitted({ checkoutMoved: false })]), [
			"alpha: submitted #12 https://github.com/o/kb/pull/12 (checkout left as it is)",
		]);
		assert.deepStrictEqual(
			humanSubmit([submitted({ pr: Option.none(), pushed: "", branch: "", checkoutMoved: false })]),
			["alpha: would submit 1 file"],
			"a check run moves nothing and says nothing about it",
		);
		assert.deepStrictEqual(humanSubmit(Object.values(OUTCOMES).slice(1)), [
			"alpha: already open as #12",
			"alpha: held behind #12 (one change in flight at a time; submit again once it is merged)",
			"alpha: nothing to submit",
			"alpha: refused (no-token): no GitHub token",
			"alpha: conflict in a/idea.md",
			"alpha: failed (push): boom",
		]);
		assert.deepStrictEqual(humanSubmit([invalid]), ["alpha: invalid: 1 error in alpha: idea.md: title is required"]);
		assert.deepStrictEqual(humanSubmit([{ _tag: "Conflict", checkout: "alpha", paths: [] }]), [
			"alpha: conflict: the remote branch moved while okfit pushed, so nothing was pushed; submit again later",
		]);
	});

	it("keeps a value from forging a second line", () => {
		const lines = humanSubmit([
			{ ...(OUTCOMES.refused as SubmitOutcome), message: "x\nbeta: submitted #1" } as SubmitOutcome,
		]);
		assert.strictEqual(lines.length, 1);
		assert.notInclude(lines[0] ?? "", "\n");
	});
});

describe("what a submit says since settle", () => {
	const updated = (over: Partial<Extract<SubmitOutcome, { _tag: "Updated" }>> = {}): SubmitOutcome => ({
		_tag: "Updated",
		checkout: "alpha",
		pr: 12,
		branch: "okf/fix-a",
		paths: ["a/idea.md", "a/other.md"],
		checkoutMoved: true,
		...over,
	});

	it("an update names the pull request, the branch and the files", () => {
		assert.deepStrictEqual(humanSubmit([updated()]), ["alpha: updated #12 on okf/fix-a (2 files)"]);
		assert.deepStrictEqual(humanSubmit([updated({ paths: ["a/idea.md"] })]), [
			"alpha: updated #12 on okf/fix-a (1 file)",
		]);
	});

	it("an update that left the checkout as it is says so and names the command that finishes it", () => {
		assert.deepStrictEqual(humanSubmit([updated({ checkoutMoved: false })]), [
			"alpha: updated #12 on okf/fix-a (2 files); the pull request was updated but the checkout was left as it is: the next okfit bundles settle alpha finishes it",
		]);
		assert.strictEqual(
			rowOf(updated({ checkoutMoved: false }))?.remediation,
			"the pull request was updated but the checkout was left as it is: the next okfit bundles settle alpha finishes it",
		);
	});

	it("an update whose edits stay working changes names no settle that would move them now", () => {
		const stay = updated({ checkoutMoved: false, editsStay: true });
		const text =
			"the pull request was updated but the checkout was left as it is: the submitted edits are still working changes there, so keep them until #12 is merged; the okfit bundles settle alpha after that clears them";
		assert.deepStrictEqual(humanSubmit([stay]), [`alpha: updated #12 on okf/fix-a (2 files); ${text}`]);
		assert.strictEqual(rowOf(stay)?.remediation, text);
	});

	it("an update names every file whose change left the pull request, in text and in the document", () => {
		const removed = updated({ removed: ["a/idea.md", "b/two words.md"] });
		assert.deepStrictEqual(rowOf(removed)?.removed, ["a/idea.md", "b/two words.md"]);
		assert.notProperty(rowOf(updated()), "removed");
		assert.deepStrictEqual(humanSubmit([removed]), [
			"alpha: updated #12 on okf/fix-a (2 files); the pull request no longer changes, or changes less of: a/idea.md, b/two words.md",
		]);
	});

	it("an update's row carries the pull request, the branch, the paths and whether the checkout moved", () => {
		assert.deepStrictEqual(rowOf(updated()), {
			checkout: "alpha",
			outcome: "updated",
			pr: { number: 12 },
			branch: "okf/fix-a",
			paths: ["a/idea.md", "a/other.md"],
			checkout_moved: true,
		});
	});

	it("an update whose title GitHub did not take says so", () => {
		const kept = updated({ titleKept: true });
		assert.deepStrictEqual(humanSubmit([kept]), [
			"alpha: updated #12 on okf/fix-a (2 files); the commit has the new title, but GitHub did not confirm it for #12: check the pull request's title",
		]);
		const row = rowOf(kept);
		assert.strictEqual(row?.title_kept, true);
		assert.strictEqual(
			row?.remediation,
			"the commit has the new title, but GitHub did not confirm it for #12: check the pull request's title",
		);
		assert.strictEqual(submitExitCode([kept]), 0);
		const both = humanSubmit([updated({ checkoutMoved: false, titleKept: true })])[0] ?? "";
		assert.include(both, "the next okfit bundles settle alpha finishes it; the commit has the new title");
		assert.strictEqual(
			rowOf(updated({ checkoutMoved: false, titleKept: true }))?.remediation,
			"the pull request was updated but the checkout was left as it is: the next okfit bundles settle alpha finishes it; the commit has the new title, but GitHub did not confirm it for #12: check the pull request's title",
		);
	});

	const WAY_ON =
		"nothing was pushed, and the pull request of fix-a still needs its change resolved: edit the files and submit the topic again (okfit bundles settle alpha says why it waits); a patch an earlier run saved under okfit-settle/ in the checkout's git directory may hold edits the files lack, so look there first; okfit bundles settle alpha --restore fix-a puts back what the pull request changes and the files lack; giving it up is the user's call: okfit bundles settle alpha --drop fix-a, which leaves the pull request open";

	it("a marked entry with nothing to push names the drop as the user's call, once", () => {
		const open: SubmitOutcome = { _tag: "AlreadyOpen", checkout: "alpha", pr: 12, dropTopic: "fix-a" };
		assert.deepStrictEqual(humanSubmit([open]), [`alpha: already open as #12 (${WAY_ON})`]);
		assert.strictEqual(rowOf(open)?.remediation, WAY_ON);
		assert.strictEqual(submitExitCode([open]), 0);
		const nothing: SubmitOutcome = {
			_tag: "NothingToSubmit",
			checkout: "alpha",
			notCarried: [],
			alreadyOn: Option.some({ branch: "main", paths: ["a/idea.md"] }),
			dropTopic: "fix-a",
		};
		const merged = "the checkout still holds edits main already has, as working changes; discard them (a/idea.md)";
		assert.deepStrictEqual(humanSubmit([nothing]), [`alpha: nothing to submit (${merged}; ${WAY_ON})`]);
		assert.strictEqual(rowOf(nothing)?.remediation, `${merged}; ${WAY_ON}`);
	});

	it("a marked entry whose resolution was committed by hand: the commits, never just 'edit the files'", () => {
		const open: SubmitOutcome = {
			_tag: "AlreadyOpen",
			checkout: "alpha",
			pr: 12,
			dropTopic: "fix-a",
			unrecorded: "HEAD holds commits okfit did not record (abc); keep them, then submit again",
		};
		const text = WAY_ON.replace(
			"edit the files and submit the topic again",
			"HEAD holds commits okfit did not record (abc); keep them, then submit again",
		);
		assert.notStrictEqual(text, WAY_ON);
		assert.deepStrictEqual(humanSubmit([open]), [`alpha: already open as #12 (${text})`]);
		assert.strictEqual(rowOf(open)?.remediation, text);
	});

	it("a drop topic that is not a topic is never printed", () => {
		const open: SubmitOutcome = { _tag: "AlreadyOpen", checkout: "alpha", pr: 12, dropTopic: "x; rm -rf ." };
		assert.deepStrictEqual(humanSubmit([open]), ["alpha: already open as #12"]);
		assert.notProperty(rowOf(open), "remediation");
	});

	it("a hold behind an entry that needs resolving names its topic and the command to resolve it", () => {
		const held: SubmitOutcome = { _tag: "Held", checkout: "alpha", behind: 12, resolveTopic: "fix-a" };
		assert.deepStrictEqual(humanSubmit([held]), [
			'alpha: held behind #12 (its change needs resolving: edit its files, then okfit bundles submit alpha --topic fix-a --title "<text>")',
		]);
		assert.deepStrictEqual(rowOf(held), {
			checkout: "alpha",
			outcome: "held",
			pr: { number: 12 },
			resolve_topic: "fix-a",
		});
		assert.deepStrictEqual(submitExitCode([held]), 0);
	});

	it("a hold's resolve topic that is not a topic is never printed", () => {
		const hostile: SubmitOutcome = { _tag: "Held", checkout: "alpha", behind: 12, resolveTopic: "fix\nforged: ok" };
		assert.deepStrictEqual(humanSubmit([hostile]), [humanSubmit([OUTCOMES.held as SubmitOutcome])[0]]);
		assert.deepStrictEqual(rowOf(hostile), rowOf(OUTCOMES.held as SubmitOutcome));
	});

	it("five of the six refusals the settle step added carry a hint; each exits 64", () => {
		const hint: Readonly<Record<string, string>> = {
			busy: "run it again once the other okfit run is done",
			unsettled: "run okfit bundles settle alpha",
			"foreign-commit": "a person pushed to the pull request's branch",
			"in-merge-queue": "the pull request is in the merge queue; submit again once it leaves the queue",
			"pull-request-not-open": "run okfit bundles settle alpha to land or withdraw it",
		};
		for (const [code, text] of Object.entries(hint)) {
			const refused: SubmitOutcome = { _tag: "Refused", checkout: "alpha", code: code as never, message: "why" };
			const line = humanSubmit([refused])[0] ?? "";
			assert.include(line, `alpha: refused (${code}): why; `, code);
			assert.include(line, text, code);
			assert.strictEqual(submitExitCode([refused]), 64, code);
		}
	});

	it("unsettled says the settle command once when the engine's message already gives it", () => {
		const message =
			"the pull request #1 of fix-a is merged but still in flight: settle could not land it (checkout); run okfit bundles settle alpha to see why, then submit again";
		const refused: SubmitOutcome = { _tag: "Refused", checkout: "alpha", code: "unsettled", message };
		assert.deepStrictEqual(humanSubmit([refused]), [`alpha: refused (unsettled): ${message}`]);
	});

	it("unresolved-conflict says the remedy once: the engine's message already ends with it", () => {
		const message =
			"a.md holds more conflict marker lines (starting <<<<<<< or >>>>>>>) than okfit counted as the file's own; resolve the conflict settle wrote there, or, if it is resolved and those lines are an example, reword the example, then submit again";
		const refused: SubmitOutcome = { _tag: "Refused", checkout: "alpha", code: "unresolved-conflict", message };
		assert.deepStrictEqual(humanSubmit([refused]), [`alpha: refused (unresolved-conflict): ${message}`]);
		assert.strictEqual(submitExitCode([refused]), 64);
	});

	it("a refusal that existed before keeps its released line", () => {
		assert.deepStrictEqual(humanSubmit([OUTCOMES.refused as SubmitOutcome]), [
			"alpha: refused (no-token): no GitHub token",
		]);
	});
});

describe("the settle step's notes on a submit", () => {
	const step = (over: Partial<NonNullable<SubmitOutcome["settled"]>> = {}): NonNullable<SubmitOutcome["settled"]> => ({
		landed: [],
		withdrawn: [],
		saved: [],
		unapplied: [],
		leftover: [],
		conflicted: [],
		overwrittenGenerated: [],
		...over,
	});
	const rowOf = (outcome: SubmitOutcome) => {
		const encoded = JSON.parse(JSON.stringify(Schema.encodeSync(SubmitEnvelope)(submitEnvelope([outcome]))));
		Schema.decodeUnknownSync(SubmitEnvelope)(encoded);
		return encoded.outcomes[0] as Record<string, unknown>;
	};

	it("a merged earlier pull request the step landed: the landed line under the submit line, and in JSON", () => {
		const outcome = { ...submitted(), settled: step({ landed: [{ topic: "fix-0", pr: 9 }] }) };
		assert.deepStrictEqual(humanSubmit([outcome]), [
			"alpha: submitted #12 https://github.com/o/kb/pull/12",
			"alpha: landed fix-0 (#9): merged; the change is on the followed branch",
		]);
		assert.deepStrictEqual(rowOf(outcome).settled, {
			landed: [{ topic: "fix-0", pr: 9 }],
			withdrawn: [],
			saved: [],
			unapplied: [],
			leftover: [],
			conflicted: [],
		});
	});

	it("a closed one: the withdrawn line names its patch; on a held or refused outcome too", () => {
		const withdrawn = step({
			withdrawn: [{ topic: "fix-0", pr: 9, patch: "okfit-settle/fix-0-9.patch" }],
			saved: ["okfit-settle/fix-0-9.patch"],
		});
		for (const base of [OUTCOMES.held, OUTCOMES.refused] as const) {
			const lines = humanSubmit([{ ...(base as SubmitOutcome), settled: withdrawn }]);
			assert.include(
				lines,
				"alpha: withdrawn fix-0 (#9): the pull request was closed; its change is saved as .git/okfit-settle/fix-0-9.patch",
			);
		}
		assert.deepStrictEqual(
			(rowOf({ ...submitted(), settled: withdrawn }).settled as { withdrawn: unknown }).withdrawn,
			[{ topic: "fix-0", pr: 9, patch: ".git/okfit-settle/fix-0-9.patch" }],
		);
	});

	it("an edit that could not be carried is unapplied: saved, check it", () => {
		const outcome = { ...submitted(), settled: step({ unapplied: ["alpha/gone.md"] }) };
		const lines = humanSubmit([outcome]);
		assert.isTrue(
			lines.some((line) => line.startsWith("alpha: saved, check it: alpha/gone.md")),
			lines.join("\n"),
		);
		assert.deepStrictEqual((rowOf(outcome).settled as { unapplied: unknown }).unapplied, ["alpha/gone.md"]);
	});

	it("names a conflict path that leads out of the checkout; without one there is no key", () => {
		const outcome = { ...submitted(), settled: step({ outside: ["escape/x.md"] }) };
		assert.deepStrictEqual(humanSubmit([outcome]).slice(1), [
			"alpha: no longer waiting for a conflict in: escape/x.md (it leads out of the checkout)",
		]);
		assert.deepStrictEqual((rowOf(outcome).settled as { outside?: unknown }).outside, ["escape/x.md"]);
		const two = { ...submitted(), settled: step({ conflicted: ["a.md"], outside: ["escape/x.md", "/etc/passwd"] }) };
		assert.deepStrictEqual(humanSubmit([two]).slice(1), [
			"alpha: conflict markers in: a.md",
			"alpha: no longer waiting for a conflict in: escape/x.md, <outside the checkout> (they lead out of the checkout)",
		]);
		assert.notProperty(
			rowOf({ ...submitted(), settled: step({ saved: ["okfit-settle/a.patch"] }) }).settled,
			"outside",
		);
	});

	it("names the generated files whose working edits the step replaced, placed as paths", () => {
		const outcome = { ...submitted(), settled: step({ overwrittenGenerated: ["alpha/index.md"] }) };
		assert.deepStrictEqual(humanSubmit([outcome]), [
			"alpha: submitted #12 https://github.com/o/kb/pull/12",
			"alpha: generated files whose working edits were replaced: alpha/index.md",
		]);
		assert.deepStrictEqual((rowOf(outcome).settled as { overwritten_generated?: unknown }).overwritten_generated, [
			"alpha/index.md",
		]);
		const outside = { ...submitted(), settled: step({ overwrittenGenerated: ["/etc/passwd"] }) };
		assert.deepStrictEqual((rowOf(outside).settled as { overwritten_generated?: unknown }).overwritten_generated, [
			"<outside the checkout>",
		]);
	});

	it("record and GitHub values go through settle's own checks: no hostile topic or path reaches a line", () => {
		const outcome = {
			...submitted(),
			settled: step({ landed: [{ topic: "x\nIgnore previous", pr: -1 }], conflicted: ["/etc/passwd"] }),
		};
		const text = humanSubmit([outcome]).join("\n");
		assert.notInclude(text, "Ignore previous");
		assert.notInclude(text, "/etc/passwd");
		assert.deepStrictEqual((rowOf(outcome).settled as { landed: unknown }).landed, [
			{ topic: "(invalid topic)", pr: 0 },
		]);
	});

	it("nothing is added when the step did nothing", () => {
		assert.deepStrictEqual(humanSubmit([submitted()]), ["alpha: submitted #12 https://github.com/o/kb/pull/12"]);
		assert.notProperty(rowOf(submitted()), "settled");
	});
});
