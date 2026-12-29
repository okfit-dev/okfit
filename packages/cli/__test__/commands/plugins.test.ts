import { assert, describe, it } from "@effect/vitest";
import { npmGlobalPrefix, pluginsCommand, pluginsInstallCommand } from "../../src/commands/plugins.js";
import { nameOf } from "../utils/params.js";

/** `Command`'s public interface declares no `config` member; every real command carries one at runtime. */
const configOf = (
	command: unknown,
): { readonly arguments: ReadonlyArray<unknown>; readonly flags: ReadonlyArray<unknown> } =>
	(
		command as {
			readonly config: { readonly arguments: ReadonlyArray<unknown>; readonly flags: ReadonlyArray<unknown> };
		}
	).config;

describe("pluginsCommand", () => {
	it("holds install, which takes names and the flags of the other set commands", () => {
		assert.strictEqual(pluginsCommand.name, "plugins");
		assert.deepStrictEqual(
			pluginsCommand.subcommands.flatMap((group) => group.commands.map((command) => command.name)),
			["install"],
		);
		const { arguments: args, flags } = configOf(pluginsInstallCommand);
		assert.deepStrictEqual(args.map(nameOf), ["name"]);
		assert.deepStrictEqual(flags.map(nameOf), ["root", "config", "no-local", "force"]);
	});

	it("says that it alone downloads, what it runs, and where the credentials are from", () => {
		const help = pluginsInstallCommand.description ?? "";
		for (const text of ["only command that downloads", "install script", "the project's .npmrc is not read"]) {
			assert.include(help, text);
		}
	});
});

// What `loadGlobalPrefix` of `@npmcli/config` answers for the same three things.
describe("npmGlobalPrefix", () => {
	it("is the directory above the one that holds node, and on Windows the one that holds it", () => {
		assert.strictEqual(npmGlobalPrefix({ execPath: "/usr/local/bin/node", platform: "linux", env: {} }), "/usr/local");
		assert.strictEqual(
			npmGlobalPrefix({ execPath: "C:\\Program Files\\nodejs\\node.exe", platform: "win32", env: {} }),
			"C:\\Program Files\\nodejs",
		);
	});

	it("is PREFIX when that is set, and is below DESTDIR except on Windows", () => {
		const execPath = "/usr/local/bin/node";
		const linux = (env: Record<string, string>) => npmGlobalPrefix({ execPath, platform: "linux", env });
		assert.strictEqual(linux({ PREFIX: "/p", DESTDIR: "/d" }), "/p");
		assert.strictEqual(linux({ PREFIX: "", DESTDIR: "/d" }), "/d/usr/local");
		assert.strictEqual(
			npmGlobalPrefix({ execPath: "C:\\n\\node.exe", platform: "win32", env: { DESTDIR: "C:\\d" } }),
			"C:\\n",
		);
	});
});
