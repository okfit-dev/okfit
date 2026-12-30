import { Git } from "@effected/git";
import type { Effect } from "effect";
import { Effect as E, FileSystem, Path } from "effect";

/**
 * Runs `program` with git's trace2 event log on and returns its result with the argv of every top-level git process it
 * spawned (git's own children carry a `/` in their session id and are left out). Untrusted mode puts
 * `-c core.fsmonitor=false` in front of the argv, so an argv without it ran under the repository's own config.
 */
export const traced = <A, ER, R>(dir: string, program: Effect.Effect<A, ER, R>) =>
	E.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const file = path.join(dir, `trace-${Math.random().toString(36).slice(2)}.json`);
		const result = yield* program.pipe(Git.withRunOptions({ env: { GIT_TRACE2_EVENT: file } }));
		const text = (yield* fs.exists(file)) ? yield* fs.readFileString(file) : "";
		const spawns: Array<ReadonlyArray<string>> = [];
		for (const line of text.split("\n")) {
			if (line === "") continue;
			const event = JSON.parse(line) as {
				readonly event: string;
				readonly sid: string;
				readonly argv?: ReadonlyArray<string>;
			};
			if (event.event === "start" && !event.sid.includes("/") && event.argv !== undefined) spawns.push(event.argv);
		}
		return { result, spawns };
	});

/** Whether a traced spawn ran in untrusted mode. */
export const isUntrusted = (argv: ReadonlyArray<string>): boolean => argv.includes("core.fsmonitor=false");

/** The git subcommand of a traced argv (the first word after `git` and any `-c key=value` pairs). */
export const subcommand = (argv: ReadonlyArray<string>): string => {
	let index = 1;
	while (argv[index] === "-c") index += 2;
	return argv[index] ?? "";
};
