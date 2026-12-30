import type { PluginDefinition } from "@okfit/core";
import { definePlugin } from "@okfit/sdk";
import { ProfileKeys } from "../ProfileKeys.js";
import { DOCS_PRESETS } from "./presets/index.js";
import { projectCheck } from "./project.js";
import { publicationsCheck } from "./publications.js";
import { PLAIN, STYLE_GROUPS, STYLE_RULES } from "./styles/index.js";

/** The `[types.Project.scaffold]` body: the text `okfit init` writes into `project.md`, under `# {title}`. */
const PROJECT_BODY = [
	"# {title}",
	"",
	"## Purpose",
	"",
	"Describe what this project is for in one paragraph.",
	"",
	"## Boundaries",
	"",
	"Describe what this project owns and what it deliberately leaves to others.",
	"",
	"## Non-goals",
	"",
	"List what this project will not do, so a reader never infers it from silence.",
	"",
].join("\n");

/**
 * The plugin okfit ships, `okfit`: a definition like any other plugin's, loaded by the one loader. Its codes are
 * `okfit/<name>`: the three `project-*` codes (the one-Project-at-the-root rule) and the two `publication-*` codes (a
 * Publication's rendered page against the concepts it renders). It declares the writing style `plain` and selects it for
 * nobody.
 *
 * It holds one profile, `software-project`, which takes all its types and tags. The profile's own tables set ONLY
 * `bundle.non_concepts` (the four names OKF 0.3 section 3.2 lists, each matched at any depth including the bundle root),
 * `concepts` and two `lint` opinions: `status_missing = "warn"` (a software project wants every concept's status written
 * down rather than read from silence) and the six codes of core's `shape` check at `off` (ten types carry a shape drawn
 * from the bodies real concepts have, and a project opts in to the findings). `okf_version`, `bundle.path`,
 * `bundle.profile`, `lifecycle`, `actors` and the rest of `lint` are inherited from `OkfitConfig.DEFAULTS` by whoever
 * merges. `actors.agent` is deliberately unset: which agent writes is a fact about the repository, not about the
 * software-project shape. Every string is plain text, a one-sentence description and at most two-sentence guidance. No
 * explicit `required = []` anywhere.
 *
 * @public
 */
export const okfitPlugin: PluginDefinition = definePlugin({
	name: "okfit",
	description: "What okfit ships: the software-project profile, with its types, tags, writing style and checks.",
	style_groups: STYLE_GROUPS,
	style_rules: STYLE_RULES,
	styles: { plain: PLAIN },
	types: {
		Project: {
			description: "The repository's root concept: its purpose, boundaries, and non-goals.",
			guidance:
				"Exactly one Project exists and it lives at the bundle root as the project file. State the purpose in one paragraph and list what is deliberately out of scope so a reader never infers boundaries from silence.",
			scaffold: {
				options: { title: { description: "The project's name: the title of the project file.", required: true } },
				frontmatter: {
					title: "{title}",
					description: "What this project is, its boundaries, and its non-goals.",
					status: "draft",
				},
				body: PROJECT_BODY,
				file: "project.md",
			},
			shape: {
				order: ["purpose", "boundaries", "non-goals"],
				sections: {
					purpose: { heading: "Purpose" },
					boundaries: { heading: "Boundaries" },
					"non-goals": { heading: "Non-goals" },
				},
			},
		},
		Module: {
			description: "A unit of code with an owner and a boundary.",
			guidance:
				"One per workspace package, plugin, website, action, worker, test harness, or config dependency. Link to the Decisions that shaped it and the Conventions it is bound by.",
			required: ["resource", ProfileKeys.kind],
			fields: {
				[ProfileKeys.kind]: {
					description: "What sort of unit this is; drives which conventions apply.",
					values: {
						workspace: "The monorepo root: tooling, CI, release, shared config.",
						package: "A publishable npm package under packages/.",
						website: "A docs or marketing site, usually RSPress.",
						plugin: "A Claude Code or editor plugin distributed outside npm.",
						action: "A GitHub Action.",
						worker:
							"A detached runtime unit, such as a sidecar or worker bundle, spawned by another module with its own lifecycle and not itself a package or action.",
						harness:
							"A private test-only package or package group that exercises built artifacts and is never published.",
						"config-dependency":
							"A package consumed through pnpm configDependencies rather than dependencies, loaded before the workspace resolves.",
					},
				},
				resource: {
					description:
						"A path relative to this concept file, normally escaping the bundle, for example ../../packages/core.",
					kind: "path",
				},
				[ProfileKeys.layer]: {
					description:
						"The dependency layer this module sits in under the repository's own layering scheme, for example L2, so a reader can query every module at one layer.",
				},
				[ProfileKeys.pins]: {
					description:
						"Paths to the sibling Module concepts this module is exact-version-pinned alongside, one entry per sibling.",
					kind: "path",
				},
			},
			shape: {
				order: ["purpose", "layout"],
				sections: {
					purpose: { heading: "Purpose" },
					layout: { heading: "Layout", required: false },
				},
			},
		},
		Decision: {
			description: "A choice made, the alternatives rejected, and why.",
			guidance:
				"Edit a Decision when the choice still stands and its text has drifted or is incomplete, which voids its verification until a human verifies it again; deprecate it and write a successor only when the choice itself changes and its history matters: set superseded_by on the deprecated Decision to the successor, and supersedes on the successor to the Decision it replaces. Name the file for the topic in two to four words, not the conclusion, which goes in the title.",
			require_verified: true,
			fields: {
				[ProfileKeys.supersedes]: { description: "The Decision this one replaces.", kind: "path" },
			},
			shape: {
				order: ["context", "decision", "alternatives-rejected", "consequences"],
				sections: {
					context: { heading: "Context" },
					decision: { heading: "Decision" },
					"alternatives-rejected": {
						heading: "Alternatives rejected",
						aliases: ["Rejected", "Alternatives considered"],
					},
					consequences: { heading: "Consequences" },
				},
			},
		},
		Convention: {
			description: "A rule contributors and agents must follow.",
			guidance:
				"State the rule as an instruction rather than a description of current behaviour. Give it a staleness window so it is re-examined on a cadence instead of rotting silently.",
			shape: {
				order: ["rule", "why", "where-stated"],
				sections: {
					rule: { heading: "Rule" },
					why: { heading: "Why", required: false },
					"where-stated": { heading: "Where stated", aliases: ["Where it's restated"], required: false },
				},
			},
		},
		Interface: {
			description: "A contract others depend on.",
			guidance:
				"Document the contract from the consumer's side: what stays stable, not how it is built. Point resource at the file, endpoint, or schema the promise lives in.",
			required: [ProfileKeys.kind],
			fields: {
				[ProfileKeys.kind]: {
					description: "What kind of contract this is.",
					values: {
						api: "A programmatic library surface: exported functions, classes, and types.",
						cli: "A command-line interface: commands, flags, and exit codes.",
						config: "A configuration file schema other tools read or write.",
						wire: "A network or IPC wire format.",
						mcp: "An MCP tool or resource surface.",
						runtime:
							"A runtime binding or platform capability consumers invoke rather than a shape they write: worker bindings, environment contracts, platform flags.",
					},
				},
				resource: {
					description:
						"A path relative to this concept file, normally escaping the bundle, for example ../../packages/core/src/index.ts.",
					kind: "path",
				},
			},
		},
		Reference: {
			description: "Mirrored external material kept under the references directory.",
			guidance:
				"Only for material this repository must cite reliably even if the original moves. Every Reference declares where it came from in sources.",
			required: ["sources"],
		},
		Runbook: {
			description: "A repeatable operational procedure with a trigger and an observable end state.",
			guidance:
				"Write the steps in the order they are performed, not as rules. Name the trigger that starts the procedure and the observable state that means it succeeded.",
			fields: {
				resource: {
					description:
						"A path relative to this concept file to the script, workflow, or config the procedure runs through, when one exists in this repository.",
					kind: "path",
				},
			},
			shape: {
				order: ["trigger", "steps", "observable-end-state"],
				sections: {
					trigger: { heading: "Trigger" },
					steps: { heading: "Steps", contains: ["ordered_list"], role: "procedure" },
					"observable-end-state": { heading: "Observable end state", aliases: ["End state"] },
				},
			},
		},
		Glossary: {
			description: "A term this repository uses in its own sense, one term per concept.",
			guidance:
				"Define the term as this repository means it, not as the wider ecosystem means it, and say plainly where the two differ. A term earns a concept on a collision or a trap; one that merely names a Module belongs in that Module.",
			shape: {
				lead: "required",
			},
		},
		Limitation: {
			description: "A known edge of a contract: something that does not work, and why that is acceptable.",
			guidance:
				"State the condition that triggers it and the observable symptom, not just the cause, and name the Interface or Module whose promise it bounds. If it is fixable and merely unfixed, say what the fix would take.",
			fields: {
				[ProfileKeys.bounds]: {
					description: "The Interface or Module concept whose promise this limitation bounds.",
					kind: "path",
				},
			},
			shape: {
				order: ["condition", "symptom", "why-acceptable"],
				sections: {
					condition: { heading: "Condition" },
					symptom: { heading: "Symptom" },
					"why-acceptable": {
						heading: "Why it is acceptable, and what would fix it",
						aliases: ["Why it is acceptable", "Why it is acceptable now", "Why this is acceptable"],
					},
				},
			},
		},
		DataModel: {
			description: "An internal source-of-truth structure that other artifacts are derived from.",
			guidance:
				"Document the shape from the maintainer's side: what an entry contains, what is derived from it, and what breaks if an entry is wrong. Distinct from Interface, which documents a promise to consumers.",
			required: ["resource"],
			fields: {
				resource: {
					description:
						"A path relative to this concept file, normally escaping the bundle, to the file or directory that holds the structure.",
					kind: "path",
				},
			},
		},
		Gotcha: {
			description:
				"A state or result that looks like one thing and is the opposite: breakage that is transient, or success that did nothing.",
			guidance:
				"Describe what a reader sees, what they will wrongly conclude, and what is actually true, and point resource at the code or command that produces the misleading signal, or omit resource and name the outside system when nothing in this repository produces it. Give it a staleness window, since a trap fixed upstream turns into misinformation; a known bug nobody is scheduled to fix is a Gotcha, and becomes a Roadmap once the fix is planned.",
			fields: {
				resource: {
					description:
						"A path relative to this concept file to the code, script, or config that produces the misleading signal.",
					kind: "path",
				},
			},
		},
		Consumer: {
			description: "An external application that consumes this repository and thereby scopes it.",
			guidance:
				"Name the surfaces it exercises, where the edge between the two repositories sits, and the open questions it raises, so the boundary of this repository is read from its consumers rather than inferred. Deprecate it when the consumer stops consuming.",
			required: [ProfileKeys.repository],
			fields: {
				[ProfileKeys.repository]: {
					description: "Where the consumer lives, as a URL or an owner/name pair, since it is outside this repository.",
				},
			},
		},
		Roadmap: {
			description: "A gate and the forward-looking work behind it, held as intent rather than as a Decision.",
			guidance:
				"List the phases and what remains in each, and give it a staleness window so queued work is re-examined instead of read as settled. Deprecate it when the gate holds and write the Decisions the work produced; a known bug with nobody queued to fix it is a Gotcha, not a Roadmap.",
			fields: {
				[ProfileKeys.gate]: {
					description:
						"The observable condition that closes this roadmap, for example a release shipped or a benchmark met.",
				},
			},
			shape: {
				sections: {
					gate: { heading: "Gate" },
				},
			},
		},
		Measurement: {
			description: "A dated empirical result: what was measured, how, and what the numbers ruled in or out.",
			guidance:
				"Record the inputs, the method, and the numbers so a reader can judge whether they still hold, and give it a staleness window because numbers rot. A Decision links to the Measurement that justified it instead of embedding the result in its body.",
			fields: {
				[ProfileKeys.justifies]: {
					description: "Paths to the Decisions this measurement supports, one entry per Decision.",
					kind: "path",
				},
			},
		},
		Invariant: {
			description:
				"A property the code holds by construction: enforced by the type system or pinned by a test, not followed by people.",
			guidance:
				"State the property, name the mechanism that enforces it, and say what a refactor would have to break for it to stop holding. Distinct from Convention, which a contributor can choose to ignore.",
			fields: {
				resource: {
					description:
						"A path relative to this concept file to the type, function, or test that enforces the property.",
					kind: "path",
				},
			},
		},
		Incident: {
			description:
				"A dated production failure: what shipped broken, what it looked like to the consumer, the root cause, and the guard that now stops it.",
			guidance: `Keep the whole narrative in one record rather than splitting the misleading signal into a Gotcha and the guard into a Decision, and link both where they exist. Set ${ProfileKeys.occurred} to the date it happened so a reader can weigh how far the code has moved since.`,
			required: [ProfileKeys.occurred],
			fields: {
				[ProfileKeys.occurred]: {
					description: "The ISO 8601 date the failure happened or was first observed.",
				},
				[ProfileKeys.guard]: {
					description:
						"A path relative to this concept file to the test, check, or config that now stops the failure recurring.",
					kind: "path",
				},
			},
		},
		Surface: {
			description:
				"A documentation surface: where one kind of published docs lives, who reads it, and how it is written.",
			guidance: `Write the body as instructions to the author of a page on this surface: tone, structure, required and forbidden sections, and what belongs on another surface instead. Keep one Surface per audience and location, and point ${ProfileKeys.links_to} at the Surface this one routes readers to.`,
			required: [ProfileKeys.kind, ProfileKeys.audience, "resource"],
			fields: {
				[ProfileKeys.kind]: {
					description: "How the surface is published.",
					values: {
						site: "A built website workspace, such as an RSPress site, published at a URL.",
						repo: "Markdown read in place on the forge, such as a docs/ directory on GitHub.",
						readme: "README files: the repository root's, each package's, or both.",
					},
				},
				[ProfileKeys.audience]: {
					description: "Who the surface is written for.",
					values: {
						users: "People installing or calling what this repository ships.",
						contributors: "People changing this repository: setup, workflow, and internals.",
						agents: "Coding agents working in this repository.",
					},
				},
				resource: {
					description:
						"A path relative to this concept file to the surface root, or a glob pattern when the surface spans many directories, such as every package directory.",
					kind: "path",
				},
				[ProfileKeys.url]: { description: "Where a site surface is published, as an absolute URL." },
				[ProfileKeys.links_to]: {
					description: "The Surface this one routes readers to, such as a one-page README pointing at the site.",
					kind: "path",
				},
			},
			shape: {
				order: ["who-reads-this", "required-structure", "other-surfaces", "prose-rules"],
				sections: {
					"who-reads-this": { heading: "Who reads this" },
					"required-structure": { heading: "Required structure" },
					"other-surfaces": { heading: "Other surfaces", required: false },
					"prose-rules": { heading: "Prose rules" },
				},
			},
		},
		Publication: {
			description: "A published page that restates facts this bundle owns, and the concepts it was rendered from.",
			guidance:
				"Create one only for a page whose content comes from bundle concepts; the bundle is the source of truth and the page is re-rendered when a source changes. Use the body for rendering notes: what is audience-specific, what is deliberately left out, and what a re-render must keep.",
			required: ["resource", ProfileKeys.surface, ProfileKeys.renders],
			fields: {
				resource: { description: "A path relative to this concept file to the published page.", kind: "path" },
				[ProfileKeys.surface]: { description: "The Surface concept this page is published on.", kind: "path" },
				[ProfileKeys.renders]: {
					description:
						"The source concepts as a list of entries that each hold a path and a body digest; okfit sync --publication stamps each digest.",
					list: true,
				},
			},
			shape: {
				sections: {
					"rendering-notes": { heading: "Rendering notes" },
				},
			},
		},
		Flow: {
			description:
				"A named runtime sequence that crosses several modules: where it starts, which modules it passes through in order, and how it fails.",
			guidance:
				"Write the steps in the order they happen and put the failure modes in the body, naming what a reader observes at each point it breaks. Distinct from Interface, which is a promise to consumers, from Runbook, which a person follows, and from Module, which owns one boundary rather than a sequence across several.",
			fields: {
				[ProfileKeys.entry]: {
					description: "A path relative to this concept file to the code or config where the sequence starts.",
					kind: "path",
				},
				[ProfileKeys.crosses]: {
					description: "The Module concepts the sequence passes through, as paths, in the order it reaches them.",
					kind: "path",
				},
				resource: {
					description:
						"A path relative to this concept file to the code, script, or config that implements the sequence end to end, when one place does.",
					kind: "path",
				},
			},
		},
		Fixture: {
			description:
				"A stand-in for an external thing that tests or tooling depend on: a recorded response, a sample repository, a vendored sample.",
			guidance:
				"Name the external thing it stands in for, how it was captured, and what breaks when it drifts from the real one. Give it a staleness window, 90 days by default, since a fixture quietly diverges from what it imitates.",
			required: ["resource"],
			fields: {
				resource: {
					description:
						"A path relative to this concept file to the external thing the fixture stands in for, or to the fixture itself when it lives in this repository.",
					kind: "path",
				},
				[ProfileKeys.runbooks]: {
					description: "The Runbook concepts that regenerate, refresh, or verify the fixture, as paths.",
					kind: "path",
				},
			},
		},
	},
	tags: {
		architecture: { description: "Concerns the shape of the system rather than one module." },
		testing: { description: "Concerns how the system is verified: strategy, fixtures, and coverage policy." },
		release: { description: "Concerns how changes ship: versioning, changelogs, publishing, and tagging." },
		security: { description: "Concerns trust boundaries, secrets, permissions, or attack surface." },
		performance: { description: "Concerns speed, memory, or resource cost and the trade-offs made for them." },
		dx: { description: "Concerns the experience of the people and agents who author, build, and debug the code." },
		ci: { description: "Concerns the unattended path: what runs without a human present, and how it fails." },
		compat: {
			description:
				"Concerns compatibility across versions of the runtime, the package manager, or a dependency, and portability across agent hosts, runtimes, and operating systems.",
		},
		bundle: {
			description:
				"Concerns install weight and reachability: tree-shaking, subpath entrypoints, and dependency edges declined for their cost.",
		},
		observability: {
			description: "Concerns how the system reports on itself: events, metrics, logs, sinks, and artifacts.",
		},
		deps: {
			description: "Concerns how third-party dependencies are declared, pinned, and distributed.",
		},
		github: {
			description:
				"Concerns the GitHub platform surface: the REST and GraphQL APIs, Apps and installation tokens, Actions, Packages, check runs, and pull request conventions.",
		},
		docs: {
			description:
				"Concerns the documentation itself: provenance, rot, re-derivation, and what a claim would take to falsify.",
		},
		config: {
			description:
				"Concerns the project's own user-facing configuration: file format, discovery and resolution, schema validation, defaults, and drift between config and behavior.",
		},
	},
	codes: {
		"project-missing": { description: "The bundle has no Project concept.", default: "error" },
		"project-multiple": { description: "The bundle has more than one Project concept.", default: "error" },
		"project-not-at-root": { description: "A Project concept is not at the bundle root.", default: "error" },
		"publication-drift": {
			description: "A Publication's rendered page no longer matches the concepts it renders.",
			default: "warn",
		},
		"publication-orphan": { description: "A Publication names a source that no longer exists.", default: "error" },
	},
	profiles: {
		"software-project": {
			description: "A software repository: its modules, decisions, conventions, interfaces and published docs.",
			concepts: { required: ["title", "description"], tags: { required: [] } },
			bundle: { non_concepts: ["**/README.md", "**/AGENTS.md", "**/CONTRIBUTING.md", "**/SKILL.md"] },
			lint: {
				status_missing: "warn",
				shape_section_missing: "off",
				shape_section_order: "off",
				shape_section_content: "off",
				shape_section_unexpected: "off",
				shape_section_duplicate: "off",
				shape_lead_missing: "off",
			},
			docs_presets: DOCS_PRESETS,
			layout: {
				directories: [
					{ directory: "modules", type: "Module" },
					{ directory: "decisions", type: "Decision" },
					{ directory: "conventions", type: "Convention" },
					{ directory: "interfaces", type: "Interface" },
					{ directory: "references", type: "Reference" },
					{ directory: "runbooks", type: "Runbook" },
					{ directory: "glossary", type: "Glossary" },
					{ directory: "limitations", type: "Limitation" },
					{ directory: "models", type: "DataModel" },
					{ directory: "gotchas", type: "Gotcha" },
					{ directory: "consumers", type: "Consumer" },
					{ directory: "roadmaps", type: "Roadmap" },
					{ directory: "measurements", type: "Measurement" },
					{ directory: "invariants", type: "Invariant" },
					{ directory: "incidents", type: "Incident" },
					{ directory: "surfaces", type: "Surface" },
					{ directory: "publications", type: "Publication" },
					{ directory: "flows", type: "Flow" },
					{ directory: "fixtures", type: "Fixture" },
				],
			},
		},
	},
	checks: (okfit) => [projectCheck(okfit), publicationsCheck(okfit)],
});
