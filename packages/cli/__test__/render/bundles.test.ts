import { assert, describe, it } from "@effect/vitest";
import { BundlesEnvelope, bundlesEnvelope } from "@okfit/engine";
import { Option, Schema } from "effect";
import type { BundlesAction, BundlesMode, BundlesReason } from "../../src/render/bundles.js";
import { REASON_WORDS, humanBundles } from "../../src/render/bundles.js";
import { checkoutReport, gitState } from "../utils/bundles.js";

const HEADER = "shared  savvy-web/okf-sandbox  bundles/shared  submodule  read-write";

/** The reason words as the reader sees them, pinned literally: a reworded reason is a visible change. */
const EXPECTED_WORDS: Record<BundlesReason, string> = {
	dirty: "uncommitted changes",
	ahead: "local commits the remote does not have",
	diverged: "local and remote history have diverged",
	"other-branch": "it is on a branch other than the one it follows",
	detached: "HEAD is detached",
	"url-mismatch": "it is wired to a different remote than the one declared",
	"not-a-repository": "the directory exists but is not a git repository",
	"not-mounted": "not mounted",
	"in-progress": "a git operation is in progress",
	"ignored-files": "the sparse change would delete ignored files",
	"local-config": "its own git config sets keys okfit cannot vouch for",
	unborn: "it has no commits yet",
	"no-followed-branch": "there is no remote branch to follow",
	"leftover-module": "a git directory is left over from an earlier submodule",
	"not-initialized": "a repository is already at the path but the submodule is not initialised",
	unmanaged: "not managed by okfit (its kind is neither submodule nor clone)",
	invalid: "its path goes through a link stored in another checkout that leaves it",
	config: "its declaration cannot be managed here",
};

describe("humanBundles: no checkouts", () => {
	for (const mode of ["list", "mount", "update"] as const) {
		it(`${mode} prints one line`, () => {
			assert.deepStrictEqual(humanBundles([], { mode }), ["no checkouts declared"]);
		});
	}
});

describe("humanBundles: the state of a checkout, as the list prints it", () => {
	const cases: ReadonlyArray<readonly [string, Parameters<typeof checkoutReport>[0], ReadonlyArray<string>]> = [
		["missing", { state: "missing", git: Option.none() }, [HEADER, "  missing"]],
		["level with its remote", {}, [HEADER, "  present, up to date with origin/main as last fetched"]],
		[
			"a clone behind",
			{ kind: "clone", git: Option.some(gitState({ behind: 3 })) },
			[
				"shared  savvy-web/okf-sandbox  bundles/shared  clone  read-write",
				"  present, 3 behind origin/main as last fetched",
			],
		],
		[
			"a submodule whose pin is behind",
			{ git: Option.some(gitState({ behind: 3, pin: Option.some({ commit: "c1", moved: false }) })) },
			[HEADER, "  present, pinned commit is behind origin/main by 3 as last fetched"],
		],
		[
			"a submodule whose HEAD left the pin",
			{ git: Option.some(gitState({ pin: Option.some({ commit: "c1", moved: true }) })) },
			[HEADER, "  present, up to date with origin/main as last fetched, HEAD is not on the pinned commit"],
		],
		[
			"a submodule off its pin and behind",
			{ git: Option.some(gitState({ behind: 2, pin: Option.some({ commit: "c1", moved: true }) })) },
			[HEADER, "  present, 2 behind origin/main as last fetched, HEAD is not on the pinned commit"],
		],
		[
			"ahead",
			{ git: Option.some(gitState({ ahead: 2 })) },
			[HEADER, "  present, 2 ahead of origin/main as last fetched"],
		],
		[
			"diverged",
			{ git: Option.some(gitState({ ahead: 2, behind: 1 })) },
			[HEADER, "  present, 2 ahead, 1 behind origin/main (diverged) as last fetched"],
		],
		[
			"dirty, listing three paths and a count",
			{
				git: Option.some(gitState({ dirty: true, dirtyPaths: ["a.md", "b.md", "c.md", "d.md", "e.md"] })),
			},
			[
				HEADER,
				"  present, up to date with origin/main as last fetched, uncommitted changes: a.md, b.md, c.md, and 2 more",
			],
		],
		[
			"dirty with no path named",
			{ git: Option.some(gitState({ dirty: true })) },
			[HEADER, "  present, up to date with origin/main as last fetched, uncommitted changes"],
		],
		[
			"the remote branch not fetched",
			{ git: Option.some(gitState({ fetched: false })) },
			[HEADER, "  present, origin/main not fetched yet"],
		],
		[
			"the followed branch gone from the remote",
			{ git: Option.some(gitState({ fetched: false, followProblem: "origin/main no longer exists" })) },
			[HEADER, "  present, cannot compare with origin/main", "  cannot follow: origin/main no longer exists"],
		],
		[
			"no branch to follow",
			{ git: Option.some(gitState({ following: "", fetched: false })) },
			[HEADER, "  present, no branch to compare with"],
		],
		[
			"a rebase in progress",
			{ git: Option.some(gitState({ operation: Option.some("rebase") })) },
			[HEADER, "  present, up to date with origin/main as last fetched, rebase in progress"],
		],
		[
			"a plain directory",
			{ state: "unmanaged-directory", git: Option.none() },
			[HEADER, "  not a repository of its own (plain directory)"],
		],
		[
			"a file in the way",
			{ state: "unmanaged-directory", git: Option.none(), fileInTheWay: true },
			[HEADER, "  a file is in the way at bundles/shared"],
		],
		[
			"invalid with the engine's detail",
			{
				state: "invalid",
				git: Option.none(),
				reason: Option.some("config"),
				detail: Option.some("it overlaps another"),
			},
			[HEADER, "  invalid: it overlaps another"],
		],
		[
			"invalid with no detail (slice 1 refused the path)",
			{ state: "invalid", git: Option.none(), reason: Option.some("invalid") },
			[HEADER, "  invalid: its path goes through a link stored in another checkout that leaves it"],
		],
		[
			"unavailable with nothing made",
			{ state: "unavailable", git: Option.none(), detail: Option.some("fatal: repository not found") },
			[HEADER, "  unavailable"],
		],
		[
			"unavailable with a repository already on disk",
			{ state: "unavailable", detail: Option.some("fatal: access denied") },
			[HEADER, "  unavailable", "  on disk: present, up to date with origin/main as last fetched"],
		],
	];
	for (const [label, overrides, expected] of cases) {
		it(label, () => {
			assert.deepStrictEqual(humanBundles([checkoutReport(overrides)], { mode: "list" }), expected);
		});
	}
});

describe("humanBundles: the header and the lines after the state", () => {
	it("marks a local declaration, an unmanaged checkout and a resolved path", () => {
		assert.deepStrictEqual(
			humanBundles(
				[
					checkoutReport({
						name: "private",
						repo: "savvy-web/okf",
						path: "../private-okf",
						kind: "path",
						managed: false,
						declaredIn: "local",
						resolvedPath: Option.some("/srv/okf"),
						state: "missing",
						git: Option.none(),
					}),
				],
				{ mode: "list" },
			),
			[
				"private  savvy-web/okf  ../private-okf → /srv/okf  path  read-write  (local config)  (not managed by okfit)",
				"  missing",
			],
		);
	});

	it("prints nested submodules, config keys, a mismatched remote, bundles and the purpose, in that order", () => {
		assert.deepStrictEqual(
			humanBundles(
				[
					checkoutReport({
						git: Option.some(
							gitState({
								nestedSubmodules: ["n1", "n2", "n3", "n4"],
								localConfig: ["url.x.insteadof"],
								urlMismatch: Option.some("https://elsewhere.example/x.git"),
								followProblem: "origin/main no longer exists",
								fetched: false,
							}),
						),
						bundles: [
							{ name: "patterns", state: "present" },
							{ name: "kit", state: "not-mounted" },
							{ name: "old", state: "invalid" },
						],
						purpose: Option.some("Patterns shared across repositories."),
					}),
				],
				{ mode: "list" },
			),
			[
				HEADER,
				"  present, cannot compare with origin/main",
				"  nested submodules out of step with their recorded commit (never touched): n1, n2, n3, and 1 more",
				"  git config okfit cannot vouch for: url.x.insteadof",
				"  wired to https://elsewhere.example/x.git, not the declared remote",
				"  cannot follow: origin/main no longer exists",
				"  bundles: patterns (present), kit (not mounted), old (invalid)",
				"  purpose: Patterns shared across repositories.",
			],
		);
	});

	it("says a checkout has no origin remote", () => {
		assert.deepStrictEqual(
			humanBundles([checkoutReport({ git: Option.some(gitState({ urlMismatch: Option.some("") })) })], {
				mode: "list",
			}),
			[HEADER, "  present, up to date with origin/main as last fetched", "  no origin remote"],
		);
	});

	it("prints a leftover module directory on a missing submodule", () => {
		assert.deepStrictEqual(
			humanBundles(
				[checkoutReport({ state: "missing", git: Option.none(), leftoverModule: Option.some(".git/modules/shared") })],
				{ mode: "list" },
			),
			[
				HEADER,
				"  missing",
				"  leftover git directory: .git/modules/shared (remove it, or run git submodule update --init by hand)",
			],
		);
	});

	it("says in the list that mount will skip a repository at an uninitialised submodule's path, and in mount says it once", () => {
		const git = Option.some(gitState({ branch: Option.some("mywork"), notInitialized: true }));
		assert.deepStrictEqual(humanBundles([checkoutReport({ git })], { mode: "list" }), [
			HEADER,
			"  present, on branch mywork (follows main), up to date with origin/main as last fetched",
			"  mount will skip it: a repository is already at the path but the submodule is not initialised",
		]);
		assert.deepStrictEqual(
			humanBundles(
				[
					checkoutReport({
						git,
						action: Option.some("skipped"),
						reason: Option.some("not-initialized"),
						detail: Option.some(
							"run `git submodule init -- bundles/shared` yourself if this repository is the one you want",
						),
					}),
				],
				{ mode: "mount" },
			),
			[
				"skipped shared: a repository is already at the path but the submodule is not initialised (run `git submodule init -- bundles/shared` yourself if this repository is the one you want)",
				HEADER,
				"  present, on branch mywork (follows main), up to date with origin/main as last fetched",
			],
		);
	});

	it("says why a checkout contributes no bundles when its root config could not be read, on one line", () => {
		assert.deepStrictEqual(
			humanBundles(
				[
					checkoutReport({
						bundlesProblem: 'bad toml\nat line 1; the bundles of checkout "shared" were not resolved',
					}),
				],
				{ mode: "list" },
			),
			[
				HEADER,
				"  present, up to date with origin/main as last fetched",
				'  bundles: could not be read: bad toml at line 1; the bundles of checkout "shared" were not resolved',
			],
		);
	});

	it("words a clone whose git directory points elsewhere truthfully, in the list and in a skip", () => {
		const elsewhere = checkoutReport({
			state: "unmanaged-directory",
			git: Option.none(),
			worktreeElsewhere: true,
		});
		assert.deepStrictEqual(humanBundles([elsewhere], { mode: "list" }), [
			HEADER,
			"  not the top of a work tree of its own (its git directory points at a work tree elsewhere)",
		]);
		assert.deepStrictEqual(
			humanBundles([{ ...elsewhere, action: Option.some("skipped"), reason: Option.some("not-a-repository") }], {
				mode: "mount",
			})[0],
			"skipped shared: its git directory points at a work tree elsewhere",
		);
	});

	it("says a re-read failure beside the write's outcome: the outcome line, then `failed <name>`", () => {
		assert.deepStrictEqual(
			humanBundles(
				[
					checkoutReport({
						action: Option.some("fast-forwarded"),
						error: Option.some("fatal: re-read failed"),
					}),
				],
				{ mode: "update" },
			).slice(0, 3),
			["updated shared (fast-forwarded)", "failed shared: fatal: re-read failed", HEADER],
		);
	});

	it("words a corrupt .git as one git cannot use, in the list and in a skip", () => {
		const broken = checkoutReport({ state: "unmanaged-directory", git: Option.none(), unusableGit: true });
		assert.deepStrictEqual(humanBundles([broken], { mode: "list" }), [
			HEADER,
			"  not a repository git can use (it has a .git that git cannot use)",
		]);
		assert.strictEqual(
			humanBundles([{ ...broken, action: Option.some("skipped"), reason: Option.some("not-a-repository") }], {
				mode: "mount",
			})[0],
			"skipped shared: it has a .git that git cannot use",
		);
	});

	it("words a repository at an unregistered path coherently: one reason, then only the command", () => {
		const git = Option.some(gitState({ notInitialized: true, unregistered: true }));
		assert.deepStrictEqual(humanBundles([checkoutReport({ git })], { mode: "list" }).slice(-1), [
			"  mount will skip it: a repository is already at the path and the project does not register it as a submodule",
		]);
		assert.strictEqual(
			humanBundles(
				[
					checkoutReport({
						git,
						action: Option.some("skipped"),
						reason: Option.some("not-initialized"),
						detail: Option.some(
							"run `git submodule add https://h/o/x.git bundles/shared` yourself if it is the one you want",
						),
					}),
				],
				{ mode: "mount" },
			)[0],
			"skipped shared: a repository is already at the path and the project does not register it as a submodule (run `git submodule add https://h/o/x.git bundles/shared` yourself if it is the one you want)",
		);
	});

	it("prints blocks in the order given, one after the other", () => {
		assert.deepStrictEqual(
			humanBundles(
				[checkoutReport({ name: "a", state: "missing", git: Option.none() }), checkoutReport({ name: "b" })],
				{
					mode: "list",
				},
			),
			[
				"a  savvy-web/okf-sandbox  bundles/shared  submodule  read-write",
				"  missing",
				"b  savvy-web/okf-sandbox  bundles/shared  submodule  read-write",
				"  present, up to date with origin/main as last fetched",
			],
		);
	});
});

describe("humanBundles: the outcome line of mount and update", () => {
	const level = [HEADER, "  present, up to date with origin/main as last fetched"];
	const actions: ReadonlyArray<readonly [BundlesAction, BundlesMode, string]> = [
		["added", "mount", "mounted shared (added)"],
		["initialized", "mount", "mounted shared (initialized)"],
		["cloned", "mount", "cloned shared"],
		["fast-forwarded", "update", "updated shared (fast-forwarded)"],
		["pinned", "update", "updated shared (pin moved; staged, not committed)"],
		["unchanged", "update", "unchanged shared"],
		["unchanged", "mount", "unchanged shared"],
	];
	for (const [action, mode, line] of actions) {
		it(`${mode} ${action}`, () => {
			assert.deepStrictEqual(humanBundles([checkoutReport({ action: Option.some(action) })], { mode }), [
				line,
				...level,
			]);
		});
	}

	it("a skip names its reason in words and the plumbing's detail in brackets", () => {
		assert.deepStrictEqual(
			humanBundles(
				[
					checkoutReport({
						action: Option.some("skipped"),
						reason: Option.some("dirty"),
						detail: Option.some("local changes: a.md"),
						git: Option.some(gitState({ dirty: true, dirtyPaths: ["a.md"] })),
					}),
				],
				{ mode: "update" },
			),
			[
				"skipped shared: uncommitted changes (local changes: a.md)",
				HEADER,
				"  present, up to date with origin/main as last fetched, uncommitted changes: a.md",
			],
		);
	});

	it("a skip for not-a-repository with a file in the way says so instead of calling it a directory", () => {
		const lines = humanBundles(
			[
				checkoutReport({
					action: Option.some("skipped"),
					reason: Option.some("not-a-repository"),
					state: "unmanaged-directory",
					git: Option.none(),
					fileInTheWay: true,
				}),
			],
			{ mode: "update" },
		);
		assert.deepStrictEqual(lines, [
			"skipped shared: a file is in the way at bundles/shared",
			HEADER,
			"  a file is in the way at bundles/shared",
		]);
	});

	for (const reason of Object.keys(EXPECTED_WORDS) as ReadonlyArray<BundlesReason>) {
		it(`a skip for ${reason} reads: ${EXPECTED_WORDS[reason]}`, () => {
			const lines = humanBundles([checkoutReport({ action: Option.some("skipped"), reason: Option.some(reason) })], {
				mode: "update",
			});
			// a checkout that is not mounted is told what mounts it
			const words =
				reason === "not-mounted"
					? `${EXPECTED_WORDS[reason]} (run okfit bundles mount shared)`
					: EXPECTED_WORDS[reason];
			assert.strictEqual(lines[0], `skipped shared: ${words}`);
			assert.strictEqual(lines.length, 3);
		});
	}

	it("a row the engine did not ask git about (no action) is a skip with its reason", () => {
		assert.deepStrictEqual(
			humanBundles(
				[
					checkoutReport({
						kind: "path",
						managed: false,
						reason: Option.some("unmanaged"),
						state: "missing",
						git: Option.none(),
					}),
				],
				{ mode: "mount" },
			),
			[
				"skipped shared: not managed by okfit (its kind is neither submodule nor clone)",
				"shared  savvy-web/okf-sandbox  bundles/shared  path  read-write  (not managed by okfit)",
				"  missing",
			],
		);
	});

	it("unavailable says git's own line once, in the outcome line", () => {
		assert.deepStrictEqual(
			humanBundles(
				[
					checkoutReport({
						action: Option.some("unavailable"),
						state: "unavailable",
						git: Option.none(),
						detail: Option.some("fatal: repository not found"),
					}),
				],
				{ mode: "mount" },
			),
			["unavailable shared: fatal: repository not found", HEADER, "  unavailable"],
		);
	});

	it("a git failure on one checkout is `failed`", () => {
		assert.deepStrictEqual(
			humanBundles(
				[checkoutReport({ state: "missing", git: Option.none(), error: Option.some("git clone failed: disk full") })],
				{ mode: "mount" },
			),
			["failed shared: git clone failed: disk full", HEADER, "  missing"],
		);
	});

	it("the list never prints an outcome line", () => {
		assert.deepStrictEqual(humanBundles([checkoutReport({ action: Option.some("added") })], { mode: "list" }), level);
	});
});

describe("the reason table", () => {
	it("words every reason the JSON envelope can carry, and no other", () => {
		const reasons = Object.keys(REASON_WORDS);
		for (const reason of reasons) {
			// Each key must decode as a `reason` of the envelope: the table and the schema name the same union.
			const decoded = Schema.decodeUnknownSync(BundlesEnvelope)({
				schema: 1,
				okfit_version: "0",
				engine_version: "0",
				distribution: null,
				command: "bundles",
				project_root: "/p",
				checkouts: [
					{
						name: "a",
						repo: "a/b",
						path: "p",
						kind: "clone",
						managed: true,
						access: "read",
						declared_in: "project",
						state: "present",
						reason,
						bundles: [],
					},
				],
				exit_code: 0,
			});
			assert.strictEqual(decoded.checkouts[0]?.reason, reason);
		}
		assert.deepStrictEqual([...reasons].sort(), Object.keys(EXPECTED_WORDS).sort());
		for (const reason of reasons)
			assert.strictEqual(REASON_WORDS[reason as BundlesReason], EXPECTED_WORDS[reason as BundlesReason]);
	});
});

describe("humanBundles: untrusted text", () => {
	const ESC = String.fromCharCode(27);
	it("draws a hostile file name, detail, purpose and name on one line each", () => {
		const evil = `evil\nfake line`;
		const colour = `${ESC}[31mred${ESC}[0m.md`;
		const lines = humanBundles(
			[
				checkoutReport({
					name: `na\nme`,
					purpose: Option.some(`purpose\n  forged: line`),
					detail: Option.some(`local changes: ${evil}`),
					action: Option.some("skipped"),
					reason: Option.some("dirty"),
					git: Option.some(
						gitState({
							dirty: true,
							dirtyPaths: [evil, colour],
							nestedSubmodules: [`n${ESC}[2Jx`],
							localConfig: [`k\ney`],
						}),
					),
					bundles: [{ name: `b\nad`, state: "present" }],
				}),
			],
			{ mode: "update" },
		);
		for (const line of lines) {
			assert.notInclude(line, "\n");
			assert.notInclude(line, ESC);
		}
		assert.deepStrictEqual(lines, [
			"skipped na me: uncommitted changes (local changes: evil fake line)",
			"na me  savvy-web/okf-sandbox  bundles/shared  submodule  read-write",
			"  present, up to date with origin/main as last fetched, uncommitted changes: evil fake line, red.md",
			"  nested submodules out of step with their recorded commit (never touched): nx",
			"  git config okfit cannot vouch for: k ey",
			"  bundles: b ad (present)",
			"  purpose: purpose   forged: line",
		]);
	});
});

describe("humanBundles: how current the counts are", () => {
	it("says `as last fetched` for every comparison unless this command fetched the checkout", () => {
		const cases: ReadonlyArray<readonly [Parameters<typeof gitState>[0], string]> = [
			[{}, "up to date with origin/main"],
			[{ behind: 1 }, "1 behind origin/main"],
			[{ ahead: 2 }, "2 ahead of origin/main"],
			[{ ahead: 2, behind: 1 }, "2 ahead, 1 behind origin/main (diverged)"],
		];
		for (const [overrides, words] of cases) {
			assert.deepStrictEqual(
				humanBundles([checkoutReport({ git: Option.some(gitState(overrides)) })], { mode: "list" }),
				[HEADER, `  present, ${words} as last fetched`],
			);
			assert.deepStrictEqual(
				humanBundles([checkoutReport({ git: Option.some(gitState({ ...overrides, fetchedNow: true })) })], {
					mode: "list",
				}),
				[HEADER, `  present, ${words}`],
			);
		}
		// the pin wording too
		const pinned = gitState({ behind: 1, pin: Option.some({ commit: "c1", moved: false }) });
		assert.deepStrictEqual(humanBundles([checkoutReport({ git: Option.some(pinned) })], { mode: "list" }), [
			HEADER,
			"  present, pinned commit is behind origin/main by 1 as last fetched",
		]);
		assert.deepStrictEqual(
			humanBundles([checkoutReport({ git: Option.some({ ...pinned, fetchedNow: true }) })], { mode: "list" }),
			[HEADER, "  present, pinned commit is behind origin/main by 1"],
		);
	});

	it("never says `as last fetched` of a comparison that was never made", () => {
		assert.deepStrictEqual(
			humanBundles([checkoutReport({ git: Option.some(gitState({ fetched: false })) })], { mode: "list" }),
			[HEADER, "  present, origin/main not fetched yet"],
		);
	});

	it("a refused fetch is a line of its own beside the as-last-fetched counts", () => {
		assert.deepStrictEqual(
			humanBundles(
				[
					checkoutReport({
						git: Option.some(
							gitState({ behind: 1, fetchProblem: "fatal: repository 'file:///gone.git' does not exist" }),
						),
					}),
				],
				{ mode: "list" },
			),
			[
				HEADER,
				"  present, 1 behind origin/main as last fetched",
				"  could not reach the remote: fatal: repository 'file:///gone.git' does not exist (counts are as last fetched)",
			],
		);
	});
});

describe("humanBundles: where the checkout is", () => {
	it("names another branch and the one it follows", () => {
		assert.deepStrictEqual(
			humanBundles([checkoutReport({ kind: "clone", git: Option.some(gitState({ branch: Option.some("side") })) })], {
				mode: "list",
			}),
			[
				"shared  savvy-web/okf-sandbox  bundles/shared  clone  read-write",
				"  present, on branch side (follows main), up to date with origin/main as last fetched",
			],
		);
	});

	it("names a detached clone by the first seven of its commit", () => {
		assert.deepStrictEqual(
			humanBundles(
				[
					checkoutReport({
						kind: "clone",
						git: Option.some(gitState({ branch: Option.none(), head: "0123456789abcdef" })),
					}),
				],
				{ mode: "list" },
			),
			[
				"shared  savvy-web/okf-sandbox  bundles/shared  clone  read-write",
				"  present, detached at 0123456, up to date with origin/main as last fetched",
			],
		);
	});

	it("says nothing extra for a submodule detached at its pin, and keeps the off-the-pin words when it is not", () => {
		const onPin = gitState({ branch: Option.none(), pin: Option.some({ commit: "c1", moved: false }) });
		assert.deepStrictEqual(humanBundles([checkoutReport({ git: Option.some(onPin) })], { mode: "list" }), [
			HEADER,
			"  present, up to date with origin/main as last fetched",
		]);
		const offPin = gitState({ branch: Option.none(), pin: Option.some({ commit: "c1", moved: true }) });
		assert.deepStrictEqual(humanBundles([checkoutReport({ git: Option.some(offPin) })], { mode: "list" }), [
			HEADER,
			"  present, up to date with origin/main as last fetched, HEAD is not on the pinned commit",
		]);
	});

	it("names a detached submodule that has no pin to be detached at", () => {
		assert.deepStrictEqual(
			humanBundles([checkoutReport({ git: Option.some(gitState({ branch: Option.none(), head: "abcdef0123" })) })], {
				mode: "list",
			}),
			[HEADER, "  present, detached at abcdef0, up to date with origin/main as last fetched"],
		);
	});
});

describe("humanBundles: a staged pin", () => {
	it("says the new pin is staged and not committed", () => {
		const staged = gitState({ pin: Option.some({ commit: "c1", moved: false, staged: true }), fetchedNow: true });
		assert.deepStrictEqual(humanBundles([checkoutReport({ git: Option.some(staged) })], { mode: "list" }), [
			HEADER,
			"  present, up to date with origin/main, new pin staged, not committed",
		]);
	});
});

describe("humanBundles: long names", () => {
	it("cuts a dirty path, a nested submodule and a config key at 80 characters with an ellipsis", () => {
		const long = `${"d".repeat(120)}.md`;
		const cut = `${"d".repeat(79)}…`;
		assert.strictEqual(cut.length, 80);
		const lines = humanBundles(
			[
				checkoutReport({
					git: Option.some(
						gitState({
							dirty: true,
							dirtyPaths: [long, "short.md"],
							nestedSubmodules: [long],
							localConfig: [long],
							fetchedNow: true,
						}),
					),
				}),
			],
			{ mode: "list" },
		);
		assert.deepStrictEqual(lines, [
			HEADER,
			`  present, up to date with origin/main, uncommitted changes: ${cut}, short.md`,
			`  nested submodules out of step with their recorded commit (never touched): ${cut}`,
			`  git config okfit cannot vouch for: ${cut}`,
		]);
		// a name of exactly 80 characters is whole
		const exact = "e".repeat(80);
		assert.include(
			humanBundles([checkoutReport({ git: Option.some(gitState({ dirty: true, dirtyPaths: [exact] })) })], {
				mode: "list",
			}).join("\n"),
			`changes: ${exact}\n`.trimEnd(),
		);
	});
});

describe("humanBundles: a git failure on a row", () => {
	const failed = checkoutReport({
		git: Option.none(),
		error: Option.some("git fetch failed (exit 128): fatal: bad object\nsecond line"),
	});

	it("the list says `failed` above the row, on one line, as mount and update do", () => {
		assert.deepStrictEqual(humanBundles([failed], { mode: "list" }), [
			"failed shared: fatal: bad object",
			HEADER,
			"  present",
		]);
		assert.deepStrictEqual(humanBundles([failed], { mode: "update" }).slice(0, 1), [
			"failed shared: fatal: bad object",
		]);
	});

	it("keeps only git's own lines, not the command line it ran", () => {
		const long = `git -c core.fsmonitor= fetch --no-recurse-submodules ${"/very/long/path".repeat(20)} in /p/q failed (exit 128): fatal: could not read from remote repository\nremote: Repository not found.\nplease make sure you have the right`;
		const lines = humanBundles([checkoutReport({ git: Option.none(), error: Option.some(long) })], { mode: "update" });
		assert.strictEqual(
			lines[0],
			"failed shared: fatal: could not read from remote repository remote: Repository not found.",
		);
		assert.isBelow((lines[0] ?? "").length, 120);
	});

	it("caps the joined git lines at 300 code points: 200 `remote:` lines are one short line", () => {
		const remote = Array.from({ length: 200 }, (_, index) => `remote: line number ${String(index)} of the advice`);
		const error = `git fetch origin in /p/q failed (exit 128): fatal: could not read\n${remote.join("\n")}`;
		const line = humanBundles([checkoutReport({ git: Option.none(), error: Option.some(error) })], {
			mode: "update",
		})[0];
		const said = (line ?? "").slice("failed shared: ".length);
		assert.strictEqual(Array.from(said).length, 300);
		assert.isTrue(said.endsWith("\u2026"));
		assert.isTrue(said.startsWith("fatal: could not read remote: line number 0 of the advice"));
	});

	it("a `fatal:` inside a path on the command line is not git's line", () => {
		const error =
			"git clone -- /srv/a fatal: b in /p/q failed (exit 128): Cloning into 'x'...\nerror: unrelated trailing words";
		const line = humanBundles([checkoutReport({ git: Option.none(), error: Option.some(error) })], {
			mode: "update",
		})[0];
		assert.strictEqual(line, "failed shared: error: unrelated trailing words");
		const lonely = "git clone -- /srv/a fatal: b in /p/q failed (exit 128): Cloning into 'x'...";
		assert.strictEqual(
			humanBundles([checkoutReport({ git: Option.none(), error: Option.some(lonely) })], { mode: "update" })[0],
			`failed shared: ${lonely}`,
		);
	});

	it("an error with no git line is kept whole up to 300 code points, then cut with an ellipsis; JSON keeps it all", () => {
		const text = "x".repeat(450);
		const report = checkoutReport({ git: Option.none(), error: Option.some(text) });
		const line = humanBundles([report], { mode: "update" })[0] ?? "";
		assert.strictEqual(line, `failed shared: ${"x".repeat(299)}\u2026`);
		assert.strictEqual(Array.from(line.slice("failed shared: ".length)).length, 300);
		const astral = humanBundles([checkoutReport({ git: Option.none(), error: Option.some("\u{1F600}".repeat(400)) })], {
			mode: "update",
		})[0];
		assert.strictEqual(astral, `failed shared: ${"\u{1F600}".repeat(299)}\u2026`);
		const envelope = bundlesEnvelope({
			okfitVersion: "0",
			command: "bundles mount",
			projectRoot: "/p",
			checkouts: [report],
		});
		assert.strictEqual(envelope.checkouts[0]?.error, text);
	});

	it("the list says nothing of a row with no error", () => {
		assert.strictEqual(humanBundles([checkoutReport({})], { mode: "list" })[0], HEADER);
	});
});

describe("humanBundles: update of a checkout that is not mounted", () => {
	it("says so and what to run, not that a directory is not a repository", () => {
		assert.deepStrictEqual(
			humanBundles(
				[
					checkoutReport({
						state: "missing",
						git: Option.none(),
						action: Option.some("skipped"),
						reason: Option.some("not-mounted"),
					}),
				],
				{ mode: "update" },
			),
			["skipped shared: not mounted (run okfit bundles mount shared)", HEADER, "  missing"],
		);
	});
});

describe("humanBundles: a checkout with no commits", () => {
	it("says `no commits yet`, not that there is no branch to compare with", () => {
		assert.deepStrictEqual(
			humanBundles(
				[checkoutReport({ kind: "clone", git: Option.some(gitState({ head: "", following: "", fetched: false })) })],
				{ mode: "list" },
			),
			["shared  savvy-web/okf-sandbox  bundles/shared  clone  read-write", "  present, no commits yet"],
		);
	});
});

describe("humanBundles: a checkout whose git state was not read", () => {
	const refused = gitState({ head: "", following: "", fetched: false, localConfig: ["core.hookspath"] });

	it("claims nothing about a checkout the user keeps, whose git config is theirs to set", () => {
		const lines = humanBundles([checkoutReport({ kind: "path", managed: false, git: Option.some(refused) })], {
			mode: "list",
		});
		assert.strictEqual(lines[1], "  present");
		assert.notInclude(lines.join("\n"), "vouch");
	});

	it("does not say that a managed one has no commits", () => {
		const lines = humanBundles([checkoutReport({ kind: "clone", git: Option.some(refused) })], { mode: "list" });
		assert.strictEqual(lines[1], "  present, git state not read");
		assert.include(lines, "  git config okfit cannot vouch for: core.hookspath");
	});

	it("still compares a checkout the user keeps when git was read", () => {
		const read = gitState({ localConfig: ["url.x.insteadof"], fetchedNow: true });
		const lines = humanBundles([checkoutReport({ kind: "path", managed: false, git: Option.some(read) })], {
			mode: "list",
		});
		assert.strictEqual(lines[1], "  present, up to date with origin/main");
		assert.notInclude(lines.join("\n"), "vouch");
	});
});

describe("humanBundles: the cut falls between code points", () => {
	it("never splits an astral character at the 80-character cut", () => {
		// 78 letters, then an emoji (two UTF-16 units) straddling the cut, then more
		const name = `${"x".repeat(78)}\u{1F600}\u{1F600}tail`;
		const lines = humanBundles(
			[checkoutReport({ git: Option.some(gitState({ dirty: true, dirtyPaths: [name], fetchedNow: true })) })],
			{ mode: "list" },
		);
		const shown = lines[1]?.split("uncommitted changes: ")[1] ?? "";
		assert.strictEqual(shown, `${"x".repeat(78)}\u{1F600}\u2026`);
		assert.isFalse(shown.includes("\uFFFD"));
		assert.strictEqual(Array.from(shown).length, 80);
		// no lone surrogate anywhere in the output
		assert.isTrue(lines.every((line) => line === line.toWellFormed()));
	});
});

describe("humanBundles: a private checkout or bundle", () => {
	const bundles = [
		{ name: "kit", state: "present" as const, private: true as const },
		{ name: "open", state: "present" as const },
	];
	it("says it once: on the checkout's line, or on the one bundle that is private", () => {
		const closed = humanBundles([checkoutReport({ private: true, bundles })], { mode: "list" });
		assert.strictEqual(closed[0], `${HEADER}  (private)`);
		assert.strictEqual(closed.join("\n").split("private").length, 2);
		const open = humanBundles([checkoutReport({ bundles })], { mode: "list" });
		assert.strictEqual(open[0], HEADER);
		assert.include(open.join("\n"), "bundles: kit (present, private), open (present)");
	});
});
