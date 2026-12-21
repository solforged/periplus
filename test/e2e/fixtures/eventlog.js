// Records every keyboard/input event that reaches the page's own listeners on window and document,
// capture and bubble. window.__events entries look like "window:capture:keydown:a".
window.__events = [];
for (const [name, target] of [["window", window], ["document", document]]) {
  for (const capture of [true, false]) {
    for (const type of ["keydown", "keyup", "keypress", "beforeinput", "input"]) {
      target.addEventListener(
        type,
        (e) => window.__events.push(`${name}:${capture ? "capture" : "bubble"}:${type}:${e.key ?? e.data ?? ""}`),
        capture,
      );
    }
  }
}
