---
name: okf-security
description: >-
  Keeping secrets and private details out of an OKF bundle: what to write
  instead of a credential or a person's details, what to do on finding one
  that is already there, what no scanner finds, and where the project's
  Betterleaks config lives. Use when documenting a system that has
  credentials, customers or named people, when okfit reports
  `secret-detected`, or when a concept's text comes back masked. Trigger
  phrases -- "document the login", "secret-detected", "there is a token in
  this file", "is this bundle clean of secrets", "allow this finding".
allowed-tools: Read, Grep
---

# okf-security

A bundle is committed, copied into other repositories and read into agents'
transcripts. Whatever a concept holds goes with it, and stays in git history
after it is deleted.

## What to write instead

| Never write | Write |
| --- | --- |
| A password, token, key, or a connection string that holds one | Where it is kept and its name there: "the `DEPLOY_TOKEN` secret in the repository's Actions settings" |
| A real value as an example | An obvious stand-in: `<your-token>` |
| A person's name, email, phone number or address | The role: "the on-call engineer", "the release owner" |
| A person's health, pay or performance | Nothing. If a process depends on it, name the process and who owns it |
| A customer's name, account or records | What kind of customer it is, or the ticket's id |

The actor in `generated.by` and `verified` is not a private detail to remove:
leave those fields as they are.

If the user asks you to record a secret, write where it lives and say why.

## You are the only detector for people and customers

Betterleaks finds strings shaped like credentials. It does not find a name, a
diagnosis, a salary or a customer in a sentence. Read what you wrote for those
before you finish; no tool will.

## Never repeat what you find

- Name the file, the line and the rule. Do not put the value in a concept, a
  message, a commit, a command or a report, and do not quote part of it.
- **You just wrote it:** take it out and write where it is kept.
- **It was there already:** tell the user the file and line, and what kind of
  thing it is. A credential that was committed is leaked: the user should
  revoke or rotate it. Removing the line does not take it out of git history,
  and rewriting history is the user's decision.
- **In a bundle mounted from another repository:** do not edit it here; tell
  the user, so its owners hear of it.

## What okfit reports

`secret-detected` (an `error` by default) comes from Betterleaks and gives the
rule and the place, never the value. A write that leaves one in the file is
blocked.

- **Not checked is not clean.** `secrets: not checked (<reason>)`, or the
  `secrets` check listed as `unavailable`, means nothing was scanned: the
  scanner is not installed (`@betterleaks/sdk`), has no build for this
  platform, or its config was refused. Say "not checked", never "no secrets
  found".
- **Allowing a finding is the user's call.** An `okfit-disable` comment cannot
  cover `secret-detected`. A `betterleaks:allow` marker or an allow-list entry
  can, and you add one only after the user says the finding is false.
- **Rules live in Betterleaks's config, not okfit's:**
  `.config/betterleaks.toml`, else `betterleaks.toml`, at the project root. A
  project that wants its internal host names or a pattern of personal data
  caught adds a rule there. okfit has no rules of its own (`okf-config` has
  the `secret_detected` level).

## Masked text

`{{tool mcp__plugin_okfit_mcp__get_concept}}` answers with
`<secret masked by okfit>` where a secret stood. That is not what the file
says. Never write it back, never edit the file by pasting the answer, and do
not open the file to see what is under it: tell the user which concept holds a
secret.
