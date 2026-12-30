import { Git, GitCommandError, GitRemote } from "@effected/git";
import { Context, Effect, Schema } from "effect";

/**
 * The kit's untrusted mode refused to run git in a repository for its own config (local or worktree scope). `keys` are
 * the refused key names, credentials redacted, deduplicated and sorted; values are never carried. `directory` is the
 * directory git was asked to run in. The message never repeats the kit's own text, which names the internal discovery
 * command and the raw keys.
 *
 * @public
 */
export class RepositoryConfigRefusedError extends Schema.TaggedError<RepositoryConfigRefusedError>()(
	"RepositoryConfigRefusedError",
	{
		directory: Schema.String,
		keys: Schema.Array(Schema.String),
	},
) {
	override get message(): string {
		// An include okfit cannot follow is the one refused key with a remedy short of deleting it; its value (the
		// target) is never printed. Other keys beside it keep the general remedy.
		const include = (key: string) => /^include(?:if)?\./i.test(key);
		const general = "remove or move those keys to run okfit there";
		const moveInclude = "move the include's target outside the work tree, or remove the include";
		const hint = !this.keys.some(include)
			? general
			: this.keys.every(include)
				? moveInclude
				: `${general}; for an include, ${moveInclude}`;
		return `the git config of the repository at ${GitRemote.redactText(this.directory)} sets ${this.keys.join(", ")}, which okfit will not run git under; ${hint}`;
	}

	/**
	 * A raw kit refusal (`GitCommandError`, `reason: "repository-config"`) as this error, keys redacted; `undefined`
	 * for any other failure.
	 */
	static fromKit(error: unknown): RepositoryConfigRefusedError | undefined {
		const keys = refusedRepositoryKeys(error);
		return keys !== undefined && error instanceof GitCommandError
			? new RepositoryConfigRefusedError({ directory: error.cwd, keys })
			: undefined;
	}
}

/**
 * The refused key names of a kit refusal (`GitCommandError`, `kind: "refused"`, `reason: "repository-config"`),
 * credentials redacted, deduplicated and sorted; `undefined` for any other failure.
 *
 * @public
 */
export const refusedRepositoryKeys = (cause: unknown): ReadonlyArray<string> | undefined =>
	cause instanceof GitCommandError && cause.reason === "repository-config"
		? [...new Set((cause.keys ?? []).map((key) => GitRemote.redactText(key)))].sort()
		: undefined;

/**
 * Whose repository the git reads of a scope run in. `consumer`: the consumer's own repository, which okfit reads in the
 * pin form of the kit's untrusted mode. `checkout`, the default: anything else, read under the kit's strict
 * allow-list. `sealed` scopes cannot be granted `consumer` again from inside (a declared checkout's content, a submit
 * replay tree).
 *
 * @public
 */
export interface RepositoryTrustValue {
	readonly consumer: boolean;
	readonly sealed: boolean;
}

/**
 * The trust a bundle-repository read runs under, read by {@link inBundleRepository}. It defaults to strict: a read
 * nobody granted `consumer` fails closed. A trust grant: only the engine's `repositoryTrustFor` provides it.
 *
 * @internal
 */
export const RepositoryTrust: Context.Reference<RepositoryTrustValue> = Context.Reference<RepositoryTrustValue>(
	"@okfit/engine/RepositoryTrust",
	{ defaultValue: () => ({ consumer: false, sealed: false }) },
);

/**
 * The variables that point git at one repository. git exports some of them to a hook, and they then name the repository
 * whose hook it is: in another one, git would read the wrong config, index and history. The caller's own config
 * (`GIT_CONFIG_COUNT`, `GIT_CONFIG_PARAMETERS`) names no repository and stays.
 *
 * @internal
 */
export const REPOSITORY_VARIABLES: ReadonlyArray<string> = [
	"GIT_DIR",
	"GIT_WORK_TREE",
	"GIT_IMPLICIT_WORK_TREE",
	"GIT_COMMON_DIR",
	"GIT_INDEX_FILE",
	"GIT_OBJECT_DIRECTORY",
	"GIT_ALTERNATE_OBJECT_DIRECTORIES",
	"GIT_SHALLOW_FILE",
	"GIT_PREFIX",
];

/**
 * Runs git in a checkout as its own directory says, whatever repository the environment names: for every declared
 * checkout, and never for the project's own repository, whose hook's index holds what is being committed.
 *
 * @internal
 */
export const inOwnRepository = Git.withRunOptions({ unset: REPOSITORY_VARIABLES });

const pin = Git.withRunOptions({ untrusted: { reuse: "scope", repositoryConfig: "pin" } });
const strict = Git.withRunOptions({ untrusted: { reuse: "scope" } });

/**
 * Runs a read-only git segment in the repository a bundle sits in, under the kit's untrusted mode: its pin form when
 * the scope was granted {@link asConsumerRepository} (an ordinary repository's own keys are read, every program its
 * config names stays pinned, include directives are followed and their keys pinned, and only an include the kit cannot
 * follow or `core.sshCommand` is refused), its strict allow-list
 * otherwise. A refusal for the repository's own config fails with {@link RepositoryConfigRefusedError}, the keys
 * redacted; discovery is read once per wrapped segment.
 *
 * @public
 */
export const inBundleRepository = <A, E, R>(
	self: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | RepositoryConfigRefusedError, R> =>
	Effect.gen(function* () {
		const trust = yield* RepositoryTrust;
		return yield* (trust.consumer && !trust.sealed ? pin(self) : strict(self)).pipe(
			Effect.catchIf(
				(error): error is E & GitCommandError => RepositoryConfigRefusedError.fromKit(error) !== undefined,
				(error) => Effect.fail(RepositoryConfigRefusedError.fromKit(error) as RepositoryConfigRefusedError),
			),
		);
	});

/**
 * Grants a scope's bundle-repository reads the pin form: call it only where the code knows the git root is the
 * consumer's own repository (a bundle the resolver placed in no declared checkout) or one the consumer keeps themselves (a
 * checkout of `kind = "path"`). Inside {@link asDeclaredCheckout}
 * the grant is ignored. A trust grant: only the engine's `repositoryTrustFor` calls it.
 *
 * @internal
 */
export const asConsumerRepository = <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
	Effect.gen(function* () {
		const trust = yield* RepositoryTrust;
		return yield* trust.sealed ? self : Effect.provideService(self, RepositoryTrust, { consumer: true, sealed: false });
	});

/**
 * Seals a scope as a declared checkout's content: every bundle-repository read inside runs under the kit's strict
 * allow-list, whatever a nested scope grants.
 *
 * @public
 */
export const asDeclaredCheckout = <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
	Effect.provideService(inOwnRepository(self), RepositoryTrust, { consumer: false, sealed: true });
