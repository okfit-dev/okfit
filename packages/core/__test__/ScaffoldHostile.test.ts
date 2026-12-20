import { assert, describe, it } from "@effect/vitest";
import { Toml } from "@effected/toml";
import { DateTime, Effect, Result, Schema } from "effect";
import { Bundle } from "../src/Bundle.js";
import { INTEGRITY_KEY } from "../src/Integrity.js";
import type { OkfitConfig } from "../src/OkfitConfig.js";
import { OkfitConfig as OkfitConfigCodec } from "../src/OkfitConfig.js";
import { Profile } from "../src/Profile.js";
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

/** The parsed frontmatter of rendered text, as a plain record. */
const frontmatterAt = (file: string, text: string): Record<string, unknown> =>
	(Bundle.parseFile(file, text).concept?.frontmatter ?? {}) as unknown as Record<string, unknown>;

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

	it("refuses a segment that starts with a dot: a hidden file or directory, .git/hooks included", () => {
		for (const file of [
			".hidden.md",
			"notes/.hidden.md",
			".git/hooks/a.md",
			"notes/.git/a.md",
			"..md",
			"notes/..a.md",
		]) {
			assert.strictEqual(problemOf(file), "bad-segment", file);
		}
		const viaPath = (value: string) =>
			failure(
				run(
					plain({
						file: "{area}/{slug}.md",
						options: {
							title: { description: "The title.", required: true },
							description: { description: "One sentence.", required: true },
							area: { description: "A path.", kind: "path" },
						},
					}),
					{ title: "T", description: "D", area: value },
				),
			);
		for (const value of [".git/hooks", "a/.git", ".", ".hidden"]) {
			const error = viaPath(value);
			assert.strictEqual(error._tag === "ScaffoldFileInvalid" ? error.problem : error._tag, "bad-segment", value);
		}
		// the dot inside a name is fine
		assert.isTrue(Result.isSuccess(run(plain({ file: "notes/v1.2/a.b.md" }), { title: "T", description: "D" })));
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

describe("an option value that is placed in the file name", () => {
	const area = (file: string, kind?: "path") =>
		plain({
			file,
			options: {
				...plain().options,
				area: { description: "Free text, used in the path.", ...(kind === undefined ? {} : { kind }) },
			},
		});

	it("is one name: a path separator is refused, so a value never adds or climbs out of a directory", () => {
		for (const value of ["a/b", "/etc", "../x", "x/", "a//b", "/"]) {
			const error = failure(run(area("notes/{area}/n.md"), { title: "T", description: "D", area: value }));
			assert.strictEqual(error._tag, "ScaffoldOptionInvalid", value);
			assert.strictEqual(error._tag === "ScaffoldOptionInvalid" ? error.problem : "", "path-separator", value);
			assert.strictEqual(error._tag === "ScaffoldOptionInvalid" ? error.option : "", "area", value);
		}
		// control: a plain name is fine, and so is a value with a separator that lands in the frontmatter, not the file name
		assert.strictEqual(
			ok(run(area("notes/{area}/n.md"), { title: "T", description: "D", area: "ok" })).file,
			"notes/ok/n.md",
		);
		const inFrontmatter = plain({ frontmatter: { title: "{title}", area: "{area}" } });
		assert.strictEqual(ok(run(inFrontmatter, { title: "T", description: "D", area: "a/b" })).file, "notes/t.md");
	});

	it("may be a path when its option says kind = path, and is still held to the file name rules", () => {
		assert.strictEqual(
			ok(run(area("notes/{area}/n.md", "path"), { title: "T", description: "D", area: "a/b" })).file,
			"notes/a/b/n.md",
		);
		for (const value of ["..", "../x", "a/../b", "/etc", "a//b", "./x", `a/${at(0)}`]) {
			const error = failure(run(area("notes/{area}/n.md", "path"), { title: "T", description: "D", area: value }));
			assert.isTrue(
				error._tag === "ScaffoldFileInvalid" || error._tag === "ScaffoldOptionInvalid",
				`${JSON.stringify(value)} was ${error._tag}`,
			);
		}
		for (const value of ["index", "LOG", "sub/Index"]) {
			const error = failure(run(area("notes/{area}.md", "path"), { title: "T", description: "D", area: value }));
			assert.strictEqual(error._tag, "ScaffoldFileInvalid", value);
		}
	});

	it("says what is wrong without printing the hidden characters of the value", () => {
		const error = failure(run(area("notes/{area}/n.md"), { title: "T", description: "D", area: `a/${at(0x1b)}x` }));
		// the control character is refused first, as it is anywhere
		assert.strictEqual(error._tag === "ScaffoldOptionInvalid" ? error.problem : "", "control-character");
		const slash = failure(run(area("notes/{area}/n.md"), { title: "T", description: "D", area: "a/b" }));
		assert.include(slash.message, '"a/b"');
		assert.include(slash.message, "one name");
	});
});

describe("an option value that reads differently from how it is written", () => {
	// Refused everywhere: bidi embeddings, overrides and isolates, the zero-width space, the word joiner and the
	// invisible operators and deprecated format controls, the BOM, the soft hyphen, blank fillers and TAG characters.
	const hidden = [
		...[0x202a, 0x202b, 0x202c, 0x202d, 0x202e],
		...[0x2066, 0x2067, 0x2068, 0x2069],
		...[0x200b, 0x2060, 0x2061, 0x2062, 0x2063, 0x2064, 0x206a, 0x206f],
		0xfeff,
		0x00ad,
		...[0x2800, 0x3164, 0x115f, 0x1160, 0xffa0],
		...[0xe0000, 0xe0001, 0xe0041, 0xe007f],
	];
	// Real text needs these: the joiners and direction marks of Persian, Indic and emoji, variation selectors, private use.
	const orthographic = [
		...[0x200c, 0x200d, 0x200e, 0x200f, 0x061c],
		...[0xfe00, 0xfe0e, 0xfe0f, 0x180b, 0x180c, 0x180d, 0xe0100, 0xe01ef],
		...[0xe000, 0xf8ff, 0xf0000],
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

	it("refuses the same characters in a body that an option value carries into it", () => {
		for (const code of hidden) {
			const error = failure(run(plain({ body: "{area}\n" }), { title: "T", description: "D", area: `a${at(code)}b` }));
			assert.strictEqual(error._tag, "ScaffoldOptionInvalid", code.toString(16));
		}
	});

	it("writes a joiner, a direction mark, a variation selector or a private-use character in a value byte for byte", () => {
		for (const code of orthographic) {
			const value = `a${at(code)}b`;
			const out = ok(run(plain({ body: "# {title}\n\n{area}\n" }), { title: "T", description: value, area: value }));
			assert.include(out.text, `\n\n${value}\n`, code.toString(16));
			const parsed = Bundle.parseFile("notes/t.md", out.text);
			assert.deepStrictEqual(parsed.diagnostics, [], code.toString(16));
			assert.strictEqual(frontmatterAt("notes/t.md", out.text).description, value);
		}
	});

	it("renders a Persian title with its ZWNJ, under a file name the slug has cleaned", () => {
		const title = ["می", at(0x200c), "خواهم"].join("");
		const out = ok(run(plain(), { title, description: title }));
		assert.strictEqual(out.file, `notes/${["می", "خواهم"].join("")}.md`);
		assert.notInclude(out.file, at(0x200c));
		const frontmatter = frontmatterAt(out.file, out.text);
		assert.strictEqual(frontmatter.title, title);
		assert.include(out.text, `# ${title}\n`);
	});

	it("renders an emoji ZWJ sequence in a title", () => {
		const family = at(0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467);
		const title = `Family ${family}`;
		const out = ok(run(plain(), { title, description: "D" }));
		assert.strictEqual(out.file, "notes/family.md");
		const frontmatter = frontmatterAt(out.file, out.text);
		assert.strictEqual(frontmatter.title, title);
	});

	it("keeps a right-to-left mark in a body", () => {
		const out = ok(run(plain({ body: "{description}\n" }), { title: "T", description: `שלום${at(0x200f)} world` }));
		assert.include(out.text, `שלום${at(0x200f)} world\n`);
	});

	it.effect("takes a ZWNJ and an RLM in a declared body, and a ZWNJ in a declared frontmatter literal", () =>
		Effect.gen(function* () {
			const toml = [
				"[types.Note.scaffold]",
				`body = "# {title}\\n\\nمی\\u200cخواهم \\u200f\\n"`,
				"[types.Note.scaffold.frontmatter]",
				`x-label = "می\\u200cخواهم"`,
			].join("\n");
			const config = yield* decodeConfig(yield* Toml.parse(toml));
			const definition = definitionOf("Note", config);
			const out = ok(run(definition, { title: "T", description: "D" }));
			assert.include(out.text, `می${at(0x200c)}خواهم ${at(0x200f)}\n`);
			const frontmatter = Bundle.parseFile(out.file, out.text).concept?.frontmatter as unknown as Record<
				string,
				unknown
			>;
			assert.deepStrictEqual(frontmatter.extensions, { "x-label": `می${at(0x200c)}خواهم` });
		}),
	);

	it("still refuses a joiner or a direction mark in the expanded file path, however it got there", () => {
		for (const code of [0x200c, 0x200d, 0x200e, 0x200f, 0x061c, 0xfe0f, 0xe000]) {
			const viaOption = failure(
				run(plain({ file: "notes/{area}.md" }), { title: "T", description: "D", area: `a${at(code)}b` }),
			);
			assert.strictEqual(viaOption._tag, "ScaffoldFileInvalid", code.toString(16));
			if (viaOption._tag === "ScaffoldFileInvalid") assert.strictEqual(viaOption.problem, "invisible-character");
			const viaPattern = failure(run(plain({ file: `notes/a${at(code)}b.md` }), { title: "T", description: "D" }));
			assert.strictEqual(viaPattern._tag, "ScaffoldFileInvalid", code.toString(16));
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
				["body", `"# {title}\\U000E0041"`],
				["file", `"notes/a\\u200c{slug}.md"`],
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

describe("pending, the required keys a rendered concept still lacks", () => {
	const required = ["x-area", "x-literal", "x-list"];

	it("counts a key that is present but empty as pending, as required-key-missing does", () => {
		const definition = plain({
			options: {
				...plain().options,
				a: { description: "first half" },
				b: { description: "second half" },
			},
			frontmatter: { title: "{title}", "x-area": "{a}{b}", "x-literal": "", "x-list": [] },
			required,
		});
		const out = ok(run(definition, { title: "T", description: "D" }));
		assert.deepStrictEqual(out.pending, required);
		// The same keys, filled in, are not pending.
		const filled = ok(run(definition, { title: "T", description: "D", a: "x", b: "y" }));
		assert.deepStrictEqual(filled.pending, ["x-literal", "x-list"]);
	});

	it("does not count a key that holds a value", () => {
		const definition = plain({ frontmatter: { title: "{title}", "x-area": "{title}" }, required: ["x-area"] });
		assert.deepStrictEqual(ok(run(definition, { title: "T", description: "D" })).pending, []);
	});
});

describe("a path segment longer than a file system allows", () => {
	const fileFor = (title: string) => run(plain(), { title, description: "D" });

	it("accepts a name of exactly 255 UTF-8 bytes and refuses one more byte", () => {
		// 84 CJK characters are 252 bytes, and ".md" makes 255.
		assert.strictEqual(ok(fileFor("日".repeat(84))).file, `notes/${"日".repeat(84)}.md`);
		const error = failure(fileFor("日".repeat(85)));
		assert.strictEqual(error._tag, "ScaffoldFileInvalid");
		if (error._tag === "ScaffoldFileInvalid") {
			assert.strictEqual(error.problem, "segment-too-long");
			assert.include(error.message, "255");
		}
	});

	it("measures bytes, not characters: 90 CJK characters are refused, 255 ASCII ones too", () => {
		assert.strictEqual(failure(fileFor("日".repeat(90)))._tag, "ScaffoldFileInvalid");
		assert.strictEqual(ok(fileFor("a".repeat(252))).file, `notes/${"a".repeat(252)}.md`);
		assert.strictEqual(failure(fileFor("a".repeat(253)))._tag, "ScaffoldFileInvalid");
	});

	it("applies to a directory segment as well", () => {
		const error = failure(run(plain({ file: `${"d".repeat(256)}/x.md` }), { title: "T", description: "D" }));
		assert.strictEqual(error._tag === "ScaffoldFileInvalid" ? error.problem : "", "segment-too-long");
	});
});

describe("a key a scaffold writes into the frontmatter", () => {
	const refused = (types: unknown) => Effect.flip(decodeConfig({ types }));

	it.effect(
		"refuses a bidi override, a TAG character and a joiner in a frontmatter key at decode, and never echoes it raw",
		() =>
			Effect.gen(function* () {
				for (const code of [0x202e, 0xe0041, 0x200d, 0x2060]) {
					const key = `x-a${at(code)}b`;
					const error = yield* refused({ Note: { scaffold: { frontmatter: { [key]: "v" } } } });
					assert.include(String(error), "frontmatter key", code.toString(16));
					assert.notInclude(String(error), at(code), code.toString(16));
				}
			}),
	);

	it.effect("refuses a control character in a frontmatter key, and a hidden character in a required key", () =>
		Effect.gen(function* () {
			assert.include(
				String(yield* refused({ Note: { scaffold: { frontmatter: { "x\nb": "v" } } } })),
				"frontmatter key",
			);
			for (const code of [0x202e, 0xe0041]) {
				const error = yield* refused({ Note: { required: ["owner", `x-a${at(code)}b`] } });
				assert.include(String(error), "required key", code.toString(16));
				assert.notInclude(String(error), at(code), code.toString(16));
			}
		}),
	);

	it.effect("accepts plain keys, as a control", () =>
		Effect.gen(function* () {
			const config = yield* decodeConfig({
				types: { Note: { required: ["owner", "x-note_1"], scaffold: { frontmatter: { "x-note_1": "v" } } } },
			});
			assert.deepStrictEqual(config.types?.Note?.required, ["owner", "x-note_1"]);
		}),
	);
});

describe("a declared type name that is hostile text", () => {
	const hostileType = `Bad${at(0x1b)}[31m${at(0x202e)}Type${at(0x0a)}x`;
	const hiddenIn = (text: string) =>
		[...text].filter((char) => {
			const code = char.codePointAt(0) ?? 0;
			return code < 0x20 || code === 0x7f || code === 0x202e || (code >= 0xe0000 && code <= 0xe007f);
		});

	it("every scaffold failure names the type cleaned, in the failure's own message", () => {
		const definition = plain({ type: hostileType });
		const failures = [
			failure(run(definition, { title: "T" })),
			failure(run(definition, { title: "T", description: "D", colour: "red" })),
			failure(run(definition, { title: "T", description: `a${at(0x202e)}b` })),
			failure(run(plain({ type: hostileType, file: "/etc/x.md" }), { title: "T", description: "D" })),
			failure(run(plain({ type: hostileType, file: "notes/{color}.md" }), { title: "T", description: "D" })),
		];
		assert.deepStrictEqual(
			failures.map((error) => error._tag),
			[
				"ScaffoldOptionMissing",
				"ScaffoldOptionUnknown",
				"ScaffoldOptionInvalid",
				"ScaffoldFileInvalid",
				"ScaffoldOptionUnknown",
			],
		);
		for (const error of failures) {
			assert.deepStrictEqual(hiddenIn(error.message), [], error._tag);
			assert.include(error.message, "Bad", error._tag);
		}
	});

	it("keeps the plain wording for a plain type name", () => {
		const error = failure(run(plain({ type: "Note" }), { title: "T" }));
		assert.strictEqual(error.message, 'Cannot make a Note: the option "description" is required');
	});
});

describe("frontmatter keys only a human or okfit writes", () => {
	const RESERVED = ["type", "generated", "verified", INTEGRITY_KEY];
	const declare = (key: string, value: unknown) => ({
		Note: { scaffold: { frontmatter: { title: "{title}", [key]: value } } },
	});

	it.effect("the config refuses each in a scaffold's frontmatter, naming the key", () =>
		Effect.gen(function* () {
			for (const key of RESERVED) {
				const error = yield* Effect.flip(decodeConfig({ types: declare(key, ["x"]) }));
				assert.include(String(error), `"${key}"`, key);
			}
		}),
	);

	it.effect("a profile manifest refuses each too, at the same place", () =>
		Effect.gen(function* () {
			for (const key of RESERVED) {
				const result = Profile.decodeManifest({ profile: { name: "demo", contract: 1 }, types: declare(key, "x") });
				if (Result.isSuccess(result)) throw new Error(`${key} was accepted`);
				assert.isTrue(
					result.failure.some((problem) => problem.message.includes(`"${key}"`)),
					key,
				);
			}
		}),
	);

	it("a definition built in code never has them written, so neither okfit new nor init can", () => {
		const frontmatter: Record<string, unknown> = { title: "{title}" };
		for (const key of RESERVED) frontmatter[key] = ["sneaky"];
		const rendered = ok(
			run(plain({ frontmatter: frontmatter as ScaffoldDefinition["frontmatter"] }), { title: "T", description: "D" }),
		);
		assert.strictEqual(rendered.text, "---\ntype: Note\ntitle: T\n---\n\n# T\n");
		assert.notInclude(rendered.text, "sneaky");
	});
});
