// Js/chat.js — Chat interno en tiempo real entre vecinos, veterinarias y refugios (G.A.R.R.A)
import { auth, db } from './firebase-config.js';
import { ref, get, push, set, update, onValue } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-database.js";
import { requireAuth } from './auth.js';
import { showToast } from './app.js';

function escapeHtml(str) {
    return String(str || '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
}

function normalizeText(str) {
    return String(str || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();
}

function getInitials(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return 'V';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

function formatChatTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    const now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    if (sameDay) {
        return d.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });
    }
    return d.toLocaleDateString('es-MX', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export function buildChatId(uidA, uidB) {
    return [String(uidA), String(uidB)].sort().join('__');
}

export function initInternalChat({
    getLoggedUser,
    getNeighbors,
    onOpenNeighborProfile,
    onNavigateToNeighbors
}) {
    const chatBtn = document.getElementById('dash-chat-btn');
    const chatBadge = document.getElementById('dash-chat-badge');
    const chatModal = document.getElementById('chat-modal');
    const btnCloseChat = document.getElementById('btn-close-chat-modal');
    const btnNewFromNeighbors = document.getElementById('btn-chat-new-from-neighbors');

    const sidebarPanel = document.getElementById('chat-sidebar-panel');
    const threadPanel = document.getElementById('chat-thread-panel');
    const searchInput = document.getElementById('chat-search-input');
    const conversationsList = document.getElementById('chat-conversations-list');
    const conversationsEmpty = document.getElementById('chat-conversations-empty');

    const threadPlaceholder = document.getElementById('chat-thread-placeholder');
    const threadActive = document.getElementById('chat-thread-active');
    const btnMobileBack = document.getElementById('btn-chat-mobile-back');
    const activeAvatar = document.getElementById('chat-active-avatar');
    const activeInitials = document.getElementById('chat-active-initials');
    const activeNameEl = document.getElementById('chat-active-name');
    const activeRoleEl = document.getElementById('chat-active-role');
    const activeSubtitleEl = document.getElementById('chat-active-subtitle');
    const btnViewProfile = document.getElementById('btn-chat-view-profile');

    const messagesContainer = document.getElementById('chat-messages-container');
    const messagesList = document.getElementById('chat-messages-list');
    const sendForm = document.getElementById('form-chat-send');
    const messageInput = document.getElementById('chat-message-input');
    const sendBtn = document.getElementById('btn-chat-send');

    let currentUid = null;
    let userChats = [];
    let unsubscribeInbox = null;
    let unsubscribeMessages = null;
    let activeChatId = null;
    let activeOtherUser = null; // { uid, nombre, foto, rol, colonia }

    function isModalOpen() {
        return Boolean(chatModal && !chatModal.classList.contains('hidden'));
    }

    function showMobileView(view) {
        if (!sidebarPanel || !threadPanel) return;
        if (view === 'thread') {
            sidebarPanel.classList.add('hidden', 'md:flex');
            threadPanel.classList.remove('hidden');
            threadPanel.classList.add('flex');
        } else {
            sidebarPanel.classList.remove('hidden');
            threadPanel.classList.add('hidden', 'md:flex');
        }
    }

    function stopMessagesListener() {
        if (unsubscribeMessages) {
            unsubscribeMessages();
            unsubscribeMessages = null;
        }
    }

    function closeChatModal() {
        if (!chatModal) return;
        chatModal.classList.add('hidden');
        chatModal.classList.remove('flex');
        document.body.classList.remove('overflow-hidden');
        stopMessagesListener();
        activeChatId = null;
        activeOtherUser = null;
        threadActive?.classList.add('hidden');
        threadPlaceholder?.classList.remove('hidden');
        showMobileView('list');
    }

    function openChatModal() {
        requireAuth(() => {
            if (!chatModal) return;
            chatModal.classList.remove('hidden');
            chatModal.classList.add('flex');
            document.body.classList.add('overflow-hidden');
            if (!activeChatId) {
                showMobileView('list');
            }
            renderConversationsList();
        }, 'Inicia sesión para abrir el chat interno de G.A.R.R.A.');
    }

    function updateUnreadBadge() {
        if (!chatBadge) return;
        const totalUnread = userChats.reduce((acc, c) => acc + (Number(c.noLeidos) || 0), 0);
        if (totalUnread > 0) {
            chatBadge.textContent = totalUnread > 9 ? '9+' : String(totalUnread);
            chatBadge.classList.remove('hidden');
        } else {
            chatBadge.classList.add('hidden');
        }
    }

    function renderConversationsList() {
        if (!conversationsList || !conversationsEmpty) return;

        const q = normalizeText(searchInput?.value || '');
        const filtered = userChats.filter((c) => {
            if (!q) return true;
            return normalizeText(`${c.otroNombre || ''} ${c.ultimoMensaje || ''}`).includes(q);
        });

        conversationsList.innerHTML = '';
        if (filtered.length === 0) {
            conversationsEmpty.classList.remove('hidden');
            return;
        }
        conversationsEmpty.classList.add('hidden');

        filtered.forEach((chat) => {
            const isSelected = chat.chatId === activeChatId;
            const unread = Number(chat.noLeidos) || 0;
            const roleLower = String(chat.otroRol || '').toLowerCase();
            const showRole = roleLower.includes('veterinaria') || roleLower.includes('refugio');
            const avatarMarkup = chat.otroFoto
                ? `<img src="${escapeHtml(chat.otroFoto)}" alt="${escapeHtml(chat.otroNombre)}" class="w-10 h-10 rounded-xl object-cover shrink-0 border border-slate-200 dark:border-slate-700">`
                : `<div class="w-10 h-10 rounded-xl bg-brand-100 dark:bg-brand-500/20 text-brand-700 dark:text-brand-300 font-black text-xs flex items-center justify-center shrink-0">${escapeHtml(getInitials(chat.otroNombre))}</div>`;

            const li = document.createElement('li');
            li.innerHTML = `
              <button type="button" data-select-chat-uid="${escapeHtml(chat.otroUid)}" class="w-full text-left px-3.5 py-3 flex items-center gap-3 transition ${
                  isSelected
                      ? 'bg-brand-50 dark:bg-brand-500/15'
                      : 'hover:bg-white dark:hover:bg-slate-800/70'
              }">
                ${avatarMarkup}
                <div class="min-w-0 flex-1">
                  <div class="flex items-center justify-between gap-2">
                    <div class="flex items-center gap-1.5 min-w-0">
                      <p class="text-xs font-bold text-slate-900 dark:text-white truncate">${escapeHtml(chat.otroNombre || 'Vecino')}</p>
                      ${showRole ? `<span class="px-1.5 py-0.5 rounded bg-brand-100 dark:bg-brand-500/20 text-brand-700 dark:text-brand-300 text-[9px] font-bold shrink-0">${escapeHtml(chat.otroRol)}</span>` : ''}
                    </div>
                    <span class="text-[10px] text-slate-400 shrink-0">${escapeHtml(formatChatTime(chat.actualizadoEn))}</span>
                  </div>
                  <div class="flex items-center justify-between gap-2 mt-0.5">
                    <p class="text-[11px] truncate ${unread > 0 ? 'font-bold text-slate-800 dark:text-slate-100' : 'text-slate-500 dark:text-slate-400'}">
                      ${chat.ultimoRemitenteUid === currentUid ? 'Tú: ' : ''}${escapeHtml(chat.ultimoMensaje || 'Sin mensajes aún')}
                    </p>
                    ${unread > 0 ? `<span class="min-w-[18px] h-[18px] px-1 rounded-full bg-brand-600 text-white text-[10px] font-black flex items-center justify-center shrink-0">${unread > 9 ? '9+' : unread}</span>` : ''}
                  </div>
                </div>
              </button>
            `;
            conversationsList.appendChild(li);
        });
    }

    async function resolveUserProfile(targetUid) {
        const neighbors = typeof getNeighbors === 'function' ? (getNeighbors() || []) : [];
        const cached = neighbors.find((n) => n.uid === targetUid);
        if (cached) {
            return {
                uid: targetUid,
                nombre: cached.displayName,
                foto: cached.foto || '',
                rol: cached.isVet ? 'Veterinaria' : (cached.isRefugio ? 'Refugio' : 'Persona Normal'),
                colonia: cached.colonia || '',
                privacidad: cached.privacidad || {}
            };
        }

        // Respaldo directo desde Firebase si aún no estaba en caché
        const [uSnap, aSnap] = await Promise.all([
            get(ref(db, `Usuarios/${targetUid}`)),
            get(ref(db, `Aliados/${targetUid}`))
        ]);
        const u = uSnap.exists() ? (uSnap.val() || {}) : {};
        const a = aSnap.exists() ? (aSnap.val() || {}) : null;
        const rolStr = String(u.Rol || 'Persona Normal');
        const rolLower = rolStr.toLowerCase();
        const isAlly = rolLower.includes('veterinaria') || rolLower.includes('refugio');
        const fullName = `${u.Nombres || ''} ${u.Apellidos || ''}`.trim() || 'Vecino de G.A.R.R.A';

        return {
            uid: targetUid,
            nombre: (isAlly && a?.nombre) ? a.nombre : fullName,
            foto: u.Foto_Perfil || '',
            rol: rolStr,
            colonia: a?.colonia || u.Colonia || '',
            privacidad: u.privacidad || {}
        };
    }

    function renderMessages(messages) {
        if (!messagesList) return;
        messagesList.innerHTML = '';

        if (messages.length === 0) {
            messagesList.innerHTML = `
              <div class="text-center py-10 space-y-1.5">
                <i class="fas fa-hand-sparkles text-2xl text-brand-400"></i>
                <p class="text-xs font-bold text-slate-700 dark:text-slate-200">Inicia la conversación con ${escapeHtml(activeOtherUser?.nombre || 'este vecino')}</p>
                <p class="text-[11px] text-slate-400">Tus mensajes aparecen al instante y se guardan en tiempo real.</p>
              </div>
            `;
            return;
        }

        messages.forEach((msg) => {
            const isMine = msg.remitenteUid === currentUid;
            const row = document.createElement('div');
            row.className = `flex ${isMine ? 'justify-end' : 'justify-start'}`;
            row.innerHTML = `
              <div class="max-w-[82%] sm:max-w-[75%] px-3.5 py-2.5 rounded-2xl shadow-sm space-y-1 ${
                  isMine
                      ? 'bg-brand-500 text-white rounded-br-md'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 rounded-bl-md'
              }">
                <p class="text-xs sm:text-[13px] leading-relaxed whitespace-pre-wrap break-words">${escapeHtml(msg.texto || '')}</p>
                <p class="text-[10px] text-right ${isMine ? 'text-white/75' : 'text-slate-400'}">${escapeHtml(formatChatTime(msg.creadoEn))}</p>
              </div>
            `;
            messagesList.appendChild(row);
        });

        if (messagesContainer) {
            messagesContainer.scrollTop = messagesContainer.scrollHeight;
        }
    }

    async function markChatRead(chatId) {
        if (!currentUid || !chatId) return;
        const entry = userChats.find((c) => c.chatId === chatId);
        if (!entry || !entry.noLeidos) return;
        try {
            await update(ref(db, `Chats/bandejas/${currentUid}/${chatId}`), { noLeidos: 0 });
        } catch (_) {}
    }

    async function openChatWithUser(targetUid, prefillText = '') {
        if (!targetUid) return;
        requireAuth(async () => {
            if (!auth.currentUser) return;
            const myUid = auth.currentUser.uid;
            currentUid = myUid;

            if (targetUid === myUid) {
                showToast('No puedes iniciar un chat contigo mismo.', 'info');
                return;
            }

            try {
                const otherProfile = await resolveUserProfile(targetUid);
                const myData = typeof getLoggedUser === 'function' ? (getLoggedUser() || {}) : {};
                const myBlocked = Array.isArray(myData?.privacidad?.bloqueados) ? myData.privacidad.bloqueados : [];
                const theirBlocked = Array.isArray(otherProfile?.privacidad?.bloqueados) ? otherProfile.privacidad.bloqueados : [];
                if (myBlocked.includes(targetUid) || theirBlocked.includes(myUid)) {
                    showToast('No es posible iniciar una conversación con este usuario.', 'error');
                    return;
                }

                activeOtherUser = otherProfile;
                activeChatId = buildChatId(myUid, targetUid);

                // Asegurar que exista el nodo unificado Chats/conversaciones/{chatId}/participantes
                try {
                    const chatSnap = await get(ref(db, `Chats/conversaciones/${activeChatId}/participantes`));
                    if (!chatSnap.exists()) {
                        await set(ref(db, `Chats/conversaciones/${activeChatId}/participantes`), {
                            [myUid]: true,
                            [targetUid]: true
                        });
                    }
                } catch (_) {}

                // Abrir modal y actualizar encabezado del hilo activo
                if (chatModal && chatModal.classList.contains('hidden')) {
                    chatModal.classList.remove('hidden');
                    chatModal.classList.add('flex');
                    document.body.classList.add('overflow-hidden');
                }

                threadPlaceholder?.classList.add('hidden');
                threadActive?.classList.remove('hidden');
                showMobileView('thread');

                if (otherProfile.foto && activeAvatar && activeInitials) {
                    activeAvatar.src = otherProfile.foto;
                    activeAvatar.classList.remove('hidden');
                    activeInitials.classList.add('hidden');
                } else if (activeAvatar && activeInitials) {
                    activeAvatar.classList.add('hidden');
                    activeInitials.textContent = getInitials(otherProfile.nombre);
                    activeInitials.classList.remove('hidden');
                }

                if (activeNameEl) activeNameEl.textContent = otherProfile.nombre;
                if (activeRoleEl) {
                    const rl = String(otherProfile.rol || '').toLowerCase();
                    const isAlly = rl.includes('veterinaria') || rl.includes('refugio');
                    activeRoleEl.textContent = isAlly ? otherProfile.rol : '';
                    activeRoleEl.classList.toggle('hidden', !isAlly);
                }
                if (activeSubtitleEl) {
                    activeSubtitleEl.textContent = otherProfile.colonia
                        ? `Col. ${otherProfile.colonia}`
                        : 'Chat interno G.A.R.R.A';
                }

                renderConversationsList();
                await markChatRead(activeChatId);

                // Suscripción en tiempo real a Chats/conversaciones/{chatId}/mensajes
                stopMessagesListener();
                if (messagesList) {
                    messagesList.innerHTML = '<p class="text-xs text-slate-400 text-center py-6"><i class="fas fa-spinner fa-spin mr-1"></i> Cargando mensajes...</p>';
                }
                const msgsRef = ref(db, `Chats/conversaciones/${activeChatId}/mensajes`);
                unsubscribeMessages = onValue(msgsRef, (snap) => {
                    const raw = snap.exists() ? (snap.val() || {}) : {};
                    const msgs = Object.entries(raw)
                        .map(([id, item]) => ({ id, ...(item || {}) }))
                        .sort((a, b) => (a.creadoEn || 0) - (b.creadoEn || 0));
                    renderMessages(msgs);
                    if (isModalOpen() && activeChatId) {
                        markChatRead(activeChatId);
                    }
                });

                if (messageInput) {
                    if (prefillText && !messageInput.value.trim()) {
                        messageInput.value = prefillText;
                    }
                    setTimeout(() => messageInput.focus(), 60);
                }
            } catch (err) {
                console.error('Error abriendo conversación de chat:', err);
                showToast('No se pudo abrir la conversación en Firebase.', 'error');
            }
        }, 'Inicia sesión para chatear en tiempo real con este vecino.');
    }

    function subscribeForUser(uid) {
        if (unsubscribeInbox) {
            unsubscribeInbox();
            unsubscribeInbox = null;
        }
        stopMessagesListener();
        currentUid = uid || null;
        userChats = [];
        updateUnreadBadge();
        renderConversationsList();

        if (!uid) {
            if (isModalOpen()) closeChatModal();
            return;
        }

        const inboxRef = ref(db, `Chats/bandejas/${uid}`);
        unsubscribeInbox = onValue(inboxRef, (snap) => {
            if (!snap.exists()) {
                userChats = [];
            } else {
                const raw = snap.val() || {};
                userChats = Object.entries(raw)
                    .map(([chatId, item]) => ({ chatId, ...(item || {}) }))
                    .sort((a, b) => (b.actualizadoEn || 0) - (a.actualizadoEn || 0));
            }
            updateUnreadBadge();
            renderConversationsList();

            // Si estamos leyendo activamente el chat con nuevos mensajes, limpiar no leídos
            if (isModalOpen() && activeChatId) {
                const currentEntry = userChats.find((c) => c.chatId === activeChatId);
                if (currentEntry && Number(currentEntry.noLeidos) > 0) {
                    markChatRead(activeChatId);
                }
            }
        });
    }

    sendForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!auth.currentUser || !activeChatId || !activeOtherUser) return;
        const texto = messageInput?.value.trim() || '';
        if (!texto) return;

        const myUid = auth.currentUser.uid;
        const otherUid = activeOtherUser.uid;
        const myData = typeof getLoggedUser === 'function' ? (getLoggedUser() || {}) : {};
        const myRol = String(myData.Rol || 'Persona Normal');
        const myName = myData.displayName || `${myData.Nombres || ''} ${myData.Apellidos || ''}`.trim() || auth.currentUser.email || 'Vecino';
        const myFoto = myData.Foto_Perfil || '';
        const nowTs = Date.now();

        if (sendBtn) sendBtn.disabled = true;
        if (messageInput) messageInput.value = '';

        try {
            // 1. Actualizar metadatos y participantes en el nodo unificado Chats/conversaciones/{chatId}
            await update(ref(db, `Chats/conversaciones/${activeChatId}`), {
                participantes: {
                    [myUid]: true,
                    [otherUid]: true
                },
                ultimoMensaje: texto,
                ultimoRemitenteUid: myUid,
                actualizadoEn: nowTs
            });

            // 2. Guardar mensaje dentro de Chats/conversaciones/{chatId}/mensajes/{msgId}
            await set(push(ref(db, `Chats/conversaciones/${activeChatId}/mensajes`)), {
                remitenteUid: myUid,
                remitenteNombre: myName,
                texto,
                creadoEn: nowTs
            });

            // 3. Actualizar bandeja propia (noLeidos = 0) y bandeja del destinatario (+1 no leído)
            let otherUnread = 0;
            try {
                const otherInboxSnap = await get(ref(db, `Chats/bandejas/${otherUid}/${activeChatId}/noLeidos`));
                otherUnread = otherInboxSnap.exists() ? (Number(otherInboxSnap.val()) || 0) : 0;
            } catch (_) {}

            await Promise.all([
                set(ref(db, `Chats/bandejas/${myUid}/${activeChatId}`), {
                    chatId: activeChatId,
                    otroUid: otherUid,
                    otroNombre: activeOtherUser.nombre,
                    otroFoto: activeOtherUser.foto || '',
                    otroRol: activeOtherUser.rol || 'Persona Normal',
                    ultimoMensaje: texto,
                    ultimoRemitenteUid: myUid,
                    actualizadoEn: nowTs,
                    noLeidos: 0
                }),
                set(ref(db, `Chats/bandejas/${otherUid}/${activeChatId}`), {
                    chatId: activeChatId,
                    otroUid: myUid,
                    otroNombre: myName,
                    otroFoto: myFoto,
                    otroRol: myRol,
                    ultimoMensaje: texto,
                    ultimoRemitenteUid: myUid,
                    actualizadoEn: nowTs,
                    noLeidos: otherUnread + 1
                })
            ]);

            messageInput?.focus();
        } catch (err) {
            console.error('Error enviando mensaje de chat:', err);
            if (messageInput && !messageInput.value) messageInput.value = texto;
            showToast('No se pudo enviar el mensaje. Verifica tu conexión o reglas de Firebase.', 'error');
        } finally {
            if (sendBtn) sendBtn.disabled = false;
        }
    });

    chatBtn?.addEventListener('click', () => {
        document.getElementById('dash-notif-dropdown')?.classList.add('hidden');
        document.getElementById('dash-profile-dropdown')?.classList.add('hidden');
        document.getElementById('colonia-picker-dropdown')?.classList.add('hidden');
        openChatModal();
    });

    btnCloseChat?.addEventListener('click', closeChatModal);
    chatModal?.addEventListener('click', (e) => {
        if (e.target === chatModal) closeChatModal();
    });

    btnMobileBack?.addEventListener('click', () => {
        stopMessagesListener();
        activeChatId = null;
        activeOtherUser = null;
        threadActive?.classList.add('hidden');
        threadPlaceholder?.classList.remove('hidden');
        showMobileView('list');
        renderConversationsList();
    });

    btnNewFromNeighbors?.addEventListener('click', () => {
        closeChatModal();
        if (typeof onNavigateToNeighbors === 'function') {
            onNavigateToNeighbors();
        }
    });

    btnViewProfile?.addEventListener('click', () => {
        const uid = activeOtherUser?.uid;
        if (!uid) return;
        closeChatModal();
        if (typeof onOpenNeighborProfile === 'function') {
            onOpenNeighborProfile(uid);
        }
    });

    searchInput?.addEventListener('input', renderConversationsList);

    conversationsList?.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-select-chat-uid]');
        if (!btn) return;
        openChatWithUser(btn.dataset.selectChatUid);
    });

    return {
        subscribeForUser,
        openChatModal,
        closeChatModal,
        openChatWithUser,
        isOpen: isModalOpen
    };
}
