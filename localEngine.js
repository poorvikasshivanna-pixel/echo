/**
 * Browser-only & Cross-Device Relay Engine for Project ECHO.
 * Activates automatically when running without Node.js (e.g., Netlify Drop / GitHub Pages / static host).
 * - Same-browser tabs sync via BroadcastChannel + localStorage.
 * - Cross-device (phones <-> digi board) sync via public MQTT-over-WebSocket (wss://broker.emqx.io:8084/mqtt).
 */
(function () {
  const STORAGE_KEY = 'echo_local_rooms_v1';
  const HOST_ID_KEY = 'echo_host_id_v1';
  const CHANNEL_NAME = 'project_echo_sync';
  const MQTT_URL = 'wss://broker.emqx.io:8084/mqtt';
  const STUDENT_PASS = 'ECHO2026';
  const TEACHER_PASS = 'TEACH2026';
  const UPVOTE_QUORUM = 3;
  const CONFUSION_WINDOW_MS = 2 * 60 * 1000;

  const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(CHANNEL_NAME) : null;
  const listeners = new Set();

  function getOrCreateHostId() {
    try {
      let id = localStorage.getItem(HOST_ID_KEY);
      if (!id) {
        id = Math.random().toString(36).slice(2, 8).toUpperCase();
        localStorage.setItem(HOST_ID_KEY, id);
      }
      return id;
    } catch {
      return 'ECHO01';
    }
  }

  function loadRooms() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) return JSON.parse(raw);
    } catch { /* ignore */ }

    const now = Date.now();
    const seedPings = [];
    for (let i = 0; i < 16; i++) {
      seedPings.push({ at: now - i * 4000 });
    }
    const initial = {
      CSE101: {
        code: 'CSE101',
        title: 'CSE101 — Algorithms & Statistics',
        passcode: STUDENT_PASS,
        isDemo: true,
        baselineConnected: 63,
        remotePeers: 0,
        createdAt: now - (24 * 60 + 15) * 1000,
        isPaused: false,
        pings: seedPings,
        doubts: [
          {
            id: 'd-seed-1',
            text: 'Can you explain why the denominator is N-1 instead of N in sample variance?',
            upvotes: 18,
            voters: [],
            createdAt: now - 180000
          },
          {
            id: 'd-seed-2',
            text: 'Does this time complexity hold true for directed cyclic graphs?',
            upvotes: 9,
            voters: [],
            createdAt: now - 120000
          }
        ]
      }
    };
    saveRooms(initial);
    return initial;
  }

  function saveRooms(rooms) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(rooms));
    } catch { /* ignore */ }
  }

  function getSnapshot(room) {
    const now = Date.now();
    const cutoff = now - CONFUSION_WINDOW_MS;
    room.pings = (room.pings || []).filter((p) => p.at >= cutoff);
    const connectedCount = (room.baselineConnected || 0) + (room.remotePeers || 0) + 1;
    const confusedCount = room.pings.length;
    const ratio = Math.min(confusedCount / Math.max(connectedCount, 1), 1);
    const comprehensionIndex = Math.max(0, Math.round((1 - ratio) * 100));
    const sorted = [...room.doubts].sort((a, b) => b.upvotes - a.upvotes || b.createdAt - a.createdAt);

    return {
      code: room.code,
      title: room.title,
      isDemo: room.isDemo,
      isPaused: room.isPaused,
      connectedCount,
      confusedCount,
      comprehensionIndex,
      pacingAdvisory: ratio > 0.15,
      elapsedSeconds: Math.floor((now - room.createdAt) / 1000),
      topDoubts: sorted.filter((d) => d.upvotes >= UPVOTE_QUORUM).slice(0, 2).map((d) => ({
        id: d.id, text: d.text, upvotes: d.upvotes
      })),
      allDoubts: sorted.map((d) => ({
        id: d.id, text: d.text, upvotes: d.upvotes, meetsQuorum: d.upvotes >= UPVOTE_QUORUM
      }))
    };
  }

  function validateDoubt(raw) {
    const text = String(raw || '').replace(/\s+/g, ' ').trim();
    if (text.length < 5) return { ok: false, reason: 'Doubt must be at least 5 characters.' };
    if (text.length > 80) return { ok: false, reason: 'Doubt cannot exceed 80 characters.' };
    if (/(https?:\/\/|www\.)/i.test(text)) return { ok: false, reason: 'Links are blocked.' };
    if (/\b(fuck|shit|skibidi|sigma|bruh)\b/i.test(text)) {
      return { ok: false, reason: 'Blocked by heuristic profanity & meme filter.' };
    }
    return { ok: true, cleaned: text };
  }

  function buildQrFallbackUrl(joinUrl) {
    if (navigator.onLine && !joinUrl.startsWith('file:')) {
      return `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(joinUrl)}`;
    }
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">
      <rect width="200" height="200" fill="#f8fafc"/>
      <text x="100" y="92" text-anchor="middle" font-family="monospace" font-size="13" fill="#0a0f1c" font-weight="bold">OFFLINE MODE</text>
      <text x="100" y="114" text-anchor="middle" font-family="monospace" font-size="11" fill="#475569">Use Room Code</text>
    </svg>`;
    return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
  }

  channel?.addEventListener('message', (e) => {
    if (e.data?.type === 'room_state') {
      for (const fn of listeners) fn({ type: 'room_state', data: e.data.data });
    }
  });

  window.ECHO_LOCAL = {
    authStudent(roomCode, passcode) {
      const code = String(roomCode || '').toUpperCase().trim();
      const rooms = loadRooms();
      const room = rooms[code];
      const expected = room ? room.passcode : STUDENT_PASS;
      if (passcode !== expected) return { ok: false, error: 'Invalid classroom passcode.' };
      return { ok: true, token: `local-stu-${code}`, roomCode: code };
    },
    authTeacher(passcode) {
      if (passcode !== TEACHER_PASS) return { ok: false, error: 'Invalid teacher password.' };
      return { ok: true, token: 'local-teacher' };
    },
    getRoomMeta(code) {
      const rooms = loadRooms();
      const room = rooms[String(code || 'CSE101').toUpperCase()];
      if (!room) return null;
      const hostId = getOrCreateHostId();
      const base = location.href.replace(/[^/]*$/, '');
      const joinUrl = `${base}student.html?room=${encodeURIComponent(room.code)}&host=${encodeURIComponent(hostId)}`;
      return { ...getSnapshot(room), joinUrl, qrDataUrl: buildQrFallbackUrl(joinUrl) };
    },
    createRoom(passcode) {
      const rooms = loadRooms();
      const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      let code = '';
      for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
      rooms[code] = {
        code,
        title: 'Live Lecture Session',
        passcode: passcode || STUDENT_PASS,
        isDemo: false,
        baselineConnected: 0,
        remotePeers: 0,
        createdAt: Date.now(),
        isPaused: false,
        pings: [],
        doubts: []
      };
      saveRooms(rooms);
      return this.getRoomMeta(code);
    },
    connect(roomCode, handlers, opts = {}) {
      const code = String(roomCode || 'CSE101').toUpperCase();
      const role = opts.role || 'student';
      const hostId = opts.hostId || getOrCreateHostId();
      const inTopic = `echo/v1/${hostId}/${code}/in`;
      const outTopic = `echo/v1/${hostId}/${code}/out`;

      let mqttClient = null;

      function applyAction(payload) {
        const all = loadRooms();
        const r = all[code];
        if (!r) return null;

        if (payload.type === 'peer_hello') {
          r.remotePeers = (r.remotePeers || 0) + 1;
          saveRooms(all);
          return { broadcast: true };
        }
        if (payload.type === 'confusion_ping') {
          if (r.isPaused) return { rejected: 'Session paused by professor.' };
          r.pings.push({ at: Date.now() });
          saveRooms(all);
          return { accepted: 'confusion_ping', broadcast: true };
        }
        if (payload.type === 'submit_doubt') {
          if (r.isPaused) return { rejected: 'Session paused by professor.' };
          const v = validateDoubt(payload.text);
          if (!v.ok) return { rejected: v.reason };
          r.doubts.push({
            id: `d-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
            text: v.cleaned,
            upvotes: 1,
            voters: [],
            createdAt: Date.now()
          });
          saveRooms(all);
          return { accepted: 'submit_doubt', broadcast: true };
        }
        if (payload.type === 'upvote_doubt') {
          if (r.isPaused) return { rejected: 'Session paused by professor.' };
          const d = r.doubts.find((x) => x.id === payload.doubtId);
          if (d) {
            d.upvotes += 1;
            saveRooms(all);
            return { broadcast: true };
          }
          return null;
        }
        if (payload.type === 'toggle_pause') {
          r.isPaused = !r.isPaused;
          saveRooms(all);
          return { broadcast: true };
        }
        if (payload.type === 'resolve_doubt') {
          r.doubts = r.doubts.filter((x) => x.id !== payload.doubtId);
          saveRooms(all);
          return { broadcast: true };
        }
        if (payload.type === 'end_session') {
          if (!r.isDemo) {
            delete all[code];
            saveRooms(all);
          }
          return { ended: true, isDemo: r.isDemo };
        }
        return null;
      }

      function emitState() {
        const all = loadRooms();
        const r = all[code];
        if (!r) return;
        const snap = getSnapshot(r);
        for (const fn of listeners) fn({ type: 'room_state', data: snap });
        channel?.postMessage({ type: 'room_state', roomCode: code, data: snap });
        if (mqttClient && mqttClient.connected && role === 'teacher') {
          mqttClient.publish(outTopic, JSON.stringify({ type: 'room_state', data: snap }), { retain: true });
        }
      }

      const listener = (msg) => {
        if (msg.type === 'room_state' && msg.data.code === code) {
          handlers.onState?.(msg.data);
        }
      };
      listeners.add(listener);

      if (window.mqtt && navigator.onLine) {
        try {
          mqttClient = window.mqtt.connect(MQTT_URL, { clean: true, reconnectPeriod: 3000 });
          mqttClient.on('connect', () => {
            if (role === 'teacher') {
              mqttClient.subscribe(inTopic);
              emitState();
            } else {
              mqttClient.subscribe(outTopic);
              mqttClient.publish(inTopic, JSON.stringify({ type: 'peer_hello' }));
            }
          });
          mqttClient.on('message', (topic, buf) => {
            let msg;
            try { msg = JSON.parse(buf.toString()); } catch { return; }
            if (role === 'teacher' && topic === inTopic) {
              const res = applyAction(msg);
              if (res?.broadcast) emitState();
            } else if (role === 'student' && topic === outTopic && msg.type === 'room_state') {
              handlers.onState?.(msg.data);
            }
          });
        } catch { /* fallback to BroadcastChannel */ }
      }

      setTimeout(() => {
        const num = Math.floor(10 + Math.random() * 89);
        handlers.onSession?.({ handle: `Anonymous #${num}` });
        const all = loadRooms();
        if (all[code]) handlers.onState?.(getSnapshot(all[code]));
      }, 20);

      return {
        send(payload) {
          // If student is connected via MQTT to a remote teacher host, publish over MQTT
          if (role === 'student' && mqttClient && mqttClient.connected && opts.hostId) {
            if (payload.type === 'submit_doubt') {
              const v = validateDoubt(payload.text);
              if (!v.ok) return handlers.onRejected?.({ reason: v.reason });
            }
            mqttClient.publish(inTopic, JSON.stringify(payload));
            if (payload.type === 'confusion_ping' || payload.type === 'submit_doubt') {
              handlers.onAccepted?.({ action: payload.type });
            }
            return;
          }

          const res = applyAction(payload);
          if (!res) return;
          if (res.rejected) return handlers.onRejected?.({ reason: res.rejected });
          if (res.accepted) handlers.onAccepted?.({ action: res.accepted });
          if (res.ended) return handlers.onEnded?.({ isDemo: res.isDemo });
          if (res.broadcast) emitState();
        },
        close() {
          listeners.delete(listener);
          mqttClient?.end(true);
        }
      };
    }
  };
})();
