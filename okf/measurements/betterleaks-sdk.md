---
type: Measurement
title: The Betterleaks SDK scans this bundle in about 20 ms after a start of about 260 ms, with no network
description: Time, memory, network use and failure behaviour of @betterleaks/sdk 2.0.3 over the 149 files of okf/ on Linux, measured before the secrets check was built.
x-okfit-justifies:
  - ../decisions/secrets-through-betterleaks.md
tags:
  - performance
  - security
sources:
  - resource: "npm:@betterleaks/sdk"
    title: The package measured, at 2.0.3.
status: draft
generated:
  by: okfit/claude-code
  at: 2026-12-23T18:06:58Z
stale_after: 2027-06-23T00:00:00Z
x-okfit-integrity:
  generated:
    body: ae58f2c32bbb76b6
---

# The Betterleaks SDK scans this bundle in about 20 ms after a start of about 260 ms, with no network

Measured on 2026-12-23 with `@betterleaks/sdk` 2.0.3 on linux-arm64, Node 26, in a container with 4 CPUs and no network,
over the 149 files of `okf/` (1.4 MB) with the built-in rules. It found nothing there.

| What | Result |
| --- | --- |
| Build a scanner | 240 to 280 ms, off the JavaScript thread |
| Scan one document | p50 0.11 ms, p95 0.41 ms |
| Scan the whole bundle | about 20 ms |
| Memory added | about 83 MB |
| Size on disk | 48.8 MB |
| Sockets opened, `validate` off | none (`strace`) |
| Sockets opened, `validate` on | it looks up the provider (the control) |

## What it showed

- **A scanner is worth keeping, and not worth making early.** The start costs more than the scan, so the engine makes one per
  config, when it first validates a bundle that has the check on, and keeps it.
- **Positions** are one-based lines and UTF-8 byte columns, end included. They hold for CRLF, a byte order mark, emoji and a
  private key over several lines.
- **A document over a limit fails whole**, with no findings: 8 MiB, or too many findings.
- **`[extend] path` is resolved from the working directory of the process**, so okfit makes it absolute from the project root.
- **A config that has no rule and extends nothing finds nothing and says nothing**, so okfit reports it as having no rules.
- **There is no macOS build at this version**, so none of this was measured there.
