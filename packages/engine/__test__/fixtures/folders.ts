/** A bundle's own `okfit.toml`: governs the directory it sits in, with no profile so no step reaches git history. */
export const OWN = '[bundle]\npath = "."\nprofile = "none"\n';

/** A config file that is not TOML. */
export const BROKEN = "this = is = not toml\n";

/** Where the codec puts the syntax error of {@link BROKEN}: the second word of the first line, `is` (UTF-16 offsets). */
export const BROKEN_RANGE = { offset: 7, length: 2, line: 0, character: 7 };

/** The project file of {@link PROJECT_TREE}: one checkout whose root config discovers its bundles. */
export const PROJECT = `[checkouts.shared]
repo = "savvy-web/okf-sandbox"
path = "bundles/shared"

[lint]
broken_links = "error"
`;

/** The git-ignored local override of {@link PROJECT_TREE}: it adds a key the project file does not have. */
export const LOCAL = '[lint]\nmissing_index = "error"\n';

/** A project with a local override and one checkout of two bundles, `kit` and `patterns`. */
export const PROJECT_TREE: Readonly<Record<string, string>> = {
	"okfit.toml": PROJECT,
	"okfit.local.toml": LOCAL,
	"bundles/shared/okfit.toml": '[bundle_set]\ndiscover = ["*/okfit.toml"]\n',
	"bundles/shared/kit/okfit.toml": '[bundle]\npath = "."\nprofile = "none"\n',
	"bundles/shared/kit/index.md": "# Kit\n",
	"bundles/shared/patterns/okfit.toml": OWN,
	"bundles/shared/patterns/index.md": "# Patterns\n",
};

/** The checkout root config of {@link STAGED_TREE}: it discovers only `patterns`. */
export const ROOT_PATTERNS = '[bundle_set]\ndiscover = ["patterns/okfit.toml"]\n';

/** The checkout root config that also discovers `kit`: a bundle named like {@link stagedProject}'s own bundle. */
export const ROOT_ALL = '[bundle_set]\ndiscover = ["*/okfit.toml"]\n';

/** The project file of {@link STAGED_TREE}: its own bundle `<name>` and one checkout, which is another repository's content. */
export const stagedProject = (name: string): string =>
	`[bundle]\npath = "okf"\nname = "${name}"\n\n[checkouts.shared]\nrepo = "savvy-web/okf-sandbox"\npath = "bundles/shared"\n`;

/**
 * A project whose own bundle is `kit` beside a path checkout holding two directories, `kit` and `patterns`, that
 * the checkout's root config discovers. The root config as written finds only `patterns`; {@link ROOT_ALL} also finds a
 * bundle named `kit`, and the project's own `kit` then makes a set that cannot exist.
 */
export const STAGED_TREE: Readonly<Record<string, string>> = {
	"okfit.toml": stagedProject("kit"),
	"okf/index.md": "# Own\n",
	"bundles/shared/okfit.toml": ROOT_PATTERNS,
	"bundles/shared/kit/okfit.toml": OWN,
	"bundles/shared/kit/index.md": "# Kit\n",
	"bundles/shared/patterns/okfit.toml": OWN,
	"bundles/shared/patterns/index.md": "# Patterns\n",
};

/** Two bundles that one project declares under one name: the set they describe cannot exist. */
export const COLLIDING = '[bundle]\npath = "okf"\nname = "dup"\n\n[bundles.dup]\npath = "other"\n';

/** The tree the colliding project needs besides its project file. */
export const COLLIDING_TREE: Readonly<Record<string, string>> = {
	"okf/index.md": "# Okf\n",
	"other/okfit.toml": OWN,
	"other/index.md": "# Other\n",
};

/** A project of its own bundle and two more, each governed by an `okfit.toml` that is the consumer's own (no checkout). */
export const TWO_BUNDLES_TREE: Readonly<Record<string, string>> = {
	"okfit.toml": '[bundle]\npath = "okf"\nname = "own"\n\n[bundles.alpha]\npath = "alpha"\n\n[bundles.beta]\npath = "beta"\n',
	"okf/index.md": "# Own\n",
	"alpha/okfit.toml": OWN,
	"alpha/index.md": "# Alpha\n",
	"beta/okfit.toml": OWN,
	"beta/index.md": "# Beta\n",
};

/**
 * A project of its own bundle and a `kind = "path"` checkout of three bundles: `aa` declares no references, `bb` declares
 * one to `aa`, and `cl` is a bundle a test makes fail to load (by blocking the read of its `index.md`).
 */
export const REFERENCING_TREE: Readonly<Record<string, string>> = {
	"okfit.toml":
		'[bundle]\npath = "okf"\nname = "own"\nprofile = "none"\n\n[checkouts.cc]\nrepo = "o/n"\npath = "cc"\nkind = "path"\nbundles = ["aa", "bb", "cl"]\n',
	"okf/index.md": "# Own\n",
	"cc/aa/okfit.toml": OWN,
	"cc/aa/index.md": "# Aa\n",
	"cc/bb/okfit.toml": `${OWN}\n[references.aa]\nrepo = "o/n"\npath = "aa"\n`,
	"cc/bb/index.md": "# Bb\n",
	"cc/cl/okfit.toml": OWN,
	"cc/cl/index.md": "# Cl\n",
};

/** {@link REFERENCING_TREE} where `aa` references `bb` and `bb` references `cl`: a chain that must not be followed. */
export const CHAINED_TREE: Readonly<Record<string, string>> = {
	...REFERENCING_TREE,
	"cc/aa/okfit.toml": `${OWN}\n[references.bb]\nrepo = "o/n"\npath = "bb"\n`,
	"cc/bb/okfit.toml": `${OWN}\n[references.cl]\nrepo = "o/n"\npath = "cl"\n`,
};

/** A directory name with a control character in it: another repository can name a directory anything its file system allows. */
export const BELL_DIR = "mid\u0007dle";

/** The project file of {@link BELL_TREE} before it declares the checkout: its own bundle only. */
export const BELL_PROJECT_OWN = '[bundle]\npath = "okf"\nname = "own"\n';

/** The project file of {@link BELL_TREE} once it declares the checkout. */
export const BELL_PROJECT_WITH_CHECKOUT = `${BELL_PROJECT_OWN}\n[checkouts.shared]\nrepo = "savvy-web/okf-sandbox"\npath = "bundles/shared"\n`;

/**
 * A project and a checkout whose root config discovers two bundles, `outer` and `inner`, the second under a directory
 * named {@link BELL_DIR} inside the first: declaring the checkout makes a set that cannot exist, and the reason names both
 * real paths, the nested one with the control character in it.
 */
export const BELL_TREE: Readonly<Record<string, string>> = {
	"okfit.toml": BELL_PROJECT_OWN,
	"okf/index.md": "# Own\n",
	"bundles/shared/okfit.toml": '[bundle_set]\ndiscover = ["*/okfit.toml", "*/*/*/okfit.toml"]\n',
	"bundles/shared/outer/okfit.toml": OWN,
	"bundles/shared/outer/index.md": "# Outer\n",
	[`bundles/shared/outer/${BELL_DIR}/inner/okfit.toml`]: OWN,
	[`bundles/shared/outer/${BELL_DIR}/inner/index.md`]: "# Inner\n",
};

/** The project file of one folder of {@link SHARED_TREE}: its own bundle `<name>` and the one checkout every folder shares. */
export const sharedProject = (name: string): string =>
	`[bundle]\npath = "okf"\nname = "${name}"\n\n[checkouts.shared]\nrepo = "savvy-web/okf-sandbox"\npath = "../bundles/shared"\n`;

/**
 * Two folders, `a` and `b`, that each declare the one checkout beside them, so its root config is a file both read. `a`'s
 * own bundle is `own` and `b`'s is `kit`, so {@link ROOT_ALL} (which also discovers a `kit`) makes a set only `a` can have.
 */
export const SHARED_TREE: Readonly<Record<string, string>> = {
	"a/okfit.toml": sharedProject("own"),
	"a/okf/index.md": "# Own\n",
	"b/okfit.toml": sharedProject("kit"),
	"b/okf/index.md": "# Kit\n",
	"bundles/shared/okfit.toml": ROOT_PATTERNS,
	"bundles/shared/kit/okfit.toml": OWN,
	"bundles/shared/kit/index.md": "# Kit\n",
	"bundles/shared/patterns/okfit.toml": OWN,
	"bundles/shared/patterns/index.md": "# Patterns\n",
};

/** The project file two folders share: its own bundle and a second one, `extra`, in a directory of its own. */
export const SHARED_PROJECT_GOOD = '[bundle]\npath = "okf"\nname = "own"\n\n[bundles.extra]\npath = "other"\n';

/** {@link SHARED_PROJECT_GOOD} with `extra` moved onto the own bundle's directory: bundles share one directory, wherever the project root is. */
export const SHARED_PROJECT_BAD = '[bundle]\npath = "okf"\nname = "own"\n\n[bundles.extra]\npath = "okf"\n';

/** The tree of the folders that share one project file: the file sits above both, and each root has its own `okf`. */
export const SHARED_PROJECT_TREE: Readonly<Record<string, string>> = {
	"okfit.toml": SHARED_PROJECT_GOOD,
	"okf/index.md": "# Own\n",
	"b/okf/index.md": "# Own\n",
};

/** A project file that is not TOML, with the syntax error on its first line. */
export const SYNTAX_LINE_1 = "[oops\n";

/** A project file with the same syntax error on its third line. */
export const SYNTAX_LINE_3 = 'a = 1\nb = 2\n[oops\n';
