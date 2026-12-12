// Js/admin.js — Panel Administrador Completo para G.A.R.R.A
import { auth, db } from './firebase-config.js';
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js";
import { ref, get, set, update, remove, push } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-database.js";

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function norm(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function fmtDate(val) {
  if (!val) return '—';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return String(val);
  return d.toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function showToast(msg, type = 'success') {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const styles = {
    success: 'bg-slate-900 text-white border-emerald-500/60',
    info: 'bg-slate-900 text-white border-brand-500/60',
    error: 'bg-red-600 text-white border-red-400'
  };
  const el = document.createElement('div');
  el.className = `pointer-events-auto px-4 py-3 rounded-xl border shadow-lg text-xs font-bold ${styles[type] || styles.success}`;
  el.textContent = msg;
  container.appendChild(el);
  setTimeout(() => el.remove(), 3500);
}

const KNOWN_ROOT_NODES = [
  'Usuarios',
  'Aliados',
  'Publicaciones',
  'Animales',
  'Bitacora_Animal',
  'Seguidores_Animal',
  'Postulaciones_Adopcion',
  'Notificaciones',
  'Chats'
];

let adminUid = null;
let dbSnapshot = {}; // Snapshot completo de la raíz "/"
let currentAllyFilter = 'pendiente';
let jsonModalState = { mode: 'edit', path: '', rootNode: '' };

const loadingEl = document.getElementById('admin-loading');
const deniedEl = document.getElementById('admin-denied');
const deniedMsgEl = document.getElementById('admin-denied-msg');
const appEl = document.getElementById('admin-app');

const jsonModal = document.getElementById('admin-json-modal');
const jsonModalTitle = document.getElementById('json-modal-title');
const jsonModalPath = document.getElementById('json-modal-path');
const jsonModalNewKeyWrap = document.getElementById('json-modal-newkey-wrap');
const jsonModalNewKey = document.getElementById('json-modal-newkey');
const jsonModalEditor = document.getElementById('json-modal-editor');
const jsonModalError = document.getElementById('json-modal-error');

function openJsonModal({ title, path, value, mode = 'edit', rootNode = '' }) {
  jsonModalState = { mode, path, rootNode };
  if (jsonModalTitle) jsonModalTitle.textContent = title || 'Editar en Firebase';
  if (jsonModalPath) jsonModalPath.textContent = `/${path}`;
  if (jsonModalNewKeyWrap) jsonModalNewKeyWrap.classList.toggle('hidden', mode !== 'create');
  if (jsonModalNewKey) jsonModalNewKey.value = '';
  if (jsonModalEditor) jsonModalEditor.value = JSON.stringify(value ?? {}, null, 2);
  jsonModalError?.classList.add('hidden');
  jsonModal?.classList.remove('hidden');
  jsonModal?.classList.add('flex');
}

function closeJsonModal() {
  jsonModal?.classList.add('hidden');
  jsonModal?.classList.remove('flex');
}

document.getElementById('btn-close-json-modal')?.addEventListener('click', closeJsonModal);
document.getElementById('btn-cancel-json-modal')?.addEventListener('click', closeJsonModal);
jsonModal?.addEventListener('click', (e) => {
  if (e.target === jsonModal) closeJsonModal();
});

document.getElementById('btn-save-json-modal')?.addEventListener('click', async () => {
  if (!jsonModalEditor) return;
  let parsed;
  try {
    parsed = JSON.parse(jsonModalEditor.value);
  } catch (err) {
    if (jsonModalError) {
      jsonModalError.textContent = `JSON inválido: ${err.message}`;
      jsonModalError.classList.remove('hidden');
    }
    return;
  }

  try {
    if (jsonModalState.mode === 'create') {
      const customKey = jsonModalNewKey?.value.trim() || '';
      const targetRef = customKey
        ? ref(db, `${jsonModalState.rootNode}/${customKey}`)
        : push(ref(db, jsonModalState.rootNode));
      await set(targetRef, parsed);
      showToast(`Registro creado en /${jsonModalState.rootNode}/${targetRef.key}`, 'success');
    } else {
      await set(ref(db, jsonModalState.path), parsed);
      showToast(`Cambios guardados en /${jsonModalState.path}`, 'success');
    }
    closeJsonModal();
    await reloadAllData();
  } catch (err) {
    console.error('Error guardando JSON:', err);
    showToast('No se pudo guardar en Firebase. Revisa las reglas de Admin.', 'error');
  }
});

// Navegación lateral (un solo panel visible a la vez)
document.querySelectorAll('.admin-nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const targetId = btn.dataset.adminSection;
    document.querySelectorAll('.admin-nav-btn').forEach((b) => {
      const active = b === btn;
      b.classList.toggle('bg-brand-500', active);
      b.classList.toggle('text-white', active);
      b.classList.toggle('font-bold', active);
      b.classList.toggle('text-slate-600', !active);
      b.classList.toggle('dark:text-slate-300', !active);
      b.classList.toggle('font-semibold', !active);
    });
    document.querySelectorAll('.admin-section').forEach((sec) => {
      sec.classList.toggle('hidden', sec.id !== targetId);
    });
  });
});

function getUserDisplayName(uid) {
  const u = dbSnapshot.Usuarios?.[uid];
  if (!u) return uid;
  const full = `${u.Nombres || ''} ${u.Apellidos || ''}`.trim();
  return full || u.Correo || uid;
}

/**
 * Unifica conversaciones de Chats/conversaciones + Chats/bandejas (+ nodos legacy si existieran)
 * en una sola lista de chats con sus personas participantes y mensajes juntos.
 */
function buildUnifiedChats() {
  const map = new Map();

  // 1. Nuevo nodo unificado: Chats/conversaciones
  const convs = dbSnapshot.Chats?.conversaciones || {};
  Object.entries(convs).forEach(([chatId, conv]) => {
    const participantes = Object.keys(conv?.participantes || {});
    const mensajes = Object.entries(conv?.mensajes || {})
      .map(([msgId, m]) => ({ id: msgId, path: `Chats/conversaciones/${chatId}/mensajes/${msgId}`, ...(m || {}) }))
      .sort((a, b) => (a.creadoEn || 0) - (b.creadoEn || 0));

    map.set(chatId, {
      chatId,
      source: 'unified',
      participantes,
      ultimoMensaje: conv?.ultimoMensaje || (mensajes[mensajes.length - 1]?.texto || ''),
      actualizadoEn: conv?.actualizadoEn || (mensajes[mensajes.length - 1]?.creadoEn || 0),
      mensajes,
      bandejas: []
    });
  });

  // 2. Asociar bandejas (personas chat) del nodo unificado Chats/bandejas
  const bandejas = dbSnapshot.Chats?.bandejas || {};
  Object.entries(bandejas).forEach(([uid, userInbox]) => {
    Object.entries(userInbox || {}).forEach(([chatId, entry]) => {
      if (!map.has(chatId)) {
        map.set(chatId, {
          chatId,
          source: 'unified',
          participantes: [uid, entry?.otroUid].filter(Boolean),
          ultimoMensaje: entry?.ultimoMensaje || '',
          actualizadoEn: entry?.actualizadoEn || 0,
          mensajes: [],
          bandejas: []
        });
      }
      map.get(chatId).bandejas.push({
        uid,
        nombre: getUserDisplayName(uid),
        noLeidos: Number(entry?.noLeidos) || 0,
        path: `Chats/bandejas/${uid}/${chatId}`
      });
    });
  });

  // 3. Compatibilidad con nodos legacy (Mensajes_Chat / Chats_Usuario) si hubiera datos anteriores
  const legacyMsgs = dbSnapshot.Mensajes_Chat || {};
  Object.entries(legacyMsgs).forEach(([chatId, msgsObj]) => {
    const msgs = Object.entries(msgsObj || {})
      .map(([msgId, m]) => ({ id: msgId, path: `Mensajes_Chat/${chatId}/${msgId}`, ...(m || {}) }))
      .sort((a, b) => (a.creadoEn || 0) - (b.creadoEn || 0));
    if (!map.has(chatId)) {
      map.set(chatId, {
        chatId,
        source: 'legacy',
        participantes: chatId.split('__').filter(Boolean),
        ultimoMensaje: msgs[msgs.length - 1]?.texto || '',
        actualizadoEn: msgs[msgs.length - 1]?.creadoEn || 0,
        mensajes: msgs,
        bandejas: []
      });
    } else {
      const existing = map.get(chatId);
      existing.mensajes = [...existing.mensajes, ...msgs].sort((a, b) => (a.creadoEn || 0) - (b.creadoEn || 0));
    }
  });

  return Array.from(map.values()).sort((a, b) => (b.actualizadoEn || 0) - (a.actualizadoEn || 0));
}

function renderOverview() {
  const users = Object.values(dbSnapshot.Usuarios || {});
  const allies = Object.values(dbSnapshot.Aliados || {});
  const posts = Object.values(dbSnapshot.Publicaciones || {});
  const animals = Object.values(dbSnapshot.Animales || {});
  const bitacoras = Object.values(dbSnapshot.Bitacora_Animal || {}).reduce(
    (sum, entries) => sum + Object.keys(entries || {}).length,
    0
  );
  const unifiedChats = buildUnifiedChats();
  const totalMsgs = unifiedChats.reduce((sum, c) => sum + c.mensajes.length, 0);

  const bannedCount = users.filter((u) => Boolean(u?.Baneado)).length;
  const pendingAllies = allies.filter((a) => String(a?.estatusSolicitud || 'pendiente') === 'pendiente').length;
  const urgentPosts = posts.filter((p) => p?.tipo === 'emergencia' || p?.tipo === 'denuncia').length;

  document.getElementById('stat-users').textContent = String(users.length);
  document.getElementById('stat-banned').textContent = `${bannedCount} baneado${bannedCount === 1 ? '' : 's'}`;
  document.getElementById('stat-allies-pending').textContent = String(pendingAllies);
  document.getElementById('stat-allies-total').textContent = `${allies.length} aliados en total`;
  document.getElementById('stat-posts').textContent = String(posts.length);
  document.getElementById('stat-posts-urgent').textContent = `${urgentPosts} urgentes/denuncias`;
  document.getElementById('stat-animals').textContent = String(animals.length);
  document.getElementById('stat-bitacoras').textContent = `${bitacoras} registros en bitácora`;
  document.getElementById('stat-chats').textContent = String(unifiedChats.length);
  document.getElementById('stat-messages').textContent = `${totalMsgs} mensajes totales`;
  document.getElementById('stat-root-nodes').textContent = String(Object.keys(dbSnapshot || {}).length);

  // Badges laterales
  const pendingBadge = document.getElementById('nav-badge-pending-allies');
  if (pendingBadge) {
    pendingBadge.textContent = String(pendingAllies);
    pendingBadge.classList.toggle('hidden', pendingAllies === 0);
  }
  document.getElementById('nav-badge-users').textContent = String(users.length);
  document.getElementById('nav-badge-posts').textContent = String(posts.length);
  document.getElementById('nav-badge-animals').textContent = String(animals.length);
  document.getElementById('nav-badge-chats').textContent = String(unifiedChats.length);
}

// =========================================================================
// 2. SOLICITUDES DE ALIADOS (APROBAR / RECHAZAR / EDITAR / BORRAR)
// =========================================================================
function renderAliados() {
  const listEl = document.getElementById('admin-aliados-list');
  if (!listEl) return;

  const entries = Object.entries(dbSnapshot.Aliados || {})
    .map(([uid, a]) => ({ uid, ...(a || {}) }))
    .filter((a) => {
      const st = String(a.estatusSolicitud || (a.verificado ? 'aprobada' : 'pendiente')).toLowerCase();
      if (currentAllyFilter === 'todas') return true;
      return st === currentAllyFilter;
    })
    .sort((a, b) => new Date(b.fechaRegistro || 0) - new Date(a.fechaRegistro || 0));

  if (entries.length === 0) {
    listEl.innerHTML = '<p class="text-xs text-slate-400 text-center py-8">No hay solicitudes en esta categoría.</p>';
    return;
  }

  listEl.innerHTML = entries
    .map((a) => {
      const st = String(a.estatusSolicitud || (a.verificado ? 'aprobada' : 'pendiente')).toLowerCase();
      const statusBadge = st === 'aprobada'
        ? '<span class="px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold">Aprobada</span>'
        : (st === 'rechazada'
          ? '<span class="px-2 py-0.5 rounded-full bg-red-100 dark:bg-red-950/60 text-red-600 dark:text-red-300 text-[10px] font-bold">Rechazada</span>'
          : '<span class="px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 text-[10px] font-bold">Pendiente</span>');

      const tipoLabel = a.tipo === 'refugio' ? 'Refugio' : 'Veterinaria';
      const extraDetails = a.tipo === 'refugio'
        ? `Especies: ${a.especies || '—'} · Capacidad: ${a.capacidad || '—'} · Requisitos: ${a.requisitosAdopcion || '—'}`
        : `Cédula: ${a.cedulaProfesional || '—'} · Servicios: ${a.servicios || '—'}${a.urgencias24h ? ' · Urgencias 24h' : ''}`;

      return `
        <article class="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 space-y-2.5">
          <div class="flex flex-wrap items-start justify-between gap-2">
            <div>
              <div class="flex flex-wrap items-center gap-2">
                <h3 class="text-sm font-black text-slate-900 dark:text-white">${escapeHtml(a.nombre || 'Sin nombre')}</h3>
                <span class="px-2 py-0.5 rounded-full bg-brand-100 dark:bg-brand-500/20 text-brand-700 dark:text-brand-300 text-[10px] font-bold">${tipoLabel}</span>
                ${statusBadge}
              </div>
              <p class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                Solicitante: <strong>${escapeHtml(getUserDisplayName(a.uid))}</strong> (${escapeHtml(a.correo || a.uid)}) · ${escapeHtml(fmtDate(a.fechaRegistro))}
              </p>
            </div>
            <div class="flex flex-wrap items-center gap-1.5">
              ${st !== 'aprobada' ? `<button type="button" data-ally-approve="${escapeHtml(a.uid)}" class="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold transition"><i class="fas fa-check mr-1"></i>Aprobar</button>` : ''}
              ${st !== 'rechazada' ? `<button type="button" data-ally-reject="${escapeHtml(a.uid)}" class="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-[11px] font-bold transition"><i class="fas fa-xmark mr-1"></i>Rechazar</button>` : ''}
              <button type="button" data-edit-path="Aliados/${escapeHtml(a.uid)}" class="px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 text-[11px] font-bold hover:bg-slate-100 dark:hover:bg-slate-800"><i class="fas fa-pen"></i></button>
              <button type="button" data-delete-path="Aliados/${escapeHtml(a.uid)}" class="px-2.5 py-1.5 rounded-xl bg-red-500/10 hover:bg-red-500 hover:text-white text-red-500 text-[11px] font-bold transition"><i class="fas fa-trash"></i></button>
            </div>
          </div>
          <div class="text-xs text-slate-600 dark:text-slate-300 space-y-1">
            <p><i class="fas fa-clock text-brand-500 mr-1.5"></i>Horario: ${escapeHtml(a.horarioAtencion || '—')} · Tel: ${escapeHtml(a.telefono || '—')}</p>
            <p><i class="fas fa-location-dot text-brand-500 mr-1.5"></i>${escapeHtml(a.direccion || '—')}, Col. ${escapeHtml(a.colonia || '—')} (C.P. ${escapeHtml(a.codigoPostal || '—')})</p>
            <p class="text-[11px] text-slate-500 dark:text-slate-400">${escapeHtml(extraDetails)}</p>
            ${a.motivoRechazo ? `<p class="text-[11px] text-red-500 font-semibold">Motivo rechazo: ${escapeHtml(a.motivoRechazo)}</p>` : ''}
          </div>
        </article>
      `;
    })
    .join('');
}

document.querySelectorAll('.ally-filter-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    currentAllyFilter = btn.dataset.allyFilter || 'pendiente';
    document.querySelectorAll('.ally-filter-btn').forEach((b) => {
      const active = b === btn;
      b.classList.toggle('bg-brand-500', active);
      b.classList.toggle('text-white', active);
      b.classList.toggle('font-bold', active);
      b.classList.toggle('text-slate-600', !active);
      b.classList.toggle('dark:text-slate-300', !active);
      b.classList.toggle('font-semibold', !active);
    });
    renderAliados();
  });
});

// =========================================================================
// 3. USUARIOS, ROLES Y BANEOS
// =========================================================================
function renderUsuarios() {
  const listEl = document.getElementById('admin-users-list');
  if (!listEl) return;

  const q = norm(document.getElementById('admin-users-search')?.value || '');
  const filter = document.getElementById('admin-users-filter')?.value || 'todos';

  const users = Object.entries(dbSnapshot.Usuarios || {})
    .map(([uid, u]) => ({ uid, ...(u || {}) }))
    .filter((u) => {
      const rol = norm(u.Rol || 'persona normal');
      if (filter === 'activos' && u.Baneado) return false;
      if (filter === 'baneados' && !u.Baneado) return false;
      if (filter === 'veterinaria' && !rol.includes('veterinaria')) return false;
      if (filter === 'refugio' && !rol.includes('refugio')) return false;
      if (filter === 'admin' && rol !== 'admin') return false;
      if (q) {
        const hay = norm(`${u.uid} ${u.Nombres || ''} ${u.Apellidos || ''} ${u.Correo || ''} ${u.Colonia || ''} ${u.Rol || ''}`);
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .sort((a, b) => (a.Nombres || '').localeCompare(b.Nombres || '', 'es'));

  if (users.length === 0) {
    listEl.innerHTML = '<p class="text-xs text-slate-400 text-center py-8">No se encontraron usuarios.</p>';
    return;
  }

  listEl.innerHTML = users
    .map((u) => {
      const fullName = `${u.Nombres || ''} ${u.Apellidos || ''}`.trim() || 'Sin nombre';
      const isBanned = Boolean(u.Baneado);
      const isSelf = u.uid === adminUid;
      const rol = u.Rol || 'Persona Normal';

      return `
        <article class="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border ${isBanned ? 'border-red-400/70' : 'border-slate-200 dark:border-slate-800'} flex flex-wrap items-center justify-between gap-3">
          <div class="min-w-0 flex-1 space-y-0.5">
            <div class="flex flex-wrap items-center gap-2">
              <h3 class="text-sm font-bold text-slate-900 dark:text-white truncate">${escapeHtml(fullName)}</h3>
              <span class="px-2 py-0.5 rounded-full bg-brand-100 dark:bg-brand-500/20 text-brand-700 dark:text-brand-300 text-[10px] font-bold">${escapeHtml(rol)}</span>
              ${isBanned ? '<span class="px-2 py-0.5 rounded-full bg-red-600 text-white text-[10px] font-black">BANEADO</span>' : ''}
              ${isSelf ? '<span class="px-2 py-0.5 rounded-full bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-[10px] font-bold">Tú</span>' : ''}
            </div>
            <p class="text-[11px] text-slate-500 dark:text-slate-400 truncate">${escapeHtml(u.Correo || 'Sin correo')} · Col. ${escapeHtml(u.Colonia || '—')} · UID: <span class="font-mono">${escapeHtml(u.uid)}</span></p>
            ${isBanned && u.Motivo_Baneo ? `<p class="text-[11px] text-red-500 font-semibold">Motivo: ${escapeHtml(u.Motivo_Baneo)}</p>` : ''}
          </div>

          <div class="flex flex-wrap items-center gap-1.5">
            <select data-user-role-uid="${escapeHtml(u.uid)}" class="px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-bold outline-none" ${isSelf ? 'disabled' : ''}>
              ${['Persona Normal', 'Veterinaria', 'Refugio', 'Admin']
                .map((r) => `<option value="${r}" ${rol === r ? 'selected' : ''}>${r}</option>`)
                .join('')}
            </select>
            ${!isSelf ? `
              <button type="button" data-toggle-ban="${escapeHtml(u.uid)}" class="px-3 py-1.5 rounded-xl text-[11px] font-bold transition ${
                isBanned
                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                  : 'bg-red-600 hover:bg-red-700 text-white'
              }">
                <i class="fas ${isBanned ? 'fa-unlock' : 'fa-ban'} mr-1"></i>${isBanned ? 'Desbanear' : 'Banear'}
              </button>
            ` : ''}
            <button type="button" data-edit-path="Usuarios/${escapeHtml(u.uid)}" class="px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 text-[11px] font-bold hover:bg-slate-100 dark:hover:bg-slate-800" title="Editar JSON"><i class="fas fa-pen"></i></button>
            ${!isSelf ? `<button type="button" data-delete-user="${escapeHtml(u.uid)}" class="px-2.5 py-1.5 rounded-xl bg-red-500/10 hover:bg-red-500 hover:text-white text-red-500 text-[11px] font-bold transition" title="Borrar usuario"><i class="fas fa-trash"></i></button>` : ''}
          </div>
        </article>
      `;
    })
    .join('');
}

document.getElementById('admin-users-search')?.addEventListener('input', renderUsuarios);
document.getElementById('admin-users-filter')?.addEventListener('change', renderUsuarios);

// =========================================================================
// 4. PUBLICACIONES
// =========================================================================
function renderPublicaciones() {
  const listEl = document.getElementById('admin-posts-list');
  if (!listEl) return;

  const q = norm(document.getElementById('admin-posts-search')?.value || '');
  const filter = document.getElementById('admin-posts-filter')?.value || 'todos';

  const posts = Object.entries(dbSnapshot.Publicaciones || {})
    .map(([id, p]) => ({ id, ...(p || {}) }))
    .filter((p) => {
      if (filter !== 'todos' && (p.tipo || 'general') !== filter) return false;
      if (q) {
        const hay = norm(`${p.id} ${p.titulo || ''} ${p.descripcion || ''} ${p.autorNombre || ''} ${p.ubicacion?.colonia || ''}`);
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .sort((a, b) => (b.creadoEn || 0) - (a.creadoEn || 0));

  if (posts.length === 0) {
    listEl.innerHTML = '<p class="text-xs text-slate-400 text-center py-8">No se encontraron publicaciones.</p>';
    return;
  }

  listEl.innerHTML = posts
    .map((p) => {
      const resolved = Boolean(p.resuelto || p.estatus === 'resuelta');
      return `
        <article class="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 flex flex-wrap items-start justify-between gap-3">
          <div class="min-w-0 flex-1 space-y-1">
            <div class="flex flex-wrap items-center gap-2">
              <span class="px-2 py-0.5 rounded-full bg-brand-600 text-white text-[10px] font-bold uppercase">${escapeHtml(p.tipo || 'general')}</span>
              <span class="px-2 py-0.5 rounded-full ${resolved ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200'} text-[10px] font-bold">${resolved ? 'Resuelta' : 'Activa'}</span>
              <h3 class="text-sm font-bold text-slate-900 dark:text-white">${escapeHtml(p.titulo || 'Sin título')}</h3>
            </div>
            <p class="text-xs text-slate-600 dark:text-slate-300 line-clamp-2">${escapeHtml(p.descripcion || '')}</p>
            <p class="text-[11px] text-slate-400">
              Autor: ${escapeHtml(p.autorNombre || p.autorUid || '—')} (${escapeHtml(p.autorRol || 'Persona Normal')}) · Col. ${escapeHtml(p.ubicacion?.colonia || '—')} · ${escapeHtml(fmtDate(p.creadoEn))}
            </p>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <button type="button" data-toggle-post-status="${escapeHtml(p.id)}" class="px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 text-[11px] font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800">
              ${resolved ? 'Reabrir' : 'Resolver'}
            </button>
            <button type="button" data-edit-path="Publicaciones/${escapeHtml(p.id)}" class="px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 text-[11px] font-bold hover:bg-slate-100 dark:hover:bg-slate-800"><i class="fas fa-pen"></i></button>
            <button type="button" data-delete-path="Publicaciones/${escapeHtml(p.id)}" class="px-2.5 py-1.5 rounded-xl bg-red-500/10 hover:bg-red-500 hover:text-white text-red-500 text-[11px] font-bold transition"><i class="fas fa-trash"></i></button>
          </div>
        </article>
      `;
    })
    .join('');
}

document.getElementById('admin-posts-search')?.addEventListener('input', renderPublicaciones);
document.getElementById('admin-posts-filter')?.addEventListener('change', renderPublicaciones);

// =========================================================================
// 5. ANIMALES Y BITÁCORAS
// =========================================================================
function renderAnimales() {
  const listEl = document.getElementById('admin-animals-list');
  if (!listEl) return;

  const q = norm(document.getElementById('admin-animals-search')?.value || '');
  const bitacoraAll = dbSnapshot.Bitacora_Animal || {};
  const followersAll = dbSnapshot.Seguidores_Animal || {};

  const animals = Object.entries(dbSnapshot.Animales || {})
    .map(([id, a]) => ({ id, ...(a || {}) }))
    .filter((a) => {
      if (!q) return true;
      const c = a.caracteristicas || {};
      return norm(`${a.id} ${a.tipoAnimal || ''} ${c.color || ''} ${c.raza || ''} ${a.estadoSalud || ''} ${a.veterinariaAsignadaNombre || ''}`).includes(q);
    })
    .sort((a, b) => (b.actualizadoEn || b.creadoEn || 0) - (a.actualizadoEn || a.creadoEn || 0));

  if (animals.length === 0) {
    listEl.innerHTML = '<p class="text-xs text-slate-400 text-center py-8">No hay animales registrados.</p>';
    return;
  }

  listEl.innerHTML = animals
    .map((a) => {
      const c = a.caracteristicas || {};
      const entries = Object.entries(bitacoraAll[a.id] || {})
        .map(([regId, r]) => ({ regId, ...(r || {}) }))
        .sort((x, y) => (y.creadoEn || 0) - (x.creadoEn || 0));
      const followersCount = Object.values(followersAll[a.id] || {}).filter(Boolean).length;

      const entriesHtml = entries.length === 0
        ? '<p class="text-[11px] text-slate-400">Sin entradas en bitácora.</p>'
        : entries
            .map((e) => `
              <div class="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 flex items-start justify-between gap-2 text-[11px]">
                <div class="min-w-0">
                  <p class="font-bold text-slate-800 dark:text-slate-100">${escapeHtml(e.reportadoPorNombre || 'Vecino')} · <span class="text-brand-600 dark:text-brand-400">${escapeHtml(e.estadoSalud || 'sano')}</span> · ${escapeHtml(fmtDate(e.creadoEn))}</p>
                  <p class="text-slate-600 dark:text-slate-300 mt-0.5">${escapeHtml(e.condiciones || '')}</p>
                </div>
                <div class="flex items-center gap-1 shrink-0">
                  <button type="button" data-edit-path="Bitacora_Animal/${escapeHtml(a.id)}/${escapeHtml(e.regId)}" class="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-brand-600"><i class="fas fa-pen"></i></button>
                  <button type="button" data-delete-path="Bitacora_Animal/${escapeHtml(a.id)}/${escapeHtml(e.regId)}" class="px-2 py-1 rounded-lg text-red-500 hover:bg-red-500 hover:text-white"><i class="fas fa-trash"></i></button>
                </div>
              </div>
            `)
            .join('');

      return `
        <article class="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 space-y-3">
          <div class="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 class="text-sm font-black text-slate-900 dark:text-white">
                ${escapeHtml(a.tipoAnimal || 'Animal')} · ${escapeHtml(c.color || 'Sin color')} (${escapeHtml(c.raza || 'Mestizo')})
              </h3>
              <p class="text-[11px] text-slate-500 dark:text-slate-400">
                Estado: <strong>${escapeHtml(a.estadoActual || '—')}</strong> · Salud: <strong>${escapeHtml(a.estadoSalud || 'sano')}</strong> · ${followersCount} seguidores · ${entries.length} entradas
              </p>
              <p class="text-[11px] ${a.veterinariaAsignadaUid ? 'text-emerald-600 dark:text-emerald-400 font-bold' : 'text-slate-400'}">
                <i class="fas fa-stethoscope mr-1"></i>${a.veterinariaAsignadaUid ? `Veterinaria asignada: ${escapeHtml(a.veterinariaAsignadaNombre || a.veterinariaAsignadaUid)}` : 'Sin veterinaria asignada'}
              </p>
            </div>
            <div class="flex flex-wrap items-center gap-1.5">
              ${a.veterinariaAsignadaUid ? `<button type="button" data-clear-animal-vet="${escapeHtml(a.id)}" class="px-2.5 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500 hover:text-white text-amber-600 text-[11px] font-bold transition">Quitar vet</button>` : ''}
              <button type="button" data-edit-path="Animales/${escapeHtml(a.id)}" class="px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 text-[11px] font-bold"><i class="fas fa-pen"></i></button>
              <button type="button" data-delete-animal="${escapeHtml(a.id)}" class="px-2.5 py-1.5 rounded-xl bg-red-500/10 hover:bg-red-500 hover:text-white text-red-500 text-[11px] font-bold transition"><i class="fas fa-trash"></i></button>
            </div>
          </div>
          <div class="space-y-1.5">${entriesHtml}</div>
        </article>
      `;
    })
    .join('');
}

document.getElementById('admin-animals-search')?.addEventListener('input', renderAnimales);

// =========================================================================
// 6. CHATS UNIFICADOS (PERSONAS + MENSAJES JUNTOS)
// =========================================================================
function renderChats() {
  const listEl = document.getElementById('admin-chats-list');
  if (!listEl) return;

  const q = norm(document.getElementById('admin-chats-search')?.value || '');
  const chats = buildUnifiedChats().filter((c) => {
    if (!q) return true;
    const names = c.participantes.map(getUserDisplayName).join(' ');
    const msgsText = c.mensajes.map((m) => m.texto || '').join(' ');
    return norm(`${c.chatId} ${names} ${c.ultimoMensaje} ${msgsText}`).includes(q);
  });

  if (chats.length === 0) {
    listEl.innerHTML = '<p class="text-xs text-slate-400 text-center py-8">No hay conversaciones registradas en el nodo Chats.</p>';
    return;
  }

  listEl.innerHTML = chats
    .map((c) => {
      const participantsBadges = c.participantes
        .map((uid) => {
          const inbox = c.bandejas.find((b) => b.uid === uid);
          const unread = inbox?.noLeidos ? ` (${inbox.noLeidos} sin leer)` : '';
          return `<span class="px-2 py-0.5 rounded-full bg-brand-100 dark:bg-brand-500/20 text-brand-700 dark:text-brand-300 text-[10px] font-bold">${escapeHtml(getUserDisplayName(uid))}${unread}</span>`;
        })
        .join('');

      const msgsHtml = c.mensajes.length === 0
        ? '<p class="text-[11px] text-slate-400">Sin mensajes en esta conversación.</p>'
        : c.mensajes
            .map((m) => `
              <div class="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 flex items-start justify-between gap-2 text-[11px]">
                <div class="min-w-0">
                  <p class="font-bold text-slate-800 dark:text-slate-100">${escapeHtml(m.remitenteNombre || getUserDisplayName(m.remitenteUid))} <span class="font-normal text-slate-400">· ${escapeHtml(fmtDate(m.creadoEn))}</span></p>
                  <p class="text-slate-600 dark:text-slate-300 mt-0.5 whitespace-pre-wrap break-words">${escapeHtml(m.texto || '')}</p>
                </div>
                <div class="flex items-center gap-1 shrink-0">
                  <button type="button" data-edit-path="${escapeHtml(m.path)}" class="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-brand-600"><i class="fas fa-pen"></i></button>
                  <button type="button" data-delete-path="${escapeHtml(m.path)}" class="px-2 py-1 rounded-lg text-red-500 hover:bg-red-500 hover:text-white"><i class="fas fa-trash"></i></button>
                </div>
              </div>
            `)
            .join('');

      return `
        <article class="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 space-y-3">
          <div class="flex flex-wrap items-start justify-between gap-2">
            <div class="space-y-1">
              <div class="flex flex-wrap items-center gap-1.5">
                <i class="fas fa-comments text-brand-500 text-xs"></i>
                ${participantsBadges}
              </div>
              <p class="text-[10px] font-mono text-slate-400">ID: ${escapeHtml(c.chatId)} · ${c.mensajes.length} mensaje(s) · Actualizado: ${escapeHtml(fmtDate(c.actualizadoEn))}</p>
            </div>
            <div class="flex items-center gap-1.5">
              ${c.source === 'unified' ? `<button type="button" data-edit-path="Chats/conversaciones/${escapeHtml(c.chatId)}" class="px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 text-[11px] font-bold"><i class="fas fa-pen"></i></button>` : ''}
              <button type="button" data-delete-chat="${escapeHtml(c.chatId)}" class="px-3 py-1.5 rounded-xl bg-red-500/10 hover:bg-red-500 hover:text-white text-red-500 text-[11px] font-bold transition">
                <i class="fas fa-trash mr-1"></i>Borrar chat
              </button>
            </div>
          </div>
          <div class="space-y-1.5 max-h-64 overflow-y-auto pr-1">${msgsHtml}</div>
        </article>
      `;
    })
    .join('');
}

document.getElementById('admin-chats-search')?.addEventListener('input', renderChats);

// =========================================================================
// 7. EXPLORADOR TOTAL DE TODOS LOS NODOS DE LA DB
// =========================================================================
function populateNodeSelect() {
  const sel = document.getElementById('admin-db-node-select');
  if (!sel) return;
  const previous = sel.value;
  const allKeys = Array.from(new Set([...KNOWN_ROOT_NODES, ...Object.keys(dbSnapshot || {})]));
  sel.innerHTML = allKeys
    .map((k) => {
      const count = dbSnapshot[k] && typeof dbSnapshot[k] === 'object' ? Object.keys(dbSnapshot[k]).length : 0;
      return `<option value="${escapeHtml(k)}">${escapeHtml(k)} (${count})</option>`;
    })
    .join('');
  if (previous && allKeys.includes(previous)) sel.value = previous;
}

function renderDbExplorer() {
  const sel = document.getElementById('admin-db-node-select');
  const container = document.getElementById('admin-db-records');
  if (!sel || !container) return;

  const nodeName = sel.value || 'Usuarios';
  const q = norm(document.getElementById('admin-db-search')?.value || '');
  const nodeData = dbSnapshot[nodeName];

  if (!nodeData || typeof nodeData !== 'object') {
    container.innerHTML = `<p class="text-xs text-slate-400 text-center py-8">El nodo <code>/${escapeHtml(nodeName)}</code> está vacío.</p>`;
    return;
  }

  const entries = Object.entries(nodeData).filter(([key, val]) => {
    if (!q) return true;
    return norm(`${key} ${JSON.stringify(val)}`).includes(q);
  });

  if (entries.length === 0) {
    container.innerHTML = '<p class="text-xs text-slate-400 text-center py-8">Sin coincidencias en este nodo.</p>';
    return;
  }

  container.innerHTML = entries
    .map(([key, val]) => {
      const preview = JSON.stringify(val, null, 2);
      const clipped = preview.length > 500 ? `${preview.slice(0, 500)}\n...` : preview;
      return `
        <article class="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 space-y-2">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-mono font-bold text-brand-600 dark:text-brand-400 truncate">/${escapeHtml(nodeName)}/${escapeHtml(key)}</span>
            <div class="flex items-center gap-1.5 shrink-0">
              <button type="button" data-edit-path="${escapeHtml(nodeName)}/${escapeHtml(key)}" class="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-[11px] font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800">
                <i class="fas fa-pen mr-1"></i>Editar
              </button>
              <button type="button" data-delete-path="${escapeHtml(nodeName)}/${escapeHtml(key)}" class="px-2.5 py-1 rounded-lg bg-red-500/10 hover:bg-red-500 hover:text-white text-red-500 text-[11px] font-bold transition">
                <i class="fas fa-trash mr-1"></i>Borrar
              </button>
            </div>
          </div>
          <pre class="text-[11px] font-mono text-slate-600 dark:text-slate-300 bg-white dark:bg-slate-900 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 overflow-x-auto max-h-44">${escapeHtml(clipped)}</pre>
        </article>
      `;
    })
    .join('');
}

document.getElementById('admin-db-node-select')?.addEventListener('change', renderDbExplorer);
document.getElementById('admin-db-search')?.addEventListener('input', renderDbExplorer);
document.getElementById('btn-admin-db-new')?.addEventListener('click', () => {
  const nodeName = document.getElementById('admin-db-node-select')?.value || 'Publicaciones';
  openJsonModal({
    title: `Nuevo registro en /${nodeName}`,
    path: nodeName,
    value: {},
    mode: 'create',
    rootNode: nodeName
  });
});

// =========================================================================
// ACCIONES DELEGADAS (APROBAR, RECHAZAR, BANEAR, ROLES, EDITAR, BORRAR)
// =========================================================================
document.addEventListener('click', async (e) => {
  // Editar JSON de cualquier ruta
  const editBtn = e.target.closest('[data-edit-path]');
  if (editBtn) {
    const path = editBtn.dataset.editPath;
    try {
      const snap = await get(ref(db, path));
      openJsonModal({
        title: 'Editar registro en Firebase',
        path,
        value: snap.exists() ? snap.val() : {},
        mode: 'edit'
      });
    } catch (err) {
      showToast('No se pudo leer el nodo seleccionado.', 'error');
    }
    return;
  }

  // Borrar cualquier ruta directa
  const deleteBtn = e.target.closest('[data-delete-path]');
  if (deleteBtn) {
    const path = deleteBtn.dataset.deletePath;
    if (!confirm(`¿Seguro que deseas eliminar permanentemente /${path}?`)) return;
    try {
      await remove(ref(db, path));
      showToast(`Eliminado: /${path}`, 'info');
      await reloadAllData();
    } catch (err) {
      showToast('No se pudo eliminar el registro.', 'error');
    }
    return;
  }

  // Aprobar solicitud de Aliado (Veterinaria / Refugio)
  const approveBtn = e.target.closest('[data-ally-approve]');
  if (approveBtn) {
    const uid = approveBtn.dataset.allyApprove;
    const ally = dbSnapshot.Aliados?.[uid];
    if (!ally) return;
    const roleName = ally.tipo === 'refugio' ? 'Refugio' : 'Veterinaria';
    try {
      const nowTs = Date.now();
      await Promise.all([
        update(ref(db, `Aliados/${uid}`), {
          estatusSolicitud: 'aprobada',
          verificado: true,
          revisadoPorUid: adminUid,
          revisadoEn: nowTs,
          motivoRechazo: null
        }),
        update(ref(db, `Usuarios/${uid}`), {
          Rol: roleName,
          recorridoRolPendiente: roleName
        }),
        set(push(ref(db, `Notificaciones/${uid}`)), {
          tipo: 'caso_tomado_vet',
          titulo: `¡Solicitud de ${roleName} aprobada! 🎉`,
          mensaje: `Tu cuenta de ${roleName} ("${ally.nombre || ''}") fue verificada por G.A.R.R.A. Ya tienes todos los permisos activos.`,
          leida: false,
          creadoEn: nowTs
        })
      ]);
      showToast(`Solicitud aprobada. ${getUserDisplayName(uid)} ahora es ${roleName}.`, 'success');
      await reloadAllData();
    } catch (err) {
      console.error(err);
      showToast('No se pudo aprobar la solicitud.', 'error');
    }
    return;
  }

  // Rechazar solicitud de Aliado
  const rejectBtn = e.target.closest('[data-ally-reject]');
  if (rejectBtn) {
    const uid = rejectBtn.dataset.allyReject;
    const ally = dbSnapshot.Aliados?.[uid];
    if (!ally) return;
    const motivo = prompt('Motivo del rechazo (se notificará al usuario):', 'Datos o cédula incompletos.');
    if (motivo === null) return;
    try {
      const nowTs = Date.now();
      await Promise.all([
        update(ref(db, `Aliados/${uid}`), {
          estatusSolicitud: 'rechazada',
          verificado: false,
          motivoRechazo: motivo.trim() || 'No cumple los requisitos.',
          revisadoPorUid: adminUid,
          revisadoEn: nowTs
        }),
        set(push(ref(db, `Notificaciones/${uid}`)), {
          tipo: 'contacto',
          titulo: 'Solicitud de aliado rechazada',
          mensaje: `Tu solicitud para "${ally.nombre || ''}" fue rechazada. Motivo: ${motivo.trim() || 'Revisa tus datos e intenta nuevamente.'}`,
          leida: false,
          creadoEn: nowTs
        })
      ]);
      showToast('Solicitud rechazada y usuario notificado.', 'info');
      await reloadAllData();
    } catch (err) {
      showToast('No se pudo rechazar la solicitud.', 'error');
    }
    return;
  }

  // Banear / Desbanear usuario
  const banBtn = e.target.closest('[data-toggle-ban]');
  if (banBtn) {
    const uid = banBtn.dataset.toggleBan;
    const user = dbSnapshot.Usuarios?.[uid];
    if (!user) return;
    const currentlyBanned = Boolean(user.Baneado);
    if (currentlyBanned) {
      try {
        await update(ref(db, `Usuarios/${uid}`), {
          Baneado: false,
          Motivo_Baneo: null,
          Baneado_En: null
        });
        showToast('Usuario desbaneado.', 'success');
        await reloadAllData();
      } catch (_) {
        showToast('No se pudo desbanear al usuario.', 'error');
      }
    } else {
      const motivo = prompt(`Motivo del baneo para ${getUserDisplayName(uid)}:`, 'Incumplimiento de normas comunitarias.');
      if (motivo === null) return;
      try {
        await update(ref(db, `Usuarios/${uid}`), {
          Baneado: true,
          Motivo_Baneo: motivo.trim() || 'Suspendido por administrador.',
          Baneado_En: Date.now()
        });
        showToast('Usuario baneado correctamente.', 'info');
        await reloadAllData();
      } catch (_) {
        showToast('No se pudo banear al usuario.', 'error');
      }
    }
    return;
  }

  // Eliminar usuario + su nodo Aliados si existe
  const delUserBtn = e.target.closest('[data-delete-user]');
  if (delUserBtn) {
    const uid = delUserBtn.dataset.deleteUser;
    if (!confirm(`¿Eliminar a ${getUserDisplayName(uid)} de Usuarios y Aliados?`)) return;
    try {
      await Promise.all([
        remove(ref(db, `Usuarios/${uid}`)),
        remove(ref(db, `Aliados/${uid}`))
      ]);
      showToast('Usuario eliminado de la base de datos.', 'info');
      await reloadAllData();
    } catch (_) {
      showToast('No se pudo eliminar el usuario.', 'error');
    }
    return;
  }

  // Cambiar estatus publicación (activa / resuelta)
  const postStatusBtn = e.target.closest('[data-toggle-post-status]');
  if (postStatusBtn) {
    const pubId = postStatusBtn.dataset.togglePostStatus;
    const post = dbSnapshot.Publicaciones?.[pubId];
    if (!post) return;
    const nextResolved = !(post.resuelto || post.estatus === 'resuelta');
    try {
      await update(ref(db, `Publicaciones/${pubId}`), {
        resuelto: nextResolved,
        estatus: nextResolved ? 'resuelta' : 'activa',
        actualizadoEn: Date.now()
      });
      showToast(`Publicación marcada como ${nextResolved ? 'resuelta' : 'activa'}.`, 'success');
      await reloadAllData();
    } catch (_) {
      showToast('No se pudo actualizar la publicación.', 'error');
    }
    return;
  }

  // Quitar veterinaria asignada a un animal
  const clearVetBtn = e.target.closest('[data-clear-animal-vet]');
  if (clearVetBtn) {
    const animalId = clearVetBtn.dataset.clearAnimalVet;
    try {
      await update(ref(db, `Animales/${animalId}`), {
        veterinariaAsignadaUid: null,
        veterinariaAsignadaNombre: null,
        veterinariaAsignadaEn: null,
        actualizadoEn: Date.now()
      });
      showToast('Veterinaria desasignada del caso.', 'info');
      await reloadAllData();
    } catch (_) {
      showToast('No se pudo quitar la veterinaria asignada.', 'error');
    }
    return;
  }

  // Eliminar animal completo (+ bitácora + seguidores)
  const delAnimalBtn = e.target.closest('[data-delete-animal]');
  if (delAnimalBtn) {
    const animalId = delAnimalBtn.dataset.deleteAnimal;
    if (!confirm(`¿Eliminar el animal ${animalId} junto con toda su bitácora y seguidores?`)) return;
    try {
      await Promise.all([
        remove(ref(db, `Animales/${animalId}`)),
        remove(ref(db, `Bitacora_Animal/${animalId}`)),
        remove(ref(db, `Seguidores_Animal/${animalId}`))
      ]);
      showToast('Animal y bitácora eliminados.', 'info');
      await reloadAllData();
    } catch (_) {
      showToast('No se pudo eliminar el animal.', 'error');
    }
    return;
  }

  // Borrar chat unificado completo (conversación + bandejas de participantes + legacy)
  const delChatBtn = e.target.closest('[data-delete-chat]');
  if (delChatBtn) {
    const chatId = delChatBtn.dataset.deleteChat;
    if (!confirm(`¿Eliminar toda la conversación ${chatId} y sus mensajes para ambos participantes?`)) return;
    const parts = chatId.split('__').filter(Boolean);
    const ops = [
      remove(ref(db, `Chats/conversaciones/${chatId}`)),
      remove(ref(db, `Mensajes_Chat/${chatId}`)),
      remove(ref(db, `Chats/${chatId}`))
    ];
    parts.forEach((uid) => {
      ops.push(remove(ref(db, `Chats/bandejas/${uid}/${chatId}`)));
      ops.push(remove(ref(db, `Chats_Usuario/${uid}/${chatId}`)));
    });
    try {
      await Promise.all(ops);
      showToast('Conversación eliminada por completo.', 'info');
      await reloadAllData();
    } catch (_) {
      showToast('No se pudo eliminar el chat.', 'error');
    }
  }
});

// Cambio rápido de Rol de usuario
document.addEventListener('change', async (e) => {
  const roleSel = e.target.closest('select[data-user-role-uid]');
  if (!roleSel) return;
  const uid = roleSel.dataset.userRoleUid;
  const newRole = roleSel.value;
  try {
    const payload = { Rol: newRole };
    if (newRole === 'Veterinaria' || newRole === 'Refugio') {
      payload.recorridoRolPendiente = newRole;
    }
    await update(ref(db, `Usuarios/${uid}`), payload);
    showToast(`Rol actualizado a ${newRole}.`, 'success');
    await reloadAllData();
  } catch (_) {
    showToast('No se pudo cambiar el rol.', 'error');
  }
});

async function reloadAllData() {
  try {
    const rootSnap = await get(ref(db, '/'));
    dbSnapshot = rootSnap.exists() ? (rootSnap.val() || {}) : {};
    populateNodeSelect();
    renderOverview();
    renderAliados();
    renderUsuarios();
    renderPublicaciones();
    renderAnimales();
    renderChats();
    renderDbExplorer();
  } catch (err) {
    console.error('Error leyendo base de datos completa:', err);
    showToast('No se pudo leer toda la DB. Asegúrate de haber publicado database.rules.json.', 'error');
  }
}

document.getElementById('btn-admin-refresh')?.addEventListener('click', () => {
  reloadAllData().then(() => showToast('Base de datos sincronizada.', 'info'));
});

onAuthStateChanged(auth, async (user) => {
  if (!user) {
    loadingEl?.classList.add('hidden');
    appEl?.classList.add('hidden');
    if (deniedMsgEl) deniedMsgEl.textContent = 'Debes iniciar sesión con una cuenta con Rol "Admin" para acceder a este panel.';
    deniedEl?.classList.remove('hidden');
    return;
  }

  try {
    const userSnap = await get(ref(db, `Usuarios/${user.uid}`));
    const userData = userSnap.exists() ? userSnap.val() : null;
    if (userData?.preferencias && typeof window.applyGarraTheme === 'function') {
      window.applyGarraTheme(userData.preferencias, { persist: true });
    }
    const isAdmin = String(userData?.Rol || '').toLowerCase() === 'admin';

    loadingEl?.classList.add('hidden');
    if (!isAdmin || userData?.Baneado) {
      appEl?.classList.add('hidden');
      deniedEl?.classList.remove('hidden');
      return;
    }

    adminUid = user.uid;
    deniedEl?.classList.add('hidden');
    appEl?.classList.remove('hidden');
    await reloadAllData();
  } catch (err) {
    console.error('Error verificando rol Admin:', err);
    loadingEl?.classList.add('hidden');
    deniedEl?.classList.remove('hidden');
  }
});
