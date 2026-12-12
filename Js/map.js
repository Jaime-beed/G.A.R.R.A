// Js/map.js — Mapa Interactivo comunitario + Mini-mapa de ubicación exacta al publicar (Leaflet + OpenStreetMap)
import { haversineMeters, formatDistanceLabel, resolveCoordsForPlace } from './cp-lookup.js';

const DEFAULT_CENTER = [20.398, -89.534]; // Yucatán (respaldo si aún no hay GPS ni C.P.)
// Esri World Street Map: CDN rápido, gratuito, sin API key y compatible con localhost / devtunnels
const STREET_TILES = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}';
const STREET_ATTR = 'Tiles &copy; Esri &mdash; Source: Esri, HERE, Garmin, OpenStreetMap contributors';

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

function isDarkModeActive() {
    return document.documentElement.classList.contains('dark');
}

function createPinIcon({ bgColor, iconClass, urgent = false }) {
    if (typeof window.L === 'undefined') return null;
    return window.L.divIcon({
        className: 'garra-pin-icon',
        html: `<div class="garra-pin-bubble ${urgent ? 'garra-pin-urgent' : ''}" style="background:${bgColor};"><i class="fas ${iconClass}"></i></div>`,
        iconSize: [34, 34],
        iconAnchor: [17, 17],
        popupAnchor: [0, -18]
    });
}

function createTileLayer() {
    return window.L.tileLayer(STREET_TILES, {
        maxZoom: 19,
        attribution: STREET_ATTR
    });
}

/**
 * Desplazamiento determinístico (~120–240 m) para Hogares Temporales por UID,
 * evitando mostrar su dirección exacta y evitando pines apilados en la misma colonia.
 */
function jitterCoordsForPrivacy(lat, lng, seedStr) {
    let hash = 0;
    const s = String(seedStr || 'garra');
    for (let i = 0; i < s.length; i += 1) {
        hash = ((hash << 5) - hash) + s.charCodeAt(i);
        hash |= 0;
    }
    const angle = ((Math.abs(hash) % 360) * Math.PI) / 180;
    const radiusDeg = 0.0011 + ((Math.abs(hash >> 4) % 10) * 0.00012); // ~120m - 240m
    return {
        lat: lat + Math.cos(angle) * radiusDeg,
        lng: lng + Math.sin(angle) * radiusDeg
    };
}

/**
 * Controlador principal del Mapa Interactivo comunitario (#garra-interactive-map).
 */
export function initCommunityMap({
    getLoggedUid,
    getPublications,
    getNeighbors,
    getUserCoords,
    getRadiusKm,
    getSelectedColonia,
    getSearchQuery,
    onOpenHistory,
    onOpenChat,
    onOpenNeighbor,
    onRequestGps
}) {
    const mapContainer = document.getElementById('garra-interactive-map');
    const pinsCounterEl = document.getElementById('map-pins-counter');
    const btnCenterMe = document.getElementById('btn-map-center-me');
    const layerBtns = document.querySelectorAll('.map-layer-btn');

    const activeLayers = {
        urgentes: true,
        adopciones: true,
        aliados: true,
        hogares: true
    };

    const layerBtnColors = {
        urgentes: 'bg-red-600',
        adopciones: 'bg-brand-500',
        aliados: 'bg-blue-600',
        hogares: 'bg-emerald-600'
    };

    let map = null;
    let tileLayer = null;
    let markersLayer = null;
    let userLayer = null;
    let hasCenteredOnce = false;
    let renderToken = 0;

    function syncTileTheme() {
        if (!map || typeof window.L === 'undefined') return;
        if (tileLayer) map.removeLayer(tileLayer);
        tileLayer = createTileLayer();
        tileLayer.addTo(map);
    }

    // Observar cambios de modo claro/oscuro en <html class="dark">
    const themeObserver = new MutationObserver(() => {
        if (map) syncTileTheme();
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

    function ensureInitialized() {
        if (map || !mapContainer || typeof window.L === 'undefined') return Boolean(map);

        const coords = getUserCoords?.();
        const initialCenter = (Number.isFinite(coords?.lat) && Number.isFinite(coords?.lng))
            ? [coords.lat, coords.lng]
            : DEFAULT_CENTER;

        map = window.L.map(mapContainer, {
            center: initialCenter,
            zoom: 14,
            zoomControl: true
        });

        syncTileTheme();
        userLayer = window.L.layerGroup().addTo(map);
        markersLayer = window.L.layerGroup().addTo(map);
        return true;
    }

    function passesSpatialAndTextFilters({ lat, lng, colonia, haystack }) {
        const query = normalizeText(getSearchQuery?.() || '');
        if (query && !normalizeText(haystack).includes(query)) return false;

        const selCol = normalizeText(getSelectedColonia?.() || '');
        if (selCol && normalizeText(colonia) !== selCol) return false;

        const radiusKm = getRadiusKm?.();
        const userCoords = getUserCoords?.();
        if (
            Number.isFinite(radiusKm)
            && Number.isFinite(userCoords?.lat)
            && Number.isFinite(userCoords?.lng)
            && Number.isFinite(lat)
            && Number.isFinite(lng)
        ) {
            const km = haversineMeters(userCoords.lat, userCoords.lng, lat, lng) / 1000;
            if (km > radiusKm) return false;
        }
        return true;
    }

    async function refresh({ recenter = false } = {}) {
        const tabEl = document.getElementById('dash-tab-mapa');
        if (!tabEl || tabEl.classList.contains('hidden')) return;
        if (!ensureInitialized()) return;

        const currentToken = ++renderToken;
        markersLayer.clearLayers();
        userLayer.clearLayers();

        const loggedUid = getLoggedUid?.() || null;
        const userCoords = getUserCoords?.() || { lat: null, lng: null };
        const hasUserCoords = Number.isFinite(userCoords.lat) && Number.isFinite(userCoords.lng);
        const radiusKm = getRadiusKm?.();

        // 1. Marcador de ubicación del usuario + círculo visual de cercanía
        let radiusCircle = null;
        if (hasUserCoords) {
            const meMarker = window.L.circleMarker([userCoords.lat, userCoords.lng], {
                radius: 8,
                fillColor: '#2563eb',
                color: '#ffffff',
                weight: 3,
                fillOpacity: 1
            }).bindPopup('<div class="text-xs font-bold">📍 Tu ubicación actual</div>');
            meMarker.addTo(userLayer);

            if (Number.isFinite(radiusKm)) {
                radiusCircle = window.L.circle([userCoords.lat, userCoords.lng], {
                    radius: radiusKm * 1000,
                    color: '#f97316',
                    weight: 2,
                    fillColor: '#f97316',
                    fillOpacity: 0.08,
                    dashArray: '6 6'
                }).addTo(userLayer);
            }
        }

        const boundsPoints = [];
        if (hasUserCoords) boundsPoints.push([userCoords.lat, userCoords.lng]);

        let visiblePinsCount = 0;

        // 2. Publicaciones activas (Urgentes/Denuncias/Vet y Adopciones)
        const publications = (getPublications?.() || []).filter((p) => !p.resuelto && p.estatus !== 'resuelta');
        for (const pub of publications) {
            const isAdopcion = pub.tipo === 'adopcion';
            const isUrgentOrVet = pub.tipo === 'emergencia'
                || pub.tipo === 'denuncia'
                || pub.prioridad === 'alta'
                || String(pub.autorRol || '').toLowerCase().includes('veterinaria');

            if (isAdopcion && !activeLayers.adopciones) continue;
            if (!isAdopcion && (!isUrgentOrVet || !activeLayers.urgentes)) continue;

            let lat = pub.ubicacion?.lat != null && pub.ubicacion?.lat !== '' ? Number(pub.ubicacion.lat) : NaN;
            let lng = pub.ubicacion?.lng != null && pub.ubicacion?.lng !== '' ? Number(pub.ubicacion.lng) : NaN;

            if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
                const resolved = await resolveCoordsForPlace({
                    cp: pub.ubicacion?.codigoPostal || '',
                    colonia: pub.ubicacion?.colonia || '',
                    ciudad: pub.ubicacion?.ciudad || '',
                    estado: pub.ubicacion?.estado || ''
                });
                if (currentToken !== renderToken) return;
                if (resolved) {
                    lat = resolved.lat;
                    lng = resolved.lng;
                }
            }

            if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

            const colonia = pub.ubicacion?.colonia || '';
            if (!passesSpatialAndTextFilters({
                lat,
                lng,
                colonia,
                haystack: `${pub.titulo || ''} ${pub.descripcion || ''} ${pub.tipo || ''} ${colonia} ${pub.ubicacion?.ciudad || ''}`
            })) continue;

            const distText = hasUserCoords
                ? ` · A ${formatDistanceLabel(haversineMeters(userCoords.lat, userCoords.lng, lat, lng))}`
                : '';
            const isOwn = Boolean(loggedUid && pub.autorUid === loggedUid);
            const isUrgentPin = pub.tipo === 'emergencia' || pub.tipo === 'denuncia';
            const pinIcon = createPinIcon({
                bgColor: isAdopcion ? '#f97316' : (isUrgentPin ? '#dc2626' : '#0284c7'),
                iconClass: isAdopcion ? 'fa-paw' : (isUrgentPin ? 'fa-bolt' : 'fa-stethoscope'),
                urgent: isUrgentPin
            });

            const imgHtml = pub.imagen
                ? `<img src="${escapeHtml(pub.imagen)}" alt="${escapeHtml(pub.titulo)}" class="w-full h-24 object-cover rounded-lg mb-2">`
                : '';
            const typeBadge = isAdopcion ? 'Adopción' : (pub.tipo === 'denuncia' ? 'Denuncia' : (pub.tipo === 'emergencia' ? 'Emergencia' : 'Veterinaria'));

            const popupHtml = `
              <div class="w-56 space-y-1.5 text-xs">
                ${imgHtml}
                <span class="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold text-white" style="background:${isAdopcion ? '#f97316' : '#dc2626'}">${escapeHtml(typeBadge)}</span>
                <p class="font-bold text-sm leading-snug">${escapeHtml(pub.titulo || 'Reporte')}</p>
                <p class="text-[11px] opacity-80">${escapeHtml(colonia ? `Col. ${colonia}` : 'Ubicación marcada')}${escapeHtml(distText)}</p>
                <div class="flex items-center gap-1.5 pt-1">
                  ${pub.animalId ? `<button type="button" data-map-history="${escapeHtml(pub.animalId)}" class="flex-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 font-bold text-[11px] hover:bg-slate-100 dark:hover:bg-slate-800">Historial</button>` : ''}
                  ${(!isOwn && pub.autorUid) ? `<button type="button" data-map-chat="${escapeHtml(pub.autorUid)}" data-map-chat-title="${escapeHtml(pub.titulo || '')}" class="flex-1 px-2.5 py-1.5 rounded-lg bg-brand-600 text-white font-bold text-[11px] hover:bg-brand-700">Contactar</button>` : ''}
                </div>
              </div>
            `;

            window.L.marker([lat, lng], { icon: pinIcon }).bindPopup(popupHtml).addTo(markersLayer);
            boundsPoints.push([lat, lng]);
            visiblePinsCount += 1;
        }

        // 3. Veterinarias, Refugios y Hogares Temporales desde el Directorio de Vecinos
        const neighbors = getNeighbors?.() || [];
        for (const n of neighbors) {
            const isAlly = Boolean(n.isVet || n.isRefugio);
            const isFoster = Boolean(n.hogarTemporal && !isAlly);

            if (isAlly && !activeLayers.aliados) continue;
            if (isFoster && !activeLayers.hogares) continue;
            if (!isAlly && !isFoster) continue;

            let lat = n.aliado?.lat != null && n.aliado?.lat !== '' ? Number(n.aliado.lat) : NaN;
            let lng = n.aliado?.lng != null && n.aliado?.lng !== '' ? Number(n.aliado.lng) : NaN;

            if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
                const resolved = await resolveCoordsForPlace({
                    cp: n.codigoPostal || '',
                    colonia: n.colonia || '',
                    ciudad: '',
                    estado: ''
                });
                if (currentToken !== renderToken) return;
                if (resolved) {
                    lat = resolved.lat;
                    lng = resolved.lng;
                }
            }

            if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

            // Privacidad para Hogares Temporales: desplazar de forma determinística dentro de su colonia/C.P.
            if (isFoster) {
                const approx = jitterCoordsForPrivacy(lat, lng, n.uid);
                lat = approx.lat;
                lng = approx.lng;
            }

            if (!passesSpatialAndTextFilters({
                lat,
                lng,
                colonia: n.colonia || '',
                haystack: `${n.displayName || ''} ${n.colonia || ''} ${n.aliado?.servicios || ''} ${n.aliado?.especies || ''} ${isAlly ? 'veterinaria refugio' : 'hogar temporal'}`
            })) continue;

            const distText = hasUserCoords
                ? ` · A ${formatDistanceLabel(haversineMeters(userCoords.lat, userCoords.lng, lat, lng))}`
                : '';

            const pinIcon = createPinIcon({
                bgColor: isAlly ? (n.isVet ? '#2563eb' : '#7c3aed') : '#059669',
                iconClass: isAlly ? (n.isVet ? 'fa-stethoscope' : 'fa-house-chimney-heart') : 'fa-house-user'
            });

            const badgeLabel = isAlly ? (n.isVet ? 'Veterinaria' : 'Refugio') : 'Hogar Temporal (zona aprox.)';
            const extraInfo = isAlly && n.aliado?.horarioAtencion
                ? `<p class="text-[11px] opacity-80"><i class="fas fa-clock mr-1"></i>${escapeHtml(n.aliado.horarioAtencion)}</p>`
                : '';

            const popupHtml = `
              <div class="w-56 space-y-1.5 text-xs">
                <span class="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold text-white" style="background:${isAlly ? '#2563eb' : '#059669'}">${escapeHtml(badgeLabel)}</span>
                <p class="font-bold text-sm leading-snug">${escapeHtml(n.displayName || 'Vecino')}</p>
                <p class="text-[11px] opacity-80">${escapeHtml(n.colonia ? `Col. ${n.colonia}` : 'Zona comunitaria')}${escapeHtml(distText)}</p>
                ${extraInfo}
                <div class="flex items-center gap-1.5 pt-1">
                  <button type="button" data-map-neighbor="${escapeHtml(n.uid)}" class="flex-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 font-bold text-[11px] hover:bg-slate-100 dark:hover:bg-slate-800">Ver perfil</button>
                  ${(!loggedUid || loggedUid !== n.uid) ? `<button type="button" data-map-chat="${escapeHtml(n.uid)}" class="flex-1 px-2.5 py-1.5 rounded-lg bg-brand-600 text-white font-bold text-[11px] hover:bg-brand-700">Chatear</button>` : ''}
                </div>
              </div>
            `;

            window.L.marker([lat, lng], { icon: pinIcon }).bindPopup(popupHtml).addTo(markersLayer);
            boundsPoints.push([lat, lng]);
            visiblePinsCount += 1;
        }

        if (pinsCounterEl) {
            pinsCounterEl.textContent = visiblePinsCount === 0
                ? 'Sin puntos en esta zona/filtro'
                : `${visiblePinsCount} punto${visiblePinsCount === 1 ? '' : 's'} visible${visiblePinsCount === 1 ? '' : 's'}`;
        }

        // Ajustar vista la primera vez o cuando se pide explícitamente (ej. cambiar radio / Centrar en mí)
        if (recenter || !hasCenteredOnce) {
            hasCenteredOnce = true;
            if (radiusCircle) {
                map.fitBounds(radiusCircle.getBounds(), { padding: [24, 24], maxZoom: 15 });
            } else if (boundsPoints.length > 1) {
                map.fitBounds(window.L.latLngBounds(boundsPoints), { padding: [32, 32], maxZoom: 15 });
            } else if (hasUserCoords) {
                map.setView([userCoords.lat, userCoords.lng], 14);
            } else if (boundsPoints.length === 1) {
                map.setView(boundsPoints[0], 14);
            }
        }
    }

    // Delegación de clics para botones dentro de popups de Leaflet
    mapContainer?.addEventListener('click', (e) => {
        const histBtn = e.target.closest('[data-map-history]');
        if (histBtn) {
            onOpenHistory?.(histBtn.dataset.mapHistory);
            return;
        }
        const chatBtn = e.target.closest('[data-map-chat]');
        if (chatBtn) {
            const title = chatBtn.dataset.mapChatTitle || '';
            const prefill = title ? `Hola, te escribo por tu publicación en el mapa: "${title}".` : '';
            onOpenChat?.(chatBtn.dataset.mapChat, prefill);
            return;
        }
        const neighborBtn = e.target.closest('[data-map-neighbor]');
        if (neighborBtn) {
            onOpenNeighbor?.(neighborBtn.dataset.mapNeighbor);
        }
    });

    // Toggles de capas
    layerBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
            const layerKey = btn.dataset.mapLayer;
            if (!layerKey || !(layerKey in activeLayers)) return;
            activeLayers[layerKey] = !activeLayers[layerKey];
            const active = activeLayers[layerKey];
            const activeBg = layerBtnColors[layerKey] || 'bg-brand-500';
            btn.classList.toggle(activeBg, active);
            btn.classList.toggle('text-white', active);
            btn.classList.toggle('shadow-sm', active);
            btn.classList.toggle('bg-slate-100', !active);
            btn.classList.toggle('dark:bg-slate-800', !active);
            btn.classList.toggle('text-slate-500', !active);
            btn.classList.toggle('dark:text-slate-400', !active);
            refresh();
        });
    });

    btnCenterMe?.addEventListener('click', async () => {
        const coords = getUserCoords?.();
        if (Number.isFinite(coords?.lat) && Number.isFinite(coords?.lng)) {
            refresh({ recenter: true });
            return;
        }
        if (typeof onRequestGps === 'function') {
            await onRequestGps();
            refresh({ recenter: true });
        }
    });

    return {
        onTabShown() {
            if (!ensureInitialized()) return;
            setTimeout(() => {
                map?.invalidateSize();
                refresh({ recenter: !hasCenteredOnce });
            }, 60);
        },
        refresh
    };
}

/**
 * Mini-mapa con pin arrastrable dentro del modal Publicar (#post-picker-map).
 */
export function initPostLocationPicker({
    containerId = 'post-picker-map',
    coordsLabelId = 'post-map-coords-label',
    centerGpsBtnId = 'btn-post-map-center-gps',
    onCoordsChanged,
    onRequestGps
}) {
    const container = document.getElementById(containerId);
    const coordsLabel = document.getElementById(coordsLabelId);
    const centerGpsBtn = document.getElementById(centerGpsBtnId);

    let map = null;
    let tileLayer = null;
    let marker = null;

    function syncTheme() {
        if (!map || typeof window.L === 'undefined') return;
        if (tileLayer) map.removeLayer(tileLayer);
        tileLayer = createTileLayer();
        tileLayer.addTo(map);
    }

    const observer = new MutationObserver(() => {
        if (map) syncTheme();
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

    function updateCoordsLabel(lat, lng) {
        if (!coordsLabel) return;
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
            coordsLabel.textContent = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
        } else {
            coordsLabel.textContent = 'Sin punto marcado';
        }
    }

    function setPosition(lat, lng, { pan = true, notify = true } = {}) {
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
        updateCoordsLabel(lat, lng);
        if (notify) onCoordsChanged?.({ lat, lng });
        if (!map || typeof window.L === 'undefined') return;

        if (!marker) {
            marker = window.L.marker([lat, lng], {
                draggable: true,
                icon: createPinIcon({ bgColor: '#ea580c', iconClass: 'fa-paw' })
            }).addTo(map);
            marker.on('dragend', () => {
                const pos = marker.getLatLng();
                updateCoordsLabel(pos.lat, pos.lng);
                onCoordsChanged?.({ lat: pos.lat, lng: pos.lng });
            });
        } else {
            marker.setLatLng([lat, lng]);
        }

        if (pan) {
            map.setView([lat, lng], Math.max(map.getZoom(), 15));
        }
    }

    function open(initialCoords = null) {
        if (!container || typeof window.L === 'undefined') return;

        const hasInit = Number.isFinite(initialCoords?.lat) && Number.isFinite(initialCoords?.lng);
        const startCenter = hasInit ? [initialCoords.lat, initialCoords.lng] : DEFAULT_CENTER;

        if (!map) {
            map = window.L.map(container, {
                center: startCenter,
                zoom: hasInit ? 15 : 13,
                zoomControl: true
            });
            syncTheme();
            map.on('click', (e) => {
                setPosition(e.latlng.lat, e.latlng.lng, { pan: false, notify: true });
            });
        }

        setTimeout(() => {
            map?.invalidateSize();
            if (hasInit) {
                setPosition(initialCoords.lat, initialCoords.lng, { pan: true, notify: false });
            } else {
                map?.setView(DEFAULT_CENTER, 13);
            }
        }, 140);
    }

    function reset() {
        if (marker && map) {
            map.removeLayer(marker);
            marker = null;
        }
        updateCoordsLabel(null, null);
    }

    centerGpsBtn?.addEventListener('click', async () => {
        if (typeof onRequestGps !== 'function') return;
        const originalHtml = centerGpsBtn.innerHTML;
        centerGpsBtn.disabled = true;
        centerGpsBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';
        try {
            const loc = await onRequestGps();
            if (loc && Number.isFinite(loc.lat) && Number.isFinite(loc.lng)) {
                setPosition(loc.lat, loc.lng, { pan: true, notify: true });
            }
        } finally {
            centerGpsBtn.disabled = false;
            centerGpsBtn.innerHTML = originalHtml;
        }
    });

    return {
        open,
        setPosition,
        reset
    };
}
