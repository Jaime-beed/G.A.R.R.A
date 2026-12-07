/* ==========================================================================
   Lógica del apartado de Ajustes — Huellas de Barrio (Solo Frontend)
   Usa datos de ejemplo guardados en localStorage y deja funciones listas
   para conectar con Firebase Authentication y Realtime Database después.
   ========================================================================== */

(() => {
  'use strict';

  const STORAGE_KEY = 'huellas_ajustes_demo';

  const ACCENT_LABELS = {
    orange: 'Naranja Barrio',
    blue: 'Azul Cielo',
    green: 'Verde Parque',
    purple: 'Morado Comunidad',
  };

  const DEFAULT_AVATAR_URL =
    'https://firebasestorage.googleapis.com/v0/b/huellasdebarrio-d9ecd.firebasestorage.app/o/Perro.png?alt=media&token=59649bc6-086c-4484-afe0-8940d9fdcdc7';

  // Esquema alineado con los campos guardados en registro (Js/auth.js)
  const DEFAULT_USER_DATA = {
    Nombres: 'Eduardo',
    Apellidos: 'Tziu',
    'Nombre de usuario': 'eduardotziu',
    Correo: 'eduardo@huellasdebarrio.mx',
    Genero: 'Masculino',
    Edad: 24,
    Foto_Perfil: DEFAULT_AVATAR_URL,
    Biografia: 'Vecino comprometido con el rescate y cuidado responsable de mascotas en la colonia.',
    Cuente_Mascotas: true,
    Experiencia_Animales: true,
    Experiencia_Explicacion: 'Voluntariado ocasional ayudando a difundir casos de mascotas extraviadas y tránsito temporal.',
    Hogar_Transito: false,
    preferencias: {
      darkMode: false,
      accentColor: 'orange',
    },
    alertas: {
      colonia: 'Col. Centro / C.P. 97000',
      radioMetros: 2500,
      extravios: true,
      adopciones: true,
      mensajes: true,
      correo: false,
    },
    privacidad: {
      telefono: '9991234567',
      mostrarCorreo: true,
      mostrarTelefono: false,
      soloChatInterno: false,
      ocultarEdadGenero: false,
      bloqueados: [
        { id: 'blk-1', nombre: 'Carlos Méndez', username: 'carlos_m' },
        { id: 'blk-2', nombre: 'Usuario Spam 04', username: 'spam_04' },
      ],
    },
  };

  // Estado en memoria
  let userState = loadUserSettings();

  /* ========================================================================
     CAPA DE PERSISTENCIA (LISTA PARA CONECTAR FIREBASE DESPUÉS)
     ======================================================================== */

  function cloneDefaults() {
    return JSON.parse(JSON.stringify(DEFAULT_USER_DATA));
  }

  function persistLocalState() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(userState));
  }

  function loadUserSettings() {
    // TODO [BACKEND - FIREBASE]:
    // En producción, escuchar onAuthStateChanged(auth, async (user) => { ... })
    // y leer los datos reales con: await get(ref(db, `Usuarios/${user.uid}`))
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return cloneDefaults();
      const parsed = JSON.parse(raw);
      const base = cloneDefaults();
      return {
        ...base,
        ...parsed,
        preferencias: { ...base.preferencias, ...(parsed.preferencias || {}) },
        alertas: { ...base.alertas, ...(parsed.alertas || {}) },
        privacidad: { ...base.privacidad, ...(parsed.privacidad || {}) },
      };
    } catch (_) {
      return cloneDefaults();
    }
  }

  function savePreferencias(preferencias) {
    userState.preferencias = { ...userState.preferencias, ...preferencias };
    persistLocalState();
    // TODO [BACKEND - FIREBASE]:
    // await update(ref(db, `Usuarios/${uid}/preferencias`), userState.preferencias);
  }

  function savePerfilPublico(payload) {
    Object.assign(userState, payload);
    persistLocalState();
    // TODO [BACKEND - FIREBASE]:
    // await update(ref(db, `Usuarios/${uid}`), payload);
  }

  function savePerfilAnimalista(payload) {
    Object.assign(userState, payload);
    persistLocalState();
    // TODO [BACKEND - FIREBASE]:
    // await update(ref(db, `Usuarios/${uid}`), payload);
  }

  function saveAlertas(payload) {
    userState.alertas = { ...userState.alertas, ...payload };
    persistLocalState();
    // TODO [BACKEND - FIREBASE]:
    // await update(ref(db, `Usuarios/${uid}/alertas`), userState.alertas);
  }

  function savePrivacidad(payload) {
    userState.privacidad = { ...userState.privacidad, ...payload };
    persistLocalState();
    // TODO [BACKEND - FIREBASE]:
    // await update(ref(db, `Usuarios/${uid}/privacidad`), userState.privacidad);
  }

  function updateEmailRequest(newEmail, _currentPassword) {
    userState.Correo = newEmail;
    persistLocalState();
    // TODO [BACKEND - FIREBASE]:
    // 1) Reautenticar con reauthenticateWithCredential(auth.currentUser, credential)
    // 2) await updateEmail(auth.currentUser, newEmail)
    // 3) await update(ref(db, `Usuarios/${uid}`), { Correo: newEmail })
  }

  function updatePasswordRequest(_currentPassword, _newPassword) {
    // TODO [BACKEND - FIREBASE]:
    // 1) Reautenticar con reauthenticateWithCredential(auth.currentUser, credential)
    // 2) await updatePassword(auth.currentUser, newPassword)
  }

  function deleteAccountRequest(_currentPassword) {
    localStorage.removeItem(STORAGE_KEY);
    userState = cloneDefaults();
    // TODO [BACKEND - FIREBASE]:
    // 1) Reautenticar con reauthenticateWithCredential(auth.currentUser, credential)
    // 2) await remove(ref(db, `Usuarios/${uid}`))
    // 3) await deleteUser(auth.currentUser)
    // 4) Redirigir a index.html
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
    }, 3200);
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

    // Actualizar interruptor de modo oscuro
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

    // Actualizar botones de color de acento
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
     SINCRONIZACIÓN DE HEADER, FORMULARIOS Y LISTAS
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
      btn.addEventListener('click', () => {
        userState.privacidad.bloqueados = userState.privacidad.bloqueados.filter((item) => item.id !== person.id);
        savePrivacidad({ bloqueados: userState.privacidad.bloqueados });
        renderBlockedUsers();
        showToast(`Se desbloqueó a @${person.username}.`, 'info');
      });

      li.appendChild(info);
      li.appendChild(btn);
      listEl.appendChild(li);
    });
  }

  function populateFormsFromState() {
    // 1. Apariencia
    applyTheme(userState.preferencias.darkMode, userState.preferencias.accentColor);

    // 2. Perfil Público
    const avatarRadio = document.querySelector(`input[name="avatarPerfil"][value="${CSS.escape(userState.Foto_Perfil || '')}"]`);
    if (avatarRadio) {
      avatarRadio.checked = true;
    } else {
      const firstAvatar = document.querySelector('input[name="avatarPerfil"]');
      if (firstAvatar) firstAvatar.checked = true;
    }

    document.getElementById('input-nombres').value = userState.Nombres || '';
    document.getElementById('input-apellidos').value = userState.Apellidos || '';
    document.getElementById('input-username').value = userState['Nombre de usuario'] || '';
    document.getElementById('input-edad').value = userState.Edad || '';
    document.getElementById('select-genero').value = userState.Genero || '';
    const bioEl = document.getElementById('input-biografia');
    bioEl.value = userState.Biografia || '';
    document.getElementById('bio-char-count').textContent = `${bioEl.value.length} / 220`;

    updateHeaderPreview(
      userState.Foto_Perfil,
      userState.Nombres,
      userState.Apellidos,
      userState['Nombre de usuario']
    );

    // 3. Perfil Animalista
    const mascotVal = userState.Cuente_Mascotas ? 'Si' : 'No';
    const mascotRadio = document.querySelector(`input[name="cuenteMascotas"][value="${mascotVal}"]`);
    if (mascotRadio) mascotRadio.checked = true;

    const expVal = userState.Experiencia_Animales ? 'Si' : 'No';
    const expRadio = document.querySelector(`input[name="experienciaAnimales"][value="${expVal}"]`);
    if (expRadio) expRadio.checked = true;

    document.getElementById('input-experiencia-desc').value = userState.Experiencia_Explicacion || '';
    updateExperienceVisibility(Boolean(userState.Experiencia_Animales));
    updateHogarTransitoUI(Boolean(userState.Hogar_Transito));

    // 4. Alertas y Ubicación
    document.getElementById('input-colonia').value = userState.alertas.colonia || '';
    const rangeInput = document.getElementById('range-radio');
    rangeInput.value = userState.alertas.radioMetros || 2500;
    updateRangeDisplay(rangeInput.value);
    document.getElementById('chk-notif-extravios').checked = Boolean(userState.alertas.extravios);
    document.getElementById('chk-notif-adopciones').checked = Boolean(userState.alertas.adopciones);
    document.getElementById('chk-notif-mensajes').checked = Boolean(userState.alertas.mensajes);
    document.getElementById('chk-notif-correo').checked = Boolean(userState.alertas.correo);

    // 5. Privacidad y Contacto
    document.getElementById('input-telefono').value = userState.privacidad.telefono || '';
    document.getElementById('chk-mostrar-correo').checked = Boolean(userState.privacidad.mostrarCorreo);
    document.getElementById('chk-mostrar-telefono').checked = Boolean(userState.privacidad.mostrarTelefono);
    document.getElementById('chk-solo-chat').checked = Boolean(userState.privacidad.soloChatInterno);
    document.getElementById('chk-ocultar-edad-genero').checked = Boolean(userState.privacidad.ocultarEdadGenero);
    syncSoloChatState(Boolean(userState.privacidad.soloChatInterno));
    renderBlockedUsers();

    // 6. Cuenta y Seguridad
    document.getElementById('current-email-display').textContent = userState.Correo || 'sin-correo@ejemplo.com';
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

    input.classList.remove('border-red-400', 'focus:border-red-500');
    input.classList.add('border-emerald-400');
    feedback.classList.add('hidden');
    return true;
  }

  function validatePhone(value) {
    const input = document.getElementById('input-telefono');
    const feedback = document.getElementById('telefono-feedback');
    const trimmed = value.trim();

    if (!trimmed) {
      input.classList.remove('border-red-400', 'border-emerald-400');
      feedback.textContent = '10 dígitos sin espacios ni guiones si deseas mostrarlo.';
      feedback.className = 'text-[11px] text-slate-500 dark:text-slate-400 mt-1';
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
    const pwd = document.getElementById('input-new-password').value;
    const confirm = document.getElementById('input-confirm-password').value;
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
     NAVEGACIÓN ACTIVA EN SIDEBAR (SCROLL-SPY)
     ======================================================================== */

  function setActiveNavTarget(targetId) {
    document.querySelectorAll('[data-nav-target]').forEach((link) => {
      const isMatch = link.getAttribute('data-nav-target') === targetId;
      link.classList.toggle('active', isMatch);
    });
  }

  function setupNavigationObserver() {
    document.querySelectorAll('[data-nav-target]').forEach((link) => {
      link.addEventListener('click', () => {
        const targetId = link.getAttribute('data-nav-target');
        if (targetId) setActiveNavTarget(targetId);
      });
    });

    const sections = document.querySelectorAll('.settings-section');
    if (!('IntersectionObserver' in window) || sections.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            setActiveNavTarget(entry.target.id);
          }
        });
      },
      { rootMargin: '-20% 0px -65% 0px', threshold: 0.05 }
    );

    sections.forEach((sec) => observer.observe(sec));
  }

  /* ========================================================================
     MODAL DE DOBLE CONFIRMACIÓN PARA ELIMINAR CUENTA
     ======================================================================== */

  function setupDeleteModal() {
    const modal = document.getElementById('modal-delete-account');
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

    btnFinal?.addEventListener('click', () => {
      if (confirmInput.value.trim() !== 'ELIMINAR' || !pwdInput.value) return;
      deleteAccountRequest(pwdInput.value);
      resetAndCloseModal();
      populateFormsFromState();
      showToast('Simulación: cuenta eliminada. En producción se borrará de Firebase y redirigirá al inicio.', 'info');
    });

    modal?.addEventListener('click', (e) => {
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

  function bindEvents() {
    // 1. Apariencia y Tema
    document.getElementById('toggle-dark-mode')?.addEventListener('click', () => {
      const nextDark = !userState.preferencias.darkMode;
      applyTheme(nextDark, userState.preferencias.accentColor);
      savePreferencias({ darkMode: nextDark });
      showToast(nextDark ? 'Modo Oscuro activado.' : 'Modo Claro activado.', 'info');
    });

    document.querySelectorAll('[data-accent-btn]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextAccent = btn.getAttribute('data-accent-btn');
        applyTheme(userState.preferencias.darkMode, nextAccent);
        savePreferencias({ accentColor: nextAccent });
        showToast(`Color cambiado a ${ACCENT_LABELS[nextAccent] || nextAccent}.`, 'info');
      });
    });

    // 2. Perfil Público (vista previa en vivo + validaciones al escribir)
    document.querySelectorAll('input[name="avatarPerfil"]').forEach((radio) => {
      radio.addEventListener('change', () => {
        updateHeaderPreview(
          radio.value,
          document.getElementById('input-nombres').value,
          document.getElementById('input-apellidos').value,
          document.getElementById('input-username').value
        );
      });
    });

    document.getElementById('input-username')?.addEventListener('input', (e) => {
      validateUsername(e.target.value);
    });

    document.getElementById('input-edad')?.addEventListener('input', (e) => {
      validateAge(e.target.value);
    });

    document.getElementById('input-biografia')?.addEventListener('input', (e) => {
      document.getElementById('bio-char-count').textContent = `${e.target.value.length} / 220`;
    });

    document.getElementById('form-perfil-publico')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const nombres = document.getElementById('input-nombres').value.trim();
      const apellidos = document.getElementById('input-apellidos').value.trim();
      const username = document.getElementById('input-username').value.trim();
      const edadVal = document.getElementById('input-edad').value;
      const genero = document.getElementById('select-genero').value;
      const biografia = document.getElementById('input-biografia').value.trim();
      const avatarEl = document.querySelector('input[name="avatarPerfil"]:checked');

      if (!nombres || !apellidos) {
        showToast('Por favor completa tus nombres y apellidos.', 'error');
        return;
      }
      if (!validateUsername(username) || !validateAge(edadVal)) {
        showToast('Revisa los campos marcados en Perfil Público.', 'error');
        return;
      }

      const payload = {
        Nombres: nombres,
        Apellidos: apellidos,
        'Nombre de usuario': username,
        Edad: parseInt(edadVal, 10),
        Genero: genero,
        Biografia: biografia,
        Foto_Perfil: avatarEl ? avatarEl.value : DEFAULT_AVATAR_URL,
      };

      savePerfilPublico(payload);
      updateHeaderPreview(payload.Foto_Perfil, payload.Nombres, payload.Apellidos, payload['Nombre de usuario']);
      showToast('Perfil público guardado correctamente.');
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

    document.getElementById('form-perfil-animalista')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const mascotasEl = document.querySelector('input[name="cuenteMascotas"]:checked');
      const expEl = document.querySelector('input[name="experienciaAnimales"]:checked');
      const tieneExp = expEl ? expEl.value === 'Si' : false;
      const expDesc = document.getElementById('input-experiencia-desc').value.trim();

      savePerfilAnimalista({
        Cuente_Mascotas: mascotasEl ? mascotasEl.value === 'Si' : false,
        Experiencia_Animales: tieneExp,
        Experiencia_Explicacion: tieneExp ? expDesc : '',
        Hogar_Transito: Boolean(userState.Hogar_Transito),
      });

      showToast('Perfil animalista y hogar actualizado.');
    });

    // 4. Alertas y Ubicación
    document.getElementById('range-radio')?.addEventListener('input', (e) => {
      updateRangeDisplay(e.target.value);
    });

    document.getElementById('form-alertas')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const colonia = document.getElementById('input-colonia').value.trim();
      const radioMetros = parseInt(document.getElementById('range-radio').value, 10);

      saveAlertas({
        colonia,
        radioMetros,
        extravios: document.getElementById('chk-notif-extravios').checked,
        adopciones: document.getElementById('chk-notif-adopciones').checked,
        mensajes: document.getElementById('chk-notif-mensajes').checked,
        correo: document.getElementById('chk-notif-correo').checked,
      });

      showToast('Preferencias de alertas y ubicación guardadas.');
    });

    // 5. Privacidad y Contacto
    document.getElementById('input-telefono')?.addEventListener('input', (e) => {
      validatePhone(e.target.value);
    });

    document.getElementById('chk-solo-chat')?.addEventListener('change', (e) => {
      syncSoloChatState(e.target.checked);
    });

    document.getElementById('form-privacidad')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const telefono = document.getElementById('input-telefono').value.trim();
      if (!validatePhone(telefono)) {
        showToast('Verifica el número de teléfono ingresado.', 'error');
        return;
      }

      const soloChat = document.getElementById('chk-solo-chat').checked;
      savePrivacidad({
        telefono,
        soloChatInterno: soloChat,
        mostrarCorreo: soloChat ? false : document.getElementById('chk-mostrar-correo').checked,
        mostrarTelefono: soloChat ? false : document.getElementById('chk-mostrar-telefono').checked,
        ocultarEdadGenero: document.getElementById('chk-ocultar-edad-genero').checked,
      });

      showToast('Configuración de privacidad guardada.');
    });

    // 6. Cuenta y Seguridad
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
      if (document.getElementById('input-confirm-password').value) {
        validatePasswordMatch();
      }
    });

    document.getElementById('input-confirm-password')?.addEventListener('input', validatePasswordMatch);

    document.getElementById('form-update-email')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const newEmail = document.getElementById('input-new-email').value.trim();
      const pwd = document.getElementById('input-email-password').value;
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

      if (!emailRegex.test(newEmail)) {
        showToast('Ingresa un correo electrónico válido.', 'error');
        return;
      }
      if (!pwd) {
        showToast('Ingresa tu contraseña actual para confirmar.', 'error');
        return;
      }

      updateEmailRequest(newEmail, pwd);
      document.getElementById('current-email-display').textContent = newEmail;
      e.target.reset();
      showToast('Correo actualizado en modo demo (listo para Firebase).');
    });

    document.getElementById('form-update-password')?.addEventListener('submit', (e) => {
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

      updatePasswordRequest(currentPwd, newPwd);
      e.target.reset();
      updatePasswordStrength('');
      document.getElementById('password-match-feedback').classList.add('hidden');
      showToast('Contraseña actualizada en modo demo (listo para Firebase).');
    });

    document.getElementById('btn-export-data')?.addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(userState, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `huellas-de-barrio-${userState['Nombre de usuario'] || 'datos'}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      showToast('Archivo JSON descargado con tus datos.', 'info');
    });

    document.getElementById('btn-reset-demo')?.addEventListener('click', () => {
      localStorage.removeItem(STORAGE_KEY);
      userState = cloneDefaults();
      populateFormsFromState();
      showToast('Se restablecieron los datos de ejemplo.', 'info');
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    populateFormsFromState();
    bindEvents();
    setupNavigationObserver();
    setupDeleteModal();
  });
})();
