// A test-owned `node --import` preload: appends the path of every file the process opens through `fs.open`,
// `fs.promises.open` or `fs.readFile` to the file named by OKFIT_TEST_OPEN_LOG, one per line, so a test can tell how often a run of the built
// bin read each document. It changes nothing else: every call passes through unchanged.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const log = process.env.OKFIT_TEST_OPEN_LOG;

if (log) {
	const observe = (owner, method) => {
		const original = owner[method];
		owner[method] = (path, ...rest) => {
			fs.appendFileSync(log, `${path}\n`);
			return original(path, ...rest);
		};
	};
	observe(fs, "open");
	observe(fs, "readFile");
	observe(fs.promises, "open");
	syncBuiltinESMExports();
}
