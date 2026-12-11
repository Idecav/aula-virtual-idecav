import { escapeHtml as esc } from "./rich-text.js";

let disposeChat = null;
const reactions = ["👍", "❤️", "😂", "😮", "😢", "🙏"];
const pinDurations = { hour: 3600000, day: 86400000, week: 604800000 };

export function removeChat() {
  if (disposeChat) disposeChat();
  disposeChat = null;
}

export function installChat({ db, user, firestore, report }) {
  removeChat();
  const { collection, doc, setDoc, addDoc, updateDoc, deleteDoc, deleteField, FieldPath, Timestamp, getDoc, getDocs, getDocsFromServer, query, where, orderBy, endBefore, limitToLast, onSnapshot, serverTimestamp, writeBatch, runTransaction } = firestore;
  const root = document.createElement("div");
  root.className = "chat-root";
  root.innerHTML = `<button type="button" class="chat-toggle" aria-expanded="false" aria-controls="chat-panel">Chat <span class="chat-badge" hidden></span></button>
    <aside id="chat-panel" class="chat-panel" aria-label="Chat en vivo" hidden>
      <header class="chat-head">
        <strong>Chat en vivo</strong>
        <div class="chat-head-actions">
          <details class="chat-settings">
            <summary aria-label="Configuración del chat">⚙</summary>
            <div class="chat-settings-menu">
              <details class="chat-group-create"><summary>Crear grupo de trabajo</summary><div class="chat-setting-row"><label>Nombre del grupo <input class="chat-group-name" maxlength="80" placeholder="Nombre del grupo"></label><button type="button" data-chat-action="create-group">Crear grupo</button></div></details>
              <section class="chat-group-invite" aria-label="Configuración del grupo"></section>
            </div>
          </details>
          <button type="button" data-chat="close" aria-label="Cerrar chat">×</button>
        </div>
      </header>
      <nav class="chat-picker" aria-label="Conversaciones"></nav>
      <div class="chat-online" aria-label="Miembros en línea"></div>
      <section class="chat-invitations" aria-label="Invitaciones a grupos"></section>
      <section class="chat-private-state" aria-live="polite"></section>
      <p class="chat-status" role="status"></p>
      <section class="chat-pins" aria-label="Mensajes fijados" hidden></section>
      <button type="button" class="chat-older" hidden>Cargar mensajes anteriores</button>
      <div class="chat-messages" role="log" aria-label="Mensajes" aria-live="polite"></div>
      <form class="chat-form"><div class="chat-label-row"><label class="chat-label" for="chat-text">Mensaje</label><span class="chat-login-notice" aria-live="polite"></span></div><textarea id="chat-text" maxlength="2000" rows="2" required placeholder="Escribe tu mensaje"></textarea><button type="submit">Enviar</button></form>
    </aside>`;
  document.body.append(root);
  const panel = root.querySelector(".chat-panel");
  const toggle = root.querySelector(".chat-toggle");
  const badge = root.querySelector(".chat-badge");
  const picker = root.querySelector(".chat-picker");
  const onlineList = root.querySelector(".chat-online");
  const status = root.querySelector(".chat-status");
  const messageList = root.querySelector(".chat-messages");
  const pinList = root.querySelector(".chat-pins");
  const olderButton = root.querySelector(".chat-older");
  const form = root.querySelector(".chat-form");
  const input = root.querySelector("textarea");
  const send = form.querySelector("button");
  const loginNotice = root.querySelector(".chat-login-notice");
  const invitationsList = root.querySelector(".chat-invitations");
  const groupInvite = root.querySelector(".chat-group-invite");
  const groupCreate = root.querySelector(".chat-group-create");
  const chatSettings = root.querySelector(".chat-settings");
  const privateState = root.querySelector(".chat-private-state");
  const hiddenChatsRef = collection(db, "users", user.uid, "hiddenChats");
  const hiddenChats = new Map();
  const reopeningChats = new Set();
  const profiles = new Map();
  const messages = new Map();
  const roomStops = new Map();
  const privateRooms = new Map();
  const workGroups = new Map();
  const workStops = new Map();
  const invitations = new Map();
  const promotedKeys = [];
  const expiryTimers = new Map();
  const cleanupInProgress = new Set();
  const receiptsInProgress = new Set();
  const unread = new Map();
  let pins = [];
  let pinTimer = null;
  let isAdmin = false;
  let selected = "";
  let selectedGroup = "";
  let open = false;
  let sending = false;
  let active = true;
  let roomsReady = false;
  let groupsReady = false;
  let hiddenReady = false;
  let stopGroups = null;
  let groupWatchIsAdmin = null;
  let renderedKey = null;
  let baseTitle = document.title;
  const presence = new Map();
  const loginQueue = [];
  let loginTimer = null;
  let presenceTimer = null;
  const presenceDisplayTimer = setInterval(() => { if (active) renderPicker(); }, 15000);
  let presenceStarted = false;
  let presenceReady = false;
  const roomId = other => [user.uid, other].sort().join("_");
  const selectedKey = () => selectedGroup ? `work:${selectedGroup}` : selected ? roomId(selected) : "group";
  const acceptedRoom = room => !!room && (!room.state || room.state === "accepted");
  const week = 7 * 86400000;
  const canRenew = (id, room) => !!room?.createdAt && ["pending", "rejected"].includes(room.state) &&
    room.createdAt.toMillis() + week <= Date.now() && messages.get(id)?.ready && !messages.get(id).items.has("request");
  const totalUnread = () => [...unread.values()].reduce((sum, count) => sum + count, 0) +
    [...invitations.values()].filter(invite => invite.status === "pending").length;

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
  function showNextLogin() {
    if (!active || loginTimer || !loginQueue.length) return;
    if (!profiles.has(loginQueue[0].id)) return;
    const { id, time } = loginQueue.shift();
    const name = profiles.get(id)?.name || "Un alumno";
    loginNotice.textContent = `${name} ha iniciado sesión a las ${time.toLocaleTimeString("es-CL", { hour: "2-digit", minute: "2-digit", hour12: false })}`;
    loginTimer = setTimeout(() => {
      loginNotice.textContent = "";
      loginTimer = null;
      showNextLogin();
    }, 5000);
  }
  async function startPresence(role) {
    if (presenceStarted || role === "admin") return;
    presenceStarted = true;
    try {
      const token = await user.getIdTokenResult();
      const loginAt = Timestamp.fromMillis(Date.parse(token.authTime));
      if (!active) return;
      const heartbeat = () => setDoc(doc(db, "chatPresence", user.uid), {
        role, loginAt, onlineAt: serverTimestamp()
      }).catch(showError);
      heartbeat();
      presenceTimer = setInterval(heartbeat, 30000);
    } catch (error) {
      presenceStarted = false;
      showError(error);
    }
  }
  function renderPicker() {
    const peers = new Set(hiddenReady ? [...privateRooms.entries()].filter(([id]) => !hiddenChats.has(id))
      .map(([, room]) => room.members.find(id => id !== user.uid)) : []);
    if (selected) peers.add(selected);
    const tabs = [{ key: "group", html: `<button type="button" data-chat-key="group" data-unread="${!!unread.get("group")}" data-chat-conversation="" aria-pressed="${!selected && !selectedGroup}">Chat grupal${unread.get("group") ? ` (${unread.get("group")})` : ""}</button>` }];
    [...peers].filter(Boolean).forEach(id => {
        const profile = profiles.get(id);
        const name = profile?.name || "Miembro";
        const image = profile?.photoUrl ? `<img src="${esc(profile.photoUrl)}" alt="">` : esc(name.charAt(0).toUpperCase());
        const count = unread.get(roomId(id)) || 0;
        const closeButton = selected === id
          ? `<button type="button" class="chat-close-private" data-chat-action="close-private" aria-label="Cerrar conversación con ${esc(name)}" title="Cerrar conversación">×</button>`
          : "";
        tabs.push({ key: roomId(id), html: `<span class="chat-person-tab-wrap${!selectedGroup && selected === id ? " is-active" : ""}"><button type="button" class="chat-person-tab" data-chat-key="${esc(roomId(id))}" data-unread="${!!count}" data-chat-conversation="${esc(id)}" aria-pressed="${!selectedGroup && selected === id}" title="${esc(name)}" aria-label="Chat privado con ${esc(name)}${count ? `, ${count} mensajes nuevos` : ""}"><span class="chat-person-photo">${image}</span>${count ? `<span class="chat-person-unread">${count > 99 ? "99+" : count}</span>` : ""}</button>${closeButton}</span>` });
      });
    workGroups.forEach((group, id) => {
      const key = `work:${id}`;
      const count = unread.get(key) || 0;
      tabs.push({ key, html: `<button type="button" data-chat-key="${esc(key)}" data-unread="${!!count}" data-chat-group="${esc(id)}" aria-pressed="${selectedGroup === id}">${esc(group.name)}${count ? ` (${count})` : ""}</button>` });
    });
    const ordered = [...promotedKeys.map(key => tabs.find(tab => tab.key === key)).filter(Boolean),
      ...tabs.filter(tab => !promotedKeys.includes(tab.key))].map(tab => tab.html).join("");
    if (picker.innerHTML !== ordered) picker.innerHTML = ordered;
    const people = [...presence.entries()].filter(([id, value]) => id !== user.uid && value.role !== "admin" &&
      value.onlineAt?.toMillis() > Date.now() - 90000 && profiles.has(id))
      .sort((a, b) => profiles.get(a[0]).name.localeCompare(profiles.get(b[0]).name, "es"));
    const avatars = people.map(([id]) => {
      const profile = profiles.get(id);
      const image = profile.photoUrl ? `<img src="${esc(profile.photoUrl)}" alt="">` : esc(profile.name.charAt(0).toUpperCase());
      return `<button type="button" class="chat-online-avatar" data-chat-conversation="${esc(id)}" title="${esc(profile.name)}" aria-label="Mensaje privado a ${esc(profile.name)}">${image}</button>`;
    }).join("");
    if (onlineList.innerHTML !== avatars) onlineList.innerHTML = avatars;
  }
  function promoteIfOffscreen(key) {
    if (!open) return false;
    const button = [...picker.querySelectorAll("[data-chat-key]")].find(item => item.dataset.chatKey === key);
    const container = picker.getBoundingClientRect();
    const bounds = button?.getBoundingClientRect();
    if (bounds && bounds.left >= container.left && bounds.right <= container.right) return false;
    const index = promotedKeys.indexOf(key);
    if (index !== -1) promotedKeys.splice(index, 1);
    promotedKeys.unshift(key);
    return true;
  }
  function renderConversationControls() {
    const room = selected && !selectedGroup ? privateRooms.get(roomId(selected)) : null;
    const expired = room?.createdAt?.toMillis() + week <= Date.now();
    let text = "";
    if (room?.state === "pending") {
      if (expired) text = canRenew(roomId(selected), room) ? "Puedes enviar una nueva solicitud." : "La solicitud venció; el mensaje se eliminará al conectarse un participante.";
      else if (room.initiatorId === user.uid) text = "Solicitud enviada. Espera la respuesta del destinatario.";
      else text = `Solicitud de mensaje privado <button type="button" data-chat-action="accept-private">Aceptar</button> <button type="button" data-chat-action="reject-private">Rechazar</button>`;
    } else if (room?.state === "rejected") {
      text = canRenew(roomId(selected), room) ? "Puedes enviar una nueva solicitud." : "Solicitud rechazada. El mensaje se eliminará una semana después de enviarse.";
    }
    if (privateState.innerHTML !== text) privateState.innerHTML = text;
    const group = workGroups.get(selectedGroup);
    const blocked = (!!selected && !selectedGroup && (!roomsReady || (!!room && !acceptedRoom(room) && !canRenew(roomId(selected), room)))) ||
      (!!selectedGroup && (!group || !group.members.includes(user.uid) || group.state === "deleting"));
    input.disabled = blocked;
    send.disabled = blocked || sending;
    const pendingInvites = [...invitations.entries()].filter(([, invite]) => invite.status === "pending");
    const invitationHtml = pendingInvites.map(([id, invite]) =>
      `<div>Invitación a ${esc(invite.groupName)} <button type="button" data-chat-action="accept-invite" data-id="${esc(id)}">Aceptar</button> <button type="button" data-chat-action="reject-invite" data-id="${esc(id)}">Rechazar</button></div>`).join("");
    if (invitationsList.innerHTML !== invitationHtml) invitationsList.innerHTML = invitationHtml;
    groupCreate.hidden = !!selected || !!selectedGroup;
    if (group) {
      const previous = groupInvite.querySelector('[data-group-invite]')?.value;
      const previousTransfer = groupInvite.querySelector('[data-group-transfer]')?.value;
      const previousRemove = groupInvite.querySelector('[data-group-remove]')?.value;
      const options = [...profiles.entries()].filter(([id]) => !group.members.includes(id))
        .sort((a, b) => a[1].name.localeCompare(b[1].name, "es"));
      const members = group.members.filter(id => id !== user.uid);
      let html = "";
      if (group.state === "deleting") {
        html = "El grupo se está eliminando.";
      } else if (group.creatorId === user.uid) {
        html = `<strong>Administrar grupo</strong>
          <div class="chat-setting-row"><label>Nombre del grupo <input class="chat-group-edit-name" maxlength="80" value="${esc(group.name)}"></label>
          <button type="button" data-chat-action="edit-group-name">Guardar</button></div>
          <div class="chat-setting-row"><label>Invitar miembro <select data-group-invite aria-label="Miembro para invitar"><option value="">Selecciona un miembro</option>${options.map(([id, profile]) => `<option value="${esc(id)}">${esc(profile.name)}</option>`).join("")}</select></label>
          <button type="button" data-chat-action="invite-member">Invitar</button></div>`;
        if (members.length) {
          html += `<div class="chat-setting-row"><label>Eliminar miembro <select data-group-remove aria-label="Miembro para eliminar"><option value="">Selecciona un miembro</option>${members.map(id => `<option value="${esc(id)}">${esc(profiles.get(id)?.name || id)}</option>`).join("")}</select></label>
            <button type="button" class="chat-setting-danger" data-chat-action="remove-member">Eliminar</button></div>`;
        }
        if (members.length) html += ` <div class="chat-setting-row"><label>Transferir a <select data-group-transfer aria-label="Nuevo creador"><option value="">Selecciona un miembro</option>${members.map(id => `<option value="${esc(id)}">${esc(profiles.get(id)?.name || id)}</option>`).join("")}</select></label> <button type="button" data-chat-action="leave-group">Transferir y salir</button></div>`;
        else html += `<p class="chat-setting-note">Para salir de un grupo sin otros miembros, elimínalo.</p>`;
      } else if (isAdmin) {
        html = `<strong>Administrar grupo</strong>
          <div class="chat-setting-row"><label>Nombre del grupo <input class="chat-group-edit-name" maxlength="80" value="${esc(group.name)}"></label>
          <button type="button" data-chat-action="edit-group-name">Guardar</button></div>
          ${members.length ? `<div class="chat-setting-row"><label>Eliminar miembro <select data-group-remove aria-label="Miembro para eliminar"><option value="">Selecciona un miembro</option>${members.map(id => `<option value="${esc(id)}">${esc(profiles.get(id)?.name || id)}</option>`).join("")}</select></label><button type="button" class="chat-setting-danger" data-chat-action="remove-member">Eliminar</button></div>` : ""}`;
      } else if (group.members.includes(user.uid)) {
        html = `<button type="button" data-chat-action="leave-group">Salir del grupo</button>`;
      } else {
        html = "No perteneces a este grupo.";
      }
      if (isAdmin || group.creatorId === user.uid) html += ` <div class="chat-setting-footer"><button type="button" class="chat-setting-danger" data-chat-action="delete-group">${group.state === "deleting" ? "Continuar eliminación" : "Eliminar grupo"}</button></div>`;
      if (groupInvite.innerHTML !== html) {
        groupInvite.innerHTML = html;
        if (previous && groupInvite.querySelector('[data-group-invite]')) groupInvite.querySelector('[data-group-invite]').value = previous;
        if (previousTransfer && groupInvite.querySelector('[data-group-transfer]')) groupInvite.querySelector('[data-group-transfer]').value = previousTransfer;
        if (previousRemove && groupInvite.querySelector('[data-group-remove]')) groupInvite.querySelector('[data-group-remove]').value = previousRemove;
      }
    } else {
      groupInvite.innerHTML = "";
    }
  }
  function reopenIfNew(id) {
    const hiddenAt = hiddenChats.get(id);
    const history = messages.get(id);
    if (!hiddenAt || !history?.ready || reopeningChats.has(id)) return;
    if (![...history.items.values()].some(({ data }) =>
      data.senderId !== user.uid && data.createdAt &&
      (data.createdAt.seconds > hiddenAt.seconds ||
       (data.createdAt.seconds === hiddenAt.seconds && data.createdAt.nanoseconds > hiddenAt.nanoseconds)))) return;
    reopeningChats.add(id);
    deleteDoc(doc(hiddenChatsRef, id)).catch(showError).finally(() => reopeningChats.delete(id));
  }
  function scheduleExpiry(id, room) {
    clearTimeout(expiryTimers.get(id));
    expiryTimers.delete(id);
    if (!room?.createdAt || !["pending", "rejected"].includes(room.state)) return;
    const delay = room.createdAt.toMillis() + week - Date.now();
    const timer = setTimeout(async () => {
      expiryTimers.delete(id);
      if (!active || cleanupInProgress.has(id)) return;
      cleanupInProgress.add(id);
      try {
        const ref = doc(db, "liveChatPrivate", id, "messages", "request");
        const snapshot = await getDoc(ref);
        if (snapshot.exists()) await deleteDoc(ref);
        if (active && selectedKey() === id) renderConversationControls();
      } catch (error) {
        showError(error);
      } finally {
        cleanupInProgress.delete(id);
      }
    }, Math.max(0, delay));
    expiryTimers.set(id, timer);
  }
  function markVisibleRead() {
    if (!active || !open || document.hidden || !selected || selectedGroup) return;
    const key = selectedKey();
    if (!acceptedRoom(privateRooms.get(key))) return;
    const history = messages.get(key);
    if (!history) return;
    const bounds = messageList.getBoundingClientRect();
    messageList.querySelectorAll(".chat-message").forEach(element => {
      const id = element.dataset.messageId;
      const item = history.items.get(id)?.data;
      const rect = element.getBoundingClientRect();
      const receiptKey = `${key}/${id}`;
      if (!item || item.senderId === user.uid || item.readAt || !item.createdAt ||
          rect.bottom <= bounds.top || rect.top >= bounds.bottom || receiptsInProgress.has(receiptKey)) return;
      receiptsInProgress.add(receiptKey);
      updateDoc(doc(history.ref, id), { readAt: serverTimestamp() }).catch(showError)
        .finally(() => receiptsInProgress.delete(receiptKey));
    });
  }
  function renderPins() {
    clearTimeout(pinTimer);
    const now = Date.now();
    const visible = pins.filter(pin => pin.expiresAt?.toMillis() > now);
    pinList.hidden = !!selected || !!selectedGroup || !visible.length;
    pinList.innerHTML = visible.map(pin => {
      const name = profiles.get(pin.senderId)?.name || "Miembro";
      const expires = pin.expiresAt.toDate().toLocaleString("es-CL", { dateStyle: "short", timeStyle: "short" });
      return `<article class="chat-pin"><strong>📌 ${esc(name)}</strong><p>${esc(pin.text)}</p><small>Fijado hasta ${esc(expires)}</small>${isAdmin ? `<button type="button" data-chat-action="unpin" data-id="${esc(pin.id)}">Desfijar</button>` : ""}</article>`;
    }).join("");
    if (visible.length) pinTimer = setTimeout(renderPins, Math.min(...visible.map(pin => pin.expiresAt.toMillis())) - now + 10);
  }
  function renderMessages(preserveScroll = false) {
    const previousHeight = messageList.scrollHeight;
    const previousTop = messageList.scrollTop;
    const key = selectedKey();
    const openMenus = new Map();
    if (renderedKey === key) {
      messageList.querySelectorAll("details[open]").forEach(details => {
        openMenus.set(details.dataset.messageId, details.querySelector("[data-chat-pin-duration]")?.value);
      });
    }
    renderedKey = key;
    const privateRoom = selected && !selectedGroup ? privateRooms.get(roomId(selected)) : null;
    messageList.classList.toggle("chat-private-pending", privateRoom?.state === "pending");
    const history = messages.get(key);
    const items = history ? [...history.items.values()].sort((a, b) =>
      (a.data.createdAt?.toMillis?.() ?? Number.MAX_SAFE_INTEGER) - (b.data.createdAt?.toMillis?.() ?? Number.MAX_SAFE_INTEGER) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) : [];
    olderButton.hidden = !history?.hasMore;
    olderButton.disabled = !!history?.loading;
    messageList.innerHTML = items.length ? items.map(item => {
      const id = item.id;
      item = item.data;
      const profile = profiles.get(item.senderId);
      const name = profile?.name || "Miembro";
      const image = profile?.photoUrl
        ? `<img src="${esc(profile.photoUrl)}" alt="">`
        : `<span aria-hidden="true">${esc(name.charAt(0).toUpperCase())}</span>`;
      const date = item.createdAt?.toDate ? item.createdAt.toDate().toLocaleString("es-CL", { dateStyle: "short", timeStyle: "short" }) : "";
      const current = item.reactions || {};
      const counts = reactions.map(emoji => {
        const count = Object.values(current).filter(value => value === emoji).length;
        return count ? `<span>${emoji} ${count}</span>` : "";
      }).join("");
      const choices = reactions.map(emoji => `<button type="button" data-chat-action="react" data-id="${esc(id)}" data-emoji="${emoji}" aria-pressed="${current[user.uid] === emoji}" aria-label="Reaccionar con ${emoji}">${emoji}</button>`).join("");
      const privateButton = item.senderId !== user.uid && profile
        ? `<button type="button" data-chat-action="private" data-user="${esc(item.senderId)}">Mensaje privado</button>` : "";
      const pinControls = isAdmin && item.senderId === user.uid && !selected && !selectedGroup
        ? `<label>Fijar durante <select data-chat-pin-duration aria-label="Duración del mensaje fijado"><option value="hour">1 hora</option><option value="day">1 día</option><option value="week">1 semana</option></select></label><button type="button" data-chat-action="pin" data-id="${esc(id)}">Fijar mensaje</button>` : "";
      const receipt = selected && !selectedGroup && item.senderId === user.uid && item.readAt ? `<small class="chat-read">Leído</small>` : "";
      return `<article class="chat-message${item.senderId === user.uid ? " own" : ""}" data-message-id="${esc(id)}"><details class="chat-message-details" data-message-id="${esc(id)}"${openMenus.has(id) ? " open" : ""}><summary><span class="chat-avatar">${image}</span><span class="chat-message-body"><strong>${esc(name)}</strong>${date ? `<time>${esc(date)}</time>` : ""}<span class="chat-message-text">${esc(item.text)}</span>${receipt}${counts ? `<span class="chat-reaction-counts">${counts}</span>` : ""}</span></summary><div class="chat-message-actions"><div class="chat-reaction-picker"><div class="chat-reactions" aria-label="Reacciones">${choices}</div></div><div class="chat-message-secondary-actions">${privateButton}${pinControls}</div></div></details></article>`;
    }).join("") : `<p class="chat-empty">Todavía no hay mensajes en esta conversación.</p>`;
    messageList.querySelectorAll("details[open]").forEach(details => {
      const duration = details.querySelector("[data-chat-pin-duration]");
      if (duration && openMenus.has(details.dataset.messageId)) duration.value = openMenus.get(details.dataset.messageId);
    });
    messageList.scrollTop = preserveScroll ? previousTop + messageList.scrollHeight - previousHeight : messageList.scrollHeight;
    requestAnimationFrame(markVisibleRead);
  }
  function watchMessages(key, ref, ignoreInitial) {
    let first = true;
    const history = { ref, items: new Map(), oldest: null, hasMore: false, loading: false, ready: false };
    messages.set(key, history);
    return onSnapshot(query(ref, orderBy("createdAt"), limitToLast(100)), snapshot => {
      if (!active) return;
      const changes = snapshot.docChanges();
      if (!(first && ignoreInitial)) {
        const incoming = changes.filter(change => change.type === "added" && !change.doc.metadata.hasPendingWrites && change.doc.data().senderId !== user.uid).length;
        if (incoming && !(open && !document.hidden && selectedKey() === key)) {
          const promoted = promoteIfOffscreen(key);
          unread.set(key, (unread.get(key) || 0) + incoming);
          updateBadge();
          renderPicker();
          if (promoted) picker.scrollLeft = 0;
        }
      }
      if (first) {
        history.oldest = snapshot.docs[0] || null;
        history.hasMore = snapshot.docs.length === 100;
      }
      first = false;
      history.ready = true;
      changes.filter(change => change.type === "removed" &&
        (history.items.get(change.doc.id)?.pending || (change.doc.id === "request" && privateRooms.has(key))))
        .forEach(change => history.items.delete(change.doc.id));
      snapshot.docs.forEach(item => history.items.set(item.id, { id: item.id, data: item.data(), pending: item.metadata.hasPendingWrites }));
      if (hiddenReady && hiddenChats.has(key)) reopenIfNew(key);
      if (selectedKey() === key) {
        renderMessages(changes.length > 0 && changes.every(change => change.type === "modified"));
        renderConversationControls();
      }
    }, showError);
  }

  function watchGroups(admin) {
    if (groupWatchIsAdmin === admin) return;
    if (stopGroups) stopGroups();
    workStops.forEach(stop => stop());
    workStops.clear();
    workGroups.clear();
    groupsReady = false;
    groupWatchIsAdmin = admin;
    const ref = collection(db, "chatWorkGroups");
    stopGroups = onSnapshot(admin ? ref : query(ref, where("members", "array-contains", user.uid)), { includeMetadataChanges: true }, snapshot => {
      if (!active) return;
      snapshot.docChanges({ includeMetadataChanges: true }).forEach(change => {
        const id = change.doc.id;
        const group = change.type === "removed" ? null : change.doc.data();
        if (!group) {
          workGroups.delete(id);
          unread.delete(`work:${id}`);
          if (selectedGroup === id) { selectedGroup = ""; selected = ""; }
        } else {
          workGroups.set(id, group);
        }
        const canWatch = group && group.state !== "deleting" && group.members.includes(user.uid);
        if (!canWatch && workStops.has(id)) {
          workStops.get(id)();
          workStops.delete(id);
          messages.delete(`work:${id}`);
        } else if (canWatch && !change.doc.metadata.hasPendingWrites && !workStops.has(id)) {
          workStops.set(id, watchMessages(`work:${id}`, collection(db, "chatWorkGroups", id, "messages"), !groupsReady));
        }
      });
      groupsReady = true;
      updateBadge();
      renderPicker();
      renderConversationControls();
      renderMessages();
      renderPins();
    }, showError);
  }

  const stops = [
    onSnapshot(doc(db, "users", user.uid), snapshot => {
      if (!active || !snapshot.exists()) return;
      const profile = snapshot.data();
      isAdmin = profile.role === "admin";
      watchGroups(isAdmin);
      if (isAdmin && presenceTimer) {
        clearInterval(presenceTimer);
        presenceTimer = null;
        presenceStarted = false;
      } else if (!isAdmin) {
        startPresence(profile.role);
      }
      setDoc(doc(db, "chatProfiles", user.uid), { name: profile.name, photoUrl: profile.photoUrl || "" }).catch(showError);
      renderMessages(true);
      renderPins();
    }, showError),
    onSnapshot(collection(db, "chatPresence"), snapshot => {
      if (!active) return;
      snapshot.docChanges().forEach(change => {
        const previous = presence.get(change.doc.id);
        const current = change.type === "removed" ? null : change.doc.data();
        if (current) presence.set(change.doc.id, current);
        else presence.delete(change.doc.id);
        const loginAt = current?.loginAt?.toMillis();
        if (presenceReady && current?.role === "student" && change.doc.id !== user.uid &&
            loginAt && loginAt !== previous?.loginAt?.toMillis() &&
            Date.now() - loginAt >= 0 && Date.now() - loginAt < 30000) {
          loginQueue.push({ id: change.doc.id, time: new Date(loginAt) });
        }
      });
      presenceReady = true;
      showNextLogin();
      renderPicker();
    }, showError),
    onSnapshot(collection(db, "chatProfiles"), snapshot => {
      if (!active) return;
      profiles.clear();
      snapshot.docs.forEach(item => profiles.set(item.id, item.data()));
      showNextLogin();
      renderPicker();
      renderMessages();
      renderPins();
      renderConversationControls();
    }, showError),
    watchMessages("group", collection(db, "liveChat", "group", "messages"), true),
    onSnapshot(query(collection(db, "liveChat", "group", "pins"), where("expiresAt", ">", Timestamp.now())), snapshot => {
      if (!active) return;
      pins = snapshot.docs.map(item => ({ ...item.data(), id: item.id }));
      renderPins();
    }, showError),
    onSnapshot(query(collection(db, "liveChatPrivate"), where("members", "array-contains", user.uid)), { includeMetadataChanges: true }, snapshot => {
      if (!active) return;
      snapshot.docChanges({ includeMetadataChanges: true }).forEach(change => {
        const id = change.doc.id;
        if (change.type === "removed") privateRooms.delete(id);
        else privateRooms.set(id, change.doc.data());
        if (change.type === "removed") {
          clearTimeout(expiryTimers.get(id));
          expiryTimers.delete(id);
        } else if (!change.doc.metadata.hasPendingWrites) {
          scheduleExpiry(id, change.doc.data());
        }
        if (change.type !== "removed" && !change.doc.metadata.hasPendingWrites && !roomStops.has(id)) {
          roomStops.set(id, watchMessages(id, collection(db, "liveChatPrivate", id, "messages"), !roomsReady));
        } else if (change.type === "removed" && roomStops.has(id)) {
          roomStops.get(id)();
          roomStops.delete(id);
          messages.delete(id);
        }
      });
      roomsReady = true;
      renderPicker();
      renderConversationControls();
      requestAnimationFrame(markVisibleRead);
    }, showError),
    onSnapshot(hiddenChatsRef, snapshot => {
      if (!active) return;
      hiddenChats.clear();
      snapshot.docs.forEach(item => hiddenChats.set(item.id, item.data().hiddenAt));
      hiddenReady = true;
      hiddenChats.forEach((_, id) => reopenIfNew(id));
      renderPicker();
    }, showError),
    onSnapshot(query(collection(db, "chatWorkInvites"), where("recipientId", "==", user.uid)), snapshot => {
      if (!active) return;
      invitations.clear();
      snapshot.docs.forEach(item => invitations.set(item.id, item.data()));
      updateBadge();
      renderConversationControls();
    }, showError)
  ];

  function setOpen(value) {
    open = value;
    panel.hidden = !value;
    toggle.setAttribute("aria-expanded", String(value));
    clearUnread();
    renderPicker();
    renderConversationControls();
    if (value) requestAnimationFrame(markVisibleRead);
    if (value) picker.querySelector("button")?.focus();
    else toggle.focus();
  }
  toggle.addEventListener("click", () => setOpen(!open));
  root.querySelector('[data-chat="close"]').addEventListener("click", () => setOpen(false));
  function chooseConversation(value) {
    selected = value;
    selectedGroup = "";
    if (value && hiddenChats.has(roomId(value))) deleteDoc(doc(hiddenChatsRef, roomId(value))).catch(showError);
    clearUnread();
    renderPicker();
    renderMessages();
    renderPins();
    renderConversationControls();
  }
  root.addEventListener("click", event => {
    const button = event.target.closest("[data-chat-conversation]");
    if (button) chooseConversation(button.dataset.chatConversation);
    const group = event.target.closest("[data-chat-group]");
    if (group && workGroups.has(group.dataset.chatGroup)) {
      selected = "";
      selectedGroup = group.dataset.chatGroup;
      clearUnread();
      renderPicker();
      renderMessages();
      renderPins();
      renderConversationControls();
    }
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
  const visibilityHandler = () => { clearUnread(); renderPicker(); requestAnimationFrame(markVisibleRead); };
  document.addEventListener("visibilitychange", visibilityHandler);
  messageList.addEventListener("scroll", markVisibleRead);
  let reactionPressTimer = null;
  messageList.addEventListener("pointerdown", event => {
    if (event.pointerType === "mouse") return;
    const target = event.target.closest(".chat-avatar, .chat-message-body strong, .chat-message-text");
    if (!target) return;
    const details = target.closest(".chat-message-details");
    reactionPressTimer = window.setTimeout(() => {
      if (details) details.open = true;
      if (navigator.vibrate) navigator.vibrate(35);
      reactionPressTimer = null;
    }, 450);
  });
  ["pointerup", "pointercancel", "pointerleave"].forEach(type =>
    messageList.addEventListener(type, () => {
      if (reactionPressTimer) window.clearTimeout(reactionPressTimer);
      reactionPressTimer = null;
    }));
  messageList.addEventListener("contextmenu", event => {
    const target = event.target.closest(".chat-avatar, .chat-message-body strong, .chat-message-text");
    if (!target) return;
    event.preventDefault();
    target.closest(".chat-message-details").open = true;
  });
  root.addEventListener("click", async event => {
    const button = event.target.closest("[data-chat-action]");
    if (!button || !active) return;
    const action = button.dataset.chatAction;
    const key = selectedKey();
    const history = messages.get(key);
    const message = history?.items.get(button.dataset.id)?.data;
    if (action === "private") {
      if (!profiles.has(button.dataset.user) || button.dataset.user === user.uid) return;
      chooseConversation(button.dataset.user);
      input.focus();
      return;
    }
    button.disabled = true;
    try {
      if (action === "react" && message && reactions.includes(button.dataset.emoji)) {
        const value = message.reactions?.[user.uid] === button.dataset.emoji ? deleteField() : button.dataset.emoji;
        await updateDoc(doc(history.ref, button.dataset.id), new FieldPath("reactions", user.uid), value);
      } else if (action === "pin" && isAdmin && !selected && !selectedGroup && message?.senderId === user.uid) {
        const duration = pinDurations[button.closest(".chat-message-actions").querySelector("[data-chat-pin-duration]").value];
        if (!duration) throw new Error("Selecciona una duración válida.");
        await setDoc(doc(db, "liveChat", "group", "pins", button.dataset.id), {
          senderId: message.senderId, text: message.text, expiresAt: Timestamp.fromMillis(Date.now() + duration)
        });
      } else if (action === "unpin" && isAdmin && !selected && !selectedGroup) {
        await deleteDoc(doc(db, "liveChat", "group", "pins", button.dataset.id));
      } else if ((action === "accept-private" || action === "reject-private") && selected && !selectedGroup) {
        await updateDoc(doc(db, "liveChatPrivate", roomId(selected)), { state: action === "accept-private" ? "accepted" : "rejected" });
      } else if (action === "close-private" && selected && !selectedGroup) {
        const id = roomId(selected);
        if (privateRooms.has(id)) await setDoc(doc(hiddenChatsRef, id), { hiddenAt: serverTimestamp() });
        if (active && selectedKey() === id) chooseConversation("");
      } else if (action === "create-group") {
        const name = root.querySelector(".chat-group-name").value.trim();
        if (!name || name.length > 80) throw new Error("Escribe un nombre de grupo de hasta 80 caracteres.");
        await addDoc(collection(db, "chatWorkGroups"), { name, creatorId: user.uid, members: [user.uid], createdAt: serverTimestamp() });
        root.querySelector(".chat-group-name").value = "";
        root.querySelector(".chat-group-create").open = false;
        chatSettings.open = false;
      } else if (action === "edit-group-name" && selectedGroup) {
        const group = workGroups.get(selectedGroup);
        const name = groupInvite.querySelector(".chat-group-edit-name")?.value.trim();
        if (!group || (!isAdmin && group.creatorId !== user.uid)) throw new Error("No puedes editar este grupo.");
        if (!name || name.length > 80) throw new Error("Escribe un nombre de hasta 80 caracteres.");
        if (!window.confirm("¿Cambiar el nombre del grupo?")) return;
        await updateDoc(doc(db, "chatWorkGroups", selectedGroup), { name });
        status.textContent = "Nombre del grupo actualizado.";
      } else if (action === "remove-member" && selectedGroup) {
        const group = workGroups.get(selectedGroup);
        const memberId = groupInvite.querySelector("[data-group-remove]")?.value;
        if (!group || (!isAdmin && group.creatorId !== user.uid) || !memberId ||
            memberId === user.uid || !group.members.includes(memberId)) {
          throw new Error("Selecciona un miembro válido para eliminar.");
        }
        if (!window.confirm("¿Eliminar a este miembro del grupo?")) return;
        await runTransaction(db, async transaction => {
          const ref = doc(db, "chatWorkGroups", selectedGroup);
          const snapshot = await transaction.get(ref);
          if (!snapshot.exists()) throw new Error("El grupo ya no está disponible.");
          const current = snapshot.data();
          if (current.state === "deleting" || !current.members.includes(memberId)) throw new Error("El miembro ya no pertenece al grupo.");
          transaction.update(ref, { members: current.members.filter(member => member !== memberId) });
        });
        status.textContent = "Miembro eliminado del grupo.";
      } else if (action === "invite-member" && selectedGroup) {
        const group = workGroups.get(selectedGroup);
        const recipientId = groupInvite.querySelector("[data-group-invite]").value;
        if (!group || group.creatorId !== user.uid || !profiles.has(recipientId) || group.members.includes(recipientId)) {
          throw new Error("Selecciona un miembro válido para invitar.");
        }
        await setDoc(doc(db, "chatWorkInvites", `${selectedGroup}_${recipientId}`), {
          groupId: selectedGroup, groupName: group.name, creatorId: user.uid, recipientId, status: "pending"
        });
        status.textContent = "Invitación enviada.";
      } else if (action === "leave-group" && selectedGroup) {
        const id = selectedGroup;
        const group = workGroups.get(id);
        const successor = groupInvite.querySelector("[data-group-transfer]")?.value;
        if (!group || !group.members.includes(user.uid) ||
            (group.creatorId === user.uid && (!successor || !group.members.includes(successor) || successor === user.uid))) {
          throw new Error("Selecciona un miembro válido para transferir el grupo.");
        }
        if (!window.confirm(group.creatorId === user.uid ? "¿Transferir la propiedad y salir del grupo?" : "¿Salir del grupo?")) return;
        await runTransaction(db, async transaction => {
          const ref = doc(db, "chatWorkGroups", id);
          const snapshot = await transaction.get(ref);
          if (!snapshot.exists()) throw new Error("El grupo ya no está disponible.");
          const current = snapshot.data();
          if (current.state === "deleting" || !current.members.includes(user.uid) ||
              (current.creatorId === user.uid && (!successor || !current.members.includes(successor) || successor === user.uid))) {
            throw new Error("El grupo cambió. Vuelve a seleccionar un miembro.");
          }
          const update = { members: current.members.filter(member => member !== user.uid) };
          if (current.creatorId === user.uid) update.creatorId = successor;
          transaction.update(ref, update);
        });
      } else if (action === "delete-group" && selectedGroup) {
        const id = selectedGroup;
        const group = workGroups.get(id);
        if (!group || (!isAdmin && group.creatorId !== user.uid)) throw new Error("No puedes eliminar este grupo.");
        if (!window.confirm("Se eliminarán el grupo y todos sus mensajes e invitaciones para todos. ¿Continuar?")) return;
        const ref = doc(db, "chatWorkGroups", id);
        await runTransaction(db, async transaction => {
          const snapshot = await transaction.get(ref);
          if (!snapshot.exists()) throw new Error("El grupo ya no está disponible.");
          if (snapshot.data().state !== "deleting") transaction.update(ref, { state: "deleting" });
        });
        const groupMessages = collection(db, "chatWorkGroups", id, "messages");
        let page;
        do {
          page = await getDocsFromServer(query(groupMessages, orderBy("createdAt"), limitToLast(100)));
          if (!page.empty) {
            const batch = writeBatch(db);
            page.docs.forEach(item => batch.delete(item.ref));
            await batch.commit();
          }
        } while (!page.empty);
        const groupInvites = await getDocsFromServer(query(collection(db, "chatWorkInvites"), where("groupId", "==", id)));
        for (let offset = 0; offset < groupInvites.docs.length; offset += 400) {
          const batch = writeBatch(db);
          groupInvites.docs.slice(offset, offset + 400).forEach(item => batch.delete(item.ref));
          await batch.commit();
        }
        await deleteDoc(ref);
        if (active) status.textContent = "Grupo y mensajes eliminados.";
      } else if ((action === "accept-invite" || action === "reject-invite") && invitations.has(button.dataset.id)) {
        const invite = invitations.get(button.dataset.id);
        const inviteRef = doc(db, "chatWorkInvites", button.dataset.id);
        if (action === "reject-invite") await updateDoc(inviteRef, { status: "rejected" });
        else await runTransaction(db, async transaction => {
          const groupRef = doc(db, "chatWorkGroups", invite.groupId);
          const group = await transaction.get(groupRef);
          if (!group.exists()) throw new Error("El grupo ya no está disponible.");
          transaction.update(groupRef, { members: [...group.data().members, user.uid] });
          transaction.update(inviteRef, { status: "accepted" });
        });
      }
    } catch (error) {
      showError(error);
      if (action === "delete-group" && active) status.textContent = "No se completó la eliminación. Selecciona el grupo y vuelve a intentarlo.";
    } finally {
      button.disabled = false;
    }
  });
  input.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey ||
        event.isComposing || event.keyCode === 229 || /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)) return;
    event.preventDefault();
    if (!event.repeat && !send.disabled) form.requestSubmit();
  });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (send.disabled) return;
    const text = input.value.trim();
    const recipient = selected;
    const groupId = selectedGroup;
    if (!text || text.length > 2000) {
      status.textContent = "Escribe un mensaje de hasta 2000 caracteres.";
      return;
    }
    sending = true;
    renderConversationControls();
    try {
      let ref = collection(db, "liveChat", "group", "messages");
      if (groupId) {
        ref = collection(db, "chatWorkGroups", groupId, "messages");
      } else if (recipient) {
        const members = [user.uid, recipient].sort();
        const id = roomId(recipient);
        ref = collection(db, "liveChatPrivate", id, "messages");
        const room = privateRooms.get(id);
        if (!room || canRenew(id, room)) {
          if (!roomsReady) throw new Error("Espera a que se carguen tus conversaciones.");
          const batch = writeBatch(db);
          const roomRef = doc(db, "liveChatPrivate", id);
          if (room) batch.update(roomRef, { state: "pending", initiatorId: user.uid, createdAt: serverTimestamp() });
          else batch.set(roomRef, { members, state: "pending", initiatorId: user.uid, createdAt: serverTimestamp() });
          batch.set(doc(ref, "request"), { senderId: user.uid, text, createdAt: serverTimestamp() });
          await batch.commit();
          if (active && input.value.trim() === text) input.value = "";
          return;
        }
        if (!acceptedRoom(room)) throw new Error("La solicitud todavía no ha sido aceptada.");
      }
      await addDoc(ref, { senderId: user.uid, text, createdAt: serverTimestamp() });
      if (active && input.value.trim() === text) input.value = "";
    } catch (error) {
      showError(error);
    } finally {
      sending = false;
      if (active) renderConversationControls();
    }
  });

  disposeChat = () => {
    active = false;
    stops.forEach(stop => stop());
    if (stopGroups) stopGroups();
    roomStops.forEach(stop => stop());
    workStops.forEach(stop => stop());
    expiryTimers.forEach(timer => clearTimeout(timer));
    document.removeEventListener("visibilitychange", visibilityHandler);
    clearTimeout(pinTimer);
    clearTimeout(loginTimer);
    clearInterval(presenceTimer);
    clearInterval(presenceDisplayTimer);
    titleObserver.disconnect();
    document.title = baseTitle;
    root.remove();
  };
}
