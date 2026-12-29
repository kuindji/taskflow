/** The title of a task on an existing branch that was given none: "task/fix-login" -> "fix-login". */
export function branchTaskTitle(branch: string): string {
    return branch.replace(/^task\//, "");
}
