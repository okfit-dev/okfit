import { mkdirSync, symlinkSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { SpanCapture } from "@effected/plugin/testing";
import { DateTime, Effect, Exit, Layer, Option } from "effect";
import { selectBundles } from "../../src/config/set.js";
import { GitHistory } from "../../src/provenance/GitHistory.js";
import { privateNameFindings } from "../../src/validate/privateNames.js";
import { runSet } from "../../src/validate/runSet.js";
import { git, initRepo, withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { recordingPlatform } from "../utils/references.js";
import { entryNamed, setAt, writeTree } from "../utils/set.js";
import { concept, own } from "../utils/setGraph.js";

const platform = Layer.mergeAll(Git.layer, GitFixture.layer, GitHistory.layer).pipe(Layer.provideMerge(TestPlatform));
const now = DateTime.makeUnsafe("2026-12-23T00:00:00Z");

/** What a finding must never repeat: the id's last part, the title and the text of a link to it. */
const SECRET = "merger-plan";
const CONFIG = `[bundle]
path = "okf"
profile = "none"
[references.docs]
repo = "o/kb"
path = "team"
[bundles.open]
path = "open"
[checkouts.kb]
repo = "o/kb"
path = "kb"
bundles = ["team"]
private = true
`;
const PRIVATE_BUNDLE = {
	"kb/team/okfit.toml": own(),
	"kb/team/index.md": "# Index\n",
	"kb/team/notes.md": "no frontmatter here\n",
	"kb/team/decisions/index.md": "# Decisions\n",
	[`kb/team/decisions/${SECRET}.md`]: concept(),
	"kb/team/decisions/shared.md": concept(),
	"kb/team/guide_one.md": concept(),
	"kb/README.md": `\`decisions/${SECRET}\`\n`,
};
const PROJECT = {
	"okfit.toml": CONFIG,
	"okf/index.md": "# Index\n",
	"okf/README.md": `[x](../kb/team/decisions/${SECRET}.md)\n`,
	"open/okfit.toml": own(),
	"open/index.md": "# Index\n",
	"open/decisions/shared.md": concept(),
	"open/decisions/public.md": concept(),
	...PRIVATE_BUNDLE,
};

const findings = (dir: string) =>
	Effect.gen(function* () {
		return yield* privateNameFindings(yield* setAt(dir));
	}).pipe(Effect.provide(platform));

/** The project with `files` over it, in a repository unless `repository` is false, and its findings. */
const over = <A, E, R>(
	files: Readonly<Record<string, string>>,
	body: (dir: string, found: Effect.Success<ReturnType<typeof findings>>) => Effect.Effect<A, E, R>,
	repository = true,
) =>
	withDir("okfit-pn-", (dir) =>
		Effect.gen(function* () {
			yield* writeTree(dir, { ...PROJECT, ...files });
			if (repository) initRepo(dir);
			return yield* body(dir, yield* findings(dir));
		}),
	);

/** How many findings a `README.md` holding `text` has. */
const countOf = (text: string) => over({ "README.md": text }, (_, found) => Effect.succeed(found.length));

describe("privateNameFindings", () => {
	it.effect("reports a link to a private concept on the file, with its range and the bundle's name", () =>
		over({ "README.md": `# Hi\n\nSee [the ${SECRET}](kb/team/decisions/${SECRET}.md).\n` }, (_, found) =>
			Effect.sync(() => {
				assert.lengthOf(found, 1);
				const [one] = found;
				assert.strictEqual(one?.file, "README.md");
				assert.strictEqual(one?.code, "private-concept-named");
				assert.strictEqual(one?.severity, "warning");
				assert.include(one?.message ?? "", 'private bundle "team"');
				assert.deepStrictEqual(
					[one?.range?.line, one?.range?.character, one?.range?.length],
					[2, "See [the ](".length + SECRET.length, `kb/team/decisions/${SECRET}.md`.length],
				);
				assert.notInclude(JSON.stringify(one), SECRET);
			}),
		),
	);

	for (const [what, text] of [
		["an image", `![a](kb/team/decisions/${SECRET}.md)`],
		["a link definition", `[a]\n\n[a]: ./kb/team/decisions/${SECRET}.md#part "t"`],
		["a link from the project root, percent-encoded", `[a](/kb/team/decisions/${SECRET.replaceAll("-", "%2D")}.md)`],
		["a link with no .md", `[a](kb/team/decisions/${SECRET})`],
		["an import", `Read @kb/team/decisions/${SECRET}.md, then go on.`],
		["an import with an underscore, in brackets", "- (@./kb/team/guide_one.md)"],
		["a declared reference in a link", `[a](docs:decisions/${SECRET}.md)`],
		["a declared reference in a sentence", `It is docs:decisions/${SECRET}.md.`],
		["a declared reference in code", `\`docs:decisions/${SECRET}.md\``],
		["a private bundle's name as the reference", `team:decisions/${SECRET}`],
		["an id in code", `\`decisions/${SECRET}\``],
		["an id with .md in code", `\`decisions/${SECRET}.md\``],
		["a path in code", `\`kb/team/decisions/${SECRET}.md\``],
	] as const) {
		it.effect(`reports ${what}`, () =>
			over({ "README.md": `${text}\n` }, (_, found) =>
				Effect.sync(() => {
					assert.lengthOf(found, 1);
					assert.notInclude(JSON.stringify(found), SECRET);
					assert.notInclude(JSON.stringify(found), "guide_one");
				}),
			),
		);
	}

	for (const [what, text] of [
		["a concept of a public bundle", "[a](open/decisions/public.md) `decisions/public` @open/decisions/public.md"],
		["the private bundle's root", "[a](kb/team) [b](kb/team/) @kb/team `docs:` `kb/team` `team`"],
		["the private bundle's root index", "[a](kb/team/index.md) @kb/team/index.md `docs:index.md`"],
		["a file that is no concept", "[a](kb/team/notes.md)"],
		["a concept that is not there", "[a](kb/team/decisions/gone.md) `decisions/gone` docs:gone.md"],
		["an id a public bundle holds too", "`decisions/shared`"],
		[
			"a code block",
			`\`\`\`text\n@kb/team/decisions/${SECRET}.md\n\`decisions/${SECRET}\`\n\`\`\`\n\n    decisions/${SECRET}`,
		],
		["a URL, an address and a package", `https://x.dev/decisions/${SECRET}.md a@b.co @okfit/core \`npm:okfit\``],
		["an id in plain words", `decisions/${SECRET}`],
	] as const) {
		it.effect(`says nothing of ${what}`, () =>
			Effect.gen(function* () {
				assert.strictEqual(yield* countOf(`${text}\n`), 0);
			}),
		);
	}

	it.effect("an id in code that is a file of the project itself names nothing private", () =>
		over({ "README.md": "`guide_one.md`\n", "guide_one.md": "mine\n" }, (_, found) =>
			Effect.sync(() => assert.lengthOf(found, 0)),
		),
	);

	it.effect("reads the three names at any depth, and no other file, bundle, checkout or ignored file", () => {
		const leak = `\`decisions/${SECRET}\`\n`;
		const files = {
			"CLAUDE.md": leak,
			".claude/CLAUDE.md": leak,
			"packages/a/AGENTS.md": `[a](../../kb/team/decisions/${SECRET}.md)\n`,
			"packages/a/README.md": leak,
			"docs/guide.md": leak,
			"SECURITY.md": leak,
			"build/README.md": leak,
			".gitignore": "build/\n",
		};
		const EXPECTED = [".claude/CLAUDE.md", "CLAUDE.md", "packages/a/AGENTS.md", "packages/a/README.md"];
		return Effect.gen(function* () {
			yield* over(files, (dir, found) =>
				Effect.gen(function* () {
					assert.deepStrictEqual(
						found.map((d) => d.file),
						EXPECTED,
					);
					// tracked as well as untracked files
					git(dir, ["add", "CLAUDE.md"]);
					assert.lengthOf(yield* findings(dir), EXPECTED.length);
				}),
			);
			// Outside a repository git ignores nothing.
			yield* over(
				files,
				(_, found) =>
					Effect.sync(() =>
						assert.deepStrictEqual(
							found.map((d) => d.file),
							[...EXPECTED, "build/README.md"].toSorted(),
						),
					),
				false,
			);
		});
	});

	it.effect("reports paths relative to a project that is a directory of its repository", () =>
		withDir("okfit-pn-", (dir) =>
			Effect.gen(function* () {
				const project = join(dir, "sub");
				yield* writeTree(project, { ...PROJECT, "docs/README.md": `\`decisions/${SECRET}\`\n` });
				yield* writeTree(dir, { "README.md": `\`decisions/${SECRET}\`\n` });
				initRepo(dir);
				yield* writeTree(project, { "CLAUDE.md": `\`decisions/${SECRET}\`\n` });
				git(dir, ["add", "sub/docs/README.md"]);
				// One is tracked and one is not: git lists the two by different questions.
				assert.deepStrictEqual((yield* findings(project)).map((d) => d.file).toSorted(), [
					"CLAUDE.md",
					"docs/README.md",
				]);
			}),
		),
	);

	it.effect("a link inside the project is read once, and one that leaves it or leads into a bundle is not read", () =>
		withDir("okfit-pn-", (dir) =>
			Effect.gen(function* () {
				const project = join(dir, "project");
				const leak = `\`decisions/${SECRET}\`\n`;
				yield* writeTree(project, { ...PROJECT, "AGENTS.md": leak, "docs/agents.md": leak });
				yield* writeTree(dir, { "outside.md": leak });
				mkdirSync(join(project, "a"));
				symlinkSync("AGENTS.md", join(project, "CLAUDE.md"));
				symlinkSync("../docs/agents.md", join(project, "a/CLAUDE.md"));
				symlinkSync("../../outside.md", join(project, "a/README.md"));
				symlinkSync("../kb/README.md", join(project, "a/AGENTS.md"));
				initRepo(project);
				assert.deepStrictEqual(
					(yield* findings(project)).map((d) => d.file),
					["AGENTS.md", "a/CLAUDE.md"],
				);
			}),
		),
	);

	it.effect("finds a private concept through a link to its bundle", () =>
		withDir("okfit-pn-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...PROJECT, "README.md": `[a](alias/decisions/${SECRET}.md)\n` });
				symlinkSync("kb/team", join(dir, "alias"));
				initRepo(dir);
				assert.lengthOf(yield* findings(dir), 1);
			}),
		),
	);

	it.effect("a file past the size bound is read up to it", () =>
		Effect.gen(function* () {
			const leak = `\`decisions/${SECRET}\`\n`;
			assert.strictEqual(yield* countOf(`${leak}\n${"word \n".repeat(200_000)}\n${leak}`), 1);
		}),
	);

	it.effect("a private bundle that is not mounted is not judged", () =>
		withDir("okfit-pn-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...PROJECT, "README.md": `[a](kb/team/decisions/${SECRET}.md)\n` });
				initRepo(dir);
				assert.lengthOf(yield* findings(dir), 1);
				yield* Effect.promise(() => rm(join(dir, "kb"), { recursive: true }));
				assert.strictEqual(entryNamed(yield* setAt(dir), "team").state, "not-mounted");
				assert.deepStrictEqual(yield* findings(dir), []);
			}),
		),
	);

	it.effect("with no private bundle, or the lint off, git is not asked and nothing is read", () =>
		Effect.gen(function* () {
			for (const config of [CONFIG.replace("private = true", ""), `${CONFIG}[lint]\nprivate_concept_named = "off"\n`]) {
				yield* over({ "okfit.toml": config, "README.md": `\`decisions/${SECRET}\`\n` }, (dir) =>
					Effect.gen(function* () {
						const set = yield* setAt(dir);
						const calls: Array<string> = [];
						const recorder = GitFixture.recorder();
						const found = yield* privateNameFindings(set).pipe(
							Effect.provide(Layer.merge(recordingPlatform(calls), recorder.layerTest({}))),
						);
						assert.deepStrictEqual([found, calls, recorder.calls], [[], [], []]);
					}),
				);
			}
		}),
	);

	it.effect("takes its severity from the project's [lint]", () =>
		over(
			{ "okfit.toml": `${CONFIG}[lint]\nprivate_concept_named = "error"\n`, "README.md": `\`decisions/${SECRET}\`\n` },
			(_, found) =>
				Effect.sync(() =>
					assert.deepStrictEqual(
						found.map((d) => d.severity),
						["error"],
					),
				),
		),
	);

	it.effect("does not name a bundle whose name the committed config does not write", () =>
		Effect.gen(function* () {
			const readme = { "README.md": `[a](kb/team/decisions/${SECRET}.md)\n` };
			const [start, checkout] = CONFIG.split("[checkouts.kb]") as [string, string];
			// Declared in the local file only.
			yield* over({ ...readme, "okfit.toml": start, "okfit.local.toml": `[checkouts.kb]${checkout}` }, (_, found) =>
				Effect.sync(() => {
					assert.lengthOf(found, 1);
					assert.include(found[0]?.message ?? "", "a private bundle");
					assert.notInclude(found[0]?.message ?? "", "team");
				}),
			);
			// Discovered in a committed checkout: the project's config never says which bundles it holds.
			yield* over(
				{
					...readme,
					"okfit.toml": CONFIG.replace('bundles = ["team"]\n', ""),
					"kb/okfit.toml": '[bundle_set]\ndiscover = ["*/okfit.toml"]\n',
				},
				(_, found) =>
					Effect.sync(() => {
						assert.lengthOf(found, 1);
						assert.notInclude(found[0]?.message ?? "", "team");
					}),
			);
		}),
	);

	it.effect("runSet reports it on the full tier unless it is disabled, and no span holds what was named", () =>
		over({ "README.md": `[the ${SECRET}](kb/team/decisions/${SECRET}.md) \`decisions/${SECRET}\`\n` }, (dir) =>
			Effect.gen(function* () {
				const issues = (options: { tier?: "edit" | "full"; disabledChecks?: ReadonlySet<string> }) =>
					Effect.gen(function* () {
						const set = yield* setAt(dir);
						const bundles = yield* selectBundles(set, Option.some("okf"));
						return (yield* runSet({ set, bundles, now, ...options })).issues.map((d) => d.code);
					}).pipe(Effect.provide(platform));
				const NAMED = "private-concept-named";
				const { exit, spans } = yield* SpanCapture.run(issues({}));
				assert.isTrue(Exit.isSuccess(exit));
				assert.deepStrictEqual(Exit.isSuccess(exit) ? exit.value : [], [NAMED, NAMED]);
				// `attributes` is a Map, which JSON drops: its entries are what is searched. The bundle's name is the control.
				const told = JSON.stringify(spans.map((span) => [span.name, [...span.attributes], span.outcome]));
				assert.include(told, '["okfit.bundle.name","okf"]');
				assert.notInclude(told, SECRET);
				assert.deepStrictEqual(yield* issues({ tier: "edit" }), []);
				assert.deepStrictEqual(yield* issues({ disabledChecks: new Set([NAMED]) }), []);
			}),
		),
	);
});
