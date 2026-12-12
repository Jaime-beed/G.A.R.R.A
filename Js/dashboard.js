// Js/dashboard.js
import { auth, db } from './firebase-config.js';
import { ref, get, push, set, update, remove, onValue } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-database.js";
import { requireAuth, updateUserRoleBadge } from './auth.js';
import { openAuthModal, showToast } from './app.js';
import {
    bindPostalCodeLookup,
    detectLocationAndColonias,
    formatDistanceLabel,
    getFreshOrCachedLocation,
    haversineMeters,
    lookupMexicoCP,
    resolveCoordsForPlace,
    startAutoLocationWatch
} from './cp-lookup.js';
import { compressPhotoToWebP, uploadCompressedImage } from './image-utils.js';
import { initInternalChat } from './chat.js';
import { initCommunityMap, initPostLocationPicker } from './map.js';

function normalizeSearch(str) {
    return String(str || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();
}

function escapeHtml(str) {
    return String(str || '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
}

function getPriorityInfo(tipo) {
    switch (tipo) {
        case 'emergencia':
            return { prioridad: 'alta', label: 'Emergencia', badgeClass: 'bg-brand-700 text-white' };
        case 'denuncia':
            return { prioridad: 'alta', label: 'Denuncia', badgeClass: 'bg-brand-700 text-white' };
        case 'adopcion':
            return { prioridad: 'normal', label: 'Adopción', badgeClass: 'bg-brand-100 text-brand-700 border border-brand-400/40' };
        default:
            return { prioridad: 'media', label: 'General', badgeClass: 'bg-brand-500 text-white' };
    }
}

function getEstadoAnimalFromTipo(tipo, salud) {
    if (salud === 'enfermo' || salud === 'herido' || salud === 'en_recuperacion') {
        return 'en_tratamiento';
    }
    if (tipo === 'adopcion') return 'en_adopcion';
    if (tipo === 'emergencia') return 'extraviado';
    if (tipo === 'denuncia') return 'en_riesgo';
    return 'avistado';
}

const HEALTH_LABELS = {
    sano: { text: 'Sano / Apto para adopción', cls: 'text-emerald-600 dark:text-emerald-400' },
    en_recuperacion: { text: 'En recuperación / Tratamiento', cls: 'text-amber-600 dark:text-amber-400' },
    enfermo: { text: 'Enfermo (no apto para adopción)', cls: 'text-red-600 dark:text-red-400' },
    herido: { text: 'Herido / Lastimado (no apto para adopción)', cls: 'text-red-600 dark:text-red-400' }
};

function formatRelativeDate(timestamp) {
    if (!timestamp) return 'Reciente';
    const d = new Date(timestamp);
    if (Number.isNaN(d.getTime())) return 'Reciente';
    return d.toLocaleDateString('es-MX', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

document.addEventListener('DOMContentLoaded', () => {
    let loggedUserData = null;
    let loggedUid = null;
    let dbPublications = [];
    let existingAnimals = [];
    let vetDirectory = []; // [{ uid, nombre, colonia, horarioAtencion, telefono, urgencias24h, foto }]
    let neighborsDirectory = []; // Lista completa de vecinos + aliados
    let taggedVets = new Map(); // uid -> { uid, nombre }
    let detectedZoneColonias = [];
    let detectedZoneLabel = '';
    let detectedColoniaName = '';
    let selectedColoniaFilter = '';
    let unsubscribeNotifs = null;
    let currentNotifs = [];
    let resolvedPostCoords = { lat: null, lng: null };
    let pendingGeneralPhoto = null;
    let pendingInjuryPhotos = [];
    let animalMode = 'new'; // 'new' | 'existing'
    let communityMap = null;
    let postMapPicker = null;

    function getLoggedRoleLower() {
        return String(loggedUserData?.Rol || '').toLowerCase();
    }

    function isLoggedVet() {
        return getLoggedRoleLower().includes('veterinaria');
    }

    function isLoggedRefugio() {
        return getLoggedRoleLower().includes('refugio');
    }

    function isLoggedAdmin() {
        return getLoggedRoleLower() === 'admin';
    }

    function isLoggedFoster() {
        return Boolean(loggedUserData?.Hogar_Temporal ?? loggedUserData?.Hogar_Transito);
    }

    function isLoggedFosterOrShelter() {
        return isLoggedRefugio() || isLoggedFoster();
    }

    function isAnimalHealthy(animal) {
        return (animal?.estadoSalud || 'sano') === 'sano';
    }

    function didLoggedVetHelpAnimal(animal) {
        if (!loggedUid || !animal) return false;
        return Boolean(animal.veterinariasQueAyudaron?.[loggedUid]);
    }

    /**
     * Veterinaria solo puede tomar casos NO sanos (enfermo/herido/en recuperación),
     * a menos que ESA veterinaria haya ayudado previamente a dejarlo sano.
     */
    function canVetClaimAnimal(animal) {
        if (!loggedUid || !animal || !isLoggedVet()) return false;
        if (animal.veterinariaAsignadaUid) return false;
        return !isAnimalHealthy(animal) || didLoggedVetHelpAnimal(animal);
    }

    /**
     * Hogares Temporales y Refugios solo pueden tomar animales SANOS que NO estén siendo
     * vistos/atendidos por una veterinaria y que aún no tengan otro hogar/refugio asignado.
     */
    function canFosterOrShelterClaimAnimal(animal) {
        if (!loggedUid || !animal || !isLoggedFosterOrShelter() || isLoggedVet()) return false;
        if (!isAnimalHealthy(animal)) return false;
        if (animal.veterinariaAsignadaUid) return false;
        if (animal.hogarAsignadoUid) return false;
        return true;
    }

    function getLoggedDisplayName() {
        if (!loggedUserData) return auth.currentUser?.email || 'Vecino';
        const full = `${loggedUserData.Nombres || ''} ${loggedUserData.Apellidos || ''}`.trim();
        return full || auth.currentUser?.email || 'Vecino';
    }

    function getLoggedVetDisplayName() {
        if (loggedUid) {
            const match = vetDirectory.find((v) => v.uid === loggedUid);
            if (match?.nombre) return match.nombre;
        }
        return getLoggedDisplayName();
    }

    function getLoggedFosterDisplayName() {
        if (loggedUid && isLoggedRefugio()) {
            const match = neighborsDirectory.find((n) => n.uid === loggedUid);
            if (match?.displayName) return match.displayName;
        }
        return getLoggedDisplayName();
    }

    /**
     * Regla de permisos para actualizar la bitácora de un animal:
     * - Autor original / responsable en custodia / hogar o refugio asignado
     * - Refugios (si no está asignado a otro hogar)
     * - Veterinarias: ÚNICAMENTE la veterinaria asignada al caso
     */
    function canUserUpdateAnimal(animal) {
        if (!loggedUid || !animal) return false;
        if (animal.creadoPorUid === loggedUid || animal.custodiaUid === loggedUid || animal.hogarAsignadoUid === loggedUid) {
            return true;
        }
        if (isLoggedRefugio() && (!animal.hogarAsignadoUid || animal.hogarAsignadoUid === loggedUid)) {
            return true;
        }
        if (isLoggedVet()) {
            return Boolean(animal.veterinariaAsignadaUid && animal.veterinariaAsignadaUid === loggedUid);
        }
        return false;
    }

    function renderEmergencyVetsSidebar() {
        const listEl = document.getElementById('emergency-vets-list');
        const emptyEl = document.getElementById('emergency-vets-empty');
        const countEl = document.getElementById('emergency-vets-count');
        if (!listEl) return;

        const sortedVets = [...vetDirectory].sort((a, b) => {
            const urgDiff = Number(Boolean(b.urgencias24h)) - Number(Boolean(a.urgencias24h));
            if (urgDiff !== 0) return urgDiff;
            return a.nombre.localeCompare(b.nombre, 'es');
        });

        if (countEl) countEl.textContent = String(sortedVets.length);

        if (sortedVets.length === 0) {
            listEl.innerHTML = '';
            emptyEl?.classList.remove('hidden');
            return;
        }

        emptyEl?.classList.add('hidden');
        listEl.innerHTML = sortedVets
            .map((v) => {
                const thumb = (Array.isArray(v.fotosClinica) && v.fotosClinica[0]) || v.foto || '';
                const imgHtml = thumb
                    ? `<img src="${escapeHtml(thumb)}" alt="${escapeHtml(v.nombre)}" class="w-10 h-10 rounded-xl object-cover shrink-0 border border-slate-200 dark:border-slate-700">`
                    : `<div class="w-10 h-10 rounded-xl bg-blue-100 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0"><i class="fas fa-stethoscope text-sm"></i></div>`;
                const cleanTel = String(v.telefono || '').replace(/\D/g, '');
                const callBtn = cleanTel
                    ? `<a href="tel:${escapeHtml(cleanTel)}" class="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-bold transition"><i class="fas fa-phone mr-1"></i>Llamar</a>`
                    : '';
                const chatBtn = (!loggedUid || loggedUid !== v.uid)
                    ? `<button type="button" data-contact-neighbor="${escapeHtml(v.uid)}" class="px-2.5 py-1 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-[10px] font-bold transition"><i class="fas fa-comments mr-1"></i>Chat</button>`
                    : '';

                return `
                  <li class="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/80 space-y-2">
                    <div class="flex items-start gap-2.5">
                      ${imgHtml}
                      <div class="min-w-0 flex-1">
                        <div class="flex items-center gap-1.5">
                          <button type="button" data-open-neighbor="${escapeHtml(v.uid)}" class="text-xs font-bold text-slate-900 dark:text-white hover:text-brand-600 dark:hover:text-brand-400 truncate text-left">${escapeHtml(v.nombre)}</button>
                          ${v.urgencias24h ? '<span class="px-1.5 py-0.5 rounded bg-red-100 dark:bg-red-950/60 text-red-600 dark:text-red-300 text-[9px] font-black shrink-0">24h</span>' : ''}
                        </div>
                        <p class="text-[10px] text-slate-500 dark:text-slate-400 truncate">${escapeHtml(v.horarioAtencion || 'Horario disponible en perfil')}</p>
                        ${v.colonia ? `<p class="text-[10px] text-slate-400 truncate"><i class="fas fa-location-dot text-brand-500 mr-1"></i>Col. ${escapeHtml(v.colonia)}</p>` : ''}
                      </div>
                    </div>
                    <div class="flex flex-wrap items-center gap-1.5">
                      ${callBtn}
                      ${chatBtn}
                      <button type="button" data-open-neighbor="${escapeHtml(v.uid)}" class="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-600 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 text-[10px] font-bold transition">Ver clínica</button>
                    </div>
                  </li>
                `;
            })
            .join('');
    }

    async function loadVeterinariasDirectory() {
        try {
            const [aliadosSnap, usuariosSnap] = await Promise.all([
                get(ref(db, 'Aliados')),
                get(ref(db, 'Usuarios'))
            ]);

            const aliadosRaw = aliadosSnap.exists() ? (aliadosSnap.val() || {}) : {};
            const usuariosRaw = usuariosSnap.exists() ? (usuariosSnap.val() || {}) : {};
            const byUid = new Map();

            Object.entries(aliadosRaw).forEach(([uid, ally]) => {
                if (!ally || String(ally.tipo || '').toLowerCase() !== 'veterinaria') return;
                const status = String(ally.estatusSolicitud || '').toLowerCase();
                if (status === 'pendiente' || status === 'rechazada') return;
                const userObj = usuariosRaw[uid] || {};
                if (userObj.Baneado) return;
                byUid.set(uid, {
                    uid,
                    nombre: (ally.nombre || `${userObj.Nombres || ''} ${userObj.Apellidos || ''}`).trim() || 'Veterinaria',
                    colonia: ally.colonia || userObj.Colonia || '',
                    horarioAtencion: ally.horarioAtencion || '',
                    telefono: ally.telefono || userObj.Telefono || userObj.privacidad?.telefono || '',
                    urgencias24h: Boolean(ally.urgencias24h),
                    foto: userObj.Foto_Perfil || '',
                    fotosClinica: Array.isArray(ally.fotosClinica) ? ally.fotosClinica.filter(Boolean) : []
                });
            });

            // También incluir cuentas con Rol 'Veterinaria' que aún no estén en Aliados
            Object.entries(usuariosRaw).forEach(([uid, u]) => {
                if (!u || u.Baneado || byUid.has(uid)) return;
                if (!String(u.Rol || '').toLowerCase().includes('veterinaria')) return;
                const fullName = `${u.Nombres || ''} ${u.Apellidos || ''}`.trim();
                byUid.set(uid, {
                    uid,
                    nombre: fullName || 'Veterinaria',
                    colonia: u.Colonia || '',
                    horarioAtencion: '',
                    telefono: u.Telefono || u.privacidad?.telefono || '',
                    urgencias24h: false,
                    foto: u.Foto_Perfil || '',
                    fotosClinica: []
                });
            });

            vetDirectory = Array.from(byUid.values()).sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
            renderEmergencyVetsSidebar();
        } catch (err) {
            console.error('Error cargando directorio de veterinarias:', err);
        }
    }

    function renderDescriptionWithVetTags(text, taggedList) {
        let html = escapeHtml(text || '');
        const list = Array.isArray(taggedList) ? taggedList.filter((v) => v?.uid && v?.nombre) : [];
        if (list.length === 0) return html;

        // Reemplazar nombres más largos primero para evitar colisiones parciales
        const sorted = [...list].sort((a, b) => b.nombre.length - a.nombre.length);
        sorted.forEach((vet) => {
            const escapedMention = escapeHtml(`@${vet.nombre}`);
            const escapedUid = escapeHtml(vet.uid);
            const escapedName = escapeHtml(vet.nombre);
            const pill = `<button type="button" data-vet-mention-uid="${escapedUid}" data-vet-mention-name="${escapedName}" class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-brand-100 dark:bg-brand-500/25 text-brand-700 dark:text-brand-300 font-bold hover:underline align-baseline"><i class="fas fa-stethoscope text-[10px]"></i>@${escapedName}</button>`;
            html = html.split(escapedMention).join(pill);
        });
        return html;
    }

    // 0. Botón de acceso para visitantes (invitados)
    document.getElementById('btn-open-auth')?.addEventListener('click', () => openAuthModal());

    // 1. Menú desplegable de perfil (arriba a la derecha)
    const profileBtn = document.getElementById('dash-profile-btn');
    const profileDropdown = document.getElementById('dash-profile-dropdown');
    const openSettingsBtn = document.getElementById('btn-open-settings');

    if (profileBtn && profileDropdown) {
        profileBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            profileDropdown.classList.toggle('hidden');
        });
        document.addEventListener('click', () => {
            profileDropdown.classList.add('hidden');
        });
    }

    if (openSettingsBtn) {
        openSettingsBtn.addEventListener('click', (e) => {
            if (profileDropdown) profileDropdown.classList.add('hidden');
            if (!openSettingsBtn.getAttribute('href') || openSettingsBtn.getAttribute('href').startsWith('#')) {
                e.preventDefault();
                window.location.href = 'ajustes.html';
            }
        });
    }

    // 2. Navegación por vistas principales (Alertas Activas / Adopciones / Mapa + Historial / Vecinos desde menú de perfil)
    const tabBtns = document.querySelectorAll('.dash-tab-btn');
    const tabContents = {
        alertas: document.getElementById('dash-tab-alertas'),
        adopciones: document.getElementById('dash-tab-adopciones'),
        historial: document.getElementById('dash-tab-historial'),
        vecinos: document.getElementById('dash-tab-vecinos'),
        mapa: document.getElementById('dash-tab-mapa')
    };

    function activateMainView(tabKey) {
        tabBtns.forEach((b) => {
            const active = b.dataset.tab === tabKey;
            b.classList.toggle('bg-white', active);
            b.classList.toggle('dark:bg-slate-900', active);
            b.classList.toggle('text-brand-600', active);
            b.classList.toggle('dark:text-brand-400', active);
            b.classList.toggle('font-bold', active);
            b.classList.toggle('shadow-sm', active);
            b.classList.toggle('text-slate-600', !active);
            b.classList.toggle('dark:text-slate-300', !active);
            b.classList.toggle('font-semibold', !active);
        });

        Object.values(tabContents).forEach((content) => content && content.classList.add('hidden'));
        const target = tabContents[tabKey];
        if (target) target.classList.remove('hidden');

        if (tabKey === 'mapa') {
            communityMap?.onTabShown();
        }
    }

    tabBtns.forEach((btn) => {
        btn.addEventListener('click', () => activateMainView(btn.dataset.tab));
    });

    document.getElementById('btn-menu-historial')?.addEventListener('click', () => {
        profileDropdown?.classList.add('hidden');
        activateMainView('historial');
    });

    document.getElementById('btn-menu-vecinos')?.addEventListener('click', () => {
        profileDropdown?.classList.add('hidden');
        activateMainView('vecinos');
    });

    document.querySelectorAll('[data-back-to-feed]').forEach((btn) => {
        btn.addEventListener('click', () => activateMainView(btn.dataset.backToFeed || 'alertas'));
    });

    // 3. Filtro combinado: Buscador global + Selector buscable de Barrios por C.P. (municipio completo)
    const searchInput = document.getElementById('dash-search-input');
    const coloniaPickerContainer = document.getElementById('colonia-picker-container');
    const btnColoniaPicker = document.getElementById('btn-colonia-picker');
    const coloniaPickerDropdown = document.getElementById('colonia-picker-dropdown');
    const dashColoniaLabel = document.getElementById('dash-colonia-label');
    const feedCpInput = document.getElementById('feed-cp-input');
    const feedColoniaSearch = document.getElementById('feed-colonia-search');
    const feedCpStatus = document.getElementById('feed-cp-status');
    const feedColoniaList = document.getElementById('feed-colonia-list');
    const btnDetectLocation = document.getElementById('btn-detect-location');
    const gpsLiveDot = document.getElementById('gps-live-dot');
    const typeFilterSelect = document.getElementById('dash-type-filter');
    const radiusSelect = document.getElementById('dash-radius-select');
    const mapRadiusText = document.getElementById('dash-map-radius-text');
    let userOverrodeFeedCp = false;
    let userCoords = { lat: null, lng: null };

    function isFeaturedPostType(tipo) {
        return tipo === 'emergencia' || tipo === 'denuncia';
    }

    function applyFeedFilters() {
        const query = normalizeSearch(searchInput?.value || '');
        const selectedColonia = normalizeSearch(selectedColoniaFilter);
        const selectedType = typeFilterSelect?.value || 'todos';
        const radiusRaw = radiusSelect?.value || 'all';
        const maxRadiusKm = radiusRaw !== 'all' ? Number(radiusRaw) : null;
        const hasUserCoords = Number.isFinite(userCoords.lat) && Number.isFinite(userCoords.lng);
        const fallbackUserColonia = normalizeSearch(detectedColoniaName || loggedUserData?.Colonia || '');

        document.querySelectorAll('.dash-pet-card').forEach((card) => {
            const text = normalizeSearch(card.innerText);
            const keywords = normalizeSearch(card.dataset.keywords || '');
            const cardColonia = normalizeSearch(card.dataset.colonia || '');
            const cardTipo = (card.dataset.pubTipo || '').toLowerCase()
                || (keywords.includes('emergencia') || keywords.includes('urgente')
                    ? 'emergencia'
                    : (keywords.includes('denuncia')
                        ? 'denuncia'
                        : (keywords.includes('adopcion') ? 'adopcion' : 'general')));

            const matchesQuery = !query || text.includes(query) || keywords.includes(query);
            const matchesColonia = !selectedColonia || cardColonia === selectedColonia;

            let matchesType = true;
            if (selectedType !== 'todos' && cardTipo !== 'adopcion') {
                if (selectedType === 'destacados') {
                    matchesType = isFeaturedPostType(cardTipo);
                } else {
                    matchesType = cardTipo === selectedType;
                }
            }

            // Cálculo real de cercanía (Haversine) + etiqueta "A X.X km"
            const cardLat = card.dataset.lat ? Number(card.dataset.lat) : NaN;
            const cardLng = card.dataset.lng ? Number(card.dataset.lng) : NaN;
            const hasCardCoords = Number.isFinite(cardLat) && Number.isFinite(cardLng);
            const distBadge = card.querySelector('.card-distance-badge');

            let matchesRadius = true;
            if (hasUserCoords && hasCardCoords) {
                const meters = haversineMeters(userCoords.lat, userCoords.lng, cardLat, cardLng);
                const km = meters / 1000;
                if (distBadge) {
                    distBadge.textContent = ` · A ${formatDistanceLabel(meters)}`;
                    distBadge.classList.remove('hidden');
                }
                if (maxRadiusKm !== null && Number.isFinite(maxRadiusKm)) {
                    matchesRadius = km <= maxRadiusKm;
                }
            } else {
                if (distBadge) {
                    distBadge.textContent = '';
                    distBadge.classList.add('hidden');
                }
                // Si no tiene coordenadas guardadas y hay un radio activo, respaldar por coincidencia de colonia
                if (maxRadiusKm !== null && Number.isFinite(maxRadiusKm) && hasUserCoords && fallbackUserColonia && cardColonia) {
                    matchesRadius = cardColonia === fallbackUserColonia;
                }
            }

            card.style.display = (matchesQuery && matchesColonia && matchesType && matchesRadius) ? 'flex' : 'none';
        });

        // Mostrar u ocultar estados vacíos según tarjetas visibles en cada pestaña
        const ownActiveAlertas = loggedUid
            ? dbPublications.filter((p) => !p.resuelto && p.estatus !== 'resuelta' && p.autorUid === loggedUid && p.tipo !== 'adopcion').length
            : 0;
        const ownActiveAdopciones = loggedUid
            ? dbPublications.filter((p) => !p.resuelto && p.estatus !== 'resuelta' && p.autorUid === loggedUid && p.tipo === 'adopcion').length
            : 0;

        const alertasEmpty = document.getElementById('feed-alertas-empty');
        if (alertasEmpty && tabContents.alertas) {
            const visibleAlertas = Array.from(tabContents.alertas.querySelectorAll('.dash-pet-card'))
                .filter((c) => c.style.display !== 'none').length;
            alertasEmpty.classList.toggle('hidden', visibleAlertas > 0);
            if (visibleAlertas === 0) {
                const msgEl = alertasEmpty.querySelector('p');
                if (msgEl) {
                    msgEl.innerHTML = ownActiveAlertas > 0
                        ? `No hay alertas activas de otros vecinos por ahora. Tienes <strong>${ownActiveAlertas} publicación(es) propia(s)</strong> en <a href="mis-publicaciones.html" class="text-brand-600 dark:text-brand-400 font-bold underline">Mis publicaciones</a>.`
                        : 'Aquí aparecerán las emergencias, denuncias y publicaciones de veterinarias registradas en G.A.R.R.A.';
                }
            }
        }

        const adopcionesEmpty = document.getElementById('feed-adopciones-empty');
        if (adopcionesEmpty && tabContents.adopciones) {
            const visibleAdopciones = Array.from(tabContents.adopciones.querySelectorAll('.dash-pet-card'))
                .filter((c) => c.style.display !== 'none').length;
            adopcionesEmpty.classList.toggle('hidden', visibleAdopciones > 0);
            if (visibleAdopciones === 0) {
                const msgEl = adopcionesEmpty.querySelector('p');
                if (msgEl) {
                    msgEl.innerHTML = ownActiveAdopciones > 0
                        ? `No hay adopciones de otros vecinos por ahora. Tienes <strong>${ownActiveAdopciones} adopción(es) propia(s)</strong> en <a href="mis-publicaciones.html" class="text-brand-600 dark:text-brand-400 font-bold underline">Mis publicaciones</a>.`
                        : 'Cuando alguien publique una mascota sana en adopción, aparecerá aquí.';
                }
            }
        }

        if (typeof renderNeighborsDirectoryGrid === 'function') {
            renderNeighborsDirectoryGrid();
        }
        communityMap?.refresh();
    }

    typeFilterSelect?.addEventListener('change', applyFeedFilters);

    function setSelectedColonia(coloniaValue) {
        selectedColoniaFilter = String(coloniaValue || '').trim();
        if (dashColoniaLabel) {
            dashColoniaLabel.textContent = selectedColoniaFilter || 'Todas las colonias';
        }
        applyFeedFilters();
        renderColoniaPickerList(feedColoniaSearch?.value || '');
    }

    function getAllAvailableColonias() {
        const coloniasSet = new Set();
        detectedZoneColonias.forEach((c) => c && coloniasSet.add(c.trim()));
        if (loggedUserData?.Colonia) {
            coloniasSet.add(loggedUserData.Colonia.trim());
        }
        document.querySelectorAll('.dash-pet-card').forEach((card) => {
            const c = (card.dataset.colonia || '').trim();
            if (c) coloniasSet.add(c);
        });
        neighborsDirectory.forEach((n) => {
            if (n.colonia) coloniasSet.add(n.colonia.trim());
        });
        return Array.from(coloniasSet).sort((a, b) => a.localeCompare(b, 'es'));
    }

    function renderColoniaPickerList(searchQuery = '') {
        if (!feedColoniaList) return;
        const all = getAllAvailableColonias();
        const normQ = normalizeSearch(searchQuery);
        const filtered = normQ ? all.filter((c) => normalizeSearch(c).includes(normQ)) : all;

        feedColoniaList.innerHTML = '';

        // Opción "Todas las colonias"
        if (!normQ) {
            const allLi = document.createElement('li');
            const isAllActive = !selectedColoniaFilter;
            allLi.innerHTML = `
              <button type="button" data-colonia-choice="" class="w-full text-left px-3 py-2 text-xs flex items-center justify-between hover:bg-slate-50 dark:hover:bg-slate-800 transition ${isAllActive ? 'font-bold text-brand-600 dark:text-brand-400 bg-brand-50/60 dark:bg-brand-500/10' : 'font-semibold text-slate-700 dark:text-slate-200'}">
                <span>Todas las colonias</span>
                ${isAllActive ? '<i class="fas fa-check text-[10px]"></i>' : ''}
              </button>
            `;
            feedColoniaList.appendChild(allLi);
        }

        if (filtered.length === 0) {
            const emptyLi = document.createElement('li');
            emptyLi.className = 'px-3 py-4 text-center text-[11px] text-slate-400';
            emptyLi.textContent = 'No se encontraron barrios con esa búsqueda.';
            feedColoniaList.appendChild(emptyLi);
            return;
        }

        filtered.forEach((col) => {
            const isSelected = normalizeSearch(selectedColoniaFilter) === normalizeSearch(col);
            const isUserCol = loggedUserData?.Colonia && normalizeSearch(col) === normalizeSearch(loggedUserData.Colonia);
            const isGpsCol = detectedColoniaName && normalizeSearch(col) === normalizeSearch(detectedColoniaName);
            const tag = isGpsCol ? 'Tu ubicación' : (isUserCol ? 'Mi colonia' : '');

            const li = document.createElement('li');
            li.innerHTML = `
              <button type="button" data-colonia-choice="${escapeHtml(col)}" class="w-full text-left px-3 py-2 text-xs flex items-center justify-between gap-2 hover:bg-slate-50 dark:hover:bg-slate-800 transition ${isSelected ? 'font-bold text-brand-600 dark:text-brand-400 bg-brand-50/60 dark:bg-brand-500/10' : 'text-slate-700 dark:text-slate-200'}">
                <span class="truncate">${escapeHtml(col)}</span>
                <span class="flex items-center gap-1.5 shrink-0">
                  ${tag ? `<span class="text-[10px] px-1.5 py-0.5 rounded bg-brand-100 dark:bg-brand-500/20 text-brand-700 dark:text-brand-400 font-bold">${tag}</span>` : ''}
                  ${isSelected ? '<i class="fas fa-check text-[10px]"></i>' : ''}
                </span>
              </button>
            `;
            feedColoniaList.appendChild(li);
        });
    }

    function refreshColoniaFilterOptions(selectPreferred = '') {
        if (selectPreferred) {
            selectedColoniaFilter = selectPreferred;
            if (dashColoniaLabel) dashColoniaLabel.textContent = selectedColoniaFilter;
        }
        renderColoniaPickerList(feedColoniaSearch?.value || '');
    }

    async function loadFeedColoniasByCP(cp, preferredColonia = '') {
        const cleanCp = String(cp || '').replace(/\D/g, '').slice(0, 5);
        if (cleanCp.length !== 5) return;

        if (feedCpStatus) {
            feedCpStatus.textContent = `Cargando todos los barrios del C.P. ${cleanCp}...`;
        }

        try {
            const res = await lookupMexicoCP(cleanCp);
            if (res && res.colonias.length > 0) {
                detectedZoneColonias = res.colonias;
                detectedZoneLabel = [res.municipio, res.estado].filter(Boolean).join(', ');
                if (feedCpStatus) {
                    feedCpStatus.textContent = `${res.colonias.length} barrios/colonias${detectedZoneLabel ? ` en ${detectedZoneLabel}` : ''} (C.P. ${cleanCp})`;
                }
                if (preferredColonia) {
                    const match = res.colonias.find((c) => normalizeSearch(c) === normalizeSearch(preferredColonia))
                        || res.colonias.find((c) => normalizeSearch(c).includes(normalizeSearch(preferredColonia)));
                    if (match) detectedColoniaName = match;
                }
                renderColoniaPickerList(feedColoniaSearch?.value || '');

                // Si aún no tenemos coordenadas GPS en vivo, usar coordenadas aproximadas del C.P. para el filtro por km
                if (!Number.isFinite(userCoords.lat) || userOverrodeFeedCp) {
                    if (Number.isFinite(res.lat) && Number.isFinite(res.lng)) {
                        userCoords = { lat: res.lat, lng: res.lng };
                        applyFeedFilters();
                    } else {
                        resolveCoordsForPlace({
                            cp: cleanCp,
                            colonia: preferredColonia || '',
                            ciudad: res.ciudad || res.municipio || '',
                            estado: res.estado || ''
                        }).then((coords) => {
                            if (coords && (!Number.isFinite(userCoords.lat) || userOverrodeFeedCp)) {
                                userCoords = coords;
                                applyFeedFilters();
                            }
                        });
                    }
                }
            } else if (feedCpStatus) {
                feedCpStatus.textContent = `No se encontraron colonias para el C.P. ${cleanCp}.`;
            }
        } catch (_) {
            if (feedCpStatus) feedCpStatus.textContent = 'No se pudo consultar el catálogo de colonias.';
        }
    }

    function applyGpsLocationToFeed(loc, { forceApply = false } = {}) {
        if (!loc) return;
        gpsLiveDot?.classList.remove('hidden');

        if (Number.isFinite(loc.lat) && Number.isFinite(loc.lng) && (!userOverrodeFeedCp || forceApply)) {
            userCoords = { lat: loc.lat, lng: loc.lng };
        }

        if (userOverrodeFeedCp && !forceApply) return;

        if (loc.cp && feedCpInput) feedCpInput.value = loc.cp;
        if (Array.isArray(loc.colonias) && loc.colonias.length > 0) {
            detectedZoneColonias = loc.colonias;
        }
        detectedZoneLabel = [loc.municipio, loc.estado].filter(Boolean).join(', ');
        if (loc.coloniaDetectada) detectedColoniaName = loc.coloniaDetectada;
        if (feedCpStatus) {
            feedCpStatus.textContent = detectedZoneColonias.length > 0
                ? `GPS activo · ${detectedZoneColonias.length} barrios/colonias${detectedZoneLabel ? ` en ${detectedZoneLabel}` : ''}${loc.cp ? ` (C.P. ${loc.cp})` : ''}`
                : 'GPS activo · Ubicación actualizada.';
        }
        renderColoniaPickerList(feedColoniaSearch?.value || '');
        applyFeedFilters();
    }

    async function refreshAutoGpsForFeed({ silentIfNotGranted = true } = {}) {
        try {
            const loc = await getFreshOrCachedLocation({
                maxAgeMs: 90000,
                silentIfNotGranted
            });
            if (loc) applyGpsLocationToFeed(loc);
        } catch (_) {}
    }

    btnColoniaPicker?.addEventListener('click', (e) => {
        e.stopPropagation();
        coloniaPickerDropdown?.classList.toggle('hidden');
        document.getElementById('dash-notif-dropdown')?.classList.add('hidden');
        profileDropdown?.classList.add('hidden');
        if (coloniaPickerDropdown && !coloniaPickerDropdown.classList.contains('hidden')) {
            renderColoniaPickerList(feedColoniaSearch?.value || '');
            feedColoniaSearch?.focus();
            refreshAutoGpsForFeed({ silentIfNotGranted: true });
        }
    });

    coloniaPickerContainer?.addEventListener('click', (e) => e.stopPropagation());
    document.addEventListener('click', () => {
        coloniaPickerDropdown?.classList.add('hidden');
    });

    feedCpInput?.addEventListener('input', () => {
        const digits = feedCpInput.value.replace(/\D/g, '').slice(0, 5);
        if (feedCpInput.value !== digits) feedCpInput.value = digits;
        if (digits.length === 5) {
            userOverrodeFeedCp = true;
            loadFeedColoniasByCP(digits);
        } else if (digits.length === 0) {
            userOverrodeFeedCp = false;
        }
    });

    feedColoniaSearch?.addEventListener('input', (e) => {
        renderColoniaPickerList(e.target.value);
    });

    feedColoniaList?.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-colonia-choice]');
        if (!btn) return;
        setSelectedColonia(btn.dataset.coloniaChoice || '');
        coloniaPickerDropdown?.classList.add('hidden');
    });

    // Botón GPS manual dentro del selector de colonias del feed (fuerza lectura fresca)
    btnDetectLocation?.addEventListener('click', async () => {
        const originalHtml = btnDetectLocation.innerHTML;
        btnDetectLocation.disabled = true;
        btnDetectLocation.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';
        try {
            userOverrodeFeedCp = false;
            const loc = await detectLocationAndColonias({ forceFresh: true });
            applyGpsLocationToFeed(loc, { forceApply: true });
            showToast(
                loc.cp
                    ? `Ubicación actualizada (C.P. ${loc.cp}): ${detectedZoneColonias.length} barrios cargados.`
                    : 'Ubicación actualizada.',
                'success'
            );
        } catch (err) {
            showToast(err.message || 'No se pudo detectar tu ubicación. Escribe tu C.P.', 'error');
        } finally {
            btnDetectLocation.disabled = false;
            btnDetectLocation.innerHTML = originalHtml;
        }
    });

    // GPS automático: seguimiento en segundo plano + actualización al volver a la pestaña
    startAutoLocationWatch({
        onLocation: (loc) => applyGpsLocationToFeed(loc),
        minDistanceMeters: 250,
        minIntervalMs: 45000
    });
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
            refreshAutoGpsForFeed({ silentIfNotGranted: true });
        }
    });

    searchInput?.addEventListener('input', applyFeedFilters);

    // 4. Selector de Radio de Cercanía (1 km, 3 km, 5 km, 10 km, Sin límite)
    radiusSelect?.addEventListener('change', async (e) => {
        const selectedLabel = e.target.options[e.target.selectedIndex]?.text || 'Sin límite';
        if (mapRadiusText) {
            mapRadiusText.textContent = e.target.value === 'all' ? 'Toda la comunidad' : `Radio: ${selectedLabel}`;
        }

        if (e.target.value !== 'all' && (!Number.isFinite(userCoords.lat) || !Number.isFinite(userCoords.lng))) {
            try {
                const loc = await detectLocationAndColonias({ forceFresh: false });
                if (loc) applyGpsLocationToFeed(loc, { forceApply: true });
            } catch (_) {
                showToast('Activa tu GPS o ingresa tu C.P. para filtrar con precisión por kilómetros.', 'info');
            }
        }
        applyFeedFilters();
        communityMap?.refresh({ recenter: true });
    });

    // 5. Renderizado dinámico de publicaciones reales desde Firebase (excluye las propias)
    //    Prioriza Emergencia y Denuncia al principio del feed como DESTACADOS
    function renderFirebaseFeedCards() {
        document.querySelectorAll('.dash-pet-card[data-from-db="true"]').forEach((el) => el.remove());

        const alertasContainer = tabContents.alertas;
        const adopcionesContainer = tabContents.adopciones;

        const othersPosts = dbPublications.filter((pub) => {
            if (pub.resuelto || pub.estatus === 'resuelta') return false;
            if (loggedUid && pub.autorUid === loggedUid) return false;
            return true;
        });

        const alertasPosts = othersPosts
            .filter((p) => {
                if (p.tipo === 'adopcion') return false;
                const isFromVet = String(p.autorRol || '').toLowerCase().includes('veterinaria');
                const isUrgentOrDenuncia = isFeaturedPostType(p.tipo) || p.prioridad === 'alta';
                // Feed principal limpio: solo publicaciones de Veterinarias, Denuncias o Casos Urgentes/Emergencias
                return isFromVet || isUrgentOrDenuncia;
            })
            .sort((a, b) => {
                const featDiff = Number(isFeaturedPostType(b.tipo)) - Number(isFeaturedPostType(a.tipo));
                if (featDiff !== 0) return featDiff;
                return (b.creadoEn || 0) - (a.creadoEn || 0);
            });

        const adopcionesPosts = othersPosts
            .filter((p) => p.tipo === 'adopcion')
            .sort((a, b) => (b.creadoEn || 0) - (a.creadoEn || 0));

        function buildFeedCardElement(pub) {
            const priority = getPriorityInfo(pub.tipo);
            const isFeatured = isFeaturedPostType(pub.tipo);
            const colonia = pub.ubicacion?.colonia || '';
            const ciudad = pub.ubicacion?.ciudad || '';
            const autorLabel = pub.anonima ? 'Vecino anónimo' : (pub.autorNombre || 'Vecino');
            const actionLabel = pub.tipo === 'adopcion' ? 'Postularse para adoptar' : 'Contactar';
            const actionReason = pub.tipo === 'adopcion'
                ? 'Inicia sesión para postularte a esta adopción.'
                : 'Inicia sesión para contactar al autor de esta publicación.';
            const actionFeedback = pub.tipo === 'adopcion'
                ? '¡Solicitud de adopción enviada!'
                : 'Abriendo contacto con el vecino del reporte.';

            const imageMarkup = pub.imagen
                ? `<img src="${escapeHtml(pub.imagen)}" alt="${escapeHtml(pub.titulo)}" class="w-full h-full object-cover">`
                : '<div class="w-full h-full flex items-center justify-center text-brand-400 text-4xl"><i class="fas fa-paw"></i></div>';

            const article = document.createElement('article');
            article.className = isFeatured
                ? 'dash-pet-card border-2 border-brand-500/80 ring-2 ring-brand-500/15 rounded-2xl overflow-hidden flex flex-col bg-white dark:bg-slate-800/70 shadow-md'
                : 'dash-pet-card border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden flex flex-col bg-white dark:bg-slate-800/50 shadow-sm';
            article.dataset.fromDb = 'true';
            article.dataset.pubTipo = pub.tipo || 'general';
            article.dataset.colonia = colonia;
            const rawLat = pub.ubicacion?.lat;
            const rawLng = pub.ubicacion?.lng;
            if (rawLat != null && rawLat !== '' && rawLng != null && rawLng !== '' && Number.isFinite(Number(rawLat)) && Number.isFinite(Number(rawLng))) {
                article.dataset.lat = String(rawLat);
                article.dataset.lng = String(rawLng);
            }
            article.dataset.keywords = `${pub.tipo || ''} ${isFeatured ? 'destacado urgente' : ''} ${pub.titulo || ''} ${pub.descripcion || ''} ${colonia} ${ciudad}`.toLowerCase();

            const featuredBadgeMarkup = isFeatured
                ? `<span class="absolute top-3 right-3 bg-brand-700 text-white text-[10px] font-black uppercase tracking-wider px-2.5 py-1 rounded-full shadow flex items-center gap-1"><i class="fas fa-bolt text-[9px]"></i>Destacado</span>`
                : '';

            const historyBtnMarkup = pub.animalId
                ? `<button type="button" data-open-history="${escapeHtml(pub.animalId)}" class="px-3 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold text-xs transition shrink-0" title="Ver historial del animal">
                     <i class="fas fa-clipboard-list mr-1 text-brand-500"></i>Historial
                   </button>`
                : '';

            article.innerHTML = `
              <div class="relative h-44 bg-slate-200 dark:bg-slate-800">
                <span class="absolute top-3 left-3 ${priority.badgeClass} text-xs font-bold px-3 py-1 rounded-full shadow">${escapeHtml(priority.label)}</span>
                ${featuredBadgeMarkup}
                ${imageMarkup}
              </div>
              <div class="p-4 flex flex-col flex-1 justify-between space-y-3">
                <div>
                  <h4 class="text-sm font-bold text-slate-900 dark:text-white leading-snug mb-1">${escapeHtml(pub.titulo)}</h4>
                  <p class="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">${renderDescriptionWithVetTags(pub.descripcion, pub.veterinariasEtiquetadas)}</p>
                  <p class="text-xs text-slate-400 mt-1.5">
                    Publicado por <span class="font-semibold text-slate-500 dark:text-slate-300">${escapeHtml(autorLabel)}</span>${colonia ? ` · Col. ${escapeHtml(colonia)}` : ''}<span class="card-distance-badge hidden font-semibold text-brand-600 dark:text-brand-400"></span> · ${escapeHtml(formatRelativeDate(pub.creadoEn))}
                  </p>
                </div>
                <div class="flex items-center gap-2">
                  <button type="button" data-pub-id="${escapeHtml(pub.id)}" data-pub-tipo="${escapeHtml(pub.tipo || 'general')}" data-autor-uid="${escapeHtml(pub.autorUid || '')}" data-pub-titulo="${escapeHtml(pub.titulo || '')}" data-animal-id="${escapeHtml(pub.animalId || '')}" data-auth-reason="${escapeHtml(actionReason)}" data-action-feedback="${escapeHtml(actionFeedback)}" class="btn-protected-action flex-1 bg-brand-600 hover:bg-brand-700 text-white font-bold text-xs py-2.5 rounded-xl transition">
                    ${actionLabel}
                  </button>
                  ${historyBtnMarkup}
                </div>
              </div>
            `;
            return article;
        }

        if (alertasContainer && alertasPosts.length > 0) {
            const frag = document.createDocumentFragment();
            alertasPosts.forEach((pub) => frag.appendChild(buildFeedCardElement(pub)));
            alertasContainer.prepend(frag);
        }

        if (adopcionesContainer && adopcionesPosts.length > 0) {
            const frag = document.createDocumentFragment();
            adopcionesPosts.forEach((pub) => frag.appendChild(buildFeedCardElement(pub)));
            adopcionesContainer.prepend(frag);
        }

        refreshColoniaFilterOptions();
        applyFeedFilters();
    }

    let feedSubscribed = false;

    async function loadCommunityFeedFromDb() {
        try {
            const snapshot = await get(ref(db, 'Publicaciones'));
            if (!snapshot.exists()) {
                dbPublications = [];
            } else {
                const raw = snapshot.val() || {};
                dbPublications = Object.entries(raw)
                    .map(([id, item]) => ({ id, ...(item || {}) }))
                    .sort((a, b) => (a.creadoEn || 0) - (b.creadoEn || 0));
            }
            renderFirebaseFeedCards();
        } catch (err) {
            console.error('Error cargando feed comunitario desde Firebase:', err);
            refreshColoniaFilterOptions();
        }
    }

    function subscribeCommunityFeedFromDb() {
        if (feedSubscribed) return;
        feedSubscribed = true;
        onValue(
            ref(db, 'Publicaciones'),
            (snapshot) => {
                if (!snapshot.exists()) {
                    dbPublications = [];
                } else {
                    const raw = snapshot.val() || {};
                    dbPublications = Object.entries(raw)
                        .map(([id, item]) => ({ id, ...(item || {}) }))
                        .sort((a, b) => (a.creadoEn || 0) - (b.creadoEn || 0));
                }
                renderFirebaseFeedCards();
            },
            (err) => {
                console.error('Error escuchando feed comunitario en tiempo real:', err);
                refreshColoniaFilterOptions();
            }
        );
    }

    // =========================================================================
    // 5B. NOTIFICACIONES EN TIEMPO REAL (Notificaciones/{uid})
    // =========================================================================
    const notifContainer = document.getElementById('dash-notif-container');
    const notifBtn = document.getElementById('dash-notif-btn');
    const notifDropdown = document.getElementById('dash-notif-dropdown');
    const notifBadge = document.getElementById('dash-notif-badge');
    const notifList = document.getElementById('dash-notif-list');
    const notifEmpty = document.getElementById('dash-notif-empty');
    const btnMarkAllRead = document.getElementById('btn-mark-all-notifs-read');

    function renderNotifications() {
        if (!notifList || !notifEmpty || !notifBadge) return;
        const unreadCount = currentNotifs.filter((n) => !n.leida).length;

        if (unreadCount > 0) {
            notifBadge.textContent = unreadCount > 9 ? '9+' : String(unreadCount);
            notifBadge.classList.remove('hidden');
        } else {
            notifBadge.classList.add('hidden');
        }

        notifList.innerHTML = '';
        if (currentNotifs.length === 0) {
            notifEmpty.classList.remove('hidden');
            return;
        }
        notifEmpty.classList.add('hidden');

        currentNotifs.forEach((n) => {
            const li = document.createElement('li');
            const iconClass = n.tipo === 'postulacion_adopcion'
                ? 'fa-paw text-brand-500'
                : (n.tipo === 'actualizacion_bitacora'
                    ? 'fa-clipboard-list text-emerald-500'
                    : (n.tipo === 'mencion_veterinaria'
                        ? 'fa-stethoscope text-brand-600'
                        : (n.tipo === 'caso_tomado_vet'
                            ? 'fa-user-doctor text-emerald-600'
                            : (n.tipo === 'contacto_vecino'
                                ? 'fa-comment-dots text-brand-500'
                                : 'fa-envelope text-blue-500'))));
            const actionHint = n.animalId
                ? ' · Ver historial →'
                : (n.remitenteUid ? ' · Ver perfil del vecino →' : '');
            li.innerHTML = `
              <button type="button" data-notif-id="${escapeHtml(n.id)}" data-animal-id="${escapeHtml(n.animalId || '')}" data-remitente-uid="${escapeHtml(n.remitenteUid || '')}" class="w-full text-left px-4 py-3 hover:bg-slate-50 dark:hover:bg-slate-800/70 transition flex items-start gap-3 ${n.leida ? 'opacity-70' : 'bg-brand-50/40 dark:bg-brand-500/10'}">
                <div class="w-8 h-8 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center shrink-0 mt-0.5">
                  <i class="fas ${iconClass} text-xs"></i>
                </div>
                <div class="min-w-0 flex-1">
                  <div class="flex items-center justify-between gap-2">
                    <p class="text-xs font-bold text-slate-800 dark:text-slate-100 truncate">${escapeHtml(n.titulo || 'Notificación')}</p>
                    ${!n.leida ? '<span class="w-2 h-2 rounded-full bg-brand-500 shrink-0"></span>' : ''}
                  </div>
                  <p class="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5 leading-snug">${escapeHtml(n.mensaje || '')}</p>
                  <p class="text-[10px] text-slate-400 mt-1">${escapeHtml(formatRelativeDate(n.creadoEn))}${actionHint}</p>
                </div>
              </button>
            `;
            notifList.appendChild(li);
        });
    }

    function subscribeUserNotifications(uid) {
        if (unsubscribeNotifs) {
            unsubscribeNotifs();
            unsubscribeNotifs = null;
        }
        currentNotifs = [];
        renderNotifications();

        if (!uid) return;
        const notifRef = ref(db, `Notificaciones/${uid}`);
        unsubscribeNotifs = onValue(notifRef, (snapshot) => {
            if (!snapshot.exists()) {
                currentNotifs = [];
            } else {
                const raw = snapshot.val() || {};
                currentNotifs = Object.entries(raw)
                    .map(([id, item]) => ({ id, ...(item || {}) }))
                    .sort((a, b) => (b.creadoEn || 0) - (a.creadoEn || 0));
            }
            renderNotifications();
        });
    }

    notifBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        requireAuth(() => {
            notifDropdown?.classList.toggle('hidden');
            profileDropdown?.classList.add('hidden');
            coloniaPickerDropdown?.classList.add('hidden');
        }, 'Inicia sesión para ver tus notificaciones.');
    });

    notifContainer?.addEventListener('click', (e) => e.stopPropagation());
    document.addEventListener('click', () => {
        notifDropdown?.classList.add('hidden');
    });

    notifList?.addEventListener('click', async (e) => {
        const btn = e.target.closest('button[data-notif-id]');
        if (!btn || !loggedUid) return;
        const notifId = btn.dataset.notifId;
        const animalId = btn.dataset.animalId || '';
        const remitenteUid = btn.dataset.remitenteUid || '';
        try {
            await update(ref(db, `Notificaciones/${loggedUid}/${notifId}`), { leida: true });
        } catch (_) {}

        if (animalId) {
            notifDropdown?.classList.add('hidden');
            openAnimalHistoryModal(animalId);
        } else if (remitenteUid) {
            notifDropdown?.classList.add('hidden');
            internalChat.openChatWithUser(remitenteUid);
        }
    });

    btnMarkAllRead?.addEventListener('click', async () => {
        if (!loggedUid || currentNotifs.length === 0) return;
        const updates = {};
        currentNotifs.forEach((n) => {
            if (!n.leida) updates[`${n.id}/leida`] = true;
        });
        if (Object.keys(updates).length === 0) return;
        try {
            await update(ref(db, `Notificaciones/${loggedUid}`), updates);
            showToast('Notificaciones marcadas como leídas.', 'info');
        } catch (_) {}
    });

    // =========================================================================
    // 5C. HISTORIAL PÚBLICO DE ANIMALES + SEGUIR CASO (Seguidores_Animal/{id})
    // =========================================================================
    const historyGrid = document.getElementById('animal-history-grid');
    const historyEmpty = document.getElementById('animal-history-empty');
    const followingCountEl = document.getElementById('following-animals-count');
    const historyFilterBtns = document.querySelectorAll('.history-filter-btn');

    const historyModal = document.getElementById('animal-history-modal');
    const btnCloseHistoryModal = document.getElementById('btn-close-history-modal');
    const btnHistoryFollow = document.getElementById('btn-history-follow');
    const historyFollowLabel = document.getElementById('history-follow-label');
    const historyFollowersCountEl = document.getElementById('history-followers-count');
    const btnHistoryClaimVet = document.getElementById('btn-history-claim-vet');
    const btnHistoryReleaseVet = document.getElementById('btn-history-release-vet');
    const btnHistoryClaimFoster = document.getElementById('btn-history-claim-foster');
    const btnHistoryClaimFosterLabel = document.getElementById('btn-history-claim-foster-label');
    const btnHistoryReleaseFoster = document.getElementById('btn-history-release-foster');
    const btnHistoryAddUpdate = document.getElementById('btn-history-add-update');
    const historyAssignedVetBanner = document.getElementById('history-assigned-vet-banner');
    const historyPermissionNote = document.getElementById('history-permission-note');
    const historyPermissionNoteText = document.getElementById('history-permission-note-text');
    const historyTimelineList = document.getElementById('history-timeline-list');
    const historyTimelineEmpty = document.getElementById('history-timeline-empty');

    let publicAnimals = [];
    let historyFilter = 'todos'; // 'todos' | 'siguiendo'
    let activeHistoryAnimalId = null;
    let activeHistoryAnimalData = null;

    const ESTADO_ANIMAL_LABELS = {
        extraviado: 'Extraviado',
        avistado: 'Avistado',
        en_riesgo: 'En riesgo',
        en_tratamiento: 'En tratamiento',
        en_adopcion: 'En adopción',
        adoptado: 'Adoptado',
        rescatado: 'Rescatado'
    };

    function isUserFollowingAnimal(animal) {
        if (!loggedUid || !animal?.followersMap) return false;
        return Boolean(animal.followersMap[loggedUid]);
    }

    function updateFollowButtonUI(btnEl, isFollowing, count = null) {
        if (!btnEl) return;
        btnEl.classList.toggle('bg-brand-500', isFollowing);
        btnEl.classList.toggle('text-white', isFollowing);
        btnEl.classList.toggle('border-brand-500', true);
        btnEl.classList.toggle('text-brand-600', !isFollowing);
        btnEl.classList.toggle('dark:text-brand-400', !isFollowing);

        const labelSpan = btnEl.querySelector('#history-follow-label');
        if (labelSpan) {
            labelSpan.textContent = isFollowing ? 'Siguiendo caso ✔️' : 'Seguir caso';
        }
        if (count !== null && historyFollowersCountEl) {
            historyFollowersCountEl.textContent = String(count);
        }
    }

    function renderPublicAnimalHistoryGrid() {
        if (!historyGrid || !historyEmpty) return;

        const followingTotal = publicAnimals.filter((a) => isUserFollowingAnimal(a)).length;
        if (followingCountEl) followingCountEl.textContent = String(followingTotal);

        const query = normalizeSearch(searchInput?.value || '');
        const list = publicAnimals.filter((animal) => {
            if (historyFilter === 'siguiendo' && !isUserFollowingAnimal(animal)) return false;
            if (!query) return true;
            const c = animal.caracteristicas || {};
            const haystack = normalizeSearch(
                `${animal.tipoAnimal || ''} ${c.color || ''} ${c.raza || ''} ${c.tamano || ''} ${c.senasParticulares || ''} ${animal.estadoActual || ''} ${animal.estadoSalud || ''}`
            );
            return haystack.includes(query);
        });

        historyGrid.innerHTML = '';
        if (list.length === 0) {
            historyEmpty.classList.remove('hidden');
            return;
        }
        historyEmpty.classList.add('hidden');

        list.forEach((animal) => {
            const c = animal.caracteristicas || {};
            const saludKey = animal.estadoSalud || 'sano';
            const saludInfo = HEALTH_LABELS[saludKey] || HEALTH_LABELS.sano;
            const estadoLabel = ESTADO_ANIMAL_LABELS[animal.estadoActual] || 'Seguimiento';
            const following = isUserFollowingAnimal(animal);
            const imgMarkup = animal.fotoGeneral
                ? `<img src="${escapeHtml(animal.fotoGeneral)}" alt="${escapeHtml(animal.tipoAnimal || 'Animal')}" class="w-full h-full object-cover">`
                : '<div class="w-full h-full flex items-center justify-center text-brand-400 text-4xl"><i class="fas fa-paw"></i></div>';

            const badgeTone = (saludKey === 'herido' || saludKey === 'enfermo')
                ? 'bg-brand-700 text-white'
                : (saludKey === 'en_recuperacion'
                    ? 'bg-brand-500 text-white'
                    : 'bg-brand-100 text-brand-700 border border-brand-400/40');

            const assignedVetHtml = animal.veterinariaAsignadaNombre
                ? `<p class="text-[11px] font-semibold text-blue-700 dark:text-blue-400 truncate"><i class="fas fa-stethoscope mr-1"></i>Atiende: ${escapeHtml(animal.veterinariaAsignadaNombre)}</p>`
                : '';
            const assignedFosterHtml = animal.hogarAsignadoNombre
                ? `<p class="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 truncate"><i class="fas fa-house-user mr-1"></i>${escapeHtml(animal.hogarAsignadoTipo || 'Resguardo')}: ${escapeHtml(animal.hogarAsignadoNombre)}</p>`
                : '';

            const card = document.createElement('article');
            card.className = 'border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden flex flex-col bg-white dark:bg-slate-800/50 shadow-sm';
            card.innerHTML = `
              <div class="relative h-40 bg-slate-200 dark:bg-slate-800">
                <span class="absolute top-3 left-3 ${badgeTone} text-[11px] font-bold px-2.5 py-1 rounded-full shadow">${escapeHtml(estadoLabel)}</span>
                <span class="absolute top-3 right-3 bg-slate-900/75 text-white text-[10px] font-bold px-2.5 py-1 rounded-full">
                  <i class="fas fa-clock-rotate-left mr-1"></i>${animal.bitacoraCount} reg.
                </span>
                ${imgMarkup}
              </div>
              <div class="p-4 flex flex-col flex-1 justify-between space-y-3">
                <div class="space-y-1">
                  <h4 class="text-sm font-bold text-slate-900 dark:text-white leading-snug">
                    ${escapeHtml(animal.tipoAnimal || 'Animal')} · ${escapeHtml(c.color || 'Sin color')} (${escapeHtml(c.tamano || 'Mediano')})
                  </h4>
                  <p class="text-[11px] font-semibold ${saludInfo.cls}">${escapeHtml(saludInfo.text)}</p>
                  ${assignedVetHtml}
                  ${assignedFosterHtml}
                  <p class="text-[11px] text-slate-500 dark:text-slate-400">
                    Raza: ${escapeHtml(c.raza || 'Mestizo')} · ${animal.followersCount} seguidor${animal.followersCount === 1 ? '' : 'es'}
                  </p>
                </div>
                <div class="flex items-center gap-2">
                  <button type="button" data-open-history="${escapeHtml(animal.id)}" class="flex-1 bg-brand-600 hover:bg-brand-700 text-white font-bold text-xs py-2 px-3 rounded-xl transition">
                    <i class="fas fa-clipboard-list mr-1"></i> Ver historial
                  </button>
                  <button type="button" data-toggle-follow="${escapeHtml(animal.id)}" class="px-3 py-2 rounded-xl border text-xs font-bold transition shrink-0 ${
                    following
                      ? 'bg-brand-500 border-brand-500 text-white hover:bg-brand-600'
                      : 'border-brand-500 text-brand-600 dark:text-brand-400 hover:bg-brand-50 dark:hover:bg-brand-500/10'
                  }">
                    <i class="fas ${following ? 'fa-check' : 'fa-bell'} mr-1"></i>${following ? 'Siguiendo' : 'Seguir'}
                  </button>
                </div>
              </div>
            `;
            historyGrid.appendChild(card);
        });
    }

    async function loadPublicAnimalHistoryFromDb() {
        try {
            const [animalsSnap, bitacoraSnap, followersSnap] = await Promise.all([
                get(ref(db, 'Animales')),
                get(ref(db, 'Bitacora_Animal')),
                get(ref(db, 'Seguidores_Animal'))
            ]);

            const animalsRaw = animalsSnap.exists() ? animalsSnap.val() : {};
            const bitacoraRaw = bitacoraSnap.exists() ? bitacoraSnap.val() : {};
            const followersRaw = followersSnap.exists() ? followersSnap.val() : {};

            publicAnimals = Object.entries(animalsRaw)
                .map(([id, item]) => {
                    const followersMap = followersRaw?.[id] || {};
                    const activeFollowers = Object.keys(followersMap).filter((k) => Boolean(followersMap[k]));
                    return {
                        id,
                        ...(item || {}),
                        bitacoraCount: bitacoraRaw?.[id] ? Object.keys(bitacoraRaw[id]).length : 0,
                        followersMap,
                        followersCount: activeFollowers.length
                    };
                })
                .sort((a, b) => (b.actualizadoEn || b.creadoEn || 0) - (a.actualizadoEn || a.creadoEn || 0));

            renderPublicAnimalHistoryGrid();
        } catch (err) {
            console.error('Error cargando historial público de animales:', err);
        }
    }

    function closeAnimalHistoryModal() {
        if (!historyModal) return;
        historyModal.classList.add('hidden');
        historyModal.classList.remove('flex');
        document.body.classList.remove('overflow-hidden');
        activeHistoryAnimalId = null;
        activeHistoryAnimalData = null;
    }

    function syncHistoryModalPermissions(animal) {
        if (!animal) return;
        const vetAssignedUid = animal.veterinariaAsignadaUid || null;
        const vetAssignedName = animal.veterinariaAsignadaNombre || 'Veterinaria asignada';
        const fosterAssignedUid = animal.hogarAsignadoUid || null;
        const fosterAssignedName = animal.hogarAsignadoNombre || 'Hogar / Refugio';
        const fosterAssignedType = animal.hogarAsignadoTipo || 'Resguardo';
        const healthy = isAnimalHealthy(animal);
        const userCanUpdate = canUserUpdateAnimal(animal);
        const userIsVet = Boolean(loggedUid && isLoggedVet());
        const userIsFosterOrShelter = Boolean(loggedUid && isLoggedFosterOrShelter() && !userIsVet);

        if (historyAssignedVetBanner) {
            const pills = [];
            if (vetAssignedUid) {
                const isMine = vetAssignedUid === loggedUid;
                pills.push(`
                  <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-blue-100 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 font-bold">
                    <i class="fas fa-stethoscope"></i>
                    <span>Veterinaria a cargo: ${escapeHtml(vetAssignedName)}${isMine ? ' (Tú)' : ''}</span>
                  </span>
                `);
            } else {
                pills.push(`
                  <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-200/80 dark:bg-slate-700/70 text-slate-600 dark:text-slate-300 font-semibold">
                    <i class="fas fa-stethoscope"></i>
                    <span>Sin veterinaria asignada</span>
                  </span>
                `);
            }

            if (fosterAssignedUid) {
                const isMyFoster = fosterAssignedUid === loggedUid;
                pills.push(`
                  <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 font-bold">
                    <i class="fas fa-house-user"></i>
                    <span>${escapeHtml(fosterAssignedType)}: ${escapeHtml(fosterAssignedName)}${isMyFoster ? ' (Tú)' : ''}</span>
                  </span>
                `);
            }
            historyAssignedVetBanner.innerHTML = pills.join('');
        }

        // Botón "Tomar caso veterinario": solo Veterinaria si el caso está libre Y (NO está sano O ella ayudó a sanarlo)
        const vetCanClaim = canVetClaimAnimal(animal);
        btnHistoryClaimVet?.classList.toggle('hidden', !vetCanClaim);
        btnHistoryReleaseVet?.classList.toggle('hidden', !(userIsVet && vetAssignedUid === loggedUid));

        // Botón "Tomar en resguardo": solo Refugio / Hogar Temporal si el animal está SANO, SIN veterinaria asignada y SIN hogar asignado
        const fosterCanClaim = canFosterOrShelterClaimAnimal(animal);
        btnHistoryClaimFoster?.classList.toggle('hidden', !fosterCanClaim);
        if (btnHistoryClaimFosterLabel && fosterCanClaim) {
            btnHistoryClaimFosterLabel.textContent = isLoggedRefugio()
                ? 'Tomar caso (Refugio)'
                : 'Tomar en Hogar Temporal';
        }
        btnHistoryReleaseFoster?.classList.toggle('hidden', !(loggedUid && fosterAssignedUid === loggedUid));

        // Botón "+ Agregar actualización": solo Autor, Hogar/Refugio asignado o la Veterinaria asignada
        btnHistoryAddUpdate?.classList.toggle('hidden', !userCanUpdate);

        if (historyPermissionNote && historyPermissionNoteText) {
            if (userCanUpdate) {
                historyPermissionNote.classList.add('hidden');
            } else {
                historyPermissionNote.classList.remove('hidden');
                if (userIsVet && !vetAssignedUid && healthy && !didLoggedVetHelpAnimal(animal)) {
                    historyPermissionNoteText.textContent = 'Este animal está sano. Las veterinarias solo pueden tomar casos enfermos, heridos o en recuperación (a menos que ya hayan ayudado a sanarlo).';
                } else if (userIsVet && vetCanClaim) {
                    historyPermissionNoteText.textContent = 'Presiona «Tomar caso veterinario» para asignarte este caso como única veterinaria y habilitar ajustes médicos.';
                } else if (userIsVet && vetAssignedUid && vetAssignedUid !== loggedUid) {
                    historyPermissionNoteText.textContent = `Este caso ya fue tomado por ${vetAssignedName}. Solo esa veterinaria puede realizar ajustes médicos.`;
                } else if (userIsFosterOrShelter && (!healthy || vetAssignedUid)) {
                    historyPermissionNoteText.textContent = 'Los hogares temporales y refugios solo pueden tomar animales sanos que no estén siendo atendidos por una veterinaria.';
                } else if (userIsFosterOrShelter && fosterAssignedUid && fosterAssignedUid !== loggedUid) {
                    historyPermissionNoteText.textContent = `Este animal ya está en resguardo con ${fosterAssignedName}.`;
                } else {
                    historyPermissionNoteText.textContent = 'Por seguridad, solo el autor del caso, el hogar/refugio a cargo o la veterinaria asignada pueden actualizar esta bitácora.';
                }
            }
        }
    }

    async function openAnimalHistoryModal(animalId) {
        if (!historyModal || !animalId) return;
        activeHistoryAnimalId = animalId;

        historyModal.classList.remove('hidden');
        historyModal.classList.add('flex');
        document.body.classList.add('overflow-hidden');

        if (historyTimelineList) {
            historyTimelineList.innerHTML = '<li class="text-xs text-slate-400 text-center py-6"><i class="fas fa-spinner fa-spin mr-1"></i> Cargando historial...</li>';
        }
        historyTimelineEmpty?.classList.add('hidden');

        try {
            const [animalSnap, bitacoraSnap, followersSnap] = await Promise.all([
                get(ref(db, `Animales/${animalId}`)),
                get(ref(db, `Bitacora_Animal/${animalId}`)),
                get(ref(db, `Seguidores_Animal/${animalId}`))
            ]);

            if (!animalSnap.exists()) {
                showToast('No se encontró la ficha de este animal.', 'error');
                closeAnimalHistoryModal();
                return;
            }

            const animal = animalSnap.val() || {};
            activeHistoryAnimalData = { id: animalId, ...animal };
            const c = animal.caracteristicas || {};
            const followersMap = followersSnap.exists() ? (followersSnap.val() || {}) : {};
            const followersCount = Object.keys(followersMap).filter((k) => Boolean(followersMap[k])).length;
            const isFollowing = Boolean(loggedUid && followersMap[loggedUid]);

            // Actualizar caché local para mantener sincronizado el grid
            const cachedIdx = publicAnimals.findIndex((a) => a.id === animalId);
            if (cachedIdx >= 0) {
                publicAnimals[cachedIdx].followersMap = followersMap;
                publicAnimals[cachedIdx].followersCount = followersCount;
            }

            const titleEl = document.getElementById('history-modal-title');
            const subtitleEl = document.getElementById('history-modal-subtitle');
            const imgEl = document.getElementById('history-animal-img');
            const iconEl = document.getElementById('history-animal-icon');
            const statusBadge = document.getElementById('history-animal-status-badge');
            const healthBadge = document.getElementById('history-animal-health-badge');
            const specsEl = document.getElementById('history-animal-specs');
            const marksEl = document.getElementById('history-animal-marks');
            const ownerEl = document.getElementById('history-animal-owner');
            const entriesCountEl = document.getElementById('history-entries-count');

            if (titleEl) titleEl.textContent = `${animal.tipoAnimal || 'Animal'} · ${c.color || 'Sin color'}`;
            if (subtitleEl) subtitleEl.textContent = `Registrado el ${formatRelativeDate(animal.creadoEn)}`;

            if (animal.fotoGeneral && imgEl && iconEl) {
                imgEl.src = animal.fotoGeneral;
                imgEl.classList.remove('hidden');
                iconEl.classList.add('hidden');
            } else if (imgEl && iconEl) {
                imgEl.classList.add('hidden');
                iconEl.classList.remove('hidden');
            }

            if (statusBadge) {
                statusBadge.textContent = ESTADO_ANIMAL_LABELS[animal.estadoActual] || 'Seguimiento';
            }
            const saludInfo = HEALTH_LABELS[animal.estadoSalud || 'sano'] || HEALTH_LABELS.sano;
            if (healthBadge) {
                healthBadge.textContent = saludInfo.text;
            }
            if (specsEl) {
                specsEl.textContent = `Raza: ${c.raza || 'Mestizo'} · Tamaño: ${c.tamano || 'Mediano'}${c.altura ? ` · Altura: ${c.altura}` : ''}`;
            }
            if (marksEl) {
                marksEl.textContent = c.senasParticulares ? `Señas particulares: ${c.senasParticulares}` : 'Sin señas particulares registradas.';
            }
            if (ownerEl) {
                if (animal.dueno?.tieneDueno && animal.dueno?.nombres) {
                    ownerEl.textContent = `Dueño registrado: ${animal.dueno.nombres}`;
                    ownerEl.classList.remove('hidden');
                } else {
                    ownerEl.classList.add('hidden');
                }
            }

            updateFollowButtonUI(btnHistoryFollow, isFollowing, followersCount);
            syncHistoryModalPermissions(activeHistoryAnimalData);

            // Renderizar línea de tiempo cronológica (más reciente primero)
            const entriesRaw = bitacoraSnap.exists() ? (bitacoraSnap.val() || {}) : {};
            const entries = Object.entries(entriesRaw)
                .map(([id, item]) => ({ id, ...(item || {}) }))
                .sort((a, b) => (b.creadoEn || 0) - (a.creadoEn || 0));

            if (entriesCountEl) entriesCountEl.textContent = String(entries.length);
            if (!historyTimelineList) return;

            historyTimelineList.innerHTML = '';
            if (entries.length === 0) {
                historyTimelineEmpty?.classList.remove('hidden');
                return;
            }
            historyTimelineEmpty?.classList.add('hidden');

            entries.forEach((entry) => {
                const entrySalud = HEALTH_LABELS[entry.estadoSalud || 'sano'] || HEALTH_LABELS.sano;
                const roleLower = String(entry.reportadoPorRol || '').toLowerCase();
                const isPartnerRole = roleLower.includes('veterinaria') || roleLower.includes('refugio');
                const rolePill = isPartnerRole
                    ? `<span class="px-2 py-0.5 rounded-full bg-brand-100 dark:bg-brand-500/20 text-brand-700 dark:text-brand-400 text-[10px] font-bold">${escapeHtml(entry.reportadoPorRol)}</span>`
                    : '';

                const fechaTexto = entry.fechaAvistamiento
                    ? formatRelativeDate(entry.fechaAvistamiento)
                    : formatRelativeDate(entry.creadoEn);

                const generalPhotoHtml = entry.fotoGeneral
                    ? `<img src="${escapeHtml(entry.fotoGeneral)}" alt="Foto del reporte" class="w-full max-h-56 object-cover rounded-xl border border-slate-200 dark:border-slate-700 mt-2">`
                    : '';

                const injuryPhotos = Array.isArray(entry.fotosHeridas) ? entry.fotosHeridas.filter(Boolean) : [];
                let injuryPhotosHtml = '';
                if (injuryPhotos.length > 0) {
                    const imgs = injuryPhotos
                        .map(
                            (url) => `
                              <div class="relative rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 h-28 bg-slate-200 dark:bg-slate-800">
                                <img src="${escapeHtml(url)}" alt="Foto sensible de herida" class="sensitive-photo w-full h-full object-cover blur-md scale-105 transition duration-300">
                                <button type="button" data-reveal-sensitive="true" class="absolute inset-0 bg-slate-950/55 hover:bg-slate-950/40 text-white text-[11px] font-bold flex flex-col items-center justify-center gap-1 transition">
                                  <i class="fas fa-eye-slash"></i>
                                  <span>Contenido sensible · Ver</span>
                                </button>
                              </div>
                            `
                        )
                        .join('');
                    injuryPhotosHtml = `
                      <div class="mt-2 space-y-1.5">
                        <p class="text-[10px] font-bold uppercase tracking-wider text-red-500 flex items-center gap-1">
                          <i class="fas fa-triangle-exclamation"></i> Fotos de heridas (${injuryPhotos.length})
                        </p>
                        <div class="grid grid-cols-2 gap-2">${imgs}</div>
                      </div>
                    `;
                }

                const li = document.createElement('li');
                li.className = 'p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 space-y-2';
                li.innerHTML = `
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex items-center gap-2">
                      <span class="text-xs font-bold text-slate-800 dark:text-slate-100">${escapeHtml(entry.reportadoPorNombre || 'Vecino de G.A.R.R.A')}</span>
                      ${rolePill}
                    </div>
                    <span class="text-[11px] text-slate-400">${escapeHtml(fechaTexto)}</span>
                  </div>
                  <p class="text-[11px] font-bold ${entrySalud.cls}">${escapeHtml(entrySalud.text)}</p>
                  <p class="text-xs text-slate-700 dark:text-slate-200 leading-relaxed">${escapeHtml(entry.condiciones || '')}</p>
                  <p class="text-[11px] text-slate-500 dark:text-slate-400">
                    <i class="fas fa-location-dot text-brand-500 mr-1"></i>${escapeHtml(entry.lugarReferencia || 'Sin referencia')}
                  </p>
                  ${generalPhotoHtml}
                  ${injuryPhotosHtml}
                `;
                historyTimelineList.appendChild(li);
            });
        } catch (err) {
            console.error('Error abriendo historial del animal:', err);
            showToast('No se pudo cargar el historial de este animal.', 'error');
        }
    }

    async function toggleFollowAnimal(animalId) {
        if (!animalId) return;
        requireAuth(async () => {
            if (!auth.currentUser) return;
            const uid = auth.currentUser.uid;
            const followerRef = ref(db, `Seguidores_Animal/${animalId}/${uid}`);
            const userFollowRef = ref(db, `Usuarios/${uid}/siguiendoAnimales/${animalId}`);

            try {
                const snap = await get(followerRef);
                const alreadyFollowing = snap.exists() && Boolean(snap.val());

                if (alreadyFollowing) {
                    await Promise.all([remove(followerRef), remove(userFollowRef)]);
                    showToast('Dejaste de seguir este caso.', 'info');
                } else {
                    await Promise.all([set(followerRef, true), set(userFollowRef, true)]);
                    showToast('¡Siguiendo caso! Recibirás notificaciones de cada actualización.', 'success');
                }

                await loadPublicAnimalHistoryFromDb();

                if (activeHistoryAnimalId === animalId) {
                    const updatedAnimal = publicAnimals.find((a) => a.id === animalId);
                    updateFollowButtonUI(
                        btnHistoryFollow,
                        isUserFollowingAnimal(updatedAnimal),
                        updatedAnimal?.followersCount || 0
                    );
                }
            } catch (err) {
                console.error('Error al seguir/dejar de seguir caso:', err);
                showToast('No se pudo actualizar tu seguimiento en Firebase.', 'error');
            }
        }, 'Inicia sesión para seguir este caso y recibir noticias en tus notificaciones.');
    }

    async function claimAnimalCaseAsVet(animalId) {
        if (!animalId) return;
        requireAuth(async () => {
            if (!auth.currentUser || !isLoggedVet()) {
                showToast('Solo las cuentas registradas como Veterinaria pueden tomar un caso veterinario.', 'error');
                return;
            }
            const uid = auth.currentUser.uid;
            const animalRef = ref(db, `Animales/${animalId}`);
            try {
                const snap = await get(animalRef);
                if (!snap.exists()) {
                    showToast('No se encontró la ficha de este animal.', 'error');
                    return;
                }
                const current = snap.val() || {};
                if (current.veterinariaAsignadaUid && current.veterinariaAsignadaUid !== uid) {
                    showToast(
                        `Este caso ya fue tomado por ${current.veterinariaAsignadaNombre || 'otra veterinaria'}.`,
                        'error'
                    );
                    await openAnimalHistoryModal(animalId);
                    return;
                }

                // Si el animal está sano, solo puede tomarlo una veterinaria que haya ayudado a sanarlo
                if (isAnimalHealthy(current) && !current.veterinariasQueAyudaron?.[uid]) {
                    showToast(
                        'Este animal está sano. Las veterinarias solo pueden tomar casos enfermos, heridos o en recuperación (a menos que hayan ayudado a sanarlo).',
                        'error'
                    );
                    await openAnimalHistoryModal(animalId);
                    return;
                }

                const vetName = getLoggedVetDisplayName();
                const nowTs = Date.now();
                await update(animalRef, {
                    veterinariaAsignadaUid: uid,
                    veterinariaAsignadaNombre: vetName,
                    veterinariaAsignadaEn: nowTs,
                    [`veterinariasQueAyudaron/${uid}`]: true,
                    actualizadoEn: nowTs
                });

                // La veterinaria queda siguiendo automáticamente el caso
                await Promise.all([
                    set(ref(db, `Seguidores_Animal/${animalId}/${uid}`), true),
                    set(ref(db, `Usuarios/${uid}/siguiendoAnimales/${animalId}`), true)
                ]);

                // Notificar al autor y a todos los seguidores del caso
                try {
                    const followersSnap = await get(ref(db, `Seguidores_Animal/${animalId}`));
                    const recipients = new Set();
                    if (current.creadoPorUid && current.creadoPorUid !== uid) {
                        recipients.add(current.creadoPorUid);
                    }
                    if (followersSnap.exists()) {
                        Object.entries(followersSnap.val() || {}).forEach(([fUid, active]) => {
                            if (active && fUid !== uid) recipients.add(fUid);
                        });
                    }
                    await Promise.all(
                        Array.from(recipients).map((rUid) =>
                            set(push(ref(db, `Notificaciones/${rUid}`)), {
                                tipo: 'caso_tomado_vet',
                                titulo: 'Veterinaria asignada al caso 🩺',
                                mensaje: `${vetName} tomó este caso y ahora está a cargo de su seguimiento veterinario.`,
                                animalId,
                                remitenteUid: uid,
                                leida: false,
                                creadoEn: nowTs
                            })
                        )
                    );
                } catch (_) {}

                showToast('¡Tomaste el caso! Ahora eres la única veterinaria autorizada para hacer ajustes.', 'success');
                await Promise.all([loadPublicAnimalHistoryFromDb(), loadExistingAnimalsFromDb()]);
                await openAnimalHistoryModal(animalId);
            } catch (err) {
                console.error('Error al tomar caso veterinario:', err);
                showToast('No se pudo asignar el caso veterinario en Firebase.', 'error');
            }
        }, 'Inicia sesión con tu cuenta de Veterinaria para tomar este caso.');
    }

    async function releaseAnimalCaseAsVet(animalId) {
        if (!animalId || !auth.currentUser) return;
        const uid = auth.currentUser.uid;
        const animalRef = ref(db, `Animales/${animalId}`);
        try {
            const snap = await get(animalRef);
            if (!snap.exists()) return;
            const current = snap.val() || {};
            if (current.veterinariaAsignadaUid !== uid) {
                showToast('Solo la veterinaria asignada puede liberar este caso.', 'error');
                return;
            }
            const vetName = current.veterinariaAsignadaNombre || getLoggedVetDisplayName();
            const nowTs = Date.now();
            await update(animalRef, {
                veterinariaAsignadaUid: null,
                veterinariaAsignadaNombre: null,
                veterinariaAsignadaEn: null,
                actualizadoEn: nowTs
            });

            if (current.creadoPorUid && current.creadoPorUid !== uid) {
                try {
                    await set(push(ref(db, `Notificaciones/${current.creadoPorUid}`)), {
                        tipo: 'caso_tomado_vet',
                        titulo: 'Caso liberado por veterinaria',
                        mensaje: `${vetName} liberó este caso. Otra veterinaria puede tomarlo desde el historial.`,
                        animalId,
                        remitenteUid: uid,
                        leida: false,
                        creadoEn: nowTs
                    });
                } catch (_) {}
            }

            showToast('Caso liberado. Otra veterinaria ya puede tomarlo.', 'info');
            await Promise.all([loadPublicAnimalHistoryFromDb(), loadExistingAnimalsFromDb()]);
            await openAnimalHistoryModal(animalId);
        } catch (err) {
            console.error('Error al liberar caso veterinario:', err);
            showToast('No se pudo liberar el caso en Firebase.', 'error');
        }
    }

    async function claimAnimalCaseAsFoster(animalId) {
        if (!animalId) return;
        requireAuth(async () => {
            if (!auth.currentUser || !isLoggedFosterOrShelter() || isLoggedVet()) {
                showToast('Solo los Refugios y Hogares Temporales activos pueden tomar un animal en resguardo.', 'error');
                return;
            }
            const uid = auth.currentUser.uid;
            const animalRef = ref(db, `Animales/${animalId}`);
            try {
                const snap = await get(animalRef);
                if (!snap.exists()) {
                    showToast('No se encontró la ficha de este animal.', 'error');
                    return;
                }
                const current = snap.val() || {};
                if (!isAnimalHealthy(current)) {
                    showToast('Solo se pueden tomar en resguardo animales sanos (no enfermos ni heridos).', 'error');
                    await openAnimalHistoryModal(animalId);
                    return;
                }
                if (current.veterinariaAsignadaUid) {
                    showToast('Este animal está siendo atendido por una veterinaria; espera a que libere el caso.', 'error');
                    await openAnimalHistoryModal(animalId);
                    return;
                }
                if (current.hogarAsignadoUid && current.hogarAsignadoUid !== uid) {
                    showToast(`Este animal ya está en resguardo con ${current.hogarAsignadoNombre || 'otro hogar'}.`, 'error');
                    await openAnimalHistoryModal(animalId);
                    return;
                }

                const fosterType = isLoggedRefugio() ? 'Refugio' : 'Hogar Temporal';
                const fosterName = getLoggedFosterDisplayName();
                const nowTs = Date.now();

                await update(animalRef, {
                    hogarAsignadoUid: uid,
                    hogarAsignadoNombre: fosterName,
                    hogarAsignadoTipo: fosterType,
                    hogarAsignadoEn: nowTs,
                    custodiaUid: uid,
                    actualizadoEn: nowTs
                });

                await Promise.all([
                    set(ref(db, `Seguidores_Animal/${animalId}/${uid}`), true),
                    set(ref(db, `Usuarios/${uid}/siguiendoAnimales/${animalId}`), true)
                ]);

                try {
                    const followersSnap = await get(ref(db, `Seguidores_Animal/${animalId}`));
                    const recipients = new Set();
                    if (current.creadoPorUid && current.creadoPorUid !== uid) recipients.add(current.creadoPorUid);
                    if (followersSnap.exists()) {
                        Object.entries(followersSnap.val() || {}).forEach(([fUid, active]) => {
                            if (active && fUid !== uid) recipients.add(fUid);
                        });
                    }
                    await Promise.all(
                        Array.from(recipients).map((rUid) =>
                            set(push(ref(db, `Notificaciones/${rUid}`)), {
                                tipo: 'actualizacion_bitacora',
                                titulo: `${fosterType} tomó el caso 🏠`,
                                mensaje: `${fosterName} (${fosterType}) tomó en resguardo a este animal sano.`,
                                animalId,
                                remitenteUid: uid,
                                leida: false,
                                creadoEn: nowTs
                            })
                        )
                    );
                } catch (_) {}

                showToast(`¡Tomaste el caso como ${fosterType}! Ya puedes actualizar su bitácora.`, 'success');
                await Promise.all([loadPublicAnimalHistoryFromDb(), loadExistingAnimalsFromDb()]);
                await openAnimalHistoryModal(animalId);
            } catch (err) {
                console.error('Error al tomar caso en resguardo:', err);
                showToast('No se pudo asignar el resguardo en Firebase.', 'error');
            }
        }, 'Inicia sesión como Refugio u Hogar Temporal para tomar este caso.');
    }

    async function releaseAnimalCaseAsFoster(animalId) {
        if (!animalId || !auth.currentUser) return;
        const uid = auth.currentUser.uid;
        const animalRef = ref(db, `Animales/${animalId}`);
        try {
            const snap = await get(animalRef);
            if (!snap.exists()) return;
            const current = snap.val() || {};
            if (current.hogarAsignadoUid !== uid) {
                showToast('Solo el hogar o refugio asignado puede liberar este resguardo.', 'error');
                return;
            }
            const nowTs = Date.now();
            await update(animalRef, {
                hogarAsignadoUid: null,
                hogarAsignadoNombre: null,
                hogarAsignadoTipo: null,
                hogarAsignadoEn: null,
                custodiaUid: current.creadoPorUid || null,
                actualizadoEn: nowTs
            });
            showToast('Resguardo liberado. Otro hogar o refugio ya puede tomarlo.', 'info');
            await Promise.all([loadPublicAnimalHistoryFromDb(), loadExistingAnimalsFromDb()]);
            await openAnimalHistoryModal(animalId);
        } catch (err) {
            console.error('Error al liberar resguardo:', err);
            showToast('No se pudo liberar el resguardo en Firebase.', 'error');
        }
    }

    btnCloseHistoryModal?.addEventListener('click', closeAnimalHistoryModal);
    historyModal?.addEventListener('click', (e) => {
        if (e.target === historyModal) closeAnimalHistoryModal();
    });

    btnHistoryFollow?.addEventListener('click', () => {
        if (activeHistoryAnimalId) toggleFollowAnimal(activeHistoryAnimalId);
    });

    btnHistoryClaimVet?.addEventListener('click', () => {
        if (activeHistoryAnimalId) claimAnimalCaseAsVet(activeHistoryAnimalId);
    });

    btnHistoryReleaseVet?.addEventListener('click', () => {
        if (activeHistoryAnimalId) releaseAnimalCaseAsVet(activeHistoryAnimalId);
    });

    btnHistoryClaimFoster?.addEventListener('click', () => {
        if (activeHistoryAnimalId) claimAnimalCaseAsFoster(activeHistoryAnimalId);
    });

    btnHistoryReleaseFoster?.addEventListener('click', () => {
        if (activeHistoryAnimalId) releaseAnimalCaseAsFoster(activeHistoryAnimalId);
    });

    btnHistoryAddUpdate?.addEventListener('click', () => {
        const targetId = activeHistoryAnimalId;
        const targetAnimal = activeHistoryAnimalData;
        requireAuth(async () => {
            if (!canUserUpdateAnimal(targetAnimal)) {
                showToast('No tienes permiso para actualizar la bitácora de este animal.', 'error');
                return;
            }
            closeAnimalHistoryModal();
            openPublishModal();
            await openPublishFormForType('general', { preselectAnimalId: targetId });
        }, 'Inicia sesión para agregar una actualización a la bitácora de este animal.');
    });

    function applyHistoryFilter(nextFilter) {
        historyFilter = nextFilter === 'siguiendo' ? 'siguiendo' : 'todos';
        historyFilterBtns.forEach((b) => {
            const active = b.dataset.historyFilter === historyFilter;
            b.classList.toggle('bg-brand-500', active);
            b.classList.toggle('text-white', active);
            b.classList.toggle('font-bold', active);
            b.classList.toggle('text-slate-600', !active);
            b.classList.toggle('dark:text-slate-300', !active);
            b.classList.toggle('font-semibold', !active);
        });
        renderPublicAnimalHistoryGrid();
    }

    historyFilterBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
            const nextFilter = btn.dataset.historyFilter || 'todos';
            if (nextFilter === 'siguiendo' && !auth.currentUser) {
                requireAuth(() => {
                    applyHistoryFilter('siguiendo');
                }, 'Inicia sesión para ver los casos que estás siguiendo.');
                return;
            }
            applyHistoryFilter(nextFilter);
        });
    });

    // Delegación global: abrir historial, seguir caso y revelar fotos sensibles
    document.addEventListener('click', (e) => {
        const historyTrigger = e.target.closest('[data-open-history]');
        if (historyTrigger) {
            openAnimalHistoryModal(historyTrigger.dataset.openHistory);
            return;
        }

        const followTrigger = e.target.closest('[data-toggle-follow]');
        if (followTrigger) {
            toggleFollowAnimal(followTrigger.dataset.toggleFollow);
            return;
        }

        const revealBtn = e.target.closest('[data-reveal-sensitive]');
        if (revealBtn) {
            const img = revealBtn.parentElement?.querySelector('.sensitive-photo');
            img?.classList.remove('blur-md', 'scale-105');
            revealBtn.remove();
            return;
        }

        const vetMentionBtn = e.target.closest('[data-vet-mention-uid]');
        if (vetMentionBtn) {
            const vetUid = vetMentionBtn.dataset.vetMentionUid;
            const vetName = vetMentionBtn.dataset.vetMentionName || 'Veterinaria';
            const existsInNeighbors = neighborsDirectory.some((n) => n.uid === vetUid);
            if (existsInNeighbors) {
                openNeighborProfileModal(vetUid, false);
                return;
            }
            const vet = vetDirectory.find((v) => v.uid === vetUid);
            if (vet) {
                const details = [
                    vet.colonia ? `Col. ${vet.colonia}` : '',
                    vet.horarioAtencion ? `Horario: ${vet.horarioAtencion}` : '',
                    vet.telefono ? `Tel: ${vet.telefono}` : '',
                    vet.urgencias24h ? 'Urgencias 24h' : ''
                ].filter(Boolean).join(' · ');
                showToast(`🩺 ${vet.nombre}${details ? ` — ${details}` : ''}`, 'info');
            } else {
                showToast(`🩺 Veterinaria etiquetada: ${vetName}`, 'info');
            }
            return;
        }

        const openNeighborBtn = e.target.closest('[data-open-neighbor]');
        if (openNeighborBtn) {
            openNeighborProfileModal(openNeighborBtn.dataset.openNeighbor, false);
            return;
        }

        const contactNeighborBtn = e.target.closest('[data-contact-neighbor]');
        if (contactNeighborBtn) {
            const targetUid = contactNeighborBtn.dataset.contactNeighbor;
            internalChat.openChatWithUser(targetUid);
        }
    });

    // =========================================================================
    // 5D. DIRECTORIO DE VECINOS Y CHAT INTERNO EN TIEMPO REAL (Usuarios + Aliados)
    // =========================================================================
    const neighborsTabCountEl = document.getElementById('neighbors-tab-count');
    const neighborsGrid = document.getElementById('neighbors-grid');
    const neighborsEmpty = document.getElementById('neighbors-empty');
    const neighborFilterBtns = document.querySelectorAll('.neighbor-filter-btn');

    const neighborModal = document.getElementById('neighbor-profile-modal');
    const btnCloseNeighborModal = document.getElementById('btn-close-neighbor-modal');
    const neighborModalChatAction = document.getElementById('neighbor-modal-chat-action');
    const btnNeighborOpenChat = document.getElementById('btn-neighbor-open-chat');

    let neighborFilter = 'todos'; // 'todos' | 'hogar' | 'veterinaria' | 'refugio'
    let activeNeighborUid = null;

    const internalChat = initInternalChat({
        getLoggedUser: () => {
            if (!loggedUserData) return null;
            return {
                ...loggedUserData,
                displayName: isLoggedVet() ? getLoggedVetDisplayName() : getLoggedDisplayName()
            };
        },
        getNeighbors: () => neighborsDirectory,
        onOpenNeighborProfile: (uid) => openNeighborProfileModal(uid),
        onNavigateToNeighbors: () => activateMainView('vecinos')
    });

    communityMap = initCommunityMap({
        getLoggedUid: () => loggedUid,
        getPublications: () => dbPublications,
        getNeighbors: () => neighborsDirectory,
        getUserCoords: () => userCoords,
        getRadiusKm: () => {
            const val = radiusSelect?.value || 'all';
            return val === 'all' ? null : Number(val);
        },
        getSelectedColonia: () => selectedColoniaFilter,
        getSearchQuery: () => searchInput?.value || '',
        onOpenHistory: (animalId) => openAnimalHistoryModal(animalId),
        onOpenChat: (uid, prefill) => internalChat.openChatWithUser(uid, prefill || ''),
        onOpenNeighbor: (uid) => openNeighborProfileModal(uid),
        onRequestGps: async () => {
            try {
                const loc = await detectLocationAndColonias({ forceFresh: true });
                if (loc) applyGpsLocationToFeed(loc, { forceApply: true });
            } catch (err) {
                showToast(err.message || 'No se pudo obtener tu GPS.', 'error');
            }
        }
    });

    function getInitialsFromName(name) {
        const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
        if (parts.length === 0) return 'V';
        if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
        return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    }

    function isNeighborBlockedEitherWay(neighbor) {
        if (!loggedUid || !neighbor) return false;
        const myBlocked = Array.isArray(loggedUserData?.privacidad?.bloqueados)
            ? loggedUserData.privacidad.bloqueados
            : [];
        const theirBlocked = Array.isArray(neighbor.privacidad?.bloqueados)
            ? neighbor.privacidad.bloqueados
            : [];
        return myBlocked.includes(neighbor.uid) || theirBlocked.includes(loggedUid);
    }

    function renderNeighborsDirectoryGrid() {
        if (!neighborsGrid || !neighborsEmpty) return;

        const baseVisible = neighborsDirectory.filter((n) => {
            if (loggedUid && n.uid === loggedUid) return false;
            if (isNeighborBlockedEitherWay(n)) return false;
            return true;
        });

        if (neighborsTabCountEl) {
            neighborsTabCountEl.textContent = String(baseVisible.length);
        }

        const query = normalizeSearch(searchInput?.value || '');
        const selectedColonia = normalizeSearch(selectedColoniaFilter);

        const filtered = baseVisible.filter((n) => {
            if (neighborFilter === 'hogar' && !n.hogarTemporal) return false;
            if (neighborFilter === 'veterinaria' && !n.isVet) return false;
            if (neighborFilter === 'refugio' && !n.isRefugio) return false;

            if (selectedColonia) {
                const nCol = normalizeSearch(n.colonia || '');
                const allyCol = normalizeSearch(n.aliado?.colonia || '');
                if (nCol !== selectedColonia && allyCol !== selectedColonia) return false;
            }

            if (query) {
                const haystack = normalizeSearch(
                    `${n.displayName} ${n.nombreCompleto} ${n.username} ${n.colonia} ${n.biografia} ${n.aliado?.nombre || ''} ${n.aliado?.servicios || ''} ${n.aliado?.especies || ''}`
                );
                if (!haystack.includes(query)) return false;
            }

            return true;
        });

        neighborsGrid.innerHTML = '';
        if (filtered.length === 0) {
            neighborsEmpty.classList.remove('hidden');
            return;
        }
        neighborsEmpty.classList.add('hidden');

        filtered.forEach((n) => {
            const avatarMarkup = n.foto
                ? `<img src="${escapeHtml(n.foto)}" alt="${escapeHtml(n.displayName)}" class="w-12 h-12 rounded-2xl object-cover border border-slate-200 dark:border-slate-700 shrink-0">`
                : `<div class="w-12 h-12 rounded-2xl bg-brand-100 dark:bg-brand-500/20 text-brand-700 dark:text-brand-300 font-black text-sm flex items-center justify-center shrink-0">${escapeHtml(getInitialsFromName(n.displayName))}</div>`;

            // Solo mostrar insignia de rol para Veterinaria o Refugio (nunca Persona Normal)
            const roleBadge = n.isVet
                ? '<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-brand-100 dark:bg-brand-500/20 text-brand-700 dark:text-brand-300 text-[10px] font-bold"><i class="fas fa-stethoscope"></i>Veterinaria</span>'
                : (n.isRefugio
                    ? '<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-brand-100 dark:bg-brand-500/20 text-brand-700 dark:text-brand-300 text-[10px] font-bold"><i class="fas fa-house-chimney-heart"></i>Refugio</span>'
                    : '');

            const fosterBadge = n.hogarTemporal
                ? '<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold"><i class="fas fa-house-user"></i>Hogar Temporal</span>'
                : '';

            const urgentBadge = (n.isVet && n.aliado?.urgencias24h)
                ? '<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-red-100 dark:bg-red-950/60 text-red-600 dark:text-red-300 text-[10px] font-bold">24h</span>'
                : '';

            const bioSnippet = n.aliado?.horarioAtencion
                ? `Horario: ${n.aliado.horarioAtencion}${n.aliado?.servicios ? ` · ${n.aliado.servicios}` : ''}`
                : (n.biografia || 'Miembro activo de la comunidad G.A.R.R.A.');

            const card = document.createElement('article');
            card.className = 'border border-slate-200 dark:border-slate-800 rounded-2xl p-4 flex flex-col justify-between gap-3 bg-white dark:bg-slate-800/50 shadow-sm';
            card.innerHTML = `
              <div class="space-y-2.5">
                <div class="flex items-start gap-3">
                  ${avatarMarkup}
                  <div class="min-w-0 flex-1">
                    <h4 class="text-sm font-bold text-slate-900 dark:text-white truncate">${escapeHtml(n.displayName)}</h4>
                    ${n.username ? `<p class="text-[11px] text-slate-400 truncate">@${escapeHtml(n.username)}</p>` : ''}
                    <p class="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                      <i class="fas fa-location-dot text-brand-500 mr-1"></i>${escapeHtml(n.colonia || 'Colonia no especificada')}
                    </p>
                  </div>
                </div>
                ${(roleBadge || fosterBadge || urgentBadge) ? `<div class="flex flex-wrap gap-1.5">${roleBadge}${fosterBadge}${urgentBadge}</div>` : ''}
                <p class="text-xs text-slate-600 dark:text-slate-300 line-clamp-2 leading-relaxed">${escapeHtml(bioSnippet)}</p>
              </div>
              <div class="flex items-center gap-2 pt-1">
                <button type="button" data-open-neighbor="${escapeHtml(n.uid)}" class="flex-1 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold text-xs transition">
                  Ver perfil
                </button>
                <button type="button" data-contact-neighbor="${escapeHtml(n.uid)}" class="flex-1 px-3 py-2 rounded-xl bg-brand-600 hover:bg-brand-700 text-white font-bold text-xs transition">
                  <i class="fas fa-paper-plane mr-1"></i>Contactar
                </button>
              </div>
            `;
            neighborsGrid.appendChild(card);
        });
    }

    async function loadNeighborsDirectory() {
        try {
            const [usuariosSnap, aliadosSnap] = await Promise.all([
                get(ref(db, 'Usuarios')),
                get(ref(db, 'Aliados'))
            ]);

            const usuariosRaw = usuariosSnap.exists() ? (usuariosSnap.val() || {}) : {};
            const aliadosRaw = aliadosSnap.exists() ? (aliadosSnap.val() || {}) : {};

            neighborsDirectory = Object.entries(usuariosRaw)
                .filter(([, u]) => !u?.Baneado && String(u?.Rol || '').trim().toLowerCase() !== 'admin')
                .map(([uid, u]) => {
                    const user = u || {};
                    const rawAlly = aliadosRaw[uid] || null;
                    const allyStatus = String(rawAlly?.estatusSolicitud || '').toLowerCase();
                    const ally = (rawAlly && allyStatus !== 'pendiente' && allyStatus !== 'rechazada') ? rawAlly : null;
                    const rolStr = String(user.Rol || 'Persona Normal');
                    const rolLower = rolStr.toLowerCase();
                    const isVet = rolLower.includes('veterinaria') || String(ally?.tipo || '').toLowerCase() === 'veterinaria';
                    const isRefugio = rolLower.includes('refugio') || String(ally?.tipo || '').toLowerCase() === 'refugio';
                    const nombreCompleto = `${user.Nombres || ''} ${user.Apellidos || ''}`.trim() || 'Vecino de G.A.R.R.A';
                    const displayName = (ally?.nombre && (isVet || isRefugio)) ? ally.nombre : nombreCompleto;

                    return {
                        uid,
                        displayName,
                        nombreCompleto,
                        username: user['Nombre de usuario'] || '',
                        foto: user.Foto_Perfil || '',
                        rol: rolStr,
                        isVet,
                        isRefugio,
                        colonia: ally?.colonia || user.Colonia || '',
                        codigoPostal: ally?.codigoPostal || user.Codigo_Postal || '',
                        biografia: user.Biografia || '',
                        edad: user.Edad || '',
                        genero: user.Genero || '',
                        hogarTemporal: Boolean(user.Hogar_Temporal ?? user.Hogar_Transito),
                        cuenteMascotas: Boolean(user.Cuente_Mascotas),
                        experienciaAnimales: Boolean(user.Experiencia_Animales),
                        experienciaExplicacion: user.Experiencia_Explicacion || '',
                        correo: user.Correo || ally?.correo || '',
                        privacidad: user.privacidad || {},
                        aliado: ally
                    };
                })
                .sort((a, b) => {
                    // Priorizar aliados y hogares temporales primero, luego alfabético
                    const scoreA = (a.isVet || a.isRefugio ? 2 : 0) + (a.hogarTemporal ? 1 : 0);
                    const scoreB = (b.isVet || b.isRefugio ? 2 : 0) + (b.hogarTemporal ? 1 : 0);
                    if (scoreB !== scoreA) return scoreB - scoreA;
                    return a.displayName.localeCompare(b.displayName, 'es');
                });

            renderNeighborsDirectoryGrid();
            renderColoniaPickerList(feedColoniaSearch?.value || '');
            communityMap?.refresh();
        } catch (err) {
            console.error('Error cargando directorio de vecinos:', err);
        }
    }

    function closeNeighborProfileModal() {
        if (!neighborModal) return;
        neighborModal.classList.add('hidden');
        neighborModal.classList.remove('flex');
        document.body.classList.remove('overflow-hidden');
        activeNeighborUid = null;
    }

    function openNeighborProfileModal(uid, focusContact = false) {
        if (!neighborModal || !uid) return;
        const neighbor = neighborsDirectory.find((n) => n.uid === uid);
        if (!neighbor) {
            showToast('No se encontró el perfil de este vecino.', 'error');
            return;
        }

        activeNeighborUid = uid;
        const avatarEl = document.getElementById('neighbor-modal-avatar');
        const initialsEl = document.getElementById('neighbor-modal-initials');
        const nameEl = document.getElementById('neighbor-modal-name');
        const handleEl = document.getElementById('neighbor-modal-handle');
        const badgesEl = document.getElementById('neighbor-modal-badges');
        const locationEl = document.getElementById('neighbor-modal-location');
        const bioEl = document.getElementById('neighbor-modal-bio');
        const extraEl = document.getElementById('neighbor-modal-extra');
        const allyBox = document.getElementById('neighbor-modal-ally-box');
        const allyTitle = document.getElementById('neighbor-modal-ally-title');
        const allySchedule = document.getElementById('neighbor-modal-ally-schedule');
        const allyAddress = document.getElementById('neighbor-modal-ally-address');
        const allyServices = document.getElementById('neighbor-modal-ally-services');
        const contactLinksEl = document.getElementById('neighbor-modal-contact-links');

        if (neighbor.foto && avatarEl && initialsEl) {
            avatarEl.src = neighbor.foto;
            avatarEl.classList.remove('hidden');
            initialsEl.classList.add('hidden');
        } else if (avatarEl && initialsEl) {
            avatarEl.classList.add('hidden');
            initialsEl.textContent = getInitialsFromName(neighbor.displayName);
            initialsEl.classList.remove('hidden');
        }

        if (nameEl) nameEl.textContent = neighbor.displayName;
        if (handleEl) {
            const sub = [];
            if (neighbor.username) sub.push(`@${neighbor.username}`);
            if (neighbor.aliado?.nombre && neighbor.nombreCompleto && neighbor.aliado.nombre !== neighbor.nombreCompleto) {
                sub.push(`Responsable: ${neighbor.nombreCompleto}`);
            }
            handleEl.textContent = sub.join(' · ');
        }

        if (badgesEl) {
            const badges = [];
            if (neighbor.isVet) {
                badges.push('<span class="px-2 py-0.5 rounded-full bg-brand-100 dark:bg-brand-500/20 text-brand-700 dark:text-brand-300 text-[10px] font-bold"><i class="fas fa-stethoscope mr-1"></i>Veterinaria</span>');
            } else if (neighbor.isRefugio) {
                badges.push('<span class="px-2 py-0.5 rounded-full bg-brand-100 dark:bg-brand-500/20 text-brand-700 dark:text-brand-300 text-[10px] font-bold"><i class="fas fa-house-chimney-heart mr-1"></i>Refugio</span>');
            }
            if (neighbor.hogarTemporal) {
                badges.push('<span class="px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold"><i class="fas fa-house-user mr-1"></i>Hogar Temporal</span>');
            }
            if (neighbor.isVet && neighbor.aliado?.urgencias24h) {
                badges.push('<span class="px-2 py-0.5 rounded-full bg-red-100 dark:bg-red-950/60 text-red-600 dark:text-red-300 text-[10px] font-bold">Urgencias 24h</span>');
            }
            badgesEl.innerHTML = badges.join('');
        }

        if (locationEl) {
            const locText = [
                neighbor.colonia ? `Col. ${neighbor.colonia}` : 'Colonia no especificada',
                neighbor.codigoPostal ? `C.P. ${neighbor.codigoPostal}` : ''
            ].filter(Boolean).join(' · ');
            locationEl.innerHTML = `<i class="fas fa-location-dot text-brand-500"></i><span>${escapeHtml(locText)}</span>`;
        }

        if (bioEl) {
            bioEl.textContent = neighbor.biografia || 'Este vecino aún no ha agregado una biografía.';
        }

        const priv = neighbor.privacidad || {};
        const extraParts = [];
        if (!priv.ocultarEdadGenero) {
            if (neighbor.edad) extraParts.push(`${neighbor.edad} años`);
            if (neighbor.genero) extraParts.push(neighbor.genero);
        }
        if (neighbor.cuenteMascotas) extraParts.push('Tiene mascotas');
        if (neighbor.experienciaAnimales) {
            extraParts.push(
                neighbor.experienciaExplicacion
                    ? `Experiencia: ${neighbor.experienciaExplicacion}`
                    : 'Con experiencia en rescate/cuidado animal'
            );
        }
        if (extraEl) {
            if (extraParts.length > 0) {
                extraEl.textContent = extraParts.join(' · ');
                extraEl.classList.remove('hidden');
            } else {
                extraEl.classList.add('hidden');
            }
        }

        // Bloque de Aliado (Veterinaria / Refugio)
        if (allyBox && neighbor.aliado && (neighbor.isVet || neighbor.isRefugio)) {
            allyBox.classList.remove('hidden');
            if (allyTitle) {
                allyTitle.textContent = neighbor.isVet ? 'Información de la Veterinaria' : 'Información del Refugio';
            }
            if (allySchedule) {
                allySchedule.textContent = neighbor.aliado.horarioAtencion
                    ? `Horario: ${neighbor.aliado.horarioAtencion}`
                    : '';
            }
            if (allyAddress) {
                allyAddress.textContent = neighbor.aliado.direccion
                    ? `Dirección comercial: ${neighbor.aliado.direccion}`
                    : '';
            }
            if (allyServices) {
                const detail = neighbor.isVet
                    ? (neighbor.aliado.servicios ? `Servicios: ${neighbor.aliado.servicios}` : '')
                    : [
                        neighbor.aliado.especies ? `Especies: ${neighbor.aliado.especies}` : '',
                        neighbor.aliado.requisitosAdopcion ? `Requisitos: ${neighbor.aliado.requisitosAdopcion}` : ''
                    ].filter(Boolean).join(' · ');
                allyServices.textContent = detail;
            }
            const clinicGallery = document.getElementById('neighbor-modal-clinic-gallery');
            const clinicGrid = document.getElementById('neighbor-modal-clinic-photos-grid');
            const clinicPhotos = Array.isArray(neighbor.aliado.fotosClinica)
                ? neighbor.aliado.fotosClinica.filter(Boolean)
                : [];
            if (clinicGallery && clinicGrid && neighbor.isVet && clinicPhotos.length > 0) {
                clinicGallery.classList.remove('hidden');
                clinicGrid.innerHTML = clinicPhotos
                    .map((url) => `
                      <a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" class="block h-24 rounded-xl overflow-hidden border border-brand-200 dark:border-brand-500/30 bg-slate-200 dark:bg-slate-800 hover:opacity-90 transition">
                        <img src="${escapeHtml(url)}" alt="Foto de clínica" class="w-full h-full object-cover">
                      </a>
                    `)
                    .join('');
            } else {
                clinicGallery?.classList.add('hidden');
                if (clinicGrid) clinicGrid.innerHTML = '';
            }
        } else {
            allyBox?.classList.add('hidden');
        }

        // Medios de contacto respetando privacidad del usuario
        if (contactLinksEl) {
            const soloInterno = Boolean(priv.soloChatInterno);
            const isPublicAlly = Boolean(neighbor.aliado && (neighbor.isVet || neighbor.isRefugio));
            const canShowEmail = !soloInterno && priv.mostrarCorreo !== false && Boolean(neighbor.correo);
            const phoneNum = (isPublicAlly ? neighbor.aliado?.telefono : '') || priv.telefono || '';
            const canShowPhone = !soloInterno && Boolean(phoneNum) && (Boolean(priv.mostrarTelefono) || isPublicAlly);

            if (soloInterno) {
                contactLinksEl.innerHTML = `
                  <p class="text-[11px] text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-800/70 rounded-xl px-3 py-2 flex items-center gap-2">
                    <i class="fas fa-lock text-brand-500"></i>
                    <span>Este vecino prefiere ser contactado únicamente a través de G.A.R.R.A.</span>
                  </p>
                `;
            } else {
                const buttons = [];
                if (canShowEmail) {
                    buttons.push(`
                      <a href="mailto:${escapeHtml(neighbor.correo)}" class="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-brand-500 text-xs font-bold text-slate-700 dark:text-slate-200 transition">
                        <i class="fas fa-envelope text-brand-500"></i>
                        <span class="truncate max-w-[180px]">${escapeHtml(neighbor.correo)}</span>
                      </a>
                    `);
                }
                if (canShowPhone) {
                    const cleanDigits = phoneNum.replace(/\D/g, '');
                    buttons.push(`
                      <a href="tel:${escapeHtml(cleanDigits || phoneNum)}" class="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-emerald-500 text-xs font-bold text-slate-700 dark:text-slate-200 transition">
                        <i class="fas fa-phone text-emerald-500"></i>
                        <span>${escapeHtml(phoneNum)}</span>
                      </a>
                    `);
                }
                contactLinksEl.innerHTML = buttons.length > 0
                    ? `<div class="flex flex-wrap gap-2">${buttons.join('')}</div>`
                    : '<p class="text-[11px] text-slate-400">Inicia una conversación directa con el botón de abajo.</p>';
            }
        }

        // Ocultar botón de chat si es tu propio perfil
        if (neighborModalChatAction) {
            neighborModalChatAction.classList.toggle('hidden', Boolean(loggedUid && loggedUid === uid));
        }

        neighborModal.classList.remove('hidden');
        neighborModal.classList.add('flex');
        document.body.classList.add('overflow-hidden');
    }

    btnCloseNeighborModal?.addEventListener('click', closeNeighborProfileModal);
    neighborModal?.addEventListener('click', (e) => {
        if (e.target === neighborModal) closeNeighborProfileModal();
    });

    btnNeighborOpenChat?.addEventListener('click', () => {
        const targetUid = activeNeighborUid;
        if (!targetUid) return;
        closeNeighborProfileModal();
        internalChat.openChatWithUser(targetUid);
    });

    neighborFilterBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
            neighborFilter = btn.dataset.neighborFilter || 'todos';
            neighborFilterBtns.forEach((b) => {
                const active = b.dataset.neighborFilter === neighborFilter;
                b.classList.toggle('bg-brand-500', active);
                b.classList.toggle('text-white', active);
                b.classList.toggle('font-bold', active);
                b.classList.toggle('text-slate-600', !active);
                b.classList.toggle('dark:text-slate-300', !active);
                b.classList.toggle('font-semibold', !active);
            });
            renderNeighborsDirectoryGrid();
        });
    });

    // =========================================================================
    // 5E. RECORRIDO GUIADO PARA VETERINARIAS, REFUGIOS Y HOGARES TEMPORALES
    // =========================================================================
    const roleTourModal = document.getElementById('role-tour-modal');
    const roleTourIcon = document.getElementById('role-tour-icon');
    const roleTourBadge = document.getElementById('role-tour-badge');
    const roleTourTitle = document.getElementById('role-tour-title');
    const roleTourHeading = document.getElementById('role-tour-step-heading');
    const roleTourBody = document.getElementById('role-tour-step-body');
    const roleTourBullets = document.getElementById('role-tour-step-bullets');
    const roleTourDots = document.getElementById('role-tour-dots');
    const btnRoleTourPrev = document.getElementById('btn-role-tour-prev');
    const btnRoleTourNext = document.getElementById('btn-role-tour-next');
    const btnCloseRoleTour = document.getElementById('btn-close-role-tour');

    const ROLE_TOUR_CONTENT = {
        Veterinaria: {
            badge: '¡Cuenta de Veterinaria aprobada!',
            title: 'Guía rápida para Veterinarias',
            icon: 'fa-stethoscope',
            steps: [
                {
                    heading: '1. Visibilidad inmediata en Emergencias y Mapa',
                    body: 'Tu clínica ahora aparece destacada para todos los vecinos de tu zona.',
                    bullets: [
                        'Apareces automáticamente en el Directorio de Emergencia del panel lateral con botón de llamada y chat.',
                        'Tu clínica tiene pin propio en el Mapa Interactivo y los vecinos pueden etiquetarte escribiendo @TuClinica en cualquier reporte.'
                    ]
                },
                {
                    heading: '2. Toma exclusiva de casos enfermos o heridos',
                    body: 'Solo una veterinaria puede tomar cada caso médico para garantizar un seguimiento profesional.',
                    bullets: [
                        'Desde el Historial de Animales, presiona «Tomar caso veterinario» en animales heridos, enfermos o en recuperación.',
                        'No podrás tomar animales que ya estén sanos, salvo que tú hayas ayudado a sanarlos.',
                        'Al curarlo y actualizar su bitácora a «Sano», habilitas su adopción y puedes liberar el caso para un hogar o refugio.'
                    ]
                },
                {
                    heading: '3. Fotos de tu clínica y publicaciones destacadas',
                    body: 'Genera confianza mostrando tus instalaciones y compartiendo campañas o avisos.',
                    bullets: [
                        'En «Mi Perfil» puedes subir o administrar hasta 6 fotos de tu clínica (en WebP).',
                        'Todas tus publicaciones aparecen directamente en Alertas Activas del feed principal.'
                    ]
                },
                {
                    heading: '4. Chat interno en tiempo real',
                    body: 'Coordina urgencias, traslados y adopciones sin salir de G.A.R.R.A.',
                    bullets: [
                        'Recibirás notificaciones instantáneas cada vez que alguien te etiquete con @ o te escriba.',
                        'Usa el botón de Chat en la barra superior para conversar en vivo con vecinos y refugios.'
                    ]
                }
            ]
        },
        Refugio: {
            badge: '¡Cuenta de Refugio aprobada!',
            title: 'Guía rápida para Refugios',
            icon: 'fa-house-chimney-heart',
            steps: [
                {
                    heading: '1. Presencia verificada en Directorio y Mapa',
                    body: 'Tu refugio ahora aparece verificado con tus horarios, especies y requisitos de adopción.',
                    bullets: [
                        'Los vecinos pueden encontrarte en el Directorio de Vecinos y en el Mapa Interactivo.',
                        'Tu insignia de Refugio aparece automáticamente en tu perfil y bitácoras.'
                    ]
                },
                {
                    heading: '2. Tomar animales sanos en resguardo',
                    body: 'Gestiona el resguardo y la adopción de animales que ya estén fuera de peligro médico.',
                    bullets: [
                        'Desde el Historial de Animales, presiona «Tomar caso (Refugio)» en cualquier animal sano que no esté siendo atendido por una veterinaria.',
                        'Al tomarlo quedas a cargo de su bitácora y todos los seguidores recibirán tus actualizaciones.'
                    ]
                },
                {
                    heading: '3. Publicar adopciones y seguimiento',
                    body: 'Mantén un historial transparente para las familias interesadas.',
                    bullets: [
                        'Publica en Adopciones Locales vinculando la bitácora del animal sano.',
                        'Cada postulación te llega a la campana de notificaciones y puedes coordinar entrevistas por el Chat interno.'
                    ]
                }
            ]
        },
        Hogar: {
            badge: 'Hogar Temporal activo',
            title: 'Guía para Hogares Temporales',
            icon: 'fa-house-user',
            steps: [
                {
                    heading: '1. Resguardo seguro de animales sanos',
                    body: 'Como Hogar Temporal ayudas a dar tránsito mientras encuentran familia definitiva.',
                    bullets: [
                        'Puedes tomar en resguardo desde el Historial de Animales a cualquier animal sano que no tenga veterinaria ni otro hogar asignado.',
                        'Una vez tomado, podrás actualizar su bitácora con fotos y avances para sus seguidores.'
                    ]
                },
                {
                    heading: '2. Tu privacidad siempre protegida',
                    body: 'En el Mapa Interactivo solo apareces por zona aproximada de tu colonia/C.P., nunca en tu dirección exacta.',
                    bullets: [
                        'Los vecinos y refugios pueden contactarte por el Chat interno en tiempo real.',
                        'Puedes activar o pausar tu disponibilidad de Hogar Temporal cuando gustes desde Publicar o Mi Perfil.'
                    ]
                }
            ]
        }
    };

    let activeTourKey = null;
    let activeTourStepIdx = 0;

    function renderRoleTourStep() {
        const tour = ROLE_TOUR_CONTENT[activeTourKey];
        if (!tour) return;
        const step = tour.steps[activeTourStepIdx];
        if (!step) return;

        if (roleTourBadge) roleTourBadge.textContent = tour.badge;
        if (roleTourTitle) roleTourTitle.textContent = tour.title;
        if (roleTourIcon) roleTourIcon.className = `fas ${tour.icon}`;
        if (roleTourHeading) roleTourHeading.textContent = step.heading;
        if (roleTourBody) roleTourBody.textContent = step.body;
        if (roleTourBullets) {
            roleTourBullets.innerHTML = step.bullets
                .map((b) => `<li class="flex items-start gap-2"><i class="fas fa-circle-check text-brand-500 mt-0.5 shrink-0"></i><span>${escapeHtml(b)}</span></li>`)
                .join('');
        }
        if (roleTourDots) {
            roleTourDots.innerHTML = tour.steps
                .map((_, idx) => `<span class="h-2 rounded-full transition-all ${idx === activeTourStepIdx ? 'w-6 bg-brand-500' : 'w-2 bg-slate-300 dark:bg-slate-700'}"></span>`)
                .join('');
        }
        btnRoleTourPrev?.classList.toggle('hidden', activeTourStepIdx === 0);
        if (btnRoleTourNext) {
            btnRoleTourNext.textContent = activeTourStepIdx === tour.steps.length - 1
                ? '¡Entendido, empezar!'
                : 'Siguiente →';
        }
    }

    async function closeRoleTourModal(markSeen = true) {
        if (!roleTourModal) return;
        roleTourModal.classList.add('hidden');
        roleTourModal.classList.remove('flex');
        document.body.classList.remove('overflow-hidden');

        if (markSeen && loggedUid && loggedUserData?.recorridoRolPendiente) {
            loggedUserData.recorridoRolPendiente = null;
            try {
                await update(ref(db, `Usuarios/${loggedUid}`), {
                    recorridoRolPendiente: null,
                    recorridoRolVisto: true
                });
            } catch (_) {}
        }
    }

    function openRoleTourModal(roleKey) {
        if (!roleTourModal) return;
        const normalized = String(roleKey || '').toLowerCase();
        activeTourKey = normalized.includes('veterinaria')
            ? 'Veterinaria'
            : (normalized.includes('refugio') ? 'Refugio' : 'Hogar');
        activeTourStepIdx = 0;
        renderRoleTourStep();
        roleTourModal.classList.remove('hidden');
        roleTourModal.classList.add('flex');
        document.body.classList.add('overflow-hidden');
    }

    btnCloseRoleTour?.addEventListener('click', () => closeRoleTourModal(true));
    roleTourModal?.addEventListener('click', (e) => {
        if (e.target === roleTourModal) closeRoleTourModal(true);
    });
    btnRoleTourPrev?.addEventListener('click', () => {
        if (activeTourStepIdx > 0) {
            activeTourStepIdx -= 1;
            renderRoleTourStep();
        }
    });
    btnRoleTourNext?.addEventListener('click', () => {
        const tour = ROLE_TOUR_CONTENT[activeTourKey];
        if (!tour) return closeRoleTourModal(true);
        if (activeTourStepIdx < tour.steps.length - 1) {
            activeTourStepIdx += 1;
            renderRoleTourStep();
        } else {
            closeRoleTourModal(true);
        }
    });

    document.getElementById('btn-menu-role-tour')?.addEventListener('click', () => {
        profileDropdown?.classList.add('hidden');
        if (isLoggedVet()) openRoleTourModal('Veterinaria');
        else if (isLoggedRefugio()) openRoleTourModal('Refugio');
        else if (isLoggedFoster()) openRoleTourModal('Hogar');
    });

    // También filtrar el historial de animales cuando se escribe en el buscador global
    searchInput?.addEventListener('input', renderPublicAnimalHistoryGrid);

    // Sincronizar cuando auth.js carga o cierra sesión
    document.addEventListener('garra-user-loaded', async (e) => {
        loggedUid = e.detail?.uid || null;
        loggedUserData = e.detail?.data || null;

        subscribeUserNotifications(loggedUid);
        internalChat.subscribeForUser(loggedUid);

        const adminLink = document.getElementById('btn-open-admin');
        if (adminLink) {
            adminLink.classList.toggle('hidden', !isLoggedAdmin());
        }

        // Ocultar el anuncio de "Darme de alta" si ya es Veterinaria, Refugio o Admin
        const partnerCard = document.getElementById('partner-register-card');
        if (partnerCard) {
            const hidePartnerBanner = Boolean(loggedUid && (isLoggedVet() || isLoggedRefugio() || isLoggedAdmin()));
            partnerCard.classList.toggle('hidden', hidePartnerBanner);
        }

        // Mostrar acceso a "Guía de mi rol" para Veterinarias, Refugios y Hogares Temporales
        const roleTourMenuBtn = document.getElementById('btn-menu-role-tour');
        if (roleTourMenuBtn) {
            roleTourMenuBtn.classList.toggle('hidden', !(loggedUid && (isLoggedVet() || isLoggedRefugio() || isLoggedFoster())));
        }

        // Si un Admin acaba de aprobar su rol (Veterinaria o Refugio), lanzar automáticamente el recorrido guiado
        if (loggedUid && loggedUserData?.recorridoRolPendiente) {
            openRoleTourModal(loggedUserData.recorridoRolPendiente);
        }

        // Cargar todas las colonias del municipio correspondiente al C.P. del usuario
        if (loggedUserData?.Codigo_Postal) {
            if (feedCpInput && !feedCpInput.value) {
                feedCpInput.value = loggedUserData.Codigo_Postal;
            }
            await loadFeedColoniasByCP(loggedUserData.Codigo_Postal, loggedUserData.Colonia || '');
        }

        await Promise.all([loadVeterinariasDirectory(), loadNeighborsDirectory()]);
        renderFirebaseFeedCards();
        renderPublicAnimalHistoryGrid();
        if (activeHistoryAnimalData) {
            syncHistoryModalPermissions(activeHistoryAnimalData);
        }
    });

    loadVeterinariasDirectory();
    loadNeighborsDirectory();
    subscribeCommunityFeedFromDb();
    loadPublicAnimalHistoryFromDb();

    // =========================================================================
    // 6. MODAL UNIFICADO DE PUBLICAR (NOTICIA + BITÁCORAS EXISTENTES + SALUD)
    // =========================================================================
    const publishModal = document.getElementById('publish-modal');
    const publishStepMenu = document.getElementById('publish-step-menu');
    const publishModalTitle = document.getElementById('publish-modal-title');
    const publishModalSubtitle = document.getElementById('publish-modal-subtitle');
    const createPostForm = document.getElementById('form-create-post');
    const postTipoSelect = document.getElementById('post-tipo');
    const postAnonimaWrapper = document.getElementById('post-anonima-wrapper');
    const postIncludeAnimalChk = document.getElementById('post-include-animal');
    const postAnimalFields = document.getElementById('post-animal-fields');
    const btnAnimalModeNew = document.getElementById('btn-animal-mode-new');
    const btnAnimalModeExisting = document.getElementById('btn-animal-mode-existing');
    const existingAnimalsCountEl = document.getElementById('existing-animals-count');
    const existingAnimalWrapper = document.getElementById('existing-animal-wrapper');
    const existingAnimalSelect = document.getElementById('existing-animal-select');
    const existingAnimalPreview = document.getElementById('existing-animal-preview');
    const newAnimalBaseFields = document.getElementById('new-animal-base-fields');
    const bitacoraSaludSelect = document.getElementById('bitacora-salud');
    const adoptionHealthWarning = document.getElementById('adoption-health-warning');
    const animalTieneDuenoChk = document.getElementById('animal-tiene-dueno');
    const animalDuenoWrapper = document.getElementById('animal-dueno-wrapper');
    const fotoGeneralInput = document.getElementById('bitacora-foto-general');
    const fotoGeneralInfo = document.getElementById('bitacora-foto-general-info');
    const fotosHeridasInput = document.getElementById('bitacora-fotos-heridas');
    const fotosHeridasInfo = document.getElementById('bitacora-fotos-heridas-info');

    const postCpLookup = bindPostalCodeLookup({
        cpInput: document.getElementById('post-cp'),
        coloniaSelect: document.getElementById('post-colonia-select'),
        coloniaSearchInput: document.getElementById('post-colonia-search'),
        coloniaManualInput: document.getElementById('post-colonia-manual'),
        ciudadInput: document.getElementById('post-ciudad'),
        estadoInput: document.getElementById('post-estado'),
        statusEl: document.getElementById('post-cp-status'),
        gpsButton: document.getElementById('btn-gps-post'),
        onLocationResolved: async (res) => {
            if (Number.isFinite(res?.lat) && Number.isFinite(res?.lng)) {
                resolvedPostCoords = { lat: res.lat, lng: res.lng };
                postMapPicker?.setPosition(res.lat, res.lng, { pan: true, notify: false });
            } else if (res?.cp) {
                const fallback = await resolveCoordsForPlace({
                    cp: res.cp,
                    ciudad: res.ciudad || res.municipio || '',
                    estado: res.estado || ''
                });
                if (fallback) {
                    resolvedPostCoords = fallback;
                    postMapPicker?.setPosition(fallback.lat, fallback.lng, { pan: true, notify: false });
                }
            }
        }
    });

    postMapPicker = initPostLocationPicker({
        onCoordsChanged: ({ lat, lng }) => {
            resolvedPostCoords = { lat, lng };
        },
        onRequestGps: async () => {
            try {
                const loc = await detectLocationAndColonias({ forceFresh: true });
                if (loc) {
                    await postCpLookup.applyDetectedLocation(loc);
                    return loc;
                }
            } catch (err) {
                showToast(err.message || 'No se pudo obtener tu GPS.', 'error');
            }
            return null;
        }
    });

    function setAnimalMode(mode) {
        animalMode = mode === 'existing' ? 'existing' : 'new';
        const isExisting = animalMode === 'existing';

        btnAnimalModeNew?.classList.toggle('bg-brand-500', !isExisting);
        btnAnimalModeNew?.classList.toggle('text-white', !isExisting);
        btnAnimalModeNew?.classList.toggle('font-bold', !isExisting);
        btnAnimalModeNew?.classList.toggle('text-slate-600', isExisting);
        btnAnimalModeNew?.classList.toggle('dark:text-slate-300', isExisting);

        btnAnimalModeExisting?.classList.toggle('bg-brand-500', isExisting);
        btnAnimalModeExisting?.classList.toggle('text-white', isExisting);
        btnAnimalModeExisting?.classList.toggle('font-bold', isExisting);
        btnAnimalModeExisting?.classList.toggle('text-slate-600', !isExisting);
        btnAnimalModeExisting?.classList.toggle('dark:text-slate-300', !isExisting);

        existingAnimalWrapper?.classList.toggle('hidden', !isExisting);
        newAnimalBaseFields?.classList.toggle('hidden', isExisting);
        validateAdoptionHealthUI();
    }

    function updateExistingAnimalPreview() {
        if (!existingAnimalSelect || !existingAnimalPreview) return;
        const selectedId = existingAnimalSelect.value;
        const animal = existingAnimals.find((a) => a.id === selectedId);

        if (!animal) {
            existingAnimalPreview.classList.add('hidden');
            validateAdoptionHealthUI();
            return;
        }

        const imgEl = document.getElementById('existing-animal-img');
        const iconEl = document.getElementById('existing-animal-icon');
        const titleEl = document.getElementById('existing-animal-title');
        const metaEl = document.getElementById('existing-animal-meta');
        const healthEl = document.getElementById('existing-animal-health-badge');

        if (animal.fotoGeneral && imgEl && iconEl) {
            imgEl.src = animal.fotoGeneral;
            imgEl.classList.remove('hidden');
            iconEl.classList.add('hidden');
        } else if (imgEl && iconEl) {
            imgEl.classList.add('hidden');
            iconEl.classList.remove('hidden');
        }

        const carac = animal.caracteristicas || {};
        if (titleEl) {
            titleEl.textContent = `${animal.tipoAnimal || 'Animal'} · ${carac.color || 'Sin color'} (${carac.tamano || 'Mediano'})`;
        }
        if (metaEl) {
            metaEl.textContent = `Raza: ${carac.raza || 'Mestizo'} · ${animal.bitacoraCount || 0} registro(s) en bitácora`;
        }

        const saludKey = animal.estadoSalud || 'sano';
        const saludInfo = HEALTH_LABELS[saludKey] || HEALTH_LABELS.sano;
        if (healthEl) {
            healthEl.textContent = `Salud actual: ${saludInfo.text}`;
            healthEl.className = `text-[11px] font-bold ${saludInfo.cls}`;
        }

        if (bitacoraSaludSelect) {
            bitacoraSaludSelect.value = saludKey;
        }

        existingAnimalPreview.classList.remove('hidden');
        validateAdoptionHealthUI();
    }

    // =========================================================================
    // 6A. ETIQUETADO DE VETERINARIAS ESTILO FACEBOOK CON "@" EN DESCRIPCIÓN
    // =========================================================================
    const postDescTextarea = document.getElementById('post-descripcion');
    const vetMentionDropdown = document.getElementById('vet-mention-dropdown');
    const vetMentionList = document.getElementById('vet-mention-list');
    const postVetMentionsChips = document.getElementById('post-vet-mentions-chips');

    let activeMentionMatch = null; // { startIndex, endIndex, query }
    let activeMentionResults = [];
    let activeMentionHighlightIdx = 0;

    function closeVetMentionDropdown() {
        vetMentionDropdown?.classList.add('hidden');
        activeMentionMatch = null;
        activeMentionResults = [];
        activeMentionHighlightIdx = 0;
    }

    function renderTaggedVetChips() {
        if (!postVetMentionsChips) return;
        const items = Array.from(taggedVets.values());
        if (items.length === 0) {
            postVetMentionsChips.classList.add('hidden');
            postVetMentionsChips.innerHTML = '';
            return;
        }
        postVetMentionsChips.classList.remove('hidden');
        postVetMentionsChips.innerHTML = items
            .map(
                (v) => `
                  <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-brand-100 dark:bg-brand-500/20 text-brand-700 dark:text-brand-300 text-[11px] font-bold">
                    <i class="fas fa-stethoscope text-[10px]"></i>
                    <span>@${escapeHtml(v.nombre)}</span>
                    <button type="button" data-remove-vet-tag="${escapeHtml(v.uid)}" aria-label="Quitar etiqueta ${escapeHtml(v.nombre)}" class="hover:text-red-500 ml-0.5">
                      <i class="fas fa-times text-[10px]"></i>
                    </button>
                  </span>
                `
            )
            .join('');
    }

    function syncTaggedVetsWithTextarea() {
        if (!postDescTextarea) return;
        const text = postDescTextarea.value || '';
        let changed = false;
        for (const [uid, vet] of taggedVets.entries()) {
            if (!text.includes(`@${vet.nombre}`)) {
                taggedVets.delete(uid);
                changed = true;
            }
        }
        if (changed) renderTaggedVetChips();
    }

    function selectVetMention(vet) {
        if (!postDescTextarea || !activeMentionMatch || !vet) return;
        const text = postDescTextarea.value || '';
        const before = text.slice(0, activeMentionMatch.startIndex);
        const after = text.slice(activeMentionMatch.endIndex);
        const insertion = `@${vet.nombre} `;
        postDescTextarea.value = `${before}${insertion}${after}`;

        const nextCursorPos = before.length + insertion.length;
        postDescTextarea.focus();
        postDescTextarea.setSelectionRange(nextCursorPos, nextCursorPos);

        taggedVets.set(vet.uid, { uid: vet.uid, nombre: vet.nombre });
        renderTaggedVetChips();
        closeVetMentionDropdown();
    }

    function renderVetMentionDropdown() {
        if (!vetMentionDropdown || !vetMentionList || !activeMentionMatch) return;
        const q = normalizeSearch(activeMentionMatch.query);
        activeMentionResults = vetDirectory
            .filter((v) => {
                if (!q) return true;
                return normalizeSearch(`${v.nombre} ${v.colonia}`).includes(q);
            })
            .slice(0, 8);

        if (activeMentionHighlightIdx >= activeMentionResults.length) {
            activeMentionHighlightIdx = 0;
        }

        if (activeMentionResults.length === 0) {
            vetMentionList.innerHTML = `
              <li class="px-3.5 py-3 text-xs text-slate-400 text-center">
                ${vetDirectory.length === 0
                    ? 'Aún no hay veterinarias registradas en G.A.R.R.A.'
                    : `No se encontró ninguna veterinaria para "@${escapeHtml(activeMentionMatch.query)}".`}
              </li>
            `;
            vetMentionDropdown.classList.remove('hidden');
            return;
        }

        vetMentionList.innerHTML = activeMentionResults
            .map((vet, idx) => {
                const isActive = idx === activeMentionHighlightIdx;
                const avatarHtml = vet.foto
                    ? `<img src="${escapeHtml(vet.foto)}" alt="${escapeHtml(vet.nombre)}" class="w-8 h-8 rounded-full object-cover shrink-0 border border-slate-200 dark:border-slate-700">`
                    : `<div class="w-8 h-8 rounded-full bg-brand-100 dark:bg-brand-500/20 text-brand-600 dark:text-brand-400 flex items-center justify-center shrink-0"><i class="fas fa-stethoscope text-xs"></i></div>`;
                const subtitle = [
                    vet.colonia ? `Col. ${vet.colonia}` : '',
                    vet.horarioAtencion || '',
                    vet.urgencias24h ? '24h' : ''
                ].filter(Boolean).join(' · ');

                return `
                  <li>
                    <button type="button" data-vet-option-idx="${idx}" class="w-full text-left px-3.5 py-2.5 flex items-center gap-2.5 transition ${
                        isActive
                            ? 'bg-brand-50 dark:bg-brand-500/20'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/80'
                    }">
                      ${avatarHtml}
                      <div class="min-w-0 flex-1">
                        <p class="text-xs font-bold text-slate-800 dark:text-slate-100 truncate">${escapeHtml(vet.nombre)}</p>
                        <p class="text-[10px] text-slate-500 dark:text-slate-400 truncate">${escapeHtml(subtitle || 'Veterinaria aliada de G.A.R.R.A')}</p>
                      </div>
                      <span class="px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold shrink-0">Veterinaria</span>
                    </button>
                  </li>
                `;
            })
            .join('');

        vetMentionDropdown.classList.remove('hidden');
    }

    function updateVetMentionFromCaret() {
        if (!postDescTextarea) return;
        syncTaggedVetsWithTextarea();
        const cursorPos = postDescTextarea.selectionStart ?? 0;
        const textBeforeCaret = (postDescTextarea.value || '').slice(0, cursorPos);
        // Detecta "@" al inicio o precedido por espacio/salto de línea
        const match = textBeforeCaret.match(/(?:^|\s)@([^\n@]{0,35})$/);
        if (!match) {
            closeVetMentionDropdown();
            return;
        }
        const query = match[1] || '';
        const atPos = cursorPos - query.length - 1;
        activeMentionMatch = {
            startIndex: atPos,
            endIndex: cursorPos,
            query
        };
        activeMentionHighlightIdx = 0;
        renderVetMentionDropdown();
    }

    postDescTextarea?.addEventListener('input', updateVetMentionFromCaret);
    postDescTextarea?.addEventListener('click', updateVetMentionFromCaret);
    postDescTextarea?.addEventListener('keydown', (e) => {
        if (!vetMentionDropdown || vetMentionDropdown.classList.contains('hidden')) return;
        if (activeMentionResults.length === 0) {
            if (e.key === 'Escape') closeVetMentionDropdown();
            return;
        }
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            activeMentionHighlightIdx = (activeMentionHighlightIdx + 1) % activeMentionResults.length;
            renderVetMentionDropdown();
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            activeMentionHighlightIdx = (activeMentionHighlightIdx - 1 + activeMentionResults.length) % activeMentionResults.length;
            renderVetMentionDropdown();
        } else if (e.key === 'Enter' || e.key === 'Tab') {
            e.preventDefault();
            selectVetMention(activeMentionResults[activeMentionHighlightIdx]);
        } else if (e.key === 'Escape') {
            e.preventDefault();
            closeVetMentionDropdown();
        }
    });

    vetMentionList?.addEventListener('mousedown', (e) => {
        const btn = e.target.closest('button[data-vet-option-idx]');
        if (!btn) return;
        e.preventDefault(); // Mantener el foco en el textarea
        const idx = Number(btn.dataset.vetOptionIdx);
        if (!Number.isNaN(idx) && activeMentionResults[idx]) {
            selectVetMention(activeMentionResults[idx]);
        }
    });

    postVetMentionsChips?.addEventListener('click', (e) => {
        const removeBtn = e.target.closest('button[data-remove-vet-tag]');
        if (!removeBtn) return;
        const vetUid = removeBtn.dataset.removeVetTag;
        const vet = taggedVets.get(vetUid);
        if (vet && postDescTextarea) {
            postDescTextarea.value = postDescTextarea.value
                .split(`@${vet.nombre}`)
                .join('')
                .replace(/\s{2,}/g, ' ')
                .trimStart();
        }
        taggedVets.delete(vetUid);
        renderTaggedVetChips();
    });

    document.addEventListener('click', (e) => {
        if (!e.target.closest('#vet-mention-dropdown') && e.target !== postDescTextarea) {
            closeVetMentionDropdown();
        }
    });

    async function loadExistingAnimalsFromDb() {
        if (!existingAnimalSelect) return;
        try {
            const [animalsSnap, bitacoraSnap] = await Promise.all([
                get(ref(db, 'Animales')),
                get(ref(db, 'Bitacora_Animal'))
            ]);

            const bitacoraRaw = bitacoraSnap.exists() ? bitacoraSnap.val() : {};
            const animalsRaw = animalsSnap.exists() ? animalsSnap.val() : {};

            // Solo listar bitácoras que el usuario actual tiene permiso de actualizar:
            // Autor, Refugio o la única Veterinaria asignada al caso
            existingAnimals = Object.entries(animalsRaw)
                .map(([id, item]) => ({
                    id,
                    ...(item || {}),
                    bitacoraCount: bitacoraRaw?.[id] ? Object.keys(bitacoraRaw[id]).length : 0
                }))
                .filter((animal) => canUserUpdateAnimal(animal))
                .sort((a, b) => (b.actualizadoEn || b.creadoEn || 0) - (a.actualizadoEn || a.creadoEn || 0));

            if (existingAnimalsCountEl) {
                existingAnimalsCountEl.textContent = String(existingAnimals.length);
            }

            if (existingAnimals.length === 0) {
                const emptyMsg = isLoggedVet()
                    ? 'Toma un caso desde el Historial para poder actualizar su bitácora'
                    : 'No tienes bitácoras autorizadas para actualizar';
                existingAnimalSelect.innerHTML = `<option value="">${emptyMsg}</option>`;
            } else {
                existingAnimalSelect.innerHTML = '<option value="">Selecciona una bitácora autorizada...</option>';
                existingAnimals.forEach((animal) => {
                    const carac = animal.caracteristicas || {};
                    const salud = animal.estadoSalud || 'sano';
                    const vetTag = animal.veterinariaAsignadaUid === loggedUid ? ' · Tu caso vet' : '';
                    const opt = document.createElement('option');
                    opt.value = animal.id;
                    opt.textContent = `${animal.tipoAnimal || 'Animal'} · ${carac.color || 'Sin color'} · ${carac.raza || 'Mestizo'} [${salud}] (${animal.bitacoraCount} reg.${vetTag})`;
                    existingAnimalSelect.appendChild(opt);
                });
            }
            existingAnimalPreview?.classList.add('hidden');
        } catch (err) {
            console.error('Error cargando bitácoras existentes:', err);
        }
    }

    function isAdoptionBlockedByHealth() {
        const tipo = postTipoSelect?.value;
        const includeAnimal = Boolean(postIncludeAnimalChk?.checked);
        if (tipo !== 'adopcion' || !includeAnimal) return false;

        const salud = bitacoraSaludSelect?.value || 'sano';
        if (salud !== 'sano') return true;
        if (pendingInjuryPhotos.length > 0) return true;
        return false;
    }

    function validateAdoptionHealthUI() {
        const blocked = isAdoptionBlockedByHealth();
        adoptionHealthWarning?.classList.toggle('hidden', !blocked);
    }

    function showPublishMenu() {
        publishStepMenu?.classList.remove('hidden');
        createPostForm?.classList.add('hidden');
        if (publishModalTitle) publishModalTitle.textContent = '¿Qué deseas publicar?';
        if (publishModalSubtitle) {
            publishModalSubtitle.textContent = 'Elige el tipo de noticia o apoyo que quieres compartir con tu colonia.';
        }
    }

    function syncPostTypeUI(tipo) {
        if (postAnonimaWrapper) {
            postAnonimaWrapper.classList.toggle('hidden', tipo !== 'denuncia');
            if (tipo !== 'denuncia') {
                const chk = document.getElementById('post-anonima');
                if (chk) chk.checked = false;
            }
        }
        const shouldIncludeAnimal = tipo !== 'general';
        if (postIncludeAnimalChk) {
            postIncludeAnimalChk.checked = shouldIncludeAnimal;
            postAnimalFields?.classList.toggle('hidden', !shouldIncludeAnimal);
        }
        if (bitacoraSaludSelect) {
            bitacoraSaludSelect.value = tipo === 'adopcion' ? 'sano' : (tipo === 'emergencia' ? 'herido' : 'sano');
        }
        validateAdoptionHealthUI();
    }

    async function openPublishFormForType(tipo, options = {}) {
        const preselectAnimalId = options?.preselectAnimalId || null;

        createPostForm?.reset();
        pendingGeneralPhoto = null;
        pendingInjuryPhotos = [];
        resolvedPostCoords = { lat: null, lng: null };
        taggedVets.clear();
        renderTaggedVetChips();
        closeVetMentionDropdown();
        loadVeterinariasDirectory();
        if (fotoGeneralInfo) fotoGeneralInfo.textContent = 'Se comprime automáticamente a WebP.';
        if (fotosHeridasInfo) fotosHeridasInfo.textContent = 'Hasta 4 fotos (se marcarán como contenido sensible).';
        animalDuenoWrapper?.classList.add('hidden');
        setAnimalMode('new');

        if (postTipoSelect) postTipoSelect.value = tipo;
        syncPostTypeUI(tipo);

        if (preselectAnimalId && postIncludeAnimalChk) {
            postIncludeAnimalChk.checked = true;
            postAnimalFields?.classList.remove('hidden');
        }

        const fechaInput = document.getElementById('bitacora-fecha');
        if (fechaInput) {
            const now = new Date();
            now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
            fechaInput.value = now.toISOString().slice(0, 16);
        }

        const postCpInput = document.getElementById('post-cp');
        const initialProfileCp = loggedUserData?.Codigo_Postal || '';
        postMapPicker?.reset();
        const initialMapCoords = Number.isFinite(userCoords.lat) && Number.isFinite(userCoords.lng)
            ? userCoords
            : null;
        if (initialMapCoords) {
            resolvedPostCoords = { ...initialMapCoords };
        }
        if (initialProfileCp && postCpInput) {
            postCpInput.value = initialProfileCp;
            postCpLookup.loadForCP(initialProfileCp, loggedUserData.Colonia || '');
        }
        // Actualizar automáticamente con GPS fresco si el usuario concedió permiso
        getFreshOrCachedLocation({ maxAgeMs: 90000, silentIfNotGranted: true }).then((freshLoc) => {
            if (!freshLoc) return;
            if (Number.isFinite(freshLoc.lat) && Number.isFinite(freshLoc.lng)) {
                resolvedPostCoords = { lat: freshLoc.lat, lng: freshLoc.lng };
                postMapPicker?.setPosition(freshLoc.lat, freshLoc.lng, { pan: true, notify: false });
            }
            if (freshLoc.cp && postCpInput && (!postCpInput.value || postCpInput.value === initialProfileCp)) {
                postCpLookup.applyDetectedLocation(freshLoc);
            }
        });

        const typeTitles = {
            emergencia: 'Nueva Emergencia / Extraviada',
            adopcion: 'Publicar en Adopción',
            denuncia: 'Registrar Denuncia',
            general: 'Nueva Noticia General'
        };
        if (publishModalTitle) {
            publishModalTitle.textContent = preselectAnimalId
                ? 'Actualizar Bitácora del Animal'
                : (typeTitles[tipo] || 'Nueva Publicación');
        }
        if (publishModalSubtitle) {
            publishModalSubtitle.textContent = 'Puedes crear una ficha nueva o actualizar la bitácora de un animal ya registrado.';
        }

        publishStepMenu?.classList.add('hidden');
        createPostForm?.classList.remove('hidden');
        postMapPicker?.open(initialMapCoords);
        document.getElementById('post-titulo')?.focus();

        await loadExistingAnimalsFromDb();
        if (preselectAnimalId && existingAnimalSelect) {
            setAnimalMode('existing');
            existingAnimalSelect.value = preselectAnimalId;
            updateExistingAnimalPreview();
        }
    }

    function openPublishModal() {
        if (!publishModal) return;
        showPublishMenu();
        publishModal.classList.remove('hidden');
        publishModal.classList.add('flex');
        document.body.classList.add('overflow-hidden');
    }

    function closePublishModal() {
        if (!publishModal) return;
        publishModal.classList.add('hidden');
        publishModal.classList.remove('flex');
        document.body.classList.remove('overflow-hidden');
    }

    document.getElementById('btn-open-publish')?.addEventListener('click', () => {
        requireAuth(
            () => openPublishModal(),
            'Inicia sesión para publicar una noticia, adopción u ofrecerte como hogar temporal.'
        );
    });

    document.getElementById('btn-close-publish-modal')?.addEventListener('click', closePublishModal);
    document.getElementById('btn-publish-cancel')?.addEventListener('click', closePublishModal);
    document.getElementById('btn-publish-back')?.addEventListener('click', showPublishMenu);
    publishModal?.addEventListener('click', (e) => {
        if (e.target === publishModal) closePublishModal();
    });

    document.querySelectorAll('.publish-type-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
            openPublishFormForType(btn.dataset.publishType || 'general');
        });
    });

    btnAnimalModeNew?.addEventListener('click', () => setAnimalMode('new'));
    btnAnimalModeExisting?.addEventListener('click', () => setAnimalMode('existing'));
    existingAnimalSelect?.addEventListener('change', updateExistingAnimalPreview);
    postTipoSelect?.addEventListener('change', (e) => syncPostTypeUI(e.target.value));
    bitacoraSaludSelect?.addEventListener('change', validateAdoptionHealthUI);

    postIncludeAnimalChk?.addEventListener('change', (e) => {
        postAnimalFields?.classList.toggle('hidden', !e.target.checked);
        validateAdoptionHealthUI();
    });

    animalTieneDuenoChk?.addEventListener('change', (e) => {
        animalDuenoWrapper?.classList.toggle('hidden', !e.target.checked);
    });

    fotoGeneralInput?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) {
            pendingGeneralPhoto = null;
            if (fotoGeneralInfo) fotoGeneralInfo.textContent = 'Se comprime automáticamente a WebP.';
            return;
        }
        try {
            if (fotoGeneralInfo) fotoGeneralInfo.textContent = 'Comprimiendo a WebP...';
            pendingGeneralPhoto = await compressPhotoToWebP(file);
            if (fotoGeneralInfo) fotoGeneralInfo.textContent = `Foto lista en WebP (${pendingGeneralPhoto.sizeKB} KB).`;
        } catch (err) {
            pendingGeneralPhoto = null;
            fotoGeneralInput.value = '';
            if (fotoGeneralInfo) fotoGeneralInfo.textContent = 'Error al comprimir imagen.';
            showToast(err.message || 'No se pudo comprimir la foto general.', 'error');
        }
    });

    fotosHeridasInput?.addEventListener('change', async (e) => {
        const files = Array.from(e.target.files || []).slice(0, 4);
        if (files.length === 0) {
            pendingInjuryPhotos = [];
            if (fotosHeridasInfo) fotosHeridasInfo.textContent = 'Hasta 4 fotos (se marcarán como contenido sensible).';
            validateAdoptionHealthUI();
            return;
        }
        try {
            if (fotosHeridasInfo) fotosHeridasInfo.textContent = `Comprimiendo ${files.length} foto(s) a WebP...`;
            pendingInjuryPhotos = await Promise.all(files.map((f) => compressPhotoToWebP(f)));
            const totalKB = pendingInjuryPhotos.reduce((acc, item) => acc + Number(item.sizeKB), 0).toFixed(1);
            if (fotosHeridasInfo) {
                fotosHeridasInfo.textContent = `${pendingInjuryPhotos.length} foto(s) lista(s) en WebP (${totalKB} KB total).`;
            }
            validateAdoptionHealthUI();
        } catch (err) {
            pendingInjuryPhotos = [];
            fotosHeridasInput.value = '';
            showToast(err.message || 'No se pudieron comprimir las fotos de heridas.', 'error');
        }
    });

    // Guardado en Firebase Realtime Database: Animales (nuevo o existente) + Bitacora_Animal + Publicaciones
    createPostForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!auth.currentUser) {
            closePublishModal();
            requireAuth(() => openPublishModal(), 'Inicia sesión para publicar.');
            return;
        }

        const titulo = document.getElementById('post-titulo').value.trim();
        const descripcion = document.getElementById('post-descripcion').value.trim();
        const tipo = postTipoSelect.value;
        const anonima = tipo === 'denuncia' && Boolean(document.getElementById('post-anonima')?.checked);
        const codigoPostal = document.getElementById('post-cp').value.trim();
        const colonia = postCpLookup.getColoniaValue();
        const calle = document.getElementById('post-calle').value.trim();
        const ciudad = document.getElementById('post-ciudad').value.trim();
        const estado = document.getElementById('post-estado').value.trim();
        const includeAnimal = Boolean(postIncludeAnimalChk?.checked);
        const saludActual = bitacoraSaludSelect?.value || 'sano';

        if (!titulo || !descripcion || !/^\d{5}$/.test(codigoPostal) || !colonia || !calle || !ciudad || !estado) {
            showToast('Completa título, descripción y ubicación (C.P. de 5 dígitos y colonia).', 'error');
            return;
        }

        if (isAdoptionBlockedByHealth()) {
            validateAdoptionHealthUI();
            showToast('No puedes dar en adopción un animal enfermo, herido o en tratamiento.', 'error');
            return;
        }

        const condiciones = document.getElementById('bitacora-condiciones')?.value.trim() || '';
        const fechaAvistamiento = document.getElementById('bitacora-fecha')?.value || '';
        const lugarReferencia = document.getElementById('bitacora-lugar')?.value.trim() || '';
        const colorAnimal = document.getElementById('animal-color')?.value.trim() || '';
        const selectedExistingId = existingAnimalSelect?.value || '';

        if (includeAnimal) {
            if (animalMode === 'existing' && !selectedExistingId) {
                showToast('Selecciona la bitácora del animal existente que deseas actualizar.', 'error');
                return;
            }
            if (animalMode === 'new' && !colorAnimal) {
                showToast('Indica el color del animal para crear su ficha.', 'error');
                return;
            }
            if (!condiciones || !fechaAvistamiento || !lugarReferencia) {
                showToast('Completa condiciones, fecha y lugar de referencia en la Bitácora del Animal.', 'error');
                return;
            }
        }

        const submitBtn = document.getElementById('btn-publish-submit');
        if (submitBtn) submitBtn.disabled = true;

        try {
            const uid = auth.currentUser.uid;
            const nowTs = Date.now();
            const pubRef = push(ref(db, 'Publicaciones'));
            const pubId = pubRef.key;

            let animalId = null;
            let mainImageUrl = '';

            const autorNombre = loggedUserData
                ? `${loggedUserData.Nombres || ''} ${loggedUserData.Apellidos || ''}`.trim()
                : (auth.currentUser.email || 'Vecino');

            if (includeAnimal) {
                const isExisting = animalMode === 'existing';
                const animalRef = isExisting
                    ? ref(db, `Animales/${selectedExistingId}`)
                    : push(ref(db, 'Animales'));
                animalId = isExisting ? selectedExistingId : animalRef.key;

                // Verificación de permisos en tiempo real antes de modificar una bitácora existente
                if (isExisting) {
                    const liveAnimalSnap = await get(animalRef);
                    if (!liveAnimalSnap.exists()) {
                        showToast('La bitácora seleccionada ya no existe.', 'error');
                        return;
                    }
                    const liveAnimal = liveAnimalSnap.val() || {};
                    if (!canUserUpdateAnimal(liveAnimal)) {
                        const msg = isLoggedVet()
                            ? (liveAnimal.veterinariaAsignadaUid
                                ? `Solo la veterinaria asignada (${liveAnimal.veterinariaAsignadaNombre || 'otra clínica'}) puede actualizar este caso.`
                                : 'Primero debes «Tomar caso veterinario» desde el historial para actualizar esta bitácora.')
                            : 'Solo el autor del caso, refugios y la veterinaria asignada pueden actualizar esta bitácora.';
                        showToast(msg, 'error');
                        return;
                    }
                }

                const bitacoraRef = push(ref(db, `Bitacora_Animal/${animalId}`));
                const regId = bitacoraRef.key;

                if (pendingGeneralPhoto) {
                    const uploadedGeneral = await uploadCompressedImage(
                        `bitacora/${animalId}/${regId}/general`,
                        pendingGeneralPhoto
                    );
                    mainImageUrl = uploadedGeneral.url;
                } else if (isExisting) {
                    const existingObj = existingAnimals.find((a) => a.id === animalId);
                    mainImageUrl = existingObj?.fotoGeneral || '';
                }

                const fotosHeridasUrls = [];
                for (let i = 0; i < pendingInjuryPhotos.length; i += 1) {
                    const up = await uploadCompressedImage(
                        `bitacora/${animalId}/${regId}/herida_${i + 1}`,
                        pendingInjuryPhotos[i]
                    );
                    fotosHeridasUrls.push(up.url);
                }

                const tieneDueno = Boolean(animalTieneDuenoChk?.checked);
                const duenoNombres = tieneDueno
                    ? (document.getElementById('animal-dueno-nombres')?.value.trim() || '')
                    : '';

                const estadoActual = getEstadoAnimalFromTipo(tipo, saludActual);

                if (isExisting) {
                    const updateData = {
                        estadoActual,
                        estadoSalud: saludActual,
                        actualizadoEn: nowTs
                    };
                    if (isLoggedVet()) {
                        updateData[`veterinariasQueAyudaron/${uid}`] = true;
                    }
                    if (pendingGeneralPhoto && mainImageUrl) {
                        updateData.fotoGeneral = mainImageUrl;
                    }
                    if (tieneDueno && duenoNombres) {
                        updateData.dueno = { tieneDueno: true, nombres: duenoNombres };
                    }
                    await update(animalRef, updateData);
                } else {
                    const createdByVet = isLoggedVet();
                    const vetCanAutoAssign = createdByVet && saludActual !== 'sano';
                    await set(animalRef, {
                        creadoPorUid: uid,
                        custodiaUid: tipo === 'adopcion' ? uid : null,
                        veterinariaAsignadaUid: vetCanAutoAssign ? uid : null,
                        veterinariaAsignadaNombre: vetCanAutoAssign ? getLoggedVetDisplayName() : null,
                        veterinariaAsignadaEn: vetCanAutoAssign ? nowTs : null,
                        veterinariasQueAyudaron: createdByVet ? { [uid]: true } : null,
                        tipoAnimal: document.getElementById('animal-tipo')?.value || 'Perro',
                        caracteristicas: {
                            color: colorAnimal,
                            tamano: document.getElementById('animal-tamano')?.value || 'Mediano',
                            altura: document.getElementById('animal-altura')?.value.trim() || '',
                            raza: document.getElementById('animal-raza')?.value.trim() || 'Mestizo',
                            senasParticulares: document.getElementById('animal-senas')?.value.trim() || ''
                        },
                        fotoGeneral: mainImageUrl,
                        estadoActual,
                        estadoSalud: saludActual,
                        dueno: {
                            tieneDueno,
                            nombres: duenoNombres
                        },
                        creadoEn: nowTs,
                        actualizadoEn: nowTs
                    });
                }

                // Agregar nueva entrada inmutable en Bitacora_Animal/{animalId}/{regId}
                await set(bitacoraRef, {
                    reportadoPorUid: uid,
                    reportadoPorNombre: anonima ? 'Vecino anónimo' : (isLoggedVet() ? getLoggedVetDisplayName() : (autorNombre || 'Vecino')),
                    reportadoPorRol: anonima ? 'Persona Normal' : (loggedUserData?.Rol || 'Persona Normal'),
                    publicacionId: pubId,
                    estadoSalud: saludActual,
                    condiciones,
                    fechaAvistamiento,
                    lugarReferencia,
                    fotoGeneral: mainImageUrl,
                    fotosHeridas: fotosHeridasUrls,
                    contenidoSensible: fotosHeridasUrls.length > 0,
                    creadoEn: nowTs
                });

                // El autor queda siguiendo automáticamente el caso para recibir futuras actualizaciones
                await Promise.all([
                    set(ref(db, `Seguidores_Animal/${animalId}/${uid}`), true),
                    set(ref(db, `Usuarios/${uid}/siguiendoAnimales/${animalId}`), true)
                ]);

                // Notificar automáticamente a todos los seguidores del animal (excepto quien acaba de publicar)
                try {
                    const followersSnap = await get(ref(db, `Seguidores_Animal/${animalId}`));
                    if (followersSnap.exists()) {
                        const followers = followersSnap.val() || {};
                        const saludLabel = (HEALTH_LABELS[saludActual] || HEALTH_LABELS.sano).text;
                        const remitenteLabel = anonima ? 'Un vecino' : (autorNombre || 'Un vecino');

                        await Promise.all(
                            Object.entries(followers)
                                .filter(([fUid, active]) => Boolean(active) && fUid !== uid)
                                .map(([fUid]) =>
                                    set(push(ref(db, `Notificaciones/${fUid}`)), {
                                        tipo: 'actualizacion_bitacora',
                                        titulo: 'Actualización en un caso que sigues 🐾',
                                        mensaje: `${remitenteLabel} actualizó la bitácora (${saludLabel}): "${titulo}".`,
                                        animalId,
                                        publicacionId: pubId,
                                        remitenteUid: uid,
                                        leida: false,
                                        creadoEn: nowTs
                                    })
                                )
                        );
                    }
                } catch (notifErr) {
                    console.warn('No se pudieron enviar algunas notificaciones a seguidores:', notifErr);
                }
            }

            const priorityInfo = getPriorityInfo(tipo);
            syncTaggedVetsWithTextarea();
            const veterinariasEtiquetadas = Array.from(taggedVets.values()).filter((v) =>
                descripcion.includes(`@${v.nombre}`)
            );

            // Si no hay coordenadas GPS, resolver coordenadas aproximadas del C.P./colonia para el filtro de cercanía
            if (!Number.isFinite(resolvedPostCoords.lat) || !Number.isFinite(resolvedPostCoords.lng)) {
                const fallbackCoords = await resolveCoordsForPlace({
                    cp: codigoPostal,
                    colonia,
                    ciudad,
                    estado
                });
                if (fallbackCoords) {
                    resolvedPostCoords = fallbackCoords;
                }
            }

            await set(pubRef, {
                autorUid: uid,
                autorNombre: autorNombre || 'Vecino',
                autorRol: loggedUserData?.Rol || 'Persona Normal',
                anonima,
                titulo,
                descripcion,
                tipo,
                prioridad: priorityInfo.prioridad,
                estatus: 'activa',
                resuelto: false,
                ubicacion: {
                    calle,
                    colonia,
                    ciudad,
                    estado,
                    codigoPostal,
                    lat: resolvedPostCoords.lat,
                    lng: resolvedPostCoords.lng
                },
                animalId,
                veterinariasEtiquetadas,
                imagen: mainImageUrl,
                creadoEn: nowTs,
                actualizadoEn: nowTs
            });

            // Notificar automáticamente a las veterinarias etiquetadas con @
            if (veterinariasEtiquetadas.length > 0) {
                const remitenteLabel = anonima ? 'Un vecino' : (autorNombre || 'Un vecino');
                try {
                    await Promise.all(
                        veterinariasEtiquetadas
                            .filter((v) => v.uid && v.uid !== uid)
                            .map((v) =>
                                set(push(ref(db, `Notificaciones/${v.uid}`)), {
                                    tipo: 'mencion_veterinaria',
                                    titulo: 'Te etiquetaron en una publicación 🩺',
                                    mensaje: `${remitenteLabel} te etiquetó en "${titulo}"${colonia ? ` (Col. ${colonia})` : ''}.${animalId ? ' Abre el historial para tomar el caso.' : ''}`,
                                    publicacionId: pubId,
                                    animalId: animalId || null,
                                    remitenteUid: uid,
                                    leida: false,
                                    creadoEn: nowTs
                                })
                            )
                    );
                } catch (mentionNotifErr) {
                    console.warn('No se pudieron enviar algunas notificaciones de mención:', mentionNotifErr);
                }
            }

            closePublishModal();
            createPostForm.reset();
            taggedVets.clear();
            renderTaggedVetChips();
            closeVetMentionDropdown();
            pendingGeneralPhoto = null;
            pendingInjuryPhotos = [];
            await Promise.all([loadCommunityFeedFromDb(), loadPublicAnimalHistoryFromDb()]);
            const taggedMsg = veterinariasEtiquetadas.length > 0
                ? ` Se notificó a ${veterinariasEtiquetadas.length} veterinaria(s) etiquetada(s).`
                : '';
            showToast(
                includeAnimal
                    ? `¡Publicación y bitácora guardadas!${taggedMsg}`
                    : `¡Publicación guardada en el feed comunitario!${taggedMsg}`,
                'success'
            );
        } catch (err) {
            console.error('Error guardando publicación en Firebase:', err);
            showToast('No se pudo guardar la publicación en Firebase.', 'error');
        } finally {
            if (submitBtn) submitBtn.disabled = false;
        }
    });

    // Sincronizar interruptor "Ofrecerse como Hogar Temporal" con Firebase
    const toggleFoster = document.getElementById('dash-toggle-foster');
    async function persistFosterStatus(disponible) {
        if (!auth.currentUser) return;
        try {
            await update(ref(db, `Usuarios/${auth.currentUser.uid}`), {
                Hogar_Temporal: disponible,
                Hogar_Transito: disponible
            });
            showToast(
                disponible
                    ? 'Ahora apareces disponible como Hogar Temporal.'
                    : 'Hogar Temporal desactivado.',
                'success'
            );
        } catch (err) {
            console.error("Error al actualizar Hogar Temporal:", err);
            showToast('No se pudo actualizar tu estado de Hogar Temporal.', 'error');
        }
    }

    toggleFoster?.addEventListener('change', (e) => {
        const desiredState = e.target.checked;
        if (!auth.currentUser) {
            e.target.checked = !desiredState;
            closePublishModal();
            requireAuth(() => {
                toggleFoster.checked = desiredState;
                persistFosterStatus(desiredState);
            }, 'Inicia sesión para ofrecerte como Hogar Temporal.');
            return;
        }
        persistFosterStatus(desiredState);
    });

    // =========================================================================
    // 7. BOTÓN "MIS PUBLICACIONES" (NAVEGA AL APARTADO EN LA MISMA PESTAÑA)
    // =========================================================================
    document.getElementById('btn-my-posts')?.addEventListener('click', () => {
        requireAuth(() => {
            window.location.href = 'mis-publicaciones.html';
        }, 'Inicia sesión para ver y gestionar tus publicaciones activas.');
    });

    // =========================================================================
    // 8. MODAL DE ALTA PARA VETERINARIA O REFUGIO (CON HORARIO Y C.P./GPS)
    // =========================================================================
    const partnerModal = document.getElementById('partner-modal');
    const partnerStepType = document.getElementById('partner-step-type');
    const partnerForm = document.getElementById('form-partner-register');
    const partnerSelectedTypeInput = document.getElementById('partner-selected-type');
    const partnerTypeBadge = document.getElementById('partner-type-badge');
    const partnerModalTitle = document.getElementById('partner-modal-title');
    const partnerModalSubtitle = document.getElementById('partner-modal-subtitle');
    const partnerVetFields = document.getElementById('partner-vet-fields');
    const partnerRefugioFields = document.getElementById('partner-refugio-fields');

    const partnerCpLookup = bindPostalCodeLookup({
        cpInput: document.getElementById('partner-cp'),
        coloniaSelect: document.getElementById('partner-colonia-select'),
        coloniaSearchInput: document.getElementById('partner-colonia-search'),
        coloniaManualInput: document.getElementById('partner-colonia-manual'),
        statusEl: document.getElementById('partner-cp-status'),
        gpsButton: document.getElementById('btn-gps-partner')
    });

    let resolvedPartnerCoords = { lat: null, lng: null };
    let pendingPartnerClinicPhotos = [];
    const partnerClinicPhotosInput = document.getElementById('partner-clinic-photos');
    const partnerClinicPhotosInfo = document.getElementById('partner-clinic-photos-info');

    partnerClinicPhotosInput?.addEventListener('change', async (e) => {
        const files = Array.from(e.target.files || []).slice(0, 4);
        if (files.length === 0) {
            pendingPartnerClinicPhotos = [];
            if (partnerClinicPhotosInfo) partnerClinicPhotosInfo.textContent = 'Se comprimen automáticamente a WebP para mostrarlas en tu perfil público.';
            return;
        }
        try {
            if (partnerClinicPhotosInfo) partnerClinicPhotosInfo.textContent = `Comprimiendo ${files.length} foto(s) de la clínica a WebP...`;
            pendingPartnerClinicPhotos = await Promise.all(files.map((f) => compressPhotoToWebP(f)));
            const totalKB = pendingPartnerClinicPhotos.reduce((acc, item) => acc + Number(item.sizeKB), 0).toFixed(1);
            if (partnerClinicPhotosInfo) {
                partnerClinicPhotosInfo.textContent = `${pendingPartnerClinicPhotos.length} foto(s) de clínica lista(s) en WebP (${totalKB} KB total).`;
            }
        } catch (err) {
            pendingPartnerClinicPhotos = [];
            partnerClinicPhotosInput.value = '';
            showToast(err.message || 'No se pudieron comprimir las fotos de la clínica.', 'error');
        }
    });

    const partnerMapPicker = initPostLocationPicker({
        containerId: 'partner-picker-map',
        coordsLabelId: 'partner-map-coords-label',
        centerGpsBtnId: 'btn-partner-map-center-gps',
        onCoordsChanged: ({ lat, lng }) => {
            resolvedPartnerCoords = { lat, lng };
        },
        onRequestGps: async () => {
            try {
                const loc = await detectLocationAndColonias({ forceFresh: true });
                if (loc) {
                    await partnerCpLookup.applyDetectedLocation(loc);
                    return loc;
                }
            } catch (err) {
                showToast(err.message || 'No se pudo obtener tu GPS.', 'error');
            }
            return null;
        }
    });

    const PARTNER_LABELS = {
        veterinaria: {
            badge: 'Veterinaria',
            title: 'Dar de alta Veterinaria',
            subtitle: 'Completa los datos y horario de atención de tu clínica.'
        },
        refugio: {
            badge: 'Refugio / Albergue',
            title: 'Dar de alta Refugio',
            subtitle: 'Completa los datos, horario y requisitos de tu refugio.'
        }
    };

    function showPartnerTypeSelection() {
        partnerStepType?.classList.remove('hidden');
        partnerForm?.classList.add('hidden');
        if (partnerModalTitle) partnerModalTitle.textContent = '¿Qué deseas dar de alta?';
        if (partnerModalSubtitle) {
            partnerModalSubtitle.textContent = 'Selecciona el tipo de registro para capturar los datos correspondientes.';
        }
    }

    function openPartnerModal() {
        if (!partnerModal) return;
        showPartnerTypeSelection();
        partnerForm?.reset();
        partnerModal.classList.remove('hidden');
        partnerModal.classList.add('flex');
        document.body.classList.add('overflow-hidden');
    }

    function closePartnerModal() {
        if (!partnerModal) return;
        partnerModal.classList.add('hidden');
        partnerModal.classList.remove('flex');
        document.body.classList.remove('overflow-hidden');
    }

    document.getElementById('btn-register-partner')?.addEventListener('click', () => {
        requireAuth(
            () => openPartnerModal(),
            'Inicia sesión para dar de alta tu veterinaria o refugio.'
        );
    });

    document.getElementById('btn-close-partner-modal')?.addEventListener('click', closePartnerModal);
    partnerModal?.addEventListener('click', (e) => {
        if (e.target === partnerModal) closePartnerModal();
    });

    document.querySelectorAll('.partner-type-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
            const type = btn.dataset.partnerType;
            const info = PARTNER_LABELS[type];
            if (!info) return;

            if (partnerSelectedTypeInput) partnerSelectedTypeInput.value = type;
            if (partnerTypeBadge) partnerTypeBadge.textContent = info.badge;
            if (partnerModalTitle) partnerModalTitle.textContent = info.title;
            if (partnerModalSubtitle) partnerModalSubtitle.textContent = info.subtitle;

            partnerVetFields?.classList.toggle('hidden', type !== 'veterinaria');
            partnerRefugioFields?.classList.toggle('hidden', type !== 'refugio');

            const partnerCpInput = document.getElementById('partner-cp');
            const initialPartnerCp = loggedUserData?.Codigo_Postal || '';
            resolvedPartnerCoords = { lat: null, lng: null };
            partnerMapPicker?.reset();
            const initPartnerMapCoords = Number.isFinite(userCoords.lat) && Number.isFinite(userCoords.lng)
                ? userCoords
                : null;
            if (initPartnerMapCoords) {
                resolvedPartnerCoords = { ...initPartnerMapCoords };
            }
            if (initialPartnerCp && partnerCpInput && !partnerCpInput.value) {
                partnerCpInput.value = initialPartnerCp;
                partnerCpLookup.loadForCP(initialPartnerCp, loggedUserData.Colonia || '');
            }
            getFreshOrCachedLocation({ maxAgeMs: 90000, silentIfNotGranted: true }).then((freshLoc) => {
                if (!freshLoc) return;
                if (Number.isFinite(freshLoc.lat) && Number.isFinite(freshLoc.lng)) {
                    resolvedPartnerCoords = { lat: freshLoc.lat, lng: freshLoc.lng };
                    partnerMapPicker?.setPosition(freshLoc.lat, freshLoc.lng, { pan: true, notify: false });
                }
                if (freshLoc.cp && partnerCpInput && (!partnerCpInput.value || partnerCpInput.value === initialPartnerCp)) {
                    partnerCpLookup.applyDetectedLocation(freshLoc);
                }
            });

            partnerStepType?.classList.add('hidden');
            partnerForm?.classList.remove('hidden');
            partnerMapPicker?.open(initPartnerMapCoords);
            document.getElementById('partner-name')?.focus();
        });
    });

    document.getElementById('btn-partner-change-type')?.addEventListener('click', showPartnerTypeSelection);
    document.getElementById('btn-partner-back')?.addEventListener('click', showPartnerTypeSelection);

    partnerForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!auth.currentUser) {
            closePartnerModal();
            requireAuth(() => openPartnerModal(), 'Inicia sesión para dar de alta tu veterinaria o refugio.');
            return;
        }

        const type = partnerSelectedTypeInput?.value || 'veterinaria';
        const name = document.getElementById('partner-name')?.value.trim();
        const phone = document.getElementById('partner-phone')?.value.trim();
        const horario = document.getElementById('partner-horario')?.value.trim();
        const codigoPostal = document.getElementById('partner-cp')?.value.trim();
        const colonia = partnerCpLookup.getColoniaValue();
        const direccion = document.getElementById('partner-direccion')?.value.trim();

        if (!name || !phone || !horario || !/^\d{5}$/.test(codigoPostal) || !colonia || !direccion) {
            showToast('Completa nombre, teléfono, horario, C.P. (5 dígitos), colonia y dirección.', 'error');
            return;
        }

        const extraData = {};
        if (type === 'veterinaria') {
            const cedula = document.getElementById('partner-cedula')?.value.trim();
            if (!cedula) {
                showToast('Ingresa la cédula profesional de la veterinaria.', 'error');
                return;
            }
            extraData.cedulaProfesional = cedula;
            extraData.servicios = document.getElementById('partner-servicios')?.value.trim() || '';
            extraData.urgencias24h = Boolean(document.getElementById('partner-urgencias-24h')?.checked);
        } else {
            const especies = document.getElementById('partner-especies')?.value.trim();
            if (!especies) {
                showToast('Indica qué especies recibe el refugio.', 'error');
                return;
            }
            extraData.capacidad = parseInt(document.getElementById('partner-capacidad')?.value, 10) || null;
            extraData.especies = especies;
            extraData.requisitosAdopcion = document.getElementById('partner-requisitos')?.value.trim() || '';
            extraData.redes = document.getElementById('partner-redes')?.value.trim() || '';
        }

        const submitBtn = partnerForm.querySelector('button[type="submit"]');
        if (submitBtn) submitBtn.disabled = true;

        const roleName = type === 'refugio' ? 'Refugio' : 'Veterinaria';
        const uid = auth.currentUser.uid;

        try {
            const allyCoords = (Number.isFinite(resolvedPartnerCoords.lat) && Number.isFinite(resolvedPartnerCoords.lng))
                ? resolvedPartnerCoords
                : await resolveCoordsForPlace({ cp: codigoPostal, colonia });

            const fotosClinicaUrls = [];
            if (type === 'veterinaria' && pendingPartnerClinicPhotos.length > 0) {
                for (let i = 0; i < pendingPartnerClinicPhotos.length; i += 1) {
                    const up = await uploadCompressedImage(
                        `clinicas/${uid}/foto_${Date.now()}_${i + 1}`,
                        pendingPartnerClinicPhotos[i]
                    );
                    fotosClinicaUrls.push(up.url);
                }
            }

            // La solicitud queda pendiente hasta que un Administrador la apruebe en el Panel Admin
            await set(ref(db, `Aliados/${uid}`), {
                tipo: type,
                nombre: name,
                telefono: phone,
                horarioAtencion: horario,
                codigoPostal,
                colonia,
                direccion,
                lat: allyCoords?.lat ?? null,
                lng: allyCoords?.lng ?? null,
                fotosClinica: fotosClinicaUrls,
                autorUid: uid,
                correo: auth.currentUser.email || '',
                estatusSolicitud: 'pendiente',
                verificado: false,
                fechaRegistro: new Date().toISOString(),
                ...extraData
            });

            pendingPartnerClinicPhotos = [];
            if (partnerClinicPhotosInfo) {
                partnerClinicPhotosInfo.textContent = 'Se comprimen automáticamente a WebP para mostrarlas en tu perfil público.';
            }
            closePartnerModal();
            partnerForm.reset();
            showToast(
                `Solicitud de ${roleName} enviada para "${name}". Un administrador la revisará para aprobar tu cuenta.`,
                'success'
            );
        } catch (err) {
            console.error('Error al registrar aliado en Firebase:', err);
            showToast('No se pudo guardar el alta en la base de datos.', 'error');
        } finally {
            if (submitBtn) submitBtn.disabled = false;
        }
    });

    // Cerrar modales con Escape
    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        if (publishModal && !publishModal.classList.contains('hidden')) closePublishModal();
        if (partnerModal && !partnerModal.classList.contains('hidden')) closePartnerModal();
        if (historyModal && !historyModal.classList.contains('hidden')) closeAnimalHistoryModal();
        if (neighborModal && !neighborModal.classList.contains('hidden')) closeNeighborProfileModal();
        if (roleTourModal && !roleTourModal.classList.contains('hidden')) closeRoleTourModal(true);
        if (internalChat.isOpen()) internalChat.closeChatModal();
    });

    // =========================================================================
    // 9. ACCIONES PROTEGIDAS (POSTULACIÓN DE ADOPCIÓN + NOTIFICACIÓN REAL)
    // =========================================================================
    document.addEventListener('click', (e) => {
        const btn = e.target.closest('.btn-protected-action');
        if (!btn) return;
        const reason = btn.dataset.authReason || 'Inicia sesión para realizar esta acción.';
        const feedback = btn.dataset.actionFeedback || 'Acción disponible.';
        const pubId = btn.dataset.pubId || '';
        const pubTipo = btn.dataset.pubTipo || '';
        const autorUid = btn.dataset.autorUid || '';
        const pubTitulo = btn.dataset.pubTitulo || 'una publicación';
        const animalId = btn.dataset.animalId || '';

        requireAuth(async () => {
            // Si es una publicación real de Firebase con autorUid, enviar notificación real al autor
            if (pubId && autorUid && auth.currentUser) {
                if (autorUid === auth.currentUser.uid) {
                    showToast('Esta publicación pertenece a tu propia cuenta.', 'info');
                    return;
                }

                const remitenteUid = auth.currentUser.uid;
                const remitenteNombre = loggedUserData
                    ? `${loggedUserData.Nombres || ''} ${loggedUserData.Apellidos || ''}`.trim()
                    : (auth.currentUser.email || 'Un vecino');
                const remitenteColonia = loggedUserData?.Colonia || '';
                const nowTs = Date.now();

                btn.disabled = true;
                try {
                    if (pubTipo === 'adopcion') {
                        const postulacionRef = push(ref(db, `Postulaciones_Adopcion/${pubId}`));
                        await set(postulacionRef, {
                            postulanteUid: remitenteUid,
                            postulanteNombre: remitenteNombre || 'Vecino',
                            postulanteCorreo: auth.currentUser.email || '',
                            postulanteColonia: remitenteColonia,
                            animalId: animalId || null,
                            estado: 'pendiente',
                            creadoEn: nowTs
                        });

                        const notifRef = push(ref(db, `Notificaciones/${autorUid}`));
                        await set(notifRef, {
                            tipo: 'postulacion_adopcion',
                            titulo: 'Nueva postulación de adopción 🐾',
                            mensaje: `${remitenteNombre}${remitenteColonia ? ` (Col. ${remitenteColonia})` : ''} se postuló para adoptar "${pubTitulo}".`,
                            publicacionId: pubId,
                            animalId: animalId || null,
                            postulacionId: postulacionRef.key,
                            remitenteUid,
                            remitenteCorreo: auth.currentUser.email || '',
                            leida: false,
                            creadoEn: nowTs
                        });

                        btn.textContent = 'Postulación enviada ✔️';
                        showToast('¡Postulación enviada! Se notificó al responsable de la adopción.', 'success');
                    } else {
                        btn.disabled = false;
                        await internalChat.openChatWithUser(
                            autorUid,
                            `Hola, te escribo por tu publicación: "${pubTitulo}".`
                        );
                    }
                } catch (err) {
                    console.error('Error enviando notificación en Firebase:', err);
                    btn.disabled = false;
                    showToast('No se pudo enviar la notificación en Firebase.', 'error');
                }
                return;
            }

            // Tarjetas estáticas de ejemplo
            showToast(feedback, 'success');
        }, reason);
    });

    // Directorio de Emergencia - Servicios Locales (público)
    document.getElementById('btn-servicios-locales')?.addEventListener('click', () => {
        showToast('Consulta control animal local o llama al 911 en emergencias.', 'info');
    });
});
