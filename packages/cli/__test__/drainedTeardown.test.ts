import { Writable } from "node:stream";
import { assert, describe, it } from "@effect/vitest";
import { Exit } from "effect";
import { drainedTeardown } from "../src/internal/drained-teardown.js";

/** A stream that takes one write per turn of the event loop, or fails each. */
const slow = (taken: Array<string>, error?: Error) =>
	new Writable({
		autoDestroy: false,
		write: (chunk, _encoding, done) => {
			setTimeout(() => {
				if (error === undefined) taken.push(String(chunk));
				done(error);
			}, 5);
		},
	});

const codeOf = (host: Parameters<typeof drainedTeardown>[0], exit: Exit.Exit<unknown, unknown>) =>
	new Promise<number>((resolve) => drainedTeardown(host)(exit, resolve));

describe("the teardown of the CLI", () => {
	it("hands the code on after both streams took everything", async () => {
		const taken: Array<string> = [];
		const host = { stdout: slow(taken), stderr: slow(taken), exitCode: undefined };
		for (const text of ["a", "b", "c"]) host.stdout.write(text);
		host.stderr.write("d");
		assert.strictEqual(await codeOf(host, Exit.fail("no")), 1);
		assert.deepStrictEqual(taken.filter((text) => text !== "").toSorted(), ["a", "b", "c", "d"]);
		assert.strictEqual(host.exitCode, 1);
	});

	it("ends when the reader has gone, with the code of the run", async () => {
		const gone = Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
		const host = { stdout: slow([], gone), stderr: slow([]) };
		// As `console.log` listens for its own write.
		host.stdout.once("error", () => {});
		for (const text of ["a", "b"]) host.stdout.write(text);
		assert.strictEqual(await codeOf(host, Exit.succeed(undefined)), 0);
		assert.strictEqual(await codeOf(host, Exit.fail("no")), 1);
	});

	it("waits for nothing when nothing is left", () => {
		let code: number | undefined;
		drainedTeardown({ stdout: slow([]), stderr: slow([]) })(Exit.interrupt(1), (given) => {
			code = given;
		});
		assert.strictEqual(code, 130);
	});
});
