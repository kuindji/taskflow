import { MSG } from "../constants";
import type { GitBranch } from "../types/git";
import { formatRelativeTimeInWords } from "./relative-time";
import { isUnsupportedRequest } from "./unsupported-request";

/** The branches a task can start on whose name has `search` in it. */
export function freeBranches(branches: GitBranch[], search: string): GitBranch[] {
    const query = search.trim().toLowerCase();
    return branches.filter(
        (branch) => branch.hold === null && branch.name.toLowerCase().includes(query),
    );
}

/** "local, 2 months ago"; "origin" is for a branch without a local copy. */
export function branchPlaceAndAge(branch: GitBranch): string {
    return `${branch.local ? "local" : "origin"}, ${formatRelativeTimeInWords(branch.committedAt)}`;
}

/**
 * An older machine would ignore the branch of a create request and make a new one. It doesn't
 * know the list of branches either, so `askBranches`, which asks for that, tells.
 */
export async function requireExistingBranches(askBranches: () => Promise<unknown>): Promise<void> {
    try {
        await askBranches();
    } catch (error) {
        if (!isUnsupportedRequest(error, MSG.GIT_BRANCHES)) throw error;
        throw new Error("Update Taskflow on this machine to use an existing branch.", {
            cause: error,
        });
    }
}
