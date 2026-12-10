import { characters, verseOfTheDay } from "./bible-data.js";

const COLORS = { yellow: "#fff0a0", green: "#c9f0c2", blue: "#bfe2ff", pink: "#ffc8dc", orange: "#ffd7a6" };
const COLOR_NAMES = { yellow: "Amarillo", green: "Verde", blue: "Azul", pink: "Rosado", orange: "Naranjo" };
const FOLD = { á: "a", à: "a", ä: "a", â: "a", é: "e", è: "e", ë: "e", ê: "e", í: "i", ì: "i", ï: "i", î: "i", ó: "o", ò: "o", ö: "o", ô: "o", ú: "u", ù: "u", ü: "u", û: "u", ñ: "n" };
const ABBREVIATIONS = { gn: "genesis", ex: "exodo", lv: "levitico", nm: "numeros", dt: "deuteronomio", jos: "josue", jue: "jueces", sal: "salmos", pr: "proverbios", is: "isaias", jer: "jeremias", ez: "ezequiel", dn: "daniel", mt: "mateo", mr: "marcos", mc: "marcos", lc: "lucas", jn: "juan", hch: "hechos", ro: "romanos", stg: "santiago", ap: "apocalipsis" };
const ROMAN = { i: "1", ii: "2", iii: "3" };
const SEARCH_PAGE = 60;

const esc = value => String(value ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
const fold = text => text.toLowerCase().replace(/[áàäâéèëêíìïîóòöôúùüûñ]/g, ch => FOLD[ch]);
const local = (key, fallback) => { try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; } };
const saveLocal = (key, value) => { try { localStorage.setItem(key, value); } catch { /* almacenamiento no disponible */ } };

const S = {
  config: null, root: null, data: null, loading: null, folded: null, bookKeys: null,
  book: 42, chapter: 1, selected: new Set(), tab: "read", savedFilter: "h", searchLimit: SEARCH_PAGE, query: "",
  theme: local("bb-theme", "light"), font: Number(local("bb-font", "18")), noteOpen: false,
  store: { h: {}, f: {}, n: {}, pos: null }, pending: null, saveTimer: null, open: false, flash: ""
};

const keyOf = (b, c, v) => `${b}-${c}-${v}`;
const parseKey = key => key.split("-").map(Number);
const bookName = b => S.data.books[b][0];
const verseText = (b, c, v) => S.data.books[b]?.[1][c - 1]?.[v - 1] || "";
const refLabel = (b, c, v) => `${bookName(b)} ${c}:${v}`;
const keyLabel = key => refLabel(...parseKey(key));

function resolveBook(input) {
  let text = fold(input).replace(/\./g, "").replace(/\s+/g, " ").trim();
  text = text.replace(/^(i{1,3})\s+/, (_, roman) => `${ROMAN[roman]} `).replace(/^([123])(?=[a-z])/, "$1 ");
  if (!text) return -1;
  if (ABBREVIATIONS[text]) text = ABBREVIATIONS[text];
  const exact = S.bookKeys.indexOf(text);
  if (exact >= 0) return exact;
  return text.length >= 2 ? S.bookKeys.findIndex(name => name.startsWith(text)) : -1;
}

function parseReference(input) {
  const text = input.trim();
  const full = text.match(/^(.+?)\s*(\d+)(?:\s*[:.,]\s*(\d+)(?:\s*[-–]\s*(\d+))?)?$/);
  if (full) {
    const book = resolveBook(full[1]);
    if (book >= 0) return { book, chapter: Number(full[2]), start: full[3] ? Number(full[3]) : 0, end: full[4] ? Number(full[4]) : 0 };
  }
  const book = resolveBook(text);
  return book >= 0 ? { book, chapter: 1, start: 0, end: 0, bookOnly: true } : null;
}

function parseRange(ref) {
  const parsed = parseReference(ref);
  return parsed && parsed.start ? parsed : null;
}

function patch(group, key, value) {
  if (value === null) delete S.store[group][key]; else S.store[group][key] = value;
  S.pending ||= {};
  S.pending[group] ||= {};
  S.pending[group][key] = value === null ? S.config.deleteField() : value;
  saveLocal(`bb-store-${S.config.uid}`, JSON.stringify(S.store));
  clearTimeout(S.saveTimer);
  S.saveTimer = setTimeout(flush, 700);
}

async function flush() {
  if (!S.pending) return;
  const changes = S.pending;
  S.pending = null;
  try {
    await S.config.save(changes);
  } catch (error) {
    console.warn("No se pudo guardar tu Biblia en la nube; queda guardada en este dispositivo.", error);
  }
}

async function loadBible() {
  if (S.data) return S.data;
  S.loading ||= fetch(new URL("../bible/rv1909.json", import.meta.url)).then(response => {
    if (!response.ok) throw new Error("No se pudo cargar el texto bíblico.");
    return response.json();
  }).then(data => {
    S.data = data;
    S.bookKeys = data.books.map(book => fold(book[0]));
    return data;
  });
  return S.loading;
}

function buildFolded() {
  if (S.folded) return S.folded;
  S.folded = [];
  S.data.books.forEach((book, b) => book[1].forEach((chapter, c) => chapter.forEach((text, v) => S.folded.push({ b, c: c + 1, v: v + 1, text, f: fold(text) }))));
  return S.folded;
}

function highlightTerms(text, terms) {
  const f = fold(text);
  const ranges = [];
  for (const term of terms) {
    let at = f.indexOf(term);
    while (at >= 0) { ranges.push([at, at + term.length]); at = f.indexOf(term, at + term.length); }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  let out = "";
  let pos = 0;
  for (const [start, end] of ranges) {
    if (end <= pos) continue;
    const from = Math.max(start, pos);
    out += esc(text.slice(pos, from)) + `<mark>${esc(text.slice(from, end))}</mark>`;
    pos = end;
  }
  return out + esc(text.slice(pos));
}

function dailyVerse() {
  const day = Math.floor(Date.now() / 86400000);
  const seed = [...(S.config?.uid || "")].reduce((sum, ch) => (sum * 31 + ch.charCodeAt(0)) % 100003, 7);
  const ref = parseRange(verseOfTheDay[(day + seed) % verseOfTheDay.length]);
  return ref ? { ...ref, text: verseText(ref.book, ref.chapter, ref.start) } : null;
}

export async function dailyVerseCard() {
  try {
    await loadBible();
    const verse = dailyVerse();
    if (!verse) return "";
    const label = refLabel(verse.book, verse.chapter, verse.start);
    return `<section class="panel vd-card"><span class="badge">VERSÍCULO DEL DÍA</span><blockquote>“${esc(verse.text)}”</blockquote>
      <div class="vd-foot"><strong>${esc(label)}</strong><div class="bb-versions"><span>Ver en:</span>${versionLinks(label, "data-bb-open=\"ext\"")}<button type="button" data-bb-open="go" data-ref="${esc(label)}">Leer en Mi Biblia</button></div></div></section>`;
  } catch {
    return "";
  }
}

function openExternal(title, url) {
  const frame = S.root.querySelector(".bb-frame");
  frame.querySelector("strong").textContent = title;
  frame.querySelector("iframe").src = url;
  frame.hidden = false;
}

async function openFromDashboard(event) {
  const control = event.target.closest("[data-bb-open]");
  if (!control || !S.root) return;
  await setOpen(true);
  if (control.dataset.bbOpen === "go") goTo(control.dataset.ref);
  else openExternal(control.dataset.title, control.dataset.url);
}

const colorDots = (attr, current = "") => Object.entries(COLORS).map(([name, value]) =>
  `<button type="button" class="bb-dot${current === name ? " on" : ""}" style="background:${value}" data-bb="${attr}" data-color="${name}" title="${COLOR_NAMES[name]}" aria-label="Subrayar ${COLOR_NAMES[name]}"></button>`).join("");

const VERSIONS = [["RVR1960", "RVR1960"], ["NVI", "NVI"]];
const versionLinks = (ref, attr = "data-bb=\"ext\"") => VERSIONS.map(([id, label]) =>
  `<button type="button" ${attr} data-title="${esc(`${ref} · ${label}`)}" data-url="https://www.biblegateway.com/passage/?search=${encodeURIComponent(ref)}&version=${id}&interface=print">${label}</button>`).join("");

function chapterView() {
  const book = S.data.books[S.book];
  const chapters = book[1].length;
  const verses = book[1][S.chapter - 1] || [];
  const verse = null;
  const last = S.store.pos && S.store.pos.b != null ? S.store.pos : null;
  return `<div class="bb-nav">
      <select data-bb="book" aria-label="Libro">${S.data.books.map((b, i) => `<option value="${i}"${i === S.book ? " selected" : ""}>${esc(b[0])}</option>`).join("")}</select>
      <select data-bb="chapter" aria-label="Capítulo">${Array.from({ length: chapters }, (_, i) => `<option value="${i + 1}"${i + 1 === S.chapter ? " selected" : ""}>Cap. ${i + 1}</option>`).join("")}</select>
    </div>
    <div class="bb-pager"><button type="button" data-bb="prev">← Anterior</button><strong>${esc(book[0])} ${S.chapter}</strong><button type="button" data-bb="next">Siguiente →</button></div>
    <div class="bb-versions"><span>Ver en:</span>${versionLinks(`${book[0]} ${S.chapter}`)}</div>
    ${verse ? `<div class="bb-daily"><small>✨ Versículo del día</small><p>“${esc(verse.text)}”</p><button type="button" data-bb="go" data-ref="${esc(refLabel(verse.book, verse.chapter, verse.start))}">${esc(refLabel(verse.book, verse.chapter, verse.start))}</button></div>` : ""}
    ${last && (last.b !== S.book || last.c !== S.chapter) ? `<button type="button" class="bb-resume" data-bb="go" data-ref="${esc(`${bookName(last.b)} ${last.c}`)}">↩ Seguir donde quedé: ${esc(bookName(last.b))} ${last.c}</button>` : ""}
    <div class="bb-verses" style="font-size:${S.font}px">${verses.map((text, i) => {
      const v = i + 1;
      const key = keyOf(S.book, S.chapter, v);
      const color = S.store.h[key];
      return `<p class="bb-verse${S.selected.has(key) ? " sel" : ""}${S.flash === key ? " flash" : ""}" data-key="${key}"${color ? ` style="--bb-hl:${COLORS[color] || COLORS.yellow}"` : ""}><sup>${v}</sup><span class="${color ? "hl" : ""}">${esc(text)}</span>${S.store.f[key] ? '<b class="bb-mark" title="Favorito">★</b>' : ""}${S.store.n[key] ? `<em class="bb-notemark" title="${esc(S.store.n[key])}">✎</em>` : ""}</p>`;
    }).join("")}</div>`;
}

function savedView() {
  const filters = [["h", "Subrayados"], ["f", "Favoritos"], ["n", "Notas"]];
  const keys = Object.keys(S.store[S.savedFilter]).sort((a, b) => {
    const x = parseKey(a); const y = parseKey(b);
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
  });
  const items = keys.map(key => {
    const [b, c, v] = parseKey(key);
    const color = S.store.h[key];
    return `<article class="bb-card" data-bb="go" data-ref="${esc(refLabel(b, c, v))}">
      <header><strong>${esc(refLabel(b, c, v))}</strong>${color ? `<i class="bb-chip" style="background:${COLORS[color]}"></i>` : ""}${S.store.f[key] ? "<span>★</span>" : ""}
        <button type="button" data-bb="drop" data-group="${S.savedFilter}" data-key="${key}" aria-label="Quitar">✕</button></header>
      <p>${esc(verseText(b, c, v))}</p>${S.store.n[key] ? `<blockquote>${esc(S.store.n[key])}</blockquote>` : ""}</article>`;
  }).join("");
  return `<div class="bb-filters">${filters.map(([id, label]) => `<button type="button" class="${S.savedFilter === id ? "on" : ""}" data-bb="filter" data-filter="${id}">${label} (${Object.keys(S.store[id]).length})</button>`).join("")}</div>
    <div class="bb-list">${items || `<p class="bb-empty">Aún no tienes ${S.savedFilter === "h" ? "versículos subrayados" : S.savedFilter === "f" ? "favoritos" : "notas"}.<br>Toca un versículo en <b>Leer</b> para guardarlo.</p>`}</div>`;
}

function searchView() {
  return `<div class="bb-searchbox"><input type="search" data-bb="query" value="${esc(S.query)}" placeholder="Versículo, libro, personaje o palabra… (ej. Juan 3:16, David, fe)" autocomplete="off" aria-label="Buscar en la Biblia"></div><div id="bb-results" class="bb-list"></div>`;
}

function renderResults() {
  const box = S.root.querySelector("#bb-results");
  if (!box) return;
  const query = S.query.trim();
  if (!query) {
    box.innerHTML = `<p class="bb-empty">Escribe una cita (<b>Salmos 23</b>), un libro, un personaje (<b>Moisés</b>) o una palabra o frase.</p>`;
    return;
  }
  const f = fold(query);
  const parts = [];
  const ref = parseReference(query);
  if (ref) {
    const label = ref.bookOnly ? bookName(ref.book) : `${bookName(ref.book)} ${ref.chapter}${ref.start ? `:${ref.start}${ref.end ? `-${ref.end}` : ""}` : ""}`;
    const sample = ref.start ? verseText(ref.book, ref.chapter, ref.start) : (S.data.books[ref.book][1][ref.chapter - 1] || [])[0] || "";
    parts.push(`<article class="bb-card bb-ref" data-bb="go" data-ref="${esc(label)}"><header><strong>📖 Ir a ${esc(label)}</strong></header><p>${esc(sample)}</p></article>`);
  }
  const people = characters.filter(c => fold(c[0]).includes(f) || (f.length >= 4 && fold(c[1]).includes(f))).slice(0, 8);
  for (const [name, description, main, others] of people) {
    parts.push(`<article class="bb-card bb-person"><header><strong>👤 ${esc(name)}</strong></header><p>${esc(description)}</p>
      <div class="bb-refs">${[main, ...others].map(r => `<button type="button" data-bb="go" data-ref="${esc(r)}">${esc(r)}</button>`).join("")}</div></article>`);
  }
  const books = f.length >= 2 ? S.data.books.map((b, i) => [b[0], i]).filter(([name]) => fold(name).includes(f)).slice(0, 6) : [];
  if (books.length && !ref) parts.push(`<div class="bb-refs bb-books">${books.map(([name]) => `<button type="button" data-bb="go" data-ref="${esc(name)} 1">📚 ${esc(name)}</button>`).join("")}</div>`);
  if (f.length >= 3 && (!ref || ref.bookOnly)) {
    const terms = f.split(/\s+/).filter(Boolean);
    const phrase = terms.length > 1 ? f : "";
    const found = buildFolded().filter(item => terms.every(term => item.f.includes(term)));
    if (phrase) found.sort((a, b) => Number(b.f.includes(phrase)) - Number(a.f.includes(phrase)));
    parts.push(`<p class="bb-count">${found.length} versículo${found.length === 1 ? "" : "s"} con “${esc(query)}”</p>`);
    for (const item of found.slice(0, S.searchLimit)) {
      parts.push(`<article class="bb-card" data-bb="go" data-ref="${esc(refLabel(item.b, item.c, item.v))}"><header><strong>${esc(refLabel(item.b, item.c, item.v))}</strong></header><p>${highlightTerms(item.text, terms)}</p></article>`);
    }
    if (found.length > S.searchLimit) parts.push(`<button type="button" class="bb-more" data-bb="more">Mostrar más resultados</button>`);
  }
  box.innerHTML = parts.join("") || `<p class="bb-empty">Sin resultados para “${esc(query)}”.</p>`;
}

function updateBar() {
  const bar = S.root.querySelector("#bb-bar");
  if (!bar) return;
  const keys = [...S.selected];
  bar.hidden = !keys.length || S.tab !== "read";
  if (bar.hidden) return;
  const first = keys[0];
  const allFav = keys.every(key => S.store.f[key]);
  bar.innerHTML = `<div class="bb-bar-top"><span>${keys.length === 1 ? esc(keyLabel(first)) : `${keys.length} versículos`}</span><button type="button" data-bb="clear" aria-label="Cancelar selección">✕</button></div>
    <div class="bb-bar-actions">${colorDots("color", keys.every(key => S.store.h[key] === S.store.h[first]) ? S.store.h[first] : "")}
      <button type="button" data-bb="uncolor" title="Quitar subrayado">⌫</button>
      <button type="button" data-bb="fav" class="${allFav ? "on" : ""}">${allFav ? "★" : "☆"} Favorito</button>
      <button type="button" data-bb="note" class="${S.noteOpen ? "on" : ""}">✎ Nota</button>
      <button type="button" data-bb="copy">⧉ Copiar</button></div>
    <div class="bb-versions"><span>Ver en:</span>${versionLinks(keyLabel(first))}</div>
    ${S.noteOpen ? `<div class="bb-note"><textarea maxlength="1000" placeholder="Escribe tu nota…" aria-label="Nota">${esc(S.store.n[first] || "")}</textarea><button type="button" data-bb="savenote">Guardar nota</button></div>` : ""}`;
}

function render() {
  if (!S.root) return;
  const body = S.root.querySelector(".bb-body");
  const tabs = [["read", "Leer"], ["search", "Buscar"], ["saved", "Mis versículos"]];
  S.root.querySelectorAll(".bb-tabs button").forEach(button => button.classList.toggle("on", button.dataset.tab === S.tab));
  S.root.querySelector(".bb-tabs").innerHTML = tabs.map(([id, label]) => `<button type="button" data-bb="tab" data-tab="${id}" class="${S.tab === id ? "on" : ""}">${label}</button>`).join("");
  if (!S.data) { body.innerHTML = `<p class="bb-empty">Cargando la Biblia…</p>`; return; }
  body.innerHTML = S.tab === "read" ? chapterView() : S.tab === "search" ? searchView() : savedView();
  if (S.tab === "search") renderResults();
  updateBar();
}

function goTo(ref) {
  const parsed = parseReference(ref);
  if (!parsed) return;
  S.book = parsed.book;
  S.chapter = Math.min(Math.max(parsed.chapter, 1), S.data.books[S.book][1].length);
  S.selected.clear();
  S.noteOpen = false;
  S.tab = "read";
  S.flash = parsed.start ? keyOf(S.book, S.chapter, parsed.start) : "";
  rememberPosition();
  render();
  const body = S.root.querySelector(".bb-body");
  const target = S.flash && body.querySelector(`[data-key="${S.flash}"]`);
  if (target) target.scrollIntoView({ block: "center" }); else body.scrollTop = 0;
}

function rememberPosition() {
  S.store.pos = { b: S.book, c: S.chapter };
  S.pending ||= {};
  S.pending.pos = S.store.pos;
  saveLocal(`bb-store-${S.config.uid}`, JSON.stringify(S.store));
  clearTimeout(S.saveTimer);
  S.saveTimer = setTimeout(flush, 1500);
}

function step(delta) {
  let b = S.book;
  let c = S.chapter + delta;
  if (c < 1) { b = (b + 65) % 66; c = S.data.books[b][1].length; }
  else if (c > S.data.books[b][1].length) { b = (b + 1) % 66; c = 1; }
  S.book = b; S.chapter = c; S.selected.clear(); S.noteOpen = false; S.flash = "";
  rememberPosition();
  render();
  S.root.querySelector(".bb-body").scrollTop = 0;
}

function toast(message) {
  const note = S.root.querySelector(".bb-toast");
  note.textContent = message;
  note.classList.add("on");
  setTimeout(() => note.classList.remove("on"), 1600);
}

async function copySelection() {
  const keys = [...S.selected].sort((a, b) => {
    const x = parseKey(a); const y = parseKey(b);
    return x[1] - y[1] || x[2] - y[2];
  });
  const text = keys.map(key => `${parseKey(key)[2]} ${verseText(...parseKey(key))}`).join(" ");
  const [b, c] = parseKey(keys[0]);
  const range = keys.length > 1 ? `${parseKey(keys[0])[2]}-${parseKey(keys[keys.length - 1])[2]}` : parseKey(keys[0])[2];
  try {
    await navigator.clipboard.writeText(`“${text}” — ${bookName(b)} ${c}:${range}`);
    toast("Copiado");
  } catch { toast("No se pudo copiar"); }
}

function closeFrame() {
  const frame = S.root?.querySelector(".bb-frame");
  if (!frame || frame.hidden) return false;
  frame.hidden = true;
  frame.querySelector("iframe").src = "about:blank";
  return true;
}

function handleClick(event) {
  const verse = event.target.closest(".bb-verse");
  const control = event.target.closest("[data-bb]");
  if (verse && !control) {
    const key = verse.dataset.key;
    if (S.selected.has(key)) S.selected.delete(key); else S.selected.add(key);
    S.flash = "";
    verse.classList.toggle("sel", S.selected.has(key));
    if (!S.selected.size) S.noteOpen = false;
    updateBar();
    return;
  }
  if (!control) return;
  const action = control.dataset.bb;
  const keys = [...S.selected];
  switch (action) {
    case "toggle": setOpen(!S.open); break;
    case "close": setOpen(false); break;
    case "tab": S.tab = control.dataset.tab; render(); break;
    case "prev": step(-1); break;
    case "next": step(1); break;
    case "go": goTo(control.dataset.ref); break;
    case "color": keys.forEach(key => patch("h", key, control.dataset.color)); S.selected.clear(); S.noteOpen = false; render(); break;
    case "uncolor": keys.forEach(key => patch("h", key, null)); S.selected.clear(); S.noteOpen = false; render(); break;
    case "fav": {
      const all = keys.every(key => S.store.f[key]);
      keys.forEach(key => patch("f", key, all ? null : true));
      render();
      break;
    }
    case "note": S.noteOpen = !S.noteOpen; updateBar(); break;
    case "savenote": {
      const text = S.root.querySelector(".bb-note textarea").value.trim();
      keys.forEach(key => patch("n", key, text || null));
      S.noteOpen = false; S.selected.clear(); render(); toast("Nota guardada");
      break;
    }
    case "copy": copySelection(); break;
    case "ext": openExternal(control.dataset.title, control.dataset.url); break;
    case "unext": closeFrame(); break;
    case "clear": S.selected.clear(); S.noteOpen = false; render(); break;
    case "filter": S.savedFilter = control.dataset.filter; render(); break;
    case "drop": {
      event.stopPropagation();
      patch(control.dataset.group, control.dataset.key, null);
      render();
      break;
    }
    case "more": S.searchLimit += SEARCH_PAGE; renderResults(); break;
    case "font": S.font = Math.min(30, Math.max(14, S.font + Number(control.dataset.delta))); saveLocal("bb-font", String(S.font)); render(); break;
    case "theme": {
      const order = ["light", "sepia", "dark"];
      S.theme = order[(order.indexOf(S.theme) + 1) % order.length];
      saveLocal("bb-theme", S.theme);
      S.root.dataset.theme = S.theme;
      break;
    }
    default: break;
  }
}

function handleInput(event) {
  const target = event.target;
  if (target.dataset.bb === "query") { S.query = target.value; S.searchLimit = SEARCH_PAGE; renderResults(); }
}

function handleChange(event) {
  const target = event.target;
  if (target.dataset.bb === "book") { S.book = Number(target.value); S.chapter = 1; S.selected.clear(); S.flash = ""; rememberPosition(); render(); }
  if (target.dataset.bb === "chapter") { S.chapter = Number(target.value); S.selected.clear(); S.flash = ""; rememberPosition(); render(); }
}

async function setOpen(open) {
  S.open = open;
  S.root.classList.toggle("open", open);
  S.root.querySelector(".bb-toggle").setAttribute("aria-expanded", String(open));
  if (!open) return;
  try {
    await loadBible();
    if (S.store.pos && !S.restored) { S.book = S.store.pos.b; S.chapter = S.store.pos.c; S.restored = true; }
    render();
  } catch (error) {
    S.root.querySelector(".bb-body").innerHTML = `<p class="bb-empty">${esc(error.message)}</p>`;
  }
}

export function installBible(config) {
  removeBible();
  S.config = config;
  S.restored = false;
  S.store = { h: {}, f: {}, n: {}, pos: null };
  try {
    const cached = JSON.parse(local(`bb-store-${config.uid}`, "null"));
    if (cached) S.store = { h: cached.h || {}, f: cached.f || {}, n: cached.n || {}, pos: cached.pos || null };
  } catch { /* copia local dañada */ }
  config.load().then(remote => {
    if (!remote) return;
    S.store = { h: { ...S.store.h, ...(remote.h || {}) }, f: { ...S.store.f, ...(remote.f || {}) }, n: { ...S.store.n, ...(remote.n || {}) }, pos: remote.pos || S.store.pos };
    if (S.open && S.data) render();
  }).catch(error => console.warn("No se pudo leer tu Biblia guardada.", error));
  const root = document.createElement("div");
  root.className = "bb-root";
  root.dataset.theme = S.theme;
  root.innerHTML = `<button type="button" class="bb-toggle" data-bb="toggle" aria-expanded="false" aria-controls="bb-panel">Abrir mi Biblia</button>
    <aside id="bb-panel" class="bb-panel" aria-label="Mi Biblia">
      <header class="bb-head"><div><strong>📖 Mi Biblia</strong></div>
        <div class="bb-tools"><button type="button" data-bb="font" data-delta="-2" aria-label="Letra más pequeña">A−</button><button type="button" data-bb="font" data-delta="2" aria-label="Letra más grande">A+</button><button type="button" data-bb="theme" aria-label="Cambiar tema">◐</button><button type="button" data-bb="close" aria-label="Cerrar">✕</button></div></header>
      <nav class="bb-tabs"></nav><div class="bb-body"></div><div id="bb-bar" class="bb-bar" hidden></div><div class="bb-toast" role="status"></div>
            <div class="bb-frame" hidden><header><button type="button" data-bb="unext">← Volver</button><strong></strong></header><iframe title="Versión bíblica" referrerpolicy="no-referrer" loading="lazy"></iframe><small>Texto consultado en BibleGateway.</small></div>
    </aside>`;
  root.addEventListener("click", handleClick);
  root.addEventListener("input", handleInput);
  root.addEventListener("change", handleChange);
  S.keyHandler = event => {
    if (!S.open) return;
    if (event.key === "Escape") { if (!closeFrame()) setOpen(false); }
    else if (S.tab === "read" && !/INPUT|TEXTAREA|SELECT/.test(event.target.tagName)) {
      if (event.key === "ArrowRight") step(1);
      if (event.key === "ArrowLeft") step(-1);
    }
  };
  document.addEventListener("keydown", S.keyHandler);
  document.addEventListener("click", openFromDashboard);
  document.body.append(root);
  S.root = root;
  render();
}

export function removeBible() {
  if (S.keyHandler) document.removeEventListener("keydown", S.keyHandler);
  document.removeEventListener("click", openFromDashboard);
  flush();
  S.root?.remove();
  S.root = null;
  S.open = false;
  S.selected.clear();
  S.noteOpen = false;
}
