import * as monaco from "monaco-editor";
import { MSG } from "@taskflow/shared";
import type { TsResolveTsconfigResponse, TsResolveImportResponse } from "@taskflow/shared";
import { sendRequest as sendRequestTo } from "@/lib/connection-registry";
import { getLanguage } from "@/lib/editor-language";
import { registerBackendReset } from "@/stores/store-reset";
import { backendFromModelUri, modelUriFor, pathFromModelUri } from "@/components/panes/editor-uri";

const TS_LANGUAGES = new Set(["typescript", "javascript"]);

interface TsconfigCache {
    /** Directory → tsconfig path (avoids repeated backend calls) */
    tsconfigByDir: Map<string, string | null>;
    /** Tsconfig path → compiler options (avoids re-fetching when switching between zones) */
    optionsByTsconfig: Map<string, Record<string, unknown>>;
}

/** Per machine: one directory path names a different tsconfig on each. */
const tsconfigCaches = new Map<string, TsconfigCache>();

/** The machine and tsconfig path whose options Monaco currently holds */
let activeTsconfig: { backendId: string; path: string | null } | undefined;

registerBackendReset("tsconfig-cache", (backendId) => {
    tsconfigCaches.delete(backendId);
    if (activeTsconfig?.backendId === backendId) activeTsconfig = undefined;
});

function tsconfigCacheFor(backendId: string): TsconfigCache {
    let cache = tsconfigCaches.get(backendId);
    if (!cache) {
        cache = { tsconfigByDir: new Map(), optionsByTsconfig: new Map() };
        tsconfigCaches.set(backendId, cache);
    }
    return cache;
}

function isActiveTsconfig(backendId: string, path: string | null): boolean {
    return activeTsconfig?.backendId === backendId && activeTsconfig.path === path;
}

function buildMonacoOpts(
    opts: Record<string, unknown>,
): monaco.languages.typescript.CompilerOptions {
    const monacoOpts: monaco.languages.typescript.CompilerOptions = {
        allowJs: true,
        allowNonTsExtensions: true,
        esModuleInterop: true,
        jsx: monaco.languages.typescript.JsxEmit.ReactJSX,
        target: monaco.languages.typescript.ScriptTarget.ESNext,
        module: monaco.languages.typescript.ModuleKind.ESNext,
        moduleResolution: monaco.languages.typescript.ModuleResolutionKind.NodeJs,
    };

    if (typeof opts.baseUrl === "string") monacoOpts.baseUrl = opts.baseUrl;
    if (typeof opts.strict === "boolean") monacoOpts.strict = opts.strict;
    if (typeof opts.rootDir === "string") monacoOpts.rootDir = opts.rootDir;
    if (Array.isArray(opts.rootDirs)) monacoOpts.rootDirs = opts.rootDirs;
    if (opts.paths !== null && typeof opts.paths === "object" && !Array.isArray(opts.paths)) {
        monacoOpts.paths = opts.paths as Record<string, string[]>;
    }

    return monacoOpts;
}

function applyCompilerOptions(opts: Record<string, unknown>): void {
    const monacoOpts = buildMonacoOpts(opts);
    monaco.languages.typescript.typescriptDefaults.setCompilerOptions(monacoOpts);
    monaco.languages.typescript.javascriptDefaults.setCompilerOptions(monacoOpts);
}

/**
 * Sync Monaco's TypeScript compiler options with the nearest tsconfig for the given file.
 * Only calls the backend if the file's directory hasn't been seen before on that machine.
 */
async function syncCompilerOptions(backendId: string, filePath: string): Promise<void> {
    const dir = filePath.substring(0, filePath.lastIndexOf("/"));
    const cache = tsconfigCacheFor(backendId);

    // Check if we've already resolved this directory
    const cachedPath = cache.tsconfigByDir.get(dir);
    if (cachedPath !== undefined) {
        if (isActiveTsconfig(backendId, cachedPath)) return;
        // Different tsconfig — apply cached options if available
        activeTsconfig = { backendId, path: cachedPath };
        if (cachedPath !== null) {
            const cachedOpts = cache.optionsByTsconfig.get(cachedPath);
            if (cachedOpts) {
                applyCompilerOptions(cachedOpts);
                return;
            }
        }
    }

    let result: TsResolveTsconfigResponse;
    try {
        result = await sendRequestTo<TsResolveTsconfigResponse>(
            backendId,
            MSG.TS_RESOLVE_TSCONFIG,
            { filePath },
        );
    } catch {
        return;
    }
    // Detached while the request was out: the answer is that machine's.
    if (tsconfigCaches.get(backendId) !== cache) return;

    cache.tsconfigByDir.set(dir, result.tsconfigPath);

    if (isActiveTsconfig(backendId, result.tsconfigPath)) return;
    activeTsconfig = { backendId, path: result.tsconfigPath };

    if (!result.tsconfigPath) return;

    cache.optionsByTsconfig.set(result.tsconfigPath, result.compilerOptions);
    applyCompilerOptions(result.compilerOptions);
}

interface ImportSpecifierMatch {
    specifier: string;
    /** 1-based start column of the specifier (inside the quotes) */
    startColumn: number;
    /** 1-based end column (exclusive) of the specifier */
    endColumn: number;
}

/**
 * Extract the import specifier string and its column range from a line.
 * Handles: import ... from "specifier", import "specifier", require("specifier")
 */
function extractImportSpecifier(lineContent: string): ImportSpecifierMatch | null {
    const patterns = [
        /from\s+['"]([^'"]+)['"]/,
        /import\s+['"]([^'"]+)['"]/,
        /require\s*\(\s*['"]([^'"]+)['"]\s*\)/,
    ];

    for (const pattern of patterns) {
        const match = lineContent.match(pattern);
        if (match) {
            const fullMatchStart = match.index ?? 0;
            const specifier = match[1];
            // Find the specifier within the full match (after the opening quote)
            const specifierOffset = match[0].indexOf(specifier);
            const startColumn = fullMatchStart + specifierOffset + 1; // 1-based
            return {
                specifier,
                startColumn,
                endColumn: startColumn + specifier.length,
            };
        }
    }

    return null;
}

const MAX_PLACEHOLDER_MODELS = 32;
const placeholderModelUris = new Set<string>();

function evictOldestPlaceholders(): void {
    const attachedModels = new Set(monaco.editor.getEditors().map((e) => e.getModel()));
    for (const uriStr of [...placeholderModelUris]) {
        if (placeholderModelUris.size <= MAX_PLACEHOLDER_MODELS) break;
        const model = monaco.editor.getModel(monaco.Uri.parse(uriStr));
        if (!model || model.isDisposed()) {
            placeholderModelUris.delete(uriStr);
            continue;
        }
        // Never dispose a model currently attached to an editor or populated with content.
        if (attachedModels.has(model) || model.getValueLength() > 0) {
            placeholderModelUris.delete(uriStr);
            continue;
        }
        model.dispose();
        placeholderModelUris.delete(uriStr);
    }
}

/**
 * Ensure a Monaco model exists for the given file URI so that
 * Monaco's GotoDefinitionAtPosition contribution can resolve it
 * and show the definition link underline. Without a model, the
 * contribution silently skips adding the underline decoration.
 */
function ensureModel(fileUri: monaco.Uri): void {
    const uriStr = fileUri.toString();
    if (!monaco.editor.getModel(fileUri)) {
        // Create a placeholder model. It will be replaced with real
        // content if/when the user actually opens the file. The language
        // comes from the path: a model URI carries no extension Monaco could
        // infer it from, and the pane reuses this model as it finds it.
        const filePath = pathFromModelUri(fileUri);
        monaco.editor.createModel("", getLanguage(filePath), fileUri);
        placeholderModelUris.add(uriStr);
        if (placeholderModelUris.size > MAX_PLACEHOLDER_MODELS) {
            evictOldestPlaceholders();
        }
    } else if (placeholderModelUris.has(uriStr)) {
        // Touch LRU order.
        placeholderModelUris.delete(uriStr);
        placeholderModelUris.add(uriStr);
    }
}

/** Open a resolved file path, on the machine it was resolved on, in a new editor tab */
type OpenFileCallback = (backendId: string, filePath: string) => void;

const registeredDisposables: monaco.IDisposable[] = [];

/**
 * Register Monaco definition provider and editor opener for Cmd+click import navigation.
 *
 * The definition provider returns Location objects pointing to the target file.
 * Monaco calls provideDefinition on hover (to show the underline) — returning a
 * Location has no side effects. The actual file opening happens only on click,
 * when Monaco invokes the registered EditorOpener with the resolved URI.
 */
function registerImportNavigation(openFile: OpenFileCallback): void {
    if (registeredDisposables.length > 0) return;

    // EditorOpener: intercepts "go to definition" when the target is a different file.
    // This is called only on actual Cmd+click, not during hover preview.
    registeredDisposables.push(
        monaco.editor.registerEditorOpener({
            openCodeEditor(_source, resource) {
                // The path lives in the fragment; `resource.path` is "/".
                const backendId = backendFromModelUri(resource);
                if (backendId === null) return false;
                placeholderModelUris.delete(resource.toString());
                openFile(backendId, pathFromModelUri(resource));
                return true;
            },
        }),
    );

    const provider: monaco.languages.DefinitionProvider = {
        provideDefinition: async (
            model: monaco.editor.ITextModel,
            position: monaco.Position,
        ): Promise<monaco.languages.LocationLink[] | monaco.languages.Definition | null> => {
            const language = model.getLanguageId();
            if (!TS_LANGUAGES.has(language)) return null;

            const uri = model.uri;
            const backendId = backendFromModelUri(uri);
            if (backendId === null) return null;
            const filePath = pathFromModelUri(uri);

            // For import statements, always use backend resolution.
            // The Monaco TS worker doesn't have filesystem access so it can't
            // resolve imports to files that aren't loaded as models.
            const lineContent = model.getLineContent(position.lineNumber);
            const importMatch = extractImportSpecifier(lineContent);
            if (importMatch) {
                try {
                    const result = await sendRequestTo<TsResolveImportResponse>(
                        backendId,
                        MSG.TS_RESOLVE_IMPORT,
                        { sourceFilePath: filePath, importSpecifier: importMatch.specifier },
                    );
                    if (result.resolvedPath) {
                        // A definition never crosses machines.
                        const targetUri = modelUriFor(backendId, result.resolvedPath);
                        ensureModel(targetUri);
                        const line = position.lineNumber;
                        const link: monaco.languages.LocationLink = {
                            originSelectionRange: new monaco.Range(
                                line,
                                importMatch.startColumn,
                                line,
                                importMatch.endColumn,
                            ),
                            uri: targetUri,
                            range: new monaco.Range(1, 1, 1, 1),
                        };
                        return [link];
                    }
                } catch {
                    // Resolution failed — nothing to navigate to
                }
                return null;
            }

            // For non-import positions (local symbols), use the TS worker
            // for same-file go-to-definition
            const workerGetter =
                language === "typescript"
                    ? monaco.languages.typescript.getTypeScriptWorker
                    : monaco.languages.typescript.getJavaScriptWorker;

            try {
                const worker = await workerGetter();
                const client = await worker(uri);
                const definitions = await client.getDefinitionAtPosition(
                    uri.toString(),
                    model.getOffsetAt(position),
                );

                if (definitions && definitions.length > 0) {
                    const def = definitions[0] as {
                        fileName: string;
                        textSpan: { start: number; length: number };
                    };
                    const defUri = monaco.Uri.parse(def.fileName);

                    // Same-file definition: navigate within the editor
                    if (
                        backendFromModelUri(defUri) === backendId &&
                        pathFromModelUri(defUri) === filePath
                    ) {
                        const startPos = model.getPositionAt(def.textSpan.start);
                        const endPos = model.getPositionAt(
                            def.textSpan.start + def.textSpan.length,
                        );
                        return {
                            uri,
                            range: new monaco.Range(
                                startPos.lineNumber,
                                startPos.column,
                                endPos.lineNumber,
                                endPos.column,
                            ),
                        };
                    }
                }
            } catch {
                // Worker failed
            }

            return null;
        },
    };

    registeredDisposables.push(
        monaco.languages.registerDefinitionProvider("typescript", provider),
        monaco.languages.registerDefinitionProvider("javascript", provider),
    );
}

export { syncCompilerOptions, registerImportNavigation };
