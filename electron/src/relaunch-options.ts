/** Tells the next start that the update it follows couldn't be installed. */
const UPDATE_INSTALL_FAILED_ARG = "--update-install-failed";

/** How to start the app again. The argument above is meant for a single start. */
function relaunchOptions(
    argv: readonly string[],
    env: Readonly<Record<string, string | undefined>>,
    installFailed: boolean,
): { args: string[]; execPath?: string } {
    const args = argv.slice(1).filter((arg) => arg !== UPDATE_INSTALL_FAILED_ARG);
    if (installFailed) args.push(UPDATE_INSTALL_FAILED_ARG);
    // An AppImage and a portable Windows build run from a copy that goes away with the app.
    const execPath = env.APPIMAGE ?? env.PORTABLE_EXECUTABLE_FILE;
    return execPath ? { args, execPath } : { args };
}

export { relaunchOptions, UPDATE_INSTALL_FAILED_ARG };
