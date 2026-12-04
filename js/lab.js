/* Lab tab: weekly phases from price history, phase statistics and strategy tests (feat "lab"). */
function labRender() {
  $("#view-lab").innerHTML = `<div class="panel empty"><span class="eyebrow">Lab</span><h2>Phase statistics and strategy tests</h2>
  <p class="hint">Weekly phases detected from price history (engine rules ${esc(PhaseEngine.RULES)}). Candle data is not connected yet.</p></div>`;
}
