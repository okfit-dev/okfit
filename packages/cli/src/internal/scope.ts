import type { LoadedBundle } from "@okfit/core";
import { hiddenPathMessages } from "@okfit/core";
import type { RenderedDiagnostic } from "@okfit/engine";
import { Targets } from "@okfit/engine";
import { Effect } from "effect";

/**
 * Whether a finding of a bundle is about one of `files` (bundle-relative paths). `path-hidden-character` names no file, since
 * the path would carry the character, so it is matched by what it says of each path.
 *
 * @internal
 */
export const aboutFiles = (files: ReadonlySet<string>): ((diagnostic: RenderedDiagnostic) => boolean) => {
	const hidden = new Set([...files].flatMap(hiddenPathMessages));
	return ({ code, file, message }) =>
		files.has(file) || (file === "" && code === "path-hidden-character" && hidden.has(message));
};

/**
 * Narrow a rendered diagnostic list to the named targets. With no targets the
 * list is returned unchanged; otherwise each target resolves (any bundle file
 * is accepted, so an `index.md` or an undecodable file stays checkable) and
 * only the diagnostics about one of them survive (see {@link aboutFiles}).
 *
 * @internal
 */
export const scopeTo = (
	diagnostics: ReadonlyArray<RenderedDiagnostic>,
	targets: ReadonlyArray<string>,
	bundle: LoadedBundle,
	cwd: string,
) =>
	targets.length === 0
		? Effect.succeed(diagnostics)
		: Targets.resolve(targets, bundle, cwd, { files: true }).pipe(
				Effect.map((resolved) => diagnostics.filter(aboutFiles(new Set(resolved.map((target) => target.path))))),
			);
