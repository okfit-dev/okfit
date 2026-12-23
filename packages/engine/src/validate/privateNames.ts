import { Git } from "@effected/git";
import { GlobPattern, GlobPatternOptions } from "@effected/glob";
import type { MarkdownDocument } from "@effected/markdown";
import { MarkdownVisitor } from "@effected/markdown";
import { descend } from "@effected/walker";
import {
	Bundle,
	ConceptId,
	Diagnostic,
	DiagnosticRange,
	OkfitConfig,
	Reference,
	readConfinedPrefix,
} from "@okfit/core";
import { Effect, FileSystem, Option, Path, Result } from "effect";
import type { BundleEntry, BundleSet } from "../config/set.js";
import { locateDestination } from "../move/references.js";
import { confinedReal, realOrAbsent, stripSuffix, withinRoot } from "./repository.js";

/**
 * The finding's code, and the id it goes by in `EngineOptions.disabledChecks`.
 *
 * @internal
 */
export const PRIVATE_NAMED = "private-concept-named";

/** The files that are read, by base name, at any depth of the project. The one list of them. */
const FILE_NAMES: ReadonlyArray<string> = ["CLAUDE.md", "AGENTS.md", "README.md"];

/** No more of a file than this is read; a mention past it is not found. */
const MAX_FILE_BYTES = 1024 * 1024;

/** How a mention is written. The words are all a finding says of it: never its text, nor what it resolved to. */
const KIND_WORDS = {
	link: "a link",
	import: "an @path import",
	reference: "a named reference",
	code: "an inline code span",
} as const;

interface Mention {
	readonly kind: keyof typeof KIND_WORDS;
	readonly value: string;
	readonly offset: number;
	readonly length: number;
}

const WORD = /\S+/g;
const SPACE = /\s/;
const URI_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
/** What may stand around an import or a reference in a sentence without being part of it. */
const LEADING = /^[([{"'*_~]+/;
const TRAILING = /[)\]}"'*_~.,;:!?]+$/;
const ESCAPED = /\\([!-/:-@[-`{-~])/g;

/** Every place `document` may name a file or a concept, code blocks left out: what each names is not known yet. */
const mentionsOf = (document: MarkdownDocument): ReadonlyArray<Mention> => {
	const { source } = document;
	const mentions: Array<Mention> = [];
	for (const { node, url } of document.links) {
		if (url === undefined || (node.type !== "link" && node.type !== "image" && node.type !== "definition")) continue;
		const { start, end } = node.position;
		const at = locateDestination(source, node, url);
		mentions.push({
			kind: "link",
			value: url,
			offset: start.offset + Math.max(at, 0),
			length: at < 0 ? end.offset - start.offset : url.length,
		});
	}
	for (const event of MarkdownVisitor.walk(document.root)) {
		if (event._tag !== "Enter") continue;
		const { node } = event;
		if (node.type === "inlineCode") {
			const value = node.value.trim();
			const { start, end } = node.position;
			if (value !== "" && !SPACE.test(value))
				mentions.push({ kind: "code", value, offset: start.offset, length: end.offset - start.offset });
		} else if (node.type === "text") {
			const { start, end } = node.position;
			for (const word of source.slice(start.offset, end.offset).matchAll(WORD)) {
				const lead = LEADING.exec(word[0])?.[0].length ?? 0;
				const text = word[0].slice(lead).replace(TRAILING, "");
				const kind = text.startsWith("@") ? "import" : text.includes(":") ? "reference" : undefined;
				if (kind === undefined) continue;
				const value = (kind === "import" ? text.slice(1) : text).replace(ESCAPED, "$1");
				mentions.push({ kind, value, offset: start.offset + word.index + lead, length: text.length });
			}
		}
	}
	return mentions;
};

/**
 * The project's files named in {@link FILE_NAMES}, relative to `root` with `/`, and what the project lists in all:
 * `undefined` where git ignores nothing because there is no repository. A question git cannot answer for another reason
 * lists nothing: which files it ignores is then not known, and an ignored file is never read.
 */
const candidatesIn = (root: string) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const path = yield* Path.Path;
		const walked = Effect.gen(function* () {
			const pattern = yield* GlobPattern.compile(
				`**/{${FILE_NAMES.join(",")}}`,
				GlobPatternOptions.make({ dot: true }),
			);
			return yield* descend(pattern, { cwd: root, match: "file", onUnreadable: "record" });
		}).pipe(Effect.map(({ matches }) => ({ files: matches, listed: undefined })));
		return yield* Effect.all([git.lsFiles(root), git.untrackedFiles(root)]).pipe(
			Effect.map(([tracked, untracked]) => {
				const listed = new Set([...tracked.map((entry) => entry.path), ...untracked]);
				return { files: [...listed].filter((file) => FILE_NAMES.includes(path.basename(file))), listed };
			}),
			Effect.catchTag("NotARepositoryError", () => walked),
			Effect.orElseSucceed(() => ({ files: [], listed: undefined })),
		);
	});

/**
 * Whether a bundle-relative path is a concept of a bundle, asked of the disk one file at a time: no bundle is loaded, and
 * a file is opened only once every segment of its path is in its directory's listing, so a name that is not there is
 * never opened. Answers are kept for the life of the function.
 */
const conceptLookup = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const listings = new Map<string, ReadonlySet<string>>();
	const answers = new Map<string, boolean>();
	const holds = (directory: string, name: string) =>
		Effect.gen(function* () {
			const known =
				listings.get(directory) ??
				new Set(yield* fs.readDirectory(directory).pipe(Effect.orElseSucceed((): Array<string> => [])));
			listings.set(directory, known);
			return known.has(name);
		});
	const read = (root: string, id: ConceptId) =>
		Effect.gen(function* () {
			const file = ConceptId.toPath(id);
			if (ConceptId.isReservedFile(file)) return false;
			let directory = root;
			for (const segment of file.split("/")) {
				// What the bundle's own walk passes over.
				if (segment.startsWith(".") || segment === "node_modules") return false;
				if (!(yield* holds(directory, segment))) return false;
				directory = path.join(directory, segment);
			}
			const entry = yield* Effect.option(Bundle.readFile(root, file));
			return Option.exists(
				entry,
				(found) => "text" in found && Bundle.parseFile(file, found.text).concept !== undefined,
			);
		});
	return (root: string, written: string) =>
		Effect.gen(function* () {
			const id = Option.getOrUndefined(ConceptId.normalize(written));
			if (id === undefined) return false;
			const key = `${root}\n${id}`;
			const answer = answers.get(key) ?? (yield* read(root, id));
			answers.set(key, answer);
			return answer;
		});
});

const decoded = (url: string): string => {
	try {
		return decodeURIComponent(url);
	} catch {
		return url;
	}
};

/**
 * `private-concept-named`: a public file of the project (a `CLAUDE.md`, `AGENTS.md` or `README.md` outside every bundle
 * and checkout) names a concept of a bundle the config marks private. A finding of the set itself, not of any bundle.
 *
 * @remarks
 * A mention is a Markdown link, an `@path` import, a named reference (`name:path`, by the names the project's own bundle
 * declares or by a private bundle's name) or an inline code span that holds one path, reference or concept id. It counts
 * when it resolves to a concept of a private bundle that is present here; the bundle's root, an index and a file that is no
 * concept are not concepts. An id in a code span that is also a concept of a bundle that is not private, or a file of the
 * project itself, names nothing private.
 *
 * The finding holds the file, the range, how the mention is written and nothing else about it: the id, the path, the title
 * and the text of the mention never reach the message, a log line or a span. The bundle is named only where the project's
 * committed config writes its name (`BundleEntry.private`).
 *
 * With no private bundle present, git is not asked and no file is read. Files git ignores are left out. A file is read
 * confined to the project root, at most {@link MAX_FILE_BYTES} of it, and one that cannot be read or parsed has no finding.
 * The severity comes from the consumer's effective config; `off` reads nothing.
 *
 * @internal
 */
export const privateNameFindings = (
	set: BundleSet,
): Effect.Effect<ReadonlyArray<Diagnostic>, never, Git | FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const present = set.bundles.filter((entry) => entry.state === "present");
		const privates = present.filter((entry) => entry.private !== undefined);
		const severity = OkfitConfig.severityFor(set.config, PRIVATE_NAMED);
		if (privates.length === 0 || severity === "off") return [];
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const { projectRoot } = set;
		const isConcept = yield* conceptLookup;
		const real = (target: string) => realOrAbsent(target).pipe(Effect.orElseSucceed(() => Option.none<string>()));
		const realRoot = Option.getOrElse(yield* real(projectRoot), () => projectRoot);
		const posix = (relative: string) => relative.split(path.sep).join("/");

		const heldRoots = [...set.bundles.map((b) => [b.root, b.realRoot]), ...set.checkouts.map((c) => [c.path, c.real])]
			.flat()
			.filter((root) => root !== undefined);
		const isHeld = (file: string) => heldRoots.some((root) => withinRoot(root, file, path));

		// The names a reference may start with: what the project's own bundle declares, then the private bundles' own names.
		const declared = Option.match(set.own, { onNone: () => [], onSome: (own) => [...own.references.values()] });
		const roots = new Map<string, string | undefined>([
			...privates.map((entry) => [entry.name, entry.root] as const),
			...declared.map((root) => [root.name, Option.getOrUndefined(root.local)] as const),
		]);
		const names = new Set(roots.keys());

		/** The private bundle that holds the concept an absolute path names, with or without its `.md`. */
		const byPath = (target: string) =>
			Effect.gen(function* () {
				const file = target.endsWith(".md") ? target : `${target}.md`;
				for (const entry of privates) {
					if (withinRoot(entry.root, file, path))
						return (yield* isConcept(entry.root, posix(path.relative(entry.root, file)))) ? entry : undefined;
				}
				// A bundle reached through a link in the project: only a path the project itself holds is resolved.
				if (!withinRoot(projectRoot, file, path)) return undefined;
				const resolved = Option.getOrUndefined(yield* real(file));
				if (resolved === undefined) return undefined;
				for (const entry of privates) {
					if (entry.realRoot === undefined || !withinRoot(entry.realRoot, resolved, path)) continue;
					return (yield* isConcept(entry.root, posix(path.relative(entry.realRoot, resolved)))) ? entry : undefined;
				}
				return undefined;
			});
		const byId = (value: string, from: string) =>
			Effect.gen(function* () {
				const id = stripSuffix(value);
				const entry = Option.getOrUndefined(yield* Effect.findFirst(privates, ({ root }) => isConcept(root, id)));
				if (entry === undefined) return undefined;
				for (const other of present) {
					if (other.private === undefined && (yield* isConcept(other.root, id))) return undefined;
				}
				for (const base of [from, projectRoot]) {
					const file = path.join(base, id);
					if (withinRoot(projectRoot, file, path) && (yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false))))
						return undefined;
				}
				return entry;
			});
		/** The private bundle a mention in a file of the directory `from` names a concept of. */
		const named = (
			{ kind, value }: Mention,
			from: string,
		): Effect.Effect<BundleEntry | undefined, never, FileSystem.FileSystem | Path.Path> =>
			Effect.gen(function* () {
				if (kind !== "import") {
					const reference = Option.getOrUndefined(Reference.parse(value, names));
					if (reference !== undefined) {
						const root = roots.get(reference.name);
						return root === undefined
							? undefined
							: yield* byPath(path.join(root, stripSuffix(decoded(reference.path))));
					}
				}
				if (kind === "reference" || URI_SCHEME.test(value) || value.startsWith("//")) return undefined;
				// GitHub decodes a link's destination; an import and a code span are read as written.
				const written = stripSuffix(kind === "link" ? decoded(value) : value);
				if (written === "" || written.endsWith("/") || written.startsWith("~")) return undefined;
				if (kind === "import") return yield* byPath(path.resolve(from, written));
				const beside = written.startsWith("/") ? path.join(projectRoot, written) : path.resolve(from, written);
				const found = yield* byPath(beside);
				if (found !== undefined || kind === "link") return found;
				return (yield* byPath(path.join(projectRoot, written))) ?? (yield* byId(written, from));
			});

		const { files, listed } = yield* candidatesIn(projectRoot);
		const outside = files.filter((file) => !isHeld(path.join(projectRoot, file))).toSorted();
		const read = new Set(outside.map((file) => path.join(realRoot, file)));
		const diagnostics: Array<Diagnostic> = [];
		for (const file of outside) {
			const absolute = path.join(projectRoot, file);
			const target = Option.getOrUndefined(
				yield* confinedReal(projectRoot, absolute).pipe(Effect.orElseSucceed(() => Option.none<string>())),
			);
			if (target === undefined || isHeld(target)) continue;
			if (target !== path.join(realRoot, file)) {
				// A link inside the project: its target is read once, and never when git ignores it.
				if (read.has(target) || listed?.has(posix(path.relative(realRoot, target))) === false) continue;
				read.add(target);
			}
			const prefix = yield* Effect.option(readConfinedPrefix(projectRoot, absolute, MAX_FILE_BYTES, { realRoot }));
			if (Option.isNone(prefix)) continue;
			const parsed = Bundle.parseDocument(new TextDecoder("utf-8").decode(prefix.value.bytes));
			if (Result.isFailure(parsed)) continue;
			for (const mention of mentionsOf(parsed.success)) {
				const entry = yield* named(mention, path.dirname(absolute));
				if (entry === undefined) continue;
				const whose = entry.private?.nameable === true ? `private bundle "${entry.name}"` : "a private bundle";
				diagnostics.push(
					Diagnostic.make({
						file,
						code: PRIVATE_NAMED,
						severity,
						message: `${KIND_WORDS[mention.kind]} here names a concept of ${whose}, so this public file says the concept exists; remove it, or point at the bundle's root or its root index.md`,
						range: DiagnosticRange.fromDocument(parsed.success, mention.offset, mention.length),
					}),
				);
			}
		}
		return diagnostics;
	});
