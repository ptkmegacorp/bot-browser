import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppServer } from "../src/server/http.js";
import { BrowserController } from "../src/browser/controller.js";
import { TabBindingStore } from "../src/browser/binding.js";
import { focusAgentComposer } from "../src/chrome/focus-composer.js";
vi.mock("../src/chrome/focus-composer.js", () => ({ focusAgentComposer: vi.fn() }));

let server: Server;
let controller: BrowserController;
let url: string;
beforeEach(async () => {
	vi.resetAllMocks();
	controller = new BrowserController(new TabBindingStore(), 9333);
	server = createAppServer({
		host: "127.0.0.1", port: 0, pairingToken: "focus-test", controller,
		chromeState: { cdpPort: 9555 } as never,
		agentHost: { session: { subscribe: () => () => {} } } as never,
		onPause() {}, onResume() {}, onHumanHandoff() {},
	}).server;
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/extension/focus-composer`;
});
afterEach(async () => {
	server.closeAllConnections();
	await new Promise<void>((resolve) => server.close(() => resolve()));
	await controller.dispose();
});
const post = () => fetch(url, { method: "POST", headers: { "X-Bot-Browser-Token": "focus-test" } });

describe("authenticated composer activation", () => {
	it("rejects unauthorized focus requests", async () => {
		expect((await fetch(url, { method: "POST" })).status).toBe(401);
		expect(focusAgentComposer).not.toHaveBeenCalled();
	});
	it("routes to the configured Agent Chrome port", async () => {
		vi.mocked(focusAgentComposer).mockResolvedValue({ focused: true });
		const response = await post();
		expect(await response.json()).toEqual({ focused: true });
		expect(focusAgentComposer).toHaveBeenCalledWith(9555);
	});
	it("reports a window left unfocused without claiming success", async () => {
		vi.mocked(focusAgentComposer).mockResolvedValue({ focused: false, reason: "panel_inactive" });
		expect(await (await post()).json()).toEqual({ focused: false, reason: "panel_inactive" });
	});
	it("handles native focus failure without leaking internals", async () => {
		vi.mocked(focusAgentComposer).mockRejectedValue(new Error("private diagnostic"));
		const response = await post();
		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({ focused: false, error: "composer_focus_failed" });
	});
});
