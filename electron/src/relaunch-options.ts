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
    // An AppImage runs from a mount that goes away with the app.
    return env.APPIMAGE ? { args, execPath: env.APPIMAGE } : { args };
}

export { relaunchOptions, UPDATE_INSTALL_FAILED_ARG };
