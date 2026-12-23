import type { BundleRun, JsonBundle } from "@okfit/engine";
import { Console, Effect, Option } from "effect";
import { Flag } from "effect/cli";
import { oneLine } from "../render/text.js";

/**
 * `--require-secrets`: for a run that must not pass unless every bundle was checked for secrets, such as CI.
 *
 * @internal
 */
export const requireSecretsFlag = Flag.Boolean("require-secrets").pipe(
	Flag.withDefault(false),
	Flag.withDescription("exit 1 when a bundle was not checked for secrets (default: say so on stderr)"),
);

/** Why a bundle that did not run was not checked. */
const NOT_RUN: Readonly<Record<JsonBundle["state"], string>> = {
	present: "the bundle could not be loaded",
	"not-mounted": "the bundle is not mounted",
	invalid: "the bundle's config is invalid",
};

/**
 * Why each bundle was not checked, by reason. A check the config turns off, and a bundle that did not run at all, are
 * reasons only when `required`: a mount step that failed must not pass for a clean bundle.
 */
const reasonsOf = (
	runs: ReadonlyArray<BundleRun>,
	bundles: ReadonlyArray<JsonBundle>,
	required: boolean,
): ReadonlyMap<string, ReadonlyArray<string>> => {
	const reasons = new Map<string, Array<string>>();
	for (const [index, run] of runs.entries()) {
		const bundle = bundles[index];
		const secrets = bundle?.secrets;
		if (secrets === undefined ? !required : secrets.checked) continue;
		const off = Option.isSome(run.result) || bundle === undefined;
		const why = secrets?.reason ?? (off ? "secret-detected is off" : NOT_RUN[bundle.state]);
		const text = secrets?.config_path == null ? why : `${why}: ${secrets.config_path}`;
		reasons.set(text, [...(reasons.get(text) ?? []), run.entry.name]);
	}
	return reasons;
};

/**
 * Says on stderr which bundles of a run were not checked for secrets and why, so a report with no finding is never read as
 * a clean one, and answers the exit code: `code`, or at least 1 when `required` and one was not checked.
 *
 * @internal
 */
export const reportSecrets = <Code extends 0 | 1 | 2>(options: {
	readonly runs: ReadonlyArray<BundleRun>;
	/** The `bundles` array of the same run (`collectSet`), one entry for each. */
	readonly bundles: ReadonlyArray<JsonBundle>;
	readonly required: boolean;
	readonly code: Code;
}): Effect.Effect<Code | 1> =>
	Effect.gen(function* () {
		const reasons = reasonsOf(options.runs, options.bundles, options.required);
		const ran = options.runs.filter((run) => options.required || Option.isSome(run.result)).length;
		for (const [reason, names] of reasons) {
			const where = names.length === ran ? "" : ` in ${names.join(", ")}`;
			yield* Console.error(oneLine(`secrets: not checked${where} (${reason})`));
		}
		return options.required && reasons.size > 0 && options.code === 0 ? 1 : options.code;
	});
