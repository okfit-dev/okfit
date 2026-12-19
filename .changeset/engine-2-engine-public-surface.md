---
"@okfit/engine": minor
---

## Breaking Changes

### The public surface is trimmed by 89 names

`@okfit/engine` no longer exports 89 names that nothing else in the okfit packages imported. The barrel now holds what the CLI, the MCP server, the language server and the plugin use. If your code imports one of the names below, it stops compiling on upgrade.

* **Check and config plumbing:** `CheckLastRun`, `buildConfigLayer`, `DEFAULT_PROFILE_NAME`, `placeOwnBundle` and its type `OwnBundlePlacement`, `escapesBundle`, `escapesRoot`, the type `LinkClassification`
* **Declare and init helpers:** `DeclareCheckoutCode`, `RESERVED_CHECKOUT_NAMES`, `LOCAL_CONFIG_IGNORE_COMMENT`, `KNOWLEDGE_REPO_CONFIG`, `TargetFailure`
* **Reference, move and overlay internals:** `ExternalReferences`, `ReferenceCheck`, `ReferenceState`, `referencesOf`, `rewriteReference`, `readMarkdownSources`, `OverlayDocuments`, `layerOverlayFileSystem`, `makeOverlayFileSystem`, `withFallbackRange`, and the types `ExternalReferencesShape`, `Reference`, `ReferenceSource`, `UnlocatableReference`, `MarkdownSources`, `OverlayDocument`, `OverlayDocumentsShape`
* **Envelope parts and helpers:** `ContextBundleEnvelope`, `ContextCheckoutEnvelope`, `ContextField`, `ContextFieldValue`, `DistributionField`, `GraphCrossEdgeEnvelope`, `GraphEdgeEnvelope`, `GraphNodeEnvelope`, `GraphSummary`, `graphEnvelope`, `JsonSummary`, `SetDiagnosticsField`, `json`, `StaleSummary`, `staleSetEnvelope`, `SyncBundleEnvelope`, `SyncModeEnvelope`, `tally`, `diagnosticsOf`, and the types `Tally`, `BundlesCheckout`, `BundlesCheckoutGit`
* **Submit internals:** `ReplayConflict`, `branchFor`, `checkRules`, `classify`, `collectEdits`, `matchesNeedsApproval`, `policyOf`, `readRules`, `resolveSigning`, `resolveToken`, `verifyTree`, `withReplayTree`, and the types `CheckoutEdits`, `PullRequestStanding`, `PullRequestState`, `RulesCheck`, `RulesMismatch`, `RulesSummary`, `SettleStanding`, `Signing`, `SubmitPolicy`
* **Verify and graph internals:** `migrationFindings`, `refusedCheckoutFinding`, `runGraph`, `notCurrentAt`, `notCurrentDetail`, `resolveBatchTypes`, `selectAttestable`, `selectPickerCandidates`, `selectStaleCandidates`, and the types `GraphRunOptions`, `GraphRunResult`, `AttestableSelection`, `DriftInspection`, `RevokeResult`, `VerifyBatchResult`, `VerifyResult`

**Migration:** none of these has a replacement under the same name, and they are not public API from here on. The set-level entry points `runSetGraph` and `graphSetEnvelope` stay exported. A result type you named (`VerifyResult`, `RevokeResult`, `VerifyBatchResult`) can be taken from the return type of the function that produces it. If you depend on another name in the list, open an issue so it can be exported on purpose.

### `contextEnvelope` requires `checks` and `configStates`

`contextEnvelope` used to treat a missing `checks` or `configStates` as an empty list. Both are now required inputs. Pass `describeChecks(...)` and `describeConfigStates(...)` for a bundle you describe, or `[]` for an envelope that describes no loadable bundle.

**Migration:** add `checks: []` and `configStates: []` to a call that omitted them; the envelope is the same as before.
