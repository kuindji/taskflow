import { dirname } from "path";
import ts from "typescript";

interface LoadedTsconfig {
    tsconfigPath: string;
    compilerOptions: ts.CompilerOptions;
    raw: Record<string, unknown>;
}

/**
 * Find and parse the nearest tsconfig.json for a given file path, using
 * TypeScript's own `findConfigFile` and `readConfigFile`. Always uses the
 * backend's bundled TypeScript so opening an untrusted workspace can never
 * execute arbitrary code from workspace `node_modules/typescript`.
 */
function loadTsconfig(filePath: string): LoadedTsconfig | null {
    const tsconfigPath = ts.findConfigFile(dirname(filePath), ts.sys.fileExists, "tsconfig.json");
    if (!tsconfigPath) return null;

    const configFile = ts.readConfigFile(tsconfigPath, ts.sys.readFile);
    if (configFile.error) return null;

    const configJson = configFile.config as
        { compilerOptions?: Record<string, unknown> } | undefined;

    // Only the options are needed; an empty directory listing keeps TypeScript
    // from expanding `include` globs over the whole project on each request.
    const parsed = ts.parseJsonConfigFileContent(
        configJson,
        { ...ts.sys, readDirectory: () => [] },
        dirname(tsconfigPath),
    );

    return {
        tsconfigPath,
        compilerOptions: parsed.options,
        // A serializable subset of compiler options for Monaco
        raw: configJson?.compilerOptions ?? {},
    };
}

export async function resolveTsconfig(filePath: string): Promise<{
    tsconfigPath: string | null;
    compilerOptions: Record<string, unknown>;
}> {
    const loaded = loadTsconfig(filePath);
    if (!loaded) return { tsconfigPath: null, compilerOptions: {} };
    return { tsconfigPath: loaded.tsconfigPath, compilerOptions: loaded.raw };
}

/**
 * Resolve an import specifier from a source file to an absolute file path.
 * Uses TypeScript's `resolveModuleName` with the nearest tsconfig's compiler options.
 */
export async function resolveImport(
    sourceFilePath: string,
    importSpecifier: string,
): Promise<string | null> {
    const compilerOptions = loadTsconfig(sourceFilePath)?.compilerOptions ?? {};

    const result = ts.resolveModuleName(importSpecifier, sourceFilePath, compilerOptions, ts.sys);

    if (result.resolvedModule) {
        return result.resolvedModule.resolvedFileName;
    }

    return null;
}
