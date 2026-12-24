// A test-owned `node --import` preload: answers the few GitHub API calls `okfit bundles submit` and `settle` make about
// one open pull request that conflicts with its base, in place of the global `fetch`, so a run of the built bin never reaches the network. The pull
// request is #1 of the branch named by OKFIT_TEST_PR_BRANCH, its head whatever the bare repository
// OKFIT_TEST_REMOTE holds there now. OKFIT_TEST_PR_TITLE names the file its title is kept in. Any other call is a 404.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const {
	OKFIT_TEST_REMOTE: remote = "",
	OKFIT_TEST_PR_BRANCH: branch = "",
	OKFIT_TEST_PR_TITLE: titleFile = "",
} = process.env;

/** The branch's commit, or all zeros once it is deleted. */
const tip = (name) => {
	try {
		return execFileSync("git", ["-C", remote, "rev-parse", "--verify", "-q", `refs/heads/${name}`], {
			encoding: "utf8",
		}).trim();
	} catch {
		return "0".repeat(40);
	}
};

const pull = () => {
	const repo = { id: 1, name: "kb", owner: { login: "acme" } };
	return {
		number: 1,
		node_id: "PR_1",
		html_url: "https://github.com/acme/kb/pull/1",
		title: readFileSync(titleFile, "utf8"),
		state: "open",
		draft: false,
		merged: false,
		merged_at: null,
		head: { ref: branch, sha: tip(branch), repo },
		base: { ref: "main", sha: tip("main"), repo },
		user: { login: "someone" },
	};
};

const answer = (method, path, body) => {
	if (path === "/graphql") {
		const state = {
			number: 1,
			reviewDecision: null,
			mergeStateStatus: "DIRTY",
			autoMergeRequest: null,
			mergeQueueEntry: null,
		};
		return { data: { repository: { pullRequest: state }, nodes: [state] } };
	}
	if (path === "/repos/acme/kb/pulls/1") {
		if (method === "PATCH" && typeof body.title === "string") writeFileSync(titleFile, body.title);
		return pull();
	}
	if (path === "/repos/acme/kb/pulls") return [pull()];
	if (path.startsWith("/repos/acme/kb/rules/branches/")) return [];
	return undefined;
};

globalThis.fetch = async (input, init) => {
	const request = new Request(input, init);
	const text = await request.text();
	const found = answer(request.method, new URL(request.url).pathname, text === "" ? {} : JSON.parse(text));
	return Response.json(found ?? { message: "Not Found" }, { status: found === undefined ? 404 : 200 });
};
