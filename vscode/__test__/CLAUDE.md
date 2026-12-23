# Test Directory

The root `vitest.config.ts` lists this package as a Vitest project. Tests live here in
`__test__/`, not co-located in `src/` or `server/`.

## Directory Structure

```text
__test__/
  assert-version.test.ts  # lib/assert-version.sh's tag-vs-package.json version check
  bundle-tree.test.ts     # buildTree over declared bundles (read-only, not mounted, invalid), context values,
                           # readOnlyReasonFor, and the status item naming the bundle as plain text
  commands.test.ts        # the edit commands refuse a read-only bundle and Copy Mount Command, over a fake `vscode`
  debounce.test.ts        # createDebouncer's trailing-edge coalescing, with fake timers
  extension.test.ts       # the activation over fakes of `vscode`, `reactive-vscode` and the started client: what only
                           # `extension.ts` wires (okfit.isConcept follows the active editor)
  manifest.test.ts        # Marketplace-manifest field and packaging assertions
  mount-command.test.ts   # mountCommandFrom withholds every name that is not one the config accepts
  next-candidate.test.ts  # nextCandidate's keep/try-next decision
  notify.test.ts          # no file but src/notify.ts raises a notification
  provider.test.ts        # ConceptsProvider over a fake `vscode` and client: icons, context values, the capability, a failed okfit/bundles
  resolve-server.test.ts  # resolveServer's candidate-list priority order, including the
                           # minServerVersion gate on workspace candidates, and outdatedNotice
  save-after-apply.test.ts # saveAfterApply's save-or-skip decision, with a fake document
  server-commands.test.ts # commandSupport's context keys per advertised command list, and
                           # runRefresh's no-server, unsupported and failed-request paths
  serial-queue.test.ts    # createSerialQueue's run/dispose serialization
  server-version.test.ts  # readWorkspaceServerVersion's pnpm-layout reader paths (direct,
                           # @okfit/plugin nested, .pnpm sibling, unresolvable bin, malformed json)
  status-model.test.ts    # statusFor's Language Status item text/detail/severity
  status-picks.test.ts    # statusPicks and conceptUriFrom
  tree-model.test.ts      # tree node shape helpers for the OKF Concepts view
  wire.test.ts            # src/tree/wire.ts's copied interfaces against the server's source, member by member
  client.test.ts          # startClient over a fake `vscode` and `vscode-languageclient/node` (vi.mock): the bundled server only,
                           # told `workspaceTrusted: false`, while the workspace is untrusted; trust is re-read on every start
  node-on-path.test.ts    # findNodeOnPath: absolute entries only, nothing inside a workspace folder (own, real or directory path), Windows
  grant-action.test.ts    # the allow-list of two commands, and no action untrusted or for any other remedy
  grant-terminal.test.ts  # the quick fix and its command over a fake `vscode`: fixed text typed, no Enter, trusted only, arguments re-checked
  workspace-trust.test.ts # initializationOptionsOf, restartOnTrustGrant over a fake host, and the `untrustedWorkspaces: limited`
                           # manifest declaration with its `restrictedConfigurations`
```

## Rules

- **A tag comes from the file, not its name.** A `*.e2e.test.ts` or
  `*.int.test.ts` file starts with a `@module-tag e2e` or `@module-tag int`
  comment. Without it the tests fall back to the five-second timeout and, for
  e2e, lose the CI retries. Keep the suffix and the comment in step.
- **Never put test files in `src/` or `server/`.** All tests belong in
  `__test__/`.
- **Never inline large test data in test files.** Extract it to a
  `fixtures/` directory once one is needed.
