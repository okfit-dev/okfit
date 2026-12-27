/**
 * `registerHover`: `textDocument/hover` over the session's last-loaded
 * snapshot (decision 4 of the phase 4 plan -- answered from
 * `session.bundle()`/`session.graph()` as last revalidated, never a trigger
 * or a wait). `now` is read once per request at the request boundary
 * (`DateTime.now`, decision 6) and passed into the pure renderer; nothing
 * downstream of this file reads a `Clock`.
 *
 * Three hover kinds (decision 6): an edge at the position (a body link or a
 * frontmatter path field) renders the target concept's title, type, status,
 * trust tier and staleness; the `type:` value renders that type's
 * description and guidance from the config vocabulary
 * (`OkfitConfig.types`); a top-level frontmatter key on its own line
 * (`^key:`, no leading whitespace) inside the frontmatter block, under a
 * known type, renders that field's description from
 * `OkfitConfig.types[type].fields[key]`. The field-key case is answered with
 * a line regex against the request's own line, not a second
 * `frontmatterPathRange`-style lookup: `DiagnosticRange.forFrontmatterPath`
 * locates a *value*'s span, and the key itself has no such helper, so a
 * one-line regex bounded by the frontmatter block's own range is cheaper
 * than teaching the core helper a key-locating mode for one caller. Anything
 * else answers `null`.
 *
 * @packageDocumentation
 */

import { LspUri } from "@effected/lsp";
import type { ConceptId, LinkGraph, LoadedBundle, LoadedConcept, OkfitConfig, TypeDeclaration } from "@okfit/core";
import { Derive, DiagnosticRange } from "@okfit/core";
import type { CitedSignal, ProfileProse } from "@okfit/engine";
import { isProfileProse, untrustedLine } from "@okfit/engine";
import type { ConceptSignal } from "@okfit/profiles";
import type { DateTime, FileSystem, Path } from "effect";
import { DateTime as DateTimeService, Effect, Option } from "effect";
import { bomAt, fromBufferPosition } from "../convert/bom.js";
import { escapeMarkdown } from "../convert/markdown.js";
import { URI_OPTIONS } from "../convert/platform.js";
import type { LspTransportShape } from "../protocol/LspTransport.js";
import type { Hover, HoverParams, MarkupContent } from "../protocol/types.js";
import type { OpenDocuments } from "../session/documents.js";
import type { SessionHandle, SessionRegistryShape } from "../session/registry.js";
import { referenceTargetAt } from "./crossBundle.js";
import { conceptAtPath, edgeAt, offsetOf } from "./locate.js";

/** A bare identifier key opening a line, no leading whitespace: `key: ...` (top-level frontmatter field). */
const TOP_LEVEL_KEY_RE = /^([A-Za-z_][\w.-]*):/;

const markdown = (value: string): MarkupContent => ({ kind: "markdown", value });

/** `current`, `none`, or `drifted (<reason>)`. */
const integrityLabel = (signal: ConceptSignal): string =>
	signal.integrity === "drifted" && signal.drift !== undefined ? `drifted (${signal.drift.reason})` : signal.integrity;

/** How many changed values a hover names. */
const CITED_SHOWN = 3;

/** The line about the code a concept cites, for a state there is something to say of. */
const citedLines = (cited: CitedSignal | undefined, text: (value: string) => string): ReadonlyArray<string> => {
	if (cited === undefined || cited.state === "none") return [];
	const shown = cited.changed.slice(0, CITED_SHOWN).map((value) => `\`${text(value.replaceAll("`", "'"))}\``);
	const more = cited.changed.length - shown.length;
	const named = shown.length === 0 ? "" : `: ${shown.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
	return [`- cited code: \`${cited.state}\`${named}`];
};

/**
 * What a hover interpolates from a bundle's files: as written for the project's own bundle, and for any other
 * repository's one plain line with every Markdown character escaped, so it cannot draw an image, a link or a heading.
 */
const textFor =
	(untrusted: boolean | undefined) =>
	(value: string): string =>
		untrusted === true ? escapeMarkdown(untrustedLine(value)) : value;

/** The target concept's title, type, status, trust tier and staleness, as a markdown bullet list. */
const renderTargetHover = (
	concept: LoadedConcept,
	now: DateTime.Utc,
	signal: ConceptSignal | undefined,
	bundle: string | undefined,
	untrusted: boolean | undefined,
	cited: CitedSignal | undefined,
): string => {
	const text = textFor(untrusted);
	const title = Derive.title(concept);
	const type = concept.frontmatter.type;
	const status = Derive.status(concept.frontmatter);
	const tier = Derive.trustTier(concept.frontmatter);
	const staleness = Derive.staleness(concept.frontmatter, now);
	return [
		...(bundle === undefined ? [] : [`bundle: ${text(bundle)}`, ""]),
		`**${text(title)}**`,
		"",
		`- type: \`${text(type)}\``,
		`- status: \`${text(status)}\``,
		`- trust tier: \`${tier}\``,
		...(signal === undefined ? [] : [`- integrity: \`${text(integrityLabel(signal))}\``]),
		...citedLines(cited, text),
		`- staleness: \`${staleness}\``,
	].join("\n");
};

/**
 * A declared type's description and guidance from `config.types[typeName]`; `undefined` when it carries neither. Each
 * string is judged by where it came from: a profile's (`profileProse`) is another author's text even in the project's own
 * bundle.
 */
const renderTypeHover = (
	typeName: string,
	declaration: typeof TypeDeclaration.Type,
	untrusted: boolean | undefined,
	profileProse: ProfileProse | undefined,
): string | undefined => {
	const text = textFor(untrusted);
	const lines: Array<string> = [`**${text(typeName)}**`];
	const prose = (key: "description" | "guidance", value: string): string =>
		textFor(untrusted === true || (profileProse !== undefined && isProfileProse(profileProse, "types", typeName, key)))(
			value,
		);
	if (declaration.description !== undefined) lines.push("", prose("description", declaration.description));
	if (declaration.guidance !== undefined) lines.push("", prose("guidance", declaration.guidance));
	return lines.length === 1 ? undefined : lines.join("\n");
};

/** A declared extension field's own description from `config.types[typeName].fields[key]`. */
const renderFieldHover = (
	key: string,
	description: string,
	untrusted: boolean | undefined,
	fromProfile: boolean,
): string => {
	const text = textFor(untrusted);
	return `**${text(key)}**\n\n${textFor(untrusted === true || fromProfile)(description)}`;
};

/**
 * Pure markdown renderer for the three hover kinds, tested directly. Exactly
 * one of `target`, `type` or `field` is set by the caller per request;
 * calling with none set renders `undefined` (no hover).
 *
 * @internal
 */
export const renderHover = (input: {
	readonly target?: {
		readonly concept: LoadedConcept;
		readonly now: DateTime.Utc;
		/** The cached trust signal; the integrity line is omitted when absent. */
		readonly signal?: ConceptSignal;
		/** What the files the target cites say of its verification; no line when absent or `none`. */
		readonly cited?: CitedSignal;
		/** The name of the bundle the target is in; a first line `bundle: <name>` when set. */
		readonly bundle?: string;
		/** The text is another repository's: every interpolated value becomes one escaped plain line. */
		readonly untrusted?: boolean;
	};
	readonly type?: {
		readonly name: string;
		readonly declaration: typeof TypeDeclaration.Type;
		readonly untrusted?: boolean;
		/** The strings of the config a profile wrote: rendered as another author's text whatever `untrusted` says. */
		readonly profileProse?: ProfileProse;
	};
	readonly field?: {
		readonly key: string;
		readonly description: string;
		readonly untrusted?: boolean;
		/** The field's description is a profile's, in the project's own bundle: rendered as another author's text. */
		readonly profileProse?: ProfileProse;
		/** The name of the type the field belongs to, to look the description up in `profileProse`. */
		readonly type?: string;
	};
}): string | undefined => {
	if (input.target !== undefined) {
		return renderTargetHover(
			input.target.concept,
			input.target.now,
			input.target.signal,
			input.target.bundle,
			input.target.untrusted,
			input.target.cited,
		);
	}
	if (input.type !== undefined) {
		return renderTypeHover(input.type.name, input.type.declaration, input.type.untrusted, input.type.profileProse);
	}
	if (input.field !== undefined) {
		const { key, description, untrusted, profileProse, type } = input.field;
		const fromProfile =
			profileProse !== undefined &&
			type !== undefined &&
			isProfileProse(profileProse, "types", type, "fields", key, "description");
		return renderFieldHover(key, description, untrusted, fromProfile);
	}
	return undefined;
};

interface Snapshot {
	readonly handle: SessionHandle;
	readonly bundle: LoadedBundle;
	readonly graph: LinkGraph;
	readonly config: OkfitConfig;
	readonly profileProse: ProfileProse;
	readonly signals: ReadonlyMap<string, ConceptSignal> | undefined;
}

/** The frontmatter key at `position` on its own top-level line, when `position` sits over the key name inside the frontmatter block. */
const fieldKeyAt = (concept: LoadedConcept, position: HoverParams["position"]): string | undefined => {
	const index = concept.document.lineIndex;
	const block = DiagnosticRange.forFrontmatterPath(concept.document, []);
	if (block === undefined) return undefined;
	const offset = offsetOf(index, position);
	if (offset < block.offset || offset >= block.offset + block.length) return undefined;
	if (!Number.isInteger(position.line) || position.line < 0 || position.line >= index.lineCount) return undefined;
	const line = index.lineText(position.line);
	const match = TOP_LEVEL_KEY_RE.exec(line);
	if (match === null) return undefined;
	const key = match[1] ?? "";
	return position.character >= 0 && position.character <= key.length ? key : undefined;
};

/** Whether `position` falls inside the `type` field's own value span. */
const onTypeValue = (concept: LoadedConcept, position: HoverParams["position"]): boolean => {
	const range = DiagnosticRange.forFrontmatterPath(concept.document, ["type"]);
	if (range === undefined) return false;
	const offset = offsetOf(concept.document.lineIndex, position);
	return offset >= range.offset && offset < range.offset + range.length;
};

/** The owning session's last-loaded bundle, graph and config for `path`; `None` when there is no session or no revalidate has completed yet. */
const snapshotFor = (registry: SessionRegistryShape, path: string): Effect.Effect<Option.Option<Snapshot>> =>
	Effect.gen(function* () {
		const owner = yield* registry.sessionAt(path);
		if (Option.isNone(owner)) return Option.none();
		const bundle = yield* owner.value.session.bundle();
		const graph = yield* owner.value.session.graph();
		if (Option.isNone(bundle) || Option.isNone(graph)) return Option.none();
		const signals = yield* owner.value.session.signals();
		return Option.some({
			handle: owner.value,
			bundle: bundle.value,
			graph: graph.value,
			config: owner.value.session.config(),
			profileProse: owner.value.session.profileProse(),
			signals: Option.getOrUndefined(signals),
		});
	});

/** `renderHover`'s markdown as a `Hover` response, or `null` when it renders nothing. */
const toHover = (value: string | undefined): Hover | null =>
	value === undefined ? null : { contents: markdown(value) };

/**
 * Wires `textDocument/hover` onto `transport`, answering from `registry`'s
 * last-loaded snapshot. A missing session, an unloaded bundle or graph, a
 * non-`file:` URI, or a path outside every bundle root all answer `null` --
 * never a hang. See the file header for the three hover kinds. The request position is the editor's: one
 * character right on line 0 when the open buffer starts with a BOM (`documents`).
 *
 * @internal
 */
export const registerHover = (
	transport: LspTransportShape,
	registry: SessionRegistryShape,
	documents: OpenDocuments,
): Effect.Effect<void, never, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const platform = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
		yield* transport.onRequest<HoverParams, Hover | null>("textDocument/hover", (params) =>
			Effect.gen(function* () {
				const path = LspUri.toPath(params.textDocument.uri, URI_OPTIONS);
				if (Option.isNone(path)) return null;
				const snapshot = yield* snapshotFor(registry, path.value);
				if (Option.isNone(snapshot)) return null;
				const { handle, bundle, graph, config, profileProse, signals } = snapshot.value;
				const untrusted = !handle.own;
				const concept = conceptAtPath(bundle, path.value);
				if (Option.isNone(concept)) return null;

				// The request position is the editor's; the loaded source has no BOM.
				const position = fromBufferPosition(params.position, yield* bomAt(documents, path.value));
				const offset = offsetOf(concept.value.document.lineIndex, position);

				// A named reference into another bundle of the set, resolved against the last full revalidate's context.
				const crossed = yield* referenceTargetAt(registry, handle, bundle, config, concept.value.path, offset);
				if (Option.isSome(crossed)) {
					const target = crossed.value;
					if (target._tag === "file") return null;
					const now = yield* DateTimeService.now;
					const targetSignals = Option.isSome(target.live)
						? Option.getOrUndefined(yield* target.live.value.session.signals())
						: undefined;
					const signal = targetSignals?.get(target.concept.id);
					const cited = Option.isSome(target.live)
						? Option.getOrUndefined(yield* target.live.value.session.cited(target.concept.id))
						: undefined;
					return toHover(
						renderHover({
							target: {
								concept: target.concept,
								now,
								...(signal === undefined ? {} : { signal }),
								...(cited === undefined ? {} : { cited }),
								bundle: target.bundleName,
								untrusted: !target.own,
							},
						}),
					);
				}

				const edge = edgeAt(graph, concept.value.path, offset);
				if (Option.isSome(edge)) {
					const targetNode = graph.node(edge.value.to);
					if (Option.isNone(targetNode) || targetNode.value.kind !== "concept") return null;
					const targetConcept = bundle.concepts.get(targetNode.value.id as ConceptId);
					if (targetConcept === undefined) return null;
					const now = yield* DateTimeService.now;
					const signal = signals?.get(targetConcept.id);
					const cited = Option.getOrUndefined(yield* handle.session.cited(targetConcept.id));
					return toHover(
						renderHover({
							target: {
								concept: targetConcept,
								now,
								...(signal === undefined ? {} : { signal }),
								...(cited === undefined ? {} : { cited }),
								untrusted,
							},
						}),
					);
				}

				if (onTypeValue(concept.value, position)) {
					const typeName = concept.value.frontmatter.type;
					const declaration =
						config.types !== undefined && Object.hasOwn(config.types, typeName) ? config.types[typeName] : undefined;
					if (declaration === undefined) return null;
					return toHover(renderHover({ type: { name: typeName, declaration, untrusted, profileProse } }));
				}

				const key = fieldKeyAt(concept.value, position);
				if (key !== undefined) {
					const typeName = concept.value.frontmatter.type;
					const fields =
						config.types !== undefined && Object.hasOwn(config.types, typeName)
							? config.types[typeName]?.fields
							: undefined;
					const description = fields !== undefined && Object.hasOwn(fields, key) ? fields[key]?.description : undefined;
					if (description === undefined) return null;
					return toHover(renderHover({ field: { key, description, untrusted, profileProse, type: typeName } }));
				}

				return null;
			}).pipe(Effect.provideContext(platform)),
		);
	});
