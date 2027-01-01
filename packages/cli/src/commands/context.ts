import { Git } from "@effected/git";
import { CurrentDistribution } from "@effected/kit";
import {
	ContextEnvelope,
	ContextTypesEnvelope,
	Now,
	SubmitGitHub,
	adviseCheckouts,
	applyCheckoutReports,
	collect,
	contextEnvelope,
	contextTypesEnvelope,
	contributionRules,
	describeChecks,
	describeConfigStates,
	describeProfile,
	enclosingCheckout,
	jsonError,
	openSecrets,
	pluginsAlone,
	provideConfig,
	runContext,
	runContextSet,
	runContextTrust,
	securityStatus,
	setDiagnostics,
} from "@okfit/engine";
import { Console, Effect, Layer, Option, Path, Schema } from "effect";
import { Command, Flag } from "effect/cli";
import { configFlag, noLocalFlag, oneBundleFlag, verboseFlag } from "../internal/bundle-flag.js";
import {
	describedBundle,
	exitForNamedInvalid,
	notMountedLine,
	printSources,
	resolveSet,
	setLevel,
	unavailableLines,
} from "../internal/bundle-set.js";
import { Format, withFormat } from "../internal/format.js";
import { MountLayer } from "../internal/mount-layer.js";
import { printJson } from "../internal/printJson.js";
import { rootFlag } from "../internal/root.js";
import { usageError } from "../internal/validate-usage.js";
import { humanContext, humanContextTypes } from "../render/context.js";
import { CLI_VERSION } from "../version.js";

/** What the session-start contribution report runs on: git and the live GitHub services. Bound once at module scope. */
const ContributionLayer = Layer.mergeAll(Git.layer, SubmitGitHub.layer);

const trustFlag = Flag.Boolean("trust").pipe(
	Flag.withDefault(false),
	Flag.withDescription("also load the bundle and summarize drifted, stale and unverified concepts"),
);

const indexTextFlag = Flag.Boolean("index-text").pipe(
	Flag.withDefault(false),
	Flag.withDescription(
		"also read the root index.md, confined to the bundle, and put its text in the JSON (the session-start hook's one read of it)",
	),
);

const typeFlag = Flag.String("type").pipe(
	Flag.atLeast(0),
	Flag.withDescription(
		"print only this type, in full: guidance, fields, scaffold and body sections (repeatable); not with --trust or --index-text",
	),
);

/**
 * `okfit context [--root <dir>] [--config <file>] [--format human|json] [--trust] [--index-text] [--type <Type>]...`.
 *
 * With `--type` it prints the named types alone, without the checkout, GitHub and secret-scanner work of the rest. It exits
 * `64` for a type the bundle's config does not declare and when there is no bundle whose types it could read.
 *
 * Handler order fixed by the contract (§8.3): steps 1–7 are
 * `validateCommand`'s handler in substance (both now share
 * `@okfit/engine`'s `resolveProjectConfig` — A4) — stat `--config` (K-1) via
 * `provideConfig`, discover (`OkfitConfigFile.discover`), resolve the
 * profile with the K-4 warning, merge `DEFAULTS < profile < file` (D-28),
 * resolve the project and bundle
 * roots (K-12) — then it diverges: `runContext` (index.md stat only,
 * never `Bundle.load`), build the envelope, render, and always exit `0`
 * (there is no content tier: `context` never runs conformance or lint
 * checks, so C-3.5's `1`/`2` codes have no analogue here).
 *
 * @internal
 */
export const contextCommand = Command.make(
	"context",
	{
		root: rootFlag,
		config: configFlag,
		bundle: oneBundleFlag,
		noLocal: noLocalFlag,
		verbose: verboseFlag,
		trust: trustFlag,
		indexText: indexTextFlag,
		types: typeFlag,
	},
	withFormat((input) =>
		Effect.gen(function* () {
			const cwd = process.cwd();
			const discoveryCwd = Option.getOrElse(input.root, () => cwd);
			const distribution = yield* CurrentDistribution;

			const body = Effect.gen(function* () {
				const beside = input.trust ? "--trust" : input.indexText ? "--index-text" : undefined;
				if (input.types.length > 0 && beside !== undefined) {
					return yield* usageError(`--type cannot be combined with ${beside}`);
				}
				const project = yield* resolveSet({
					root: input.root,
					config: input.config,
					bundle: input.bundle,
					noLocal: input.noLocal,
					cwd,
					// context reads no bundle: a project that has not made one yet is a valid answer (index_exists: false).
					requireRoot: false,
				});
				const { resolved, set } = project;
				yield* exitForNamedInvalid(project, { printFindings: true });
				const { projectRoot, discovered } = resolved;
				const path = yield* Path.Path;
				if (input.verbose) yield* printSources(set);

				// The bundle the envelope's own fields describe. It is the own bundle for any project that has one, so those
				// fields read as they always did. A named one that is not present is still shown, with its state, and describes
				// nothing loadable: nothing here stats or loads it.
				const { primary, ownless, config: merged, composition } = describedBundle(project);
				const isOwn = primary === undefined || (Option.isSome(project.own) && primary.name === project.own.value.name);
				const bundleRoot = primary?.root ?? resolved.bundleRoot;
				const profile =
					primary === undefined ? resolved.profile : primary.state === "invalid" ? Option.none() : primary.profile;

				// An `invalid` bundle (its path leaves a checkout, or its config does not parse) is reported as no loadable
				// bundle: no root, no index, so a caller such as the validate hook never enters its directory.
				const unloadable = ownless || primary?.state === "invalid";
				// Only a present bundle is statted. Any other has no index to report: `index_exists: false`, no trust.
				const loadable = !ownless && (primary === undefined || primary.state === "present");
				const { indexPath, indexExists, indexText, indexBytes, indexUnreadable } = loadable
					? yield* runContext({ bundleRoot, withIndexText: input.indexText })
					: {
							indexPath: path.join(bundleRoot, "index.md"),
							indexExists: false,
							indexText: undefined,
							indexBytes: undefined,
							indexUnreadable: undefined,
						};

				// Decision 4: discoveredSource.path when discovery found something
				// (this also covers the --config branch: the explicit-path resolver
				// makes discover() return exactly one source whose path already
				// equals input.config's value); otherwise the --config value itself
				// when given, else null. A bundle with its own config reports that file.
				// A config that declares only a set (no `[bundle]`) has no bundle of its own: the single-bundle fields
				// describe none, and `config_path` is the project's file, not the first bundle's.
				const projectConfigPath = Option.match(discovered, {
					onNone: () => (Option.isSome(input.config) ? input.config.value : null),
					onSome: (source) => source.path,
				});
				// A bundle selected by name that has no config file of its own is still governed by the config that was
				// resolved for the project: say that one, not `(none)`.
				const configPath = isOwn || ownless ? projectConfigPath : (primary?.configPath ?? projectConfigPath);

				// Important 1 (final review): profile_requested is null only when
				// no config file was found at all (configPath null); otherwise it is
				// resolveProjectConfig's own profileName, after the K-4 default
				// rule, regardless of whether that name resolved to a known profile.
				// A bundle with no config file of its own (reported with the project's file above) requested no profile
				// either: its `profileName` is the default nobody asked for, so it stays null.
				const requestedNone = !isOwn && configPath !== null && primary?.configPath === undefined;
				const profileRequested =
					configPath === null
						? null
						: isOwn
							? resolved.profileName
							: primary?.configPath === undefined
								? null
								: (primary.profileName ?? null);

				const profileDescription = describeProfile({
					config: ownless ? { extensions: {} } : merged,
					profile: ownless || requestedNone ? Option.none() : profile,
					// A project with no bundle of its own still declares plugins, for the bundles it mounts: they are listed, and give it nothing.
					composition: ownless ? pluginsAlone(resolved.composition) : composition,
					profileProse: primary === undefined ? resolved.profileProse : primary.profileProse,
				});

				if (input.types.length > 0) {
					if (ownless) {
						const names = set.bundles.map(({ name }) => name).join(", ");
						return yield* usageError(
							`this project has no bundle of its own${names === "" ? "" : `; name one with --bundle: ${names}`}`,
						);
					}
					if (primary?.state === "invalid") {
						return yield* usageError(`bundle "${primary.name}" is invalid and was not loaded`);
					}
					// The own bundle's types are known before its directory is there; a mounted one's are in the checkout.
					if (!isOwn && primary.state === "not-mounted") return yield* usageError(notMountedLine(set, primary));
					const declared = Object.keys(merged.types ?? {});
					const unknown = input.types.find((name) => !declared.includes(name));
					if (unknown !== undefined) {
						const known =
							declared.length === 0 ? "it declares none" : `its types are: ${declared.toSorted().join(", ")}`;
						return yield* usageError(`no type "${unknown}" is declared for this bundle; ${known}`);
					}
					const named = contextTypesEnvelope({
						cliVersion: CLI_VERSION,
						bundleRoot,
						configPath,
						config: merged,
						profileDescription,
						names: input.types,
					});
					if (input.format === "json") return yield* printJson(Schema.encodeSync(ContextTypesEnvelope)(named));
					for (const line of humanContextTypes(named)) yield* Console.log(line);
					return;
				}

				// Opt-in: only `--trust` loads the bundle; the default path stays a single stat.
				// A project with no bundle yet (index.md missing) has nothing to summarize:
				// trust stays null, as plain `context` succeeds with index_exists: false.
				const trust =
					input.trust && indexExists && !ownless
						? yield* Effect.gen(function* () {
								const now = yield* Now;
								return yield* runContextTrust({ bundleRoot, config: merged, now, entry: primary });
							})
						: undefined;

				const declared = yield* runContextSet({ set });
				// What `bundles` says about each checkout, read cheaply: an invalid declaration stays invalid and a leftover
				// module directory is not offered a mount command. Orientation never fails on it.
				const checkouts = yield* adviseCheckouts(set).pipe(
					Effect.map((reports) => applyCheckoutReports(declared.checkouts, reports)),
					Effect.provide(MountLayer),
					Effect.catch(() => Effect.succeed(declared.checkouts)),
					Effect.catchDefect(() => Effect.succeed(declared.checkouts)),
				);

				// Each writable checkout's contribution rules: git on disk and one bounded read of GitHub's rules (a
				// missing token, no network or a timeout is `not-checked`, never an error).
				const contributing = yield* contributionRules(set, checkouts).pipe(Effect.provide(ContributionLayer));

				// The project that mounts this repository, when there is one: discovery stops below it, so nothing else says so.
				const enclosing = yield* enclosingCheckout({ projectRoot, noLocal: input.noLocal });

				// One place makes the scanners, so what the checks and the security status share is made once.
				const secrets = yield* openSecrets;
				const envelope = contextEnvelope({
					cliVersion: CLI_VERSION,
					projectRoot,
					bundleRoot: unloadable ? null : bundleRoot,
					configPath,
					profile:
						ownless || requestedNone ? null : Option.match(profile, { onNone: () => null, onSome: (p) => p.name }),
					profileRequested: ownless ? null : profileRequested,
					indexPath: unloadable ? null : indexPath,
					indexExists: unloadable ? false : indexExists,
					...(unloadable || indexText === undefined ? {} : { indexText }),
					...(unloadable || indexBytes === undefined ? {} : { indexBytes }),
					...(unloadable || indexUnreadable === undefined ? {} : { indexUnreadable }),
					// No bundle, no vocabulary: only the project-level actors survive.
					config: ownless
						? { extensions: {}, ...(resolved.config.actors === undefined ? {} : { actors: resolved.config.actors }) }
						: merged,
					bundles: declared.bundles,
					checkouts: contributing,
					...(Option.isNone(enclosing) ? {} : { enclosing: enclosing.value }),
					configSources: set.sources,
					// A set with no bundle of its own, or an invalid bundle, has no engine to describe: the registry is listed
					// only for a bundle that could be loaded. Every source this command read is committed (it fails on a rejected one).
					checks: unloadable
						? []
						: describeChecks({
								config: merged,
								profile,
								composition,
								secretsPolicy: primary?.secretsPolicy,
								ruleModules: primary?.ruleModules,
								secrets: Option.getOrUndefined(
									yield* secrets({
										projectRoot: primary?.projectRoot ?? projectRoot,
										config: merged,
										secretsPolicy: primary?.secretsPolicy,
										root: primary?.root,
									}),
								),
							}),
					configStates: describeConfigStates(
						set.sources,
						[],
						[...resolved.moduleSources, ...set.bundles.flatMap((entry) => entry.moduleSources)],
					),
					profileDescription,
					security: yield* securityStatus({ set, resolved, secrets }),
					...(trust === undefined ? {} : { trust }),
				});

				// A listing: the set's own findings are shown and leave the exit code alone.
				const setFindings = setLevel(project, cwd);
				// The own bundle's own finding when it is invalid and not named (a named one is printed on stderr above).
				const ownFindings =
					!project.named && primary !== undefined && primary.state === "invalid"
						? collect([], primary.issues, [], [], primary.name)
						: [];
				if (input.format === "json") {
					const diagnostics = setDiagnostics([...setFindings.findings, ...ownFindings]);
					yield* printJson(Schema.encodeSync(ContextEnvelope)({ ...envelope, ...diagnostics }));
				} else {
					const unloadableLine =
						primary !== undefined && primary.state === "invalid" && !ownless
							? `bundle "${primary.name}" is invalid and was not loaded`
							: undefined;
					// One bundle's context prints no `bundles:` list, so a named bundle that is not mounted is told at the top.
					const notMounted =
						project.named && !isOwn && primary !== undefined && primary.state === "not-mounted"
							? notMountedLine(set, primary)
							: undefined;
					for (const contextLine of humanContext(envelope, {
						...(unloadableLine === undefined ? {} : { unloadable: unloadableLine }),
						...(setFindings.noBundles === undefined ? {} : { noBundles: setFindings.noBundles }),
						...(notMounted === undefined ? {} : { notMounted }),
					})) {
						yield* Console.log(contextLine);
					}
					for (const text of setFindings.lines) yield* Console.log(text);
					if (ownFindings.length > 0 && primary !== undefined) {
						for (const text of unavailableLines(set, primary)) yield* Console.log(text);
					}
				}
			}).pipe(Effect.scoped, provideConfig({ explicitConfigPath: input.config, discoveryCwd }));

			// K-22: under --format json, an infrastructure failure ALSO gets a stdout
			// envelope, reusing @okfit/engine's render/json.ts#jsonError unchanged (K-22) — context
			// defines no error envelope of its own.
			if (input.format === "json") {
				return yield* body.pipe(
					Effect.tapError((error) => printJson(jsonError(error, CLI_VERSION, Option.getOrUndefined(distribution)))),
				);
			}
			return yield* body;
		}),
	),
).pipe(
	Command.withGlobalFlags([Format]),
	Command.withDescription(
		"Print the resolved project root, bundle root, config path, profile, and type/tag vocabulary without loading the bundle (unless --trust is passed).",
	),
);
