---
"@okfit/mcp": minor
---

## Breaking Changes

* The package exports `ServerLayer` with its options, `MCP_VERSION`, `McpToolError`, `Remediation`, and the schemas of what its tools take and answer. The toolkit, the tool handlers, the resources, the concept registry, `SERVER_INSTRUCTIONS` and `toConceptSummary` are internal.
