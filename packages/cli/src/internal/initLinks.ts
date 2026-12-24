import { classifyLink } from "@okfit/engine";
import { Effect, FileSystem, Path, Runtime, Schema } from "effect";

/**
 * `okfit init` found a link at one of the files it would write, or at a directory above one that leaves the project
 * or dangles. Nothing was written: a scaffold file is never written through a link, so a repository that carries one cannot point the
 * scaffold at a file elsewhere. `path` is the absolute target; `renderFailure` relativises it to `cwd`. Exit 64,
 * like a target that already exists: the request is refused.
 *
 * @public
 */
export class InitLinkError extends Schema.TaggedError<InitLinkError>()("InitLinkError", {
	path: Schema.String,
	cwd: Schema.String,
}) {
	override readonly [Runtime.errorExitCode] = 64;
	override get message(): string {
		return "refusing to write through a symbolic link";
	}
}

/**
 * Fails {@link InitLinkError} for the first of `targets` that is a link itself, or sits under a link that leaves
 * `projectRoot` or dangles. A directory that is a link to another directory of the repository stays followed, as it
 * always was (a bundle directory that is an alias of a real one). `exists` cannot tell any of this: it follows a link
 * and answers `false` for a dangling one, so a pre-flight on `exists` alone would let the write create the file the link
 * points at. A check that finds nothing there (`NotFound`, such as a project root that does not exist yet) finds no link:
 * nothing under an absent root is linked. Any other failure of the check refuses the target, as a link does.
 */
export const refuseLinkedTargets = Effect.fn("Init.refuseLinkedTargets")(function* (
	projectRoot: string,
	targets: ReadonlyArray<string>,
	cwd: string,
) {
	const path = yield* Path.Path;
	const fs = yield* FileSystem.FileSystem;
	for (const target of targets) {
		// `readLink` succeeds exactly when the target itself is a link, whatever it points at.
		if (
			yield* fs.readLink(target).pipe(
				Effect.as(true),
				Effect.orElseSucceed(() => false),
			)
		) {
			return yield* new InitLinkError({ path: target, cwd });
		}
		const relative = path.relative(projectRoot, target);
		const inside = relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
		if (!inside) continue;
		// Only "nothing is there yet" finds no link. Any other failure of the check (a directory okfit may not search, a
		// name too long) cannot show that the write stays put, so it refuses like a link does.
		const classified = yield* classifyLink(projectRoot, relative).pipe(
			Effect.catchIf(
				(error) => error.reason._tag === "NotFound",
				() => Effect.succeed({ _tag: "Confined" } as const),
			),
			Effect.orElseSucceed(() => ({ _tag: "Outside" }) as const),
		);
		if (classified._tag === "Outside") return yield* new InitLinkError({ path: target, cwd });
	}
});
