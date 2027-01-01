import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { afterEach, describe, expect, it, vi } from "vitest";

const { config } = vi.hoisted(() => ({ config: { mcpServers: {} as Record<string, unknown> } }));

vi.mock("../di/container.js", () => ({
    default: { resolve: () => ({ getConfig: async () => config }) },
}));
vi.mock("../spaces/orgs.js", () => ({ spacesMcpServers: async () => ({}) }));

import { cleanup, executeTool, listServers, listTools } from "./mcp.js";

// A real stdio server in its own process. "pid" says which process answered,
// "crash" exits without answering.
const STDIO_SERVER = `
const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    if (method === "initialize") send(id, {
        protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "stdio", version: "1" },
    });
    if (method === "tools/list") send(id, { tools: [{ name: "pid", inputSchema: { type: "object" } }] });
    if (method === "tools/call" && params.name === "crash") process.exit(1);
    if (method === "tools/call") send(id, { content: [{ type: "text", text: String(process.pid) }] });
});
`;

// A real HTTP server that keeps sessions in memory. restart() forgets them, as
// a new process would.
async function startHttpServer() {
    const sessions = new Map<string, StreamableHTTPServerTransport>();
    const stats = { sessionsOpened: 0, calls: 0, failWith: 0 };
    const server = http.createServer(async (req, res) => {
        const id = req.headers["mcp-session-id"] as string | undefined;
        if (stats.failWith || (id && !sessions.has(id))) {
            res.writeHead(stats.failWith || 404).end(stats.failWith ? "Broken" : "Session not found");
            return;
        }
        let transport = id ? sessions.get(id) : undefined;
        if (!transport) {
            const created = new StreamableHTTPServerTransport({
                sessionIdGenerator: randomUUID,
                onsessioninitialized: (newId) => {
                    stats.sessionsOpened += 1;
                    sessions.set(newId, created);
                },
            });
            const mcp = new McpServer({ name: "http", version: "1" });
            mcp.registerTool("ping", {}, async () => {
                stats.calls += 1;
                return { content: [{ type: "text", text: "pong" }] };
            });
            await mcp.connect(created);
            transport = created;
        }
        await transport.handleRequest(req, res);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return {
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`,
        stats,
        restart: () => sessions.clear(),
        stop: () => {
            server.closeAllConnections();
            server.close();
        },
    };
}

const text = (result: unknown) => (result as { content: Array<{ text: string }> }).content[0].text;
const stateOf = async (name: string) => (await listServers()).mcpServers[name].state;

let stopHttp: (() => void) | undefined;

afterEach(async () => {
    await cleanup();
    stopHttp?.();
    stopHttp = undefined;
});

describe("MCP servers that stop or restart", () => {
    it("starts a stdio server again on the next call after it exited", async () => {
        config.mcpServers = { demo: { command: process.execPath, args: ["-e", STDIO_SERVER] } };
        const first = text(await executeTool("demo", "pid", {}));
        expect(text(await executeTool("demo", "pid", {}))).toBe(first);

        // The call that was running is not repeated: it may have had an effect.
        await expect(executeTool("demo", "crash", {})).rejects.toThrow("Connection closed");
        expect(await stateOf("demo")).toBe("disconnected");

        expect((await listTools("demo")).tools.map((tool) => tool.name)).toEqual(["pid"]);
        expect(text(await executeTool("demo", "pid", {}))).not.toBe(first);
        expect(await stateOf("demo")).toBe("connected");
    });

    it("opens a new session when an HTTP server no longer knows the old one", async () => {
        const server = await startHttpServer();
        stopHttp = server.stop;
        config.mcpServers = { web: { url: server.url } };
        expect(text(await executeTool("web", "ping", {}))).toBe("pong");

        server.restart();
        expect(text(await executeTool("web", "ping", {}))).toBe("pong");
        expect(server.stats).toMatchObject({ sessionsOpened: 2, calls: 2 });

        server.restart();
        expect((await listTools("web")).tools.map((tool) => tool.name)).toEqual(["ping"]);
        expect(server.stats.sessionsOpened).toBe(3);
    });

    it("recovers every call of a parallel batch after an HTTP server restarted", async () => {
        const server = await startHttpServer();
        stopHttp = server.stop;
        config.mcpServers = { web: { url: server.url } };
        await executeTool("web", "ping", {});

        server.restart();
        const results = await Promise.all([1, 2, 3].map(() => executeTool("web", "ping", {})));
        expect(results.map(text)).toEqual(["pong", "pong", "pong"]);
        expect(server.stats.calls).toBe(4);
    });

    it("keeps the session and does not repeat the call on other HTTP errors", async () => {
        const server = await startHttpServer();
        stopHttp = server.stop;
        config.mcpServers = { web: { url: server.url } };
        await executeTool("web", "ping", {});

        server.stats.failWith = 500;
        await expect(executeTool("web", "ping", {})).rejects.toThrow("Broken");
        server.stats.failWith = 0;
        expect(text(await executeTool("web", "ping", {}))).toBe("pong");
        expect(server.stats).toMatchObject({ sessionsOpened: 1, calls: 2 });
    });
});
