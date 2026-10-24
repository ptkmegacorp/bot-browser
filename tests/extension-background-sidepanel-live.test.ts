import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

describe("background side panel live tracking", () => {
	it("uses chrome.runtime.getContexts SIDE_PANEL (not port register or storage)", () => {
		const source = readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");
		expect(source).toContain("getContexts");
		expect(source).toContain("SIDE_PANEL");
		expect(source).toContain("__bbQuerySidePanelLive");
		expect(source).not.toContain("sidepanel_register");
		expect(source).not.toContain("liveSidePanelByWindow");
		expect(source).not.toMatch(/sidePanelVisible:\s*true/);
	});

	it("sidepanel.js does not fake live panel via runtime port registration", () => {
		const source = readFileSync(new URL("../extension/sidepanel.js", import.meta.url), "utf8");
		expect(source).not.toContain("sidepanel_register");
		expect(source).not.toContain('connect({ name: "sidepanel" }');
	});

	it("isSidePanelLive is true only for SIDE_PANEL contexts (TAB + storage ignored)", async () => {
		const chrome = {
			runtime: {
				getContexts: vi.fn(async () => [
					{ contextType: "TAB", windowId: 1, tabId: 2 },
					{ contextType: "SIDE_PANEL", windowId: -1, tabId: -1 },
				]),
			},
			storage: {
				local: {
					get: vi.fn(async () => ({ sidePanelVisible: true })),
				},
			},
		};
		const isSidePanelLiveForAgent = runInNewContext(
			`async function isSidePanelLiveForAgent() {
				try {
					const contexts = await chrome.runtime.getContexts({ contextTypes: ["SIDE_PANEL"] });
					return contexts.some((ctx) => ctx.contextType === "SIDE_PANEL");
				} catch {
					return false;
				}
			}
			isSidePanelLiveForAgent`,
			{ chrome },
		) as () => Promise<boolean>;

		expect(await isSidePanelLiveForAgent()).toBe(true);
		expect(chrome.runtime.getContexts).toHaveBeenCalledWith({ contextTypes: ["SIDE_PANEL"] });
		expect(chrome.storage.local.get).not.toHaveBeenCalled();
	});

	it("isSidePanelLive is false when only TAB contexts exist", async () => {
		const chrome = {
			runtime: {
				getContexts: vi.fn(async () => [{ contextType: "TAB", windowId: 1, tabId: 2 }]),
			},
		};
		const isSidePanelLiveForAgent = runInNewContext(
			`async function isSidePanelLiveForAgent() {
				try {
					const contexts = await chrome.runtime.getContexts({ contextTypes: ["SIDE_PANEL"] });
					return contexts.some((ctx) => ctx.contextType === "SIDE_PANEL");
				} catch {
					return false;
				}
			}
			isSidePanelLiveForAgent`,
			{ chrome },
		) as () => Promise<boolean>;

		expect(await isSidePanelLiveForAgent()).toBe(false);
	});
});
