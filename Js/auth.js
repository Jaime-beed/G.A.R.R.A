// Js/auth.js

// 1. Importar la configuración de Firebase
import { auth, db } from './firebase-config.js';

// 2. Importar las funciones específicas de Firebase Authentication y Realtime Database
import {
  fetchSignInMethodsForEmail,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js";

import { ref, set, get, update } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-database.js";

// Importar el controlador de módulos, modal, compresor WebP y catálogo de C.P.
import { showStep, openAuthModal, closeAuthModal, showToast } from './app.js';
import { compressAvatarToWebP, uploadCompressedAvatar } from './image-utils.js';
import { bindPostalCodeLookup } from './cp-lookup.js';

const THEME_STORAGE_KEY = 'huellas_ajustes_demo';

// Variables temporales para el registro por pasos y acción pendiente tras login
let currentEmail = "";
let registerData = {};
let pendingCustomAvatar = null;
let pendingAction = null;
let handledLoginQueryParam = false;

/**
 * Muestra la etiqueta de rol ÚNICAMENTE si el usuario es Veterinaria o Refugio.
 * Para "Persona Normal" u otros roles se mantiene oculta.
 */
export function updateUserRoleBadge(role) {
  const roleBadge = document.getElementById('dash-user-role');
  if (!roleBadge) return;

  const normalized = String(role || '').trim().toLowerCase();
  const isSpecialPartner = normalized.includes('veterinaria') || normalized.includes('refugio');

  if (isSpecialPartner) {
    roleBadge.textContent = String(role).trim();
    roleBadge.classList.remove('hidden');
    roleBadge.classList.add('inline-block');
  } else {
    roleBadge.textContent = '';
    roleBadge.classList.add('hidden');
    roleBadge.classList.remove('inline-block');
  }
}

/**
 * Ejecuta una acción solo si hay sesión activa.
 * Si el usuario es invitado, guarda la acción y abre el modal de acceso.
 */
export function requireAuth(action, reasonMessage = 'Inicia sesión para realizar esta acción.') {
  if (auth.currentUser) {
    action();
    return;
  }
  pendingAction = action;
  openAuthModal(reasonMessage);
}

// Si el usuario cierra el modal manualmente sin iniciar sesión, cancelar la acción pendiente
document.addEventListener('auth-modal-cancelled', () => {
  pendingAction = null;
});

// Captura de elementos del DOM
const formCheckEmail = document.getElementById('form-check-email');
const formLogin = document.getElementById('form-login');
const formRegPersonal = document.getElementById('form-reg-personal');
const formRegAvatar = document.getElementById('form-reg-avatar');
const formRegFinal = document.getElementById('form-reg-final');
const formForgot = document.getElementById('form-forgot');

// Subida de foto de perfil obligatoria durante el registro (Paso 2)
const regAvatarFileInput = document.getElementById('reg-avatar-file');
const regCustomPreview = document.getElementById('reg-custom-avatar-preview');
const regCustomIcon = document.getElementById('reg-custom-avatar-icon');
const regCustomInfo = document.getElementById('reg-custom-avatar-info');
const regAvatarError = document.getElementById('reg-avatar-error');
const btnClearRegAvatar = document.getElementById('btn-clear-reg-avatar');

function resetRegCustomAvatarUI() {
  pendingCustomAvatar = null;
  if (regAvatarFileInput) regAvatarFileInput.value = '';
  if (regCustomPreview) {
    regCustomPreview.src = '';
    regCustomPreview.classList.add('hidden');
  }
  regCustomIcon?.classList.remove('hidden');
  if (regCustomInfo) regCustomInfo.textContent = 'Selecciona una imagen JPG, PNG o WebP (se comprime automáticamente).';
  regAvatarError?.classList.add('hidden');
  btnClearRegAvatar?.classList.add('hidden');
}

regAvatarFileInput?.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;

  try {
    regAvatarError?.classList.add('hidden');
    if (regCustomInfo) regCustomInfo.textContent = 'Comprimiendo a WebP...';
    const compressed = await compressAvatarToWebP(file);
    pendingCustomAvatar = compressed;

    if (regCustomPreview) {
      regCustomPreview.src = compressed.previewUrl;
      regCustomPreview.classList.remove('hidden');
    }
    regCustomIcon?.classList.add('hidden');
    if (regCustomInfo) {
      regCustomInfo.textContent = `Foto lista en WebP (${compressed.sizeKB} KB)`;
    }
    btnClearRegAvatar?.classList.remove('hidden');
  } catch (err) {
    console.error('Error comprimiendo avatar:', err);
    resetRegCustomAvatarUI();
    showToast(err.message || 'No se pudo procesar la imagen.', 'error');
  }
});

btnClearRegAvatar?.addEventListener('click', () => {
  resetRegCustomAvatarUI();
});

// Botones de navegación dentro del modal y cerrar sesión
document.getElementById('btn-change-email-1')?.addEventListener('click', () => showStep('step-email'));
document.getElementById('btn-change-email-2')?.addEventListener('click', () => showStep('step-email'));
document.getElementById('btn-back-to-personal')?.addEventListener('click', () => showStep('step-reg-personal'));
document.getElementById('btn-back-to-avatar')?.addEventListener('click', () => showStep('step-reg-avatar'));
document.getElementById('btn-go-forgot')?.addEventListener('click', () => {
  document.getElementById('forgot-email').value = currentEmail;
  showStep('step-forgot');
});
document.getElementById('btn-back-to-login')?.addEventListener('click', () => showStep('step-login'));
document.getElementById('btn-logout')?.addEventListener('click', async () => {
  try {
    await signOut(auth);
    showToast('Sesión cerrada. Sigues viendo el feed público.', 'info');
  } catch (error) {
    console.error("Error al cerrar sesión:", error);
  }
});

// --------------------------------------------------------------------------
// ETAPA 1: VERIFICAR SI EL CORREO EXISTE EN FIREBASE AUTH
// --------------------------------------------------------------------------
formCheckEmail?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const emailInput = document.getElementById('input-check-email').value.trim();

  if (!emailInput) return alert("Por favor ingresa un correo válido.");

  currentEmail = emailInput;

  try {
    const signInMethods = await fetchSignInMethodsForEmail(auth, currentEmail);

    if (signInMethods.length > 0) {
      document.getElementById('display-login-email').textContent = currentEmail;
      showStep('step-login');
    } else {
      document.getElementById('display-reg-email').textContent = currentEmail;
      showStep('step-reg-personal');
    }
  } catch (error) {
    console.error("Error al verificar correo:", error);
    alert("Error al verificar el correo: " + error.message);
  }
});

// --------------------------------------------------------------------------
// ETAPA 2A: INICIAR SESIÓN
// --------------------------------------------------------------------------
formLogin?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const password = document.getElementById('login-password').value;

  try {
    await signInWithEmailAndPassword(auth, currentEmail, password);
    formLogin.reset();
  } catch (error) {
    console.error("Error al iniciar sesión:", error);
    alert("Contraseña incorrecta o error de acceso.");
  }
});

// Catálogo automático de colonias por Código Postal en el registro
const regCpLookup = bindPostalCodeLookup({
  cpInput: document.getElementById('reg-codigo-postal'),
  coloniaSelect: document.getElementById('reg-colonia-select'),
  coloniaSearchInput: document.getElementById('reg-colonia-search'),
  coloniaManualInput: document.getElementById('reg-colonia-manual'),
  statusEl: document.getElementById('reg-cp-status'),
  gpsButton: document.getElementById('btn-gps-reg')
});

// --------------------------------------------------------------------------
// ETAPA 2B-1: CAPTURAR DATOS PERSONALES (INCLUYE C.P., COLONIA Y DIRECCIÓN)
// --------------------------------------------------------------------------
formRegPersonal?.addEventListener('submit', (e) => {
  e.preventDefault();

  const nombres = document.getElementById('reg-nombres').value.trim();
  const apellidos = document.getElementById('reg-apellidos').value.trim();
  const username = document.getElementById('reg-username').value.trim();
  const edad = parseInt(document.getElementById('reg-edad').value, 10);
  const genero = document.getElementById('reg-genero').value;
  const codigoPostal = document.getElementById('reg-codigo-postal').value.trim();
  const colonia = regCpLookup.getColoniaValue();
  const direccion = document.getElementById('reg-direccion').value.trim();

  if (!nombres || !apellidos || !username || Number.isNaN(edad) || edad < 1 || edad > 120) {
    showToast('Completa tus nombres, apellidos, usuario y edad válida.', 'error');
    return;
  }
  if (!/^\d{5}$/.test(codigoPostal)) {
    showToast('Ingresa un Código Postal válido de 5 dígitos.', 'error');
    return;
  }
  if (!colonia) {
    showToast('Selecciona o escribe tu colonia para continuar.', 'error');
    return;
  }
  if (!direccion) {
    showToast('La dirección es obligatoria para completar el registro.', 'error');
    return;
  }

  registerData.nombres = nombres;
  registerData.apellidos = apellidos;
  registerData.username = username;
  registerData.edad = edad;
  registerData.genero = genero;
  registerData.codigoPostal = codigoPostal;
  registerData.colonia = colonia;
  registerData.direccion = direccion;

  showStep('step-reg-avatar');
});

// --------------------------------------------------------------------------
// ETAPA 2B-2: VALIDAR FOTO DE PERFIL OBLIGATORIA
// --------------------------------------------------------------------------
formRegAvatar?.addEventListener('submit', (e) => {
  e.preventDefault();

  if (!pendingCustomAvatar) {
    regAvatarError?.classList.remove('hidden');
    showToast('Debes subir una foto de perfil para continuar con el registro.', 'error');
    return;
  }

  regAvatarError?.classList.add('hidden');
  showStep('step-reg-final');
});

// --------------------------------------------------------------------------
// ETAPA 2B-3: CONTRASEÑA FINAL Y GUARDADO EN REALTIME DATABASE
// --------------------------------------------------------------------------
formRegFinal?.addEventListener('submit', async (e) => {
  e.preventDefault();

  const password = document.getElementById('reg-password').value;
  const passwordConfirm = document.getElementById('reg-password-confirm').value;
  const terms = document.getElementById('reg-terms').checked;

  if (!pendingCustomAvatar) {
    showStep('step-reg-avatar');
    regAvatarError?.classList.remove('hidden');
    showToast('Debes subir una foto de perfil antes de finalizar.', 'error');
    return;
  }
  if (password !== passwordConfirm) return alert("Las contraseñas no coinciden.");
  if (!terms) return alert("Debes aceptar los términos y condiciones.");

  const tieneMascotasRadio = document.querySelector('input[name="tieneMascotas"]:checked').value;
  const tieneExperienciaRadio = document.querySelector('input[name="tieneExperiencia"]:checked').value;

  registerData.cuenteMascotas = tieneMascotasRadio === "Si";
  registerData.experienciaAnimales = tieneExperienciaRadio === "Si";
  registerData.experienciaExplicacion = document.getElementById('reg-experiencia-desc').value.trim();

  const submitBtn = document.getElementById('btn-submit-register');
  if (submitBtn) submitBtn.disabled = true;

  try {
    // 1. Crear el usuario en Firebase Authentication
    const userCredential = await createUserWithEmailAndPassword(auth, currentEmail, password);
    const uid = userCredential.user.uid;

    // 2. Subir la foto de perfil obligatoria comprimida en WebP
    const uploaded = await uploadCompressedAvatar(uid, pendingCustomAvatar);
    const finalPhotoUrl = uploaded.url;

    // 3. Crear la estructura JSON para la Realtime Database
    const datosUsuario = {
      Nombres: registerData.nombres,
      Apellidos: registerData.apellidos,
      "Nombre de usuario": registerData.username,
      Correo: currentEmail,
      Genero: registerData.genero,
      Edad: registerData.edad,
      Codigo_Postal: registerData.codigoPostal,
      Colonia: registerData.colonia,
      Direccion: registerData.direccion,
      Foto_Perfil: finalPhotoUrl,
      Rol: "Persona Normal",
      Experiencia_Animales: registerData.experienciaAnimales,
      Experiencia_Explicacion: registerData.experienciaExplicacion,
      Cuente_Mascotas: registerData.cuenteMascotas,
      Hogar_Temporal: false,
      preferencias: typeof window.getGarraStoredPreferences === 'function'
        ? window.getGarraStoredPreferences()
        : { darkMode: false, accentColor: 'orange' }
    };

    // 4. Guardar bajo el nodo "Usuarios/UID_FIREBASE"
    await set(ref(db, `Usuarios/${uid}`), datosUsuario);
    formRegPersonal?.reset();
    formRegFinal?.reset();
    resetRegCustomAvatarUI();
    showToast("¡Cuenta creada exitosamente! Bienvenido a G.A.R.R.A.", "success");

  } catch (error) {
    console.error("Error al registrar:", error);
    alert("Error al completar el registro: " + error.message);
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
});

// --------------------------------------------------------------------------
// ETAPA 3: RECUPERACIÓN DE CONTRASEÑA
// --------------------------------------------------------------------------
formForgot?.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await sendPasswordResetEmail(auth, currentEmail);
    showToast("Se ha enviado un enlace de recuperación a tu correo.", "success");
    showStep('step-login');
  } catch (error) {
    alert("Error: " + error.message);
  }
});

// --------------------------------------------------------------------------
// AUXILIARES DE UI: ESTADO INVITADO VS USUARIO AUTENTICADO
// --------------------------------------------------------------------------
function syncThemeFromDbPreferences(preferencias) {
  const cleanPrefs = {
    darkMode: Boolean(preferencias?.darkMode),
    accentColor: preferencias?.accentColor || 'orange'
  };

  if (typeof window.applyGarraTheme === 'function') {
    window.applyGarraTheme(cleanPrefs, { persist: true });
    return cleanPrefs;
  }

  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    const local = raw ? JSON.parse(raw) : {};
    localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify({ ...local, preferencias: cleanPrefs }));
    document.documentElement.classList.toggle('dark', cleanPrefs.darkMode);
    document.documentElement.setAttribute('data-accent', cleanPrefs.accentColor);
  } catch (_) {}
  return cleanPrefs;
}

function setAuthUIState(isLoggedIn) {
  const guestHeader = document.getElementById('guest-auth-actions');
  const userHeader = document.getElementById('user-auth-actions');
  const profileDropdown = document.getElementById('dash-profile-dropdown');

  if (isLoggedIn) {
    guestHeader?.classList.add('hidden');
    guestHeader?.classList.remove('flex');
    userHeader?.classList.remove('hidden');
    userHeader?.classList.add('flex');
  } else {
    guestHeader?.classList.remove('hidden');
    guestHeader?.classList.add('flex');
    userHeader?.classList.add('hidden');
    userHeader?.classList.remove('flex');
    profileDropdown?.classList.add('hidden');

    updateUserRoleBadge('');

    const toggleFoster = document.getElementById('dash-toggle-foster');
    if (toggleFoster) toggleFoster.checked = false;

    const avatarImg = document.getElementById('dash-user-avatar');
    const iconDefault = document.getElementById('dash-user-icon');
    if (avatarImg) {
      avatarImg.src = '';
      avatarImg.classList.add('hidden');
    }
    iconDefault?.classList.remove('hidden');
  }
}

// --------------------------------------------------------------------------
// ETAPA 4: OBSERVADOR DE SESIÓN ACTIVA (El feed siempre queda visible)
// --------------------------------------------------------------------------
onAuthStateChanged(auth, async (user) => {
  if (user) {
    setAuthUIState(true);

    try {
      const snapshot = await get(ref(db, `Usuarios/${user.uid}`));
      if (snapshot.exists()) {
        const data = snapshot.val();

        // Bloquear acceso a cuentas baneadas por el Administrador
        if (data.Baneado) {
          pendingAction = null;
          closeAuthModal();
          await signOut(auth);
          const motivo = data.Motivo_Baneo ? ` Motivo: ${data.Motivo_Baneo}` : '';
          showToast(`Tu cuenta ha sido suspendida por un administrador.${motivo}`, 'error');
          return;
        }

        const fullName = `${data.Nombres || ''} ${data.Apellidos || ''}`.trim();
        const nameEl = document.getElementById('dash-user-name');
        const emailEl = document.getElementById('dash-user-email');
        if (nameEl) nameEl.textContent = fullName || 'Vecino';
        if (emailEl) emailEl.textContent = data.Correo || user.email || '';

        // Mostrar rol SOLO si es Veterinaria o Refugio
        updateUserRoleBadge(data.Rol);

        const avatarImg = document.getElementById('dash-user-avatar');
        const iconDefault = document.getElementById('dash-user-icon');

        if (data.Foto_Perfil && data.Foto_Perfil !== 'huella' && avatarImg && iconDefault) {
          avatarImg.src = data.Foto_Perfil;
          avatarImg.classList.remove('hidden');
          iconDefault.classList.add('hidden');
        }

        const toggleFoster = document.getElementById('dash-toggle-foster');
        if (toggleFoster) {
          toggleFoster.checked = Boolean(data.Hogar_Temporal ?? data.Hogar_Transito);
        }

        if (data.preferencias && (typeof data.preferencias.accentColor === 'string' || typeof data.preferencias.darkMode === 'boolean')) {
          // La nube (Firebase) es la fuente de verdad al iniciar sesión en cualquier navegador
          syncThemeFromDbPreferences(data.preferencias);
        } else {
          // Si la cuenta antigua aún no tenía preferencias en Firebase, guardar las locales actuales
          const initialPrefs = typeof window.getGarraStoredPreferences === 'function'
            ? window.getGarraStoredPreferences()
            : { darkMode: false, accentColor: 'orange' };
          syncThemeFromDbPreferences(initialPrefs);
          update(ref(db, `Usuarios/${user.uid}/preferencias`), initialPrefs).catch(() => {});
        }

        document.dispatchEvent(new CustomEvent('garra-user-loaded', {
          detail: { uid: user.uid, data }
        }));
      } else if (user.email) {
        const emailEl = document.getElementById('dash-user-email');
        if (emailEl) emailEl.textContent = user.email;
        updateUserRoleBadge('');
        document.dispatchEvent(new CustomEvent('garra-user-loaded', {
          detail: { uid: user.uid, data: null }
        }));
      }
    } catch (err) {
      console.error("Error leyendo datos del usuario:", err);
    }

    closeAuthModal();

    // Ejecutar automáticamente la acción que el usuario había intentado antes de iniciar sesión
    if (pendingAction) {
      const actionToRun = pendingAction;
      pendingAction = null;
      actionToRun();
    }
  } else {
    setAuthUIState(false);
    document.dispatchEvent(new CustomEvent('garra-user-loaded', {
      detail: { uid: null, data: null }
    }));

    if (!handledLoginQueryParam) {
      handledLoginQueryParam = true;
      const params = new URLSearchParams(window.location.search);
      if (params.get('login') === '1') {
        openAuthModal('Inicia sesión para acceder a esta sección.');
        params.delete('login');
        const cleanUrl = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ''}${window.location.hash}`;
        window.history.replaceState({}, '', cleanUrl);
      }
    }
  }
});
