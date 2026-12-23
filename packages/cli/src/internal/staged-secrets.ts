import { Git } from "@effected/git";
import type { BundleEntry } from "@okfit/engine";
import { collect, makeSecretsReader, repositoryTrustFor, secretsReason, stagedSecrets } from "@okfit/engine";
import { Console, Effect, Option } from "effect";
import { line } from "../render/human.js";
import { oneLine } from "../render/text.js";

/**
 * Looks for secrets in what a commit would take in of each bundle and says on stderr what it found, and once for each reason
 * where it could not look. Answers whether the commit is to be refused: one finding is an `error`.
 *
 * @internal
 */
export const reportStagedSecrets = (bundles: ReadonlyArray<BundleEntry>) =>
	Effect.gen(function* () {
		const reader = yield* makeSecretsReader;
		const reasons = new Set<string>();
		let refused = false;
		for (const entry of bundles) {
			const { findings, status } = yield* stagedSecrets(reader, entry).pipe(repositoryTrustFor(entry));
			for (const finding of collect([], findings, [], [], entry.name)) yield* Console.error(line(finding));
			refused ||= findings.some(({ severity }) => severity === "error");
			const state = Option.getOrUndefined(status);
			if (state?._tag !== "NotChecked") continue;
			const file = Option.match(state.configPath, { onNone: () => "", onSome: (at) => `: ${at}` });
			reasons.add(`secrets: not checked (${secretsReason(state)}${file})`);
		}
		for (const reason of reasons) yield* Console.error(oneLine(reason));
		if (refused)
			yield* Console.error(
				"nothing was written: take the secret out of the staged file, stage it again and commit (a credential that was shared should be replaced)",
			);
		return refused;
	}).pipe(Effect.scoped, Effect.provide(Git.layer));
