import type { LintCode } from "@okfit/core";
import { note, OWN } from "../folderValidate.js";
import { SHAPE_DOCUMENTS, SHAPE_OTHER_DOCUMENTS } from "../shapes.js";

// Fixture trees for the every-code parity oracle (`__test__/engine/parity.int.test.ts`): together with `single.ts` and
// `set.ts` they raise every `LintCode` a fixture can raise. Each project is seeded as a real repository
// (`seedRepo`: `committed` is committed at a pinned date, `uncommitted` is left untracked), so the git-backed lints
// have a history to read. A finding's wording is not asserted here; the stored reports pin it.

/** A project of {@link CodesProject}'s shape: what to commit, what to leave untracked, and the links to make. */
export interface CodesProject {
	/** Written and committed at the pinned seed date. */
	readonly committed: Readonly<Record<string, string>>;
	/** Written after the commit, so untracked. */
	readonly uncommitted?: Readonly<Record<string, string>>;
	/** Symbolic links made after the commit: path (relative to the project) to link text. */
	readonly links?: Readonly<Record<string, string>>;
}

/** The codes no stored report raises, each with the test that pins it and why a fixture cannot. @internal */
export interface UncoveredCode {
	readonly code: LintCode;
	/** The test file (relative to the repository root) that pins the code. */
	readonly test: string;
	readonly reason: string;
}

/**
 * The codes a fixture tree cannot raise deterministically. A code joins this list only when no fixture can raise it.
 */
export const UNCOVERED_CODES: ReadonlyArray<UncoveredCode> = [
	{
		code: "walk-unreadable",
		test: "packages/core/__test__/Bundle.test.ts",
		reason:
			"a directory that cannot be read needs a platform state (a non-root user and a mode the temp directory then cannot be removed under); core's test injects the failure through a faulty file system",
	},
	{
		code: "read-changed",
		test: "packages/core/__test__/Bundle.test.ts",
		reason:
			"a file that changes while it is read is a race; core's test swaps the file at the moment of the read through a trap on the file system",
	},
	{
		code: "resource-changed",
		test: "packages/engine/__test__/cited/check.test.ts",
		reason:
			"it needs a digest a verification recorded, and a stored report from before the code was added has none; the test verifies a concept and then changes the file it cites",
	},
	{
		code: "secret-detected",
		test: "packages/engine/__test__/checks/secrets.test.ts",
		reason:
			"the reports are made with no secret scanner, which has no build for every platform they are made on; the engine's test finds secrets through a fake one",
	},
	{
		code: "checkout-unsettled",
		test: "packages/engine/__test__/settle/unsettled.test.ts",
		reason:
			"it reads the record in the git directory of a mounted checkout, and these projects mount none; its test writes records into one, and unsettledRun.int.test.ts runs it through the engine",
	},
];

/** The pinned instant of the seeded commits (`seedRepo`): a concept stamped with it has no `generated-at-drift`. */
const SEEDED = "2026-09-02T00:00:00Z";

/** A `generated` block by `by`, stamped at the seed date. */
const stamped = (by: string): string => `generated:\n  by: ${by}\n  at: ${SEEDED}\n`;

/** A concept of `type` with `lines` (each ending in a newline) in its frontmatter and `body` under the heading. */
const concept = (type: string, lines: string, body = "Body."): string =>
	`---\ntype: ${type}\ntitle: ${type}\ndescription: A ${type}.\n${lines}---\n\n# ${type}\n\n${body}\n`;

/** The root index every project carries, declaring the version the config disagrees with in {@link BUNDLE_TREE}. */
const ROOT_INDEX = '---\nokf_version: "0.3"\n---\n\n# Index\n';

/**
 * The project file of {@link BUNDLE_TREE}. The unknown top-level key and the `okf_version` the root index does not
 * declare are the config's own findings; the `[lint]` table moves some codes off their defaults so re-severity is pinned.
 */
const BUNDLE_PROJECT = [
	'okf_version = "0.2"',
	'mystery_key = "kept"',
	"",
	"[bundle]",
	'path = "okf"',
	'profile = "none"',
	'non_concepts = ["README.md"]',
	"",
	"[actors]",
	'humans = ["human:ada", "human:eve@example.com"]',
	"",
	"[lint]",
	'status_missing = "info"',
	'broken_links = "error"',
	'missing_index = "info"',
	'actor_prefix_unknown = "warn"',
	'legacy_timestamp = "warn"',
	'hard_wrapped_paragraph = "info"',
	'cited_concept_missing = "info"',
	"",
	"[types.Note]",
	"",
	"[types.Strict]",
	'required = ["owner"]',
	"",
	"[types.Strict.fields.kind]",
	'description = "Which kind."',
	"",
	"[types.Strict.fields.kind.values]",
	'alpha = "The first."',
	'beta = "The second."',
	"",
	"[types.Gated]",
	"require_verified = true",
	"",
	// scaffold-invalid: a required key the derived template fills in, and a scaffold that declares no option for it.
	"[types.Unscaffoldable]",
	'required = ["owner"]',
	"",
	"[types.Unscaffoldable.scaffold.options.title]",
	'description = "The title."',
	"required = true",
	"",
].join("\n");

/**
 * One own bundle that raises every core lint code a file tree can: the load-time ones (a concept's frontmatter families,
 * the reserved files, the links) and each rule over the loaded bundle, two findings of a code in two files where it
 * allows. The git-backed and clock-backed codes are in {@link STATE_TREE}.
 */
export const BUNDLE_TREE: CodesProject = {
	committed: {
		"okfit.toml": BUNDLE_PROJECT,
		"outside.md": "# Outside\n\nA file beside the bundle, not in it.\n",
		// index-metadata-invalid: a title that is not a string.
		"okf/index.md": '---\nokf_version: "0.3"\ntitle: 5\n---\n\n# Index\n',
		// log-frontmatter: a log with frontmatter.
		"okf/log.md": "---\ntitle: Log\n---\n\n# Log\n",
		// frontmatter-missing and non-concept-unlisted; type-missing and non-concept-unlisted.
		"okf/nofront.md": "# No frontmatter\n\nNot a concept.\n",
		"okf/notype.md": "---\ntitle: No type\n---\n\n# No type\n",
		// unknown-type, twice (this one and the attested computation below).
		"okf/mystery.md": concept("Mystery", "status: stable\n"),
		// missing-index: `loose` and `deep` and `deep/inner` have no index.md.
		"okf/loose/inner.md": note(),
		"okf/deep/inner/x.md": note(),
		// path-hidden-character: a file name, and a directory name over two files.
		"okf/zero\u200bwidth.md": note(),
		"okf/rtl\u202edir/a.md": note(),
		"okf/rtl\u202edir/b.md": note(),
		// required-key-missing (missing and empty) and field-value-unknown, in two files.
		"okf/strict-a.md": concept("Strict", "status: stable\nkind: gamma\n"),
		"okf/strict-b.md": concept("Strict", 'status: stable\nowner: ""\nkind: delta\n'),
		// require-verified-unmet, and one whose status is unknown (value-unknown at load, a different message here).
		"okf/gated-a.md": concept("Gated", "status: stable\n"),
		"okf/gated-b.md": concept("Gated", "status: bogus\n"),
		// verified-before-change (and verified-drift): verified before the last change.
		"okf/before-change.md": note(`${stamped("human:ada")}verified:\n  - by: human:ada\n    at: 2026-08-01T00:00:00Z\n`),
		// computation-runtime-missing and computation-missing at load and over the bundle (and unknown-type).
		"okf/computation.md": "---\ntype: Attested Computation\ntitle: Attested\ndescription: No runtime.\nstatus: stable\n---\n\n# Attested\n\nNo computation.\n",
		// actor-prefix-unknown: an actor with a prefix okfit does not know.
		"okf/prefix-a.md": note(stamped("bot:ci")),
		"okf/prefix-b.md": note(stamped("robot:r2")),
		// actor-email: an email in `generated.by` and in a verifier; verified-actor-unknown: a verifier the config does not list.
		"okf/email.md": note(`${stamped("human:ada@example.com")}verified:\n  - by: human:bob@example.com\n    at: ${SEEDED}\n`),
		"okf/unknown-verifier.md": note(`${stamped("human:ada")}verified:\n  - by: human:bob\n    at: ${SEEDED}\n`),
		// footnote-source-unknown and footnote-undefined.
		"okf/footnotes.md": note(
			"sources:\n  - resource: https://example.com/a\n    id: known\n",
			"A claim.[^known] Another.[^other] A third.[^unwritten]\n\n[^known]: Written.\n\n[^other]: Written, not a source.",
		),
		"okf/footnotes-b.md": note("", "A claim.[^lonely]"),
		// broken-links: a missing file and a heading the target lacks.
		"okf/broken-a.md": note("", "See [gone](missing.md) and [heading](clean.md#nowhere)."),
		"okf/broken-b.md": note("", "See [gone](also-missing.md)."),
		"okf/clean.md": note(),
		// superseded-by-orphan: set but the status is not deprecated; superseded-by-unresolved: deprecated, replaced by a file that is no concept.
		"okf/orphan-a.md": note("superseded_by: clean.md\n"),
		"okf/orphan-b.md": note("superseded_by: clean.md\n"),
		"okf/unresolved-a.md": concept("Note", "status: deprecated\nsuperseded_by: README.md\n"),
		"okf/unresolved-b.md": concept("Note", "status: deprecated\nsuperseded_by: unresolved-b.md\n"),
		// status-missing: no status and no verified entry.
		"okf/no-status-a.md": concept("Note", ""),
		"okf/no-status-b.md": concept("Note", ""),
		// legacy-timestamp.
		"okf/legacy.md": note("timestamp: 2026-09-02T00:00:00Z\n"),
		// hard-wrapped-paragraph: in a concept and in a file that `non_concepts` lists, which is silent otherwise.
		"okf/wrapped.md": note("", "One paragraph\nover two lines."),
		"okf/README.md": "# Readme\n\nAnother paragraph\nover two lines.\n",
		// cited-concept-missing: ids in code spans that no file has, below a directory that holds concepts.
		"okf/cites-a.md": note("", "See `loose/gone` and `deep/inner/gone.md`."),
		"okf/cites-b.md": note("", "See `loose/gone`, not `loose/inner`."),
		// family-invalid: okfit's own integrity family is not a mapping.
		"okf/family.md": note("x-okfit-integrity: nope\n"),
		// entry-ignored: a source with no resource; value-malformed: a tag that is not a string.
		"okf/entry.md": note("sources:\n  - author: human:ada\n"),
		"okf/malformed.md": note("tags:\n  - fine\n  - 5\n"),
	},
	// symlink-escape: a link that resolves nowhere and one that leaves the bundle.
	links: { "okf/dangling.md": "nowhere.md", "okf/leak.md": "../outside.md" },
};

/** The project file of {@link STATE_TREE}: `generated-at-drift` is an error, an agent is set, and two resource codes move. */
const STATE_PROJECT = [
	"[bundle]",
	'path = "okf"',
	'profile = "none"',
	"",
	"[actors]",
	'agent = "claude/4"',
	'humans = ["human:ada"]',
	"",
	"[lint]",
	'generated_at_drift = "error"',
	'source_resource_missing = "error"',
	'resource_untracked = "info"',
	'surface_unmatched = "error"',
	"",
].join("\n");

/** A concept stamped by the project's agent at the seed date, with `lines` more frontmatter. */
const agentNote = (lines = "", body?: string): string => note(`${stamped("claude/4")}${lines}`, body);

/**
 * One own bundle, with an agent and a set clock, that raises the codes that read git or the clock or the disk beside the
 * bundle: both tiers of `generated-at-drift`, `generated-at-future`, `stale`, `verified-drift`, `generated-missing`, the
 * resource codes (missing, outside the project, gitignored, untracked) and `surface-unmatched`.
 */
export const STATE_TREE: CodesProject = {
	committed: {
		"okfit.toml": STATE_PROJECT,
		".gitignore": "ignored.txt\n",
		"docs/readme.txt": "Not a Markdown file.\n",
		"okf/index.md": ROOT_INDEX,
		// generated-at-drift, tier 1: the recorded body digest is not the body's.
		"okf/body-drift.md": agentNote("x-okfit-integrity:\n  generated:\n    body: 0123456789abcdef\n"),
		// generated-at-drift, tier 2: no recorded digest, and generated.at is not the commit's date.
		"okf/git-drift-a.md": note("generated:\n  by: claude/4\n  at: 2020-01-01T00:00:00Z\n"),
		"okf/git-drift-b.md": note("generated:\n  by: claude/4\n  at: 2020-02-02T00:00:00Z\n"),
		// generated-at-future: later than the clock (and so drifted from the commit).
		"okf/future-a.md": note("generated:\n  by: claude/4\n  at: 2026-12-01T00:00:00Z\n"),
		"okf/future-b.md": note("generated:\n  by: claude/4\n  at: 2026-12-02T00:00:00Z\n"),
		// stale: stale_after is before the clock.
		"okf/stale-a.md": agentNote("stale_after: 2026-06-01T00:00:00Z\n"),
		"okf/stale-b.md": agentNote("stale_after: 2026-07-01T00:00:00Z\n"),
		// verified-drift: a human verified it and no binding records what.
		"okf/unbound-a.md": agentNote(`verified:\n  - by: human:ada\n    at: ${SEEDED}\n`),
		"okf/unbound-b.md": agentNote(`verified:\n  - by: human:ada\n    at: ${SEEDED}\n`),
		// generated-missing: no block, and a block with no readable `by`.
		"okf/missing-generated-a.md": note(),
		"okf/missing-generated-b.md": note(`generated:\n  at: ${SEEDED}\n`),
		// source-resource-missing, resource-outside-project, resource-ignored, resource-untracked: each in two files.
		"okf/resources-a.md": agentNote(
			"resource: ../gone.txt\nsources:\n  - resource: ../../../outside.txt\n  - resource: ../ignored.txt\n  - resource: ../untracked.txt\n",
		),
		"okf/resources-b.md": agentNote(
			"resource: ../gone-too.txt\nsources:\n  - resource: ../../../outside-too.txt\n  - resource: ../ignored.txt\n  - resource: ../untracked.txt\n",
		),
		// surface-unmatched: a glob under a directory that is not there, and one under a directory that matches nothing.
		"okf/surface-a.md": concept("Surface", `${stamped("claude/4")}status: stable\nresource: ../src/**/*.ts\n`),
		"okf/surface-b.md": concept("Surface", `${stamped("claude/4")}status: stable\nresource: ../docs/**/*.md\n`),
	},
	uncommitted: { "ignored.txt": "Ignored.\n", "untracked.txt": "Untracked.\n" },
};

/** The project file of {@link PUBLICATIONS_TREE}: the software-project profile, with the drift code moved to `info`. */
const PUBLICATIONS_PROJECT = [
	"[bundle]",
	'path = "okf"',
	'profile = "software-project"',
	"",
	"[lint]",
	'status_missing = "off"',
	"",
	"[lint.okfit]",
	'publication_drift = "info"',
	"",
].join("\n");

/** A concept of `type` the software-project profile accepts, with `lines` more frontmatter. */
const profiled = (type: string, lines = "", body = "Body."): string =>
	`---\ntype: ${type}\ntitle: ${type}\ndescription: A ${type}.\nstatus: stable\n${lines}---\n\n# ${type}\n\n${body}\n`;

/**
 * One own bundle under the software-project profile, the only one that runs the publication lints: a publication whose
 * rendered sources changed or were never stamped (`okfit/publication-drift`), and two whose surface or sources resolve to
 * nothing or to the wrong type (`okfit/publication-orphan`).
 */
export const PUBLICATIONS_TREE: CodesProject = {
	committed: {
		"okfit.toml": PUBLICATIONS_PROJECT,
		"README.md": "# Readme\n",
		"okf/index.md": ROOT_INDEX,
		"okf/project.md": profiled("Project"),
		"okf/surfaces/index.md": "# Surfaces\n",
		"okf/surfaces/readme.md": profiled("Surface", "resource: ../../README.md\nx-okfit-kind: readme\nx-okfit-audience: users\n"),
		"okf/conventions/index.md": "# Conventions\n",
		"okf/conventions/a.md": profiled("Convention", "stale_after: 2027-01-01T00:00:00Z\n"),
		"okf/conventions/b.md": profiled("Convention", "stale_after: 2027-01-01T00:00:00Z\n"),
		"okf/publications/index.md": "# Publications\n",
		// okfit/publication-drift: a source whose body is not the stamped one, and one never stamped.
		"okf/publications/drift.md": profiled(
			"Publication",
			"resource: ../../README.md\nx-okfit-surface: ../surfaces/readme.md\nx-okfit-renders:\n  - path: ../conventions/a.md\n    body: 0123456789abcdef\n  - path: ../conventions/b.md\n",
		),
		// okfit/publication-orphan: a surface that is no concept and a source that is no concept.
		"okf/publications/orphan-a.md": profiled(
			"Publication",
			"resource: ../../README.md\nx-okfit-surface: ../surfaces/gone.md\nx-okfit-renders:\n  - path: ../conventions/nowhere.md\n    body: 0123456789abcdef\n",
		),
		// okfit/publication-orphan: a surface that is a concept of another type, and renders that is not a list.
		"okf/publications/orphan-b.md": profiled(
			"Publication",
			"resource: ../../README.md\nx-okfit-surface: ../conventions/a.md\nx-okfit-renders: nothing\n",
		),
	},
};

/** The own bundle's config of {@link REFERENCES_TREE}. */
const REFERENCES_PROJECT = '[bundle]\npath = "okf"\nprofile = "none"\n\n[bundles.aa]\npath = "aa"\n';

/** What `aa` declares: a reference to a bundle only the local file declares, and one to a repository nothing mounts. */
const REFERENCES_AA = OWN(
	[
		"",
		"[references.pvt]",
		'repo = "o/n"',
		'path = "pv"',
		"",
		"[references.kit]",
		'repo = "x/kit"',
		'path = "kit"',
		"",
		"[lint]",
		'reference_not_mounted = "warn"',
		'reference_local_only = "error"',
		"",
	].join("\n"),
);

/**
 * A set that raises the four named-reference codes: `aa` declares `pvt` (a bundle only the local file declares:
 * `reference-local-only`) and `kit` (a repository nothing mounts: `reference-not-mounted`), and writes a name it never
 * declared (`reference-undeclared`) and a path `pvt` does not have (`reference-missing`), each in two files. The local file
 * is untracked, so the set's own `config-local-tracked` finding is not in the report.
 */
export const REFERENCES_TREE: CodesProject = {
	committed: {
		"okfit.toml": REFERENCES_PROJECT,
		"okf/index.md": ROOT_INDEX,
		"aa/okfit.toml": REFERENCES_AA,
		"aa/index.md": "# Index\n",
		"aa/idea-a.md": note(
			"resource: pvt:decisions/x.md\nsources:\n  - resource: kit:src/a.ts\n  - resource: nope:file.md\n  - resource: pvt:decisions/gone.md\n",
		),
		"aa/idea-b.md": note(
			"resource: pvt:decisions/x.md\nsources:\n  - resource: kit:src/b.ts\n  - resource: nope:other.md\n  - resource: pvt:decisions/gone-too.md\n",
		),
		"pv/okfit.toml": OWN(),
		"pv/index.md": "# Index\n",
		"pv/decisions/index.md": "# Decisions\n",
		"pv/decisions/x.md": note(),
	},
	uncommitted: { "okfit.local.toml": '[bundles.pv]\npath = "pv"\n' },
};

/**
 * A set that raises `private-concept-named`, by a link and by an id in a code span: its README names two concepts of a
 * bundle the project marks private. A finding of the set itself that asks git, so only the full tier has it.
 */
export const PRIVATE_TREE: CodesProject = {
	committed: {
		"okfit.toml": '[bundle]\npath = "okf"\nprofile = "none"\n\n[bundles.pv]\npath = "pv"\nprivate = true\n',
		"okf/index.md": ROOT_INDEX,
		"pv/okfit.toml": OWN(),
		"pv/index.md": "# Index\n",
		"pv/decisions/index.md": "# Decisions\n",
		"pv/decisions/x.md": note(),
		"pv/decisions/y.md": note(),
		"README.md": "# Project\n\nSee [the bundle](pv/index.md), [x](pv/decisions/x.md) and `decisions/y`.\n",
	},
};

/**
 * The project file of {@link INTERLEAVED_TREE}: two keys every `Note` must carry, and the link code an error so it reads
 * apart from the rule findings that share a file.
 */
const INTERLEAVED_PROJECT = [
	"[bundle]",
	'path = "okf"',
	'profile = "none"',
	"",
	"[lint]",
	'broken_links = "error"',
	"",
	"[types.Note]",
	'required = ["owner", "team"]',
	"",
].join("\n");

/** A body of two links that go nowhere. */
const TWO_BROKEN = "See [one](missing-one.md) and [two](missing-two.md).";

/**
 * Three concepts whose walk order is not their id order (`a-b.md` and `a.b.md` walk before `a.md`, but the ids order
 * `a`, `a-b`, `a.b`), with load-time findings of two codes alternating along the walk (`value-unknown`, `legacy-timestamp`,
 * `value-unknown`), and in every file two findings of one rule code at one range (`required-key-missing` for both keys)
 * beside two of another (`broken-links`). The envelope sorts by file, so only the order of these ties and the stored raw
 * order show a difference.
 */
export const INTERLEAVED_TREE: CodesProject = {
	committed: {
		"okfit.toml": INTERLEAVED_PROJECT,
		"okf/index.md": ROOT_INDEX,
		"okf/a-b.md": concept("Note", "status: bogus\n", TWO_BROKEN),
		"okf/a.b.md": concept("Note", "status: stable\ntimestamp: 2026-09-02T00:00:00Z\n", TWO_BROKEN),
		"okf/a.md": concept("Note", "status: bogus\n", TWO_BROKEN),
	},
};

/**
 * The project file of {@link SHAPES_TREE}: no profile (the default profile declares no shape), and the shapes written in
 * the file itself. A Runbook wants Trigger, Steps (a numbered list) and an end state with two links, in that order; a
 * Glossary wants text under its title and no section; a Note has no shape; a Fixture has its shape switched off. `aa` is
 * mounted, with a file of its own that gives its Runbook a different shape. The lines that switch noise off leave the
 * shape findings alone in the report.
 */
const SHAPES_PROJECT = [
	"[bundle]",
	'path = "okf"',
	'profile = "none"',
	"",
	"[bundles.aa]",
	'path = "aa"',
	"",
	"[lint]",
	'status_missing = "off"',
	'missing_index = "off"',
	'generated_missing = "off"',
	"",
	"[types.Runbook.shape]",
	'order = ["trigger", "steps", "observable-end-state"]',
	"",
	"[types.Runbook.shape.sections.trigger]",
	'heading = "Trigger"',
	"",
	"[types.Runbook.shape.sections.steps]",
	'heading = "Steps"',
	'contains = ["ordered_list"]',
	"",
	"[types.Runbook.shape.sections.observable-end-state]",
	'heading = "Observable end state"',
	'aliases = ["End state"]',
	"min_links = 2",
	"",
	"[types.Glossary.shape]",
	'lead = "required"',
	'extra_sections = "forbid"',
	"",
	"[types.Note]",
	"",
	"[types.Fixture]",
	"shape = false",
	"",
].join("\n");

/** What `aa` declares: a Runbook that wants a Rollback and nothing else, and a Glossary with no shape. */
const SHAPES_AA = OWN(
	[
		"",
		"[lint]",
		'status_missing = "off"',
		'missing_index = "off"',
		'generated_missing = "off"',
		"",
		"[types.Runbook.shape.sections.rollback]",
		'heading = "Rollback"',
		"",
		"[types.Glossary]",
		"",
	].join("\n"),
);

/**
 * An own bundle of documents that depart from the shapes of their types, one code or more each (`checks/shape.test.ts`
 * describes every document), and a mounted bundle `aa` whose own shapes apply to its documents and not the own bundle's: its
 * Runbook lacks a Rollback (`shape-section-missing`), and its Glossary, which the own bundle's shape would report, is silent.
 */
export const SHAPES_TREE: CodesProject = {
	committed: {
		"okfit.toml": SHAPES_PROJECT,
		"okf/index.md": ROOT_INDEX,
		...Object.fromEntries(Object.entries(SHAPE_DOCUMENTS).map(([file, text]) => [`okf/${file}`, text])),
		"aa/okfit.toml": SHAPES_AA,
		"aa/index.md": "# Index\n",
		...Object.fromEntries(Object.entries(SHAPE_OTHER_DOCUMENTS).map(([file, text]) => [`aa/${file}`, text])),
	},
};

/** A sentence of 50 words. */
const FIFTY_WORDS = `It ${"runs and ".repeat(24)}ends.`;

/** One concept that departs from `plain` twice, and holds the same phrase in code, where it is nobody's prose. */
const STYLE_BODY = `${FIFTY_WORDS} Run it in order\nto see. Never \`in order to\`.`;

/** A plugin whose style `docs` avoids two phrases and limits a paragraph. */
const HOUSE = `export default {
	contract: 1,
	name: "house",
	style_rules: {
		ends: { title: "ends", guidance: "Write stops.", level: "info", check: { kind: "word", word: "stops", replaces: { ends: "report" } } },
		order: { title: "to", guidance: "Write to.", check: { kind: "word", word: "to", replaces: { "in order to": "report" } } },
		short: { title: "Short", guidance: "One sentence.", check: { kind: "paragraph-length", max_sentences: 1 } },
	},
	styles: { docs: { rules: { ends: true, order: true, short: true } } },
};
`;

/**
 * A bundle that selects the default profile's style `plain`, whose type `Entry` wants a section of five words. `aa` holds the
 * same concept, is mounted and selects nothing, so nothing is reported for it; `bb` selects a style of its own plugin, with
 * two phrases of its own, each at its own level, and a limit for a paragraph; and a README outside the bundles is no concept, so no style judges it.
 */
export const STYLE_TREE: CodesProject = {
	committed: {
		"okfit.toml": [
			"[bundle]",
			'path = "okf"',
			'style = "plain"',
			"",
			"[bundles.aa]",
			'path = "aa"',
			"",
			"[bundles.bb]",
			'path = "bb"',
			"",
			"[markdown]",
			'files = ["README.md"]',
			"",
			"[types.Entry.shape.sections.why]",
			'heading = "Why"',
			"min_words = 5",
			"",
		].join("\n"),
		"README.md": `# Read me\n\n${STYLE_BODY}\n`,
		"okf/index.md": ROOT_INDEX,
		"okf/project.md": concept("Project", "status: stable\n"),
		"okf/a.md": concept("Entry", "status: stable\n", `${STYLE_BODY}\n\n## Why\n\nToo short.`),
		"aa/okfit.toml": OWN(""),
		"aa/index.md": "# Index\n",
		"aa/a.md": concept("Note", "status: stable\n", STYLE_BODY),
		"bb/okfit.toml": OWN('style = "house/docs"\n\n[plugins.house]\npath = "house.mjs"\n'),
		"bb/house.mjs": HOUSE,
		"bb/index.md": "# Index\n",
		"bb/a.md": concept("Note", "status: stable\n", STYLE_BODY),
	},
};

/**
 * The project file of {@link OVERRIDES_TREE}. By code unit the ids apply as `drafts`, `gone`, `indexes`, `strict`: `drafts`
 * silences the broken links under `okf/drafts`, `strict` raises those under `okf/strict`, `indexes` raises a finding by the
 * kind of file it is about, and `gone` selects nothing.
 */
const OVERRIDES_PROJECT = [
	"[bundle]",
	'path = "okf"',
	'profile = "none"',
	"",
	"[bundles.aa]",
	'path = "aa"',
	"",
	"[overrides.drafts]",
	'files = ["okf/drafts/**"]',
	"",
	"[overrides.drafts.lint]",
	'broken_links = "off"',
	"",
	"[overrides.gone]",
	'files = ["okf/gone/**"]',
	"",
	"[overrides.gone.lint]",
	'broken_links = "off"',
	"",
	"[overrides.indexes]",
	'kinds = ["index"]',
	"",
	"[overrides.indexes.lint]",
	'missing_index = "error"',
	"",
	"[overrides.strict]",
	'files = ["okf/strict/**"]',
	"",
	"[overrides.strict.lint]",
	'broken_links = "error"',
	"",
].join("\n");

/** What `aa` declares: globs relative to its own root, one that matches there and one spelt from the consumer's root. */
const OVERRIDES_AA = OWN(
	[
		"",
		"[overrides.ideas]",
		'files = ["ideas/**", "aa/ideas/**"]',
		"",
		"[overrides.ideas.lint]",
		'broken_links = "info"',
		"",
	].join("\n"),
);

/**
 * An own bundle whose overrides change a severity by path (off in `drafts`, `error` in `strict`, the default elsewhere) and
 * by kind of file, with one override whose glob matches nothing (`override-unmatched`), and a mounted bundle `aa` whose own
 * overrides are judged against its own root.
 */
export const OVERRIDES_TREE: CodesProject = {
	committed: {
		"okfit.toml": OVERRIDES_PROJECT,
		"okf/index.md": ROOT_INDEX,
		"okf/a.md": note("", "See [gone](missing.md)."),
		"okf/drafts/index.md": "# Drafts\n",
		"okf/drafts/b.md": note("", "See [gone](missing.md)."),
		// missing-index: `strict` has no index.md.
		"okf/strict/c.md": note("", "See [gone](missing.md)."),
		"aa/okfit.toml": OVERRIDES_AA,
		"aa/index.md": "# Index\n",
		"aa/ideas/index.md": "# Ideas\n",
		"aa/ideas/x.md": note("", "See [gone](missing.md)."),
	},
};
