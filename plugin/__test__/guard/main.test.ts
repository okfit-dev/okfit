import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Snapshot } from "../../src/guard/cache.js";
import {
	GUARD_BUDGET_MS,
	GUARD_TOTAL_MS,
	TOO_COMPLEX_REASON,
	WRITE_TOOLS,
	decide,
	denyReason,
} from "../../src/guard/main.js";
import { nodeRealPath } from "../../src/guard/path.js";
import type { ReadOnlyRoot } from "../../src/guard/roots.js";
import { MAX_COMMAND_LENGTH, writeTargets } from "../../src/guard/targets.js";
import { trustDenyReason } from "../../src/guard/trust.js";

const base = realpathSync(mkdtempSync(join(tmpdir(), "okfit-main-")));
const rootPath = join(base, "shared");
mkdirSync(rootPath);
const where = "the project config (/p/okfit.toml)";

const snapshotWith = (roots: ReadonlyArray<ReadOnlyRoot>): Snapshot => ({
	version: 2,
	envelope: { projectRoot: base, cliVersion: "1", roots, configFiles: [] },
	stamps: [],
});
const checkout: ReadOnlyRoot = { path: rootPath, kind: "checkout", name: "shared", where };
const deps = { snapshot: () => snapshotWith([checkout]), real: nodeRealPath };
const request = (extra: Record<string, unknown>) => ({ cwd: base, project_dir: base, ...extra });

const message = (path: string, kind: string) =>
	[
		`okfit: refusing to write ${path}.`,
		`It is inside ${kind} "shared", which this project mounts read-only (access = "read" in ${where}).`,
		'Make the change in that repository itself, or ask the user to set access = "read-write" for it if this project should write there.',
	].join("\n");

describe("decide", () => {
	it.each(["Write", "Edit", "MultiEdit", "NotebookEdit"])("denies a %s into a read-only root", (tool) => {
		const path = join(rootPath, "a.md");
		expect(decide(request({ tool, file_path: path }), deps)).toEqual({
			decision: "deny",
			reason: message(path, "checkout"),
		});
	});
	it("names a bundle root", () => {
		const bundle: ReadOnlyRoot = { ...checkout, kind: "bundle" };
		const path = join(rootPath, "a.md");
		const verdict = decide(request({ tool: "Write", file_path: path }), {
			...deps,
			snapshot: () => snapshotWith([bundle]),
		});
		expect(verdict).toEqual({ decision: "deny", reason: message(path, "bundle") });
	});
	it("names a bundle's own config as the reason, what else makes it read-only, and no setting here as the way out", () => {
		const path = join(rootPath, "a.md");
		const reason = (ceiling: NonNullable<ReadOnlyRoot["ceiling"]>) =>
			decide(request({ tool: "Write", file_path: path }), {
				...deps,
				snapshot: () => snapshotWith([{ ...checkout, kind: "bundle", ceiling }, checkout]),
			});
		const last = "Make the change in the repository that holds the bundle: no setting of this project can lift this.";
		const own = 'which its own okfit.toml makes read-only wherever it is mounted (access = "read" under [bundle])';
		expect(reason({ state: "read", also: [] })).toEqual({
			decision: "deny",
			reason: [`okfit: refusing to write ${path}.`, `It is inside bundle "shared", ${own}.`, last].join("\n"),
		});
		expect(reason({ state: "read", also: ['checkout "kb"'] })).toEqual({
			decision: "deny",
			reason: [
				`okfit: refusing to write ${path}.`,
				`It is inside bundle "shared", ${own}; this project mounts it read-only too (checkout "kb", in ${where}).`,
				last,
			].join("\n"),
		});
		// One that could not be read may be repaired: nothing says that no setting lifts it.
		expect(reason({ state: "unread", also: [] })).toEqual({
			decision: "deny",
			reason: [
				`okfit: refusing to write ${path}.`,
				'It is inside bundle "shared", whose own okfit.toml could not be read, so whether this project may write it is not known.',
				"Ask the user, or a session in the repository that holds the bundle, to repair that file; then try again.",
			].join("\n"),
		});
	});
	describe("a bundle that appeared since the CLI was asked", () => {
		const kb = join(base, "kb");
		const file = join(kb, "fresh", "okfit.toml");
		const listed: ReadOnlyRoot = { ...checkout, kind: "bundle", name: "fresh", path: dirname(file) };
		const holding = (mounts: ReadonlyArray<string>): Snapshot => {
			const plain = snapshotWith([]);
			return { ...plain, envelope: { ...plain.envelope, mounts } };
		};
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, "x = 1\n");
		symlinkSync(dirname(file), join(base, "alias"));

		it.each([
			["a Write", { tool: "Write", file_path: join(kb, "fresh", "sub", "a.md") }],
			["a Bash command", { tool: "Bash", command: "touch kb/fresh/a.md" }],
			["a Write through a link", { tool: "Write", file_path: join(base, "alias", "a.md") }],
		])("has %s into it ask the CLI again", (_, tool) => {
			const snapshot = vi.fn((_dir: string, _ms: number, unseen?: ReadonlyArray<string>) =>
				unseen === undefined ? holding([kb]) : snapshotWith([listed]),
			);
			expect(decide(request(tool), { ...deps, snapshot }).decision).toBe("deny");
			expect(snapshot.mock.calls.map(([, , unseen]) => unseen)).toEqual([undefined, [file]]);
		});
		it("does not have a write elsewhere ask again, nor one in a project that mounts nothing", () => {
			const snapshot = vi.fn(() => holding([kb]));
			expect(decide(request({ tool: "Write", file_path: join(kb, "open", "a.md") }), { ...deps, snapshot })).toEqual({
				decision: "allow",
			});
			const alone = vi.fn(() => holding([]));
			decide(request({ tool: "Write", file_path: join(kb, "fresh", "a.md") }), { ...deps, snapshot: alone });
			expect([snapshot.mock.calls.length, alone.mock.calls.length]).toEqual([1, 1]);
		});
		it("keeps what it knew when the CLI does not answer the second time", () => {
			const known: Snapshot = { ...holding([base]), envelope: { ...holding([base]).envelope, roots: [listed] } };
			const snapshot = (_dir: string, _ms: number, unseen?: ReadonlyArray<string>) =>
				unseen === undefined ? known : undefined;
			const path = join(kb, "fresh", "a.md");
			expect(decide(request({ tool: "Write", file_path: path }), { ...deps, snapshot }).decision).toBe("deny");
		});
	});
	it("resolves a relative file_path against cwd", () => {
		const verdict = decide(request({ tool: "Write", file_path: "shared/a.md" }), deps);
		expect(verdict).toEqual({ decision: "deny", reason: message(join(base, "shared", "a.md"), "checkout") });
	});
	it("shows the resolved path, not a bare dot, for `cd <root> && rm -rf .`", () => {
		const verdict = decide(request({ tool: "Bash", command: `cd ${rootPath} && rm -rf .` }), deps);
		expect(verdict).toEqual({ decision: "deny", reason: message(rootPath, "checkout") });
	});
	it("denies an apply_patch (Patch) that adds, updates or moves a file into the root", () => {
		const path = join(rootPath, "a.md");
		for (const header of [
			`*** Add File: ${path}`,
			`*** Update File: ${path}`,
			"*** Update File: x.md\n*** Move to: shared/a.md",
		]) {
			const patch = `*** Begin Patch\n${header}\n+x\n*** End Patch`;
			const verdict = decide(request({ tool: "Patch", patch }), deps);
			expect(verdict, header).toEqual({ decision: "deny", reason: message(path, "checkout") });
		}
		expect(
			decide(request({ tool: "Patch", patch: "*** Begin Patch\n*** Add File: mine.md\n*** End Patch" }), deps),
		).toEqual({
			decision: "allow",
		});
		expect(decide(request({ tool: "Patch" }), deps)).toEqual({ decision: "allow" });
		const wrapped = `apply_patch <<'EOF'\n\n*** Begin Patch\n  *** Add File: ${path}\n+x\n*** End Patch\nEOF`;
		expect(decide(request({ tool: "Patch", patch: wrapped }), deps)).toEqual({
			decision: "deny",
			reason: message(path, "checkout"),
		});
	});
	it("denies a command the parser cannot read when it names a path in the root", () => {
		const path = join(rootPath, "a.md");
		for (const command of [
			`(echo hi\n) && echo x > ${path}`,
			`(\n  cd okf\n  ls\n); echo x > ${path}`,
			`( cd /tmp # )\n); echo x > ${path}`,
			"(echo hi\n) && echo x > shared/a.md",
			`(echo hi\n) && cp x '${path}'`,
		]) {
			const verdict = decide(request({ tool: "Bash", command }), deps);
			expect(verdict.decision, command).toBe("deny");
		}
		// an unreadable command that names nothing in the root is still allowed
		expect(decide(request({ tool: "Bash", command: "(echo hi\n) && echo x > mine.md" }), deps)).toEqual({
			decision: "allow",
		});
	});
	it("checks the worst unreadable command within the hook's budget, denying what it cannot check", () => {
		// 500 cd words: far past the pair budget, so it denies at once instead of running past the 10 s timeout
		const many = `(x\n) && ${Array.from({ length: 500 }, (_, i) => `cd d${i}`).join("; ")}; rm a.md`;
		let started = performance.now();
		const verdict = decide(request({ tool: "Bash", command: many }), deps);
		expect(performance.now() - started).toBeLessThan(2000);
		expect(verdict.decision).toBe("deny");
		expect(verdict.decision === "deny" && verdict.reason).toContain("too long or too complex");
		// just under the budget, every pair is still judged, and quickly
		const under = `(x\n) && ${Array.from({ length: 40 }, (_, i) => `cd d${i}`).join("; ")}; rm a.md`;
		started = performance.now();
		expect(decide(request({ tool: "Bash", command: under }), deps)).toEqual({ decision: "allow" });
		expect(performance.now() - started).toBeLessThan(2000);
		// a readable command is never cut short by the budget
		const readable = Array.from({ length: 500 }, (_, i) => `cd d${i}`).join(" && ");
		expect(decide(request({ tool: "Bash", command: readable }), deps)).toEqual({ decision: "allow" });
	});
	it("joins a backslash-newline before reading an unreadable command's words, as bash does", () => {
		const command = `(x\n) && cd ${base}/sha\\\nred && rm a.md`;
		expect(decide(request({ tool: "Bash", command }), deps).decision).toBe("deny");
	});
	it("judges a glob by what it could match, so one that can reach the root denies", () => {
		const deny = [
			"rm shared/*.md",
			"rm share?/a.md",
			"cd share? && rm a.md",
			"rm -rf sh*",
			"rm -rf *",
			"rm {shared,x}/a.md",
			"echo x > shared/[ab].md",
			`rm ${base}/s[a-z]ared/a.md`,
			"rm shared/{a,b}.md",
			"(x\n) && cd shar? && rm a.md",
			// a merged run such as `[!s]*` is read as open, so it denies even where bash would not match the root
			"rm [!s]*",
		];
		for (const command of deny) expect(decide(request({ tool: "Bash", command }), deps).decision, command).toBe("deny");
		// a glob that cannot match the root, or anything on the way to it, is allowed
		// `shar?` matches "share", never "shared"
		for (const command of ["rm *.md", "rm s*.txt", "rm other/*", "rm shared.*", "rm shar?/a.md"]) {
			expect(decide(request({ tool: "Bash", command }), deps), command).toEqual({ decision: "allow" });
		}
	});
	it("denies a target too long to resolve, within the timeout", () => {
		const command = `rm ${"a/".repeat(20000)}z shared/a.md`;
		const started = performance.now();
		const verdict = decide(request({ tool: "Bash", command }), deps);
		expect(performance.now() - started).toBeLessThan(2000);
		expect(verdict.decision).toBe("deny");
		expect(decide(request({ tool: "Write", file_path: `${"b/".repeat(3000)}x.md` }), deps).decision).toBe("deny");
	});
	it("denies a command too long to read, even one that names nothing read-only", () => {
		const body = "x".repeat(270_000);
		for (const target of [join(rootPath, "a.md"), "mine.md"]) {
			const command = `cat > ${target} <<'EOF'\n${body}\nEOF`;
			const verdict = decide(request({ tool: "Bash", command }), deps);
			expect(verdict.decision, target).toBe("deny");
		}
	});
	it("denies a Bash redirect into the root, naming the target as written", () => {
		const path = join(rootPath, "a.md");
		const verdict = decide(request({ tool: "Bash", command: `echo hi > ${path}` }), deps);
		expect(verdict).toEqual({ decision: "deny", reason: message(path, "checkout") });
	});
	it("names the second target when only it is under the root", () => {
		const path = join(rootPath, "b.md");
		const verdict = decide(request({ tool: "Bash", command: `touch ${join(base, "ok.md")} ${path}` }), deps);
		expect(verdict).toEqual({ decision: "deny", reason: message(path, "checkout") });
	});
	it("allows a read and a write outside the root", () => {
		expect(decide(request({ tool: "Bash", command: `cat ${join(rootPath, "a.md")}` }), deps)).toEqual({
			decision: "allow",
		});
		expect(decide(request({ tool: "Write", file_path: join(base, "elsewhere.md") }), deps)).toEqual({
			decision: "allow",
		});
	});
	it("allows, without parsing the command, when the snapshot has no roots", () => {
		const targets = vi.fn(writeTargets);
		const verdict = decide(request({ tool: "Bash", command: `echo hi > ${join(rootPath, "a.md")}` }), {
			...deps,
			snapshot: () => snapshotWith([]),
			targets,
		});
		expect(verdict).toEqual({ decision: "allow" });
		expect(targets).not.toHaveBeenCalled();
	});
	it("allows when there is no snapshot", () => {
		expect(
			decide(request({ tool: "Write", file_path: join(rootPath, "a.md") }), { ...deps, snapshot: () => undefined }),
		).toEqual({
			decision: "allow",
		});
	});
	it.each(["snapshot", "real"])("allows and reports once to onError when %s throws", (which) => {
		const input = request({ tool: "Write", file_path: join(rootPath, "a.md") });
		const boom = () => {
			throw new Error("boom");
		};
		const onError = vi.fn();
		expect(decide(input, { ...deps, [which]: boom, onError })).toEqual({ decision: "allow" });
		expect(onError).toHaveBeenCalledTimes(1);
	});
	it.each(["Read", "Glob", "Grep", "SomethingElse"])(
		"allows %s with a file_path without loading the snapshot",
		(tool) => {
			const snapshot = vi.fn(() => snapshotWith([checkout]));
			expect(decide(request({ tool, file_path: join(rootPath, "a.md") }), { ...deps, snapshot })).toEqual({
				decision: "allow",
			});
			expect(snapshot).not.toHaveBeenCalled();
		},
	);
	it("denies a NotebookEdit carrying notebook_path", () => {
		const path = join(rootPath, "n.ipynb");
		expect(decide(request({ tool: "NotebookEdit", notebook_path: path }), deps)).toEqual({
			decision: "deny",
			reason: message(path, "checkout"),
		});
	});
	it("lists the write tools", () => {
		expect([...WRITE_TOOLS]).toEqual(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
	});
	it.each([null, "x", {}, { tool: "Write", file_path: "/x/a.md", project_dir: base }, request({ tool: "Bash" })])(
		"allows a malformed request %#",
		(input) => {
			expect(decide(input, deps)).toEqual({ decision: "allow" });
		},
	);
});

describe("decide's time budget", () => {
	// 64 distinct words just under the 4,096-byte path cap, then the real target: each word is slow to resolve.
	const words = Array.from({ length: 64 }, (_, i) => `q${i}/${"a/".repeat(1880)}`).join(" ");
	const margin = 1000;
	const timed = (command: string) => {
		const started = performance.now();
		const verdict = decide(request({ tool: "Bash", command }), deps);
		return { verdict, ms: performance.now() - started };
	};
	it("denies many medium words on the readable path within the budget", () => {
		const { verdict, ms } = timed(`rm ${words} shared/a.md`);
		expect(verdict.decision).toBe("deny");
		expect(ms).toBeLessThan(GUARD_BUDGET_MS + margin);
	}, 60_000);
	it("denies many medium words on the fallback path within the budget", () => {
		const { verdict, ms } = timed(`(x\n) && cd /d0; cd /d1; cd /d2; cd /d3; rm ${words} shared/a.md`);
		expect(verdict.decision).toBe("deny");
		expect(ms).toBeLessThan(GUARD_BUDGET_MS + margin);
	}, 60_000);
	it("denies as too complex once the clock passes the budget, whatever the command", () => {
		let clock = 0;
		const now = () => {
			clock += 100;
			return clock;
		};
		const command = Array.from({ length: 200 }, (_, i) => `rm d${i}/a.md`).join("; ");
		expect(decide(request({ tool: "Bash", command }), { ...deps, now })).toEqual({
			decision: "deny",
			reason: TOO_COMPLEX_REASON,
		});
		// a frozen clock never runs out
		expect(decide(request({ tool: "Bash", command }), { ...deps, now: () => 0 })).toEqual({ decision: "allow" });
	});
});

describe("decide with okf/ro read-only and okf/rw read-write", () => {
	const project = realpathSync(mkdtempSync(join(tmpdir(), "okfit-main-okf-")));
	mkdirSync(join(project, "okf", "ro"), { recursive: true });
	mkdirSync(join(project, "okf", "rw"), { recursive: true });
	const ro: ReadOnlyRoot = { path: join(project, "okf", "ro"), kind: "bundle", name: "ro", where };
	const okfDeps = { snapshot: () => snapshotWith([ro]), real: nodeRealPath };
	const verdictOf = (command: string) =>
		decide({ tool: "Bash", command, cwd: project, project_dir: project }, okfDeps).decision;

	it("reads a merged glob run or a brace item that holds a glob as open", () => {
		for (const command of ["rm okf/[r]*", "rm okf/*[o]", "rm okf/{*,x}", "rm okf/{r*,x}/a.md", "rm okf/[[:alpha:]]o"]) {
			expect(verdictOf(command), command).toBe("deny");
		}
		for (const command of ["rm *.md", "rm shared.*", "rm okf/rw/*.md", "rm okf/r[w]"]) {
			expect(verdictOf(command), command).toBe("allow");
		}
	});
	it("judges a literal prefix followed by an expansion as an open glob on the prefix", () => {
		for (const command of [
			"rm okf/ro/$f",
			"rm okf/ro/$f*",
			`rm okf/ro/\${f}.md`,
			'rm "okf/ro/$f"',
			"echo x > okf/ro/$(date).md",
			"rm okf/r$x/a.md",
			"rm okf/$d",
		]) {
			expect(verdictOf(command), command).toBe("deny");
		}
		// a word that starts with an expansion stays unread (okf/limitations/guard-unread-expansions.md)
		for (const command of ["rm $f/a.md", 'rm "$d/a.md"', "rm okf/rw/$f", "echo x > out$i.txt", "rm x$f"]) {
			expect(verdictOf(command), command).toBe("allow");
		}
	});
	it("climbs from the literal directory once per `..` after a glob or an expansion, and reads the word as open there", () => {
		for (const command of [
			"rm okf/r[w]/../ro/a.md",
			"rm okf/rw/*/../../ro/a.md",
			"rm okf/rw/s*/../../ro/a.md",
			"rm okf/rw/{sub,x}/../../ro/a.md",
			"rm okf/rw$x/../ro/a.md",
			"rm okf/rw/$f/../../ro/a.md",
			// a component that can itself be `..`: a brace item, or a glob that starts with a literal dot
			"rm okf/rw/{..,x}/ro/a.md",
			"rm okf/rw/{.,x}./ro/a.md",
			"rm okf/rw/.*/ro/a.md",
			// and in the fallback scan
			"(x\n) && rm okf/rw/*/../../ro/a.md",
			"(x\n) && rm okf/rw$x/../ro/a.md",
		]) {
			expect(verdictOf(command), command).toBe("deny");
		}
		// a glob that cannot be `..` (bash never matches a leading dot with `*` or `?`) stays where it is
		for (const command of ["rm -rf okf/rw/*", "rm okf/rw/*/a.md", "rm okf/rw/?/a.md", "rm okf/rw/$f"]) {
			expect(verdictOf(command), command).toBe("allow");
		}
	});
	it("counts dots after a leading expansion in its own component toward the climb", () => {
		for (const command of [
			"rm okf/rw/$x../ro/a.md",
			`rm okf/rw/\${x}../ro/a.md`,
			'rm okf/rw/"$x"../ro/a.md',
			"rm okf/rw/$(true)../ro/a.md",
			"rm okf/rw/$x./ro/a.md",
		]) {
			expect(verdictOf(command), command).toBe("deny");
		}
		// text that can never make the component `..` does not climb
		for (const command of ["rm okf/rw/$f.md", "rm okf/rw/$f/a.md"]) {
			expect(verdictOf(command), command).toBe("allow");
		}
	});
	it("reads a brace that holds a quote or a backslash as open", () => {
		for (const command of ["rm okf/{'r',x}o/a.md", 'rm okf/{"r",x}o/a.md', "rm okf/{\\r,x}o/a.md"]) {
			expect(verdictOf(command), command).toBe("deny");
		}
	});
	it("keeps a double-quoted prefix up to its first backslash", () => {
		for (const command of ['rm "okf/ro/x\\y$f"', 'rm "okf/r\\o/$f"', 'rm "okf/ro/\\$x$f"']) {
			expect(verdictOf(command), command).toBe("deny");
		}
	});
	it("judges what follows a cd joined by ;, || or a newline against both directories", () => {
		for (const command of [
			"cd /nonexistent; rm okf/ro/a.md",
			"cd /nonexistent || true; rm okf/ro/a.md",
			"cd /nonexistent\nrm okf/ro/a.md",
			"false || cd /nonexistent && rm okf/ro/a.md",
		]) {
			expect(verdictOf(command), command).toBe("deny");
		}
		// a failed cd skips the rest of its && chain, and what follows the chain runs in the old directory
		for (const command of [
			"cd /nonexistent && true; rm okf/ro/a.md",
			"cd /nonexistent && echo hi; rm okf/ro/a.md",
			"cd /nonexistent && echo hi\nrm okf/ro/a.md",
			"cd /nonexistent && true && true; rm okf/ro/a.md",
			"cd /nonexistent && cd /tmp; rm okf/ro/a.md",
			"cd /nonexistent && true || rm okf/ro/a.md",
			// the chain runs on through a compound it opens
			"cd /nonexistent && if true; then :; fi; rm okf/ro/a.md",
		]) {
			expect(verdictOf(command), command).toBe("deny");
		}
		// after &&, the cd ran: only the new directory counts
		expect(verdictOf("cd /nonexistent && rm okf/ro/a.md")).toBe("allow");
		expect(verdictOf("cd okf; rm rw/a.md")).toBe("allow");
		// directories that multiply past the limit are too complex to check
		const many = `${Array.from({ length: 12 }, (_, i) => `cd d${i}`).join("; ")}; rm a.md`;
		expect(decide({ tool: "Bash", command: many, cwd: project, project_dir: project }, okfDeps)).toEqual({
			decision: "deny",
			reason: TOO_COMPLEX_REASON,
		});
	});
});

describe("decide's limits before the snapshot", () => {
	const roots = () => snapshotWith([checkout]);
	it("refuses an over-length command without loading the snapshot", () => {
		const snapshot = vi.fn(roots);
		const command = `echo ${"x".repeat(MAX_COMMAND_LENGTH)}`;
		expect(decide(request({ tool: "Bash", command }), { ...deps, snapshot })).toEqual({
			decision: "deny",
			reason: TOO_COMPLEX_REASON,
		});
		expect(snapshot).not.toHaveBeenCalled();
	});
	it("measures the hard cap from the request's started_ms and gives the CLI only what remains", () => {
		const now = () => 10_000;
		const snapshot = vi.fn(roots);
		expect(
			decide(request({ tool: "Bash", command: "rm a.md", started_ms: 4_000 }), { ...deps, snapshot, now }),
		).toEqual({
			decision: "allow",
		});
		expect(snapshot).toHaveBeenCalledWith(base, GUARD_TOTAL_MS - 6_000);
		// nothing left: deny without asking the CLI
		snapshot.mockClear();
		expect(decide(request({ tool: "Bash", command: "rm a.md", started_ms: 500 }), { ...deps, snapshot, now })).toEqual({
			decision: "deny",
			reason: TOO_COMPLEX_REASON,
		});
		expect(snapshot).not.toHaveBeenCalled();
	});
	it("denies when loading the snapshot ran past the hard cap", () => {
		let clock = 0;
		const snapshot = () => {
			clock = GUARD_TOTAL_MS + 1;
			return roots();
		};
		expect(decide(request({ tool: "Bash", command: "rm a.md" }), { ...deps, snapshot, now: () => clock })).toEqual({
			decision: "deny",
			reason: TOO_COMPLEX_REASON,
		});
	});
});

describe("denyReason", () => {
	it("says a code repository's bundle is changed there, and offers no setting", () => {
		const text = denyReason("/x/a.md", { ...checkout, kind: "bundle", repository: true });
		expect(text).toContain("a code repository, which okfit never writes from another project");
		expect(text).not.toContain("read-write");
	});
	it("speaks of the project around it for a checkout the session itself runs in", () => {
		const root: ReadOnlyRoot = { ...checkout, where: "/app/okfit.toml", enclosing: true };
		expect(denyReason("/x/a.md", root)).toBe(
			[
				"okfit: refusing to write /x/a.md.",
				'It is inside checkout "shared", which the project around it mounts read-only (access = "read" in /app/okfit.toml).',
				'Make the change in a separate clone of that repository, or ask the user to set access = "read-write" for it there if it should be edited in place.',
			].join("\n"),
		);
	});
	it("is the three exact lines with no trailing newline", () => {
		expect(denyReason("/x/a.md", checkout)).toBe(message("/x/a.md", "checkout"));
	});
});

describe("decide: profile-code grants are the user's", () => {
	const trustCommand = "pnpm exec okfit trust --yes";
	const rootsCommand = "OKFIT_TRUSTED_ROOTS=* okfit validate";
	const trustDeny = { decision: "deny", reason: trustDenyReason("trust", ["okfit", "trust"]) };
	const rootsDeny = { decision: "deny", reason: trustDenyReason("trusted-roots", ["OKFIT_TRUSTED_ROOTS"]) };

	it("denies okfit trust and an OKFIT_TRUSTED_ROOTS assignment from a Bash call", () => {
		expect(decide(request({ tool: "Bash", command: trustCommand }), deps)).toEqual(trustDeny);
		expect(decide(request({ tool: "Bash", command: rootsCommand }), deps)).toEqual(rootsDeny);
	});

	it("does not need the CLI: a snapshot that is empty, absent or throws changes nothing", () => {
		for (const snapshot of [() => snapshotWith([]), () => undefined]) {
			expect(decide(request({ tool: "Bash", command: trustCommand }), { ...deps, snapshot })).toEqual(trustDeny);
		}
		const asked = vi.fn(() => {
			throw new Error("no CLI");
		});
		expect(decide(request({ tool: "Bash", command: trustCommand }), { ...deps, snapshot: asked })).toEqual(trustDeny);
		expect(asked).not.toHaveBeenCalled();
	});

	it("allows the read-only forms and untrust, on the same footing", () => {
		const empty = { ...deps, snapshot: () => undefined };
		for (const command of [
			"okfit trust --list",
			"okfit trust --dry-run",
			"okfit untrust --all --yes",
			"okfit validate",
		]) {
			expect(decide(request({ tool: "Bash", command }), empty)).toEqual({ decision: "allow" });
		}
	});

	it("reads only a shell command: a Write of a file that mentions it is not this guard's", () => {
		expect(decide(request({ tool: "Write", file_path: join(base, "notes.md") }), deps)).toEqual({ decision: "allow" });
		expect(
			decide(request({ tool: "Edit", file_path: join(base, "x") }), { ...deps, snapshot: () => undefined }),
		).toEqual({
			decision: "allow",
		});
	});

	it("still denies a write into a read-only root in the same call, as before", () => {
		const path = join(rootPath, "a.md");
		expect(decide(request({ tool: "Bash", command: `okfit validate > ${path}` }), deps)).toEqual({
			decision: "deny",
			reason: message(path, "checkout"),
		});
	});

	it("fails open on an error of its own, as the rest of the guard does (a known limit)", () => {
		const onError = vi.fn();
		let reads = 0;
		const verdict = decide(request({ tool: "Bash", command: trustCommand }), {
			...deps,
			// The first read starts the call; the second, inside the guard, fails.
			now: () => {
				if (++reads > 1) throw new Error("clock");
				return 0;
			},
			onError,
		});
		expect(verdict).toEqual({ decision: "allow" });
		expect(onError).toHaveBeenCalledTimes(1);
	});
});
