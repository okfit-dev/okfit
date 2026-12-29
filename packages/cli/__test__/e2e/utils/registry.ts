// A copy of packages/engine/__test__/utils/registry.ts (test helpers never cross packages): keep the two in step.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { Effect } from "effect";

/** One published version, as {@link makeRegistry} serves it. */
export interface Published {
	readonly name: string;
	readonly version?: string;
	/** `index.js` when it is a text. */
	readonly files: string | Readonly<Record<string, string>>;
	/** More of its `package.json`, or other values for its keys; a key that is `undefined` is left out. */
	readonly manifest?: Readonly<Record<string, unknown>>;
	/** Links in the archive: the file, and what it points to. */
	readonly links?: Readonly<Record<string, string>>;
	/** The hash the registry gives in place of the right one; `null` for none. */
	readonly integrity?: string | null;
	/** Where the registry says the archive is, in place of itself. */
	readonly tarball?: string;
	/** The archive itself, in place of the one made from `files`. */
	readonly archive?: Buffer;
}

/** The archive `npm publish` would make: everything under `package/`. */
const archiveOf = async ({ name, version = "1.2.0", files, manifest, links = {} }: Published): Promise<Buffer> => {
	const dir = await mkdtemp(join(tmpdir(), "okfit-archive-"));
	const all = {
		"package.json": JSON.stringify({ name, version, type: "module", exports: "./index.js", ...manifest }),
		...(typeof files === "string" ? { "index.js": files } : files),
	};
	for (const [file, text] of Object.entries(all)) {
		await mkdir(dirname(join(dir, "package", file)), { recursive: true });
		await writeFile(join(dir, "package", file), text);
	}
	for (const [file, target] of Object.entries(links)) await symlink(target, join(dir, "package", file));
	await promisify(execFile)("tar", ["-czf", join(dir, "it.tgz"), "-C", dir, "package"], {
		env: { ...process.env, COPYFILE_DISABLE: "1" },
	});
	const bytes = await readFile(join(dir, "it.tgz"));
	await rm(dir, { recursive: true });
	return bytes;
};

/** The archives made so far: gzip and tar write the time, so one package must be one archive wherever it is served. */
const archives = new Map<string, Promise<Buffer>>();
const archiveFor = (published: Published): Promise<Buffer> => {
	const key = JSON.stringify({ ...published, integrity: undefined, tarball: undefined });
	const made = archives.get(key) ?? archiveOf(published);
	archives.set(key, made);
	return made;
};

/** What the registry says of one version; a `tarball` that is a path is on the registry itself. */
const versionJson = (
	{ name, version, tarball, hash }: { name: string; version: string; tarball: string; hash: string | null },
	url: string,
): string =>
	JSON.stringify({
		name,
		version,
		dist: {
			tarball: tarball.startsWith("/") ? `${url}${tarball}` : tarball,
			...(hash === null ? {} : { integrity: hash }),
		},
	});

/** One request a registry got. */
export interface Asked {
	readonly path: string;
	readonly authorization: string | undefined;
}

/**
 * An npm registry on this machine, for as long as the scope is open, which keeps every request it got. `answer` may take a
 * request before the packages do: it says `true` when it did.
 */
export const makeRegistry = (
	packages: ReadonlyArray<Published>,
	answer: (request: IncomingMessage, response: ServerResponse) => boolean = () => false,
) =>
	Effect.gen(function* () {
		const asked: Array<Asked> = [];
		const tarballs = new Map<string, Buffer>();
		const versions = new Map<string, { name: string; version: string; tarball: string; hash: string | null }>();
		for (const published of packages) {
			const { name, version = "1.2.0", integrity, tarball } = published;
			const bytes = published.archive ?? (yield* Effect.promise(() => archiveFor(published)));
			const hash =
				integrity === undefined ? `sha512-${createHash("sha512").update(bytes).digest("base64")}` : integrity;
			const archive = `/-/${name}-${version}.tgz`;
			tarballs.set(archive, bytes);
			versions.set(`/${name}/${version}`, { name, version, tarball: tarball ?? archive, hash });
		}
		const server = createServer((request, response) => {
			const path = decodeURIComponent(request.url ?? "");
			asked.push({ path, authorization: request.headers.authorization });
			if (answer(request, response)) return;
			const found = versions.get(path);
			const body = found === undefined ? tarballs.get(path) : versionJson(found, `http://${request.headers.host}`);
			response.writeHead(body === undefined ? 404 : 200, { connection: "close" });
			response.end(body ?? "{}");
		});
		yield* Effect.acquireRelease(
			Effect.promise(() => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))),
			() =>
				Effect.promise(
					() =>
						new Promise<void>((resolve) => {
							server.close(() => resolve());
							server.closeAllConnections();
						}),
				),
		);
		const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
		return { url: `http://${host}`, host, asked };
	});
