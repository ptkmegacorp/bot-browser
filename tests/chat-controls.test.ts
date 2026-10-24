import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TabBindingStore } from "../src/browser/binding.js";
import { BrowserController } from "../src/browser/controller.js";
import { createAppServer } from "../src/server/http.js";

describe("chat controls", () => {
	let server: Server;
	let controller: BrowserController;
	let url: string;
	let emit: (event: any) => void;
	const newChat = vi.fn(async () => {});
	const prompt = vi.fn(async () => {});
	const abort = vi.fn(async () => {});
	const onResume = vi.fn();
	const headers = { "Content-Type": "application/json", "X-Bot-Browser-Token": "test" };
	const post = (path: string, body = {}) => fetch(url + path, { method: "POST", headers, body: JSON.stringify(body) });

	beforeEach(async () => {
		newChat.mockReset();
		prompt.mockReset();
		abort.mockReset();
		onResume.mockReset();
		controller = new BrowserController(new TabBindingStore(), 9333);
		vi.spyOn(controller, "syncLiveBinding").mockResolvedValue({ attached: true } as never);
		server = createAppServer({
			host: "127.0.0.1", port: 0, pairingToken: "test", controller,
			chromeState: { cdpPort: 9333 } as never,
			agentHost: {
				newChat,
				listModels: async () => [],
				session: {
					subscribe: (cb: typeof emit) => { emit = cb; return () => {}; },
					prompt, getLastAssistantText: () => "Hello", abort,
				},
			} as never,
			onPause: () => {}, onResume, onHumanHandoff: () => {},
		}).server;
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
	});

	afterEach(async () => {
		server.closeAllConnections();
		await new Promise<void>((resolve) => server.close(() => resolve()));
		await controller.dispose();
	});

	it("requires authentication and resets without a bound tab", async () => {
		expect((await fetch(url + "/api/new-chat", { method: "POST" })).status).toBe(401);
		expect(newChat).not.toHaveBeenCalled();
		expect((await post("/api/new-chat")).status).toBe(200);
		expect(newChat).toHaveBeenCalledOnce();
	});

	it("a fresh message resumes manual Stop in the same agent conversation", async () => {
		const stopped = await post("/api/control", { action: "pause" });
		expect(await stopped.json()).toEqual({ mode: "paused", pauseReason: "manual" });
		const status = await fetch(url + "/api/status", { headers });
		expect((await status.json()).pauseReason).toBe("manual");
		expect((await post("/api/chat", { message: "continue here" })).status).toBe(200);
		expect(prompt).toHaveBeenCalledWith("continue here");
		expect(onResume).toHaveBeenCalledOnce();
		expect(newChat).not.toHaveBeenCalled();
		expect(controller.getMode()).toBe("idle");
	});

	it("stops a running turn, then accepts the next turn without resetting history", async () => {
		let release!: () => void;
		let started!: () => void;
		const ready = new Promise<void>((resolve) => { started = resolve; });
		prompt.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; started(); }));
		abort.mockImplementationOnce(async () => { release(); });
		const first = post("/api/chat", { message: "first turn" });
		await ready;
		expect((await post("/api/control", { action: "pause" })).status).toBe(200);
		await first;
		expect((await post("/api/chat", { message: "next turn" })).status).toBe(200);
		expect(abort).toHaveBeenCalledOnce();
		expect(prompt).toHaveBeenCalledTimes(2);
		expect(newChat).not.toHaveBeenCalled();
	});

	it("keeps the conversation lock until the cancelled request actually settles", async () => {
		let release!: () => void;
		let started!: () => void;
		const ready = new Promise<void>((resolve) => { started = resolve; });
		prompt.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; started(); }));
		const first = post("/api/chat", { message: "first turn" });
		await ready;
		await post("/api/control", { action: "pause" });
		try {
			const busy = await post("/api/chat", { message: "too soon" });
			expect(busy.status).toBe(409);
			expect((await busy.json()).error).toBe("chat_busy");
			expect(onResume).not.toHaveBeenCalled();
		} finally { release(); await first; }
		expect((await post("/api/chat", { message: "after cancellation" })).status).toBe(200);
	});

	it.each(["permission", "human_handoff"])("Stop and new messages preserve %s safeguards", async (reason) => {
		if (reason === "permission") controller.setPaused("permission");
		else controller.setMode("human_handoff");
		await post("/api/control", { action: "pause" });
		const blocked = await post("/api/chat", { message: "hi" });
		expect(blocked.status).toBe(409);
		expect((await blocked.json()).error).toBe("agent_paused");
		expect(controller.getMode()).toBe(reason === "permission" ? "paused" : "human_handoff");
		if (reason === "permission") expect(controller.getPauseReason()).toBe("permission");
		expect(prompt).not.toHaveBeenCalled();
		expect(onResume).not.toHaveBeenCalled();
	});

	it("preserves a safety pause that arrives during async request validation", async () => {
		controller.setPaused("manual");
		vi.mocked(controller.syncLiveBinding).mockImplementationOnce(async () => {
			controller.setPaused("permission");
			return { attached: true } as never;
		});
		expect((await post("/api/chat", { message: "hi" })).status).toBe(409);
		expect(controller.getPauseReason()).toBe("permission");
		expect(prompt).not.toHaveBeenCalled();
	});

	it("still validates agent enablement and tab origin before resuming Stop", async () => {
		controller.setPaused("manual");
		vi.mocked(controller.syncLiveBinding).mockResolvedValueOnce({ attached: true, url: "https://unapproved.invalid" } as never);
		expect((await post("/api/chat", { message: "hi" })).status).toBe(409);
		await post("/api/control", { action: "set_agent_enabled", enabled: false });
		expect((await post("/api/chat", { message: "hi" })).status).toBe(409);
		expect(controller.getPauseReason()).toBe("manual");
		expect(prompt).not.toHaveBeenCalled();
		expect(onResume).not.toHaveBeenCalled();
	});

	it("reports all model-call tokens, including cached input, and final stop reason", async () => {
		prompt.mockImplementation(async () => {
			for (const stopReason of ["toolUse", "length"]) {
				emit({ type: "message_end", message: { role: "assistant", stopReason,
					usage: { input: 10, cacheRead: 20, cacheWrite: 5, output: 7 } } });
			}
		});
		const res = await post("/api/chat", { message: "hi" });
		expect(res.status).toBe(200);
		expect((await res.json()).usage).toEqual({ input: 70, output: 14, stopReason: "length" });
	});

	it("surfaces SDK model errors instead of reporting a successful unfinished response", async () => {
		prompt.mockImplementation(async () => {
			emit({ type: "message_end", message: { role: "assistant", stopReason: "error",
				errorMessage: "upstream failed", usage: { input: 10, cacheRead: 0, cacheWrite: 0, output: 2 } } });
		});
		const res = await post("/api/chat", { message: "hi" });
		expect(res.status).toBe(500);
		expect((await res.json()).error).toBe("upstream failed");
	});

	it("rejects chat and reset during a run, then releases the lock", async () => {
		let release!: () => void;
		let started!: () => void;
		const ready = new Promise<void>((resolve) => { started = resolve; });
		prompt.mockImplementation(() => new Promise<void>((resolve) => { release = resolve; started(); }));
		const run = post("/api/chat", { message: "hi" });
		await ready;
		expect((await post("/api/new-chat")).status).toBe(409);
		expect((await post("/api/chat", { message: "hi" })).status).toBe(409);
		expect(newChat).not.toHaveBeenCalled();
		release();
		await run;
		expect((await post("/api/new-chat")).status).toBe(200);
	});
});
