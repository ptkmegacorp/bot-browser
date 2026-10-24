import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
const source = readFileSync(new URL("../extension/sidepanel.js", import.meta.url), "utf8");
const helpers = source.slice(source.indexOf("function transcriptEl()"), source.indexOf("function appendMessage("));
const addUser = source.slice(source.indexOf("function addUserMessage("), source.indexOf("function setWorkingStatus("));

function setup() {
	const anchor = { isConnected: true, offsetTop: 500, offsetHeight: 60 };
	const last = { offsetTop: 570, offsetHeight: 50 };
	const spacer = { style: { height: "0px" }, previousElementSibling: last };
	const transcript = { clientHeight: 600, scrollTop: 100, scrollHeight: 1100 };
	const pill = { hidden: false };
	const state = { turnAnchor: anchor as typeof anchor | null, userNearBottom: false };
	const ctx = {
		state, SCROLL_THRESHOLD: 48, $: (id: string) => ({ transcript, turnSpacer: spacer, scrollToBottom: pill })[id],
		getComputedStyle: (el: unknown) => el === transcript ? { paddingTop: "10px", paddingBottom: "10px" } : { marginBottom: "10px" },
		appendMessage: vi.fn(() => ({ wrap: anchor })),
	};
	const api = runInNewContext(`${helpers}\n${addUser}\n({updateTurnSpacer,scrollTranscriptToBottom,addUserMessage})`, ctx);
	return { state, anchor, last, spacer, transcript, pill, api, ctx };
}

describe("new user turns anchor at the top", () => {
	it("adds enough trailing space for a short new turn", () => {
		const { api, spacer } = setup(); api.updateTurnSpacer();
		expect(spacer.style.height).toBe("450px");
	});
	it("scrolls each new user message to the top inset", () => {
		const { api, transcript, state, anchor, ctx } = setup(); api.addUserMessage("next request");
		expect(ctx.appendMessage).toHaveBeenCalledWith("user", "next request");
		expect(state.turnAnchor).toBe(anchor); expect(transcript.scrollTop).toBe(490);
	});
	it("stream growth consumes the spacer and preserves the reading position", () => {
		const { api, last, spacer, transcript } = setup();
		api.scrollTranscriptToBottom(); expect(transcript.scrollTop).toBe(100);
		last.offsetHeight = 800; api.scrollTranscriptToBottom();
		expect(spacer.style.height).toBe("0px"); expect(transcript.scrollTop).toBe(100);
	});
	it("clears spacing for a reset and allows explicit return to bottom", () => {
		const { api, state, spacer, transcript, pill } = setup();
		state.turnAnchor = null; api.scrollTranscriptToBottom(true);
		expect(spacer.style.height).toBe("0px"); expect(transcript.scrollTop).toBe(1100); expect(pill.hidden).toBe(true);
	});
	it("handles removed anchors without retaining blank space", () => {
		const { api, anchor, spacer } = setup(); anchor.isConnected = false; spacer.style.height = "450px";
		api.updateTurnSpacer(); expect(spacer.style.height).toBe("0px");
	});
});
