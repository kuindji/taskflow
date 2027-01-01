interface Command {
    binary: string;
    args: string[];
}

/**
 * Gives the backend the priority macOS gives the app's own window. Without it
 * the backend has the same priority as every build and test the agents run, and
 * on a busy Mac the chats wait for those. What the backend starts, agents
 * included, does not inherit it. `taskpolicy` turns into the backend, so the
 * process id, signals and exit code are the backend's.
 */
export function withAppPriority(
    command: Command,
    platform: NodeJS.Platform = process.platform,
): Command {
    if (platform !== "darwin") return command;
    return { binary: "/usr/sbin/taskpolicy", args: ["-a", command.binary, ...command.args] };
}
