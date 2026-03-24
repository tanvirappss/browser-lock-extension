/**
 * V Browser Lock - Popup Script
 * Handles popup UI interactions and settings management.
 * © V Technologies
 */

document.addEventListener('DOMContentLoaded', init);

// ── SHA-256 ──────────────────────────────────────────────────
async function sha256(text) {
  const encoder = new TextEncoder();
  const data = encoder.encode(text);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

// ── Send Message Helper ──────────────────────────────────────
function sendMessage(action, payload = {}) {
  return chrome.runtime.sendMessage({ action, payload });
}

// ── Screens ──────────────────────────────────────────────────
const screens = {
  setup: document.getElementById('setupScreen'),
  main: document.getElementById('mainScreen'),
  changePassword: document.getElementById('changePasswordScreen'),
  resetPassword: document.getElementById('resetPasswordScreen')
};

function showScreen(name) {
  Object.values(screens).forEach(s => s.classList.add('hidden'));
  screens[name].classList.remove('hidden');
}

// ── Init ─────────────────────────────────────────────────────
async function init() {
  const response = await sendMessage('GET_STATE');
  if (!response?.success) return;

  const state = response.state;

  if (!state.isSetup) {
    showScreen('setup');
    initSetup();
  } else {
    showScreen('main');
    initMain(state);
  }
}

// ── Setup Screen ─────────────────────────────────────────────
function initSetup() {
  const btn = document.getElementById('setupBtn');
  const errorEl = document.getElementById('setupError');

  btn.addEventListener('click', async () => {
    const pwd = document.getElementById('setupPassword').value;
    const confirm = document.getElementById('setupConfirm').value;
    const question = document.getElementById('securityQuestion').value.trim();
    const answer = document.getElementById('securityAnswer').value.trim();

    errorEl.textContent = '';

    if (!pwd) { errorEl.textContent = 'Password is required'; return; }
    if (pwd.length < 4) { errorEl.textContent = 'Password must be at least 4 characters'; return; }
    if (pwd !== confirm) { errorEl.textContent = 'Passwords do not match'; return; }

    const passwordHash = await sha256(pwd);
    const securityAnswerHash = answer ? await sha256(answer.toLowerCase()) : '';

    const result = await sendMessage('SETUP_PASSWORD', {
      passwordHash,
      securityQuestion: question,
      securityAnswerHash
    });

    if (result?.success) {
      const stateResp = await sendMessage('GET_STATE');
      showScreen('main');
      initMain(stateResp.state);
    }
  });
}

// ── Main Dashboard ───────────────────────────────────────────
function initMain(state) {
  const statusBadge = document.getElementById('statusBadge');
  const statusText = statusBadge.querySelector('.status-text');
  const lockNowBtn = document.getElementById('lockNowBtn');
  const autoLockToggle = document.getElementById('autoLockToggle');
  const timeoutSelect = document.getElementById('timeoutSelect');
  const timeoutRow = document.getElementById('timeoutRow');
  const startupLockToggle = document.getElementById('startupLockToggle');
  const lockSoundToggle = document.getElementById('lockSoundToggle');

  // Set initial values
  function updateUI(s) {
    if (s.isLocked) {
      statusBadge.classList.add('locked');
      statusText.textContent = 'Locked';
      lockNowBtn.disabled = true;
      lockNowBtn.style.opacity = '0.5';
    } else {
      statusBadge.classList.remove('locked');
      statusText.textContent = 'Unlocked';
      lockNowBtn.disabled = false;
      lockNowBtn.style.opacity = '1';
    }

    autoLockToggle.checked = s.autoLockEnabled;
    timeoutSelect.value = String(s.timeoutMinutes);
    timeoutRow.style.display = s.autoLockEnabled ? 'flex' : 'none';
    startupLockToggle.checked = s.autoLockOnStartup;
    lockSoundToggle.checked = s.lockSoundEnabled;
  }

  updateUI(state);

  // Lock Now
  lockNowBtn.addEventListener('click', async () => {
    await sendMessage('LOCK_NOW');
    const resp = await sendMessage('GET_STATE');
    if (resp?.success) updateUI(resp.state);
  });

  // Auto-Lock Toggle
  autoLockToggle.addEventListener('change', async () => {
    await sendMessage('UPDATE_SETTINGS', { autoLockEnabled: autoLockToggle.checked });
    timeoutRow.style.display = autoLockToggle.checked ? 'flex' : 'none';
  });

  // Timeout
  timeoutSelect.addEventListener('change', async () => {
    await sendMessage('UPDATE_SETTINGS', { timeoutMinutes: parseInt(timeoutSelect.value) });
  });

  // Startup Lock
  startupLockToggle.addEventListener('change', async () => {
    await sendMessage('UPDATE_SETTINGS', { autoLockOnStartup: startupLockToggle.checked });
  });

  // Lock Sound
  lockSoundToggle.addEventListener('change', async () => {
    await sendMessage('UPDATE_SETTINGS', { lockSoundEnabled: lockSoundToggle.checked });
  });

  // Change Password
  document.getElementById('changePasswordBtn').addEventListener('click', () => {
    showScreen('changePassword');
    initChangePassword();
  });

  // Reset Password
  document.getElementById('resetPasswordBtn').addEventListener('click', async () => {
    const resp = await sendMessage('GET_STATE');
    if (resp?.success && resp.state.securityQuestion) {
      document.getElementById('resetQuestionText').textContent = resp.state.securityQuestion;
      showScreen('resetPassword');
      initResetPassword();
    } else {
      alert('No security question was set. You cannot reset your password.');
    }
  });
}

// ── Change Password ──────────────────────────────────────────
function initChangePassword() {
  const errorEl = document.getElementById('changeError');

  document.getElementById('changeBackBtn').onclick = () => {
    showScreen('main');
    init();
  };

  document.getElementById('changeConfirmBtn').onclick = async () => {
    const current = document.getElementById('currentPassword').value;
    const newPwd = document.getElementById('newPassword').value;
    const confirm = document.getElementById('confirmNewPassword').value;

    errorEl.textContent = '';

    if (!current || !newPwd) { errorEl.textContent = 'All fields required'; return; }
    if (newPwd.length < 4) { errorEl.textContent = 'Min 4 characters'; return; }
    if (newPwd !== confirm) { errorEl.textContent = 'Passwords do not match'; return; }

    const result = await sendMessage('CHANGE_PASSWORD', {
      oldPasswordHash: await sha256(current),
      newPasswordHash: await sha256(newPwd)
    });

    if (result?.success) {
      showScreen('main');
      init();
    } else {
      errorEl.textContent = result?.error || 'Failed to change password';
    }
  };
}

// ── Reset Password ───────────────────────────────────────────
function initResetPassword() {
  const errorEl = document.getElementById('resetError');

  document.getElementById('resetBackBtn').onclick = () => {
    showScreen('main');
    init();
  };

  document.getElementById('resetConfirmBtn').onclick = async () => {
    const answer = document.getElementById('resetAnswer').value.trim();
    const newPwd = document.getElementById('resetNewPassword').value;
    const confirm = document.getElementById('resetConfirmPassword').value;

    errorEl.textContent = '';

    if (!answer || !newPwd) { errorEl.textContent = 'All fields required'; return; }
    if (newPwd.length < 4) { errorEl.textContent = 'Min 4 characters'; return; }
    if (newPwd !== confirm) { errorEl.textContent = 'Passwords do not match'; return; }

    const result = await sendMessage('RESET_PASSWORD', {
      securityAnswerHash: await sha256(answer.toLowerCase()),
      newPasswordHash: await sha256(newPwd)
    });

    if (result?.success) {
      showScreen('main');
      init();
    } else {
      errorEl.textContent = result?.error || 'Reset failed';
    }
  };
}
