// Js/cp-lookup.js
// Carga TODAS las colonias/barrios del municipio a partir de un Código Postal mexicano
// (ej. si ingresas 97860 de Ticul, trae todas las colonias de todo Ticul, no solo Centro).
// Usa SEPOMEX API (sepomex.kurenn.dev) con respaldo automático en Zippopotam.us (bloque de C.P.s)
// y geolocalización opcional.

const cpMunicipioCache = new Map();
const coordsFallbackCache = new Map();
let lastResolvedGpsLocation = null;

export function haversineMeters(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function formatDistanceLabel(meters) {
  if (!Number.isFinite(meters) || meters < 0) return '';
  if (meters < 1000) {
    return `${Math.max(10, Math.round(meters / 10) * 10)} m`;
  }
  const km = meters / 1000;
  return `${km < 10 ? km.toFixed(1) : Math.round(km)} km`;
}

/**
 * Obtiene coordenadas precisas dentro de la mancha urbana (lat, lng).
 * 1) Primero localiza el centro urbano real de la ciudad/pueblo (evitando el centroide rural del municipio).
 * 2) Si hay colonia, busca SOLO dentro de un radio de ~3.5 km del centro urbano para evitar comisarías lejanas.
 */
export async function resolveCoordsForPlace({ cp = '', colonia = '', ciudad = '', estado = '' } = {}) {
  const cleanCp = String(cp || '').replace(/\D/g, '').slice(0, 5);
  let resolvedCiudad = String(ciudad || '').trim();
  let resolvedEstado = String(estado || '').trim();
  const cleanColonia = String(colonia || '').trim();

  if (cleanCp.length === 5 && (!resolvedCiudad || !resolvedEstado)) {
    try {
      const cpInfo = await lookupMexicoCP(cleanCp);
      if (cpInfo) {
        if (!resolvedCiudad) resolvedCiudad = cpInfo.ciudad || cpInfo.municipio || '';
        if (!resolvedEstado) resolvedEstado = cpInfo.estado || '';
      }
    } catch (_) {}
  }

  const cacheKey = `${cleanCp}|${normalizeText(cleanColonia)}|${normalizeText(resolvedCiudad)}|${normalizeText(resolvedEstado)}`;
  if (coordsFallbackCache.has(cacheKey)) {
    return coordsFallbackCache.get(cacheKey);
  }

  async function queryNominatimRows(paramsObj) {
    try {
      const params = new URLSearchParams({
        format: 'jsonv2',
        countrycodes: 'mx',
        limit: '5',
        ...paramsObj
      });
      const nRes = await fetchWithTimeout(
        `https://nominatim.openstreetmap.org/search?${params.toString()}`,
        { headers: { 'Accept-Language': 'es' } },
        5500
      );
      if (!nRes.ok) return [];
      const rows = await nRes.json();
      return Array.isArray(rows) ? rows : [];
    } catch (_) {
      return [];
    }
  }

  function pickUrbanPlace(rows) {
    if (!rows.length) return null;
    // Priorizar el nodo urbano (place: city/town/village) sobre límites administrativos del municipio rural
    const urban = rows.find((r) => r.class === 'place' && ['city', 'town', 'village'].includes(r.type))
      || rows.find((r) => r.class === 'place')
      || rows[0];
    if (urban?.lat && urban?.lon) {
      const lat = Number(urban.lat);
      const lng = Number(urban.lon);
      if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng };
    }
    return null;
  }

  // 1. Obtener el centro urbano real del pueblo/ciudad (ej. Ticul, Yucatán)
  let townCenter = null;
  if (resolvedCiudad) {
    const cityCacheKey = `city|${normalizeText(resolvedCiudad)}|${normalizeText(resolvedEstado)}`;
    if (coordsFallbackCache.has(cityCacheKey)) {
      townCenter = coordsFallbackCache.get(cityCacheKey);
    } else {
      const rows = await queryNominatimRows({
        city: resolvedCiudad,
        ...(resolvedEstado ? { state: resolvedEstado } : {})
      });
      townCenter = pickUrbanPlace(rows);
      if (!townCenter) {
        const freeRows = await queryNominatimRows({
          q: [resolvedCiudad, resolvedEstado, 'México'].filter(Boolean).join(', ')
        });
        townCenter = pickUrbanPlace(freeRows);
      }
      if (townCenter) coordsFallbackCache.set(cityCacheKey, townCenter);
    }
  }

  // 2. Si hay colonia, buscarla SOLO dentro de un radio acotado (~3.5 km) del centro urbano
  let coords = null;
  if (cleanColonia && townCenter) {
    const delta = 0.032; // ~3.5 km
    const viewbox = `${townCenter.lng - delta},${townCenter.lat + delta},${townCenter.lng + delta},${townCenter.lat - delta}`;
    const colRows = await queryNominatimRows({
      q: `${cleanColonia}, ${resolvedCiudad}, ${resolvedEstado || 'México'}`,
      viewbox,
      bounded: '1'
    });
    const candidate = colRows.find((r) => {
      const lat = Number(r.lat);
      const lng = Number(r.lon);
      return Number.isFinite(lat) && Number.isFinite(lng)
        && haversineMeters(townCenter.lat, townCenter.lng, lat, lng) <= 3500;
    });
    if (candidate) {
      coords = { lat: Number(candidate.lat), lng: Number(candidate.lon) };
    }
  }

  // 3. Si la colonia no está mapeada en OSM dentro del pueblo, usar el centro urbano real del pueblo
  if (!coords && townCenter) {
    coords = townCenter;
  }

  // 4. Respaldo por C.P. en Nominatim si no hubo nombre de ciudad
  if (!coords && cleanCp.length === 5) {
    const cpRows = await queryNominatimRows({
      postalcode: cleanCp,
      ...(resolvedEstado ? { state: resolvedEstado } : {})
    });
    coords = pickUrbanPlace(cpRows);
  }

  if (coords) {
    coordsFallbackCache.set(cacheKey, coords);
  }
  return coords;
}

export async function getGeoPermissionState() {
  if (!('geolocation' in navigator)) return 'denied';
  if (!navigator.permissions?.query) return 'prompt';
  try {
    const status = await navigator.permissions.query({ name: 'geolocation' });
    return status.state || 'prompt';
  } catch (_) {
    return 'prompt';
  }
}

export function getLastResolvedGpsLocation() {
  return lastResolvedGpsLocation;
}

async function resolveCoordsToLocation(latitude, longitude) {
  const revRes = await fetchWithTimeout(
    `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(latitude)}&lon=${encodeURIComponent(longitude)}&addressdetails=1`,
    { headers: { 'Accept-Language': 'es' } },
    8000
  );

  if (!revRes.ok) {
    throw new Error('No se pudo resolver el C.P. de tu ubicación.');
  }

  const revData = await revRes.json();
  const addr = revData?.address || {};
  const rawCp = String(addr.postcode || '').replace(/\D/g, '').slice(0, 5);
  const detectedColonia = addr.suburb || addr.neighbourhood || addr.quarter || addr.residential || '';
  const detectedCity = addr.city || addr.town || addr.village || addr.municipality || '';
  const detectedState = addr.state || '';

  let cpResult = null;
  if (/^\d{5}$/.test(rawCp)) {
    cpResult = await lookupMexicoCP(rawCp);
  }

  const colonias = cpResult?.colonias?.length
    ? cpResult.colonias
    : (detectedColonia ? [detectedColonia] : []);

  const loc = {
    cp: rawCp,
    municipio: cpResult?.municipio || detectedCity,
    colonias,
    coloniaDetectada: detectedColonia,
    ciudad: cpResult?.ciudad || detectedCity,
    estado: cpResult?.estado || detectedState,
    lat: latitude,
    lng: longitude,
    updatedAt: Date.now()
  };

  lastResolvedGpsLocation = loc;
  return loc;
}

function normalizeText(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 6500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Estrategia 1: SEPOMEX API (permite obtener el municipio del C.P. y luego TODAS las colonias del municipio).
 */
async function lookupViaSepomex(cp) {
  const resCp = await fetchWithTimeout(
    `https://sepomex.kurenn.dev/api/v1/zip_codes?zip_code=${encodeURIComponent(cp)}&per_page=100`
  );
  if (!resCp.ok) return null;

  const dataCp = await resCp.json();
  const cpRecords = Array.isArray(dataCp?.zip_codes)
    ? dataCp.zip_codes
    : (Array.isArray(dataCp?.data) ? dataCp.data : (Array.isArray(dataCp) ? dataCp : []));

  if (cpRecords.length === 0) return null;

  const first = cpRecords[0];
  const municipio = String(first.d_mnpio || first.municipality || first.municipio || '').trim();
  const estado = String(first.d_estado || first.state || first.estado || '').trim();
  const ciudad = String(first.d_ciudad || first.city || first.ciudad || municipio || '').trim();

  const coloniasSet = new Set();
  cpRecords.forEach((item) => {
    const col = String(item.d_asenta || item.colony || item.colonia || item.settlement || '').trim();
    if (col) coloniasSet.add(col);
  });

  // Consultar TODAS las colonias del mismo municipio y estado
  if (municipio) {
    try {
      const mnpioParams = new URLSearchParams({
        municipality: municipio,
        per_page: '250'
      });
      if (estado) mnpioParams.set('state', estado);

      const resMnpio = await fetchWithTimeout(
        `https://sepomex.kurenn.dev/api/v1/zip_codes?${mnpioParams.toString()}`
      );
      if (resMnpio.ok) {
        const dataMnpio = await resMnpio.json();
        const mnpioRecords = Array.isArray(dataMnpio?.zip_codes)
          ? dataMnpio.zip_codes
          : (Array.isArray(dataMnpio?.data) ? dataMnpio.data : (Array.isArray(dataMnpio) ? dataMnpio : []));

        const normEstado = normalizeText(estado);
        const normMnpio = normalizeText(municipio);

        mnpioRecords.forEach((item) => {
          const itemMnpio = normalizeText(item.d_mnpio || item.municipality || item.municipio || '');
          const itemEstado = normalizeText(item.d_estado || item.state || item.estado || '');
          if (itemMnpio && normMnpio && itemMnpio !== normMnpio) return;
          if (itemEstado && normEstado && itemEstado !== normEstado) return;
          const col = String(item.d_asenta || item.colony || item.colonia || item.settlement || '').trim();
          if (col) coloniasSet.add(col);
        });
      }
    } catch (_) {
      // Si falla la consulta ampliada, conservar las del C.P. exacto
    }
  }

  return {
    cp,
    municipio,
    ciudad: ciudad || municipio,
    estado,
    colonias: Array.from(coloniasSet).sort((a, b) => a.localeCompare(b, 'es')),
    lat: null,
    lng: null
  };
}

/**
 * Estrategia 2 (Respaldo): Zippopotam.us escaneando el bloque de 4 dígitos (ej. 97860..97869 para todo Ticul).
 */
async function lookupViaZippopotamRange(cp) {
  const exactRes = await fetchWithTimeout(`https://api.zippopotam.us/mx/${cp}`);
  if (!exactRes.ok) return null;

  const exactData = await exactRes.json();
  const exactPlaces = Array.isArray(exactData?.places) ? exactData.places : [];
  if (exactPlaces.length === 0) return null;

  const first = exactPlaces[0];
  const estado = String(first?.state || '').trim();
  const lat = first?.latitude ? Number(first.latitude) : null;
  const lng = first?.longitude ? Number(first.longitude) : null;

  const coloniasSet = new Set();
  exactPlaces.forEach((p) => {
    const name = String(p['place name'] || '').trim();
    if (name) coloniasSet.add(name);
  });

  // Consultar C.P. hermanos del mismo bloque de 4 dígitos (ej. 97860..97869) en paralelo
  const prefix4 = cp.slice(0, 4);
  const siblingCps = [];
  for (let d = 0; d <= 9; d += 1) {
    const candidate = `${prefix4}${d}`;
    if (candidate !== cp) siblingCps.push(candidate);
  }

  const siblingResults = await Promise.allSettled(
    siblingCps.map(async (sib) => {
      const r = await fetchWithTimeout(`https://api.zippopotam.us/mx/${sib}`, {}, 4500);
      if (!r.ok) return [];
      const j = await r.json();
      return Array.isArray(j?.places) ? j.places : [];
    })
  );

  const normEstado = normalizeText(estado);
  siblingResults.forEach((settled) => {
    if (settled.status !== 'fulfilled') return;
    settled.value.forEach((p) => {
      if (normEstado && normalizeText(p.state) !== normEstado) return;
      const name = String(p['place name'] || '').trim();
      if (name) coloniasSet.add(name);
    });
  });

  return {
    cp,
    municipio: '',
    ciudad: '',
    estado,
    colonias: Array.from(coloniasSet).sort((a, b) => a.localeCompare(b, 'es')),
    lat,
    lng
  };
}

/**
 * Consulta todas las colonias/barrios del municipio correspondiente al Código Postal (5 dígitos).
 */
export async function lookupMexicoCP(cpRaw) {
  const cp = String(cpRaw || '').trim();
  if (!/^\d{5}$/.test(cp)) return null;

  if (cpMunicipioCache.has(cp)) {
    return cpMunicipioCache.get(cp);
  }

  let result = null;

  // Intentar primero SEPOMEX completo por municipio
  try {
    result = await lookupViaSepomex(cp);
  } catch (_) {
    result = null;
  }

  // Si SEPOMEX falló o devolvió muy pocas colonias (p.ej. solo 1), complementar con Zippopotam rango 0..9
  if (!result || result.colonias.length <= 1) {
    try {
      const zippo = await lookupViaZippopotamRange(cp);
      if (zippo) {
        if (!result) {
          result = zippo;
        } else {
          const merged = new Set([...result.colonias, ...zippo.colonias]);
          result.colonias = Array.from(merged).sort((a, b) => a.localeCompare(b, 'es'));
          result.estado = result.estado || zippo.estado;
        }
      }
    } catch (_) {
      // Conservar lo que se haya obtenido
    }
  }

  if (result && result.colonias.length > 0) {
    cpMunicipioCache.set(cp, result);
  }
  return result;
}

/**
 * Solicita permiso de ubicación del navegador y consulta C.P. + todas las colonias del municipio.
 */
export async function detectLocationAndColonias({ forceFresh = false } = {}) {
  if (!('geolocation' in navigator)) {
    throw new Error('Tu navegador no soporta geolocalización.');
  }

  const position = await new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      enableHighAccuracy: Boolean(forceFresh),
      timeout: 12000,
      maximumAge: forceFresh ? 0 : 60000
    });
  }).catch((err) => {
    if (err?.code === 1) {
      throw new Error('Permiso de ubicación denegado. Ingresa tu C.P. manualmente.');
    }
    if (err?.code === 3) {
      throw new Error('Tiempo agotado al obtener ubicación. Ingresa tu C.P. para ver tus colonias.');
    }
    throw new Error('No se pudo obtener tu ubicación. Ingresa tu C.P. manualmente.');
  });

  const { latitude, longitude } = position.coords;
  return resolveCoordsToLocation(latitude, longitude);
}

/**
 * Obtiene la última ubicación GPS en caché si está fresca o solicita una actualización automática.
 */
export async function getFreshOrCachedLocation({
  maxAgeMs = 90000,
  silentIfNotGranted = false,
  forceFresh = false
} = {}) {
  if (!forceFresh && lastResolvedGpsLocation && (Date.now() - lastResolvedGpsLocation.updatedAt) <= maxAgeMs) {
    return lastResolvedGpsLocation;
  }

  const permState = await getGeoPermissionState();
  if (permState === 'denied') return null;
  if (silentIfNotGranted && permState !== 'granted') return null;

  try {
    return await detectLocationAndColonias({ forceFresh });
  } catch (_) {
    return lastResolvedGpsLocation || null;
  }
}

/**
 * Observa cambios de ubicación del dispositivo en segundo plano y actualiza C.P. y colonias
 * automáticamente cuando el usuario se desplaza significativamente.
 */
export function startAutoLocationWatch({
  onLocation,
  onError = null,
  minDistanceMeters = 250,
  minIntervalMs = 45000
} = {}) {
  if (!('geolocation' in navigator)) return () => {};

  let lastLat = lastResolvedGpsLocation?.lat ?? null;
  let lastLng = lastResolvedGpsLocation?.lng ?? null;
  let lastLookupTs = lastResolvedGpsLocation?.updatedAt ?? 0;
  let inFlight = false;

  const watchId = navigator.geolocation.watchPosition(
    async (position) => {
      if (inFlight) return;
      const { latitude, longitude } = position.coords;
      const now = Date.now();
      const movedEnough = lastLat === null || lastLng === null
        || haversineMeters(lastLat, lastLng, latitude, longitude) >= minDistanceMeters;
      const waitedEnough = (now - lastLookupTs) >= minIntervalMs;

      if (!movedEnough && lastResolvedGpsLocation) return;
      if (!waitedEnough && lastResolvedGpsLocation) return;

      inFlight = true;
      try {
        const loc = await resolveCoordsToLocation(latitude, longitude);
        lastLat = latitude;
        lastLng = longitude;
        lastLookupTs = Date.now();
        if (typeof onLocation === 'function') onLocation(loc);
      } catch (err) {
        if (typeof onError === 'function') onError(err);
      } finally {
        inFlight = false;
      }
    },
    (err) => {
      if (typeof onError === 'function') onError(err);
    },
    {
      enableHighAccuracy: false,
      maximumAge: 60000,
      timeout: 15000
    }
  );

  return () => {
    try {
      navigator.geolocation.clearWatch(watchId);
    } catch (_) {}
  };
}

/**
 * Conecta un input de Código Postal con un <select> de colonias + un buscador instantáneo de barrios
 * (opcional searchInput) + respaldo manual + botón GPS opcional.
 */
export function bindPostalCodeLookup({
  cpInput,
  coloniaSelect,
  coloniaSearchInput = null,
  coloniaManualInput = null,
  ciudadInput = null,
  estadoInput = null,
  statusEl = null,
  gpsButton = null,
  onLocationResolved = null
}) {
  if (!cpInput || !coloniaSelect) {
    return {
      loadForCP: async () => null,
      getColoniaValue: () => ''
    };
  }

  let latestRequestId = 0;
  let allColonias = [];

  function setStatus(text, isError = false) {
    if (!statusEl) return;
    if (!text) {
      statusEl.classList.add('hidden');
      return;
    }
    statusEl.textContent = text;
    statusEl.classList.remove('hidden', 'text-red-500', 'text-slate-500', 'dark:text-slate-400');
    statusEl.classList.add(isError ? 'text-red-500' : 'text-slate-500');
    if (!isError) statusEl.classList.add('dark:text-slate-400');
  }

  function enableManualFallback(preferredValue = '', message = 'No se encontraron colonias para ese C.P. Escríbela manualmente.') {
    allColonias = [];
    coloniaSelect.innerHTML = '<option value="__manual__">Escribir colonia manualmente...</option>';
    coloniaSelect.value = '__manual__';
    if (coloniaManualInput) {
      coloniaManualInput.classList.remove('hidden');
      if (preferredValue) coloniaManualInput.value = preferredValue;
    }
    setStatus(message, false);
  }

  function renderSelectOptions(filterQuery = '', preferredColonia = '') {
    const currentSelected = preferredColonia || (coloniaSelect.value !== '__manual__' ? coloniaSelect.value : '');
    const normQuery = normalizeText(filterQuery);

    const filtered = normQuery
      ? allColonias.filter((c) => normalizeText(c).includes(normQuery))
      : allColonias;

    coloniaSelect.innerHTML = filtered.length > 0
      ? `<option value="">Selecciona colonia (${filtered.length} disponible${filtered.length === 1 ? '' : 's'})...</option>`
      : '<option value="">Sin coincidencias con tu búsqueda</option>';

    filtered.forEach((col) => {
      const opt = document.createElement('option');
      opt.value = col;
      opt.textContent = col;
      coloniaSelect.appendChild(opt);
    });

    const otherOpt = document.createElement('option');
    otherOpt.value = '__manual__';
    otherOpt.textContent = 'Otra colonia (escribir)...';
    coloniaSelect.appendChild(otherOpt);

    if (currentSelected) {
      const normPref = normalizeText(currentSelected);
      const exact = filtered.find((c) => normalizeText(c) === normPref)
        || filtered.find((c) => normalizeText(c).includes(normPref) || normPref.includes(normalizeText(c)));

      if (exact) {
        coloniaSelect.value = exact;
        coloniaManualInput?.classList.add('hidden');
        if (coloniaManualInput) coloniaManualInput.value = '';
        return;
      }
      if (!normQuery && preferredColonia) {
        coloniaSelect.value = '__manual__';
        if (coloniaManualInput) {
          coloniaManualInput.classList.remove('hidden');
          coloniaManualInput.value = preferredColonia;
        }
        return;
      }
    }

    if (filtered.length === 1) {
      coloniaSelect.value = filtered[0];
    }
  }

  coloniaSearchInput?.addEventListener('input', (e) => {
    if (allColonias.length === 0) return;
    renderSelectOptions(e.target.value);
  });

  coloniaSelect.addEventListener('change', () => {
    const isManual = coloniaSelect.value === '__manual__';
    if (coloniaManualInput) {
      coloniaManualInput.classList.toggle('hidden', !isManual);
      if (isManual) coloniaManualInput.focus();
    }
  });

  async function loadForCP(cpValue, preferredColonia = '') {
    const cp = String(cpValue || '').trim();
    if (!/^\d{5}$/.test(cp)) {
      allColonias = [];
      coloniaSelect.innerHTML = '<option value="">Ingresa primero tu C.P. (5 dígitos)...</option>';
      coloniaManualInput?.classList.add('hidden');
      if (coloniaSearchInput) coloniaSearchInput.value = '';
      setStatus('');
      return null;
    }

    const requestId = ++latestRequestId;
    coloniaSelect.innerHTML = '<option value="">Cargando colonias de tu municipio...</option>';
    setStatus('Cargando colonias y barrios por Código Postal...');

    try {
      const result = await lookupMexicoCP(cp);
      if (requestId !== latestRequestId) return null;

      if (!result || result.colonias.length === 0) {
        enableManualFallback(preferredColonia);
        return null;
      }

      allColonias = result.colonias;
      if (coloniaSearchInput) coloniaSearchInput.value = '';
      renderSelectOptions('', preferredColonia);

      if (ciudadInput && (result.ciudad || result.municipio)) {
        ciudadInput.value = result.ciudad || result.municipio;
      }
      if (estadoInput && result.estado) {
        estadoInput.value = result.estado;
      }

      const placeInfo = [result.municipio, result.estado].filter(Boolean).join(', ');
      setStatus(`${result.colonias.length} colonia(s)/barrio(s) encontrados${placeInfo ? ` en ${placeInfo}` : ''}`);
      if (onLocationResolved) onLocationResolved(result);
      return result;
    } catch (_) {
      if (requestId !== latestRequestId) return null;
      enableManualFallback(preferredColonia, 'Sin conexión al catálogo de C.P. Escribe tu colonia manualmente.');
      return null;
    }
  }

  cpInput.addEventListener('input', () => {
    const digits = cpInput.value.replace(/\D/g, '').slice(0, 5);
    if (cpInput.value !== digits) cpInput.value = digits;
    if (digits.length === 5) {
      loadForCP(digits);
    } else if (digits.length === 0) {
      allColonias = [];
      coloniaSelect.innerHTML = '<option value="">Ingresa primero tu C.P. (5 dígitos)...</option>';
      coloniaManualInput?.classList.add('hidden');
      if (coloniaSearchInput) coloniaSearchInput.value = '';
      setStatus('');
    }
  });

  async function applyDetectedLocation(loc) {
    if (!loc) return;
    if (loc.cp) {
      cpInput.value = loc.cp;
      await loadForCP(loc.cp, loc.coloniaDetectada || '');
    } else if (loc.coloniaDetectada) {
      enableManualFallback(loc.coloniaDetectada, 'Ubicación detectada.');
    }
    if (ciudadInput && loc.ciudad) ciudadInput.value = loc.ciudad;
    if (estadoInput && loc.estado) estadoInput.value = loc.estado;
    if (onLocationResolved) onLocationResolved(loc);
  }

  if (gpsButton) {
    gpsButton.addEventListener('click', async () => {
      const originalHtml = gpsButton.innerHTML;
      gpsButton.disabled = true;
      gpsButton.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';
      setStatus('Obteniendo ubicación...');
      try {
        const loc = await detectLocationAndColonias({ forceFresh: true });
        await applyDetectedLocation(loc);
      } catch (err) {
        setStatus(err.message || 'No se pudo obtener tu ubicación.', true);
      } finally {
        gpsButton.disabled = false;
        gpsButton.innerHTML = originalHtml;
      }
    });
  }

  function getColoniaValue() {
    if (coloniaSelect.value === '__manual__') {
      return (coloniaManualInput?.value || '').trim();
    }
    return (coloniaSelect.value || '').trim();
  }

  return { loadForCP, getColoniaValue, applyDetectedLocation };
}
