import { defineConfig } from "pluginfinity";
import { MIN_CLI_VERSION } from "./min-cli.js";

export default defineConfig({
	name: "okfit",
	description:
		"Teaches AI coding agents the Open Knowledge Format (OKF) v0.3 and keeps a repository's okf/ knowledge bundle current through skills, two docs agents, and the okfit CLI, MCP server and language server.",
	author: { name: "C. Spencer Beggs", url: "https://spencerbeg.gs" },
	homepage: "https://github.com/okfit-dev/okfit",
	repository: "https://github.com/okfit-dev/okfit.git",
	license: "MIT",
	hooks: {
		SessionStart: [{ script: "hooks/session-start/orientation.sh", timeout: 20 }],
		// The matcher lists Claude's names (Write, Edit, MultiEdit, NotebookEdit, Bash) and
		// Copilot's own (create, edit, bash, apply_patch, str_replace_editor); guard.sh maps
		// them onto the script's six.
		PreToolUse: [
			{
				matcher: "Write|Edit|MultiEdit|NotebookEdit|Bash|create|edit|bash|apply_patch|str_replace_editor",
				script: "hooks/pre-tool-use/guard.sh",
				timeout: 10,
			},
		],
		PostToolUse: [{ matcher: "Write|Edit|Bash", script: "hooks/post-tool-use/validate.sh", timeout: 30 }],
		// Reminds once per distinct set of edits that a writable checkout has unsubmitted knowledge edits.
		Stop: [{ script: "hooks/stop/remind.sh", timeout: 15 }],
	},
	// Claude Code only (Copilot has no monitors; the build drops it). Polls settle while pull requests are in flight.
	monitors: {
		settle: {
			script: "monitors/settle.sh",
			description: "Watches pull requests okfit submitted to a knowledge repository",
			when: "always",
		},
	},
	mcpServers: {
		// biome-ignore lint/suspicious/noTemplateCurlyInString: pluginfinity placeholder
		mcp: { command: "sh", args: ["${PLUGIN_ROOT}/bin/start-mcp.sh"] },
	},
	lspServers: {
		okfit: {
			command: "sh",
			// biome-ignore lint/suspicious/noTemplateCurlyInString: pluginfinity placeholder
			args: ["${PLUGIN_ROOT}/bin/start-lsp.sh", "--stdio"],
			extensionToLanguage: { ".md": "markdown" },
			diagnostics: true,
		},
	},
	// The minimum CLI the hooks expect (okfit #221), read by the SessionStart hook.
	env: {
		prefix: "OKFIT",
		vars: {
			OKFIT_MIN_CLI_VERSION: {
				default: MIN_CLI_VERSION,
				description: "The oldest @okfit/cli this plugin works with; the SessionStart hook warns below it.",
			},
		},
	},
	// The monitor script runs the bundled settle.mjs beside it; Copilot builds no monitors, so only Claude ships it.
	claude: { files: ["monitors/settle.mjs", "monitors/settle.mjs.LICENSES.txt"] },
	copilot: true,
});
