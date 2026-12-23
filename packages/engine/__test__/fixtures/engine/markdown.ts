import { note } from "../folderValidate.js";
import type { CodesProject } from "./codes.js";

// The fixture tree of the markdown parity report (`__test__/engine/parityMarkdown.int.test.ts`): seeded violations of
// {@link SEEDED_RULES} over a concept, an index, a log and files that are no concept.
//
// `fixtures/json/markdownlint-findings.json` holds what markdownlint itself reports for the same files. It was made once,
// with markdownlint-cli2 0.24.2 (markdownlint 0.42.2), which no test runs: the tree was written
// to an empty directory with MARKDOWNLINT_CONFIG as `.markdownlint.json`, and this was run in it:
//
//   markdownlint-cli2 "okf/**/*.md"
//
// Each `<file>:<line>[:<column>] error <names> <message>` line it printed is one entry, in its order. Make it again the
// same way when the tree changes; never write it from okfit's own report.

/** The `config` markdownlint was run with: {@link MARKDOWN_TREE}'s levels and settings in markdownlint's own spelling. */
export const MARKDOWNLINT_CONFIG = {
	default: true,
	"line-length": { line_length: 100, tables: false },
	"no-inline-html": { allowed_elements: ["br"] },
	"proper-names": { names: ["JavaScript"], code_blocks: false },
	"no-trailing-spaces": false,
} as const;

const PROJECT = `[bundle]
path = "okf"
profile = "none"

[lint]
non_concept_unlisted = "off"
broken_links = "off"

[lint.markdown]
default = "warn"
line_length = "error"
no_trailing_spaces = "off"

[markdown.rules.line-length]
line_length = 100
tables = false

[markdown.rules.no-inline-html]
allowed_elements = ["br"]

[markdown.rules.proper-names]
names = ["JavaScript"]
code_blocks = false
`;

const LONG = "This line is longer than one hundred characters, which is the length that the settings of the rule allow here.";

/** Rules about headings and blocks, in a concept, whose frontmatter offsets every line. */
const HEADINGS = note(
	"",
	`# Second title

### Skipped a level

##No space

##  Two spaces

  ## Indented

## Trailing:

## Same

Text.

## Same
Text right under a heading.
`,
);

const BLOCKS = `# Blocks

* star
- dash

1. one
3. three


Two blank lines above.\t

\`\`\`
no language
\`\`\`
${LONG}

<!-- markdownlint-disable-next-line line-length -->
${LONG}

| a | b |
| --- | --- |
| 1 |

***

---

**Bold line as a heading**

> quote

> another quote
`;

const INLINE = `# Inline

A <b>tag</b>, a line<br>break and https://example.com/bare.

Some javascript, * spaced *, \` code \` and [ link ](https://example.com).

![](image.png) and [empty]() and (reversed)[https://example.com].

A [fragment](#nowhere), a [click here](https://example.com) and __strong__ with **strong**.

Trailing spaces are off here.   

<!-- markdownlint-disable no-bare-urls -->

https://example.com/quiet

<!-- markdownlint-enable no-bare-urls -->

No newline at the end.`;

/** The rules the tree breaks, by code, sorted: what the report must raise, so a rule that falls silent fails the test. */
export const SEEDED_RULES: ReadonlyArray<string> = [
	"markdown/blanks-around-fences",
	"markdown/blanks-around-headings",
	"markdown/blanks-around-lists",
	"markdown/descriptive-link-text",
	"markdown/fenced-code-language",
	"markdown/heading-increment",
	"markdown/heading-start-left",
	"markdown/hr-style",
	"markdown/line-length",
	"markdown/link-fragments",
	"markdown/no-alt-text",
	"markdown/no-bare-urls",
	"markdown/no-blanks-blockquote",
	"markdown/no-duplicate-heading",
	"markdown/no-emphasis-as-heading",
	"markdown/no-empty-links",
	"markdown/no-hard-tabs",
	"markdown/no-inline-html",
	"markdown/no-missing-space-atx",
	"markdown/no-multiple-blanks",
	"markdown/no-multiple-space-atx",
	"markdown/no-reversed-links",
	"markdown/no-space-in-emphasis",
	"markdown/no-space-in-links",
	"markdown/no-trailing-punctuation",
	"markdown/ol-prefix",
	"markdown/proper-names",
	"markdown/single-title",
	"markdown/single-trailing-newline",
	"markdown/strong-style",
	"markdown/table-column-count",
	"markdown/ul-style",
];

/** A bundle under no profile, linted with every rule but one. */
export const MARKDOWN_TREE: CodesProject = {
	committed: {
		"okfit.toml": PROJECT,
		"okf/index.md": '---\nokf_version: "0.3"\n---\n\n# Index\n* [Headings](headings.md) - Rules about headings.\n',
		"okf/log.md": "# Log\n\n## 2026-09-02\n\n* **Update**: Added https://example.com/log.\n",
		"okf/headings.md": HEADINGS,
		"okf/blocks.md": BLOCKS,
		"okf/inline.md": INLINE,
		"okf/clean.md": "# Clean\n\nNothing to report.\n",
	},
};
