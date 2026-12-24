import { posix } from "node:path";

const { basename, dirname, relative } = posix;

const MAX_LENGTH = 60;
const INTERPRETER = /^(?:node|bun|deno|ruby|python)[\d.]*$/i;
/** Interpreter options whose value is the next argument. */
const OPTIONS_WITH_VALUE = new Set([
    "-r",
    "--require",
    "--import",
    "--loader",
    "--experimental-loader",
    "--preload",
    "--env-file",
    "-C",
    "--cwd",
    "--filter",
    "-F",
    "-W",
    "-X",
    "-c",
    "--config",
    "--conditions",
    "-d",
    "--define",
    "--title",
    "--inspect-port",
]);

const isOption = (argument: string) => argument.startsWith("-");
const isAssignment = (argument: string) => /^[\w.-]+=/.test(argument);

/** Some programs replace their arguments with one title, such as npm's "npm run dev". */
function splitTitle(argv: string[]): string[] {
    const [first = "", ...rest] = argv;
    const isTitle = first.includes(" ") && !first.startsWith("/") && rest.every((arg) => !arg);
    return isTitle ? first.split(/\s+/).filter(Boolean) : argv;
}

/** Whether code follows, which can hold anything. Short options can be joined, as in `-pe`. */
function isCodeOption(program: string, option: string): boolean {
    if (/^--(?:eval|print)(?:=|$)/.test(option)) return true;
    return (program.startsWith("python") ? /^-[a-z]*c/i : /^-[a-z]*[ep]/i).test(option);
}

function programName(path: string): string {
    // A title can hold everything the program was given.
    const [bare] = path.split(/\s+(?=-|[\w.-]+=|\S*:\/\/)/);
    const name = basename(bare)
        .replace(/^-/, "")
        .replace(/\.exe$/i, "");
    return INTERPRETER.test(name) ? name.toLowerCase() : name;
}

/** The tool a script belongs to, when that says more than the interpreter running it. */
function toolName(script: string): string | undefined {
    const packaged = /(?:^|.*\/)node_modules\/(?:\.bin\/)?(@[^/]+\/[^/]+|[^/]+)/.exec(script);
    if (packaged) return packaged[1];
    return basename(dirname(script)) === "bin" ? basename(script) : undefined;
}

/**
 * The program's name and its arguments up to the first option or `NAME=value`, as given. They can
 * hold an address with a password: only `describeCommand` is fit to be shown.
 */
function plainArguments(argv: string[]): string[] {
    const [path, ...rest] = splitTitle(argv);
    const program = path ? programName(path) : "";
    if (!program) return [];

    const words = [program];
    let next = 0;
    if (INTERPRETER.test(program)) {
        const skipOptions = () => {
            while (
                next < rest.length &&
                isOption(rest[next]) &&
                !isCodeOption(program, rest[next])
            ) {
                if (program.startsWith("python") && rest[next] === "-m") return;
                next += OPTIONS_WITH_VALUE.has(rest[next]) ? 2 : 1;
            }
        };
        skipOptions();
        if (rest[next] === "-m") {
            words.push(...rest.slice(next, next + 2));
            next += 2;
        } else {
            if (rest[next] === "run") {
                words.push("run");
                next += 1;
                skipOptions();
            }
            const script = rest[next];
            const tool = script && !isOption(script) ? toolName(script) : undefined;
            if (tool) {
                words.splice(0, words.length, tool);
                next += 1;
            }
        }
    }
    if (program === "deno" && rest[next] === "eval") return [program, "eval"];
    for (const argument of rest.slice(next)) {
        if (isOption(argument) || isAssignment(argument)) break;
        if (argument) words.push(argument);
    }
    return words;
}

/** An address without the parts that can hold a password or a key: scheme and host only. */
function shortenAddress(address: string): string {
    const parts = /^([a-z][\w+.-]*:\/\/)([^/?#]*)/i.exec(address);
    if (!parts) return "";
    const host = parts[2].slice(parts[2].lastIndexOf("@") + 1);
    // Not a plain host: a password with a slash in it was cut in the middle.
    const plain = /^([\w.-]+|\[[\da-f:.]+\])(?::\d*)?$/i.exec(host);
    return parts[1] + (plain ? plain[1] : "");
}

function shortenArgument(argument: string, folder: string | undefined): string {
    const [text] = argument.trim().split(/\s/);
    // A whole command in one argument, which can begin with a value for its environment.
    if (text !== argument.trim() && text.includes("=")) return "";
    if (text.includes("://")) return shortenAddress(text);
    const [bare] = text.split(/[?#]/);
    if (bare.startsWith("/")) return shortenPath(bare, folder);
    // `user:password@host`, but not a package such as `npm:vite@5`.
    return /^(?:npm|jsr):/.test(bare) ? bare : bare.replace(/^[^@]*:.*@/, "");
}

function shortenPath(path: string, folder: string | undefined): string {
    const inside = folder && folder !== "/" ? pathInside(path, folder) : undefined;
    return inside || basename(path);
}

/** The path below `folder`, empty for the folder itself; undefined outside it. */
function pathInside(path: string, folder: string): string | undefined {
    const rest = relative(folder, path);
    return rest === ".." || rest.startsWith("../") ? undefined : rest;
}

/** What the list calls a server. Shows no options, code or address details: they can hold keys. */
function describeCommand(argv: string[], cwd: string | undefined): string {
    const text = plainArguments(argv)
        .map((word, index) => (index === 0 ? word : shortenArgument(word, cwd)))
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
    const characters = Array.from(text || "Unknown command");
    return characters.length > MAX_LENGTH
        ? `${characters.slice(0, MAX_LENGTH - 1).join("")}…`
        : characters.join("");
}

/** The folder relative to the root it is in; undefined for that root itself. */
function describeFolder(cwd: string, roots: string[], home: string): string | undefined {
    const below = roots
        .map((root) => pathInside(cwd, root))
        .filter((path) => path !== undefined)
        .sort((a, b) => a.length - b.length);
    if (below.length > 0) return below[0] || undefined;
    const inHome = pathInside(cwd, home);
    if (inHome === undefined) return cwd;
    return inHome ? `~/${inHome}` : "~";
}

export { describeCommand, describeFolder, OPTIONS_WITH_VALUE, plainArguments };
