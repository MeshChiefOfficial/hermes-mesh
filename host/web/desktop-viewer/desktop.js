import RFB from './novnc/core/rfb.js';

const params = new URLSearchParams(location.search);
const port = (params.get('port') || '').replace(/[^0-9]/g, '');
const host = (params.get('host') || location.hostname || '127.0.0.1').replace(/[^a-zA-Z0-9._:-]/g, '');
const path = (params.get('path') || 'websockify').replace(/^\/+/, '');
const label = params.get('name') || (port ? `${host}:${port}` : 'Remote Desktop');
const viewOnly = params.get('view_only') === '1';

const dot = document.getElementById('dv-dot');
const titleEl = document.getElementById('dv-title');
const statusEl = document.getElementById('dv-status');
const screenEl = document.getElementById('screen');
const emptyEl = document.getElementById('dv-empty');
const emptyTitle = document.getElementById('dv-empty-title');
const emptyMsg = document.getElementById('dv-empty-msg');
const authForm = document.getElementById('dv-auth');
const passInput = document.getElementById('dv-pass');
const scaleBtn = document.getElementById('dv-scale');
const reconnectBtn = document.getElementById('dv-reconnect');
const fsBtn = document.getElementById('dv-fs');

titleEl.textContent = label;
document.title = `${label} · Hermes Mesh`;

let rfb = null;
let fitMode = true;

function setState(kind, text) {
  dot.className = 'dv-dot' + (kind ? ' ' + kind : '');
  statusEl.textContent = text;
}

function showOverlay(title, msg, askPass = false) {
  emptyTitle.textContent = title;
  emptyMsg.textContent = msg;
  authForm.hidden = !askPass;
  emptyEl.hidden = false;
  if (askPass) passInput.focus();
}

function connect(password = '') {
  if (!port) {
    setState('', 'No port selected');
    showOverlay('No desktop selected', 'Open this viewer from the Remote Desktops card or pass ?port=6080&name=My+Desktop.');
    return;
  }
  if (rfb) {
    try { rfb.disconnect(); } catch {}
    rfb = null;
  }
  emptyEl.hidden = true;
  setState('', 'Connecting…');
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const url = `${proto}://${host}:${port}/${path}`;
  try {
    rfb = new RFB(screenEl, url, password ? { credentials: { password } } : {});
    rfb.scaleViewport = fitMode;
    rfb.resizeSession = false;
    rfb.viewOnly = viewOnly;
    rfb.addEventListener('connect', () => {
      emptyEl.hidden = true;
      setState('on', viewOnly ? 'Connected (view only)' : 'Connected');
    });
    rfb.addEventListener('disconnect', (e) => {
      const clean = e.detail && e.detail.clean;
      setState(clean ? '' : 'err', clean ? 'Disconnected' : 'Connection lost');
      showOverlay(clean ? 'Disconnected' : 'Could not reach desktop', `Check that websockify/VNC is running on ${host}:${port} and tap Reconnect.`);
    });
    rfb.addEventListener('credentialsrequired', () => {
      setState('', 'Password required');
      showOverlay('VNC Password Required', `Enter the VNC password for ${label}.`, true);
    });
  } catch (err) {
    setState('err', 'Error');
    showOverlay('Connection error', String(err && err.message || err));
  }
}

authForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const pw = passInput.value;
  passInput.value = '';
  if (rfb) {
    emptyEl.hidden = true;
    rfb.sendCredentials({ password: pw });
  } else {
    connect(pw);
  }
});

scaleBtn.addEventListener('click', () => {
  fitMode = !fitMode;
  scaleBtn.textContent = fitMode ? 'Fit' : '1:1';
  if (rfb) rfb.scaleViewport = fitMode;
});

reconnectBtn.addEventListener('click', () => connect());
fsBtn.addEventListener('click', () => {
  if (!document.fullscreenElement) document.documentElement.requestFullscreen?.();
  else document.exitFullscreen?.();
});

connect();
