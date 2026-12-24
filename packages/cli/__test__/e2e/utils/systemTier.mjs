// A test-owned `node --import` preload: the built bin reads its system config from `/etc/okfit`, which a test cannot write,
// and has no flag, variable or config key that moves it. This answers every file call for a path under `/etc/okfit` from the
// directory named by OKFIT_TEST_SYSTEM_TIER instead, so a test can give the unchanged bin a system tier. Every other call
// passes through unchanged. The variable is read here and nowhere in okfit.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";

const SYSTEM = "/etc/okfit";
const dir = process.env.OKFIT_TEST_SYSTEM_TIER;

if (dir) {
	const moved = (path) =>
		typeof path === "string" && (path === SYSTEM || path.startsWith(`${SYSTEM}/`))
			? join(dir, path.slice(SYSTEM.length))
			: path;
	for (const method of ["access", "lstat", "open", "readFile", "realpath", "stat"]) {
		const original = fs[method];
		fs[method] = Object.assign((path, ...rest) => original(moved(path), ...rest), original);
	}
	const { open } = fs.promises;
	fs.promises.open = (path, ...rest) => open(moved(path), ...rest);
	syncBuiltinESMExports();
}
