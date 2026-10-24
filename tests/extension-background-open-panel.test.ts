import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const source = readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");
const openBlock = source.slice(
	source.indexOf("/** Idempotent open"),
	source.indexOf("chrome.commands.onCommand.addListener"),
);

function makeChrome() {
	const storage = { agentWindowId: 42, sidePanelVisible: false };
	const sidePanel = {
		open: vi.fn(async () => {}),
		setOptions: vi.fn(async () => {}),
		setPanelBehavior: vi.fn(async () => {}),
	};
	const windows = {
		getLastFocused: vi.fn(async () => ({ id: 99 })),
	};
	return {
		storage: {
			local: {
				get: vi.fn(async (keys: string | string[]) => {
					const k = Array.isArray(keys) ? keys : [keys];
					const out: Record<string, unknown> = {};
					for (const key of k) {
						if (key in storage) out[key] = storage[key as keyof typeof storage];
					}
					return out;
				}),
				set: vi.fn(async (patch: Record<string, unknown>) => {
					Object.assign(storage, patch);
				}),
			},
		},
		sidePanel,
		windows,
		storageState: storage,
	};
}

describe("background openAgentChatPanel", () => {
	it("opens the registered agent window idempotently", async () => {
		const chrome = makeChrome();
		const ctx = { chrome, console };
		const openAgentChatPanel = runInNewContext(
			`async function getAgentWindowId() {
				const { agentWindowId } = await chrome.storage.local.get("agentWindowId");
				return agentWindowId ?? null;
			}
			async function resolveTargetWindowId(explicitWindowId) {
				if (explicitWindowId != null) return explicitWindowId;
				const agentWindowId = await getAgentWindowId();
				if (agentWindowId != null) return agentWindowId;
				const win = await chrome.windows.getLastFocused({ populate: true });
				return win.id;
			}
			${openBlock}
			openAgentChatPanel`,
			ctx,
		) as (windowId?: number) => Promise<{ ok: boolean }>;

		const first = await openAgentChatPanel();
		const second = await openAgentChatPanel();
		expect(first.ok).toBe(true);
		expect(second.ok).toBe(true);
		expect(chrome.sidePanel.open).toHaveBeenCalledTimes(2);
		expect(chrome.sidePanel.open).toHaveBeenCalledWith({ windowId: 42 });
		expect(chrome.windows.getLastFocused).not.toHaveBeenCalled();
	});

	it("falls back to last focused window when agent window is unset", async () => {
		const chrome = makeChrome();
		chrome.storageState.agentWindowId = null as unknown as number;
		const ctx = { chrome, console };
		const openAgentChatPanel = runInNewContext(
			`async function getAgentWindowId() {
				const { agentWindowId } = await chrome.storage.local.get("agentWindowId");
				return agentWindowId ?? null;
			}
			async function resolveTargetWindowId(explicitWindowId) {
				if (explicitWindowId != null) return explicitWindowId;
				const agentWindowId = await getAgentWindowId();
				if (agentWindowId != null) return agentWindowId;
				const win = await chrome.windows.getLastFocused({ populate: true });
				return win.id;
			}
			${openBlock}
			openAgentChatPanel`,
			ctx,
		) as () => Promise<{ ok: boolean }>;

		await openAgentChatPanel();
		expect(chrome.sidePanel.open).toHaveBeenCalledWith({ windowId: 99 });
	});
});
