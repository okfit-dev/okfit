import { assert, describe, it } from "@effect/vitest";
import { guardStrayRejections } from "../src/internal/strayRejections.js";

/** A process that records what the guard does to it. */
const fakeHost = () => {
	const listeners = new Map<string, (reason: unknown) => void>();
	const written: Array<string> = [];
	const exits: Array<number | undefined> = [];
	return {
		written,
		exits,
		listeners,
		host: {
			on: (event: string, listener: (...args: Array<never>) => void) => {
				listeners.set(event, listener as (reason: unknown) => void);
			},
			emit: () => undefined,
			stderr: { write: (chunk: string) => written.push(chunk) },
			exit: (code?: number) => {
				exits.push(code);
				return undefined as never;
			},
		},
	};
};

describe("a promise rejected that nobody handles", () => {
	it("before any plugin's code ran is okfit's own: its stack, and exit 1", async () => {
		const { host, listeners, written, exits } = fakeHost();
		await guardStrayRejections(host, () => undefined);
		const bug = new Error("okfit's bug");
		listeners.get("unhandledRejection")?.(bug);
		assert.deepStrictEqual(exits, [1]);
		assert.deepStrictEqual(written, [`okfit: unhandledRejection: ${bug.stack}\n`]);
	});

	it("after it ran is one cleaned line each, and the run goes on", async () => {
		const { host, listeners, written, exits } = fakeHost();
		await guardStrayRejections(host, (onPluginCode) => {
			onPluginCode();
			onPluginCode();
		});
		const esc = String.fromCodePoint(0x1b);
		listeners.get("unhandledRejection")?.(new Error(`boom${esc}[31m\nin /Users/someone/x/y.js`));
		listeners.get("unhandledRejection")?.(Object.create(null));
		assert.deepStrictEqual(exits, []);
		assert.lengthOf(written, 2);
		for (const line of written) assert.match(line, /^okfit: unhandledRejection: [^\n]*plugin[^\n]*\n$/u);
		assert.include(written[0], "boom");
		assert.notInclude(written[0], "/Users");
		assert.notInclude(written[0], esc);
	});

	it("is all it listens for: an exception nobody caught stays Node's to report", async () => {
		const { host, listeners } = fakeHost();
		await guardStrayRejections(host, () => undefined);
		assert.deepStrictEqual([...listeners.keys()], ["unhandledRejection"]);
	});

	it("starts the program at once, not in a later turn", () => {
		let launched = false;
		void guardStrayRejections(fakeHost().host, () => {
			launched = true;
		});
		assert.isTrue(launched);
	});
});
