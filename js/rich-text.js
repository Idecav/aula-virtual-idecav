export const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, c => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
})[c]);

const blockedTags = new Set(["SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "SVG", "MATH", "TEMPLATE", "IMG", "VIDEO", "AUDIO", "INPUT"]);
const allowedTags = new Set(["p", "div", "br", "strong", "em", "u", "span", "ul", "ol", "li"]);
const fontSizes = { 1: "10px", 2: "13px", 3: "16px", 4: "18px", 5: "24px", 6: "32px", 7: "48px" };
const maxHtmlLength = 200000;
function safeColor(value) {
  if (/^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/i.test(value)) return value;
  const rgb = value.match(/^rgb\(\s*(\d{1,3}),\s*(\d{1,3}),\s*(\d{1,3})\s*\)$/);
  return rgb && rgb.slice(1).every(component => Number(component) <= 255) ? value : "";
}
export function sanitizeRichText(value) {
  const body = new DOMParser().parseFromString(String(value || ""), "text/html").body;
  function html(node) {
    if (node.nodeType === 3) return escapeHtml(node.nodeValue);
    if (node.nodeType !== 1 || blockedTags.has(node.tagName)) return "";
    const children = [...node.childNodes].map(html).join("");
    const tag = ({ b: "strong", i: "em", font: "span" })[node.localName] || node.localName;
    if (!allowedTags.has(tag)) return children;
    if (tag === "br") return "<br>";
    const color = safeColor(node.style.color || node.getAttribute("color") || "");
    const size = fontSizes[node.getAttribute("size")] ||
      (Object.values(fontSizes).includes(node.style.fontSize) ? node.style.fontSize : "");
    const styles = [color ? `color:${color}` : "", size ? `font-size:${size}` : ""].filter(Boolean).join(";");
    return `<${tag}${styles ? ` style="${escapeHtml(styles)}"` : ""}>${children}</${tag}>`;
  }
  function text(node) {
    if (node.nodeType === 3) return node.nodeValue;
    if (node.nodeType !== 1 || blockedTags.has(node.tagName)) return "";
    if (node.tagName === "BR") return "\n";
    const children = [...node.childNodes].map(text).join("");
    return children + (["P", "DIV", "LI"].includes(node.tagName) ? "\n" : "");
  }
  const plain = [...body.childNodes].map(text).join("").trim();
  return { html: plain ? [...body.childNodes].map(html).join("") : "", text: plain };
}
export function richContent(plain, formatted) {
  return formatted ? sanitizeRichText(formatted).html : escapeHtml(plain).replace(/\n/g, "<br>");
}
export function richPayload(data, name, limit = 10000) {
  const formatted = sanitizeRichText(data.get(`${name}Html`) || "");
  const text = formatted.html ? formatted.text : String(data.get(name) || "").trim();
  if (text.length > limit) throw new Error(`El texto admite un máximo de ${limit} caracteres.`);
  if (formatted.html.length > maxHtmlLength) throw new Error("El formato del texto es demasiado extenso. Simplifica el formato antes de guardar.");
  return { [name]: text, [`${name}Html`]: formatted.html };
}
const icon = content => `<svg viewBox="0 0 24 24" aria-hidden="true">${content}</svg>`;
export function richField(label, name, value, options = {}) {
  const id = options.id || name;
  const limit = options.maxlength || 10000;
  const initial = options.html ? sanitizeRichText(options.html) : { html: escapeHtml(value).replace(/\n/g, "<br>"), text: value };
  const tools = [
    ["bold", "Negrita", icon('<text x="5" y="19" font-size="20" font-weight="800">B</text>')],
    ["italic", "Cursiva", icon('<text x="8" y="19" font-size="20" font-style="italic">I</text>')],
    ["underline", "Subrayado", icon('<text x="5" y="17" font-size="18">U</text><path d="M5 21h14"/>')],
    ["insertUnorderedList", "Lista con viñetas", icon('<circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/><path d="M9 6h11M9 12h11M9 18h11"/>')],
    ["insertOrderedList", "Lista numerada", icon('<text x="1" y="9" font-size="9">1</text><text x="1" y="20" font-size="9">2</text><path d="M9 6h11M9 12h11M9 18h11"/>')],
    ["removeFormat", "Quitar formato", icon('<path d="M5 4h14M12 4v13M8 17h8M16 16l5 5m0-5l-5 5"/>')]
  ];
  return `<div class="field"><label id="${escapeHtml(id)}-label" for="${escapeHtml(id)}">${escapeHtml(label)}</label>
    <div class="rich-editor" data-name="${escapeHtml(name)}" data-limit="${limit}" data-required="${!!options.required}">
      <div class="rich-toolbar" role="group" aria-label="Formato de ${escapeHtml(label)}">
        ${tools.map(([command, title, image]) => `<button type="button" data-rich-command="${command}" title="${title}" aria-label="${title}">${image}</button>`).join("")}
        <select data-rich-command="fontSize" aria-label="Tamaño de fuente" title="Tamaño de fuente"><option value="2">Pequeña</option><option value="3" selected>Normal</option><option value="4">Grande</option><option value="5">Muy grande</option></select>
        <label class="rich-color" title="Color de texto">${icon('<text x="5" y="16" font-size="17">A</text><path d="M4 21h16"/>')}<input type="color" value="#202b4b" data-rich-command="foreColor" aria-label="Color de texto"></label>
      </div>
      <div id="${escapeHtml(id)}" class="rich-surface" contenteditable="true" role="textbox" aria-multiline="true" aria-labelledby="${escapeHtml(id)}-label" aria-required="${!!options.required}">${initial.html}</div>
      <textarea name="${escapeHtml(name)}" hidden>${escapeHtml(initial.text)}</textarea>
      <input type="hidden" name="${escapeHtml(name)}Html" value="${escapeHtml(options.html ? initial.html : "")}">
      <small class="rich-count" aria-live="polite">${initial.text.length} / ${limit} caracteres</small>
    </div></div>`;
}
function updateEditor(editor) {
  const surface = editor.querySelector(".rich-surface");
  const value = sanitizeRichText(surface.innerHTML);
  editor.querySelector("textarea").value = value.text;
  editor.querySelector('input[type="hidden"]').value = value.html;
  const exceeded = value.text.length > Number(editor.dataset.limit);
  editor.querySelector(".rich-count").textContent = `${value.text.length} / ${editor.dataset.limit} caracteres`;
  editor.querySelector(".rich-count").classList.toggle("over-limit", exceeded);
  surface.setAttribute("aria-invalid", String(exceeded));
  return value;
}
export function readRichFields(form) {
  for (const editor of form.querySelectorAll(".rich-editor")) {
    const value = updateEditor(editor);
    if ((editor.dataset.required === "true" && !value.text) || value.text.length > Number(editor.dataset.limit) ||
        value.html.length > maxHtmlLength) {
      editor.querySelector(".rich-surface").focus();
      throw new Error(!value.text ? "Completa el texto obligatorio." : `Revisa el texto: máximo ${editor.dataset.limit} caracteres y un formato de tamaño moderado.`);
    }
  }
}
export function installRichEditor(root, onError) {
  const ranges = new WeakMap();
  document.addEventListener("selectionchange", () => {
    const selection = document.getSelection();
    if (!selection?.rangeCount) return;
    const range = selection.getRangeAt(0);
    const element = range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
    const surface = element?.closest(".rich-surface");
    if (!surface || !root.contains(surface)) return;
    ranges.set(surface, range.cloneRange());
  });
  root.addEventListener("pointerdown", event => {
    if (event.target.closest("button[data-rich-command]")) event.preventDefault();
  });
  function command(event) {
    const control = event.target.closest("[data-rich-command]");
    if (!control || (event.type === "click" && control.tagName !== "BUTTON") ||
        (event.type === "change" && control.tagName === "BUTTON")) return;
    const editor = control.closest(".rich-editor");
    const surface = editor.querySelector(".rich-surface");
    const range = ranges.get(surface);
    surface.focus();
    if (range && surface.contains(range.commonAncestorContainer)) {
      const selection = document.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    }
    if (!document.execCommand(control.dataset.richCommand, false, control.value || null)) {
      onError(new Error("El navegador no pudo aplicar ese formato. Selecciona el texto y vuelve a intentarlo."));
    }
    updateEditor(editor);
  }
  root.addEventListener("click", command);
  root.addEventListener("change", command);
  root.addEventListener("input", event => {
    const surface = event.target.closest(".rich-surface");
    if (surface) updateEditor(surface.closest(".rich-editor"));
  });
  function paste(event) {
    const surface = event.target.closest(".rich-surface");
    if (!surface) return;
    event.preventDefault();
    const clipboard = event.clipboardData || event.dataTransfer;
    const html = clipboard?.getData("text/html") || escapeHtml(clipboard?.getData("text/plain") || "").replace(/\n/g, "<br>");
    const safe = sanitizeRichText(html);
    if (!safe.text) {
      onError(new Error("Este editor admite texto, no imágenes ni archivos."));
      return;
    }
    surface.focus();
    if (!document.execCommand("insertHTML", false, safe.html)) {
      onError(new Error("No se pudo pegar el texto."));
    }
    updateEditor(surface.closest(".rich-editor"));
  }
  root.addEventListener("paste", paste);
  root.addEventListener("drop", paste);
}
