import { join } from "node:path";

function refuse(message: string): never {
    console.error(message);
    process.exit(2);
}

const [name, ...rest] = process.argv.slice(2);
if ((name !== "dev" && name !== "production") || rest.length > 0) {
    refuse("Usage: bun scripts/deploy.ts <dev|production>");
}
if (!process.env.CLOUDFLARE_ACCOUNT_ID?.trim()) {
    refuse(
        "Set CLOUDFLARE_ACCOUNT_ID to the account to deploy to. " +
            "Your login may reach several, and Wrangler could pick the wrong one.",
    );
}

const wrangler = Bun.spawn(["bunx", "wrangler", "deploy", "--env", name], {
    cwd: join(import.meta.dir, ".."),
    stdio: ["inherit", "inherit", "inherit"],
});
process.exit(await wrangler.exited);
