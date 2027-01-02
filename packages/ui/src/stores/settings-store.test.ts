import { afterEach, describe, expect, test } from "bun:test";
import { MSG } from "@taskflow/shared";
import { closeConnection, openConnection, setPrimary } from "@/lib/connection-registry";
import { settingsWith } from "@/lib/test-settings";
import { startTestServer, type TestServer } from "@/lib/test-ws-server";
import { useSettingsStore } from "./settings-store";
import { resetBackend } from "./store-reset";
import { useUIStore } from "./ui-store";

const servers: TestServer[] = [];

afterEach(() => {
    closeConnection("a", "detach");
    resetBackend("a");
    servers.splice(0).forEach((server) => server.stop());
    useUIStore.setState({ sidebarWidth: 220 });
});

describe("settings-store deduplication and revision guards", () => {
    test("deduplicates concurrent fetchSettings calls per backend", async () => {
        let release = () => {};
        const hold = new Promise<void>((resolve) => {
            release = resolve;
        });
        const server = startTestServer("a", (type) => {
            if (type === MSG.SETTINGS_GET) return hold.then(() => settingsWith("monaco"));
            return {};
        });
        servers.push(server);
        await openConnection("a", server.origin);
        setPrimary("a");

        const first = useSettingsStore.getState().fetchSettings("a");
        const second = useSettingsStore.getState().fetchSettings("a");
        expect(first).toBe(second);

        release();
        await Promise.all([first, second]);

        expect(server.received.filter((m) => m.type === MSG.SETTINGS_GET)).toHaveLength(1);
        expect(useSettingsStore.getState().settings?.editor.internalEditor).toBe("monaco");
    });

    test("ignores stale SETTINGS_GET reply after updateSettings", async () => {
        let releaseGet = () => {};
        const holdGet = new Promise<void>((resolve) => {
            releaseGet = resolve;
        });
        const stale = settingsWith("monaco");
        stale.layout.panels.sidebarWidth = 190;
        const updated = settingsWith("vim");
        updated.layout.panels.sidebarWidth = 280;

        const server = startTestServer("a", (type) => {
            if (type === MSG.SETTINGS_GET) return holdGet.then(() => stale);
            if (type === MSG.SETTINGS_UPDATE) return updated;
            return {};
        });
        servers.push(server);
        await openConnection("a", server.origin);
        setPrimary("a");
        useUIStore.setState({ sidebarWidth: 280 });

        const pendingFetch = useSettingsStore.getState().fetchSettings("a");
        while (server.received.filter((m) => m.type === MSG.SETTINGS_GET).length === 0) {
            await Bun.sleep(5);
        }

        await useSettingsStore.getState().updateSettings({ editor: { internalEditor: "vim" } });
        expect(useSettingsStore.getState().settings?.editor.internalEditor).toBe("vim");

        releaseGet();
        await pendingFetch;

        expect(useSettingsStore.getState().settings?.editor.internalEditor).toBe("vim");
        expect(useUIStore.getState().sidebarWidth).toBe(280);
    });

    test("ignores stale SETTINGS_GET reply after SETTINGS_UPDATED event", async () => {
        let releaseGet = () => {};
        const holdGet = new Promise<void>((resolve) => {
            releaseGet = resolve;
        });
        const stale = settingsWith("monaco");
        const fresher = settingsWith("nvim");

        const server = startTestServer("a", (type) => {
            if (type === MSG.SETTINGS_GET) return holdGet.then(() => stale);
            return {};
        });
        servers.push(server);
        await openConnection("a", server.origin);
        setPrimary("a");

        const pendingFetch = useSettingsStore.getState().fetchSettings("a");
        while (server.received.filter((m) => m.type === MSG.SETTINGS_GET).length === 0) {
            await Bun.sleep(5);
        }

        server.broadcast(MSG.SETTINGS_UPDATED, { settings: fresher });
        while (useSettingsStore.getState().settings?.editor.internalEditor !== "nvim") {
            await Bun.sleep(5);
        }

        releaseGet();
        await pendingFetch;

        expect(useSettingsStore.getState().settings?.editor.internalEditor).toBe("nvim");
    });
});
