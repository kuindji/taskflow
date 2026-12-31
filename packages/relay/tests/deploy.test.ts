import { expect, test } from "bun:test";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "../scripts/deploy.ts");

/** With no PATH there is no Wrangler to run, so a broken check can't deploy anything. */
async function deploy(args: string[], env: Record<string, string>) {
    const child = Bun.spawn([process.execPath, SCRIPT, ...args], {
        env: { PATH: "/nonexistent", ...env },
        stdout: "pipe",
        stderr: "pipe",
    });
    const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    return { code, stderr };
}

test.concurrent.each<[string[]]>([
    [[]],
    [["staging"]],
    [["dev", "production"]],
    [["--env", "dev"]],
])("refuses the arguments %j", async (args) => {
    const { code, stderr } = await deploy(args, { CLOUDFLARE_ACCOUNT_ID: "account" });
    expect(code).toBe(2);
    expect(stderr).toContain("dev|production");
});

test.concurrent.each<[Record<string, string>]>([[{}], [{ CLOUDFLARE_ACCOUNT_ID: " " }]])(
    "refuses to pick an account itself with %j",
    async (env) => {
        const { code, stderr } = await deploy(["dev"], env);
        expect(code).toBe(2);
        expect(stderr).toContain("CLOUDFLARE_ACCOUNT_ID");
    },
);
