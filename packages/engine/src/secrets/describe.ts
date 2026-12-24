import { FactGraph } from "@effected/facts";
import type { OkfitConfig } from "@okfit/core";
import { OkfitConfig as Config } from "@okfit/core";
import type { Path, Scope } from "effect";
import { Effect, FileSystem, Option, Path as PathService } from "effect";
import { mountedSecretScope, offEverywhere } from "../checks/severity.js";
import { untrustedLine } from "../render/plainLine.js";
import { insidePrefix } from "../targets/inside.js";
import { SecretEngine } from "./engine.js";
import type { SecretsPolicy } from "./policy.js";
import type { SecretsProblem, SecretsStatus } from "./scanner.js";
import { makeSecrets } from "./scanner.js";

const REASONS: Readonly<Record<SecretsProblem, string>> = {
	missing: "the Betterleaks SDK is not installed",
	platform: "Betterleaks has no build for this platform",
	load: "Betterleaks could not be loaded",
	limit: "Betterleaks could not be started",
	scan: "Betterleaks could not be started",
	config: "its config was rejected",
	unreadable: "its config could not be read",
	malformed: "its config is not valid TOML",
	"no-rules": "its config has no rules",
	"nested-extend": "its config extends a file that extends another",
};

/** Why a bundle was not checked, or is checked by older rules: okfit's own words, never the scanner's. @public */
export const secretsReason = (status: Exclude<SecretsStatus, { readonly _tag: "Checked" }>): string =>
	REASONS[status.problem];

/**
 * A status as reports carry it: `checked`, the `reason` when something is wrong, and the config that was refused, relative
 * to `projectRoot` with forward slashes.
 *
 * @internal
 */
export const secretsReport = (
	path: Path.Path,
	projectRoot: string,
	status: SecretsStatus,
): { readonly checked: boolean; readonly reason: string | null; readonly config_path: string | null } =>
	status._tag === "Checked"
		? { checked: true, reason: null, config_path: null }
		: {
				checked: status._tag === "Outdated",
				reason: secretsReason(status),
				config_path: Option.getOrNull(
					Option.map(status.configPath, (file) => path.relative(projectRoot, file).split(path.sep).join("/")),
				),
			};

/**
 * What an editor says of a bundle that is not checked for secrets, or is checked by older rules, as one plain line;
 * `undefined` when there is nothing to say.
 *
 * @public
 */
export const secretsNote = (status: SecretsStatus): string | undefined => {
	if (status._tag === "Checked") return undefined;
	const why = `${secretsReason(status)}${Option.match(status.configPath, { onNone: () => "", onSome: (file) => `: ${file}` })}`;
	return untrustedLine(
		status._tag === "NotChecked"
			? `Not checked for secrets (${why})`
			: `Checked for secrets by the last config that worked (${why})`,
	);
};

/** What {@link describeSecrets} reads of a bundle: a `BundleEntry` is one. @public */
export interface DescribeSecretsInput {
	readonly projectRoot: string;
	readonly config: OkfitConfig;
	readonly secretsPolicy?: SecretsPolicy | undefined;
	/** Where the bundle is. An override of the mounting project names files inside it, so it says nothing of one outside. */
	readonly root?: string | undefined;
}

/** Whether the check is off in every file of the bundle, with the mounting project's say over it. @internal */
export const secretsOff = (input: DescribeSecretsInput, path: Path.Path): boolean => {
	const { config, root, secretsPolicy: policy } = input;
	const own = { ...Config.scopedSeverityFor(config, "secret-detected"), prefix: "" };
	if (policy === undefined) return offEverywhere(own);
	const prefix = root === undefined ? "" : insidePrefix(path, policy.projectRoot, root);
	return offEverywhere(mountedSecretScope(policy, prefix, own));
};

/**
 * Whether a run over a bundle would check it for secrets: `None` when its config turns the check off, and then no scanner
 * is made.
 *
 * @public
 */
export type AskSecrets = (input: DescribeSecretsInput) => Effect.Effect<Option.Option<SecretsStatus>>;

/**
 * Asks about any number of bundles, each answered by making its scanners: no bundle file is read. What two of them share is
 * made once, and all of it is closed with the scope.
 *
 * @public
 */
export const openSecrets: Effect.Effect<AskSecrets, never, FileSystem.FileSystem | Path.Path | Scope.Scope> =
	Effect.gen(function* () {
		const asked: Array<DescribeSecretsInput> = [];
		const path = yield* PathService.Path;
		const secrets = makeSecrets({
			facts: FactGraph.make(),
			engine: yield* SecretEngine,
			fileSystem: yield* FileSystem.FileSystem,
			disk: yield* FileSystem.FileSystem,
			path,
			inputsOf: (key) => Option.fromUndefinedOr(asked[Number(key)]),
			scope: yield* Effect.scope,
		});
		return (input) =>
			Effect.gen(function* () {
				if (secretsOff(input, path)) return Option.none();
				const key = String(asked.push(input) - 1);
				yield* secrets.refresh(key, "full");
				return Option.fromUndefinedOr(secrets.status(key));
			});
	});

/**
 * {@link openSecrets} for one bundle, for a front end that describes the checks without running them.
 *
 * @public
 */
export const describeSecrets = (
	input: DescribeSecretsInput,
): Effect.Effect<Option.Option<SecretsStatus>, never, FileSystem.FileSystem | Path.Path> =>
	Effect.scoped(Effect.flatMap(openSecrets, (ask) => ask(input)));
