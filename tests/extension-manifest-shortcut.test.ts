import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("extension manifest keyboard shortcut", () => {
	const manifest = JSON.parse(
		readFileSync(new URL("../extension/manifest.json", import.meta.url), "utf8"),
	) as {
		commands?: Record<string, { suggested_key?: { default?: string; mac?: string }; description?: string }>;
	};

	it("registers open-agent-chat on Ctrl+Shift+Y", () => {
		const cmd = manifest.commands?.["open-agent-chat"];
		expect(cmd?.suggested_key?.default).toBe("Ctrl+Shift+Y");
		expect(cmd?.suggested_key?.mac).toBe("Command+Shift+Y");
		expect(cmd?.description).toMatch(/side panel/i);
	});
});
