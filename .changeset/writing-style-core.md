---
"@okfit/core": minor
---

## Features

* `[styles.<name>]` declares a writing style as data: the most words a sentence may hold (`rules.sentence-length`) and phrases to avoid with what to write in place of each (`rules.avoid`). `[bundle] style` selects one. A profile's manifest can declare styles and cannot select one. Core declares none.
* `style-sentence-length` and `style-avoid` report a sentence over the limit and an avoided phrase in a concept, each at its exact range. Both are `off` by default, so a bundle that selects no style reports nothing new.
* A misspelt key of a style, and a `[bundle] style` that names no declared style, is `config-unknown-key`.
* `shape-section-words` is now reported, for a section of a concept that has fewer words than the `min_words` its type's shape sets. Until now the key was read and did nothing.
* `Prose` reads a concept as sentences with a name, their words and their range. `Style` resolves a style, renders its guidance and finds what breaks it. `Facts.Prose` and `Facts.Style` are the facts behind the checks, and are no part of what a profile gets.
