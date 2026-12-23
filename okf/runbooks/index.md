# Runbook

* [Mount bundles in CI](mount-bundles-in-ci.md) - Give a CI job git access to the repositories whose bundles a project mounts, run okfit bundles mount, then okfit validate; a job without access sees the mounts as unavailable, exits 0 and validates what is present.
* [Publish the VS Code extension](publish-vscode-extension.md) - Cut a release of @okfit/vscode-extension and confirm it reaches the Visual Studio Marketplace, Open VSX and the GitHub release.
* [Run a review agent in CI over mounted bundles](review-agents-in-ci.md) - Choose which bundles a pull request review agent may read, mount only those with a read-only token, take the token away before the agent starts, and have the agent work without a bundle that is not mounted and say so.
