import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Schedule } from "effect";
import type {
	ApplyWorkspaceEditParams,
	ApplyWorkspaceEditResult,
	CodeAction,
	Hover,
	LspDiagnostic,
} from "../../src/protocol/types.js";
import type { ServeHarness } from "../utils/harness.js";
import { makeServeHarness, request } from "../utils/harness.js";
import { testPlatformWithIdentity } from "../utils/platform.js";
import { applyDocumentEdits } from "../utils/textEdits.js";

const ACTOR = "human:fixture-author";
const CITED = "okf/modules/cited.md";
const LINKING = "okf/modules/linking.md";

const head = (title: string, rest = "") =>
	`---\ntype: Module\ntitle: ${title}\ndescription: ${title}.\n${rest}generated:\n  by: "${ACTOR}"\n  at: "2026-01-01T00:00:00Z"\n---\n\n# ${title}\n`;

const SOURCE = head("Cited", "sources:\n  - resource: ../../lib/limit.ts\n  - resource: ../../lib/gone.ts\n");
const LINK = `${head("Linking")}\nSee [cited](cited.md).\n`;

/** A served project whose `cited` concept cites `lib/limit.ts` and a file that is not there, open in the editor. */
const served = Effect.gen(function* () {
	const h = yield* makeServeHarness({ platform: testPlatformWithIdentity() });
	yield* Effect.promise(async () => {
		await mkdir(join(h.root, "lib"), { recursive: true });
		await writeFile(join(h.root, "lib/limit.ts"), "export const LIMIT = 5;\n");
		await writeFile(join(h.root, CITED), SOURCE);
		await writeFile(join(h.root, LINKING), LINK);
	});
	yield* h.initialize;
	yield* h.open(CITED);
	yield* h.drainUntil(({ uri }) => uri === h.uriOf(CITED));
	return h;
});

const actionsAt = (h: ServeHarness, diagnostics: ReadonlyArray<LspDiagnostic> = []) =>
	request<ReadonlyArray<CodeAction>>(h.client, "textDocument/codeAction", {
		textDocument: { uri: h.uriOf(CITED) },
		range: { start: { line: 1, character: 0 }, end: { line: 1, character: 0 } },
		context: { diagnostics },
	});

/** Runs the command `action` carries and answers the text of the concept once the client applied its edit. */
const chosen = (h: ServeHarness, action: CodeAction | undefined, text: string) =>
	Effect.gen(function* () {
		assert.isUndefined(action?.edit);
		assert.isDefined(action?.command);
		const before = h.serverRequests.length;
		const answer = yield* request<ApplyWorkspaceEditResult>(h.client, "workspace/executeCommand", {
			command: action?.command?.command,
			arguments: action?.command?.arguments,
		});
		assert.isTrue(answer.applied);
		const params = h.serverRequests[before]?.params as ApplyWorkspaceEditParams;
		return applyDocumentEdits(text, params.edit, h.uriOf(CITED));
	});

const messagesOf = (h: ServeHarness) =>
	Effect.map(h.pollNotifications, (all) =>
		all.flatMap(({ method, params }) =>
			method === "window/showMessage" ? [(params as { readonly message: string }).message] : [],
		),
	);

describe("code a concept cites, in the editor", { timeout: 60_000 }, () => {
	it.live("verifying records it, a change is a finding with a Re-verify, and a hover says so", () =>
		Effect.gen(function* () {
			const h = yield* served;
			const mark = (yield* actionsAt(h)).find(({ title }) => title === `Mark verified by ${ACTOR}`);
			// The file changes between the offer and the choice: what is recorded is what is there when it is chosen.
			yield* Effect.promise(() => writeFile(join(h.root, "lib/limit.ts"), "export const LIMIT = 6;\n"));
			const verified = yield* chosen(h, mark, SOURCE);
			assert.match(verified, /\n {4}resources:\n {6}'\.\.\/\.\.\/lib\/limit\.ts': '?[0-9a-f]{16}'?\n/u);
			assert.notInclude(verified, "gone.ts':");
			assert.deepStrictEqual(yield* messagesOf(h), [
				"okfit verified the concept; not recorded: ../../lib/gone.ts (no such file)",
			]);

			yield* Effect.promise(() => writeFile(join(h.root, CITED), verified));
			yield* h.change(CITED, verified, 2);
			yield* h.save(CITED);
			// Verified, so nothing more to offer. No finding changes with it, so there is no publish to wait for.
			yield* actionsAt(h).pipe(
				Effect.repeat({
					until: (actions) => !actions.some(({ title }) => title.includes("erif")),
					schedule: Schedule.spaced("50 millis"),
				}),
				Effect.timeout("20 seconds"),
			);

			yield* Effect.promise(() => writeFile(join(h.root, "lib/limit.ts"), "export const LIMIT = 10;\n"));
			yield* h.save(CITED);
			const published = yield* h.drainUntil(({ diagnostics }) =>
				diagnostics.some(({ code }) => code === "resource-changed"),
			);
			const finding = published.diagnostics.find(({ code }) => code === "resource-changed");
			assert.strictEqual(finding?.range.start.line, 5);

			yield* h.open(LINKING);
			const line = LINK.split("\n").findIndex((text) => text.includes("[cited]"));
			const hover = yield* request<Hover | null>(h.client, "textDocument/hover", {
				textDocument: { uri: h.uriOf(LINKING) },
				position: { line, character: 6 },
			});
			assert.include(JSON.stringify(hover?.contents), "- cited code: `changed`: `../../lib/limit.ts`");

			const again = (yield* actionsAt(h, [finding as unknown as LspDiagnostic])).find(
				({ kind }) => kind === "quickfix",
			);
			assert.strictEqual(again?.title, `Re-verify as ${ACTOR}`);
			const text = yield* chosen(h, again, verified);
			assert.notStrictEqual(text, verified);
			assert.strictEqual(text.match(/lib\/limit\.ts': /gu)?.length, 1);
			assert.strictEqual(yield* Effect.promise(() => readFile(join(h.root, CITED), "utf8")), verified);
		}).pipe(Effect.scoped),
	);
});
