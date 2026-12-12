// Js/mis-publicaciones.js
// Conectado a Firebase Auth y Realtime Database (nodo Publicaciones)
import { auth, db } from './firebase-config.js';
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js";
import { ref, get, update, remove } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-database.js";

let currentFilter = 'activas';
let currentUser = null;
let posts = [];

/**
 * Devuelve clases de píldora basadas en el color de acento según la prioridad:
 * - Urgente / Extraviada (prioridad alta): bg-brand-700 text-white
 * - Avistado (prioridad media): bg-brand-500 text-white
 * - Vacunado / Esterilizado / Adopción (prioridad informativa): bg-brand-100 text-brand-700
 */
function getPriorityBadgeClass(tipo = '', prioridad = '') {
  const key = `${prioridad} ${tipo}`.toLowerCase();
  if (key.includes('alta') || key.includes('urgente') || key.includes('extravi')) {
    return 'bg-brand-700 text-white';
  }
  if (key.includes('media') || key.includes('avistad') || key.includes('encontrad')) {
    return 'bg-brand-500 text-white';
  }
  return 'bg-brand-100 text-brand-700 border border-brand-400/40';
}

function showToast(message, type = 'success') {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const palette = {
    success: 'bg-slate-900 dark:bg-slate-800 text-white border-emerald-500/60',
    info: 'bg-slate-900 dark:bg-slate-800 text-white border-brand-500/60',
    error: 'bg-red-600 text-white border-red-400'
  };
  const icons = {
    success: 'fa-circle-check text-emerald-400',
    info: 'fa-circle-info text-brand-400',
    error: 'fa-circle-exclamation text-white'
  };

  const toast = document.createElement('div');
  toast.className = `pointer-events-auto flex items-center gap-2.5 px-4 py-3 rounded-xl border shadow-lg text-xs font-semibold animate-toast-in ${palette[type] || palette.success}`;

  const icon = document.createElement('i');
  icon.className = `fas ${icons[type] || icons.success} text-sm shrink-0`;

  const text = document.createElement('span');
  text.textContent = message;

  toast.appendChild(icon);
  toast.appendChild(text);
  container.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(8px)';
    toast.style.transition = 'opacity 0.2s ease, transform 0.2s ease';
    setTimeout(() => toast.remove(), 220);
  }, 3000);
}

function updateCounters() {
  const activeCount = posts.filter((p) => !p.resuelto).length;
  const resolvedCount = posts.filter((p) => p.resuelto).length;

  const activeEl = document.getElementById('count-active-posts');
  const resolvedEl = document.getElementById('count-resolved-posts');
  if (activeEl) activeEl.textContent = String(activeCount);
  if (resolvedEl) resolvedEl.textContent = String(resolvedCount);
}

function escapeHtml(str) {
  return String(str || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatUbicacion(ubicacion) {
  if (!ubicacion) return 'Sin ubicación';
  if (typeof ubicacion === 'string') return ubicacion;
  const parts = [
    ubicacion.colonia ? `Col. ${ubicacion.colonia}` : '',
    ubicacion.ciudad || '',
    ubicacion.estado || ''
  ].filter(Boolean);
  return parts.join(', ') || 'Sin ubicación';
}

function formatPostDate(post) {
  if (post.fecha) return post.fecha;
  if (post.creadoEn) {
    const d = new Date(post.creadoEn);
    if (!Number.isNaN(d.getTime())) {
      return d.toLocaleDateString('es-MX', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    }
  }
  return 'Reciente';
}

function renderPosts() {
  const grid = document.getElementById('my-posts-grid');
  const empty = document.getElementById('my-posts-empty');
  if (!grid || !empty) return;

  updateCounters();

  const filtered = posts.filter((post) => {
    if (currentFilter === 'activas') return !post.resuelto;
    if (currentFilter === 'resueltas') return post.resuelto;
    return true;
  });

  grid.innerHTML = '';

  if (filtered.length === 0) {
    empty.classList.remove('hidden');
    return;
  }

  empty.classList.add('hidden');

  filtered.forEach((post) => {
    const article = document.createElement('article');
    article.className = 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden shadow-sm flex flex-col';

    const badgeClass = getPriorityBadgeClass(post.tipo, post.prioridad);
    const statusBadge = post.resuelto
      ? '<span class="absolute top-3 right-3 bg-emerald-600 text-white text-[11px] font-bold px-2.5 py-1 rounded-full shadow">Resuelto ✔️</span>'
      : '<span class="absolute top-3 right-3 bg-white/90 text-slate-700 text-[11px] font-bold px-2.5 py-1 rounded-full shadow">Activa</span>';

    const imageBlock = post.imagen
      ? `<img src="${escapeHtml(post.imagen)}" alt="${escapeHtml(post.titulo)}" class="w-full h-full object-cover ${post.resuelto ? 'opacity-75 grayscale-[30%]' : ''}">`
      : '<div class="w-full h-full flex items-center justify-center text-brand-400 text-4xl"><i class="fas fa-paw"></i></div>';

    article.innerHTML = `
      <div class="relative h-44 bg-slate-200 dark:bg-slate-800">
        <span class="absolute top-3 left-3 ${badgeClass} text-xs font-bold px-3 py-1 rounded-full shadow">${escapeHtml(post.tipo || 'Publicación')}</span>
        ${statusBadge}
        ${imageBlock}
      </div>
      <div class="p-4 flex flex-col flex-1 justify-between space-y-4">
        <div class="space-y-1.5">
          <h3 class="font-bold text-sm text-slate-900 dark:text-white">${escapeHtml(post.titulo || 'Sin título')}</h3>
          <p class="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">${escapeHtml(post.descripcion || '')}</p>
          <p class="text-[11px] text-slate-400 pt-1">
            <i class="fas fa-location-dot mr-1 text-brand-500"></i>${escapeHtml(formatUbicacion(post.ubicacion))} · ${escapeHtml(formatPostDate(post))}
          </p>
        </div>
        <div class="flex items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          <button type="button" data-action="toggle-resolve" data-id="${escapeHtml(post.id)}" class="flex-1 text-xs font-bold py-2 px-3 rounded-xl transition ${
            post.resuelto
              ? 'bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200'
              : 'bg-emerald-50 dark:bg-emerald-500/15 hover:bg-emerald-100 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-500/30'
          }">
            ${post.resuelto ? 'Reactivar aviso' : 'Marcar como Resuelto ✔️'}
          </button>
          <button type="button" data-action="delete" data-id="${escapeHtml(post.id)}" title="Eliminar publicación" class="px-3 py-2 rounded-xl border border-red-200 dark:border-red-900/60 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 text-xs font-bold transition">
            <i class="fas fa-trash-can"></i>
          </button>
        </div>
      </div>
    `;

    grid.appendChild(article);
  });
}

async function fetchUserPostsFromDb(uid) {
  try {
    const snapshot = await get(ref(db, 'Publicaciones'));
    if (!snapshot.exists()) {
      posts = [];
      renderPosts();
      return;
    }

    const raw = snapshot.val() || {};
    posts = Object.entries(raw)
      .map(([id, item]) => ({ id, ...(item || {}) }))
      .filter((item) => item.autorUid === uid)
      .sort((a, b) => (b.creadoEn || 0) - (a.creadoEn || 0));

    renderPosts();
  } catch (err) {
    console.error('Error leyendo publicaciones del usuario:', err);
    showToast('No se pudieron cargar tus publicaciones desde Firebase.', 'error');
  }
}

document.addEventListener('DOMContentLoaded', () => {
  // Filtros Activas / Resueltas / Todas
  const filterBtns = document.querySelectorAll('.post-filter-btn');
  filterBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      currentFilter = btn.dataset.postFilter || 'activas';
      filterBtns.forEach((b) => {
        b.classList.remove('bg-brand-500', 'text-white', 'font-bold');
        b.classList.add('text-slate-600', 'dark:text-slate-300', 'font-semibold');
      });
      btn.classList.add('bg-brand-500', 'text-white', 'font-bold');
      btn.classList.remove('text-slate-600', 'dark:text-slate-300', 'font-semibold');
      renderPosts();
    });
  });

  // Delegación de acciones sobre tarjetas (actualizan Firebase Realtime Database)
  document.getElementById('my-posts-grid')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn || !currentUser) return;

    const id = btn.dataset.id;
    const action = btn.dataset.action;

    if (action === 'toggle-resolve') {
      const target = posts.find((p) => p.id === id);
      if (!target) return;
      const nextResolved = !target.resuelto;
      try {
        await update(ref(db, `Publicaciones/${id}`), {
          resuelto: nextResolved,
          estatus: nextResolved ? 'resuelta' : 'activa',
          actualizadoEn: Date.now()
        });
        target.resuelto = nextResolved;
        renderPosts();
        showToast(
          nextResolved ? 'Publicación marcada como resuelta.' : 'Publicación reactivada.',
          'success'
        );
      } catch (err) {
        console.error('Error actualizando estado de publicación:', err);
        showToast('No se pudo actualizar el estado en Firebase.', 'error');
      }
    } else if (action === 'delete') {
      try {
        await remove(ref(db, `Publicaciones/${id}`));
        posts = posts.filter((p) => p.id !== id);
        renderPosts();
        showToast('Publicación eliminada de la base de datos.', 'info');
      } catch (err) {
        console.error('Error eliminando publicación:', err);
        showToast('No se pudo eliminar la publicación en Firebase.', 'error');
      }
    }
  });

  // Mostrar contenido según estado de sesión en Firebase
  const guestNotice = document.getElementById('posts-guest-notice');
  const authView = document.getElementById('posts-authenticated-view');

  onAuthStateChanged(auth, async (user) => {
    currentUser = user;
    if (user) {
      guestNotice?.classList.add('hidden');
      authView?.classList.remove('hidden');
      try {
        const prefSnap = await get(ref(db, `Usuarios/${user.uid}/preferencias`));
        if (prefSnap.exists() && typeof window.applyGarraTheme === 'function') {
          window.applyGarraTheme(prefSnap.val(), { persist: true });
        }
      } catch (_) {}
      await fetchUserPostsFromDb(user.uid);
    } else {
      posts = [];
      guestNotice?.classList.remove('hidden');
      authView?.classList.add('hidden');
    }
  });
});
