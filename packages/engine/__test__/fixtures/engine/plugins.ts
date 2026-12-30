import type { CodesProject } from "./codes.js";

/** The text of a plugin's module that defines the type `Note` under `name`, written against the contract `contract`. */
const plugin = (name: string, contract = 1, extra = ""): string =>
	`export default { contract: ${contract}, name: "${name}", types: { Note: { description: "A note." } }${extra} };\n`;

const INDEX = '---\nokf_version: "0.3"\n---\n\n# Index\n';

/**
 * A project that raises every code about a plugin: `aa` and `bb` both give the type `Note`, a style of `aa` names a rule it does not have, `broken` is no plugin and
 * `later` is written against a contract that does not exist yet. The bundle `mounted` lies in a checkout with no
 * `trusted = true`, so the plugin its own config declares does not run. The module of markdown rules `gone` is not there.
 */
export const PLUGINS_TREE: CodesProject = {
	committed: {
		"package.json": '{ "type": "module" }\n',
		"okfit.toml": [
			"[bundle]",
			'path = "okf"',
			'profile = "none"',
			"",
			"[checkouts.ss]",
			'repo = "o/n"',
			'path = "ss"',
			'kind = "path"',
			'bundles = ["mounted"]',
			"",
			"[plugins.bb]",
			'path = "tools/bb.js"',
			'types = ["Note"]',
			"",
			"[plugins.aa]",
			'path = "tools/aa.js"',
			'types = ["Note"]',
			"",
			"[plugins.broken]",
			'path = "tools/broken.js"',
			"",
			"[plugins.later]",
			'path = "tools/later.js"',
			"",
			"[lint.markdown]",
			'no_todo = "warn"',
			"",
			"[markdown.custom_rules.gone]",
			'module = "rules/gone.js"',
			'files = ["**/*.md"]',
			"",
		].join("\n"),
		"tools/aa.js": plugin("aa", 1, ", styles: { docs: { rules: { gone: true } } }"),
		"tools/bb.js": plugin("bb"),
		"tools/broken.js": "export default 1;\n",
		"tools/later.js": plugin("later", 99),
		"okf/index.md": INDEX,
		"okf/a.md": "---\ntype: Note\ntitle: A\ndescription: A note.\nstatus: stable\n---\n\n# A\n\nBody.\n",
		"ss/mounted/okfit.toml": '[bundle]\npath = "."\nprofile = "none"\n\n[plugins.aa]\npath = "../aa.js"\n',
		"ss/mounted/index.md": INDEX,
		"ss/aa.js": plugin("aa"),
	},
};
