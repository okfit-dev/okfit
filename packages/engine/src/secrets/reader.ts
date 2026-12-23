import { FactGraph } from "@effected/facts";
import type { ResolvedSeverity, SecretScan } from "@okfit/core";
import { OkfitConfig, severityAt } from "@okfit/core";
import type { Scope } from "effect";
import { Effect, FileSystem, Option, Path, Semaphore } from "effect";
import { kindOf, mountedSecretScope, offEverywhere, scopesOf, stricterOf } from "../checks/severity.js";
import { insidePrefix } from "../targets/inside.js";
import { SecretEngine } from "./engine.js";
import type { SecretsPolicy } from "./policy.js";
import type { SecretsStatus } from "./scanner.js";
import { makeSecrets } from "./scanner.js";

/** What a {@link SecretsReader} reads of a bundle: a `BundleEntry` is one. @public */
export interface SecretsBundle {
	readonly root: string;
	readonly projectRoot: string;
	readonly config: OkfitConfig;
	readonly secretsPolicy?: SecretsPolicy | undefined;
}

/**
 * One bundle's scanner, for a front end that has a text in hand and runs no check over the bundle. It answers by the rules
 * and the level the `secrets` check has.
 *
 * @public
 */
export interface BundleSecrets {
	/** Whether the bundle can be scanned; `None` when its config turns `secret-detected` off for every file. */
	readonly status: Option.Option<SecretsStatus>;
	/** The level of `secret-detected` in one bundle-relative file. */
	readonly levelOf: (file: string, isConcept: boolean) => ResolvedSeverity;
	/** The secrets in a text, as the text of the bundle-relative `file`. With no scanner it finds none: ask `status`. */
	readonly scan: (file: string, text: string) => Effect.Effect<SecretScan>;
}

/** Keeps the scanners it made, since making one costs more than a scan. @public */
export interface SecretsReader {
	/**
	 * Runs `body` with the bundle's scanner, its Betterleaks config read afresh. One call at a time: a config that changed
	 * closes the scanner another call would still be using.
	 */
	readonly use: <A, E, R>(
		bundle: SecretsBundle,
		body: (secrets: BundleSecrets) => Effect.Effect<A, E, R>,
	) => Effect.Effect<A, E, R>;
}

/** A reader whose scanners are closed with the scope. @public */
export const makeSecretsReader: Effect.Effect<SecretsReader, never, FileSystem.FileSystem | Path.Path | Scope.Scope> =
	Effect.gen(function* () {
		const fileSystem = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const bundles = new Map<string, SecretsBundle>();
		const secrets = makeSecrets({
			facts: FactGraph.make(),
			engine: yield* SecretEngine,
			fileSystem,
			disk: fileSystem,
			path,
			inputsOf: (root) => Option.fromUndefinedOr(bundles.get(root)),
			scope: yield* Effect.scope,
		});
		const lock = yield* Semaphore.make(1);
		return {
			use: (bundle, body) =>
				Effect.gen(function* () {
					const { root, projectRoot, config, secretsPolicy } = bundle;
					const own = {
						...OkfitConfig.scopedSeverityFor(config, "secret-detected"),
						prefix: insidePrefix(path, projectRoot, root) ?? "",
					};
					const scope =
						secretsPolicy === undefined
							? own
							: mountedSecretScope(secretsPolicy, insidePrefix(path, secretsPolicy.projectRoot, root), own);
					const isOff = offEverywhere(scope);
					if (!isOff) {
						bundles.set(root, bundle);
						yield* secrets.refresh(root, "full");
					}
					return yield* body({
						status: isOff ? Option.none() : Option.fromUndefinedOr(secrets.status(root)),
						levelOf: (file, isConcept) =>
							scopesOf(scope)
								.map((one) => severityAt(one, { path: `${one.prefix}${file}`, kind: kindOf(file, isConcept) }))
								.reduce(stricterOf),
						scan: (file, text) =>
							isOff
								? Effect.succeed<SecretScan>({ _tag: "Scanned", found: [] })
								: secrets.factsFor(root).scan(file, text),
					});
				}).pipe(lock.withPermits(1)),
		};
	});
