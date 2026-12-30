import { Graph as EffectGraph, Equal, Option, Result, Schema } from "effect";
import { problemsOfIssue, thrownText } from "./internal/schemaProblems.js";
import { named, shown } from "./internal/unsafeText.js";
import { LOCAL_NAME_PATTERN } from "./Namespace.js";
import type { StyleDefinition, StyleRule } from "./StyleRule.js";
import { STYLE_CHECK_FIELDS, StyleGroup, StyleRuleChangeData, StyleRuleData } from "./StyleRule.js";

const NodeId = Schema.String.annotate({ description: "`<plugin>/<name>`, or the word itself for a word." });

/**
 * One node of the graph of styles: a style, a rule, a group of rules, or a word that a rule prefers or replaces. An empty
 * word stands for leaving a spelling out.
 *
 * @public
 */
export const StyleNode = Schema.Union([
	Schema.Struct({
		kind: Schema.Literal("style"),
		id: NodeId,
		description: Schema.optionalKey(Schema.String),
	}),
	Schema.Struct({ kind: Schema.Literal("rule"), id: NodeId, rule: StyleRuleData }),
	Schema.Struct({ kind: Schema.Literal("group"), id: NodeId, group: StyleGroup }),
	Schema.Struct({ kind: Schema.Literal("word"), id: NodeId }),
]);

/** The type of a {@link (StyleNode:variable)}. @public */
export type StyleNode = typeof StyleNode.Type;

/**
 * One edge of the graph of styles, from the node that names the other. A style `extends` a style and `includes` or
 * `excludes` a rule; a rule is `in` a group, `related` to a rule, `contrasts` with a rule and `prefers` a word; a word is
 * `replaced-by` the word a rule prefers.
 *
 * @public
 */
export const StyleEdge = Schema.Union([
	Schema.Struct({ kind: Schema.Literal("extends") }),
	Schema.Struct({ kind: Schema.Literal("includes"), change: Schema.optionalKey(StyleRuleChangeData) }),
	Schema.Struct({ kind: Schema.Literal("excludes") }),
	Schema.Struct({ kind: Schema.Literal("in") }),
	Schema.Struct({ kind: Schema.Literal("related") }),
	Schema.Struct({ kind: Schema.Literal("contrasts") }),
	Schema.Struct({ kind: Schema.Literal("prefers") }),
	Schema.Struct({
		kind: Schema.Literal("replaced-by"),
		mode: Schema.Literals(["report", "advise"]),
		rule: Schema.String,
	}),
]);

/** The type of a {@link (StyleEdge:variable)}. @public */
export type StyleEdge = typeof StyleEdge.Type;

/** The graph of styles: Effect's directed graph over the nodes and edges above. @public */
export type StyleGraph = EffectGraph.DirectedGraph<StyleNode, StyleEdge>;

/** A node as an author may write it: a rule may hold regular expressions and leave out its level. @public */
export type StyleNodeInput = typeof StyleNode.Encoded;

/** An edge as an author may write it: a change of a rule may hold regular expressions. @public */
export type StyleEdgeInput = typeof StyleEdge.Encoded;

/**
 * The graph a plugin's `style_graph` is given and returns, to which an author adds nodes and edges as they are written: a rule
 * may hold regular expressions.
 *
 * @public
 */
export type StyleGraphInput = EffectGraph.DirectedGraph<StyleNodeInput, StyleEdgeInput>;

/**
 * What okfit hands a plugin's `style_graph` beside the graph: its own `Graph` and `Option` modules, so the plugin needs no
 * copy of `effect`.
 *
 * @public
 */
export interface StyleGraphApi {
	readonly Graph: typeof EffectGraph;
	readonly Option: typeof Option;
}

/**
 * What one plugin brings to a style book. `PluginDefinition` has this shape. The three tables must be ones their schemas
 * accepted, as `Plugin.decode` leaves them; `style_graph` may do and return anything.
 *
 * `style_graph` gets the graph of the plugins before it and of its own fields, and returns a graph. okfit takes from that
 * the plugin's own nodes and the edges that start at them.
 *
 * @public
 */
export interface StyleSource {
	readonly name: string;
	/** Whether okfit ships the plugin: a bare name of a style is looked up in it. */
	readonly builtin?: boolean;
	readonly style_groups?: Readonly<Record<string, StyleGroup>>;
	readonly style_rules?: Readonly<Record<string, StyleRule>>;
	readonly styles?: Readonly<Record<string, StyleDefinition>>;
	readonly style_graph?: (okfit: StyleGraphApi, graph: StyleGraphInput) => StyleGraphInput;
}

/** One mistake in the styles of `plugin`. The message shows a name's hidden characters as markers. @public */
export interface StyleProblem {
	readonly plugin: string;
	readonly message: string;
}

/**
 * A rule as a style has it, with the style's changes. `related` and `contrasts` hold the links found from either end, or
 * the ones the style gives in their place.
 *
 * @public
 */
export type ResolvedStyleRule = StyleRuleData & {
	readonly id: string;
	readonly group?: string;
	readonly related: ReadonlyArray<string>;
	readonly contrasts: ReadonlyArray<string>;
};

/** A style with every rule it has, those of the styles it extends included, by id in code-point order. @public */
export interface ResolvedStyle {
	/** The style's id, `<plugin>/<style>`. */
	readonly name: string;
	readonly description: string | undefined;
	readonly rules: ReadonlyArray<ResolvedStyleRule>;
}

/** A rule as its plugin wrote it, with its neighbors and the styles that have it. @public */
export type StyleRuleEntry = ResolvedStyleRule & {
	/** The styles that have the rule, those that get it from the style they extend included. */
	readonly styles: ReadonlyArray<string>;
};

/** A group with the ids of its rules. @public */
export type StyleGroupEntry = StyleGroup & {
	readonly id: string;
	readonly rules: ReadonlyArray<string>;
};

/** One rule that knows a word: as the word it prefers, or as a spelling it replaces. @public */
export type StyleWordHit = {
	/** The rule's id. */
	readonly rule: string;
	/** The word or spelling as the rule writes it. */
	readonly text: string;
} & (
	| { readonly use: "preferred" }
	| {
			readonly use: "replaced";
			/** Whether okfit reports the spelling or only tells whoever looks it up. */
			readonly mode: "report" | "advise";
	  }
);

/**
 * The rules, groups and styles of every plugin of a bundle, related by one graph. Every id is `<plugin>/<name>`. Its texts
 * are the plugins' own: what prints one must clean it.
 *
 * @public
 */
export interface StyleBook {
	readonly graph: StyleGraph;
	/** Every mistake, in the order the plugins are declared. */
	readonly problems: ReadonlyArray<StyleProblem>;
	/** The plugins it was made of, in the order they are declared; none for a book with nothing in it. */
	readonly plugins: ReadonlyArray<{ readonly name: string; readonly builtin: boolean }>;
	/** The id of every style, sound or not, in code-point order. */
	readonly styles: ReadonlyArray<string>;
	/**
	 * What became of the style `id`: `broken` when it does not resolve, or when its plugin did not load or has a `style_graph`
	 * that gave nothing to use, so that it might have been there; `undefined` when there is no such style.
	 */
	readonly state: (id: string) => "sound" | "broken" | undefined;
	/** The style `id`; `undefined` when there is none, and when it reaches a rule, a group or a style with a problem. */
	readonly resolve: (id: string) => ResolvedStyle | undefined;
	readonly rule: (id: string) => StyleRuleEntry | undefined;
	readonly group: (id: string) => StyleGroupEntry | undefined;
	/** Each rule that prefers or replaces `text`, in any letter case, by the rule's id. */
	readonly words: (text: string) => ReadonlyArray<StyleWordHit>;
	/** A Mermaid flowchart of the graph. */
	readonly toMermaid: () => string;
	/** The graph as GraphViz DOT. */
	readonly toGraphViz: () => string;
}

/** A node a plugin owns; the word nodes follow from the rules. */
type OwnNode = Exclude<StyleNode, { readonly kind: "word" }>;
type NodeKind = StyleNode["kind"];
/** An edge a plugin declares; the two edges of a word follow from the rules. */
type OwnEdge = Exclude<StyleEdge, { readonly kind: "prefers" | "replaced-by" }>;

/** What each edge goes from and to, and how a message says that it does. */
const ENDS: Readonly<Record<OwnEdge["kind"], readonly [from: OwnNode["kind"], to: OwnNode["kind"], says: string]>> = {
	extends: ["style", "style", "extends the style"],
	includes: ["style", "rule", "names the rule"],
	excludes: ["style", "rule", "names the rule"],
	in: ["rule", "group", "is in the group"],
	related: ["rule", "rule", "is related to the rule"],
	contrasts: ["rule", "rule", "contrasts with the rule"],
};

/** The edges their first end cannot do without. */
const NEEDS: ReadonlySet<OwnEdge["kind"]> = new Set(["extends", "includes", "in"]);

/** An edge by the ids of its two ends, whose kinds its own kind gives: it may name what is not there. */
interface Link {
	readonly from: string;
	readonly to: string;
	readonly edge: OwnEdge;
}

/** What one plugin brings, once read. */
interface Part {
	readonly name: string;
	/** By {@link keyOf}. */
	readonly nodes: ReadonlyMap<string, OwnNode>;
	readonly links: ReadonlyArray<Link>;
}

/** A rule, a group and a style may have one name, so a node's key has its kind. */
const keyOf = (kind: NodeKind, id: string): string => `${kind} ${id}`;
const startOf = ({ from, edge }: Link): string => keyOf(ENDS[edge.kind][0], from);
const endOf = ({ to, edge }: Link): string => keyOf(ENDS[edge.kind][1], to);

/** The order of two texts by code unit, the same in every locale. @internal */
export const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const sorted = (ids: Iterable<string>): ReadonlyArray<string> => [...new Set(ids)].sort(byCodeUnit);

/** Adds `value` to the list `map` has under `key`. */
const append = <A>(map: Map<string, Array<A>>, key: string, value: A): void => {
	const list = map.get(key);
	if (list === undefined) map.set(key, [value]);
	else list.push(value);
};

/** How many names a message lists before it counts the rest. */
const LISTED = 5;

/** `"a"`, `"a" and "b"`, `"a", "b" and "c"`; of many, the first few and how many more there are. */
const listed = (ids: Iterable<string>): string => {
	const names = sorted(ids);
	const all = names.slice(0, LISTED).map((id) => shown(id));
	if (names.length > LISTED) return `${all.join(", ")} and ${names.length - LISTED} more`;
	return all.length < 2 ? all.join("") : `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`;
};

const qualified = (plugin: string, name: string): string => (name.includes("/") ? name : `${plugin}/${name}`);
/** The name without the plugin's own in front, or `undefined` for the id of another plugin. */
const localName = (plugin: string, id: string): string | undefined =>
	id.startsWith(`${plugin}/`) ? id.slice(plugin.length + 1) : undefined;
/** The plugin an id names; the empty name, which no plugin has, for an id with no slash. */
const pluginOf = (id: string): string => id.slice(0, Math.max(0, id.indexOf("/")));

/**
 * Why `name` may not name a style, a rule or a group; `undefined` when it may.
 *
 * @internal
 */
export const styleNameProblem = (kind: "style" | "rule" | "group", name: string): string | undefined => {
	if (!LOCAL_NAME_PATTERN.test(name)) {
		return `${shown(name)} is no name for a ${kind}: a lower-case letter, then lower-case letters, digits or hyphens, up to 64 characters in all`;
	}
	return kind === "style" && name === "none" ? '"none" selects no style and may not name one' : undefined;
};

const STRICT = { onExcessProperty: "error", errors: "all" } as const;
const decodeNode = Schema.decodeUnknownResult(StyleNode, STRICT);
const decodeEdge = Schema.decodeUnknownResult(StyleEdge, STRICT);

/** Why a value was refused, in one line. */
const refusal = (error: Schema.SchemaError): string =>
	named(
		problemsOfIssue(error.issue)
			.map(({ path, message }) => (path.length === 0 ? message : `${path.join(".")}: ${message}`))
			.join("; "),
		1000,
	);

const kindOf = (value: unknown): unknown =>
	typeof value === "object" && value !== null ? (value as { readonly kind?: unknown }).kind : undefined;

/** The links, each once: two that say the same are one. */
const distinct = (
	links: Iterable<Link>,
): { readonly all: ReadonlyArray<Link>; readonly has: (link: Link) => boolean } => {
	const all: Array<Link> = [];
	const byEnds = new Map<string, Array<Link>>();
	const endsOf = (link: Link): string => JSON.stringify([link.edge.kind, link.from, link.to]);
	const has = (link: Link): boolean =>
		(byEnds.get(endsOf(link)) ?? []).some(({ edge }) => Equal.equals(edge, link.edge));
	for (const link of links) {
		if (has(link)) continue;
		all.push(link);
		append(byEnds, endsOf(link), link);
	}
	return { all, has };
};

/** What a plugin's fields say, as nodes and links. What cannot be read is told to `report` and left out. */
const partOfFields = (source: StyleSource, report: (message: string) => void): Part => {
	const { name: plugin } = source;
	const nodes = new Map<string, OwnNode>();
	const links: Array<Link> = [];
	/** Reads one node with the links of its fields, and keeps both or neither. */
	const read = (
		kind: OwnNode["kind"],
		name: string,
		fields: object,
		edges: ReadonlyArray<readonly [string, unknown]>,
	) => {
		const problem = styleNameProblem(kind, name);
		if (problem !== undefined) return report(problem);
		const id = `${plugin}/${name}`;
		const node = decodeNode({ kind, id, ...fields });
		if (Result.isFailure(node)) return report(`the ${kind} ${shown(id)} is not valid: ${refusal(node.failure)}`);
		const own: Array<Link> = [];
		for (const [to, value] of edges) {
			const edge = decodeEdge(value);
			if (Result.isFailure(edge)) {
				return report(`the ${kind} ${shown(id)} is not valid: ${named(to)}: ${refusal(edge.failure)}`);
			}
			own.push({ from: id, to: qualified(plugin, to), edge: edge.success as OwnEdge });
		}
		nodes.set(keyOf(kind, id), node.success as OwnNode);
		links.push(...own);
	};
	for (const [name, group] of Object.entries(source.style_groups ?? {})) read("group", name, { group }, []);
	for (const [name, { group, related = [], contrasts = [], ...rule }] of Object.entries(source.style_rules ?? {})) {
		read("rule", name, { rule }, [
			...(group === undefined ? [] : [[group, { kind: "in" }] as const]),
			...related.map((to) => [to, { kind: "related" }] as const),
			...contrasts.map((to) => [to, { kind: "contrasts" }] as const),
		]);
	}
	for (const [name, { extends: parent, rules = {}, ...style }] of Object.entries(source.styles ?? {})) {
		read("style", name, style, [
			...(parent === undefined ? [] : [[parent, { kind: "extends" }] as const]),
			...Object.entries(rules).map(([rule, answer]) => {
				if (typeof answer === "boolean") return [rule, { kind: answer ? "includes" : "excludes" }] as const;
				const { group, related, contrasts } = answer;
				const change = {
					...answer,
					...(group === undefined ? {} : { group: qualified(plugin, group) }),
					...(related === undefined ? {} : { related: related.map((id) => qualified(plugin, id)) }),
					...(contrasts === undefined ? {} : { contrasts: contrasts.map((id) => qualified(plugin, id)) }),
				};
				return [rule, { kind: "includes", change }] as const;
			}),
		]);
	}
	return { name: plugin, nodes, links: distinct(links).all };
};

interface Assembled {
	readonly graph: StyleGraph;
	/** The index of each node by {@link keyOf}. */
	readonly index: ReadonlyMap<string, EffectGraph.NodeIndex>;
}

/** The one graph of `parts`: their nodes, their links whose two ends are there, and the words of their rules. */
const assemble = (parts: ReadonlyArray<Part>): Assembled => {
	const index = new Map<string, EffectGraph.NodeIndex>();
	const graph = EffectGraph.directed<StyleNode, StyleEdge>((mutable) => {
		const add = (node: StyleNode): EffectGraph.NodeIndex => {
			const key = keyOf(node.kind, node.id);
			const found = index.get(key);
			if (found !== undefined) return found;
			const created = EffectGraph.addNode(mutable, node);
			index.set(key, created);
			return created;
		};
		for (const { nodes } of parts) for (const node of nodes.values()) add(node);
		for (const { links } of parts) {
			for (const link of links) {
				const from = index.get(startOf(link));
				const to = index.get(endOf(link));
				if (from !== undefined && to !== undefined) EffectGraph.addEdge(mutable, from, to, link.edge);
			}
		}
		for (const { nodes } of parts) {
			for (const node of nodes.values()) {
				if (node.kind !== "rule" || node.rule.check?.kind !== "word") continue;
				const { word, replaces } = node.rule.check;
				const preferred = add({ kind: "word", id: word });
				if (word !== "") EffectGraph.addEdge(mutable, add(node), preferred, { kind: "prefers" });
				for (const [spelling, mode] of Object.entries(replaces)) {
					const replaced = add({ kind: "word", id: spelling });
					EffectGraph.addEdge(mutable, replaced, preferred, { kind: "replaced-by", mode, rule: node.id });
				}
			}
		}
	});
	return { graph, index };
};

const API: StyleGraphApi = Object.freeze({ Graph: EffectGraph, Option });

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
	typeof value === "object" && value !== null && typeof (value as { readonly then?: unknown }).then === "function";

/** What the plugin's function returned, or why it is no graph to read: its type is only what the plugin says it is. */
const graphOf = (returned: StyleGraphInput | undefined): Result.Result<StyleGraphInput, string> => {
	if (isThenable(returned)) {
		// No one else waits for it, so a rejection would end the process.
		Promise.resolve(returned).then(undefined, () => undefined);
		return Result.fail("style_graph returned a promise; it must return the graph itself");
	}
	if (!EffectGraph.isGraph(returned)) {
		return Result.fail("style_graph returned no graph: return the graph it was given or what `Graph.mutate` gives");
	}
	return returned.type === "directed"
		? Result.succeed(returned)
		: Result.fail("style_graph returned an undirected graph; the graph of a style is directed");
};

/**
 * What the plugin's function makes of its `own` fields: its own nodes and the edges that start at them. The rest of the
 * returned graph must be as `before` has it, though a node of another plugin may be missing, and one of a plugin in `absent`
 * may stand there as the end of an edge. `undefined` when there is a problem, which `report` is told of.
 */
const partOfGraph = (
	style_graph: NonNullable<StyleSource["style_graph"]>,
	before: ReadonlyArray<Part>,
	own: Part,
	absent: ReadonlySet<string>,
	report: (message: string) => void,
): Part | undefined => {
	const { name: plugin } = own;
	let sound = true;
	const refuse = (message: string): void => {
		sound = false;
		report(message);
	};
	// The function gets a copy, so what it does to a value in place is seen as a change and touches nothing here.
	const given = assemble(structuredClone([...before, own]));
	const returned = graphOf(style_graph(API, given.graph));
	if (Result.isFailure(returned)) return void refuse(returned.failure);
	const snapshot = EffectGraph.toSnapshot(returned.success);

	const foreignNodes = new Map(before.flatMap(({ nodes }) => [...nodes]));
	const foreignLinks = distinct(before.flatMap(({ links }) => links));
	const ends = new Map<EffectGraph.NodeIndex, { readonly kind: NodeKind; readonly id: string }>();
	const nodes = new Map<string, OwnNode>();
	const limits = `what its own name is in front of ("${plugin}/...")`;
	for (const { index, data } of snapshot.nodes) {
		if (kindOf(data) === "word") {
			ends.set(index, { kind: "word", id: "" });
			continue;
		}
		const read = decodeNode(data);
		if (Result.isFailure(read)) {
			refuse(`style_graph gives a node that is not valid: ${refusal(read.failure)}`);
			continue;
		}
		const node = read.success as OwnNode;
		const { kind, id } = node;
		const key = keyOf(kind, id);
		ends.set(index, { kind, id });
		const local = localName(plugin, id);
		if (local === undefined) {
			if (absent.has(pluginOf(id))) continue;
			const original = foreignNodes.get(key);
			if (original === undefined) refuse(`style_graph adds the ${kind} ${shown(id)}, but a plugin adds only ${limits}`);
			else if (!Equal.equals(original, node)) {
				refuse(`style_graph changes the ${kind} ${shown(id)}, but a plugin changes only ${limits}`);
			}
			continue;
		}
		const problem = styleNameProblem(kind, local);
		if (problem !== undefined) refuse(problem);
		else if (nodes.has(key)) refuse(`style_graph gives the ${kind} ${shown(id)} twice`);
		else nodes.set(key, node);
	}

	const links: Array<Link> = [];
	for (const { source, target, data } of snapshot.edges) {
		const kind = kindOf(data);
		if (kind === "prefers" || kind === "replaced-by") continue;
		const from = ends.get(source);
		const to = ends.get(target);
		// An end that could not be read is a problem already.
		if (from === undefined || to === undefined) continue;
		const read = decodeEdge(data);
		if (Result.isFailure(read)) {
			refuse(`style_graph gives an edge that is not valid: ${refusal(read.failure)}`);
			continue;
		}
		const edge = read.success as OwnEdge;
		const [start, end] = ENDS[edge.kind];
		if (from.kind !== start || to.kind !== end) {
			refuse(
				`style_graph gives an "${edge.kind}" edge from a ${from.kind} to a ${to.kind}; it goes from a ${start} to a ${end}`,
			);
			continue;
		}
		const link: Link = { from: from.id, to: to.id, edge };
		if (localName(plugin, from.id) !== undefined) links.push(link);
		else if (!foreignLinks.has(link)) {
			refuse(
				`style_graph adds an "${edge.kind}" edge that starts at the ${start} ${shown(from.id)}, but a plugin adds only edges that start at its own`,
			);
		}
	}
	if (!sound) return undefined;
	// A link to what is not in the graph yet was not shown to the function, so it did not remove it either.
	const unseen = own.links.filter((link) => !given.index.has(endOf(link)) && nodes.has(startOf(link)));
	return { name: plugin, nodes, links: distinct([...links, ...unseen]).all };
};

/** The circles the arrows make, each as its members in order; one that points at itself is a circle too. */
const circles = (arrows: ReadonlyArray<readonly [from: string, to: string]>): ReadonlyArray<ReadonlyArray<string>> => {
	if (arrows.length === 0) return [];
	const looped = new Set(arrows.flatMap(([from, to]) => (from === to ? [from] : [])));
	const names: Array<string> = [];
	const graph = EffectGraph.directed<string, undefined>((mutable) => {
		const index = new Map<string, EffectGraph.NodeIndex>();
		const add = (name: string): EffectGraph.NodeIndex => {
			const found = index.get(name);
			if (found !== undefined) return found;
			const created = EffectGraph.addNode(mutable, name);
			index.set(name, created);
			names[created] = name;
			return created;
		};
		for (const [from, to] of arrows) EffectGraph.addEdge(mutable, add(from), add(to), undefined);
	});
	return EffectGraph.stronglyConnectedComponents(graph)
		.map((members) => sorted(members.map((at) => names[at] ?? "")))
		.filter(([first = "", ...rest]) => rest.length > 0 || looped.has(first))
		.sort(([a = ""], [b = ""]) => byCodeUnit(a, b));
};

/** What the reported words of one style say against each other. */
const contradictions = (rules: ReadonlyArray<ResolvedStyleRule>): ReadonlyArray<string> => {
	const preferredBy = new Map<string, Array<string>>();
	const reported: Array<{ readonly rule: string; readonly spelling: string; readonly word: string }> = [];
	for (const { id, check } of rules) {
		if (check?.kind !== "word") continue;
		const { word, replaces } = check;
		if (word !== "") append(preferredBy, word, id);
		for (const [spelling, mode] of Object.entries(replaces)) {
			if (mode === "report") reported.push({ rule: id, spelling, word });
		}
	}
	const circleOf = new Map<string, ReadonlyArray<string>>();
	const found = circles(reported.map(({ spelling, word }) => [spelling, word])).filter(({ length }) => length > 1);
	for (const circle of found) for (const word of circle) circleOf.set(word, circle);
	const inCircle = (one: { readonly spelling: string; readonly word: string }) => {
		const circle = circleOf.get(one.spelling);
		return circle !== undefined && circle === circleOf.get(one.word) ? circle : undefined;
	};
	return [
		...found.map((circle) => {
			const by = reported.filter((one) => inCircle(one) === circle).map(({ rule }) => rule);
			return `the words ${listed(circle)} replace each other in a circle (rules ${listed(by)})`;
		}),
		...reported.flatMap((one) => {
			const { rule, spelling, word } = one;
			if (spelling === word) return [`the rule ${shown(rule)} reports ${shown(spelling)}, the word it prefers`];
			const others = preferredBy.get(spelling) ?? [];
			return others.length === 0 || inCircle(one) !== undefined
				? []
				: [
						`the rule ${shown(rule)} reports ${shown(spelling)}, which the ${others.length === 1 ? "rule" : "rules"} ${listed(others)} ${others.length === 1 ? "prefers" : "prefer"}`,
					];
		}),
	];
};

/**
 * `rule` with what `change` names in place of its own, or why the change does not fit the rule's check. Of the neighbors the
 * change names, only those that are there.
 */
const changed = (
	rule: ResolvedStyleRule,
	{ check, related, contrasts, ...fields }: StyleRuleChangeData,
	isThere: (rule: string) => boolean,
): Result.Result<ResolvedStyleRule, string> => {
	const others = (ids: ReadonlyArray<string>) => sorted(ids).filter((other) => other !== rule.id && isThere(other));
	const next: ResolvedStyleRule = {
		...rule,
		...fields,
		...(related === undefined ? {} : { related: others(related) }),
		...(contrasts === undefined ? {} : { contrasts: others(contrasts) }),
	};
	if (check === undefined) return Result.succeed(next);
	const id = shown(rule.id);
	if (rule.check === undefined) return Result.fail(`changes the check of the rule ${id}, which has none`);
	const { kind } = rule.check;
	if (kind === "pattern" && check.patterns?.length === 0) {
		return Result.fail(`takes every pattern of the rule ${id}, and a "pattern" check needs one`);
	}
	const strays = Object.keys(check).filter((field) => !STYLE_CHECK_FIELDS[kind].includes(field));
	return strays.length > 0
		? Result.fail(`changes ${listed(strays)} of the rule ${id}, but a "${kind}" check has no such field`)
		: // The change has only fields of the rule's own kind of check, each judged by the schema of that field.
			Result.succeed({ ...next, check: { ...rule.check, ...check } as NonNullable<StyleRuleData["check"]> });
};

const nodeLabel = (node: StyleNode): string => (node.kind === "word" && node.id === "" ? "(omit)" : named(node.id));
const edgeLabel = (edge: StyleEdge): string =>
	edge.kind === "replaced-by" ? `${edge.kind} (${edge.mode})` : edge.kind;
const SHAPES: Readonly<Record<NodeKind, EffectGraph.MermaidNodeShape>> = {
	style: "stadium",
	rule: "rectangle",
	group: "hexagon",
	word: "rounded",
};

/** How `words` compares two texts: any letter case, any run of white space. */
const folded = (text: string): string => text.trim().replace(/\s+/gu, " ").toLowerCase();

/** What each of `rules` knows as a word, by the word {@link folded}: the hits of one by the rule's id. */
export const wordsOf = (
	rules: Iterable<Pick<ResolvedStyleRule, "id" | "check">>,
): ((text: string) => ReadonlyArray<StyleWordHit>) => {
	const byWord = new Map<string, Array<StyleWordHit>>();
	for (const { id: rule, check } of rules) {
		if (check?.kind !== "word") continue;
		if (check.word !== "") append(byWord, folded(check.word), { rule, text: check.word, use: "preferred" });
		for (const [text, mode] of Object.entries(check.replaces)) {
			append(byWord, folded(text), { rule, text, use: "replaced", mode });
		}
	}
	for (const hits of byWord.values()) hits.sort((a, b) => byCodeUnit(a.rule, b.rule));
	return (text) => byWord.get(folded(text)) ?? [];
};

/** `make`, called when it is first asked for and once. */
const once = <A>(make: () => A): (() => A) => {
	let made: { readonly value: A } | undefined;
	return () => {
		made ??= { value: make() };
		return made.value;
	};
};

/**
 * The book of `parts`. `unsure` are the plugins with a problem that is told already, whose nodes no style may have: those that
 * did not load, and those whose `style_graph` gave nothing to use.
 */
const bookOf = (
	parts: ReadonlyArray<Part>,
	unsure: ReadonlySet<string>,
	report: (plugin: string, message: string) => void,
): Omit<StyleBook, "problems" | "plugins"> => {
	const { graph, index } = assemble(parts);
	const nodeOf = <K extends NodeKind>(kind: K, id: string): Extract<StyleNode, { readonly kind: K }> | undefined => {
		const at = index.get(keyOf(kind, id));
		return at === undefined
			? undefined
			: (Option.getOrUndefined(EffectGraph.getNode(graph, at)) as Extract<StyleNode, { readonly kind: K }>);
	};
	/** The ids at the other end of the edges of one kind that touch a node, whichever end the node is. */
	const linked = (kind: "rule" | "group", id: string, edge: OwnEdge["kind"]): ReadonlyArray<string> => {
		const at = index.get(keyOf(kind, id));
		if (at === undefined) return [];
		return sorted(
			EffectGraph.incidentEdges(graph, at).flatMap((each) => {
				const found = Option.getOrUndefined(EffectGraph.getEdge(graph, each));
				if (found === undefined || found.data.kind !== edge) return [];
				const other = found.source === at ? found.target : found.source;
				// A rule that names itself has no neighbor in that.
				return other === at ? [] : Option.toArray(EffectGraph.getNode(graph, other)).map((node) => node.id);
			}),
		);
	};

	const broken = new Set<string>();
	const isBroken = (kind: OwnNode["kind"], id: string): boolean =>
		broken.has(keyOf(kind, id)) || unsure.has(pluginOf(id));

	// 1. Each link names something that is there, and what may have one link of a kind has no second. What a plugin that is not
	// sure would have is missed in silence, and only by what cannot do without it.
	const names = new Set(parts.map(({ name }) => name));
	const answers = new Map<string, Array<Link>>();
	const parents = new Map<string, string>();
	const extended: Array<readonly [string, string]> = [];
	for (const { name: plugin, nodes, links } of parts) {
		const outgoing = new Map<string, Array<Link>>();
		for (const link of links) {
			const { from, to, edge } = link;
			const [start, end, says] = ENDS[edge.kind];
			append(outgoing, startOf(link), link);
			const find = (kind: OwnNode["kind"], id: string, what: string, needed: boolean): void => {
				if (index.has(keyOf(kind, id))) return;
				const owner = pluginOf(id);
				const silent = unsure.has(owner);
				if (needed || !silent) broken.add(startOf(link));
				if (silent) return;
				const why = names.has(owner)
					? "which does not exist"
					: `but no plugin named ${shown(owner)} is declared in [plugins]`;
				report(plugin, `the ${start} ${shown(from)} ${what}, ${why}`);
			};
			find(end, to, `${says} ${shown(to)}`, NEEDS.has(edge.kind));
			if (edge.kind !== "includes" || edge.change === undefined) continue;
			const { group, related = [], contrasts = [] } = edge.change;
			const change = (field: string, kind: "rule" | "group", id: string): void =>
				find(kind, id, `changes the ${field} of the ${end} ${shown(to)} to ${shown(id)}`, kind === "group");
			if (group !== undefined) change("group", "group", group);
			for (const id of related) change("related rules", "rule", id);
			for (const id of contrasts) change("contrasts", "rule", id);
		}
		for (const [key, { kind, id }] of nodes) {
			const own = outgoing.get(key) ?? [];
			const targets = (edge: OwnEdge["kind"]) => own.flatMap((link) => (link.edge.kind === edge ? [link.to] : []));
			const refuse = (message: string): void => {
				broken.add(key);
				report(plugin, `the ${kind} ${shown(id)} ${message}`);
			};
			const groups = targets("in");
			if (groups.length > 1) refuse(`is in more than one group: ${listed(groups)}`);
			const styles = targets("extends");
			if (styles.length > 1) refuse(`extends more than one style: ${listed(styles)}`);
			else if (styles[0] !== undefined) {
				parents.set(id, styles[0]);
				extended.push([id, styles[0]]);
			}
			if (kind !== "style") continue;
			const rules = own.filter(({ edge }) => edge.kind === "includes" || edge.kind === "excludes");
			answers.set(id, rules);
			const seen = new Set<string>();
			const twice = new Set<string>();
			for (const { to } of rules) (seen.has(to) ? twice : seen).add(to);
			for (const rule of twice) refuse(`says two things about the rule ${shown(rule)}`);
		}
	}

	// 2. No style extends itself, by way of others or not. Of the plugins in a circle the last one closed it.
	for (const circle of circles(extended)) {
		for (const id of circle) broken.add(keyOf("style", id));
		const owner = parts.findLast(({ name }) => circle.some((id) => pluginOf(id) === name));
		const message =
			circle.length === 1
				? `the style ${listed(circle)} extends itself`
				: `the styles ${listed(circle)} extend each other in a circle`;
		report(owner?.name ?? "", message);
	}

	// 3. What each style comes to, a style after the one it extends.
	const plainRule = (id: string): ResolvedStyleRule | undefined => {
		const node = nodeOf("rule", id);
		if (node === undefined) return undefined;
		const [group] = linked("rule", id, "in");
		return {
			id,
			...node.rule,
			...(group === undefined ? {} : { group }),
			related: linked("rule", id, "related"),
			contrasts: linked("rule", id, "contrasts"),
		};
	};
	const resolved = new Map<string, ResolvedStyle | undefined>();
	const resolveOne = (id: string): ResolvedStyle | undefined => {
		const parent = parents.get(id);
		const base = parent === undefined ? undefined : resolved.get(parent);
		if (isBroken("style", id) || (parent !== undefined && base === undefined)) return undefined;
		const refuse = (message: string): void => {
			broken.add(keyOf("style", id));
			report(pluginOf(id), message);
		};
		const rules = new Map((base?.rules ?? []).map((rule) => [rule.id, rule]));
		for (const { to, edge } of answers.get(id) ?? []) {
			if (edge.kind === "excludes") rules.delete(to);
			const rule = rules.get(to) ?? plainRule(to);
			if (edge.kind !== "includes" || rule === undefined) continue;
			const next =
				edge.change === undefined
					? Result.succeed(rule)
					: changed(rule, edge.change, (other) => index.has(keyOf("rule", other)));
			if (Result.isSuccess(next)) rules.set(to, next.success);
			else refuse(`the style ${shown(id)} ${next.failure}`);
		}
		const all = [...rules.values()].sort((a, b) => byCodeUnit(a.id, b.id));
		if (all.some((rule) => isBroken("rule", rule.id) || (rule.group !== undefined && isBroken("group", rule.group)))) {
			return undefined;
		}
		for (const problem of contradictions(all)) refuse(`in the style ${shown(id)}, ${problem}`);
		return isBroken("style", id) ? undefined : { name: id, description: nodeOf("style", id)?.description, rules: all };
	};
	for (const { nodes } of parts) {
		for (const { kind, id } of nodes.values()) {
			if (kind !== "style") continue;
			const line = new Set<string>();
			for (
				let at: string | undefined = id;
				at !== undefined && index.has(keyOf("style", at)) && !resolved.has(at) && !line.has(at);
				at = parents.get(at)
			) {
				line.add(at);
			}
			for (const style of [...line].reverse()) resolved.set(style, resolveOne(style));
		}
	}

	const stylesOf = once(() => {
		const byRule = new Map<string, Array<string>>();
		for (const style of resolved.values()) {
			for (const { id } of style?.rules ?? []) append(byRule, id, style?.name ?? "");
		}
		return byRule;
	});
	const wordIndex = once(() =>
		wordsOf([...graph].flatMap(([, node]) => (node.kind === "rule" ? [{ id: node.id, ...node.rule }] : []))),
	);
	return {
		graph,
		styles: sorted(resolved.keys()),
		state: (id) => {
			if (resolved.get(id) !== undefined) return "sound";
			return resolved.has(id) || unsure.has(pluginOf(id)) ? "broken" : undefined;
		},
		resolve: (id) => resolved.get(id),
		rule: (id) => {
			const rule = plainRule(id);
			return rule === undefined ? undefined : { ...rule, styles: sorted(stylesOf().get(id) ?? []) };
		},
		group: (id) => {
			const node = nodeOf("group", id);
			return node === undefined ? undefined : { id, ...node.group, rules: linked("group", id, "in") };
		},
		words: (text) => wordIndex()(text),
		toMermaid: () => EffectGraph.toMermaid(graph, { nodeLabel, edgeLabel, nodeShape: ({ kind }) => SHAPES[kind] }),
		toGraphViz: () => EffectGraph.toGraphViz(graph, { nodeLabel, edgeLabel }),
	};
};

const EMPTY: StyleBook = Object.freeze({
	...bookOf([], new Set(), () => undefined),
	problems: Object.freeze([]),
	plugins: Object.freeze([]),
});

const of = (sources: ReadonlyArray<StyleSource>, notLoaded: ReadonlyArray<string> = []): StyleBook => {
	const brings = ({ style_groups, style_rules, styles, style_graph }: StyleSource): boolean =>
		[style_groups, style_rules, styles, style_graph].some((field) => field !== undefined);
	if (notLoaded.length === 0 && !sources.some(brings)) return EMPTY;
	const problems = new Map(sources.map(({ name }): [string, Array<StyleProblem>] => [name, []]));
	const report = (plugin: string, message: string): void => {
		problems.get(plugin)?.push({ plugin, message });
	};
	const parts: Array<Part> = [];
	/** Without the plugins that are here: what did not load is then a second one of that name. */
	const absent = new Set(notLoaded.filter((name) => !sources.some((source) => source.name === name)));
	const suspects = new Set<string>();
	for (const source of sources) {
		const { name, style_graph } = source;
		const tell = (message: string): void => report(name, message);
		if (parts.some((part) => part.name === name)) {
			tell(`two plugins are named ${shown(name)}; the styles of the second are not read`);
			continue;
		}
		const own = partOfFields(source, tell);
		let made: Part | undefined = own;
		if (style_graph !== undefined) {
			try {
				made = partOfGraph(style_graph, parts, own, absent, tell);
			} catch (thrown) {
				made = undefined;
				const cause =
					absent.size === 0
						? ""
						: `; the declared ${absent.size === 1 ? "plugin" : "plugins"} ${listed(absent)} did not load and may be the cause`;
				tell(`style_graph threw ${shown(thrownText(thrown))}${cause}`);
			}
		}
		if (made === undefined) suspects.add(name);
		// The fields still answer a lookup when the function gave nothing to use.
		parts.push(made ?? own);
	}
	const book = bookOf(parts, new Set([...absent, ...suspects]), report);
	return {
		...book,
		problems: [...problems.values()].flat(),
		plugins: parts.map(({ name }) => ({
			name,
			builtin: sources.some((source) => source.name === name && source.builtin === true),
		})),
	};
};

/**
 * The book of the writing styles of a bundle's plugins.
 *
 * @public
 */
export const StyleBook: {
	/** The book with nothing in it. */
	readonly empty: StyleBook;
	/**
	 * The book of `sources`, in the order the config declares them, each with a name of its own. Their fields must have passed
	 * their schemas already (`Plugin.decode`). A mistake is one of `problems`, and so is whatever a plugin's `style_graph`
	 * throws or returns that is no graph.
	 *
	 * `notLoaded` names the plugins that are declared and did not load. A link to something of one is no problem here, since
	 * that plugin has its own: a style that cannot do without the thing does not resolve, and a rule that only names it in
	 * `related` or `contrasts` works.
	 */
	readonly of: (sources: ReadonlyArray<StyleSource>, notLoaded?: ReadonlyArray<string>) => StyleBook;
} = Object.freeze({ empty: EMPTY, of });
