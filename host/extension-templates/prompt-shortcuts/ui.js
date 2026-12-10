"use strict";
(() => {
  const sdk = window.HermesMeshExt;
  if (!sdk) return;
  const ID = "prompt-shortcuts";

  const CHIPS = [
    ["Status check", "Give me a quick status check of this project and any blockers."],
    ["Run tests", "Run the relevant test suite and report pass/fail results."],
    ["Summarize diff", "Summarize our recent git changes in plain English."],
    ["Plan first", "Outline a concise 3-5 step plan before editing any files."],
  ];

  sdk.registerChatTool(ID, (slot) => {
    const bar = document.createElement("div");
    bar.className = "ps-bar";
    bar.dataset.ext = ID;
    for (const [label, prompt] of CHIPS) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "ps-chip";
      b.textContent = label;
      b.onclick = () => sdk.insertPrompt(prompt);
      bar.append(b);
    }
    slot.append(bar);
  });
})();
