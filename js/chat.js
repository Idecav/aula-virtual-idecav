import { escapeHtml as esc } from "./rich-text.js";

let disposeChat = null;

export function removeChat() {
  if (disposeChat) disposeChat();
  disposeChat = null;
}

export function installChat({ db, user, firestore, report }) {
  removeChat();
  const { collection, doc, setDoc, addDoc, getDocs, query, where, orderBy, endBefore, limitToLast, onSnapshot, serverTimestamp } = firestore;
  const root = document.createElement("div");
  root.className = "chat-root";
  root.innerHTML = `<button type="button" class="chat-toggle" aria-expanded="false" aria-controls="chat-panel">Chat <span class="chat-badge" hidden></span></button>
    <aside id="chat-panel" class="chat-panel" aria-label="Chat en vivo" hidden>
      <header class="chat-head"><strong>Chat en vivo</strong><button type="button" data-chat="close" aria-label="Cerrar chat">×</button></header>
      <label class="chat-picker">Conversación<select aria-label="Elegir conversación"><option value="">Chat grupal</option></select></label>
      <p class="chat-status" role="status">Conectando al chat...</p>
      <button type="button" class="chat-older" hidden>Cargar mensajes anteriores</button>
      <div class="chat-messages" role="log" aria-label="Mensajes" aria-live="polite"></div>
      <form class="chat-form"><label class="chat-label" for="chat-text">Mensaje</label><textarea id="chat-text" maxlength="2000" rows="2" required placeholder="Escribe tu mensaje"></textarea><button type="submit">Enviar</button></form>
    </aside>`;
  document.body.append(root);
  const panel = root.querySelector(".chat-panel");
  const toggle = root.querySelector(".chat-toggle");
  const badge = root.querySelector(".chat-badge");
  const select = root.querySelector("select");
  const status = root.querySelector(".chat-status");
  const messageList = root.querySelector(".chat-messages");
  const olderButton = root.querySelector(".chat-older");
  const form = root.querySelector("form");
  const input = root.querySelector("textarea");
  const send = form.querySelector("button");
  const profiles = new Map();
  const messages = new Map();
  const roomStops = new Map();
  const unread = new Map();
  let selected = "";
  let open = false;
  let active = true;
  let roomsReady = false;
  let baseTitle = document.title;
  const roomId = other => [user.uid, other].sort().join("_");
  const selectedKey = () => selected ? roomId(selected) : "group";
  const totalUnread = () => [...unread.values()].reduce((sum, count) => sum + count, 0);

  function updateBadge() {
    const count = totalUnread();
    badge.hidden = count === 0;
    badge.textContent = count > 99 ? "99+" : String(count);
    toggle.setAttribute("aria-label", count ? `Abrir chat, ${count} mensajes nuevos` : "Abrir chat");
    const title = `${count ? `(${count > 99 ? "99+" : count}) ` : ""}${baseTitle}`;
    if (document.title !== title) document.title = title;
  }
  const titleObserver = new MutationObserver(() => {
    const title = document.title.replace(/^\(\d+\+?\) /, "");
    if (title !== baseTitle) baseTitle = title;
    updateBadge();
  });
  const titleElement = document.querySelector("title");
  if (titleElement) titleObserver.observe(titleElement, { childList: true, characterData: true, subtree: true });

  function clearUnread() {
    if (!open || document.hidden) return;
    unread.delete(selectedKey());
    updateBadge();
  }
  function showError(error) {
    if (!active) return;
    status.textContent = "No se pudo conectar al chat. Revisa la conexión y las reglas de Firestore.";
    report(error);
  }
  function renderPicker() {
    const people = [...profiles.entries()].filter(([id]) => id !== user.uid)
      .sort((a, b) => a[1].name.localeCompare(b[1].name, "es"));
    select.innerHTML = `<option value="">Chat grupal${unread.get("group") ? ` (${unread.get("group")})` : ""}</option>` +
      people.map(([id, profile]) => `<option value="${esc(id)}">${esc(profile.name)}${unread.get(roomId(id)) ? ` (${unread.get(roomId(id))})` : ""}</option>`).join("");
    if (selected && !profiles.has(selected)) select.insertAdjacentHTML("beforeend", `<option value="${esc(selected)}">Miembro</option>`);
    select.value = selected;
  }
  function renderMessages(preserveScroll = false) {
    const previousHeight = messageList.scrollHeight;
    const previousTop = messageList.scrollTop;
    const history = messages.get(selectedKey());
    const items = history ? [...history.items.values()].sort((a, b) =>
      (a.data.createdAt?.toMillis?.() ?? Number.MAX_SAFE_INTEGER) - (b.data.createdAt?.toMillis?.() ?? Number.MAX_SAFE_INTEGER) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) : [];
    olderButton.hidden = !history?.hasMore;
    olderButton.disabled = !!history?.loading;
    messageList.innerHTML = items.length ? items.map(item => {
      item = item.data;
      const profile = profiles.get(item.senderId);
      const name = profile?.name || "Miembro";
      const image = profile?.photoUrl
        ? `<img src="${esc(profile.photoUrl)}" alt="">`
        : `<span aria-hidden="true">${esc(name.charAt(0).toUpperCase())}</span>`;
      const date = item.createdAt?.toDate ? item.createdAt.toDate().toLocaleString("es-CL", { dateStyle: "short", timeStyle: "short" }) : "";
      return `<article class="chat-message${item.senderId === user.uid ? " own" : ""}"><div class="chat-avatar">${image}</div><div><strong>${esc(name)}</strong>${date ? `<time>${esc(date)}</time>` : ""}<p>${esc(item.text)}</p></div></article>`;
    }).join("") : `<p class="chat-empty">Todavía no hay mensajes en esta conversación.</p>`;
    messageList.scrollTop = preserveScroll ? previousTop + messageList.scrollHeight - previousHeight : messageList.scrollHeight;
  }
  function watchMessages(key, ref, ignoreInitial) {
    let first = true;
    const history = { ref, items: new Map(), oldest: null, hasMore: false, loading: false };
    messages.set(key, history);
    return onSnapshot(query(ref, orderBy("createdAt"), limitToLast(100)), snapshot => {
      if (!active) return;
      const changes = snapshot.docChanges();
      if (!(first && ignoreInitial)) {
        const incoming = changes.filter(change => change.type === "added" && !change.doc.metadata.hasPendingWrites && change.doc.data().senderId !== user.uid).length;
        if (incoming && !(open && !document.hidden && selectedKey() === key)) {
          unread.set(key, (unread.get(key) || 0) + incoming);
          updateBadge();
          renderPicker();
        }
      }
      if (first) {
        history.oldest = snapshot.docs[0] || null;
        history.hasMore = snapshot.docs.length === 100;
      }
      first = false;
      snapshot.docs.forEach(item => history.items.set(item.id, { id: item.id, data: item.data() }));
      if (selectedKey() === key) renderMessages();
    }, showError);
  }

  const stops = [
    onSnapshot(doc(db, "users", user.uid), snapshot => {
      if (!active || !snapshot.exists()) return;
      const profile = snapshot.data();
      setDoc(doc(db, "chatProfiles", user.uid), { name: profile.name, photoUrl: profile.photoUrl || "" }).catch(showError);
    }, showError),
    onSnapshot(collection(db, "chatProfiles"), snapshot => {
      if (!active) return;
      profiles.clear();
      snapshot.docs.forEach(item => profiles.set(item.id, item.data()));
      renderPicker();
      renderMessages();
      status.textContent = "Elige el chat grupal o un miembro para conversar.";
    }, showError),
    watchMessages("group", collection(db, "liveChat", "group", "messages"), true),
    onSnapshot(query(collection(db, "liveChatPrivate"), where("members", "array-contains", user.uid)), { includeMetadataChanges: true }, snapshot => {
      if (!active) return;
      snapshot.docChanges({ includeMetadataChanges: true }).forEach(change => {
        const id = change.doc.id;
        if (change.type !== "removed" && !change.doc.metadata.hasPendingWrites && !roomStops.has(id)) {
          roomStops.set(id, watchMessages(id, collection(db, "liveChatPrivate", id, "messages"), !roomsReady));
        } else if (change.type === "removed" && roomStops.has(id)) {
          roomStops.get(id)();
          roomStops.delete(id);
          messages.delete(id);
        }
      });
      roomsReady = true;
    }, showError)
  ];

  function setOpen(value) {
    open = value;
    panel.hidden = !value;
    toggle.setAttribute("aria-expanded", String(value));
    clearUnread();
    renderPicker();
    if (value) select.focus();
    else toggle.focus();
  }
  toggle.addEventListener("click", () => setOpen(!open));
  root.querySelector('[data-chat="close"]').addEventListener("click", () => setOpen(false));
  select.addEventListener("change", () => {
    selected = select.value;
    clearUnread();
    renderPicker();
    renderMessages();
  });
  olderButton.addEventListener("click", async () => {
    const key = selectedKey();
    const history = messages.get(key);
    if (!history?.oldest || history.loading || !history.hasMore) return;
    history.loading = true;
    olderButton.disabled = true;
    try {
      const snapshot = await getDocs(query(history.ref, orderBy("createdAt"), endBefore(history.oldest), limitToLast(100)));
      if (!active) return;
      snapshot.docs.forEach(item => history.items.set(item.id, { id: item.id, data: item.data() }));
      if (snapshot.docs.length) history.oldest = snapshot.docs[0];
      history.hasMore = snapshot.docs.length === 100;
      if (selectedKey() === key) renderMessages(true);
    } catch (error) {
      showError(error);
    } finally {
      history.loading = false;
      if (active && selectedKey() === key) olderButton.disabled = false;
    }
  });
  const visibilityHandler = () => { clearUnread(); renderPicker(); };
  document.addEventListener("visibilitychange", visibilityHandler);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const text = input.value.trim();
    const recipient = selected;
    if (!text || text.length > 2000) {
      status.textContent = "Escribe un mensaje de hasta 2000 caracteres.";
      return;
    }
    send.disabled = true;
    try {
      let ref = collection(db, "liveChat", "group", "messages");
      if (recipient) {
        const members = [user.uid, recipient].sort();
        const id = roomId(recipient);
        await setDoc(doc(db, "liveChatPrivate", id), { members });
        ref = collection(db, "liveChatPrivate", id, "messages");
      }
      await addDoc(ref, { senderId: user.uid, text, createdAt: serverTimestamp() });
      if (active && input.value.trim() === text) input.value = "";
    } catch (error) {
      showError(error);
    } finally {
      if (active) send.disabled = false;
    }
  });

  disposeChat = () => {
    active = false;
    stops.forEach(stop => stop());
    roomStops.forEach(stop => stop());
    document.removeEventListener("visibilitychange", visibilityHandler);
    titleObserver.disconnect();
    document.title = baseTitle;
    root.remove();
  };
}
