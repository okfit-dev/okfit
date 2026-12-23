import { note } from "../folderValidate.js";
import type { CodesProject } from "./codes.js";

// The fixture tree of the suppression parity report (`__test__/engine/paritySuppressions.int.test.ts`): each form of
// comment over findings of core, of the markdown rules and of git, and each way a comment earns a finding of its own. The report is stored in `fixtures/json/engine-parity-suppressions.json`.

const PROJECT = `[bundle]
path = "okf"
profile = "none"

[lint]
non_concept_unlisted = "off"
missing_index = "off"
resource_untracked = "warn"

[lint.markdown]
no_bare_urls = "warn"
no_inline_html = "warn"

[overrides.old]
files = ["okf/old/**"]

[overrides.old.lint]
broken_links = "off"
`;

const BOTH = "See [gone](gone.md) and https://example.com/bare.";

const NEXT_LINE = `<!-- okfit-disable-next-line markdown/no-bare-urls, broken-links -- the page is gone -->
${BOTH}

<!-- okfit-disable-next-line broken-links -->

<!-- markdownlint-disable-next-line MD034 -->
${BOTH}

Kept: ${BOTH}

> Quoted.
> <!-- okfit-disable-next-line markdown/* -->
> ${BOTH}

\`\`\`html
<!-- okfit-disable-file broken-links -->
\`\`\`

As text: \`<!-- okfit-disable-file broken-links -->\`.
`;

const RANGES = `<!-- okfit-disable markdown/*, broken-links -->

${BOTH} A <b>tag</b>.

<!-- okfit-enable markdown/no-inline-html -->

${BOTH} A <b>tag</b>.

<!-- okfit-enable -->

<!-- okfit-enable broken-links markdown/* -->

${BOTH} A <b>tag</b>.
`;

const WHOLE_FILE = `<!-- okfit-disable-file resource-untracked, markdown/no-bare-urls -->

${BOTH}
`;

const WRONG = `<!-- okfit-disable-next-line markdown/no-bare-urls -->
Nothing here.

<!-- okfit-disable frontmatter-unclosed -->

<!-- okfit-disable -->

<!-- okfit-disable broken_links, no-bare-urls, nope/*, suppression-unused -->

<!-- okfit-disable-line broken-links -->

<!-- okfit-disable stale -->
`;

/** A bundle under no profile whose files hold comments; `untracked.md` is a file git does not track. */
export const SUPPRESSIONS_TREE: CodesProject = {
	committed: {
		"okfit.toml": PROJECT,
		"okf/index.md":
			'---\nokf_version: "0.3"\n---\n\n<!-- okfit-disable-file markdown/no-bare-urls -->\n\n# Index\n\n* [Silent](old/silent.md) - See https://example.com/bare.\n',
		"okf/next-line.md": note("", NEXT_LINE),
		"okf/ranges.md": note("", RANGES),
		"okf/whole-file.md": note("resource: ../notes.txt\n", WHOLE_FILE),
		"okf/wrong.md": note("", WRONG),
		"okf/old/silent.md": note("", `${BOTH}\n\n<!-- okfit-disable broken-links -->\n`),
	},
	uncommitted: { "notes.txt": "Not tracked.\n" },
};
