/** Replaces the page with a message: this browser cannot draw with WebGL 2, and what to do about it. */
export function showUnsupported(document: Document): void {
  const box = document.createElement("div");
  box.setAttribute("role", "alert");
  box.style.cssText =
    "position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;" +
    "padding:24px;background:#fff;color:#222;font:16px/1.5 system-ui,sans-serif;text-align:center";
  const title = document.createElement("strong");
  title.style.fontSize = "20px";
  title.textContent = "This browser cannot draw with WebGL 2";
  const advice = document.createElement("p");
  advice.style.cssText = "margin:0;max-width:34em";
  advice.textContent =
    "zveceditor draws with the graphics card, through WebGL 2. Try a recent Firefox, Chrome, Edge or Safari, and check " +
    "that hardware acceleration is turned on in its settings.";
  box.append(title, advice);
  document.body.replaceChildren(box);
}
