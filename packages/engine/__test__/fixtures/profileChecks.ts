import { ROOT, moduleConcept } from "../utils/bundle.js";

/** A Module whose human verification binds nothing: `verified-drift` (unbound) reports it, ranged at its latest entry. */
export const UNBOUND = `---\ntype: Module\ntitle: Unbound\nverified:\n  - by: human:spencer\n    at: 2026-03-01T00:00:00Z\n---\n\n# Unbound\n\nBody.\n`;

/** A Surface a Publication can be rendered on. */
export const SURFACE = `---\ntype: Surface\ntitle: Readme\n---\n\n# Readme\n`;

/**
 * A Publication that renders `a.md` with a digest that is not its body's (`publication-drift`) and `gone.md`, which is no
 * concept (`publication-orphan`).
 */
export const PUBLICATION = `---\ntype: Publication\ntitle: Page\nresource: ../README.md\nx-okfit-surface: ../surfaces/readme.md\nx-okfit-renders:\n  - path: ../a.md\n    body: "0000000000000000"\n  - path: ../gone.md\n    body: "0000000000000000"\n---\n\n# Page\n`;

/** The tree of a bundle with one Publication, one Surface, one source and one concept whose verification is unbound. */
export const PUBLISHED_TREE = {
	[`${ROOT}/a.md`]: moduleConcept("A"),
	[`${ROOT}/b.md`]: UNBOUND,
	[`${ROOT}/surfaces/readme.md`]: SURFACE,
	[`${ROOT}/publications/page.md`]: PUBLICATION,
} as const;

/** The file of the Publication, bundle-relative. */
export const PUBLICATION_FILE = "publications/page.md";

/** A project file whose own bundle (`okf/`) takes `profile`, for the folder engine. */
export const projectWith = (profile: "software-project" | "none"): string =>
	`[bundle]\npath = "okf"\nprofile = "${profile}"\n`;

/** The files of the project of {@link projectWith}, apart from the project file itself. */
export const PUBLISHED_PROJECT: Readonly<Record<string, string>> = {
	"okf/index.md": "# Okf\n",
	"okf/a.md": moduleConcept("A"),
	"okf/surfaces/readme.md": SURFACE,
	"okf/publications/page.md": PUBLICATION,
};
