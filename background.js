/**
 * V Browser Lock - Background Service Worker
 * Manages global lock state, alarms, and messaging.
 * © V Technologies
 */

const ALARM_NAME = 'v-browser-lock-inactivity';
const DEFAULT_TIMEOUT = 5; // minutes
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_DURATION = 30; // seconds

// ── State Defaults ──────────────────────────────────────────────
const DEFAULT_STATE = {
  isLocked: false,
  isSetup: false,
  passwordHash: '',
  securityQuestion: '',
  securityAnswerHash: '',
  autoLockEnabled: true,
  autoLockOnStartup: false,
  timeoutMinutes: DEFAULT_TIMEOUT,
  failedAttempts: 0,
  lockoutUntil: 0,
  lockSoundEnabled: false
};

// ── Initialization ──────────────────────────────────────────────
chrome.runtime.onInstalled.addListener(async () => {
  const data = await chrome.storage.local.get('vBrowserLock');
  if (!data.vBrowserLock) {
    await chrome.storage.local.set({ vBrowserLock: DEFAULT_STATE });
  }
});

// On browser startup, optionally auto-lock
chrome.runtime.onStartup.addListener(async () => {
  const state = await getState();
  if (state.isSetup && state.autoLockOnStartup) {
    await lockBrowser();
  }
  // Restart alarm if auto-lock was enabled
  if (state.autoLockEnabled && state.isSetup && !state.isLocked) {
    resetAlarm(state.timeoutMinutes);
  }
});

// ── Alarm Handler ───────────────────────────────────────────────
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === ALARM_NAME) {
    const state = await getState();
    if (state.isSetup && state.autoLockEnabled && !state.isLocked) {
      await lockBrowser();
    }
  }
});

// ── Message Handler ─────────────────────────────────────────────
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender).then(sendResponse).catch((err) => {
    console.error('Message handling error:', err);
    sendResponse({ success: false, error: err.message });
  });
  return true; // keep channel open for async
});

async function handleMessage(message, sender) {
  const { action, payload } = message;

  switch (action) {
    case 'GET_STATE': {
      const state = await getState();
      return { success: true, state };
    }

    case 'SETUP_PASSWORD': {
      const { passwordHash, securityQuestion, securityAnswerHash } = payload;
      await updateState({
        isSetup: true,
        passwordHash,
        securityQuestion: securityQuestion || '',
        securityAnswerHash: securityAnswerHash || ''
      });
      resetAlarm((await getState()).timeoutMinutes);
      return { success: true };
    }

    case 'LOCK_NOW': {
      await lockBrowser();
      return { success: true };
    }

    case 'UNLOCK': {
      const { passwordHash } = payload;
      return await attemptUnlock(passwordHash);
    }

    case 'RESET_PASSWORD': {
      const { securityAnswerHash, newPasswordHash } = payload;
      const state = await getState();
      if (state.securityAnswerHash && state.securityAnswerHash === securityAnswerHash) {
        await updateState({
          passwordHash: newPasswordHash,
          failedAttempts: 0,
          lockoutUntil: 0
        });
        return { success: true };
      }
      return { success: false, error: 'Incorrect security answer' };
    }

    case 'CHANGE_PASSWORD': {
      const { oldPasswordHash, newPasswordHash } = payload;
      const state = await getState();
      if (state.passwordHash === oldPasswordHash) {
        await updateState({ passwordHash: newPasswordHash });
        return { success: true };
      }
      return { success: false, error: 'Current password is incorrect' };
    }

    case 'UPDATE_SETTINGS': {
      const updates = payload;
      await updateState(updates);
      const state = await getState();
      if (state.autoLockEnabled && !state.isLocked) {
        resetAlarm(state.timeoutMinutes);
      } else {
        chrome.alarms.clear(ALARM_NAME);
      }
      return { success: true };
    }

    case 'ACTIVITY_DETECTED': {
      const state = await getState();
      if (state.autoLockEnabled && !state.isLocked && state.isSetup) {
        resetAlarm(state.timeoutMinutes);
      }
      return { success: true };
    }

    case 'CHECK_LOCK_STATUS': {
      const state = await getState();
      return { success: true, isLocked: state.isLocked, isSetup: state.isSetup };
    }

    default:
      return { success: false, error: 'Unknown action' };
  }
}

// ── Lock / Unlock Logic ─────────────────────────────────────────
async function lockBrowser() {
  await updateState({ isLocked: true });
  chrome.alarms.clear(ALARM_NAME);

  // Inject lock overlay into all existing tabs
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    if (tab.id && isInjectableTab(tab.url)) {
      try {
        await chrome.tabs.sendMessage(tab.id, { action: 'SHOW_LOCK' });
      } catch {
        // Tab might not have content script yet; inject it
        try {
          await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            files: ['content.js']
          });
          await chrome.scripting.insertCSS({
            target: { tabId: tab.id },
            files: ['content-styles.css']
          });
          await chrome.tabs.sendMessage(tab.id, { action: 'SHOW_LOCK' });
        } catch (e) {
          // Some tabs (chrome://) can't be injected — ignore
        }
      }
    }
  }
}

async function attemptUnlock(passwordHash) {
  const state = await getState();
  const now = Date.now();

  // Check lockout
  if (state.lockoutUntil > now) {
    const remaining = Math.ceil((state.lockoutUntil - now) / 1000);
    return { success: false, error: `Too many attempts. Try again in ${remaining}s`, locked: true };
  }

  if (state.passwordHash === passwordHash) {
    // Correct password
    await updateState({
      isLocked: false,
      failedAttempts: 0,
      lockoutUntil: 0
    });
    // Remove lock overlays from all tabs
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (tab.id && isInjectableTab(tab.url)) {
        try {
          await chrome.tabs.sendMessage(tab.id, { action: 'HIDE_LOCK' });
        } catch { /* ignore */ }
      }
    }
    // Restart inactivity alarm
    if (state.autoLockEnabled) {
      resetAlarm(state.timeoutMinutes);
    }
    return { success: true };
  } else {
    // Wrong password
    const attempts = state.failedAttempts + 1;
    const lockoutUntil = attempts >= MAX_FAILED_ATTEMPTS
      ? now + (LOCKOUT_DURATION * 1000)
      : 0;
    const newAttempts = attempts >= MAX_FAILED_ATTEMPTS ? 0 : attempts;

    await updateState({
      failedAttempts: newAttempts,
      lockoutUntil
    });

    if (lockoutUntil > 0) {
      return { success: false, error: `Too many failed attempts. Locked for ${LOCKOUT_DURATION}s`, locked: true };
    }
    return { success: false, error: 'Incorrect password', attemptsLeft: MAX_FAILED_ATTEMPTS - attempts };
  }
}

// ── Tab Navigation: Reapply lock on new/refreshed tabs ──────────
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete' && isInjectableTab(tab.url)) {
    const state = await getState();
    if (state.isLocked) {
      try {
        await chrome.tabs.sendMessage(tabId, { action: 'SHOW_LOCK' });
      } catch {
        try {
          await chrome.scripting.executeScript({
            target: { tabId },
            files: ['content.js']
          });
          await chrome.scripting.insertCSS({
            target: { tabId },
            files: ['content-styles.css']
          });
          setTimeout(async () => {
            try {
              await chrome.tabs.sendMessage(tabId, { action: 'SHOW_LOCK' });
            } catch { /* ignore */ }
          }, 200);
        } catch { /* ignore chrome:// tabs */ }
      }
    }
  }
});

// ── Utility Functions ───────────────────────────────────────────
function isInjectableTab(url) {
  if (!url) return false;
  return url.startsWith('http://') || url.startsWith('https://');
}

async function getState() {
  const data = await chrome.storage.local.get('vBrowserLock');
  return data.vBrowserLock || DEFAULT_STATE;
}

async function updateState(updates) {
  const state = await getState();
  const newState = { ...state, ...updates };
  await chrome.storage.local.set({ vBrowserLock: newState });
  return newState;
}

function resetAlarm(minutes) {
  chrome.alarms.clear(ALARM_NAME);
  chrome.alarms.create(ALARM_NAME, { delayInMinutes: minutes });
}
