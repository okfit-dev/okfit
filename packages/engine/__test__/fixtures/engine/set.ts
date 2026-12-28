import { OWN, note } from "../folderValidate.js";

/**
 * The project file of {@link PARITY_SET_FILES}: an own bundle `okf` and a `kind = "path"` checkout `cc` that declares
 * four bundles: `aa` and `bb` are good, `bad` has a config that is not TOML (it is `invalid`), and `ghost` has no
 * directory (it is `not-mounted`). `load_plugins = false` keeps its module of markdown
 * rules, `held`, from running (`markdown-rules-skipped`).
 */
const PARITY_SET_PROJECT =
	'load_plugins = false\n\n[lint.markdown]\nno_todo = "warn"\n\n[markdown.custom_rules.held]\nmodule = "rules/held.js"\nfiles = ["**/*.md"]\n\n[bundle]\npath = "okf"\nprofile = "none"\n\n[checkouts.cc]\nrepo = "o/n"\npath = "cc"\nkind = "path"\nbundles = ["aa", "bb", "bad", "ghost"]\n';

/** The git-ignored local file of {@link PARITY_SET_FILES}: it declares a bundle, `extra`, the project file does not. */
const PARITY_SET_LOCAL = '[bundles.extra]\npath = "extra"\n';

/**
 * A set of every kind of entry: an own bundle with a broken link, a checkout whose `aa` references a concept of `bb`
 * (one that is there, one that is not) and whose `bb` holds a key that belongs in the consumer's config (an entry
 * finding on a present bundle), an `invalid` and a `not-mounted` bundle, and `extra`, declared by the local file, whose plugin the project's `load_plugins = false` keeps from running. Without the local file the tree is the project's own.
 */
export const PARITY_SET_FILES: Readonly<Record<string, string>> = {
	"okfit.toml": PARITY_SET_PROJECT,
	"rules/held.js": "throw new Error(\"never imported\");\n",
	"okf/index.md": '---\nokf_version: "0.3"\n---\n\n# Index\n',
	"okf/idea.md": note("", "See [gone](missing.md)."),
	"cc/aa/okfit.toml": '[bundle]\npath = "."\nprofile = "none"\n\n[references.bb]\nrepo = "o/n"\npath = "bb"\n',
	"cc/aa/index.md": "# Index\n",
	"cc/aa/idea.md": note("resource: bb:ideas/x.md\nsources:\n  - resource: bb:ideas/gone.md\n"),
	// `repo` belongs in the consumer's config: the set reports `config-misplaced-key` against this present bundle.
	"cc/bb/okfit.toml": 'repo = "o/n"\n[bundle]\npath = "."\nprofile = "none"\n',
	"cc/bb/index.md": "# Index\n",
	"cc/bb/ideas/x.md": note(),
	"cc/bad/okfit.toml": "[lint\n",
	"cc/bad/index.md": "# Index\n",
	// `extra` declares a plugin, and the project's `load_plugins = false` keeps it from running: `plugin-not-loaded` on its config.
	"extra/okfit.toml": '[bundle]\npath = "."\nprofile = "none"\n\n[plugins.held]\npath = "held.js"\n',
	"extra/held.js": "throw new Error(\"never imported\");\n",
	"extra/index.md": "# Index\n",
	"extra/idea.md": note(),
};

/** The local file, as a tree to write beside {@link PARITY_SET_FILES}. */
export const PARITY_SET_LOCAL_FILE: Readonly<Record<string, string>> = { "okfit.local.toml": PARITY_SET_LOCAL };
