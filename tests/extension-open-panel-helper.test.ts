import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("extension open-panel helper", () => {
	it("ships a launcher helper page that opens the side panel on click", () => {
		const html = readFileSync(new URL("../extension/open-panel.html", import.meta.url), "utf8");
		const js = readFileSync(new URL("../extension/open-panel.js", import.meta.url), "utf8");
		expect(html).toContain('id="open"');
		expect(js).toContain("sidePanel");
		expect(js).toContain(".open({ windowId:");
		expect(js).toContain('dataset.state');
		expect(js).not.toContain("tabs.create");
	});
});
