---
"@okfit/engine": patch
---

## Maintenance

* `YamlFrontmatter` is imported from `@effected/markdown/yaml`, where the codec moved in `@effected/markdown` 0.40
* Failure text for kit errors that carry command output now renders through the kit's `ErrorText.withOutput`. The text consumers see is unchanged.
