import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import type { ConfigReader } from "../../src/config/set.js";
import { readConfigFile, resolveBundleSet, resolveBundleSetWith } from "../../src/config/set.js";
import { ConfigMalformedError } from "../../src/errors.js";
import { withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { sharedResolver, withResolver } from "../utils/profiles.js";
import { entryNamed, gitAnswering, resolvedAt, writeTree } from "../utils/set.js";

const OWN = '[bundle]\npath = "."\n';
const BROKEN = "this = is = not toml\n";
const CONSUMER = '[checkouts.shared]\nrepo = "savvy-web/okf-sandbox"\npath = "bundles/shared"\n';
const platform = Layer.merge(TestPlatform, gitAnswering(undefined));

const TREE = {
	"okfit.toml": CONSUMER,
	"bundles/shared/okfit.toml": '[bundle_set]\ndiscover = ["*/okfit.toml"]\n',
	"bundles/shared/patterns/okfit.toml": OWN,
	"bundles/shared/kit/okfit.toml": OWN,
};

describe("resolveBundleSetWith", () => {
	it.effect("the reader sees every config file of the set", () =>
		withDir("okfit-set-reader-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, TREE);
				const resolved = yield* resolvedAt(dir);
				const seen: Array<string> = [];
				const recording: ConfigReader = (file) => {
					seen.push(file);
					return readConfigFile(file);
				};
				const resolver = yield* sharedResolver;
				const through = yield* resolveBundleSetWith(resolved, recording).pipe(
					withResolver(resolver),
					Effect.provide(platform),
				);
				const direct = yield* resolveBundleSet(resolved).pipe(withResolver(resolver), Effect.provide(platform));
				assert.deepStrictEqual(through, direct);
				assert.deepStrictEqual(
					[...seen].sort(),
					[
						join(dir, "bundles/shared/kit/okfit.toml"),
						join(dir, "bundles/shared/okfit.toml"),
						join(dir, "bundles/shared/patterns/okfit.toml"),
					].sort(),
				);
			}),
		),
	);

	it.effect("a reader's value replaces the file", () =>
		withDir("okfit-set-reader-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...TREE, "bundles/shared/kit/okfit.toml": BROKEN });
				const resolved = yield* resolvedAt(dir);
				const kitFile = join(dir, "bundles/shared/kit/okfit.toml");
				const control = yield* resolveBundleSet(resolved).pipe(Effect.provide(platform));
				assert.strictEqual(entryNamed(control, "kit").state, "invalid");

				const replacing: ConfigReader = (file) =>
					file === kitFile
						? Effect.succeed({ ok: true, config: { extensions: {}, bundle: { path: ".", profile: "none" } } })
						: readConfigFile(file);
				const set = yield* resolveBundleSetWith(resolved, replacing).pipe(Effect.provide(platform));
				const kit = entryNamed(set, "kit");
				assert.strictEqual(kit.state, "present");
				assert.strictEqual(kit.profileName, "none");
				assert.isTrue(Option.isNone(kit.profile));
			}),
		),
	);
});

describe("readConfigFile", () => {
	it.effect("a failed read carries its cause", () =>
		withDir("okfit-set-reader-", (dir) =>
			Effect.gen(function* () {
				const file = join(dir, "okfit.toml");
				yield* writeTree(dir, { "okfit.toml": BROKEN });
				const read = yield* readConfigFile(file).pipe(Effect.provide(TestPlatform));
				assert.isFalse(read.ok);
				if (read.ok) return;
				assert.strictEqual((read.cause as { readonly _tag?: string } | null)?._tag, "ConfigCodecError");
				assert.strictEqual(read.message, new ConfigMalformedError({ path: file, cause: read.cause }).message);
				assert.isTrue(read.message.startsWith(`malformed config ${file}: `));
			}),
		),
	);
});
