## Task commands
`taskflow-cli task list` List all tasks in the current project
`taskflow-cli task list-archived` List all archived tasks
`taskflow-cli task create "Fix login timeout bug"` Create task
`taskflow-cli task create "Investigate memory leak" --title "Memory leak in auth service"`
`taskflow-cli task create "Feature branch work" --worktree` Create task with worktree enabled
`taskflow-cli task create "Feature branch work" --worktree --init "bun install"` Create task with worktree and run init command
`taskflow-cli task create --branch <name>` Create task in a worktree on an existing local or `origin` branch. The description can be left out, and `--init`, `--title` work as usual. Refused when the branch is unknown, is the base branch, or already has a task or a worktree
`taskflow-cli task create "Write the migration" --subtask` Create a subtask of the current task (needs task context)
`taskflow-cli task create "Write the migration" --parent <taskId>` Create a subtask of the given task, in that task's project

`task create` makes a top-level task in the current project unless `--subtask` or `--parent` is given. The two cannot be combined, a subtask cannot have subtasks of its own, and `--worktree` and `--branch` are not allowed for a subtask (it shares its parent's worktree).

When running in task context, the following commands work as is. Inside a session, the task context is the session's current owner, so it follows a session moved with `session move`. When not running in task context (TASKFLOW_TASK_ID env variable is not available), the following commands require `--task <id>` before any command: `taskflow-cli --task <id> command`. This applies to agent and session commands as well.

`taskflow-cli task` Get task info. `task.attributes` is the task's own attributes; `resolvedAttributes` is the effective set after inheriting from the project and the parent task (see the attribute commands doc).
`taskflow-cli task update --title "New title"` Update task title
`taskflow-cli task update --description "New desc"` Update task description
`taskflow-cli task update --notes "Some notes"` Replace task notes
`taskflow-cli task update --pin` Pin task
`taskflow-cli task update --unpin` Unpin task
`taskflow-cli task archive` Archive the current task
`taskflow-cli task unarchive` Unarchive the current task
`taskflow-cli task delete` Delete the current task
`taskflow-cli task delete --delete-worktree` Delete task, its worktree and its local branch
`taskflow-cli task delete --delete-worktree --keep-branch` Delete task and its worktree, keep the branch
`taskflow-cli task worktree --disable` Disable worktree mode for a task. (removes the worktree from disk, and deletes the local branch; refused while the branch is unmerged or the worktree has uncommitted changes)
`taskflow-cli log info "discovered X"` Log info
`taskflow-cli log warning "potential issue with Y"` Log warning
`taskflow-cli log error "failed to do Z"` Log error
`taskflow-cli log commit "fix: resolve race condition" --hash abc123` Log commit
`taskflow-cli log file "path/to/file"` Log edited file