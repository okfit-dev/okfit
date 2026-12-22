import { Git, GitRemote } from "@effected/git";
import type { GitHubClient, PullRequest } from "@effected/github";
import type { Context, Scope } from "effect";
import { Effect, Layer, Option, Path, Redacted, Result } from "effect";
import type { BundleSet, CheckoutEntry } from "../config/set.js";
import { scrubText } from "../failureText.js";
import { refusedConfigKeys, sameRemoteOf } from "../mounts/plumbing.js";
import { fetchUrl } from "../mounts/run.js";
import { inCheckout as untrusted, untrustedConfigMessage } from "./edits.js";
import { followedOffline } from "./followed.js";
import type { SubmitGitHub } from "./github.js";
import { resolveToken } from "./github.js";
import { SubmitRefusal } from "./policy.js";

/**
 * Policy refusals that only say "not a candidate": skipped, not refused, when no checkout is named.
 *
 * @internal
 */
export const NOT_CANDIDATE: ReadonlySet<string> = new Set<string>(["invalid", "not-present", "unmanaged", "read-only"]);

/** @internal */
export const LOCAL_REMOTE_MESSAGE =
	"the checkout's origin is not a network remote (a repository on this machine, or a helper transport); okfit submits only to a network remote, because a push to a local repository runs its own hooks";

/**
 * The branch a checkout follows on `origin`, resolved before the checkout moves: what {@link followedOffline} finds,
 * else the remote's `HEAD` at the URL as written.
 *
 * @internal
 */
export const followedOf = (checkout: CheckoutEntry, dir: string, url: string) =>
	Effect.gen(function* () {
		const local = yield* followedOffline(checkout, dir);
		if (Option.isSome(local)) return local.value;
		const git = yield* Git;
		const remote = yield* git.remoteHead(dir, url);
		return Option.match(remote, { onNone: () => "", onSome: (ref) => ref.replace(/^refs\/heads\//, "") });
	}).pipe(untrusted);

/**
 * Messages a caller reads never carry a credential-bearing URL, the token, or the checkout's own path.
 *
 * @internal
 */
export const scrubber =
	(dir: string, token: () => Option.Option<Redacted.Redacted<string>>) =>
	(text: string): string => {
		const value = token();
		return scrubText(text, {
			paths: [[dir, "<checkout>"]],
			...(Option.isSome(value) ? { token: Redacted.value(value.value) } : {}),
		});
	};

/**
 * The checkout's own gates against its repository, in order: its git config against the mount allow-list
 * (`untrusted-config`, or `local-remote` when only `remote.origin.url` is refused), its `origin` as written against
 * the declared repository (`origin-mismatch`), a local origin (`local-remote`, defence in depth behind the kit's own
 * refusal) and an operation in progress (`mid-operation`). Answers the origin URL as written, which every fetch and
 * push then names. Refusals are {@link SubmitRefusal}s with fixed messages; a git failure stays typed.
 *
 * @internal
 */
export const checkoutOrigin = (set: Pick<BundleSet, "projectRoot">, checkout: CheckoutEntry, dir: string) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const path = yield* Path.Path;
		const refuse = (code: SubmitRefusal["code"], message: string) =>
			Effect.fail(new SubmitRefusal({ checkout: checkout.name, code, message }));
		const keys = yield* refusedConfigKeys(dir).pipe(untrusted);
		// `remote.origin.url` is on okfit's own list, so refused alone it is the kit's network-only rule: the origin is a
		// local path, a `file://` URL or a helper transport.
		if (keys.length > 0 && keys.every((key) => key.toLowerCase() === "remote.origin.url")) {
			return yield* refuse("local-remote", LOCAL_REMOTE_MESSAGE);
		}
		if (keys.length > 0) return yield* refuse("untrusted-config", untrustedConfigMessage(keys));
		const origin = yield* git.remoteUrl(dir, { asWritten: true }).pipe(untrusted);
		const expected = fetchUrl(checkout, (relative) => path.resolve(set.projectRoot, relative));
		if (Option.isNone(origin) || !(yield* sameRemoteOf(origin.value, expected))) {
			return yield* refuse(
				"origin-mismatch",
				`the checkout's origin is not the repository it is declared as (${checkout.repo})`,
			);
		}
		const url = origin.value;
		if (Option.isSome(Option.flatMap(GitRemote.parse(url), GitRemote.localPath))) {
			return yield* refuse("local-remote", LOCAL_REMOTE_MESSAGE);
		}
		const operation = yield* git.operationInProgress(dir).pipe(untrusted);
		if (Option.isSome(operation)) {
			return yield* refuse(
				"mid-operation",
				`the checkout is in the middle of a ${operation.value}; finish or abort it first`,
			);
		}
		return url;
	});

/**
 * One token and one GitHub client per run, asked for by the first checkout that needs them: `token` resolves once
 * (`resolveToken`, its result kept, a refusal included), `services` builds `access.connect` once into `scope`, and
 * `tokenValue` is the resolved token for a scrubber (none before it resolves, or when it did not).
 *
 * @internal
 */
export const githubSession = (
	injected: Option.Option<Redacted.Redacted<string>>,
	access: SubmitGitHub["Service"],
	scope: Scope.Scope,
) => {
	let token: Option.Option<Result.Result<Redacted.Redacted<string>, SubmitRefusal>> = Option.none();
	let services: Option.Option<Context.Context<GitHubClient | PullRequest>> = Option.none();
	return {
		tokenValue: () =>
			Option.flatMap(token, (result) => (Result.isSuccess(result) ? Option.some(result.success) : Option.none())),
		token: Effect.suspend(() =>
			Option.isSome(token) ? Effect.succeed(token.value) : Effect.result(resolveToken(injected)),
		).pipe(Effect.tap((result) => Effect.sync(() => (token = Option.some(result))))),
		services: (value: Redacted.Redacted<string>) =>
			Option.isSome(services)
				? Effect.succeed(services.value)
				: Layer.buildWithScope(access.connect(value), scope).pipe(
						Effect.tap((context) => Effect.sync(() => (services = Option.some(context)))),
					),
	};
};

/**
 * What {@link githubSession} opens: a run's one token and one GitHub client.
 *
 * @internal
 */
export type GitHubSession = ReturnType<typeof githubSession>;
