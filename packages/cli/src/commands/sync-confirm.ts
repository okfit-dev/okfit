import { Cancelled, CliInteractive } from "@effected/cli-kit";
import { CliUi } from "@effected/cli-kit/ui";
import type { BundleEntry, SyncOptions, SyncResult } from "@okfit/engine";
import { applySyncPlan, planSync, runSync } from "@okfit/engine";
import { Effect } from "effect";
import { humanClockWarning, humanSync } from "../render/sync.js";

/**
 * Issue #229: an interactive `okfit sync` shows what it would write and asks
 * before writing. Everything else is `runSync`, unchanged.
 *
 * The plan is part of the confirm screen (issue #269), not printed before it,
 * so a prompt that cannot mount prints nothing and the write report appears
 * exactly once.
 *
 * The prompt appears only when the run is interactive (a terminal, not the
 * agent or CI audience, not a pipe) and is not `--dry-run`, `--staged` or
 * `--yes`. `--staged` never prompts, even on a terminal: a human can run the
 * pre-commit hook. A plan with nothing to write applies silently. A "no" or
 * Esc fails `Cancelled` (exit 130) with nothing written; a prompt that cannot
 * mount (`NotInteractive`) falls back to writing, so a pipe never blocks.
 *
 * #509: a plan whose run saw stamps ahead of the clock carries the clock warning on the confirm screen, below the plan,
 * so a human sees it before answering (and a cancel still shows it). `shown.clockWarning` is set once the screen has
 * resolved, so the caller does not print it a second time.
 */
/** Files a plan rewrites: generated concepts written or migrated (once each), plus index and log. */
export const writeCount = (result: SyncResult): number =>
	new Set([...result.generated.written, ...result.generated.migrated]).size +
	result.index.written.length +
	result.log.written.length;

/**
 * The real prompt: the plan's lines above a yes/no, mounted lazily so Ink and React load only here. The answer starts on
 * Yes unless `options.initial` is `false` (a prompt that grants something starts on No).
 */
export const planPrompt = (
	lines: ReadonlyArray<string>,
	message: string,
	options: { readonly initial?: boolean } = {},
) =>
	CliUi.prompt(
		CliUi.lazy(() =>
			import("./sync-confirm-screen.js").then((module) => ({
				default: module.planConfirmScreen({
					lines,
					message,
					...(options.initial === undefined ? {} : { initial: options.initial }),
				}),
			})),
		),
	);

export const syncWithConfirm = (
	// `entry` is required here although the engine's options leave it out: no route of this package writes unguarded.
	options: SyncOptions & { readonly entry: BundleEntry },
	yes: boolean,
	confirm: (lines: ReadonlyArray<string>, message: string) => ReturnType<typeof planPrompt> = planPrompt,
	shown?: { clockWarning: boolean },
) =>
	Effect.gen(function* () {
		if (yes || options.dryRun || options.staged !== undefined || !(yield* CliInteractive)) {
			return yield* runSync(options);
		}
		const plan = yield* planSync(options);
		const count = writeCount(plan.result);
		if (count === 0) return yield* applySyncPlan(plan);
		const warning = humanClockWarning(plan.result);
		const lines = warning === undefined ? humanSync(plan.result) : [...humanSync(plan.result), warning];
		const answer = yield* confirm(lines, `Write ${count} file(s)?`).pipe(
			Effect.catchTag("NotInteractive", () => Effect.succeed(undefined)),
		);
		if (answer !== undefined && warning !== undefined && shown !== undefined) shown.clockWarning = true;
		if (answer !== undefined && !answer.confirmed) return yield* new Cancelled({ reason: "escape" });
		return yield* applySyncPlan(plan);
	});
