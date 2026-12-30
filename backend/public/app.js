const API_BASE = window.location.origin;
const TOKEN_KEY = 'mh_auth_token';
const USER_KEY = 'mh_auth_user';

let selectedType = 'MEDICAL';
let map = null;
let markersLayer = null;
let userMarker = null;
let userAccuracyCircle = null;
let currentAccuracy = 10;
let hasCenteredOnUser = false;
let holdTimer = null;
let holdStart = 0;
const HOLD_MS = 3000;
const CIRCUMFERENCE = 515.22;

function getAuthToken() {
  return localStorage.getItem(TOKEN_KEY);
}

function getAuthUser() {
  try {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function setAuthSession(token, user) {
  if (token && user) {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(USER_KEY, JSON.stringify(user));
  } else {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
  }
  updateAuthUI();
}

function updateAuthUI() {
  const user = getAuthUser();
  const btnText = document.getElementById('authBtnText');
  if (!btnText) return;
  if (user) {
    btnText.textContent = `${user.name || user.email} · Logout`;
  } else {
    btnText.textContent = 'Login / Sign Up';
  }
}

function showToast(message, isError = false) {
  const container = document.getElementById('toastContainer');
  if (!container) return;
  const el = document.createElement('div');
  el.className = `toast${isError ? ' error' : ''}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), 4000);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function setUserLocation(lat, lng, accuracy = null, source = 'GPS') {
  const latEl = document.getElementById('latitude');
  const lngEl = document.getElementById('longitude');
  const gpsText = document.getElementById('gpsStatusText');
  if (latEl) latEl.value = Number(lat).toFixed(6);
  if (lngEl) lngEl.value = Number(lng).toFixed(6);
  if (accuracy != null) currentAccuracy = Math.round(accuracy);

  if (gpsText) {
    gpsText.textContent =
      accuracy != null
        ? `${source} locked (±${Math.round(accuracy)} m)`
        : `${source} pinned (${Number(lat).toFixed(4)}, ${Number(lng).toFixed(4)})`;
  }

  if (map && typeof window.L !== 'undefined') {
    if (!userMarker) {
      userMarker = L.circleMarker([lat, lng], {
        radius: 8,
        color: '#FFFFFF',
        fillColor: '#2196F3',
        fillOpacity: 1,
        weight: 2.5,
      })
        .bindPopup('Your Current Location')
        .addTo(map);
    } else {
      userMarker.setLatLng([lat, lng]);
    }

    if (accuracy != null) {
      if (!userAccuracyCircle) {
        userAccuracyCircle = L.circle([lat, lng], {
          radius: accuracy,
          color: '#2196F3',
          fillColor: '#2196F3',
          fillOpacity: 0.12,
          weight: 1,
        }).addTo(map);
      } else {
        userAccuracyCircle.setLatLng([lat, lng]).setRadius(accuracy);
      }
    }

    if (!hasCenteredOnUser) {
      map.setView([lat, lng], 15);
      hasCenteredOnUser = true;
    }
  }
}

function startHighAccuracyGPS(forceRecenter = false) {
  const gpsText = document.getElementById('gpsStatusText');
  if (!navigator.geolocation) {
    if (gpsText) gpsText.textContent = 'Browser GPS unavailable — click map to pin exact location.';
    return;
  }

  if (forceRecenter) hasCenteredOnUser = false;
  if (gpsText) gpsText.textContent = 'Acquiring high-accuracy GPS…';

  const opts = { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 };

  navigator.geolocation.getCurrentPosition(
    (pos) => {
      setUserLocation(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy, 'High-Accuracy GPS');
    },
    (err) => {
      if (gpsText) {
        gpsText.textContent = `GPS ${err.code === 1 ? 'permission denied' : 'unavailable'} — click map to set exact pin.`;
      }
    },
    opts
  );

  navigator.geolocation.watchPosition(
    (pos) => {
      if (!currentAccuracy || pos.coords.accuracy <= currentAccuracy + 25) {
        setUserLocation(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy, 'Live GPS');
      }
    },
    () => {},
    opts
  );
}

function initMap() {
  const mapEl = document.getElementById('map');
  const fallback = document.getElementById('mapFallback');
  if (typeof window.L === 'undefined' || !mapEl) {
    if (fallback) fallback.textContent = 'Map tiles unavailable offline — coordinates still active.';
    return;
  }

  try {
    map = L.map(mapEl).setView([20.5937, 78.9629], 5);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map);
    markersLayer = L.layerGroup().addTo(map);

    map.on('click', (e) => {
      hasCenteredOnUser = true;
      setUserLocation(e.latlng.lat, e.latlng.lng, null, 'Manual Pin');
      showToast('Pinned exact location from map.');
    });

    if (fallback) fallback.style.display = 'none';
  } catch {
    if (fallback) fallback.textContent = 'Unable to initialize map view.';
  }
}

function updateMapMarkers(alerts) {
  if (!map || !markersLayer || typeof window.L === 'undefined') return;
  markersLayer.clearLayers();
  alerts.forEach((a) => {
    const lat = Number(a.latitude);
    const lng = Number(a.longitude);
    if (Number.isNaN(lat) || Number.isNaN(lng)) return;
    const isResolved = a.status === 'RESOLVED';
    L.circleMarker([lat, lng], {
      radius: isResolved ? 7 : 10,
      color: isResolved ? '#00D9A3' : '#E53935',
      fillColor: isResolved ? '#00D9A3' : '#E53935',
      fillOpacity: 0.65,
      weight: 2,
    })
      .bindPopup(
        `<strong>${escapeHtml(a.alert_type || 'SOS')}</strong> (${escapeHtml(a.severity || 'HIGH')})<br/>Status: ${escapeHtml(a.status)}`
      )
      .addTo(markersLayer);
  });
}

async function checkHealth() {
  const dot = document.getElementById('backendDot');
  const text = document.getElementById('backendStatusText');
  try {
    const res = await fetch(`${API_BASE}/api/v1/health`);
    const data = await res.json();
    dot.className = 'dot dot-ok';
    text.textContent = `API OK (${data.database === 'connected' ? 'PostgreSQL' : 'Local Store'})`;
  } catch {
    dot.className = 'dot dot-err';
    text.textContent = 'API Offline';
  }
}

async function loadSafetyScore() {
  try {
    const res = await fetch(`${API_BASE}/api/v1/user/safety-score`);
    if (!res.ok) return;
    const data = await res.json();
    if (data.safetyScore != null) {
      document.getElementById('safetyScoreVal').textContent = data.safetyScore;
    }
  } catch {
    // Non-fatal
  }
}

async function loadAlerts() {
  const listEl = document.getElementById('alertsList');
  const countEl = document.getElementById('alertsCount');
  try {
    const res = await fetch(`${API_BASE}/api/v1/emergency`);
    const data = await res.json();
    const alerts = Array.isArray(data.alerts) ? data.alerts : [];
    const activeCount = alerts.filter((a) => a.status !== 'RESOLVED').length;
    countEl.textContent = activeCount;

    const chip = document.getElementById('userSafetyChip');
    if (activeCount > 0) {
      chip.textContent = `${activeCount} Active Alert${activeCount > 1 ? 's' : ''}`;
      chip.className = 'status-chip alert';
    } else {
      chip.textContent = 'You are safe';
      chip.className = 'status-chip safe';
    }

    updateMapMarkers(alerts);

    if (alerts.length === 0) {
      listEl.innerHTML = '<div class="empty-state">No emergency alerts recorded yet.</div>';
      return;
    }

    listEl.innerHTML = alerts
      .map((a) => {
        const isResolved = a.status === 'RESOLVED';
        const timeStr = a.created_at ? new Date(a.created_at).toLocaleTimeString() : '';
        return `
          <article class="alert-card ${isResolved ? 'resolved' : ''}">
            <div class="alert-top">
              <span class="alert-title">${escapeHtml(a.alert_type || 'SOS')} · ${escapeHtml(a.severity || 'HIGH')}</span>
              <span class="alert-badge ${isResolved ? 'resolved' : 'active'}">${escapeHtml(a.status)}</span>
            </div>
            <div class="alert-meta">
              ${Number(a.latitude).toFixed(4)}, ${Number(a.longitude).toFixed(4)} ${timeStr ? `· ${escapeHtml(timeStr)}` : ''}
            </div>
            ${a.description ? `<div>${escapeHtml(a.description)}</div>` : ''}
            ${
              !isResolved
                ? `<div class="alert-actions">
                     <button type="button" class="btn-small respond" data-action="respond" data-id="${escapeHtml(a.alert_id)}">Respond</button>
                     <button type="button" class="btn-small resolve" data-action="resolve" data-id="${escapeHtml(a.alert_id)}">I'm Safe / Resolve</button>
                   </div>`
                : ''
            }
          </article>
        `;
      })
      .join('');
  } catch {
    listEl.innerHTML = '<div class="empty-state">Unable to load alerts from backend.</div>';
  }
}

async function triggerEmergency() {
  const latitude = parseFloat(document.getElementById('latitude').value);
  const longitude = parseFloat(document.getElementById('longitude').value);
  const severity = document.getElementById('severity').value;
  const description = document.getElementById('description').value.trim();

  if (Number.isNaN(latitude) || Number.isNaN(longitude)) {
    showToast('Waiting for GPS — or click on the map to pin your location.', true);
    return;
  }

  const headers = { 'Content-Type': 'application/json' };
  const token = getAuthToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  try {
    const res = await fetch(`${API_BASE}/api/v1/emergency/trigger`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        latitude,
        longitude,
        accuracy: currentAccuracy || 10,
        emergencyType: selectedType,
        severity,
        description,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || 'Failed to trigger emergency');

    if (data.policeETA) {
      document.getElementById('policeEtaVal').textContent = `${data.policeETA} min`;
    }
    showToast(`Emergency Alert Sent (${selectedType}) — ID: ${String(data.alertId).slice(0, 8)}…`);
    document.getElementById('description').value = '';
    if (map) map.setView([latitude, longitude], 15);
    loadAlerts();
  } catch (err) {
    showToast(`Error: ${err.message}`, true);
  }
}

async function handleAlertAction(action, alertId) {
  const headers = { 'Content-Type': 'application/json' };
  const token = getAuthToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  try {
    if (action === 'respond') {
      const lat = parseFloat(document.getElementById('latitude').value) || 0;
      const lng = parseFloat(document.getElementById('longitude').value) || 0;
      const res = await fetch(`${API_BASE}/api/v1/responder/accept/${encodeURIComponent(alertId)}`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ estimatedArrivalMin: 5, latitude: lat, longitude: lng }),
      });
      if (!res.ok) throw new Error('Could not accept alert');
      showToast('Responder dispatched (ETA 5 min).');
    } else if (action === 'resolve') {
      const res = await fetch(`${API_BASE}/api/v1/emergency/${encodeURIComponent(alertId)}/resolve`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ resolutionType: 'USER_SAFE', notes: 'Marked safe from web portal' }),
      });
      if (!res.ok) throw new Error('Could not resolve alert');
      showToast('Alert marked as resolved.');
    }
    loadAlerts();
  } catch (err) {
    showToast(err.message, true);
  }
}

function setupHoldButton() {
  const btn = document.getElementById('sosHoldBtn');
  const ring = document.getElementById('sosProgressCircle');
  const hint = document.getElementById('sosHint');
  const label = document.getElementById('sosLabel');
  if (!btn || !ring) return;

  const resetHold = () => {
    if (holdTimer) {
      cancelAnimationFrame(holdTimer);
      holdTimer = null;
    }
    btn.classList.remove('holding');
    ring.style.strokeDashoffset = CIRCUMFERENCE;
    label.textContent = 'EMERGENCY';
    hint.textContent = 'Hold for 3s to activate';
  };

  const tick = () => {
    const elapsed = performance.now() - holdStart;
    const progress = Math.min(elapsed / HOLD_MS, 1);
    ring.style.strokeDashoffset = CIRCUMFERENCE * (1 - progress);
    const remaining = Math.max(0, Math.ceil((HOLD_MS - elapsed) / 1000));
    hint.textContent = remaining > 0 ? `Keep holding (${remaining}s)…` : 'Sending alert…';

    if (progress >= 1) {
      resetHold();
      triggerEmergency();
      return;
    }
    holdTimer = requestAnimationFrame(tick);
  };

  const startHold = (e) => {
    e.preventDefault();
    if (holdTimer) return;
    holdStart = performance.now();
    btn.classList.add('holding');
    label.textContent = 'HOLDING';
    holdTimer = requestAnimationFrame(tick);
  };

  btn.addEventListener('mousedown', startHold);
  btn.addEventListener('touchstart', startHold, { passive: false });
  ['mouseup', 'mouseleave', 'touchend', 'touchcancel'].forEach((evt) => {
    btn.addEventListener(evt, resetHold);
  });
}

function connectWebSocket() {
  const wsDot = document.getElementById('wsDot');
  const wsText = document.getElementById('wsStatusText');
  const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';

  try {
    const ws = new WebSocket(`${wsProtocol}//${window.location.host}`);
    ws.onopen = () => {
      wsDot.className = 'dot dot-ok';
      wsText.textContent = 'Live Sync On';
    };
    ws.onmessage = () => loadAlerts();
    ws.onclose = () => {
      wsDot.className = 'dot dot-warn';
      wsText.textContent = 'Reconnecting…';
      setTimeout(connectWebSocket, 4000);
    };
    ws.onerror = () => {
      wsDot.className = 'dot dot-err';
      wsText.textContent = 'WS Error';
    };
  } catch {
    wsDot.className = 'dot dot-err';
    wsText.textContent = 'WS Offline';
  }
}

function setupAuthModal() {
  const authModal = document.getElementById('authModal');
  const loginForm = document.getElementById('loginForm');
  const signupForm = document.getElementById('signupForm');
  const titleEl = document.getElementById('authModalTitle');

  document.getElementById('authTriggerBtn').addEventListener('click', () => {
    if (getAuthUser()) {
      setAuthSession(null, null);
      showToast('Logged out.');
      return;
    }
    authModal.classList.remove('hidden');
  });

  document.getElementById('closeAuthModal').addEventListener('click', () => authModal.classList.add('hidden'));
  authModal.addEventListener('click', (e) => {
    if (e.target === authModal) authModal.classList.add('hidden');
  });

  document.querySelectorAll('.auth-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.auth-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      const isLogin = tab.dataset.tab === 'login';
      loginForm.classList.toggle('hidden', !isLogin);
      signupForm.classList.toggle('hidden', isLogin);
      titleEl.textContent = isLogin ? "Sign In to Mother's Hope" : "Create Mother's Hope Account";
    });
  });

  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await fetch(`${API_BASE}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: document.getElementById('loginEmail').value.trim(),
          password: document.getElementById('loginPassword').value,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.message || 'Login failed');
      setAuthSession(data.token, data.user);
      authModal.classList.add('hidden');
      showToast(`Welcome back, ${data.user.name}!`);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  signupForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await fetch(`${API_BASE}/api/v1/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: document.getElementById('signupName').value.trim(),
          email: document.getElementById('signupEmail').value.trim(),
          phone: document.getElementById('signupPhone').value.trim(),
          password: document.getElementById('signupPassword').value,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.message || 'Sign up failed');
      setAuthSession(data.token, data.user);
      authModal.classList.add('hidden');
      showToast(`Account created for ${data.user.name}!`);
    } catch (err) {
      showToast(err.message, true);
    }
  });
}

document.addEventListener('DOMContentLoaded', () => {
  initMap();
  startHighAccuracyGPS(true);
  setupHoldButton();
  setupAuthModal();
  updateAuthUI();
  checkHealth();
  loadSafetyScore();
  loadAlerts();
  connectWebSocket();

  document.getElementById('emergencyTypeGrid').addEventListener('click', (e) => {
    const chip = e.target.closest('.type-chip');
    if (!chip) return;
    document.querySelectorAll('.type-chip').forEach((c) => c.classList.remove('active'));
    chip.classList.add('active');
    selectedType = chip.dataset.type || 'OTHER';
  });

  document.getElementById('sosDetailsForm').addEventListener('submit', (e) => {
    e.preventDefault();
    triggerEmergency();
  });

  document.getElementById('alertsList').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    handleAlertAction(btn.dataset.action, btn.dataset.id);
  });

  document.getElementById('refreshAlertsBtn').addEventListener('click', loadAlerts);

  document.getElementById('centerMapBtn').addEventListener('click', () => {
    if (!map) return;
    const lat = parseFloat(document.getElementById('latitude').value);
    const lng = parseFloat(document.getElementById('longitude').value);
    if (!Number.isNaN(lat) && !Number.isNaN(lng)) {
      map.setView([lat, lng], 15);
    }
  });

  document.getElementById('locateMeBtn').addEventListener('click', () => startHighAccuracyGPS(true));

  const aiModal = document.getElementById('aiModal');
  document.getElementById('aiTipsBtn').addEventListener('click', () => aiModal.classList.remove('hidden'));
  document.getElementById('closeAiModal').addEventListener('click', () => aiModal.classList.add('hidden'));
  aiModal.addEventListener('click', (e) => {
    if (e.target === aiModal) aiModal.classList.add('hidden');
  });
});
