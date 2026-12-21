// Records what the page itself sees. A key the extension consumed never reaches this listener.
window.__keys = [];
window.__clicks = [];
document.addEventListener("keydown", (e) => window.__keys.push({ key: e.key, prevented: e.defaultPrevented }));
