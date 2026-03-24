/**
 * V Browser Lock - Content Script
 * Injects and manages the lock overlay on web pages.
 * © V Technologies
 */

(() => {
  const OVERLAY_ID = 'v-browser-lock-overlay';
  const SHADOW_HOST_ID = 'v-browser-lock-host';
  let isShowingLock = false;

  // ── SHA-256 Hashing ─────────────────────────────────────────
  async function sha256(text) {
    const encoder = new TextEncoder();
    const data = encoder.encode(text);
    const hashBuffer = await crypto.subtle.digest('SHA-256', data);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
  }

  // ── Activity Tracking ──────────────────────────────────────
  let activityThrottle = 0;
  function reportActivity() {
    const now = Date.now();
    if (now - activityThrottle < 10000) return; // throttle to every 10s
    activityThrottle = now;
    try {
      chrome.runtime.sendMessage({ action: 'ACTIVITY_DETECTED' }).catch(() => {});
    } catch { /* extension context invalidated */ }
  }

  document.addEventListener('mousemove', reportActivity, { passive: true });
  document.addEventListener('keydown', reportActivity, { passive: true });
  document.addEventListener('click', reportActivity, { passive: true });
  document.addEventListener('scroll', reportActivity, { passive: true });

  // ── Lock Overlay ───────────────────────────────────────────
  function showLock() {
    if (isShowingLock) return;
    isShowingLock = true;
    removeLock(); // clean up any existing

    // Use Shadow DOM to prevent page CSS interference and make it harder to remove
    const host = document.createElement('div');
    host.id = SHADOW_HOST_ID;
    host.style.cssText = 'position:fixed;top:0;left:0;width:100vw;height:100vh;z-index:2147483647;';
    
    const shadow = host.attachShadow({ mode: 'closed' });

    shadow.innerHTML = `
      <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        
        :host {
          all: initial;
        }

        .lock-overlay {
          position: fixed;
          top: 0; left: 0;
          width: 100vw; height: 100vh;
          background: rgba(10, 10, 15, 0.97);
          backdrop-filter: blur(20px);
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
          color: #e0e0e0;
          user-select: none;
          -webkit-user-select: none;
        }

        .lock-icon {
          width: 64px; height: 64px;
          margin-bottom: 24px;
          animation: pulse 2s ease-in-out infinite;
        }

        .lock-icon svg {
          width: 100%; height: 100%;
          fill: none;
          stroke: #4A90E2;
          stroke-width: 1.5;
          stroke-linecap: round;
          stroke-linejoin: round;
        }

        @keyframes pulse {
          0%, 100% { opacity: 0.8; transform: scale(1); }
          50% { opacity: 1; transform: scale(1.05); }
        }

        .lock-title {
          font-size: 24px;
          font-weight: 600;
          color: #ffffff;
          margin-bottom: 8px;
          letter-spacing: -0.5px;
        }

        .lock-subtitle {
          font-size: 14px;
          color: #888;
          margin-bottom: 32px;
        }

        .lock-form {
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 12px;
          width: 320px;
        }

        .lock-input {
          width: 100%;
          padding: 14px 18px;
          background: rgba(255,255,255,0.06);
          border: 1px solid rgba(255,255,255,0.1);
          border-radius: 12px;
          color: #fff;
          font-size: 15px;
          outline: none;
          transition: border-color 0.2s, box-shadow 0.2s;
        }

        .lock-input:focus {
          border-color: #4A90E2;
          box-shadow: 0 0 0 3px rgba(74,144,226,0.15);
        }

        .lock-input::placeholder {
          color: #555;
        }

        .unlock-btn {
          width: 100%;
          padding: 14px;
          background: #4A90E2;
          color: #fff;
          border: none;
          border-radius: 12px;
          font-size: 15px;
          font-weight: 600;
          cursor: pointer;
          transition: background 0.2s, transform 0.1s;
          letter-spacing: 0.3px;
        }

        .unlock-btn:hover {
          background: #3a7bd5;
        }

        .unlock-btn:active {
          transform: scale(0.98);
        }

        .unlock-btn:disabled {
          background: #333;
          cursor: not-allowed;
          color: #666;
        }

        .error-msg {
          color: #ff4757;
          font-size: 13px;
          min-height: 20px;
          text-align: center;
          transition: opacity 0.2s;
        }

        .brand {
          position: absolute;
          bottom: 24px;
          font-size: 12px;
          color: #444;
          letter-spacing: 1px;
          text-transform: uppercase;
        }

        @keyframes shake {
          0%, 100% { transform: translateX(0); }
          10%, 30%, 50%, 70%, 90% { transform: translateX(-6px); }
          20%, 40%, 60%, 80% { transform: translateX(6px); }
        }

        .shake {
          animation: shake 0.5s ease-in-out;
        }
      </style>

      <div class="lock-overlay" id="lockOverlay">
        <div class="lock-icon">
          <svg viewBox="0 0 24 24">
            <rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect>
            <path d="M7 11V7a5 5 0 0 1 10 0v4"></path>
            <circle cx="12" cy="16" r="1"></circle>
          </svg>
        </div>
        <div class="lock-title">Browser Locked</div>
        <div class="lock-subtitle">Enter your password to continue</div>
        <div class="lock-form">
          <input type="password" class="lock-input" id="lockPassword" placeholder="Enter password" autocomplete="off" />
          <button class="unlock-btn" id="unlockBtn">Unlock</button>
          <div class="error-msg" id="errorMsg"></div>
        </div>
        <div class="brand">V Browser Lock</div>
      </div>
    `;

    document.documentElement.appendChild(host);

    // Wire up events inside shadow DOM
    const passwordInput = shadow.getElementById('lockPassword');
    const unlockBtn = shadow.getElementById('unlockBtn');
    const errorMsg = shadow.getElementById('errorMsg');
    const lockForm = shadow.querySelector('.lock-form');

    passwordInput.focus();

    async function attemptUnlock() {
      const pwd = passwordInput.value;
      if (!pwd) {
        showError('Please enter your password');
        return;
      }

      unlockBtn.disabled = true;
      unlockBtn.textContent = 'Verifying...';

      const hash = await sha256(pwd);
      try {
        const response = await chrome.runtime.sendMessage({
          action: 'UNLOCK',
          payload: { passwordHash: hash }
        });

        if (response && response.success) {
          removeLock();
        } else {
          showError(response?.error || 'Incorrect password');
          lockForm.classList.add('shake');
          setTimeout(() => lockForm.classList.remove('shake'), 500);
          passwordInput.value = '';
          passwordInput.focus();
          unlockBtn.disabled = false;
          unlockBtn.textContent = 'Unlock';
        }
      } catch {
        showError('Extension error. Please reload.');
        unlockBtn.disabled = false;
        unlockBtn.textContent = 'Unlock';
      }
    }

    function showError(msg) {
      errorMsg.textContent = msg;
      setTimeout(() => { if (errorMsg) errorMsg.textContent = ''; }, 4000);
    }

    unlockBtn.addEventListener('click', attemptUnlock);
    passwordInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') attemptUnlock();
    });

    // Block right-click on overlay
    host.addEventListener('contextmenu', (e) => e.preventDefault());

    // Block keyboard shortcuts (inspect, etc.)
    host.addEventListener('keydown', (e) => {
      if (e.key === 'F12' ||
          (e.ctrlKey && e.shiftKey && (e.key === 'I' || e.key === 'J' || e.key === 'C')) ||
          (e.ctrlKey && e.key === 'u')) {
        e.preventDefault();
        e.stopPropagation();
      }
    });

    // MutationObserver to prevent removal of the overlay
    const observer = new MutationObserver(() => {
      if (isShowingLock && !document.getElementById(SHADOW_HOST_ID)) {
        document.documentElement.appendChild(host);
      }
    });
    observer.observe(document.documentElement, { childList: true });

    // Store observer reference for cleanup
    host._vLockObserver = observer;
  }

  function removeLock() {
    isShowingLock = false;
    const host = document.getElementById(SHADOW_HOST_ID);
    if (host) {
      if (host._vLockObserver) host._vLockObserver.disconnect();
      host.remove();
    }
  }

  // ── Message Listener ───────────────────────────────────────
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.action === 'SHOW_LOCK') {
      showLock();
      sendResponse({ success: true });
    } else if (message.action === 'HIDE_LOCK') {
      removeLock();
      sendResponse({ success: true });
    }
    return true;
  });

  // ── Initial State Check ────────────────────────────────────
  try {
    chrome.runtime.sendMessage({ action: 'CHECK_LOCK_STATUS' }).then((response) => {
      if (response && response.isLocked) {
        showLock();
      }
    }).catch(() => {});
  } catch { /* ignore */ }
})();
