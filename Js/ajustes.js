/* ==========================================================================
   Lógica de Ajustes y Mi Perfil — G.A.R.R.A
   Conectado a Firebase Authentication, Realtime Database y Storage (WebP).
   En ajustes.html también funciona para invitados usando localStorage.
   ========================================================================== */

import { auth, db } from './firebase-config.js';
import {
  onAuthStateChanged,
  EmailAuthProvider,
  reauthenticateWithCredential,
  updatePassword,
  deleteUser
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js";
import {
  ref,
  get,
  update,
  remove
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-database.js";
import { compressAvatarToWebP, uploadCompressedAvatar, compressPhotoToWebP, uploadCompressedImage } from './image-utils.js';
import { bindPostalCodeLookup } from './cp-lookup.js';

const STORAGE_KEY = 'huellas_ajustes_demo';

const ACCENT_LABELS = {
  orange: 'Naranja G.A.R.R.A',
  blue: 'Azul Cielo',
  green: 'Verde Parque',
  purple: 'Morado Comunidad',
};

const DEFAULT_USER_DATA = {
  Nombres: '',
  Apellidos: '',
  'Nombre de usuario': '',
  Correo: '',
  Genero: '',
  Edad: '',
  Codigo_Postal: '',
  Colonia: '',
  Direccion: '',
  Foto_Perfil: '',
  Biografia: '',
  Cuente_Mascotas: false,
  Experiencia_Animales: false,
  Experiencia_Explicacion: '',
  Hogar_Transito: false,
  Hogar_Temporal: false,
  preferencias: {
    darkMode: false,
    accentColor: 'orange',
  },
  alertas: {
    colonia: '',
    radioMetros: 2500,
    extravios: true,
    adopciones: true,
    mensajes: true,
    correo: false,
  },
  privacidad: {
    telefono: '',
    mostrarCorreo: true,
    mostrarTelefono: false,
    soloChatInterno: false,
    ocultarEdadGenero: false,
    bloqueados: [],
  },
};

let currentUser = null;
let pendingCustomAvatar = null;
let perfilCpLookup = null;
let vetClinicPhotos = [];
let userState = loadLocalSettings();

/* ========================================================================
   CAPA DE PERSISTENCIA (FIREBASE REALTIME DB + LOCALSTORAGE PARA TEMA)
   ======================================================================== */

function cloneDefaults() {
  return JSON.parse(JSON.stringify(DEFAULT_USER_DATA));
}

function persistLocalThemeAndAlerts() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const existing = raw ? JSON.parse(raw) : {};
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        ...existing,
        preferencias: userState.preferencias,
        alertas: userState.alertas,
      })
    );
  } catch (_) {
    // Ignorar errores de almacenamiento local
  }
}

function loadLocalSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return cloneDefaults();
    const parsed = JSON.parse(raw);
    const base = cloneDefaults();
    return {
      ...base,
      preferencias: { ...base.preferencias, ...(parsed.preferencias || {}) },
      alertas: { ...base.alertas, ...(parsed.alertas || {}) },
    };
  } catch (_) {
    return cloneDefaults();
  }
}

function mergeUserDataFromDb(dbData, authUser) {
  const base = cloneDefaults();
  const local = loadLocalSettings();
  const data = dbData || {};
  const hogarActivo = Boolean(data.Hogar_Temporal ?? data.Hogar_Transito);

  const hasDbPrefs = Boolean(
    data.preferencias
    && (typeof data.preferencias.accentColor === 'string' || typeof data.preferencias.darkMode === 'boolean')
  );

  return {
    ...base,
    ...data,
    Correo: authUser?.email || data.Correo || '',
    Hogar_Transito: hogarActivo,
    Hogar_Temporal: hogarActivo,
    preferencias: hasDbPrefs
      ? { ...base.preferencias, ...data.preferencias }
      : { ...base.preferencias, ...local.preferencias },
    alertas: data.alertas
      ? { ...base.alertas, ...data.alertas }
      : { ...base.alertas, ...local.alertas },
    privacidad: {
      ...base.privacidad,
      ...(data.privacidad || {}),
      bloqueados: Array.isArray(data.privacidad?.bloqueados)
        ? data.privacidad.bloqueados
        : [],
    },
  };
}

function formatFirebaseAuthError(error) {
  const code = error?.code || '';
  switch (code) {
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
    case 'auth/invalid-login-credentials':
      return 'La contraseña actual es incorrecta.';
    case 'auth/email-already-in-use':
      return 'Ese correo ya está registrado en otra cuenta.';
    case 'auth/invalid-email':
      return 'El formato del correo electrónico no es válido.';
    case 'auth/weak-password':
      return 'La nueva contraseña es muy débil (mínimo 6 caracteres).';
    case 'auth/too-many-requests':
      return 'Demasiados intentos fallidos. Espera unos minutos e intenta de nuevo.';
    case 'auth/requires-recent-login':
      return 'Por seguridad, vuelve a iniciar sesión e intenta de nuevo.';
    default:
      return error?.message || 'Ocurrió un error al comunicarse con Firebase.';
  }
}

async function savePreferencias(preferencias) {
  userState.preferencias = { ...userState.preferencias, ...preferencias };
  persistLocalThemeAndAlerts();

  const activeUser = auth.currentUser || currentUser;
  if (activeUser) {
    try {
      await update(ref(db, `Usuarios/${activeUser.uid}/preferencias`), {
        darkMode: Boolean(userState.preferencias.darkMode),
        accentColor: userState.preferencias.accentColor || 'orange'
      });
    } catch (err) {
      console.error('Error guardando preferencias en DB:', err);
      showToast('El tema se aplicó aquí, pero Firebase no permitió guardarlo en tu cuenta (revisa las reglas).', 'error');
    }
  }
}

async function savePerfilPublico(payload) {
  if (!currentUser) {
    throw new Error('Debes iniciar sesión para guardar tu perfil.');
  }
  await update(ref(db, `Usuarios/${currentUser.uid}`), payload);
  Object.assign(userState, payload);
}

async function savePerfilAnimalista(payload) {
  if (!currentUser) {
    throw new Error('Debes iniciar sesión para guardar tu perfil animalista.');
  }
  const dbPayload = {
    ...payload,
    Hogar_Temporal: Boolean(payload.Hogar_Transito),
  };
  await update(ref(db, `Usuarios/${currentUser.uid}`), dbPayload);
  Object.assign(userState, dbPayload);
}

async function saveAlertas(payload) {
  userState.alertas = { ...userState.alertas, ...payload };
  persistLocalThemeAndAlerts();

  if (currentUser) {
    await update(ref(db, `Usuarios/${currentUser.uid}/alertas`), userState.alertas);
  }
}

async function savePrivacidad(payload) {
  if (!currentUser) {
    throw new Error('Debes iniciar sesión para guardar tu privacidad.');
  }
  userState.privacidad = { ...userState.privacidad, ...payload };
  await update(ref(db, `Usuarios/${currentUser.uid}/privacidad`), userState.privacidad);
}

async function reauthenticateCurrentUser(currentPassword) {
  if (!currentUser || !currentUser.email) {
    throw new Error('No hay una sesión activa con correo y contraseña.');
  }
  const credential = EmailAuthProvider.credential(currentUser.email, currentPassword);
  await reauthenticateWithCredential(currentUser, credential);
}

async function updatePasswordRequest(currentPassword, newPassword) {
  await reauthenticateCurrentUser(currentPassword);
  await updatePassword(currentUser, newPassword);
}

async function deleteAccountRequest(currentPassword) {
  await reauthenticateCurrentUser(currentPassword);
  const uid = currentUser.uid;
  await remove(ref(db, `Usuarios/${uid}`));
  try {
    await remove(ref(db, `Aliados/${uid}`));
  } catch (_) {
    // Puede no existir nodo de Aliados
  }
  await deleteUser(currentUser);
  localStorage.removeItem(STORAGE_KEY);
  userState = cloneDefaults();
}

/* ========================================================================
   UTILIDADES DE INTERFAZ (TOASTS, SWITCHES, VALIDACIONES)
   ======================================================================== */

function showToast(message, type = 'success') {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const palette = {
    success: 'bg-slate-900 dark:bg-slate-800 text-white border-emerald-500/60',
    info: 'bg-slate-900 dark:bg-slate-800 text-white border-brand-500/60',
    error: 'bg-red-600 text-white border-red-400',
  };
  const icons = {
    success: 'fa-circle-check text-emerald-400',
    info: 'fa-circle-info text-brand-400',
    error: 'fa-circle-exclamation text-white',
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
  }, 3500);
}

function setSwitchState(buttonEl, knobEl, isActive, activeClass = 'bg-brand-500') {
  if (!buttonEl || !knobEl) return;
  buttonEl.setAttribute('aria-checked', String(isActive));
  buttonEl.classList.toggle(activeClass, isActive);
  buttonEl.classList.toggle('bg-slate-300', !isActive);
  buttonEl.classList.toggle('dark:bg-slate-700', !isActive);
  knobEl.classList.toggle('translate-x-6', isActive);
  knobEl.classList.toggle('translate-x-0', !isActive);
}

function setFieldValidity(inputEl, feedbackEl, isValid, message) {
  if (!inputEl || !feedbackEl) return;
  inputEl.classList.toggle('border-red-400', !isValid);
  inputEl.classList.toggle('focus:border-red-500', !isValid);
  inputEl.classList.toggle('border-emerald-400', isValid);
  feedbackEl.textContent = message;
  feedbackEl.classList.remove('hidden', 'text-slate-500', 'dark:text-slate-400', 'text-red-500', 'text-emerald-600', 'dark:text-emerald-400');
  feedbackEl.classList.add(isValid ? 'text-emerald-600' : 'text-red-500');
  if (isValid) feedbackEl.classList.add('dark:text-emerald-400');
}

/* ========================================================================
   MOTOR DE TEMA (MODO CLARO / OSCURO Y COLOR DE ACENTO)
   ======================================================================== */

function applyTheme(darkMode, accentColor) {
  const root = document.documentElement;
  const validAccent = ACCENT_LABELS[accentColor] ? accentColor : 'orange';

  root.classList.toggle('dark', Boolean(darkMode));
  root.setAttribute('data-accent', validAccent);

  const darkToggle = document.getElementById('toggle-dark-mode');
  const darkKnob = document.getElementById('toggle-dark-knob');
  const darkIcon = document.getElementById('dark-mode-icon');
  const darkLabel = document.getElementById('dark-mode-label');

  setSwitchState(darkToggle, darkKnob, Boolean(darkMode));

  if (darkIcon) {
    darkIcon.className = darkMode ? 'fas fa-moon text-base' : 'fas fa-sun text-base';
  }
  if (darkLabel) {
    darkLabel.textContent = darkMode ? 'Modo Oscuro activo' : 'Modo Claro activo';
  }

  const accentLabel = document.getElementById('accent-name-label');
  if (accentLabel) {
    accentLabel.textContent = ACCENT_LABELS[validAccent];
  }

  const ringClasses = {
    orange: 'ring-orange-500',
    blue: 'ring-blue-500',
    green: 'ring-green-500',
    purple: 'ring-purple-500',
  };

  document.querySelectorAll('[data-accent-btn]').forEach((btn) => {
    const btnAccent = btn.getAttribute('data-accent-btn');
    const isSelected = btnAccent === validAccent;
    const checkIcon = btn.querySelector('i');

    btn.setAttribute('aria-pressed', String(isSelected));
    Object.values(ringClasses).forEach((cls) => btn.classList.remove(cls));
    btn.classList.toggle('ring-2', isSelected);
    if (isSelected && ringClasses[btnAccent]) {
      btn.classList.add(ringClasses[btnAccent]);
    }
    if (checkIcon) {
      checkIcon.classList.toggle('hidden', !isSelected);
    }
  });
}

/* ========================================================================
   SINCRONIZACIÓN DE HEADER, FORMULARIOS, AVATAR PERSONALIZADO Y LISTAS
   ======================================================================== */

function updateHeaderPreview(avatarValue, nombres, apellidos, username) {
  const imgEl = document.getElementById('header-avatar-img');
  const iconEl = document.getElementById('header-avatar-icon');
  const nameEl = document.getElementById('header-display-name');
  const userEl = document.getElementById('header-username');

  if (nameEl) {
    const fullName = `${nombres || ''} ${apellidos || ''}`.trim();
    nameEl.textContent = fullName || 'Vecino';
  }
  if (userEl) {
    userEl.textContent = `@${(username || 'vecino').replace(/^@/, '')}`;
  }

  if (imgEl && iconEl) {
    if (avatarValue && avatarValue !== 'huella') {
      imgEl.src = avatarValue;
      imgEl.classList.remove('hidden');
      iconEl.classList.add('hidden');
      imgEl.onerror = () => {
        imgEl.classList.add('hidden');
        iconEl.classList.remove('hidden');
      };
    } else {
      imgEl.classList.add('hidden');
      iconEl.classList.remove('hidden');
    }
  }
}

function showPerfilCustomAvatarPreview(srcUrl, infoText, showCancelBtn = false) {
  const preview = document.getElementById('perfil-custom-avatar-preview');
  const icon = document.getElementById('perfil-custom-avatar-icon');
  const info = document.getElementById('perfil-custom-avatar-info');
  const clearBtn = document.getElementById('btn-clear-perfil-avatar');

  if (preview && icon) {
    if (srcUrl && srcUrl !== 'huella') {
      preview.src = srcUrl;
      preview.classList.remove('hidden');
      icon.classList.add('hidden');
    } else {
      preview.src = '';
      preview.classList.add('hidden');
      icon.classList.remove('hidden');
    }
  }
  if (info && infoText) info.textContent = infoText;
  if (clearBtn) clearBtn.classList.toggle('hidden', !showCancelBtn);
}

function updateRangeDisplay(meters) {
  const rangeInput = document.getElementById('range-radio');
  const display = document.getElementById('radio-display');
  const numeric = Number(meters) || 2500;
  const min = 500;
  const max = 5000;
  const percent = ((numeric - min) / (max - min)) * 100;

  if (rangeInput) {
    rangeInput.style.setProperty('--range-progress', `${percent}%`);
  }
  if (display) {
    display.textContent = numeric >= 1000
      ? `${Number((numeric / 1000).toFixed(2))} km`
      : `${numeric} m`;
  }
}

function updateExperienceVisibility(show) {
  const wrapper = document.getElementById('wrapper-experiencia-ajustes');
  if (!wrapper) return;
  wrapper.classList.toggle('hidden', !show);
}

function updateHogarTransitoUI(isAvailable) {
  const toggleBtn = document.getElementById('toggle-hogar-transito');
  const knob = document.getElementById('toggle-hogar-knob');
  const badge = document.getElementById('hogar-transito-badge');

  setSwitchState(toggleBtn, knob, Boolean(isAvailable));

  if (badge) {
    badge.textContent = isAvailable ? 'Disponible' : 'No disponible';
    badge.className = isAvailable
      ? 'text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
      : 'text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300';
  }
}

function syncSoloChatState(soloChat) {
  const chkCorreo = document.getElementById('chk-mostrar-correo');
  const chkTelefono = document.getElementById('chk-mostrar-telefono');
  const note = document.getElementById('solo-chat-note');

  [chkCorreo, chkTelefono].forEach((chk) => {
    if (!chk) return;
    chk.disabled = soloChat;
    if (soloChat) chk.checked = false;
    const parentLabel = chk.closest('label');
    if (parentLabel) {
      parentLabel.classList.toggle('opacity-50', soloChat);
      parentLabel.classList.toggle('cursor-not-allowed', soloChat);
    }
  });

  if (note) {
    note.classList.toggle('hidden', !soloChat);
  }
}

function renderBlockedUsers() {
  const listEl = document.getElementById('lista-bloqueados');
  const emptyEl = document.getElementById('bloqueados-empty');
  if (!listEl || !emptyEl) return;

  listEl.innerHTML = '';
  const bloqueados = userState.privacidad?.bloqueados || [];

  if (bloqueados.length === 0) {
    emptyEl.classList.remove('hidden');
    return;
  }

  emptyEl.classList.add('hidden');

  bloqueados.forEach((person) => {
    const li = document.createElement('li');
    li.className = 'flex items-center justify-between gap-3 p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700';

    const info = document.createElement('div');
    info.className = 'flex items-center gap-2.5 min-w-0';

    const avatar = document.createElement('div');
    avatar.className = 'w-8 h-8 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500 flex items-center justify-center shrink-0';
    const icon = document.createElement('i');
    icon.className = 'fas fa-user-slash text-xs';
    avatar.appendChild(icon);

    const textBox = document.createElement('div');
    textBox.className = 'min-w-0';
    const nameP = document.createElement('p');
    nameP.className = 'text-xs font-bold text-slate-800 dark:text-slate-100 truncate';
    nameP.textContent = person.nombre;
    const userP = document.createElement('p');
    userP.className = 'text-[11px] text-slate-500 dark:text-slate-400 truncate';
    userP.textContent = `@${person.username}`;

    textBox.appendChild(nameP);
    textBox.appendChild(userP);
    info.appendChild(avatar);
    info.appendChild(textBox);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'shrink-0 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-bold text-slate-600 dark:text-slate-300 hover:border-brand-500 hover:text-brand-600 dark:hover:text-brand-400 transition-colors';
    btn.textContent = 'Desbloquear';
    btn.addEventListener('click', async () => {
      try {
        const updatedList = userState.privacidad.bloqueados.filter((item) => item.id !== person.id);
        await savePrivacidad({ bloqueados: updatedList });
        renderBlockedUsers();
        showToast(`Se desbloqueó a @${person.username}.`, 'info');
      } catch (err) {
        showToast(formatFirebaseAuthError(err), 'error');
      }
    });

    li.appendChild(info);
    li.appendChild(btn);
    listEl.appendChild(li);
  });
}

function populateFormsFromState() {
  const setValue = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.value = val;
  };
  const setChecked = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.checked = Boolean(val);
  };

  // 1. Apariencia
  applyTheme(userState.preferencias.darkMode, userState.preferencias.accentColor);

  // 2. Perfil Público (mi-perfil.html)
  if (userState.Foto_Perfil && userState.Foto_Perfil !== 'huella') {
    showPerfilCustomAvatarPreview(
      userState.Foto_Perfil,
      'Foto actual activa. Puedes subir una nueva imagen (se comprime a WebP).',
      false
    );
  } else {
    showPerfilCustomAvatarPreview(
      '',
      'Sube tu foto de perfil (se recorta y comprime automáticamente a WebP).',
      false
    );
  }

  setValue('input-nombres', userState.Nombres || '');
  setValue('input-apellidos', userState.Apellidos || '');
  setValue('input-username', userState['Nombre de usuario'] || '');
  setValue('input-edad', userState.Edad || '');
  setValue('select-genero', userState.Genero || '');
  setValue('input-codigo-postal', userState.Codigo_Postal || '');
  setValue('input-direccion', userState.Direccion || '');
  if (perfilCpLookup && userState.Codigo_Postal) {
    perfilCpLookup.loadForCP(userState.Codigo_Postal, userState.Colonia || '');
  }

  const bioEl = document.getElementById('input-biografia');
  const bioCount = document.getElementById('bio-char-count');
  if (bioEl) {
    bioEl.value = userState.Biografia || '';
    if (bioCount) bioCount.textContent = `${bioEl.value.length} / 220`;
  }

  updateHeaderPreview(
    userState.Foto_Perfil,
    userState.Nombres,
    userState.Apellidos,
    userState['Nombre de usuario']
  );

  // 3. Perfil Animalista (mi-perfil.html)
  const mascotVal = userState.Cuente_Mascotas ? 'Si' : 'No';
  const mascotRadio = document.querySelector(`input[name="cuenteMascotas"][value="${mascotVal}"]`);
  if (mascotRadio) mascotRadio.checked = true;

  const expVal = userState.Experiencia_Animales ? 'Si' : 'No';
  const expRadio = document.querySelector(`input[name="experienciaAnimales"][value="${expVal}"]`);
  if (expRadio) expRadio.checked = true;

  setValue('input-experiencia-desc', userState.Experiencia_Explicacion || '');
  updateExperienceVisibility(Boolean(userState.Experiencia_Animales));
  updateHogarTransitoUI(Boolean(userState.Hogar_Transito));

  // 4. Alertas y Ubicación (ajustes.html)
  setValue('input-colonia', userState.alertas.colonia || '');
  const rangeInput = document.getElementById('range-radio');
  if (rangeInput) {
    rangeInput.value = userState.alertas.radioMetros || 2500;
    updateRangeDisplay(rangeInput.value);
  }
  setChecked('chk-notif-extravios', userState.alertas.extravios);
  setChecked('chk-notif-adopciones', userState.alertas.adopciones);
  setChecked('chk-notif-mensajes', userState.alertas.mensajes);
  setChecked('chk-notif-correo', userState.alertas.correo);

  // 5. Privacidad y Contacto (mi-perfil.html)
  setValue('input-telefono', userState.privacidad.telefono || '');
  setChecked('chk-mostrar-correo', userState.privacidad.mostrarCorreo);
  setChecked('chk-mostrar-telefono', userState.privacidad.mostrarTelefono);
  setChecked('chk-solo-chat', userState.privacidad.soloChatInterno);
  setChecked('chk-ocultar-edad-genero', userState.privacidad.ocultarEdadGenero);
  syncSoloChatState(Boolean(userState.privacidad.soloChatInterno));
  renderBlockedUsers();

  // 6. Cuenta y Seguridad (mi-perfil.html)
  const emailDisplay = document.getElementById('current-email-display');
  if (emailDisplay) {
    emailDisplay.textContent = userState.Correo || currentUser?.email || 'sin-correo@ejemplo.com';
  }
}

/* ========================================================================
   VALIDACIONES EN TIEMPO REAL
   ======================================================================== */

function validateUsername(value) {
  const input = document.getElementById('input-username');
  const feedback = document.getElementById('username-feedback');
  const icon = document.getElementById('username-status-icon');
  const trimmed = value.trim();
  const regex = /^[a-zA-Z0-9_]{3,20}$/;

  if (!trimmed) {
    setFieldValidity(input, feedback, false, 'El nombre de usuario es obligatorio.');
    if (icon) icon.innerHTML = '<i class="fas fa-circle-xmark text-red-500"></i>';
    return false;
  }

  if (!regex.test(trimmed)) {
    setFieldValidity(input, feedback, false, 'Usa de 3 a 20 caracteres: solo letras, números o guion bajo (sin espacios).');
    if (icon) icon.innerHTML = '<i class="fas fa-circle-xmark text-red-500"></i>';
    return false;
  }

  setFieldValidity(input, feedback, true, 'Nombre de usuario válido.');
  if (icon) icon.innerHTML = '<i class="fas fa-circle-check text-emerald-500"></i>';
  return true;
}

function validateAge(value) {
  const input = document.getElementById('input-edad');
  const feedback = document.getElementById('edad-feedback');
  const age = Number(value);

  if (!value || Number.isNaN(age) || age < 13 || age > 120) {
    setFieldValidity(input, feedback, false, 'Ingresa una edad válida (entre 13 y 120 años).');
    return false;
  }

  input?.classList.remove('border-red-400', 'focus:border-red-500');
  input?.classList.add('border-emerald-400');
  feedback?.classList.add('hidden');
  return true;
}

function validateCodigoPostal(value) {
  const input = document.getElementById('input-codigo-postal');
  const feedback = document.getElementById('cp-feedback');
  const trimmed = String(value || '').trim();

  if (!/^\d{5}$/.test(trimmed)) {
    setFieldValidity(input, feedback, false, 'Ingresa un Código Postal válido de 5 dígitos.');
    return false;
  }

  input?.classList.remove('border-red-400', 'focus:border-red-500');
  input?.classList.add('border-emerald-400');
  feedback?.classList.add('hidden');
  return true;
}

function validatePhone(value) {
  const input = document.getElementById('input-telefono');
  const feedback = document.getElementById('telefono-feedback');
  const trimmed = value.trim();

  if (!trimmed) {
    input?.classList.remove('border-red-400', 'border-emerald-400');
    if (feedback) {
      feedback.textContent = '10 dígitos sin espacios ni guiones si deseas mostrarlo.';
      feedback.className = 'text-[11px] text-slate-500 dark:text-slate-400 mt-1';
    }
    return true;
  }

  const isValid = /^\d{10}$/.test(trimmed);
  setFieldValidity(
    input,
    feedback,
    isValid,
    isValid ? 'Número de 10 dígitos válido.' : 'Ingresa exactamente 10 dígitos numéricos.'
  );
  return isValid;
}

function updatePasswordStrength(pwd) {
  const bar = document.getElementById('password-strength-bar');
  const text = document.getElementById('password-strength-text');
  if (!bar || !text) return;

  if (!pwd) {
    bar.style.width = '0%';
    bar.className = 'h-full w-0 bg-slate-400 transition-all duration-300';
    text.textContent = 'Sin clave';
    text.className = 'text-[10px] font-semibold text-slate-400';
    return;
  }

  let score = 0;
  if (pwd.length >= 6) score += 1;
  if (pwd.length >= 10) score += 1;
  if (/[A-Z]/.test(pwd) && /[0-9]/.test(pwd)) score += 1;
  if (/[^A-Za-z0-9]/.test(pwd)) score += 1;

  const levels = [
    { width: '25%', color: 'bg-red-500', label: 'Muy débil', textCls: 'text-red-500' },
    { width: '50%', color: 'bg-amber-500', label: 'Aceptable', textCls: 'text-amber-500' },
    { width: '75%', color: 'bg-blue-500', label: 'Buena', textCls: 'text-blue-500' },
    { width: '100%', color: 'bg-emerald-500', label: 'Fuerte', textCls: 'text-emerald-500' },
  ];
  const current = levels[Math.max(0, score - 1)];
  bar.style.width = current.width;
  bar.className = `h-full ${current.color} transition-all duration-300`;
  text.textContent = current.label;
  text.className = `text-[10px] font-bold ${current.textCls}`;
}

function validatePasswordMatch() {
  const pwd = document.getElementById('input-new-password')?.value || '';
  const confirm = document.getElementById('input-confirm-password')?.value || '';
  const feedback = document.getElementById('password-match-feedback');
  if (!feedback) return true;

  if (!confirm) {
    feedback.classList.add('hidden');
    return false;
  }

  const matches = pwd === confirm;
  feedback.textContent = matches ? 'Las contraseñas coinciden.' : 'Las contraseñas no coinciden.';
  feedback.className = `text-[11px] mt-1 font-semibold ${matches ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-500'}`;
  return matches;
}

/* ========================================================================
   NAVEGACIÓN POR APARTADOS (UN SOLO PANEL VISIBLE A LA VEZ)
   ======================================================================== */

function showSettingsPanel(targetId) {
  const sections = document.querySelectorAll('.settings-section');
  if (sections.length === 0) return;

  let resolvedId = targetId;
  const targetExists = resolvedId && document.getElementById(resolvedId);
  if (!targetExists) {
    resolvedId = sections[0].id;
  }

  sections.forEach((sec) => {
    const isTarget = sec.id === resolvedId;
    sec.classList.toggle('hidden', !isTarget);
    if (isTarget) {
      sec.scrollTop = 0;
    }
  });

  document.querySelectorAll('[data-nav-target]').forEach((link) => {
    const isMatch = link.getAttribute('data-nav-target') === resolvedId;
    link.classList.toggle('active', isMatch);
  });

  if (resolvedId && window.location.hash !== `#${resolvedId}`) {
    window.history.replaceState(null, '', `#${resolvedId}`);
  }
}

function setupNavigationObserver() {
  const sections = document.querySelectorAll('.settings-section');
  if (sections.length === 0) return;

  document.querySelectorAll('[data-nav-target]').forEach((link) => {
    link.addEventListener('click', (e) => {
      e.preventDefault();
      const targetId = link.getAttribute('data-nav-target');
      if (targetId) showSettingsPanel(targetId);
    });
  });

  const initialHash = window.location.hash.replace(/^#/, '');
  showSettingsPanel(initialHash || sections[0].id);
}

/* ========================================================================
   MODAL DE DOBLE CONFIRMACIÓN PARA ELIMINAR CUENTA
   ======================================================================== */

function setupDeleteModal() {
  const modal = document.getElementById('modal-delete-account');
  if (!modal) return;
  const step1 = document.getElementById('delete-step-1');
  const step2 = document.getElementById('delete-step-2');
  const confirmInput = document.getElementById('input-confirm-delete');
  const pwdInput = document.getElementById('input-delete-password');
  const btnFinal = document.getElementById('btn-confirm-delete-final');

  function resetAndCloseModal() {
    modal.classList.add('hidden');
    modal.classList.remove('flex');
    step1.classList.remove('hidden');
    step2.classList.add('hidden');
    confirmInput.value = '';
    pwdInput.value = '';
    btnFinal.disabled = true;
  }

  function openModal() {
    modal.classList.remove('hidden');
    modal.classList.add('flex');
    step1.classList.remove('hidden');
    step2.classList.add('hidden');
  }

  function checkStep2Ready() {
    const textOk = confirmInput.value.trim() === 'ELIMINAR';
    const pwdOk = pwdInput.value.length > 0;
    btnFinal.disabled = !(textOk && pwdOk);
  }

  document.getElementById('btn-open-delete-modal')?.addEventListener('click', openModal);
  document.getElementById('btn-close-delete-modal')?.addEventListener('click', resetAndCloseModal);
  document.getElementById('btn-cancel-delete-1')?.addEventListener('click', resetAndCloseModal);

  document.getElementById('btn-delete-next')?.addEventListener('click', () => {
    step1.classList.add('hidden');
    step2.classList.remove('hidden');
    confirmInput.focus();
  });

  document.getElementById('btn-delete-back')?.addEventListener('click', () => {
    step2.classList.add('hidden');
    step1.classList.remove('hidden');
  });

  confirmInput?.addEventListener('input', checkStep2Ready);
  pwdInput?.addEventListener('input', checkStep2Ready);

  btnFinal?.addEventListener('click', async () => {
    if (confirmInput.value.trim() !== 'ELIMINAR' || !pwdInput.value) return;
    btnFinal.disabled = true;
    try {
      await deleteAccountRequest(pwdInput.value);
      resetAndCloseModal();
      showToast('Tu cuenta ha sido eliminada definitivamente.', 'info');
      setTimeout(() => {
        window.location.href = 'index.html';
      }, 1200);
    } catch (err) {
      console.error('Error al eliminar cuenta:', err);
      showToast(formatFirebaseAuthError(err), 'error');
      checkStep2Ready();
    }
  });

  modal.addEventListener('click', (e) => {
    if (e.target === modal) resetAndCloseModal();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.classList.contains('hidden')) {
      resetAndCloseModal();
    }
  });
}

/* ========================================================================
   INICIALIZACIÓN Y EVENTOS DE FORMULARIOS
   ======================================================================== */

function renderVetClinicPhotos() {
  const card = document.getElementById('vet-clinic-photos-card');
  const grid = document.getElementById('vet-clinic-photos-grid');
  const empty = document.getElementById('vet-clinic-photos-empty');
  if (!card || !grid) return;

  const isVet = String(userState?.Rol || '').toLowerCase().includes('veterinaria');
  card.classList.toggle('hidden', !isVet);
  if (!isVet) return;

  if (vetClinicPhotos.length === 0) {
    grid.innerHTML = '';
    empty?.classList.remove('hidden');
    return;
  }

  empty?.classList.add('hidden');
  grid.innerHTML = vetClinicPhotos
    .map((url, idx) => `
      <div class="relative group h-28 rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800">
        <img src="${url.replaceAll('"', '&quot;')}" alt="Foto de clínica ${idx + 1}" class="w-full h-full object-cover" />
        <button type="button" data-delete-clinic-photo="${idx}" title="Eliminar foto" class="absolute top-2 right-2 w-7 h-7 rounded-full bg-red-600/90 hover:bg-red-700 text-white text-[11px] flex items-center justify-center shadow transition">
          <i class="fas fa-trash"></i>
        </button>
      </div>
    `)
    .join('');
}

async function loadVetClinicPhotos(uid) {
  const card = document.getElementById('vet-clinic-photos-card');
  if (!card || !uid) return;
  const isVet = String(userState?.Rol || '').toLowerCase().includes('veterinaria');
  if (!isVet) {
    vetClinicPhotos = [];
    renderVetClinicPhotos();
    return;
  }
  try {
    const snap = await get(ref(db, `Aliados/${uid}/fotosClinica`));
    vetClinicPhotos = snap.exists() && Array.isArray(snap.val()) ? snap.val().filter(Boolean) : [];
  } catch (_) {
    vetClinicPhotos = [];
  }
  renderVetClinicPhotos();
}

function bindEvents() {
  // Galería de fotos de clínica (solo para Veterinarias en mi-perfil.html)
  const clinicPhotosInput = document.getElementById('input-vet-clinic-photos');
  const clinicPhotosStatus = document.getElementById('vet-clinic-photos-status');
  const clinicPhotosGrid = document.getElementById('vet-clinic-photos-grid');

  clinicPhotosInput?.addEventListener('change', async (e) => {
    const activeUser = auth.currentUser || currentUser;
    if (!activeUser) return;
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;

    const remainingSlots = Math.max(0, 6 - vetClinicPhotos.length);
    if (remainingSlots === 0) {
      showToast('Ya tienes el máximo de 6 fotos de clínica. Elimina alguna para subir más.', 'info');
      clinicPhotosInput.value = '';
      return;
    }

    const toProcess = files.slice(0, remainingSlots);
    if (clinicPhotosStatus) {
      clinicPhotosStatus.textContent = `Comprimiendo y subiendo ${toProcess.length} foto(s) a WebP...`;
      clinicPhotosStatus.classList.remove('hidden');
    }

    try {
      const uploadedUrls = [];
      for (let i = 0; i < toProcess.length; i += 1) {
        const compressed = await compressPhotoToWebP(toProcess[i]);
        const up = await uploadCompressedImage(
          `clinicas/${activeUser.uid}/foto_${Date.now()}_${i + 1}`,
          compressed
        );
        uploadedUrls.push(up.url);
      }

      vetClinicPhotos = [...vetClinicPhotos, ...uploadedUrls].slice(0, 6);
      await update(ref(db, `Aliados/${activeUser.uid}`), {
        fotosClinica: vetClinicPhotos
      });
      renderVetClinicPhotos();
      showToast('Fotos de tu clínica guardadas correctamente.', 'success');
    } catch (err) {
      console.error('Error subiendo fotos de clínica:', err);
      showToast('No se pudieron subir las fotos de tu clínica.', 'error');
    } finally {
      clinicPhotosInput.value = '';
      clinicPhotosStatus?.classList.add('hidden');
    }
  });

  clinicPhotosGrid?.addEventListener('click', async (e) => {
    const delBtn = e.target.closest('[data-delete-clinic-photo]');
    if (!delBtn) return;
    const activeUser = auth.currentUser || currentUser;
    if (!activeUser) return;
    const idx = Number(delBtn.dataset.deleteClinicPhoto);
    if (Number.isNaN(idx)) return;

    const nextPhotos = vetClinicPhotos.filter((_, i) => i !== idx);
    try {
      await update(ref(db, `Aliados/${activeUser.uid}`), {
        fotosClinica: nextPhotos
      });
      vetClinicPhotos = nextPhotos;
      renderVetClinicPhotos();
      showToast('Foto de clínica eliminada.', 'info');
    } catch (err) {
      console.error('Error eliminando foto de clínica:', err);
      showToast('No se pudo eliminar la foto de la clínica.', 'error');
    }
  });

  // 1. Apariencia y Tema (ajustes.html)
  document.getElementById('toggle-dark-mode')?.addEventListener('click', async () => {
    const nextDark = !userState.preferencias.darkMode;
    applyTheme(nextDark, userState.preferencias.accentColor);
    await savePreferencias({ darkMode: nextDark });
    showToast(nextDark ? 'Modo Oscuro activado.' : 'Modo Claro activado.', 'info');
  });

  document.querySelectorAll('[data-accent-btn]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const nextAccent = btn.getAttribute('data-accent-btn');
      applyTheme(userState.preferencias.darkMode, nextAccent);
      await savePreferencias({ accentColor: nextAccent });
      showToast(`Color cambiado a ${ACCENT_LABELS[nextAccent] || nextAccent}.`, 'info');
    });
  });

  // 2. Perfil Público y subida de foto personalizada (mi-perfil.html)
  const perfilAvatarFile = document.getElementById('perfil-avatar-file');
  perfilAvatarFile?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      showPerfilCustomAvatarPreview(userState.Foto_Perfil || '', 'Comprimiendo imagen a WebP...', false);
      const compressed = await compressAvatarToWebP(file);
      pendingCustomAvatar = compressed;
      showPerfilCustomAvatarPreview(
        compressed.previewUrl,
        `Nueva foto lista en WebP (${compressed.sizeKB} KB). Pulsa "Guardar Perfil" para aplicarla.`,
        true
      );

      updateHeaderPreview(
        compressed.previewUrl,
        document.getElementById('input-nombres')?.value,
        document.getElementById('input-apellidos')?.value,
        document.getElementById('input-username')?.value
      );
    } catch (err) {
      pendingCustomAvatar = null;
      showPerfilCustomAvatarPreview(
        userState.Foto_Perfil || '',
        'Se recorta y comprime automáticamente a WebP ligero antes de subir.',
        false
      );
      showToast(err.message || 'No se pudo comprimir la imagen.', 'error');
    }
  });

  document.getElementById('btn-clear-perfil-avatar')?.addEventListener('click', () => {
    pendingCustomAvatar = null;
    if (perfilAvatarFile) perfilAvatarFile.value = '';
    showPerfilCustomAvatarPreview(
      userState.Foto_Perfil || '',
      userState.Foto_Perfil
        ? 'Se restauró tu foto actual.'
        : 'Sube tu foto de perfil (se recorta y comprime automáticamente a WebP).',
      false
    );
    updateHeaderPreview(
      userState.Foto_Perfil || '',
      document.getElementById('input-nombres')?.value,
      document.getElementById('input-apellidos')?.value,
      document.getElementById('input-username')?.value
    );
  });

  document.getElementById('input-username')?.addEventListener('input', (e) => {
    validateUsername(e.target.value);
  });

  document.getElementById('input-edad')?.addEventListener('input', (e) => {
    validateAge(e.target.value);
  });

  document.getElementById('input-codigo-postal')?.addEventListener('input', (e) => {
    validateCodigoPostal(e.target.value);
  });

  document.getElementById('input-biografia')?.addEventListener('input', (e) => {
    const bioCount = document.getElementById('bio-char-count');
    if (bioCount) bioCount.textContent = `${e.target.value.length} / 220`;
  });

  document.getElementById('form-perfil-publico')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const nombres = document.getElementById('input-nombres').value.trim();
    const apellidos = document.getElementById('input-apellidos').value.trim();
    const username = document.getElementById('input-username').value.trim();
    const edadVal = document.getElementById('input-edad').value;
    const genero = document.getElementById('select-genero').value;
    const codigoPostal = document.getElementById('input-codigo-postal').value.trim();
    const colonia = perfilCpLookup ? perfilCpLookup.getColoniaValue() : '';
    const direccion = document.getElementById('input-direccion').value.trim();
    const biografia = document.getElementById('input-biografia').value.trim();

    if (!nombres || !apellidos) {
      showToast('Por favor completa tus nombres y apellidos.', 'error');
      return;
    }
    if (!validateUsername(username) || !validateAge(edadVal) || !validateCodigoPostal(codigoPostal)) {
      showToast('Revisa los campos marcados en Perfil Público.', 'error');
      return;
    }
    if (!colonia) {
      showToast('Por favor selecciona o escribe tu colonia.', 'error');
      return;
    }
    if (!direccion) {
      showToast('Por favor ingresa tu dirección.', 'error');
      return;
    }

    const submitBtn = e.target.querySelector('button[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;

    try {
      let fotoPerfil = userState.Foto_Perfil || '';

      if (pendingCustomAvatar && currentUser) {
        const uploaded = await uploadCompressedAvatar(currentUser.uid, pendingCustomAvatar);
        fotoPerfil = uploaded.url;
        pendingCustomAvatar = null;
        if (perfilAvatarFile) perfilAvatarFile.value = '';
        showPerfilCustomAvatarPreview(fotoPerfil, 'Foto de perfil guardada en WebP.', false);
      }

      const payload = {
        Nombres: nombres,
        Apellidos: apellidos,
        'Nombre de usuario': username,
        Edad: parseInt(edadVal, 10),
        Genero: genero,
        Codigo_Postal: codigoPostal,
        Colonia: colonia,
        Direccion: direccion,
        Biografia: biografia,
        Foto_Perfil: fotoPerfil,
      };

      await savePerfilPublico(payload);
      updateHeaderPreview(payload.Foto_Perfil, payload.Nombres, payload.Apellidos, payload['Nombre de usuario']);
      showToast('Perfil público guardado en la base de datos.');
    } catch (err) {
      console.error('Error guardando perfil público:', err);
      showToast(formatFirebaseAuthError(err), 'error');
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  // 3. Perfil Animalista y Hogar
  document.getElementById('toggle-hogar-transito')?.addEventListener('click', () => {
    userState.Hogar_Transito = !userState.Hogar_Transito;
    updateHogarTransitoUI(userState.Hogar_Transito);
  });

  document.querySelectorAll('input[name="experienciaAnimales"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      updateExperienceVisibility(radio.value === 'Si');
    });
  });

  document.getElementById('form-perfil-animalista')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const mascotasEl = document.querySelector('input[name="cuenteMascotas"]:checked');
    const expEl = document.querySelector('input[name="experienciaAnimales"]:checked');
    const tieneExp = expEl ? expEl.value === 'Si' : false;
    const expDesc = document.getElementById('input-experiencia-desc').value.trim();

    try {
      await savePerfilAnimalista({
        Cuente_Mascotas: mascotasEl ? mascotasEl.value === 'Si' : false,
        Experiencia_Animales: tieneExp,
        Experiencia_Explicacion: tieneExp ? expDesc : '',
        Hogar_Transito: Boolean(userState.Hogar_Transito),
      });
      showToast('Perfil animalista y hogar guardado.');
    } catch (err) {
      showToast(formatFirebaseAuthError(err), 'error');
    }
  });

  // 4. Alertas y Ubicación
  document.getElementById('range-radio')?.addEventListener('input', (e) => {
    updateRangeDisplay(e.target.value);
  });

  document.getElementById('form-alertas')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const colonia = document.getElementById('input-colonia').value.trim();
    const radioMetros = parseInt(document.getElementById('range-radio').value, 10);

    try {
      await saveAlertas({
        colonia,
        radioMetros,
        extravios: document.getElementById('chk-notif-extravios').checked,
        adopciones: document.getElementById('chk-notif-adopciones').checked,
        mensajes: document.getElementById('chk-notif-mensajes').checked,
        correo: document.getElementById('chk-notif-correo').checked,
      });
      showToast('Preferencias de alertas y ubicación guardadas.');
    } catch (err) {
      showToast(formatFirebaseAuthError(err), 'error');
    }
  });

  // 5. Privacidad y Contacto
  document.getElementById('input-telefono')?.addEventListener('input', (e) => {
    validatePhone(e.target.value);
  });

  document.getElementById('chk-solo-chat')?.addEventListener('change', (e) => {
    syncSoloChatState(e.target.checked);
  });

  document.getElementById('form-privacidad')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const telefono = document.getElementById('input-telefono').value.trim();
    if (!validatePhone(telefono)) {
      showToast('Verifica el número de teléfono ingresado.', 'error');
      return;
    }

    const soloChat = document.getElementById('chk-solo-chat').checked;
    try {
      await savePrivacidad({
        telefono,
        soloChatInterno: soloChat,
        mostrarCorreo: soloChat ? false : document.getElementById('chk-mostrar-correo').checked,
        mostrarTelefono: soloChat ? false : document.getElementById('chk-mostrar-telefono').checked,
        ocultarEdadGenero: document.getElementById('chk-ocultar-edad-genero').checked,
      });
      showToast('Configuración de privacidad guardada.');
    } catch (err) {
      showToast(formatFirebaseAuthError(err), 'error');
    }
  });

  // 6. Cuenta y Seguridad (Firebase Auth real)
  document.querySelectorAll('.toggle-pwd-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-toggle-pwd');
      const input = document.getElementById(targetId);
      if (!input) return;
      const isPwd = input.type === 'password';
      input.type = isPwd ? 'text' : 'password';
      btn.innerHTML = isPwd ? '<i class="fas fa-eye-slash text-xs"></i>' : '<i class="fas fa-eye text-xs"></i>';
    });
  });

  document.getElementById('input-new-password')?.addEventListener('input', (e) => {
    updatePasswordStrength(e.target.value);
    if (document.getElementById('input-confirm-password')?.value) {
      validatePasswordMatch();
    }
  });

  document.getElementById('input-confirm-password')?.addEventListener('input', validatePasswordMatch);

  document.getElementById('form-update-password')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const currentPwd = document.getElementById('input-current-password').value;
    const newPwd = document.getElementById('input-new-password').value;

    if (!currentPwd) {
      showToast('Ingresa tu contraseña actual.', 'error');
      return;
    }
    if (newPwd.length < 6) {
      showToast('La nueva contraseña debe tener al menos 6 caracteres.', 'error');
      return;
    }
    if (!validatePasswordMatch()) {
      showToast('Las contraseñas nuevas no coinciden.', 'error');
      return;
    }

    const submitBtn = e.target.querySelector('button[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;

    try {
      await updatePasswordRequest(currentPwd, newPwd);
      e.target.reset();
      updatePasswordStrength('');
      document.getElementById('password-match-feedback')?.classList.add('hidden');
      showToast('Contraseña actualizada correctamente en Firebase.');
    } catch (err) {
      console.error('Error al cambiar contraseña:', err);
      showToast(formatFirebaseAuthError(err), 'error');
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  document.getElementById('btn-reset-demo')?.addEventListener('click', async () => {
    const defaults = cloneDefaults();
    userState.preferencias = defaults.preferencias;
    userState.alertas = defaults.alertas;
    persistLocalThemeAndAlerts();
    if (currentUser) {
      try {
        await update(ref(db, `Usuarios/${currentUser.uid}`), {
          preferencias: userState.preferencias,
          alertas: userState.alertas,
        });
      } catch (_) {}
    }
    populateFormsFromState();
    showToast('Preferencias de apariencia y alertas restablecidas.', 'info');
  });
}

document.addEventListener('DOMContentLoaded', () => {
  perfilCpLookup = bindPostalCodeLookup({
    cpInput: document.getElementById('input-codigo-postal'),
    coloniaSelect: document.getElementById('input-perfil-colonia-select'),
    coloniaSearchInput: document.getElementById('input-perfil-colonia-search'),
    coloniaManualInput: document.getElementById('input-perfil-colonia-manual'),
    statusEl: document.getElementById('perfil-cp-status'),
    gpsButton: document.getElementById('btn-gps-perfil')
  });

  populateFormsFromState();
  bindEvents();
  setupNavigationObserver();
  setupDeleteModal();

  const perfilGuestNotice = document.getElementById('perfil-guest-notice');
  const perfilAuthView = document.getElementById('perfil-authenticated-view');

  onAuthStateChanged(auth, async (user) => {
    currentUser = user;

    if (perfilGuestNotice && perfilAuthView) {
      if (!user) {
        perfilGuestNotice.classList.remove('hidden');
        perfilAuthView.classList.add('hidden');
        return;
      }
      perfilGuestNotice.classList.add('hidden');
      perfilAuthView.classList.remove('hidden');
    }

    if (user) {
      try {
        const snapshot = await get(ref(db, `Usuarios/${user.uid}`));
        const dbData = snapshot.exists() ? snapshot.val() : {};
        const hadDbPrefs = Boolean(
          dbData?.preferencias
          && (typeof dbData.preferencias.accentColor === 'string' || typeof dbData.preferencias.darkMode === 'boolean')
        );
        userState = mergeUserDataFromDb(dbData, user);
        persistLocalThemeAndAlerts();
        populateFormsFromState();
        await loadVetClinicPhotos(user.uid);

        // Si esta cuenta no tenía preferencias guardadas en Firebase todavía, sincronizarlas ahora
        if (!hadDbPrefs) {
          update(ref(db, `Usuarios/${user.uid}/preferencias`), {
            darkMode: Boolean(userState.preferencias.darkMode),
            accentColor: userState.preferencias.accentColor || 'orange'
          }).catch(() => {});
        }
      } catch (err) {
        console.error('Error cargando datos del usuario desde Firebase:', err);
        showToast('No se pudieron cargar los datos de tu cuenta.', 'error');
      }
    } else {
      userState = loadLocalSettings();
      populateFormsFromState();
    }
  });
});
