(function () {
  const RING_CIRCUMFERENCE = 213.6;
  let useLocalEngine = location.protocol === 'file:';

  async function detectBackend() {
    if (useLocalEngine) return false;
    try {
      const res = await fetch('/api/health', { cache: 'no-store' });
      if (res.ok) return true;
    } catch { /* fallback to local */ }
    useLocalEngine = true;
    return false;
  }

  const backendReady = detectBackend();

  function formatElapsed(totalSeconds) {
    const mins = String(Math.floor(totalSeconds / 60)).padStart(2, '0');
    const secs = String(totalSeconds % 60).padStart(2, '0');
    return `${mins}:${secs}`;
  }

  function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  function storeGet(key) {
    try { return sessionStorage.getItem(key); } catch { return null; }
  }

  function storeSet(key, val) {
    try { sessionStorage.setItem(key, val); } catch { /* ignore */ }
  }

  function storeRemove(key) {
    try { sessionStorage.removeItem(key); } catch { /* ignore */ }
  }

  function connectRoom(roomCode, authToken, handlers, opts = {}) {
    if (useLocalEngine && window.ECHO_LOCAL) {
      return window.ECHO_LOCAL.connect(roomCode, handlers, opts);
    }
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/ws`);

    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({
        type: 'join',
        roomCode,
        authToken,
        sessionToken: storeGet(`echo_session_${roomCode}`)
      }));
    });

    ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (msg.type === 'session_assigned') {
        storeSet(`echo_session_${roomCode}`, msg.sessionToken);
        handlers.onSession?.(msg);
      } else if (msg.type === 'room_state') {
        handlers.onState?.(msg.data);
      } else if (msg.type === 'action_rejected') {
        handlers.onRejected?.(msg);
      } else if (msg.type === 'action_accepted') {
        handlers.onAccepted?.(msg);
      } else if (msg.type === 'session_ended') {
        handlers.onEnded?.(msg);
      } else if (msg.type === 'auth_required') {
        handlers.onAuthRequired?.(msg);
      } else if (msg.type === 'error') {
        handlers.onError?.(msg);
      }
    });

    return {
      send: (payload) => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify(payload));
        }
      },
      close: () => ws.close()
    };
  }

  function renderGauge(els, state) {
    const pct = state.comprehensionIndex;
    const healthy = !state.pacingAdvisory;
    const offset = RING_CIRCUMFERENCE * (1 - pct / 100);

    els.percent.textContent = `${pct}%`;
    els.percent.classList.toggle('healthy', healthy);
    els.status.textContent = healthy ? '(Optimal Pace)' : '(Pacing Advisory)';
    els.sub.textContent = `${state.confusedCount} students signaled confusion in the last 2 minutes`;
    els.ring.style.strokeDashoffset = offset.toFixed(1);
    els.ring.classList.toggle('healthy', healthy);
    els.gaugeText.textContent = `${pct}%`;
  }

  function renderPodiumDoubts(container, doubts, onResolve) {
    if (!doubts || doubts.length === 0) {
      container.innerHTML = `<div class="doubt-item" style="color:var(--text-dim);">No doubts have reached the 3-upvote quorum yet.</div>`;
      return;
    }
    container.innerHTML = doubts.map((d) => `
      <div class="doubt-item">
        <span>"${escapeHtml(d.text)}"</span>
        <div style="display:flex; align-items:center; gap:8px; flex-shrink:0;">
          <span class="pill">&#9650; ${d.upvotes}</span>
          <button type="button" class="btn btn-ghost btn-compact" data-resolve="${escapeHtml(d.id)}">Resolve</button>
        </div>
      </div>
    `).join('');

    container.querySelectorAll('[data-resolve]').forEach((btn) => {
      btn.addEventListener('click', () => onResolve(btn.getAttribute('data-resolve')));
    });
  }

  function renderStudentDoubts(container, doubts, onUpvote) {
    if (!doubts || doubts.length === 0) {
      container.innerHTML = `<div class="doubt-item" style="color:var(--text-dim);">No active doubts yet. Be the first to ask anonymously.</div>`;
      return;
    }
    container.innerHTML = doubts.map((d) => `
      <div class="doubt-item">
        <span>"${escapeHtml(d.text)}"</span>
        <button type="button" class="upvote-btn" data-upvote="${escapeHtml(d.id)}">&#9650; ${d.upvotes}</button>
      </div>
    `).join('');

    container.querySelectorAll('[data-upvote]').forEach((btn) => {
      btn.addEventListener('click', () => onUpvote(btn.getAttribute('data-upvote')));
    });
  }

  async function initPortalHub() {
    const qrImg = document.getElementById('hub-qr-img');
    const qrUrl = document.getElementById('hub-qr-url');
    const form = document.getElementById('hub-student-form');
    const roomInput = document.getElementById('hub-room-input');

    const hasBackend = await backendReady;
    if (hasBackend) {
      try {
        const res = await fetch('/api/rooms/CSE101');
        if (res.ok) {
          const data = await res.json();
          qrImg.src = data.qrDataUrl;
          qrUrl.textContent = data.joinUrl;
        }
      } catch { /* ignore */ }
    } else if (window.ECHO_LOCAL) {
      const data = window.ECHO_LOCAL.getRoomMeta('CSE101');
      if (data) {
        qrImg.src = data.qrDataUrl;
        qrUrl.textContent = data.joinUrl;
      }
    }

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const code = roomInput.value.trim().toUpperCase() || 'CSE101';
      location.href = `./student.html?room=${encodeURIComponent(code)}`;
    });
  }

  function initStudentPage() {
    const params = new URLSearchParams(location.search);
    let roomCode = (params.get('room') || 'CSE101').toUpperCase();
    const hostId = params.get('host') || null;

    const authView = document.getElementById('stu-auth-view');
    const appView = document.getElementById('stu-app-view');
    const logoutBtn = document.getElementById('stu-logout-btn');
    const authForm = document.getElementById('stu-auth-form');
    const authRoom = document.getElementById('stu-auth-room');
    const authPass = document.getElementById('stu-auth-pass');
    const authErr = document.getElementById('stu-auth-err');

    const roomLabel = document.getElementById('stu-room-label');
    const handleEl = document.getElementById('stu-handle');
    const confusedBtn = document.getElementById('stu-confused-btn');
    const feedbackMsg = document.getElementById('stu-feedback-msg');
    const doubtForm = document.getElementById('stu-doubt-form');
    const doubtInput = document.getElementById('stu-doubt-input');
    const charCount = document.getElementById('stu-char-count');
    const doubtsList = document.getElementById('stu-doubts-list');

    authRoom.value = roomCode;
    let client = null;

    function showFeedback(text, kind = '') {
      feedbackMsg.textContent = text;
      feedbackMsg.className = `status-msg ${kind}`.trim();
    }

    function showAuth(message = '') {
      if (client) {
        client.close();
        client = null;
      }
      authErr.textContent = message;
      authView.classList.remove('hidden');
      appView.classList.add('hidden');
      logoutBtn.classList.add('hidden');
    }

    function enterPortal(code, token) {
      roomCode = code;
      roomLabel.textContent = `${code} Live`;
      authView.classList.add('hidden');
      appView.classList.remove('hidden');
      logoutBtn.classList.remove('hidden');

      client = connectRoom(code, token, {
        onSession: (msg) => {
          handleEl.textContent = msg.handle;
          showFeedback('Zero-knowledge session active', 'ok');
        },
        onState: (state) => {
          confusedBtn.disabled = state.isPaused;
          if (state.isPaused) {
            showFeedback('Session paused by professor', 'err');
          }
          renderStudentDoubts(doubtsList, state.allDoubts, (id) => {
            client.send({ type: 'upvote_doubt', doubtId: id });
          });
        },
        onAccepted: (msg) => {
          if (msg.action === 'confusion_ping') {
            showFeedback('Pacing signal sent (1 tap / 3 min)', 'ok');
          } else if (msg.action === 'submit_doubt') {
            showFeedback('Doubt submitted anonymously', 'ok');
          }
        },
        onRejected: (msg) => showFeedback(msg.reason, 'err'),
        onAuthRequired: () => {
          storeRemove(`echo_stu_token_${code}`);
          showAuth('Session expired. Please re-enter classroom passcode.');
        },
        onError: (msg) => showFeedback(msg.reason, 'err')
      }, { role: 'student', hostId });
    }

    authForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      authErr.textContent = '';
      const code = authRoom.value.trim().toUpperCase();
      const passcode = authPass.value.trim();

      const hasBackend = await backendReady;
      if (!hasBackend && window.ECHO_LOCAL) {
        const localRes = window.ECHO_LOCAL.authStudent(code, passcode);
        if (!localRes.ok) {
          authErr.textContent = localRes.error;
          return;
        }
        storeSet(`echo_stu_token_${localRes.roomCode}`, localRes.token);
        history.replaceState(null, '', `?room=${encodeURIComponent(localRes.roomCode)}`);
        enterPortal(localRes.roomCode, localRes.token);
        return;
      }

      const res = await fetch('/api/auth/student', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomCode: code, passcode })
      });
      const data = await res.json();
      if (!res.ok) {
        authErr.textContent = data.error || 'Login failed.';
        return;
      }
      storeSet(`echo_stu_token_${data.roomCode}`, data.token);
      history.replaceState(null, '', `?room=${encodeURIComponent(data.roomCode)}`);
      enterPortal(data.roomCode, data.token);
    });

    logoutBtn.addEventListener('click', () => {
      storeRemove(`echo_stu_token_${roomCode}`);
      authPass.value = '';
      showAuth('');
    });

    doubtInput.addEventListener('input', () => {
      charCount.textContent = `${doubtInput.value.length} / 80`;
    });

    confusedBtn.addEventListener('click', () => {
      client?.send({ type: 'confusion_ping' });
    });

    doubtForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = doubtInput.value.trim();
      if (!text) return;
      client?.send({ type: 'submit_doubt', text });
      doubtInput.value = '';
      charCount.textContent = '0 / 80';
    });

    const existing = storeGet(`echo_stu_token_${roomCode}`);
    if (existing) {
      backendReady.then(() => enterPortal(roomCode, existing));
    }
  }

  async function initPodiumPage() {
    const params = new URLSearchParams(location.search);
    let roomCode = (params.get('room') || 'CSE101').toUpperCase();

    const authView = document.getElementById('hud-auth-view');
    const appView = document.getElementById('hud-app-view');
    const logoutBtn = document.getElementById('hud-logout-btn');
    const authForm = document.getElementById('hud-auth-form');
    const authPass = document.getElementById('hud-auth-pass');
    const authErr = document.getElementById('hud-auth-err');

    const els = {
      roomCode: document.getElementById('hud-room-code'),
      qrImg: document.getElementById('hud-qr-img'),
      qrUrl: document.getElementById('hud-qr-url'),
      newRoomForm: document.getElementById('hud-new-room-form'),
      newPassInput: document.getElementById('hud-new-pass'),
      pauseBtn: document.getElementById('hud-pause-btn'),
      purgeBtn: document.getElementById('hud-purge-btn'),
      title: document.getElementById('hud-title'),
      elapsed: document.getElementById('hud-elapsed'),
      percent: document.getElementById('hud-comp-percent'),
      status: document.getElementById('hud-comp-status'),
      sub: document.getElementById('hud-comp-sub'),
      ring: document.getElementById('hud-gauge-ring'),
      gaugeText: document.getElementById('hud-gauge-text'),
      doubts: document.getElementById('hud-doubts')
    };

    let client = null;
    let teacherToken = storeGet('echo_teacher_token');
    let elapsedTimer = null;
    let baseElapsed = 0;
    let lastSyncAt = 0;

    function stopElapsedTicker() {
      if (elapsedTimer) {
        clearInterval(elapsedTimer);
        elapsedTimer = null;
      }
    }

    function startElapsedTicker(seconds) {
      baseElapsed = seconds;
      lastSyncAt = Date.now();
      els.elapsed.textContent = `Elapsed: ${formatElapsed(baseElapsed)}`;
      if (!elapsedTimer) {
        elapsedTimer = setInterval(() => {
          const liveSecs = baseElapsed + Math.floor((Date.now() - lastSyncAt) / 1000);
          els.elapsed.textContent = `Elapsed: ${formatElapsed(liveSecs)}`;
        }, 1000);
      }
    }

    function showAuth(message = '') {
      stopElapsedTicker();
      if (client) {
        client.close();
        client = null;
      }
      authErr.textContent = message;
      authView.classList.remove('hidden');
      appView.classList.add('hidden');
      logoutBtn.classList.add('hidden');
    }

    async function loadRoom(code, token) {
      const hasBackend = await backendReady;
      let meta = null;
      if (!hasBackend && window.ECHO_LOCAL) {
        meta = window.ECHO_LOCAL.getRoomMeta(code);
      } else {
        const res = await fetch(`/api/rooms/${encodeURIComponent(code)}`);
        if (res.ok) meta = await res.json();
      }
      if (!meta) return;
      roomCode = meta.code;
      els.roomCode.textContent = meta.code;
      els.qrImg.src = meta.qrDataUrl;
      els.qrUrl.textContent = meta.joinUrl;

      authView.classList.add('hidden');
      appView.classList.remove('hidden');
      logoutBtn.classList.remove('hidden');

      if (client) client.close();
      client = connectRoom(roomCode, token, {
        onState: (state) => {
          els.title.textContent = `PODIUM HUD: ${state.code} (${state.connectedCount} CONNECTED)`;
          startElapsedTicker(state.elapsedSeconds);
          els.pauseBtn.textContent = state.isPaused ? 'Resume Session' : 'Pause Session (Kill-Switch)';
          renderGauge(els, state);
          renderPodiumDoubts(els.doubts, state.topDoubts, (id) => {
            client.send({ type: 'resolve_doubt', doubtId: id });
          });
        },
        onAuthRequired: () => {
          storeRemove('echo_teacher_token');
          showAuth('Teacher session expired. Please sign in again.');
        },
        onEnded: (msg) => {
          if (!msg.isDemo) {
            alert('Ephemeral session ended and all data purged.');
            history.replaceState(null, '', '?room=CSE101');
            loadRoom('CSE101', teacherToken);
          }
        }
      }, { role: 'teacher' });
    }

    authForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      authErr.textContent = '';
      const hasBackend = await backendReady;
      if (!hasBackend && window.ECHO_LOCAL) {
        const localRes = window.ECHO_LOCAL.authTeacher(authPass.value.trim());
        if (!localRes.ok) {
          authErr.textContent = localRes.error;
          return;
        }
        teacherToken = localRes.token;
        storeSet('echo_teacher_token', teacherToken);
        await loadRoom(roomCode, teacherToken);
        return;
      }

      const res = await fetch('/api/auth/teacher', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: authPass.value.trim() })
      });
      const data = await res.json();
      if (!res.ok) {
        authErr.textContent = data.error || 'Invalid teacher password.';
        return;
      }
      teacherToken = data.token;
      storeSet('echo_teacher_token', teacherToken);
      await loadRoom(roomCode, teacherToken);
    });

    logoutBtn.addEventListener('click', () => {
      storeRemove('echo_teacher_token');
      teacherToken = null;
      authPass.value = '';
      showAuth('');
    });

    els.newRoomForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const hasBackend = await backendReady;
      if (!hasBackend && window.ECHO_LOCAL) {
        const created = window.ECHO_LOCAL.createRoom(els.newPassInput.value.trim() || undefined);
        els.newPassInput.value = '';
        history.replaceState(null, '', `?room=${encodeURIComponent(created.code)}`);
        await loadRoom(created.code, teacherToken);
        return;
      }
      const res = await fetch('/api/rooms', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${teacherToken}`
        },
        body: JSON.stringify({
          title: 'Live Lecture Session',
          passcode: els.newPassInput.value.trim() || undefined
        })
      });
      if (res.status === 401) {
        storeRemove('echo_teacher_token');
        showAuth('Teacher authorization expired.');
        return;
      }
      if (res.ok) {
        const created = await res.json();
        els.newPassInput.value = '';
        history.replaceState(null, '', `?room=${encodeURIComponent(created.code)}`);
        await loadRoom(created.code, teacherToken);
      }
    });

    els.pauseBtn.addEventListener('click', () => client?.send({ type: 'toggle_pause' }));
    els.purgeBtn.addEventListener('click', () => client?.send({ type: 'end_session' }));

    if (teacherToken) {
      await loadRoom(roomCode, teacherToken);
    }
  }

  window.ECHO = {
    initPortalHub,
    initPodiumPage,
    initStudentPage
  };
})();
