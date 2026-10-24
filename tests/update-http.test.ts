import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TabBindingStore } from "../src/browser/binding.js";
import { BrowserController } from "../src/browser/controller.js";
import { createAppServer } from "../src/server/http.js";
import * as update from "../src/server/update.js";

describe("/api/update", () => {
	let server: Server;
	let controller: BrowserController;
	let url: string;
	const headers = { "Content-Type": "application/json", "X-Bot-Browser-Token": "test" };

	beforeEach(async () => {
		controller = new BrowserController(new TabBindingStore(), 9333);
		vi.spyOn(controller, "syncLiveBinding").mockResolvedValue({ attached: true } as never);
		server = createAppServer({
			host: "127.0.0.1",
			port: 0,
			pairingToken: "test",
			controller,
			chromeState: { cdpPort: 9333 } as never,
			agentHost: {
				newChat: async () => {},
				session: {
					subscribe: () => () => {},
					prompt: async () => {},
					getLastAssistantText: () => "",
					abort: async () => {},
				},
			} as never,
			onPause: () => {},
			onResume: () => {},
			onHumanHandoff: () => {},
		}).server;
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		server.closeAllConnections();
		await new Promise<void>((resolve) => server.close(() => resolve()));
		await controller.dispose();
	});

	it("requires auth for status and apply", async () => {
		expect((await fetch(`${url}/api/update/status`)).status).toBe(401);
		expect((await fetch(`${url}/api/update/apply`, { method: "POST" })).status).toBe(401);
	});

	it("returns git status payload", async () => {
		vi.spyOn(update, "getUpdateStatus").mockResolvedValue({
			git: true,
			branch: "main",
			head: "abc",
			headShort: "abc",
			upstream: "origin/main",
			behind: 1,
			ahead: 0,
			dirty: false,
			dirtyCount: 0,
			fetchError: null,
			latestCommits: ["feat: test"],
			job: { phase: "idle" },
		});
		const res = await fetch(`${url}/api/update/status?fetch=1`, { headers });
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.behind).toBe(1);
		expect(update.getUpdateStatus).toHaveBeenCalledWith(true);
	});

	it("starts apply when allowed", async () => {
		vi.spyOn(update, "applyUpdate").mockResolvedValue({ ok: true });
		const res = await fetch(`${url}/api/update/apply`, { method: "POST", headers, body: "{}" });
		expect(res.status).toBe(202);
		expect(update.applyUpdate).toHaveBeenCalled();
	});

	it("maps apply conflicts to 409", async () => {
		vi.spyOn(update, "applyUpdate").mockResolvedValue({
			ok: false,
			error: "already_up_to_date",
			message: "Already on the latest commit.",
		});
		const res = await fetch(`${url}/api/update/apply`, { method: "POST", headers, body: "{}" });
		expect(res.status).toBe(409);
	});
});
