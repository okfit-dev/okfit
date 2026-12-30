---
"@okfit/profiles": minor
---

## Features

### `plain` has 44 rules

The writing style `plain` had four phrases to avoid and a sentence limit. It now has 44 rules in seven groups, each with a reason and an example. It is okfit's own advice and follows no published standard. No profile selects it, so nothing changes until a bundle has `style = "plain"`.

A bundle that selects it gets new findings:

* `warn` for a word or a phrase with a plainer one, such as `utilize`, `prior to`, `e.g.` and `and/or`
* `info` for a paragraph of more than eight sentences, and for "since" after a comma
* `info` for a sentence of more than 40 words, as before, where a text in parentheses now counts as one word

The other rules only advise: `okfit style --word <text>` shows them and `okfit validate` does not. To remove or change a rule, extend `okfit/plain` in a style of your own plugin.
