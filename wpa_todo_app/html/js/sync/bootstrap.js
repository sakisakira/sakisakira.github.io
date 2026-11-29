// First-time connection inspection and safe sequential repository bootstrap (spec 6.5).

import { createInitialGroupsData, serializeGroupsJson } from "../domain/groups.js";
import { serializeTaskDocument } from "../domain/markdown.js";

/**
 * Inspect a configured remote repository to determine whether ToDo data is already initialized.
 * Never writes anything automatically to prevent accidental commits to unrelated repositories.
 * @param {ReturnType<import("./githubClient.js").createGitHubStorageClient>} client
 */
export async function inspectRepositoryState(client) {
  const repoInfo = await client.checkRepository();
  const tree = await client.getTree();

  if (tree.status === "empty_or_missing_branch") {
    return {
      state: /** @type {"uninitialized"} */ ("uninitialized"),
      reason: /** @type {"empty_repository"} */ ("empty_repository"),
      repoInfo,
      tree: null,
    };
  }

  const hasGroupsJson = tree.entries.some(
    (entry) => entry.type === "blob" && entry.path === "groups.json",
  );

  if (!hasGroupsJson) {
    return {
      state: /** @type {"uninitialized"} */ ("uninitialized"),
      reason: /** @type {"missing_groups_json"} */ ("missing_groups_json"),
      repoInfo,
      tree,
    };
  }

  return {
    state: /** @type {"initialized"} */ ("initialized"),
    reason: null,
    repoInfo,
    tree,
  };
}

/**
 * Sequentially create the initial ToDo repository files after explicit user confirmation:
 * 1) tasks/0001_inbox.md
 * 2) groups.json
 * archive/ and assets/ are intentionally created lazily on first archive/image push.
 * @param {ReturnType<import("./githubClient.js").createGitHubStorageClient>} client
 */
export async function initializeRemoteRepository(client) {
  const groupsData = createInitialGroupsData();
  const inboxEntry = groupsData.groups[0];
  const inboxMarkdown = serializeTaskDocument({
    title: inboxEntry.name,
    sections: [{ type: "main", heading: null, tasks: [] }],
  });

  // Step 1: Create tasks/0001_inbox.md first (also creates default branch on an empty repo).
  const inboxResult = await client.putFileText(inboxEntry.file, inboxMarkdown, {
    message: `init: create ${inboxEntry.file} (${inboxEntry.name})`,
  });

  // Step 2: Sequentially create groups.json.
  const groupsJsonText = serializeGroupsJson(groupsData);
  const groupsResult = await client.putFileText("groups.json", groupsJsonText, {
    message: "init: create groups.json",
  });

  return {
    groupsData,
    inboxMarkdown,
    inboxSha: inboxResult.sha,
    groupsSha: groupsResult.sha,
  };
}
