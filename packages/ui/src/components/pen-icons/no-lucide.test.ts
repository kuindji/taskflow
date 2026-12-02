import { expect, test } from "bun:test";
import { resolve } from "node:path";
import ts from "typescript";

const uiRoot = resolve(import.meta.dir, "../../..");

test("UI sources do not import Lucide or fill PenIcon elements with fill-current", async () => {
    const lucideFiles: string[] = [];
    const filledIcons: string[] = [];
    for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan(`${uiRoot}/src`)) {
        const source = ts.createSourceFile(
            file,
            await Bun.file(`${uiRoot}/src/${file}`).text(),
            ts.ScriptTarget.Latest,
            true,
            file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
        );
        function visit(node: ts.Node) {
            if (
                ts.isImportDeclaration(node) &&
                ts.isStringLiteral(node.moduleSpecifier) &&
                node.moduleSpecifier.text === "lucide-react"
            )
                lucideFiles.push(file);
            if (
                (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) &&
                node.tagName.getText(source) === "PenIcon"
            ) {
                for (const prop of node.attributes.properties) {
                    if (
                        ts.isJsxAttribute(prop) &&
                        prop.name.getText(source) === "className" &&
                        prop.initializer?.getText(source).includes("fill-current")
                    )
                        filledIcons.push(file);
                }
            }
            ts.forEachChild(node, visit);
        }
        visit(source);
    }
    expect(lucideFiles).toEqual([]);
    expect(filledIcons).toEqual([]);
});

test("the UI package has no Lucide dependency", async () => {
    const pkg: unknown = await Bun.file(`${uiRoot}/package.json`).json();
    expect(pkg).not.toHaveProperty("dependencies.lucide-react");
    expect(pkg).not.toHaveProperty("devDependencies.lucide-react");
});
