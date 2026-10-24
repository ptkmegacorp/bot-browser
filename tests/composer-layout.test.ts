import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const html = readFileSync(new URL("../extension/sidepanel.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../extension/styles.css", import.meta.url), "utf8");

describe("composer control placement", () => {
	it("keeps the agent/model picker in Settings with its existing identity", () => {
		const header = html.slice(html.indexOf('<header class="topbar"'), html.indexOf('<div id="tabSummary"'));
		const settings = html.slice(html.indexOf('<aside id="settingsPanel"'));
		expect(header).not.toContain('id="model"');
		expect(settings).toContain('id="model"');
		expect(settings).toContain('aria-label="Agent endpoint"');
		expect(html.match(/id="model"/g)).toHaveLength(1);
	});
	it("groups Settings with Send and Stop on one nonwrapping row", () => {
		const controls = html.slice(html.indexOf('<div class="composer-controls"'), html.indexOf('</div>', html.indexOf('<div class="composer-controls"')));
		for (const id of ["settingsBtn", "sendBtn", "stopBtn"]) expect(controls).toContain(`id="${id}"`);
		expect(html.match(/id="settingsBtn"/g)).toHaveLength(1);
		expect(css.slice(css.indexOf('.composer-controls {'), css.indexOf('}', css.indexOf('.composer-controls {')))).toContain('flex-wrap: nowrap');
	});
});
