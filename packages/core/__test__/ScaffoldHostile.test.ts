import { assert, describe, it } from "@effect/vitest";
import { Toml } from "@effected/toml";
import { DateTime, Effect, Result, Schema } from "effect";
import { Bundle } from "../src/Bundle.js";
import type { OkfitConfig } from "../src/OkfitConfig.js";
import { OkfitConfig as OkfitConfigCodec } from "../src/OkfitConfig.js";
import type { ScaffoldDefinition } from "../src/Scaffold.js";
import { Scaffold } from "../src/Scaffold.js";
import { definitionOf } from "./utils/scaffold.js";

const now = DateTime.makeUnsafe("2026-12-18T10:00:00Z");
const decodeConfig = Schema.decodeUnknownEffect(OkfitConfigCodec);
const at = (...codePoints: ReadonlyArray<number>): string => String.fromCodePoint(...codePoints);

const plain = (over: Partial<ScaffoldDefinition> = {}): ScaffoldDefinition => ({
	type: "Note",
	options: {
		title: { description: "The title.", required: true },
		description: { description: "One sentence.", required: true },
		area: { description: "Free text, used in the path." },
	},
	frontmatter: { title: "{title}", description: "{description}", status: "draft" },
	body: "# {title}\n",
	file: "notes/{slug}.md",
	required: [],
	...over,
});

const run = (definition: ScaffoldDefinition, options: Readonly<Record<string, string>>) =>
	Scaffold.render(definition, options, { now });
const ok = (result: ReturnType<typeof run>) => {
	if (Result.isFailure(result)) throw new Error(`render failed: ${result.failure.message}`);
	return result.success;
};
const failure = (result: ReturnType<typeof run>) => {
	if (Result.isSuccess(result)) throw new Error(`rendered ${result.success.file}, expected a failure`);
	return result.failure;
};

describe("a file name that cannot be written", () => {
	const fileOf = (file: string) => failure(run(plain({ file }), { title: "T", description: "D" }));
	const problemOf = (file: string): string | undefined => {
		const error = fileOf(file);
		return error._tag === "ScaffoldFileInvalid" ? error.problem : undefined;
	};

	it("refuses an absolute path, a backslash, a Windows drive and NUL", () => {
		assert.strictEqual(problemOf("/etc/notes.md"), "not-relative");
		assert.strictEqual(problemOf("C:/notes.md"), "not-relative");
		assert.strictEqual(problemOf("c:notes.md"), "not-relative");
		assert.strictEqual(problemOf("notes\\a.md"), "bad-segment");
		assert.strictEqual(problemOf(`notes/a${at(0)}.md`), "control-character");
	});

	it("refuses an empty, dot or dot-dot segment", () => {
		for (const file of ["notes//a.md", "./a.md", "notes/./a.md", "../a.md", "notes/../a.md", "notes/a.md/"]) {
			assert.isDefined(problemOf(file), file);
		}
		assert.strictEqual(problemOf("notes/../a.md"), "bad-segment");
	});

	it("refuses an index.md or log.md in any letter case, and a .MD extension on them", () => {
		for (const file of [
			"index.md",
			"Index.md",
			"INDEX.MD",
			"log.md",
			"LOG.md",
			"Log.MD",
			"notes/Index.md",
			"a/b/LOG.md",
		]) {
			assert.strictEqual(problemOf(file), "reserved-name", file);
		}
		// not reserved, but not markdown either
		assert.strictEqual(problemOf("notes/a.MD"), "not-markdown");
		assert.strictEqual(problemOf("notes/a.txt"), "not-markdown");
	});

	it("refuses a segment that ends in a space or a dot, or holds only dots", () => {
		for (const file of ["notes /a.md", "notes./a.md", "notes/.../a.md", "notes/a.md ", "notes/a."]) {
			assert.isDefined(problemOf(file), file);
		}
		assert.strictEqual(problemOf("notes /a.md"), "bad-segment");
		assert.strictEqual(problemOf("notes/.../a.md"), "bad-segment");
		assert.strictEqual(problemOf("notes./a.md"), "bad-segment");
	});

	it("refuses a colon in any segment (an NTFS alternate stream)", () => {
		assert.strictEqual(problemOf("notes/a:stream.md"), "bad-segment");
		assert.strictEqual(problemOf("notes/a.md:stream"), "bad-segment");
		assert.strictEqual(problemOf("x/a:b/notes.md"), "bad-segment");
	});

	it("refuses a Windows device name in any segment, any case, with or without an extension", () => {
		const names = ["con", "prn", "aux", "nul", ...[1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap((n) => [`com${n}`, `lpt${n}`])];
		for (const name of names) {
			for (const variant of [name, name.toUpperCase(), `${name[0]?.toUpperCase()}${name.slice(1)}`]) {
				assert.strictEqual(problemOf(`notes/${variant}.md`), "bad-segment", variant);
				assert.strictEqual(problemOf(`${variant}/a.md`), "bad-segment", variant);
				assert.strictEqual(problemOf(`notes/${variant}.v2.md`), "bad-segment", variant);
			}
		}
	});

	it("does not refuse a name that only contains one", () => {
		for (const file of ["notes/console.md", "notes/nullable.md", "notes/com10.md", "notes/lpt0.md", "notes/a-con.md"]) {
			assert.isTrue(Result.isSuccess(run(plain({ file }), { title: "T", description: "D" })), file);
		}
	});

	it("refuses one that a title or an option value produces, not only a literal", () => {
		for (const title of ["Con", "NUL", "Index", "log"]) {
			const error = failure(run(plain(), { title, description: "D" }));
			assert.strictEqual(error._tag, "ScaffoldFileInvalid", title);
		}
		const viaOption = failure(run(plain({ file: "notes/{area}.md" }), { title: "T", description: "D", area: "Index" }));
		assert.strictEqual(viaOption._tag, "ScaffoldFileInvalid");
		const dots = failure(run(plain({ file: "notes/{area}/a.md" }), { title: "T", description: "D", area: ".." }));
		assert.strictEqual(dots._tag, "ScaffoldFileInvalid");
	});
});

describe("an option value that reads differently from how it is written", () => {
	// U+202A to U+202E, U+2066 to U+2069, U+200B to U+200F, U+061C, U+FEFF, U+00AD
	const hidden = [
		...[0x202a, 0x202b, 0x202c, 0x202d, 0x202e],
		...[0x2066, 0x2067, 0x2068, 0x2069],
		...[0x200b, 0x200c, 0x200d, 0x200e, 0x200f],
		0x061c,
		0xfeff,
		0x00ad,
	];

	it("refuses every bidi control and invisible format character in a value", () => {
		for (const code of hidden) {
			for (const value of [at(code), `a${at(code)}b`, `${at(code)}evil`]) {
				const error = failure(run(plain(), { title: "T", description: value }));
				assert.strictEqual(error._tag, "ScaffoldOptionInvalid", code.toString(16));
				if (error._tag === "ScaffoldOptionInvalid") {
					assert.strictEqual(error.problem, "invisible-character", code.toString(16));
					assert.strictEqual(error.option, "description");
				}
			}
		}
	});

	it("refuses one in a value that reaches the file path, and in the file pattern itself", () => {
		const viaOption = failure(
			run(plain({ file: "notes/{area}.md" }), { title: "T", description: "D", area: `a${at(0x202e)}b` }),
		);
		assert.strictEqual(viaOption._tag, "ScaffoldOptionInvalid");
		const viaPattern = failure(run(plain({ file: `notes/a${at(0x202e)}b.md` }), { title: "T", description: "D" }));
		assert.strictEqual(viaPattern._tag, "ScaffoldFileInvalid");
		if (viaPattern._tag === "ScaffoldFileInvalid") assert.strictEqual(viaPattern.problem, "invisible-character");
	});

	it("keeps a control character a control-character problem, and an ordinary non-ASCII value fine", () => {
		const control = failure(run(plain(), { title: "T", description: `a${at(0x1b)}[31mb` }));
		assert.strictEqual(control._tag === "ScaffoldOptionInvalid" ? control.problem : "", "control-character");
		const text = ok(run(plain(), { title: "Crème brûlée", description: "日本語、עברית, café" }));
		assert.include(text.text, "description: 日本語、עברית, café");
	});

	it("never prints the hidden character in the error message, and shows it as a marker", () => {
		const error = failure(
			run(plain({ options: { ...plain().options, kind: { description: "k", values: { a: "A" } } } }), {
				title: "T",
				description: "D",
				kind: `a${at(0x202e)}`,
			}),
		);
		assert.notInclude(error.message, at(0x202e));
		const file = failure(run(plain({ file: `notes/a${at(0x202e)}b.md` }), { title: "T", description: "D" }));
		assert.notInclude(file.message, at(0x202e));
		assert.include(file.message, "<U+202E>");
		const unknown = failure(run(plain(), { title: "T", description: "D", [`x${at(0x202e)}`]: "v" }));
		assert.notInclude(unknown.message, at(0x202e));
	});

	it.effect("is refused in a declared template too, when the config is decoded", () =>
		Effect.gen(function* () {
			for (const [key, value] of [
				["body", `"# {title}\\u202e"`],
				["file", `"notes/a\\u200b{slug}.md"`],
			] as const) {
				const toml = ["[types.Note.scaffold]", `${key} = ${value}`].join("\n");
				const error = yield* Effect.flip(decodeConfig(yield* Toml.parse(toml)));
				assert.strictEqual(error._tag, "SchemaError", key);
				assert.include(String(error), "invisible", key);
			}
			const listed = yield* Effect.flip(
				decodeConfig(yield* Toml.parse(["[types.Note.scaffold.frontmatter]", `tags = ["ok", "a\\u2066"]`].join("\n"))),
			);
			assert.include(String(listed), "invisible");
			// a body may have tabs and line breaks
			const fine = yield* decodeConfig(
				yield* Toml.parse(["[types.Note.scaffold]", `body = "# {title}\\n\\n\\tindented\\n"`].join("\n")),
			);
			assert.isDefined(fine.types?.Note?.scaffold?.body);
		}),
	);
});

describe("an option value that looks like template or YAML syntax", () => {
	const frontmatterOf = (text: string) => {
		const parsed = Bundle.parseFile("notes/x.md", text);
		assert.deepStrictEqual(parsed.diagnostics, []);
		return parsed.concept?.frontmatter as unknown as Record<string, unknown>;
	};

	it("is inserted as text and never expanded a second time", () => {
		const definition = plain({ body: "{description}\n\n{area}\n" });
		const out = ok(run(definition, { title: "Hi", description: "{title}", area: "{{" }));
		assert.include(out.text, "\n{title}\n");
		assert.include(out.text, "\n{{\n");
		assert.notInclude(out.text, "\nHi\n");
		assert.strictEqual(frontmatterOf(out.text).description, "{title}");
		const slugValue = ok(
			run(plain({ body: "{description}\n" }), { title: "Hi", description: "{slug} and {{title}} and {" }),
		);
		assert.include(slugValue.text, "\n{slug} and {{title}} and {\n");
		assert.strictEqual(slugValue.file, "notes/hi.md");
	});

	it("does not close the frontmatter early when a value is ---", () => {
		const out = ok(run(plain(), { title: "T", description: "---" }));
		assert.strictEqual(out.text.split("\n").filter((line) => line === "---").length, 2);
		assert.strictEqual(frontmatterOf(out.text).description, "---");
		const dots = ok(run(plain(), { title: "T", description: "..." }));
		assert.strictEqual(frontmatterOf(dots.text).description, "...");
	});

	it("is not read as a YAML tag, anchor, alias or flow collection", () => {
		for (const value of [
			"!!str x",
			"&a x",
			"*a",
			"[a, b]",
			"{a: b}",
			"- x",
			"? x",
			"key: value",
			"# c",
			"null",
			"~",
			"0x1f",
			"1e3",
		]) {
			const out = ok(run(plain(), { title: "T", description: value }));
			assert.strictEqual(frontmatterOf(out.text).description, value, value);
		}
	});
});

describe("a frontmatter key that is also a prototype key", () => {
	const own = (key: string, value: unknown): Record<string, unknown> =>
		JSON.parse(`{${JSON.stringify(key)}: ${JSON.stringify(value)}}`);

	it("writes __proto__ as an ordinary key, in order, with the keys around it", () => {
		const definition = plain({
			frontmatter: {
				title: "{title}",
				...own("__proto__", "x"),
				description: "{description}",
			} as ScaffoldDefinition["frontmatter"],
		});
		assert.isTrue(Object.hasOwn(definition.frontmatter, "__proto__"));
		const out = ok(run(definition, { title: "T", description: "D" }));
		assert.include(out.text, "title: T\n__proto__: x\ndescription: D\n");
		assert.deepStrictEqual(Bundle.parseFile("notes/t.md", out.text).diagnostics, []);
		assert.isUndefined(({} as Record<string, unknown>).x);
	});

	it("writes a list under __proto__ as a list, and constructor and toString as keys", () => {
		const definition = plain({
			frontmatter: {
				...own("__proto__", ["a", "b"]),
				constructor: "c",
				toString: "s",
			} as ScaffoldDefinition["frontmatter"],
		});
		const out = ok(run(definition, { title: "T", description: "D" }));
		assert.include(out.text, "__proto__:\n- a\n- b\nconstructor: c\ntoString: s\n");
	});

	it.effect("survives decoding a config that declares it", () =>
		Effect.gen(function* () {
			const toml = [
				"[types.Note.scaffold]",
				'file = "{slug}.md"',
				"[types.Note.scaffold.frontmatter]",
				'"__proto__" = "x"',
			].join("\n");
			const config: OkfitConfig = yield* decodeConfig(yield* Toml.parse(toml));
			const definition = definitionOf("Note", config);
			assert.isTrue(Object.hasOwn(definition.frontmatter, "__proto__"));
			const out = ok(run({ ...definition, options: { title: { description: "t", required: true } } }, { title: "T" }));
			assert.include(out.text, "__proto__: x");
		}),
	);
});

describe("the {{ escape", () => {
	it("is a literal { and no closing escape, so {{title}} is {title}}", () => {
		const out = ok(run(plain({ body: "{{title}} {{title} {title}\n" }), { title: "Hi", description: "D" }));
		assert.include(out.text, "\n{title}} {title} Hi\n");
	});
});
