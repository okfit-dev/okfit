/** A concept of the `Note` type; `extra` is frontmatter lines placed before the closing fence. */
export const note = (extra = "", body = "An idea."): string =>
	`---\ntype: Note\ntitle: Idea\ndescription: An idea.\nstatus: stable\n${extra}---\n\n# Idea\n\n${body}\n`;

/** A bundle's own `okfit.toml` with no profile, so no step reaches git history; `extra` is more tables. */
export const OWN = (extra = ""): string => `[bundle]\npath = "."\nprofile = "none"\n${extra}`;

/** The project file of {@link SET_TREE}: an own bundle `okf` and a checkout `cc` that holds `aa` and `bb`. */
const SET_PROJECT =
	'[bundle]\npath = "okf"\nprofile = "none"\n\n[checkouts.cc]\nrepo = "o/n"\npath = "cc"\nkind = "path"\nbundles = ["aa", "bb"]\n';

/**
 * A project with an own bundle whose concept has a broken link, and a checkout of two bundles: `aa` references a
 * concept of `bb` by name that is there, and one that is not (`reference-missing`).
 */
export const SET_TREE: Readonly<Record<string, string>> = {
	"okfit.toml": SET_PROJECT,
	"okf/index.md": '---\nokf_version: "0.3"\n---\n\n# Index\n',
	"okf/idea.md": note("", "See [gone](missing.md)."),
	"cc/aa/okfit.toml": OWN('\n[references.bb]\nrepo = "o/n"\npath = "bb"\n'),
	"cc/aa/index.md": "# Index\n",
	"cc/aa/idea.md": note("resource: bb:ideas/x.md\nsources:\n  - resource: bb:ideas/gone.md\n"),
	"cc/bb/okfit.toml": OWN(),
	"cc/bb/index.md": "# Index\n",
	"cc/bb/ideas/x.md": note(),
};

/**
 * A project whose `aa` references a concept of `pv`, a bundle only the git-ignored local file declares: the reference
 * resolves as a concept of a loaded bundle, so the full tier advises `reference-local-only`.
 */
export const LOCAL_REFERENCE_TREE: Readonly<Record<string, string>> = {
	"okfit.toml": '[bundle]\npath = "okf"\nprofile = "none"\n\n[bundles.aa]\npath = "aa"\n',
	"okfit.local.toml": '[bundles.pv]\npath = "pv"\n',
	"okf/index.md": "# Index\n",
	"aa/okfit.toml": OWN('\n[references.pvt]\nrepo = "o/n"\npath = "pv"\n'),
	"aa/index.md": "# Index\n",
	"aa/idea.md": note("resource: pvt:decisions/x.md\n"),
	"pv/okfit.toml": OWN(),
	"pv/index.md": "# Index\n",
	"pv/decisions/x.md": note(),
};

/** `bb`'s own config once it declares the reference `pvt`, which {@link STALE_CONTEXT_TREE} starts without. */
export const BB_REFERENCING = OWN('\n[references.pvt]\nrepo = "o/n"\npath = "pv"\n');

/**
 * {@link LOCAL_REFERENCE_TREE} with a second bundle, `bb`, that declares no reference although its concept refers to
 * `pvt:decisions/y.md`, a concept `pv` does not have yet: `pv`'s `decisions/y.md` is written after the first event.
 */
export const STALE_CONTEXT_TREE: Readonly<Record<string, string>> = {
	...LOCAL_REFERENCE_TREE,
	"okfit.toml": '[bundle]\npath = "okf"\nprofile = "none"\n\n[bundles.aa]\npath = "aa"\n\n[bundles.bb]\npath = "bb"\n',
	"bb/okfit.toml": OWN(),
	"bb/index.md": "# Index\n",
	"bb/idea.md": note("resource: pvt:decisions/y.md\n"),
};

/** The checkout of {@link REFUSED_TREE}'s `infra` bundle: its git config is made to name a key okfit will not run git under. */
export const STAMPED =
	"---\ntype: Decision\ntitle: Stamped\ndescription: Asks git.\nstatus: stable\ngenerated: { by: human:jsmith@acme, at: 2020-01-01T00:00:00Z }\n---\n\n# Stamped\n\nBody.\n";

/** An own bundle and a declared checkout whose bundle `infra` runs the provenance lint (so it reaches the checkout's git). */
export const REFUSED_TREE: Readonly<Record<string, string>> = {
	"okfit.toml":
		'[bundle]\npath = "okf"\nprofile = "none"\n\n[checkouts.knowledge]\nrepo = "acme/knowledge"\npath = "mounts/knowledge"\nkind = "clone"\nbundles = ["infra"]\n',
	"okf/index.md": "# Index\n",
	"mounts/knowledge/infra/okfit.toml": '[bundle]\nprofile = "software-project"\n',
	"mounts/knowledge/infra/index.md": "# Index\n",
	"mounts/knowledge/infra/decisions/stamped.md": STAMPED,
};

/**
 * Two folders, one under the other, each with an own bundle at its root: the inner bundle's root lies inside the
 * outer one's. A set cannot hold nested bundles, so the nesting is across folders. Each of `top.md` and `sub/idea.md`
 * has one broken link.
 */
export const NESTED_TREE: Readonly<Record<string, string>> = {
	"okfit.toml": OWN(),
	"index.md": "# Top\n",
	"top.md": note("", "See [gone](missing.md)."),
	"sub/okfit.toml": OWN(),
	"sub/index.md": "# Sub\n",
	"sub/idea.md": note("", "See [gone](missing.md)."),
};

/**
 * Two bundles, `aa` and `cc`, that both reference a concept `y` of `pv`, a bundle only the git-ignored local file
 * declares. `y` is not there yet: a test writes it after the first context is built.
 */
export const TWO_REFERENCING_TREE: Readonly<Record<string, string>> = {
	"okfit.toml": '[bundle]\npath = "okf"\nprofile = "none"\n\n[bundles.aa]\npath = "aa"\n\n[bundles.cc]\npath = "cc"\n',
	"okfit.local.toml": '[bundles.pv]\npath = "pv"\n',
	"okf/index.md": "# Index\n",
	"aa/okfit.toml": OWN('\n[references.pvt]\nrepo = "o/n"\npath = "pv"\n'),
	"aa/index.md": "# Index\n",
	"aa/idea.md": note("resource: pvt:decisions/y.md\n"),
	"cc/okfit.toml": OWN('\n[references.pvt]\nrepo = "o/n"\npath = "pv"\n'),
	"cc/index.md": "# Index\n",
	"cc/idea.md": note("resource: pvt:decisions/y.md\n"),
	"pv/okfit.toml": OWN(),
	"pv/index.md": "# Index\n",
	"pv/decisions/x.md": note(),
};
