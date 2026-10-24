import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("launcher open-chat integration", () => {
	it("launch-bot-browser.sh opens chat after extension ensure", () => {
		const sh = readFileSync(new URL("../scripts/launch-bot-browser.sh", import.meta.url), "utf8");
		expect(sh).toContain("open_agent_chat_panel");
		expect(sh).toContain('BOT_BROWSER_OPEN_CHAT:-1');
		expect(sh).toMatch(/ensure_extension_loaded[\s\S]*open_agent_chat_panel/);
	});

	it("bb.sh exposes open-agent-chat and uses it on focus/restart", () => {
		const sh = readFileSync(new URL("../scripts/bb.sh", import.meta.url), "utf8");
		expect(sh).toContain("open-agent-chat");
		expect(sh).toContain("open_agent_chat");
		expect(sh).toMatch(/focus_chrome_window[\s\S]*open_agent_chat/);
		expect(sh).toMatch(/ensure_extension[\s\S]*open_agent_chat/);
	});

	it("bb start-chrome wires ensure-extension and open-agent-chat when backend is up", () => {
		const sh = readFileSync(new URL("../scripts/bb.sh", import.meta.url), "utf8");
		expect(sh).toContain("after_chrome_ready_open_chat");
		expect(sh).toMatch(/start_chrome[\s\S]*after_chrome_ready_open_chat/);
	});
});
