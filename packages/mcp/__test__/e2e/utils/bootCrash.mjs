// A test-only preload (`node --import <this file> <bin>`): raises one uncaught
// exception in the boot window of the MCP server, after its telemetry layer
// is built and its first spans have ended, and before the server is "connected".
//
// The guard's own `injectCrash` cannot reach this window: `load:` fires before
// `load` runs (no `beforeExit` is registered yet) and `connected:` fires after the
// server is connected, where the `exitBeforeConnect` policy only logs. The
// server reads the project's config while its layer builds, to register the
// bundle's concepts, and is connected only once the layer is built, so a crash
// raised on the tick after that read lands in between. The first touch of stdin
// is no such point: since Effect 4.2.2 the server reads it once it is connected.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

// The server's file system opens a file to check it before it reads it from the open handle, so the open is the one call
// that names the path.
const { open } = fs.promises;
fs.promises.open = (path, ...args) => {
	if (String(path).endsWith("okfit.toml")) {
		fs.promises.open = open;
		syncBuiltinESMExports();
		process.nextTick(() => {
			throw new Error("[boot crash]");
		});
	}
	return open(path, ...args);
};
syncBuiltinESMExports();
