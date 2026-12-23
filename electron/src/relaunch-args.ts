/** Tells the next start that the update it follows couldn't be installed. */
const UPDATE_INSTALL_FAILED_ARG = "--update-install-failed";

/** The arguments for the next start. The one above is meant for a single start. */
function relaunchArgs(argv: readonly string[], installFailed: boolean): string[] {
    const args = argv.slice(1).filter((arg) => arg !== UPDATE_INSTALL_FAILED_ARG);
    return installFailed ? [...args, UPDATE_INSTALL_FAILED_ARG] : args;
}

export { relaunchArgs, UPDATE_INSTALL_FAILED_ARG };
