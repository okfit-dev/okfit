import { Runtime, Schema } from "effect";

/**
 * `okfit init` was given flags that cannot be combined: `--knowledge-repo` or `--add-bundle` with a flag that
 * describes where a bundle and its config go. A usage error (exit 64); the message names both flags.
 *
 * @internal
 */
export class InitUsageError extends Schema.TaggedError<InitUsageError>()("InitUsageError", {
	flag: Schema.String,
	other: Schema.String,
}) {
	override readonly [Runtime.errorExitCode] = 64;
	override get message(): string {
		return `${this.flag} cannot be combined with ${this.other}`;
	}
}

/**
 * `okfit init --add-bundle <name>` was run where it cannot add a bundle: the root config is missing, describes a
 * bundle of its own, discovers no `<name>/okfit.toml`, or `<name>` exists and is not a directory. A usage error
 * (exit 64); nothing was written.
 *
 * @internal
 */
export class InitAddBundleError extends Schema.TaggedError<InitAddBundleError>()("InitAddBundleError", {
	name: Schema.String,
	reason: Schema.String,
}) {
	override readonly [Runtime.errorExitCode] = 64;
	override get message(): string {
		return `cannot add bundle "${this.name}": ${this.reason}`;
	}
}

/**
 * `okfit init` was run, without `--root` or `--config`, inside a checkout that another project mounts read-only and that
 * has no config yet: the files would land in another repository, and a config there makes the checkout a project of its
 * own, which that project's `access` no longer protects from agents. A refused request (exit 64); nothing was written.
 *
 * @internal
 */
export class InitReadOnlyCheckoutError extends Schema.TaggedError<InitReadOnlyCheckoutError>()(
	"InitReadOnlyCheckoutError",
	{
		checkout: Schema.String,
		/** The config file that decides the checkout's access (absolute). */
		config: Schema.String,
	},
) {
	override readonly [Runtime.errorExitCode] = 64;
	override get message(): string {
		return `this directory is inside checkout "${this.checkout}", which ${this.config} mounts read-only. Run okfit init in a clone of that repository, set access = "read-write" for it there, or pass --root <dir> to initialise it here deliberately`;
	}
}

/**
 * `okfit init` was run, without `--root`, in a directory below an existing project's config: the working directory is
 * already configured by `config`, which the new project's own config would shadow for every command run there. A
 * refused request (exit 64); nothing was written. `--root <dir>` (or `--config`) says the nesting is deliberate.
 *
 * @internal
 */
export class InitNestedError extends Schema.TaggedError<InitNestedError>()("InitNestedError", {
	/** The existing project config the working directory sits under (absolute). */
	config: Schema.String,
	/** The directory `config` anchors: the existing project's root (absolute). */
	projectRoot: Schema.String,
	/** The directory `init` was asked to initialise (absolute). */
	directory: Schema.String,
	/** `config` describes no bundle of its own and sets a `bundle_set`: a knowledge repository, which `--add-bundle` extends. */
	knowledgeRepository: Schema.Boolean,
}) {
	override readonly [Runtime.errorExitCode] = 64;
	override get message(): string {
		const shadow = `${this.directory} is inside an existing ${this.knowledgeRepository ? "knowledge repository" : "project"}: ${this.config} configures it, so a config written here would shadow that one.`;
		return this.knowledgeRepository
			? `${shadow} To add a bundle to it, run okfit init --add-bundle <name>; to create a separate nested project deliberately, pass --root <dir>`
			: `${shadow} Run okfit init from the project's root (${this.projectRoot}), or pass --root <dir> to create a separate nested project deliberately`;
	}
}
