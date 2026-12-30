# Sample texts for a router, by the shape of the bundle set

There is no fixed list of shapes. These five are common, and projects mix them. Take the sentences that are true of the project in front of you, and leave the rest. The names here are invented: `acme/shop` is the project, and `acme/kb` is a repository that other projects mount too, as a checkout named `kb` of kind `clone`. What the samples say of their bundles is invented as well: never copy a fact from here.

## One local bundle

The project's knowledge is in its own repository. The router needs the place and the areas, not a rule for choosing.

```markdown
## Knowledge

What we know about this project is in `okf/`. Start at `okf/index.md`.

- Why something is built the way it is: `okf/decisions/`.
- How to do a task that repeats: `okf/runbooks/`.
```

## A local bundle beside shared ones

The question an agent has is "mine or shared?", so answer that first.

```markdown
## Knowledge

| Bundle | Holds | Start at |
| --- | --- | --- |
| `okf` | What is true of this shop only | `okf/index.md` |
| `design` | The design system of every Acme product | `bundles/kb/bundles/design/index.md` |

A new page goes in `okf` when only this repository would make it wrong, and in `design` when another product needs it too.

The shared bundles come from `acme/kb`: get them with `okfit bundles mount kb`. Send a change to them with `okfit bundles submit kb --topic <topic> --title "<title>"`, after the code it describes has merged.
```

## Several local bundles

One repository holds a bundle for each domain, team or audience. Say what separates them, because the names seldom do.

```markdown
## Knowledge

- `docs/api/index.md` (bundle `api`) is the contract that our customers rely on.
- `docs/ops/index.md` (bundle `ops`) is how we run the service. Customers never read it.

Name the bundle to read or write a page: `okfit query get <id> --bundle api`.

A page that a customer may read goes in `api`. A page with a host name, an alert or a person on call goes in `ops`.
```

## Only shared bundles

The project has no bundle of its own, so a call to read or write a page names one. Say which bundle is about this repository, because nothing else does. When none is, say where such a page goes, or that the agent must ask.

```markdown
## Knowledge

The pages about this repository are the bundle `shop` of `acme/kb`. Get them with `okfit bundles mount kb`, and start at `bundles/kb/bundles/shop/index.md`. Name the bundle to read or write a page: `okfit query get <id> --bundle shop`.

- `shop`: this repository.
- `ops`: how the services of every team are run and repaired.

A page goes in the bundle of the repository whose work would make it wrong. What affects several repositories goes in `ops`.
```

## Read-only bundles of other code repositories

The project reads what another repository knows about itself. Nothing is written there.

```markdown
## Knowledge

`bundles/payments` is what the payments service says about itself. Read its `interfaces/` before you change a call to it. It is read-only here: report a mistake or a missing page in `acme/payments`, and do not copy its pages into `okf/`.
```
