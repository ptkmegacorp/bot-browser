const statusEl = document.getElementById("status");
const btn = document.getElementById("open");

/** @type {number | null} */
let targetWindowId = null;

function setStatus(state, text) {
	statusEl.dataset.state = state;
	statusEl.textContent = text;
	statusEl.hidden = false;
}

btn.disabled = true;
chrome.windows
	.getCurrent()
	.then((win) => {
		targetWindowId = win.id;
		btn.disabled = false;
	})
	.catch((err) => {
		setStatus("error", String(err));
	});

btn.addEventListener("click", () => {
	if (targetWindowId == null) {
		setStatus("error", "window_unresolved");
		return;
	}
	btn.disabled = true;
	setStatus("pending", "opening…");
	chrome.sidePanel
		.open({ windowId: targetWindowId })
		.then(() => {
			setStatus("ok", "ok");
		})
		.catch((err) => {
			setStatus("error", String(err));
		})
		.finally(() => {
			btn.disabled = false;
		});
});
