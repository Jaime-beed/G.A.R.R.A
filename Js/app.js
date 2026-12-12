// Js/app.js

export function showStep(stepId) {
  const steps = document.querySelectorAll('#auth-modal .step-card');
  steps.forEach((step) => {
    step.classList.remove('active-step');
    step.classList.add('hidden-step');
  });

  const targetStep = document.getElementById(stepId);
  if (targetStep) {
    targetStep.classList.remove('hidden-step');
    targetStep.classList.add('active-step');
  }
}

export function openAuthModal(reasonMessage = '') {
  const modal = document.getElementById('auth-modal');
  const reasonBox = document.getElementById('auth-modal-reason');
  const reasonText = document.getElementById('auth-modal-reason-text');

  if (!modal) return;

  if (reasonBox && reasonText) {
    if (reasonMessage) {
      reasonText.textContent = reasonMessage;
      reasonBox.classList.remove('hidden');
    } else {
      reasonBox.classList.add('hidden');
    }
  }

  showStep('step-email');
  modal.classList.remove('hidden');
  modal.classList.add('flex');
  document.body.classList.add('overflow-hidden');

  const emailInput = document.getElementById('input-check-email');
  setTimeout(() => emailInput?.focus(), 60);
}

export function closeAuthModal({ cancelled = false } = {}) {
  const modal = document.getElementById('auth-modal');
  const reasonBox = document.getElementById('auth-modal-reason');

  if (!modal) return;

  modal.classList.add('hidden');
  modal.classList.remove('flex');
  document.body.classList.remove('overflow-hidden');
  reasonBox?.classList.add('hidden');

  if (cancelled) {
    document.dispatchEvent(new CustomEvent('auth-modal-cancelled'));
  }
}

export function showToast(message, type = 'info') {
  const container = document.getElementById('dash-toast-container');
  if (!container) return;

  const palette = {
    success: 'bg-slate-900 text-white border-emerald-500/60',
    info: 'bg-slate-900 text-white border-orange-500/60',
    error: 'bg-red-600 text-white border-red-400',
  };
  const icons = {
    success: 'fa-circle-check text-emerald-400',
    info: 'fa-circle-info text-orange-400',
    error: 'fa-circle-exclamation text-white',
  };

  const toast = document.createElement('div');
  toast.className = `pointer-events-auto flex items-center gap-2.5 px-4 py-3 rounded-xl border shadow-lg text-xs font-semibold dash-toast-animate ${palette[type] || palette.info}`;

  const icon = document.createElement('i');
  icon.className = `fas ${icons[type] || icons.info} text-sm shrink-0`;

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

// Eventos de cierre del modal de acceso
const authModal = document.getElementById('auth-modal');
const btnCloseAuthModal = document.getElementById('btn-close-auth-modal');

btnCloseAuthModal?.addEventListener('click', () => closeAuthModal({ cancelled: true }));

authModal?.addEventListener('click', (e) => {
  if (e.target === authModal) {
    closeAuthModal({ cancelled: true });
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && authModal && !authModal.classList.contains('hidden')) {
    closeAuthModal({ cancelled: true });
  }
});

// Ocultar / Mostrar Contraseña
const btnTogglePwd = document.getElementById('btn-toggle-pwd');
const loginPwdInput = document.getElementById('login-password');

btnTogglePwd?.addEventListener('click', () => {
  const isPassword = loginPwdInput.type === 'password';
  loginPwdInput.type = isPassword ? 'text' : 'password';
  btnTogglePwd.innerHTML = isPassword ? '<i class="fas fa-eye-slash text-sm"></i>' : '<i class="fas fa-eye text-sm"></i>';
});

// Selector de Experiencia
const radioExpSi = document.getElementById('radio-exp-si');
const radioExpNo = document.getElementById('radio-exp-no');
const wrapperExperiencia = document.getElementById('wrapper-experiencia');

radioExpSi?.addEventListener('change', () => wrapperExperiencia?.classList.remove('hidden'));
radioExpNo?.addEventListener('change', () => wrapperExperiencia?.classList.add('hidden'));
