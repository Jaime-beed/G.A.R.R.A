// Js/theme.js
// Sincroniza Tailwind (darkMode + colores brand) y aplica el tema guardado en toda la app G.A.R.R.A

(function () {
  const STORAGE_KEY = 'huellas_ajustes_demo';
  const VALID_ACCENTS = new Set(['orange', 'blue', 'green', 'purple']);

  if (typeof tailwind !== 'undefined') {
    tailwind.config = {
      darkMode: 'class',
      theme: {
        extend: {
          colors: {
            brand: {
              50: 'rgb(var(--brand-50) / <alpha-value>)',
              100: 'rgb(var(--brand-100) / <alpha-value>)',
              400: 'rgb(var(--brand-400) / <alpha-value>)',
              500: 'rgb(var(--brand-500) / <alpha-value>)',
              600: 'rgb(var(--brand-600) / <alpha-value>)',
              700: 'rgb(var(--brand-700) / <alpha-value>)',
            },
          },
        },
      },
    };
  }

  function normalizePreferences(prefs) {
    const darkMode = Boolean(prefs?.darkMode);
    const accentColor = VALID_ACCENTS.has(prefs?.accentColor)
      ? prefs.accentColor
      : 'orange';
    return { darkMode, accentColor };
  }

  function applyThemeNow(prefs, { persist = false } = {}) {
    const clean = normalizePreferences(prefs);
    document.documentElement.classList.toggle('dark', clean.darkMode);
    document.documentElement.setAttribute('data-accent', clean.accentColor);

    if (persist) {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        const existing = raw ? JSON.parse(raw) : {};
        localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({ ...existing, preferencias: clean })
        );
      } catch (_) {}
    }
    return clean;
  }

  function applyStoredTheme() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      applyThemeNow(parsed?.preferencias, { persist: false });
    } catch (_) {
      applyThemeNow({ darkMode: false, accentColor: 'orange' }, { persist: false });
    }
  }

  // API global reutilizable desde auth.js, ajustes.js, admin.js y mis-publicaciones.js
  window.applyGarraTheme = applyThemeNow;
  window.getGarraStoredPreferences = function () {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      return normalizePreferences(parsed?.preferencias);
    } catch (_) {
      return { darkMode: false, accentColor: 'orange' };
    }
  };

  // Aplicar antes de pintar la página para evitar parpadeos
  applyStoredTheme();

  // Mantener sincronizado al volver con botón Atrás/Adelante del navegador o cambiar en otra pestaña
  window.addEventListener('pageshow', applyStoredTheme);
  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY || e.key === null) {
      applyStoredTheme();
    }
  });
})();
