import { Cause, SchemaAST, SchemaIssue } from "effect";

/** The keys of the table an unexpected key was found in; none for a schema that lists none. */
const allowedKeys = ({ ast }: SchemaIssue.UnexpectedKey): ReadonlyArray<string> =>
	SchemaAST.isObjects(ast) ? ast.propertySignatures.map(({ name }) => `"${String(name)}"`) : [];

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1({
	leafHook: (issue) => {
		const allowed = issue._tag === "UnexpectedKey" ? allowedKeys(issue) : [];
		return allowed.length === 0
			? SchemaIssue.defaultLeafHook(issue)
			: `Unknown key; the keys allowed here are ${allowed.join(", ")}`;
	},
});

/** A formatter path segment as a plain key or index. */
const segmentOf = (segment: PropertyKey | { readonly key: PropertyKey }): string | number => {
	const key = typeof segment === "object" ? segment.key : segment;
	return typeof key === "number" ? key : String(key);
};

/** Every problem of a schema's refusal, each with its key path. */
export const problemsOfIssue = (
	issue: SchemaIssue.Issue,
): ReadonlyArray<{ readonly path: ReadonlyArray<string | number>; readonly message: string }> =>
	formatIssues(issue).issues.map(({ path, message }) => ({ path: (path ?? []).map(segmentOf), message }));

/** What a thrown value says: total, because a plugin's code may throw anything. */
export const thrownText = (caught: unknown): string => {
	try {
		// What a schema meets while it reads the value, it rethrows as the cause of an error of its own.
		const thrown = caught instanceof Error && Cause.isCause(caught.cause) ? Cause.squash(caught.cause) : caught;
		return String(thrown instanceof Error ? thrown.message : thrown);
	} catch {
		return "a value with no text form";
	}
};
