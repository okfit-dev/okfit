import { execFile } from "node:child_process";
import { chmod, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { gunzipSync } from "node:zlib";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Result, Stream } from "effect";
import { unpack } from "../../src/plugins/tar.js";
import { withDir } from "../utils/git.js";

// What a package's archive holds and what refuses it, over bytes alone. Control characters are built from their code points.

const LIMITS = { files: 1024 * 1024, entries: 200 };
const run = promisify(execFile);

/** What `unpack` gives for `tar`, in chunks of `size` bytes, or the words it refuses it with. */
const read = (tar: Uint8Array, limits = LIMITS, size = 1000) =>
	Effect.result(
		unpack(
			Stream.fromIterable(
				Array.from({ length: Math.ceil(tar.length / size) }, (_, at) => tar.subarray(at * size, (at + 1) * size)),
			),
			limits,
		),
	);
const filesOf = (tar: Uint8Array, limits = LIMITS) =>
	Effect.map(read(tar, limits), (result) => {
		if (Result.isFailure(result)) throw new Error(`refused: ${result.failure.message}`);
		return Object.fromEntries(result.success.map(([name, bytes]) => [name, new TextDecoder().decode(bytes)]));
	});
const refusalOf = (tar: Uint8Array, limits = LIMITS) =>
	Effect.map(read(tar, limits), (result) => {
		if (Result.isSuccess(result)) throw new Error(`taken: ${result.success.map(([name]) => name).join()}`);
		return result.failure.message;
	});

interface Raw {
	readonly name: string | Uint8Array;
	readonly type?: string;
	readonly data?: string | Uint8Array;
	/** The size field, in place of the size of `data`. */
	readonly size?: string | Uint8Array;
	readonly prefix?: string;
	readonly link?: string;
	/** `false` for a header older than ustar. */
	readonly ustar?: boolean;
	readonly checksum?: number;
}

/** One header and its data, as written: nothing is checked, so it can be anything. */
const entry = ({ name, type = "0", data = "", size, prefix = "", link = "", ustar = true, checksum }: Raw): Buffer => {
	const body = Buffer.from(data);
	const block = Buffer.alloc(512);
	Buffer.from(name).copy(block, 0, 0, 100);
	for (const at of [100, 108, 116]) block.write("0000644\0", at);
	Buffer.from(size ?? `${body.length.toString(8).padStart(11, "0")}\0`).copy(block, 124, 0, 12);
	block.write(`${"0".repeat(11)}\0`, 136);
	block.write(" ".repeat(8), 148);
	block.write(type, 156);
	block.write(link, 157);
	if (ustar) block.write("ustar\x0000", 257);
	block.write(prefix, 345);
	const sum = checksum ?? block.reduce((total, byte) => total + byte, 0);
	block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
	return Buffer.concat([block, body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
};
const END = Buffer.alloc(1024);
const tarOf = (...entries: ReadonlyArray<Raw>): Buffer => Buffer.concat([...entries.map(entry), END]);

/** One pax record, whose length counts itself. */
const record = (key: string, value: string): string => {
	const rest = Buffer.byteLength(` ${key}=${value}\n`);
	let length = rest + 1;
	while (length !== rest + String(length).length) length = rest + String(length).length;
	return `${length} ${key}=${value}\n`;
};
const pax = (key: string, value: string, type = "x"): Raw => ({ name: "PaxHeader/x", type, data: record(key, value) });

const LONG = `${"deep/".repeat(60)}file.js`;

describe("unpack, a package that a package manager packed", { timeout: 60_000 }, () => {
	const umlaut = String.fromCodePoint(0xc4);
	const documents = String.fromCodePoint(0x6587, 0x6863);
	const over100 = `${"over/a/hundred/".repeat(7)}file.js`;
	const over255 = `${"a-long-directory-name/".repeat(12)}file.js`;
	const inside = {
		"package.json": JSON.stringify({ name: "okfit-packed", version: "1.0.0", license: "MIT", bin: "./run.js" }),
		"index.js": "export default 1;\n",
		"run.js": "#!/usr/bin/env node\n",
		"empty.txt": "",
		[umlaut]: "first",
		[documents]: "documents",
		[over100]: "over 100",
		[over255]: "over 255",
	};

	/** Every file under `dir`, by its path from there. */
	const onDisk = async (dir: string): Promise<Record<string, string>> => {
		const found: Record<string, string> = {};
		for (const name of await readdir(dir, { recursive: true })) {
			if ((await stat(join(dir, name))).isFile()) found[name] = await readFile(join(dir, name), "utf8");
		}
		return found;
	};

	for (const [manager, args] of [
		["npm", ["pack"]],
		["pnpm", ["pack"]],
		["yarn", ["pack", "--out", "okfit-packed.tgz"]],
		["bun", ["pm", "pack"]],
	] as const) {
		it.live(`${manager}: the same files as \`tar\` gives`, (context) =>
			withDir("okfit-packed-", (dir) =>
				Effect.gen(function* () {
					const tar = yield* Effect.promise(async () => {
						const from = join(dir, "from");
						for (const [file, text] of Object.entries(inside)) {
							await mkdir(dirname(join(from, file)), { recursive: true });
							await writeFile(join(from, file), text);
						}
						await chmod(join(from, "run.js"), 0o755);
						const env = {
							PATH: process.env.PATH ?? "",
							HOME: join(dir, "home"),
							npm_config_offline: "true",
							npm_config_update_notifier: "false",
							COREPACK_ENABLE_NETWORK: "0",
							YARN_ENABLE_NETWORK: "0",
						};
						await mkdir(env.HOME, { recursive: true });
						// yarn packs only what is a project of its own.
						if (manager === "yarn") await writeFile(join(from, "yarn.lock"), "");
						const packed = await run(manager, [...args], { cwd: from, env }).then(
							() => true,
							() => false,
						);
						const archive = (await readdir(from)).find((name) => name.endsWith(".tgz"));
						if (!packed || archive === undefined) return undefined;
						await mkdir(join(dir, "to"));
						await run("tar", ["-xzf", join(from, archive), "-C", join(dir, "to")]);
						return gunzipSync(await readFile(join(from, archive)));
					});
					// npm and pnpm are what this repository is run with; the other two need not be here.
					if (tar === undefined) {
						assert.isFalse(manager === "npm" || manager === "pnpm", `${manager} could not pack`);
						return context.skip(`${manager} cannot pack here`);
					}
					const files = yield* filesOf(tar);
					// The `tar` of macOS writes a name in another Unicode form than the archive has it in.
					const composed = (of: Record<string, string>) =>
						Object.fromEntries(Object.entries(of).map(([name, text]) => [name.normalize("NFC"), text]));
					const unpacked = yield* Effect.promise(() => onDisk(join(dir, "to/package")));
					assert.deepStrictEqual(composed(files), composed(unpacked));
					for (const [name, text] of Object.entries(inside)) {
						if (name !== "package.json") assert.strictEqual(files[name], text, name);
					}
				}),
			),
		);
	}
});

describe("unpack, the forms a header has", () => {
	it.effect("reads what tar writes for a long name, a size or an old header", () =>
		Effect.gen(function* () {
			const base256 = Buffer.alloc(12);
			base256[0] = 0x80;
			base256[11] = 2;
			for (const [label, entries, expected] of [
				["old", [{ name: "package/a", data: "hi", ustar: false }], { a: "hi" }],
				["old directory", [{ name: "package/d/", type: "\0", ustar: false }, { name: "package/d/a" }], { "d/a": "" }],
				["NUL type", [{ name: "package/a", type: "\0", data: "hi" }], { a: "hi" }],
				["prefix", [{ name: "b/c.js", prefix: "package/a", data: "hi" }], { "a/b/c.js": "hi" }],
				["pax path", [pax("path", `package/${LONG}`), { name: "package/x", data: "hi" }], { [LONG]: "hi" }],
				["pax size", [pax("size", "2"), { name: "package/a", data: "hi", size: "0" }], { a: "hi" }],
				["pax, more", [pax("comment", "c", "g"), pax("SCHILY.fflags", "x"), { name: "package/a" }], { a: "" }],
				[
					"GNU name",
					[
						{ name: "././@LongLink", type: "L", data: `package/${LONG}\0` },
						{ name: "package/x", data: "hi" },
					],
					{ [LONG]: "hi" },
				],
				["base-256", [{ name: "package/a", data: "hi", size: base256 }], { a: "hi" }],
				["./", [{ name: "./package/", type: "5" }, { name: "./package/a" }], { a: "" }],
				["directories alone", [{ name: "package/a" }, { name: "package/e/", type: "5" }], { a: "" }],
			] as ReadonlyArray<[string, ReadonlyArray<Raw>, Record<string, string>]>) {
				assert.deepStrictEqual(yield* filesOf(tarOf(...entries)), expected, label);
			}
		}),
	);

	it.effect("leaves out a file named as okfit's own record, in any case", () =>
		Effect.gen(function* () {
			const tar = tarOf(
				{ name: "package/a" },
				{ name: "package/.okfit-plugin.json" },
				{ name: "package/.OKFIT-Plugin.json" },
				{ name: "package/sub/.okfit-plugin.json" },
			);
			const twice = yield* refusalOf(tar);
			assert.include(twice, "one name twice");
			const files = yield* filesOf(tarOf({ name: "package/a" }, { name: "package/.OKFIT-Plugin.json" }));
			assert.deepStrictEqual(Object.keys(files), ["a"]);
			// As a directory it would stand where the record goes.
			assert.deepStrictEqual(yield* filesOf(tarOf({ name: "package/.okfit-plugin.JSON/a" }, { name: "package/b" })), {
				b: "",
			});
			assert.deepStrictEqual(Object.keys(yield* filesOf(tarOf({ name: "package/s/.okfit-plugin.json" }))), [
				"s/.okfit-plugin.json",
			]);
		}),
	);
});

describe("unpack refuses", () => {
	it.effect("every entry that is no file and no directory", () =>
		Effect.gen(function* () {
			for (const type of ["1", "2", "3", "4", "6", "V", "M", "D", "A", "Z"]) {
				const tar = tarOf({ name: "package/a" }, { name: "package/b", type, link: "package/a" });
				assert.include(yield* refusalOf(tar), "a link or a special file", type);
			}
			const linked = tarOf(pax("linkpath", "/etc/passwd"), { name: "package/b", type: "2" });
			assert.include(yield* refusalOf(linked), "a link or a special file");
			for (const tar of [
				tarOf({ name: "package/a", type: "S" }),
				tarOf(pax("GNU.sparse.major", "1"), { name: "package/a" }),
				tarOf(pax("GNU.sparse.major", "1", "g"), { name: "package/a" }),
			]) {
				assert.include(yield* refusalOf(tar), "a sparse file");
			}
		}),
	);

	it.effect("what is not under `package/`", () =>
		Effect.gen(function* () {
			for (const name of ["recipes/a", "a", "/package/a", "Package/a", "packages/a", "../package/a", "", "./a"]) {
				assert.include(yield* refusalOf(tarOf({ name })), "a directory `package/`", name);
			}
			assert.include(yield* refusalOf(tarOf({ name: "package" })), "a directory `package/`");
			assert.include(yield* refusalOf(END), "a directory `package/`", "no entry");
			assert.include(yield* refusalOf(new Uint8Array(0)), "a directory `package/`", "nothing at all");
			const global = tarOf(pax("path", "package/a", "g"), { name: "elsewhere/a" });
			assert.include(yield* refusalOf(global), "a directory `package/`", "a global path names no file");
		}),
	);

	it.effect("a name that is not plain", () =>
		Effect.gen(function* () {
			const names = [
				"package/../a",
				"package/a/../../b",
				"package/./a",
				"package//a",
				"package/a/",
				"package/a\\b",
				"package/..\\a",
				"package/C:/a",
				"package/a:stream",
				...[0x01, 0x0a, 0x1b, 0x7f, 0x85, 0x9b].map((code) => `package/a${String.fromCodePoint(code)}b`),
			];
			for (const name of names) {
				for (const entries of [[{ name }], [pax("path", name), { name: "package/x" }]]) {
					assert.include(yield* refusalOf(tarOf(...entries)), "a name okfit does not unpack", JSON.stringify(name));
				}
			}
			const bytes = Buffer.concat([Buffer.from("package/"), Buffer.from([0xff, 0xfe])]);
			assert.include(yield* refusalOf(tarOf({ name: bytes })), "a name okfit does not unpack", "no UTF-8");
			const long = tarOf(pax("path", `package/${"a/".repeat(600)}b`), { name: "package/x" });
			assert.include(yield* refusalOf(long), "a name okfit does not unpack", "too long");
			// A disk takes 255 bytes for one part of a path.
			const part = (length: number) => tarOf(pax("path", `package/d/${"a".repeat(length)}`), { name: "package/x" });
			assert.include(yield* refusalOf(part(256)), "a name okfit does not unpack", "a part too long");
			assert.deepStrictEqual(Object.keys(yield* filesOf(part(255))), [`d/${"a".repeat(255)}`]);
			// A NUL ends a name in a header and is refused in a pax record, so none is ever in a name.
			const nul = tarOf(pax("path", `package/a${String.fromCodePoint(0)}b`), { name: "package/x" });
			assert.include(yield* refusalOf(nul), "damaged");
		}),
	);

	it.effect("two names that are one on some disk, and a file that is a directory too", () =>
		Effect.gen(function* () {
			const composed = String.fromCodePoint(0xe9);
			const apart = `e${String.fromCodePoint(0x301)}`;
			const sharp = String.fromCodePoint(0x1e9e);
			const theta = String.fromCodePoint(0x3f4);
			for (const [first, second] of [
				["package/a", "package/a"],
				["package/a", "package/A"],
				["package/Lib/a", "package/lib/b"],
				[`package/${composed}`, `package/${apart}`],
				[`package/${composed.toUpperCase()}`, `package/${apart}`],
				["package/a", "package/a/b"],
				["package/a/b", "package/a"],
				["package/a", "package/A/b"],
				// Letters that upper case alone does not bring together, and APFS does.
				[`package/${sharp}`, `package/${sharp.toLowerCase()}`],
				[`package/${sharp}`, "package/ss"],
				[`package/${theta}`, `package/${theta.toLowerCase()}`],
			] as const) {
				assert.include(yield* refusalOf(tarOf({ name: first }, { name: second })), "one name twice", second);
			}
			const twice = tarOf(
				{ name: "package/d/", type: "5" },
				{ name: "package/d/", type: "5" },
				{ name: "package/d/a" },
			);
			assert.deepStrictEqual(yield* filesOf(twice), { "d/a": "" }, "a directory may be named again");
		}),
	);

	it.effect("what is cut short or is no tar", () =>
		Effect.gen(function* () {
			const whole = tarOf({ name: "package/a", data: "x".repeat(700) }, { name: "package/b", data: "y" });
			for (const end of [100, 512, 600, 1300, 1536 + 100, 1536 + 512]) {
				assert.include(yield* refusalOf(whole.subarray(0, end)), "damaged", String(end));
			}
			for (const tar of [
				Buffer.alloc(4096, "a"),
				Buffer.concat([Buffer.alloc(512, 0x1f), whole]),
				tarOf({ name: "package/a", checksum: 1 }),
				tarOf({ name: "package/a", size: "99999999999\0" }),
				tarOf({ name: "package/a", size: Buffer.alloc(12, 0xff) }),
				tarOf({ name: "PaxHeader", type: "x", data: "99 path=package/a\n" }, { name: "package/a" }),
				tarOf({ name: "package/a" }, pax("path", "package/b")),
			]) {
				assert.include(yield* refusalOf(tar), "damaged");
			}
		}),
	);

	it.effect("too many files, or too much in them, from what the headers say and before it is read", () =>
		Effect.gen(function* () {
			const many = (type: string, end = "") =>
				tarOf(...Array.from({ length: 11 }, (_, at) => ({ name: `package/${at}${end}`, type })));
			for (const tar of [many("0"), many("5", "/"), tarOf({ name: `package/${"d/".repeat(20)}a` })]) {
				assert.include(yield* refusalOf(tar, { ...LIMITS, entries: 10 }), "too many files");
			}
			assert.lengthOf(Object.keys(yield* filesOf(many("0"), { ...LIMITS, entries: 11 })), 11);
			const two = tarOf({ name: "package/a", data: "x".repeat(60) }, { name: "package/b", data: "x".repeat(60) });
			assert.strictEqual(yield* refusalOf(two, { ...LIMITS, files: 119 }), "the package is larger than 119 bytes");
			yield* filesOf(two, { ...LIMITS, files: 120 });
			const said = entry({ name: "package/a", size: "77777777777\0" });
			assert.include(yield* refusalOf(said), "larger than", "its data is not there, and is not waited for");
		}),
	);

	it.effect("headers without end, and stops at the first entry they are too many for", () =>
		Effect.gen(function* () {
			const keys = (at: number) =>
				Array.from({ length: 60_000 }, (_, key) => record(`k${(at * 60_000 + key).toString(36)}`, "1")).join("");
			const globals = Array.from({ length: 10 }, (_, at) => ({ name: "g", type: "g", data: keys(at) }));
			const files = Array.from({ length: 150 }, (_, at) => ({ name: `package/${at}` }));
			const spread = (count: number) =>
				files.slice(0, count).flatMap((file, at) => [{ name: "g", type: "g" }, pax(`g${at}`, "1", "g"), file]);
			// The decoder copies every record in force for each entry it reaches, so what a refusal costs is how far it reads. That is
			// counted in bytes: a clock says as much about the machine as about the archive.
			const readBefore = (tar: Buffer) =>
				Effect.gen(function* () {
					let bytes = 0;
					const chunks = Array.from({ length: Math.ceil(tar.length / 512) }, (_, at) =>
						tar.subarray(at * 512, (at + 1) * 512),
					);
					const counted = Stream.fromIterable(chunks, { chunkSize: 1 }).pipe(
						Stream.tap((chunk) =>
							Effect.sync(() => {
								bytes += chunk.length;
							}),
						),
					);
					const result = yield* Effect.result(unpack(counted, LIMITS));
					assert.include(Result.isFailure(result) ? result.failure.message : "taken", "headers");
					return bytes;
				});
			const slack = 16 * 512;
			const first = tarOf(...globals, files[0]!).length - END.length;
			assert.isAtMost(yield* readBefore(tarOf(...globals, ...files)), first + slack, "all in front of the first entry");
			const over = tarOf(...spread(65)).length - END.length;
			assert.isAtMost(yield* readBefore(tarOf(...spread(150))), over + slack, "one more in front of each entry");
			// control: the limit is on what is in force, so 64 are taken
			assert.lengthOf(Object.keys(yield* filesOf(tarOf(...spread(64)))), 64);
		}),
	);
});

describe("unpack, a valid archive with some bytes changed", () => {
	/** A small generator with a seed, so that a failure is made again by its seed. */
	const randomOf = (seed: number) => () => {
		seed = (seed + 0x6d2b79f5) | 0;
		let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
		return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
	};
	const valid = tarOf(
		{ name: "package/package.json", data: "{}" },
		pax("path", `package/${LONG}`),
		{ name: "package/x", data: "hi".repeat(400) },
		{ name: "././@LongLink", type: "L", data: `package/other/${LONG}\0` },
		{ name: "package/y", data: "y" },
		{ name: "package/d/", type: "5" },
	);
	/** Gives a changed header the checksum it then needs, so that the change is seen and not only the checksum. */
	const mend = (tar: Buffer, block: number) => {
		tar.write(" ".repeat(8), block + 148);
		const sum = tar.subarray(block, block + 512).reduce((total, byte) => total + byte, 0);
		tar.write(`${sum.toString(8).padStart(6, "0")}\0 `, block + 148);
	};

	it.effect("is read within the limits or refused in words, and never throws", () =>
		Effect.gen(function* () {
			const limits = { files: 2000, entries: 150 };
			assert.lengthOf(Object.keys(yield* filesOf(valid, limits)), 3, "control: unchanged, it is taken");
			const seen = { taken: 0, refused: 0 };
			for (let seed = 1; seed <= 3000; seed += 1) {
				const random = randomOf(seed);
				const tar = Buffer.from(valid);
				for (let changes = 1 + Math.floor(random() * 4); changes > 0; changes -= 1) {
					const at = Math.floor(random() * tar.length);
					tar[at] = Math.floor(random() * 256);
					if (random() < 0.8) mend(tar, at - (at % 512));
				}
				const cut = random() < 0.2 ? tar.subarray(0, Math.floor(random() * tar.length)) : tar;
				const exit = yield* Effect.exit(read(cut, limits, 1 + Math.floor(random() * 3000)));
				if (exit._tag === "Failure") return assert.fail(`seed ${seed}: ${String(exit.cause)}`);
				const result = exit.value;
				if (Result.isFailure(result)) {
					seen.refused += 1;
					assert.strictEqual(result.failure._tag, "LoadStop", `seed ${seed}`);
					continue;
				}
				seen.taken += 1;
				assert.isAtMost(result.success.length, limits.entries, `seed ${seed}`);
				let total = 0;
				for (const [name, bytes] of result.success) {
					total += bytes.length;
					assert.isFalse(
						name.split("/").some((part) => ["", ".", ".."].includes(part)) || /[\\:\p{Cc}]/u.test(name),
						`seed ${seed}: ${JSON.stringify(name)}`,
					);
				}
				assert.isAtMost(total, limits.files, `seed ${seed}`);
			}
			// Control: both ways out are taken, often.
			assert.isAbove(seen.taken, 100);
			assert.isAbove(seen.refused, 100);
		}),
	);
});
