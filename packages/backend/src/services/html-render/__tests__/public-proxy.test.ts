// Ported from t3code (MIT): apps/server/src/htmlRender/publicProxy.test.ts at 6e8a3394 (public-only SOCKS requests).
import { expect, test } from "bun:test";
import { connect, Socket } from "node:net";
import { startPublicProxy } from "../public-proxy";

async function request(port: number, host: string) {
    const socket = connect({ host: "127.0.0.1", port });
    const result = new Promise<number>((resolve, reject) => {
        let data = Buffer.alloc(0);
        socket.on("error", reject);
        socket.on("data", (chunk) => {
            data = Buffer.concat([data, chunk]);
            if (data.length >= 12) resolve(data[3]);
        });
    });
    const hostname = Buffer.from(host);
    const tail = Buffer.alloc(2);
    tail.writeUInt16BE(443);
    socket.write(
        Buffer.concat([Buffer.from([5, 1, 0, 5, 1, 0, 3, hostname.length]), hostname, tail]),
    );
    try {
        return await result;
    } finally {
        socket.destroy();
    }
}
for (const host of [
    "127.0.0.1",
    "10.0.0.1",
    "192.168.1.1",
    "169.254.1.1",
    "100.64.0.1",
    "198.18.0.1",
    "8.8.4.4",
    "::1",
    "fc00::1",
    "64:ff9b::7f00:1",
    "private.example",
    "mixed.example",
])
    test(`refuses ${host}`, async () => {
        let attempted = false;
        const refused: string[] = [];
        const proxy = await startPublicProxy({
            onRefused: (name) => refused.push(name),
            networkInterfaces: () => ({
                eth0: [
                    {
                        address: "8.8.4.4",
                        family: "IPv4",
                        netmask: "",
                        mac: "",
                        internal: false,
                        cidr: null,
                    },
                ],
            }),
            lookup: async (name) =>
                name === "mixed.example"
                    ? [
                          { address: "8.8.8.8", family: 4 },
                          { address: "10.0.0.1", family: 4 },
                      ]
                    : [{ address: "127.0.0.1", family: 4 }],
            connect: () => {
                attempted = true;
                return new Socket();
            },
        });
        try {
            expect(await request(proxy.port, host)).toBe(2);
            expect(attempted).toBe(false);
            expect(refused).toEqual([host]);
        } finally {
            await proxy.close();
        }
    });
test("public DNS answer is pinned into the attempted connection", async () => {
    let attempted = "";
    const proxy = await startPublicProxy({
        networkInterfaces: () => ({}),
        lookup: async () => [{ address: "8.8.8.8", family: 4 }],
        connect: (opts) => {
            attempted = opts.host ?? "";
            opts.lookup?.("public.example", { all: true }, (error, addresses) => {
                expect(error).toBeNull();
                expect(addresses).toEqual([{ address: "8.8.8.8", family: 4 }]);
            });
            const socket = new Socket();
            queueMicrotask(() => socket.emit("error", new Error("stub connection")));
            return socket;
        },
    });
    try {
        await request(proxy.port, "public.example");
        expect(attempted).toBe("public.example");
    } finally {
        await proxy.close();
    }
});
