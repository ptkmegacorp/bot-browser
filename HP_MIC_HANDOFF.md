# HP handoff: use Bot Browser to isolate a Brave microphone issue

The owner uses **Brave on the HP** for Saturn Pi and has **Bot Browser on the HP** as a comparison browser. Saturn hosts Pi Durable Web. Run the check locally on the HP and record the local hostname and browser/profile before drawing conclusions.

1. Open `https://saturn.tail6ccab2.ts.net/durable/` in the HP's Bot Browser (its Agent Chrome profile). Check that the page is secure and that `/durable/voice/status` reports available.
2. With the owner present, allow mic access only for that site during the probe. Verify `navigator.mediaDevices.getUserMedia({audio:true})` returns a live track for the intended HP input, or record the exact error name. Stop the tracks after the probe and restore any temporary permission override. Avoid recording or storing audio and transcripts.
3. Repeat in the affected Brave profile. Agent Chrome and Brave keep separate permissions and input choices. A working Chrome test narrows the issue to Brave or its profile; failure in both points toward HP input selection, permissions or device availability. Use the real voice call in Brave to confirm the repair.

Prior Saturn checks: the backend reported voice ready and completed a WebSocket handshake. Saturn’s separate Bot Browser got `NotFoundError: Requested device not found` with permission granted, and Saturn’s old USB input was absent. Those results apply to Saturn only. See `HP_MIC_HANDOFF.md` in the Pi Durable Web repository for server timing correlation.
