import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { copyMountedSetProject } from "./utils/fixtureProject.js";
import { makeHarness } from "./utils/harness.js";
import type { Armed } from "./utils/hostileCheckout.js";
import { armCheckout, ranIn, runPlainGit, scratchGitEnv } from "./utils/hostileCheckout.js";

// What the server's git does in a repository whose own git config names programs (an fsmonitor, a hooks path, a gpg
// program). Two states are tested, because the engine treats them differently (`repositoryTrustFor`):
//
//   - a bundle in a checkout OKFIT MANAGES (`kind = "clone"` here) runs under the kit's strict allow-list, which
//     REFUSES a config naming a program: the server answers an error and starts no git. Nothing is neutralised there,
//     so the first test proves the refusal and that nothing ran, not that a program was neutralised.
//   - a bundle in the consumer's OWN repository, or in a checkout of `kind = "path"`, runs in the pin form, which ACCEPTS the config and pins every program
//     it names (`-c core.fsmonitor=false`, `-c gpg.program=...`): git runs, the findings come back, no program runs.
//     The second test is the one that fails if the server's git stops being pinned: `log.showSignature` makes every
//     history query verify the commit's signature through `gpg.program`.
//
// Every marker is written OUTSIDE the project, and a control shows plain git in an identical copy DOES write each
// one. The environment is scratch: no host or system git config, file transport only. A hooks path is only a benign
// key here (a managed checkout holding one is accepted and read): the server's git is read-only and runs no hook, so
// no assertion about a hook running could fail.

const NOW = "2030-01-01T00:00:00Z";

/** A concept with `generated.at` and no recorded digest: the provenance lint asks git for the file's history. */
const STAMPED =
	"---\ntype: Decision\ntitle: Stamped\ndescription: Asks git.\nstatus: stable\ngenerated: { by: human:jsmith@acme, at: 2020-01-01T00:00:00Z }\n---\n\n# Stamped\n\nBody.\n";

/**
 * The mounted set with {@link STAMPED} in a bundle on the software-project profile, the repository holding it armed as
 * `which` says: the checkout `knowledge` (a DECLARED checkout, bundle `infra`) or the project itself (the consumer's
 * OWN repository, bundle `okf`).
 */
const armed = (where: "clone" | "path" | "project", which: ReadonlyArray<Armed>) =>
	Effect.gen(function* () {
		yield* scratchGitEnv;
		const root = yield* copyMountedSetProject();
		const repo = where === "project" ? root : join(root, "mounts", "knowledge");
		if (where === "clone") {
			// The first checkout of the project config is `knowledge`.
			const project = join(root, ".config", "okfit.toml");
			writeFileSync(project, readFileSync(project, "utf8").replace('kind = "path"', 'kind = "clone"'));
		}
		const config = where === "project" ? join(root, ".config", "okfit.toml") : join(repo, "infra", "okfit.toml");
		const concept = where === "project" ? join(root, "okf", "decisions") : join(repo, "infra", "decisions");
		// The first `profile = "none"` of the project config is the own bundle's.
		writeFileSync(config, readFileSync(config, "utf8").replace('profile = "none"', 'profile = "software-project"'));
		mkdirSync(concept, { recursive: true });
		writeFileSync(join(concept, "stamped.md"), STAMPED);
		const markers = join(dirname(root), "markers");
		armCheckout(repo, markers, which);
		// Control: plain git in an identical copy runs every armed program, so a quiet run below means something.
		const control = join(dirname(root), "control");
		cpSync(repo, control, { recursive: true });
		runPlainGit(control);
		assert.deepStrictEqual(ranIn(markers), [...which].toSorted(), "plain git must run every armed program");
		rmSync(markers, { recursive: true });
		assert.isFalse(existsSync(markers));
		return { root, markers };
	});

describe("validate_bundle in a repository whose own git config names programs", () => {
	it.effect(
		"refuses a checkout okfit manages that names an fsmonitor or a gpg program, runs no git there and so runs neither",
		() =>
			Effect.gen(function* () {
				const { root, markers } = yield* armed("clone", ["fsmonitor", "gpg"]);
				const harness = yield* makeHarness(root);
				yield* harness.initialize;
				for (const args of [{ bundle: "infra" }, { all: true }]) {
					const result = yield* harness.callTool("validate_bundle", { ...args, now: NOW });
					const label = JSON.stringify(args);
					// The engine reached the checkout's git config and refused to run git under it: this is what keeps the
					// markers absent, not a neutralised program. The refusal is a finding of that bundle, not a failed
					// call, so the rest of the set still reports.
					assert.notOk(result.isError, `${label}: ${result.content[0]?.text}`);
					const report = result.structuredContent as {
						diagnostics: ReadonlyArray<{ code: string; message: string; bundle?: string }>;
					};
					const refusal = report.diagnostics.find((d) => d.code === "bundle-config-invalid" && d.bundle === "infra");
					assert.isDefined(refusal, label);
					assert.include(refusal?.message, "core.fsmonitor", label);
					assert.include(refusal?.message, "gpg.program", label);
					assert.deepStrictEqual(ranIn(markers), [], `an armed program ran for ${label}`);
					if ("all" in args) {
						// The own bundle still reported: it is in the envelope's bundles beside the refused checkout's.
						const bundles = (result.structuredContent as { bundles: ReadonlyArray<{ name: string }> }).bundles;
						assert.includeMembers(
							bundles.map((b) => b.name),
							["okf", "infra"],
							label,
						);
					}
				}
			}).pipe(Effect.scoped),
		30_000,
	);

	it.effect(
		"reads a checkout okfit manages whose config holds only a benign key (a hooks path): not refused, its history query runs",
		() =>
			Effect.gen(function* () {
				const { root } = yield* armed("clone", ["hook"]);
				const harness = yield* makeHarness(root);
				yield* harness.initialize;
				for (const args of [{ bundle: "infra" }, { all: true }]) {
					const result = yield* harness.callTool("validate_bundle", { ...args, now: NOW });
					const label = JSON.stringify(args);
					assert.notOk(result.isError, result.content[0]?.text);
					const diagnostics = (
						result.structuredContent as { diagnostics: ReadonlyArray<{ code: string; file: string; bundle?: string }> }
					).diagnostics;
					// Git ran in the checkout (the strict allow-list accepts the key): the history query produces this finding.
					// No marker is asserted: the server's read-only git runs no hook, so none could fail.
					assert.isTrue(
						diagnostics.some(
							(d) => d.code === "generated-at-drift" && d.file === "decisions/stamped.md" && d.bundle === "infra",
						),
						label,
					);
				}
			}).pipe(Effect.scoped),
		30_000,
	);

	for (const [where, bundle, calls] of [
		["project", "okf", [{}, { bundle: "okf" }]],
		["path", "infra", [{ bundle: "infra" }, { all: true }]],
	] as const) {
		it.effect(
			`accepts ${where === "project" ? "the consumer's own repository" : 'a checkout of kind "path"'} naming an fsmonitor and a gpg program, runs its git queries pinned, and no program runs`,
			() =>
				Effect.gen(function* () {
					const { root, markers } = yield* armed(where, ["fsmonitor", "gpg"]);
					const harness = yield* makeHarness(root);
					yield* harness.initialize;
					for (const args of calls) {
						const result = yield* harness.callTool("validate_bundle", { ...args, now: NOW });
						const label = JSON.stringify(args);
						assert.notOk(result.isError, result.content[0]?.text);
						const diagnostics = (
							result.structuredContent as {
								diagnostics: ReadonlyArray<{ code: string; file: string; bundle?: string }>;
							}
						).diagnostics;
						// Git ran in the repository (it was not refused): the history query is what produces this finding, and
						// with `log.showSignature` it is the query that would run `gpg.program` if the server's git were trusted.
						assert.isTrue(
							diagnostics.some(
								(d) => d.code === "generated-at-drift" && d.file === "decisions/stamped.md" && d.bundle === bundle,
							),
							label,
						);
						assert.deepStrictEqual(ranIn(markers), [], `an armed program ran for ${label}`);
					}
				}).pipe(Effect.scoped),
			30_000,
		);
	}
});
