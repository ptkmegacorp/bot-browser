import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Playwright's default CDP attachment enables focus emulation on every page.
// UI management must preserve the user's native focus rather than synthesize it.
describe("CDP attachments preserve native focus", () => {
	it.each([
		"src/chrome/open-agent-chat.ts",
		"src/chrome/extension-load.ts",
		"src/browser/engines/cdp-target-page.ts",
		"scripts/reload-extension.mts",
		"scripts/verify-extension-loaded.mts",
	])("%s opts out of focus emulation", (path) => {
		const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
		const calls = source.match(/chromium\.connectOverCDP\([^;]+/g) ?? [];
		expect(calls.length).toBeGreaterThan(0);
		for (const call of calls) expect(call).toContain("noDefaults: true");
	});
});
