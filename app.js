{
const $ = id => document.getElementById(id);
const PT16 = ['N','NNE','NE','ENE','L','ESE','SE','SSE','S','SSO','SO','OSO','O','ONO','NO','NNO'];
const NOME8 = ['norte','nordeste','leste','sudeste','sul','sudoeste','oeste','noroeste'];
const norm = d => ((d % 360) + 360) % 360;
const p16 = d => PT16[Math.round(norm(d) / 22.5) % 16];
const n8 = d => NOME8[Math.round(norm(d) / 45) % 8];
const store = { get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} } };
const note = t => { $('msg').textContent = t || ''; };
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---------- unidades e cores ---------- */
const UNITS = { 'km/h': 1, 'm/s': 1 / 3.6, 'nós': 1 / 1.852 };
let unit = store.get('unit') in UNITS ? store.get('unit') : 'km/h';
const fmt = kmh => Math.round(kmh * UNITS[unit]);
const STOPS = [[0,[91,127,191]],[8,[74,163,200]],[16,[63,191,159]],[24,[105,201,74]],[32,[216,210,59]],[42,[243,154,53]],[55,[226,70,59]],[70,[184,49,125]],[90,[106,43,143]]];
function color(s) {
  if (s <= 0) return STOPS[0][1];
  for (let i = 1; i < STOPS.length; i++) if (s <= STOPS[i][0]) {
    const [a, ca] = STOPS[i - 1], [b, cb] = STOPS[i], t = (s - a) / (b - a);
    return ca.map((c, k) => Math.round(c + (cb[k] - c) * t));
  }
  return STOPS[STOPS.length - 1][1];
}
const css = s => `rgb(${color(s).join(',')})`;
function drawLegend() {
  const max = 90;
  $('bar').style.background = `linear-gradient(90deg,${STOPS.map(([s, c]) => `rgb(${c}) ${(s / max * 100).toFixed(1)}%`).join(',')})`;
  const marks = unit === 'km/h' ? [0, 20, 40, 60, 80] : unit === 'm/s' ? [0, 5, 10, 15, 20, 25] : [0, 10, 20, 30, 40];
  $('bar').innerHTML = marks.map(m => `<span>${m}</span>`).join('');
  $('unit').textContent = unit;
}
drawLegend();
$('unit').addEventListener('click', () => {
  const ks = Object.keys(UNITS); unit = ks[(ks.indexOf(unit) + 1) % ks.length];
  store.set('unit', unit); drawLegend(); renderSheet(); renderHours();
});

/* ---------- mapa ---------- */
let last = null;
try { last = JSON.parse(store.get('lastPos')); } catch (e) {}
const map = new maplibregl.Map({
  container: 'map',
  style: 'https://tiles.openfreemap.org/styles/positron',
  center: last ? [last.lon, last.lat] : [-50, -15],
  zoom: last ? 13 : 3.5,
  attributionControl: { compact: true },
  pitchWithRotate: false,
  maxPitch: 0
});
map.touchZoomRotate.enableRotation();

/* ---------- estado ---------- */
let me = null;          // {lat, lon, acc}
let focus = null;       // ponto mostrado no painel {lat, lon, mine}
let point = null;       // previsão do ponto {time[], dir[], spd[], gust[]}
let grid = null;        // grade de vento para o mapa
let hours = [];         // horários (strings locais) a partir de agora
let hi = 0;             // índice do horário escolhido
let magHeading = null, decl = 0, hasCompass = false;
let follow = false, track = true;
let pin = null;

/* ---------- marcador "eu" ---------- */
const meEl = document.createElement('div');
meEl.className = 'me'; meEl.innerHTML = '<div class="cone"></div><div class="dot"></div>';
const meMarker = new maplibregl.Marker({ element: meEl, rotationAlignment: 'map', pitchAlignment: 'map' });

/* ---------- vento: amostragem ---------- */
function sample(lat, lon, h) {
  if (!grid) return null;
  const g = grid, row = g.idx[h]; if (row == null) return null;
  const fy = (lat - g.lat0) / g.dlat, fx = (lon - g.lon0) / g.dlon;
  if (fx < 0 || fy < 0 || fx > g.nx - 1 || fy > g.ny - 1) return null;
  const x0 = Math.min(Math.floor(fx), g.nx - 2), y0 = Math.min(Math.floor(fy), g.ny - 2);
  const tx = fx - x0, ty = fy - y0;
  const U = g.u[row], V = g.v[row], k = (y, x) => y * g.nx + x;
  const bl = (A) => (A[k(y0, x0)] * (1 - tx) + A[k(y0, x0 + 1)] * tx) * (1 - ty) + (A[k(y0 + 1, x0)] * (1 - tx) + A[k(y0 + 1, x0 + 1)] * tx) * ty;
  const u = bl(U), v = bl(V);
  return { u, v, s: Math.hypot(u, v) };
}

/* ---------- vento: baixar grade ---------- */
let gridBusy = false;
async function loadGrid(force) {
  if (gridBusy) return;
  const b = map.getBounds();
  let s = b.getSouth(), n = b.getNorth(), w = b.getWest(), e = b.getEast();
  if (!force && grid && s >= grid.lat0 && n <= grid.lat0 + grid.dlat * (grid.ny - 1) && w >= grid.lon0 && e <= grid.lon0 + grid.dlon * (grid.nx - 1)) return;
  const cy = (s + n) / 2, cx = (w + e) / 2;
  const span = Math.min(40, Math.max(0.5, (n - s) * 1.6, (e - w) * 1.6));
  const N = 7, d = span / (N - 1);
  const lat0 = Math.max(-85, cy - span / 2), lon0 = cx - span / 2;
  const lats = [], lons = [];
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { lats.push((lat0 + y * d).toFixed(3)); lons.push((lon0 + x * d).toFixed(3)); }
  gridBusy = true;
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lats.join(',')}&longitude=${lons.join(',')}&hourly=wind_speed_10m,wind_direction_10m&forecast_days=3&timezone=auto&wind_speed_unit=kmh`;
    const r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status);
    let j = await r.json(); if (!Array.isArray(j)) j = [j];
    const times = j[0].hourly.time, T = times.length;
    const u = [], v = [];
    for (let t = 0; t < T; t++) {
      const U = new Float32Array(N * N), V = new Float32Array(N * N);
      for (let i = 0; i < N * N; i++) {
        const sp = +j[i].hourly.wind_speed_10m[t] || 0, dir = +j[i].hourly.wind_direction_10m[t] || 0;
        const to = (dir + 180) * Math.PI / 180;
        U[i] = sp * Math.sin(to); V[i] = sp * Math.cos(to);
      }
      u.push(U); v.push(V);
    }
    const pos = {}; times.forEach((t, i) => pos[t] = i);
    grid = { lat0, lon0, dlat: d, dlon: d, nx: N, ny: N, u, v, times, pos, idx: [] };
    syncGridIdx();
    drawHeat(); resetParts();
    if (!hours.length) { hours = times.slice(nowIndex(times, j[0].utc_offset_seconds)); syncGridIdx(); renderHours(); }
    drawHeat();
  } catch (err) {
    note('Não consegui baixar o vento do mapa (' + err.message + '). Toque no mapa ou mova-o para tentar de novo.');
  } finally { gridBusy = false; }
}
function syncGridIdx() { if (grid) grid.idx = hours.length ? hours.map(t => grid.pos[t]) : grid.times.map((t, i) => i); }
function nowIndex(times, offset) {
  const local = new Date(Date.now() + (offset || 0) * 1000).toISOString().slice(0, 13);
  const i = times.findIndex(t => t.slice(0, 13) === local);
  return i < 0 ? 0 : i;
}

/* ---------- vento: ponto em foco ---------- */
let pointSeq = 0;
async function loadPoint() {
  if (!focus) return;
  const f = focus, seq = ++pointSeq;
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${f.lat.toFixed(4)}&longitude=${f.lon.toFixed(4)}&hourly=wind_speed_10m,wind_direction_10m,wind_gusts_10m&forecast_days=3&timezone=auto&wind_speed_unit=kmh`;
    const r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json(); if (seq !== pointSeq) return;
    const h = j.hourly, start = nowIndex(h.time, j.utc_offset_seconds);
    const keep = hours[hi];
    hours = h.time.slice(start);
    point = { time: hours, dir: h.wind_direction_10m.slice(start).map(Number), spd: h.wind_speed_10m.slice(start).map(Number), gust: h.wind_gusts_10m.slice(start).map(Number) };
    const k = hours.indexOf(keep); hi = k < 0 ? 0 : k;
    syncGridIdx(); renderHours(); renderSheet(); drawHeat();
    $('upd').textContent = 'Atualizado às ' + new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    if ($('msg').textContent.startsWith('Não consegui baixar a previsão')) note('');
  } catch (err) { note('Não consegui baixar a previsão deste ponto (' + err.message + ').'); }
}

/* ---------- painel ---------- */
function dm(v, pos, neg, w) {
  const a = Math.abs(v), d = Math.floor(a), m = (a - d) * 60;
  return `${String(d).padStart(w, '0')}°${m.toFixed(3).padStart(6, '0')}' ${v < 0 ? neg : pos}`;
}
function trueHeading() { return magHeading == null ? null : norm(magHeading + decl); }
function renderSheet() {
  if (!focus) return;
  $('coords').textContent = `${dm(focus.lat, 'N', 'S', 2)}  ${dm(focus.lon, 'L', 'O', 3)}`;
  $('place').textContent = focus.mine ? `Você está aqui${me && me.acc ? ` (±${Math.round(me.acc)} m)` : ''}` : 'Ponto escolhido no mapa · toque na seta para voltar a você';
  if (!point) return;
  const d = point.dir[hi], s = point.spd[hi], g = point.gust[hi];
  $('dirtxt').innerHTML = `Vem de <b>${p16(d)} ${Math.round(d)}°</b> e sopra para ${p16(d + 180)}`;
  $('spd').innerHTML = `${fmt(s)}<small>${unit} · rajadas ${fmt(g)}</small>`;
  const h = trueHeading();
  if (focus.mine && h != null) {
    const r = norm(d - h);
    $('reltxt').textContent = 'Para onde você olha, o vento chega ' + ['de frente', 'pela frente-direita', 'pela direita', 'por trás, à direita', 'pelas costas', 'por trás, à esquerda', 'pela esquerda', 'pela frente-esquerda'][Math.round(r / 45) % 8] + '.';
  } else $('reltxt').textContent = focus.mine ? 'Toque no mapa para ver o vento em outro ponto.' : '';
}
function renderHours() {
  const box = $('hours');
  let prevDay = '';
  box.innerHTML = hours.map((t, i) => {
    const day = t.slice(0, 10); let lab = '';
    if (day !== prevDay) { prevDay = day; const dt = new Date(day + 'T12:00'); lab = i === 0 ? 'agora' : dt.toLocaleDateString('pt-BR', { weekday: 'short', day: 'numeric' }); }
    const s = point ? point.spd[i] : null;
    return `<button class="h" role="option" aria-selected="${i === hi}" data-i="${i}"><div class="d">${lab}</div><div class="t">${t.slice(11, 13)}h</div><div class="c" style="background:${s == null ? 'transparent' : css(s)}"></div></button>`;
  }).join('');
  const sel = box.children[hi]; if (sel) sel.scrollIntoView({ block: 'nearest', inline: 'center' });
}
function setHour(i) {
  if (!hours.length) return;
  hi = (i + hours.length) % hours.length;
  for (const b of $('hours').children) b.setAttribute('aria-selected', b.dataset.i == hi);
  const sel = $('hours').children[hi]; if (sel) sel.scrollIntoView({ block: 'nearest', inline: 'center', behavior: reduce ? 'auto' : 'smooth' });
  renderSheet(); drawHeat();
}
$('hours').addEventListener('click', e => { const b = e.target.closest('.h'); if (b) { stopPlay(); setHour(+b.dataset.i); } });
let playT = null;
const ICON_PLAY = '<path d="M7 4v16l13-8z" fill="#fff"/>', ICON_PAUSE = '<path d="M6 4h4v16H6zM14 4h4v16h-4z" fill="#fff"/>';
function stopPlay() { clearInterval(playT); playT = null; $('playIco').innerHTML = ICON_PLAY; }
$('play').addEventListener('click', () => {
  if (playT) return stopPlay();
  $('playIco').innerHTML = ICON_PAUSE;
  playT = setInterval(() => setHour(hi + 1), 800);
});
$('copy').addEventListener('click', async () => {
  if (!focus) return;
  try { await navigator.clipboard.writeText(`${focus.lat.toFixed(6)}, ${focus.lon.toFixed(6)}`); $('copy').textContent = 'Copiado'; setTimeout(() => $('copy').textContent = 'Copiar', 1500); } catch (e) {}
});

/* ---------- camada de cores ---------- */
const heat = $('heat'), hctx = heat.getContext('2d');
const CELL = 8;
function drawHeat() {
  const w = heat.clientWidth, h = heat.clientHeight;
  const W = Math.ceil(w / CELL) + 1, H = Math.ceil(h / CELL) + 1;
  if (heat.width !== W || heat.height !== H) { heat.width = W; heat.height = H; }
  const img = hctx.createImageData(W, H), D = img.data;
  if (grid) for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const ll = map.unproject([x * CELL, y * CELL]);
    const sm = sample(ll.lat, ll.lng, hi); if (!sm) continue;
    const c = color(sm.s), o = (y * W + x) * 4;
    D[o] = c[0]; D[o + 1] = c[1]; D[o + 2] = c[2]; D[o + 3] = 255;
  }
  hctx.putImageData(img, 0, 0);
}

/* ---------- partículas ---------- */
const cv = $('parts'), ctx = cv.getContext('2d');
let parts = [], dpr = 1;
function resetParts() {
  dpr = Math.min(2, devicePixelRatio || 1);
  cv.width = cv.clientWidth * dpr; cv.height = cv.clientHeight * dpr;
  const n = Math.min(2200, Math.round(cv.clientWidth * cv.clientHeight / 420));
  parts = Array.from({ length: n }, () => spawn({}));
  ctx.clearRect(0, 0, cv.width, cv.height);
}
function spawn(p) { p.x = Math.random() * cv.clientWidth; p.y = Math.random() * cv.clientHeight; p.age = Math.random() * 80 | 0; return p; }
let moving = false;
function stepParts() {
  if (!grid || reduce) return;
  if (moving) { ctx.clearRect(0, 0, cv.width, cv.height); }
  ctx.globalCompositeOperation = 'destination-in';
  ctx.fillStyle = 'rgba(0,0,0,0.88)'; ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.globalCompositeOperation = 'source-over';
  ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 1.4 * dpr; ctx.lineCap = 'round';
  ctx.beginPath();
  const B = map.getBearing() * Math.PI / 180, cb = Math.cos(B), sb = Math.sin(B);
  const W = cv.clientWidth, H = cv.clientHeight;
  for (const p of parts) {
    if (++p.age > 70) { spawn(p); p.age = 0; continue; }
    const ll = map.unproject([p.x, p.y]);
    const sm = sample(ll.lat, ll.lng, hi);
    if (!sm || sm.s < 0.3) { spawn(p); continue; }
    const k = (0.5 + 0.04 * sm.s) / sm.s;
    const dx = (sm.u * cb - sm.v * sb) * k, dy = -(sm.v * cb + sm.u * sb) * k;
    const nx = p.x + dx, ny = p.y + dy;
    ctx.moveTo(p.x * dpr, p.y * dpr); ctx.lineTo(nx * dpr, ny * dpr);
    p.x = nx; p.y = ny;
    if (nx < 0 || ny < 0 || nx > W || ny > H) spawn(p);
  }
  ctx.stroke();
}

/* ---------- bússola ---------- */
function screenAngle() { return (screen.orientation && typeof screen.orientation.angle === 'number') ? screen.orientation.angle : (window.orientation || 0); }
let gotAbs = false, sensorsOn = false;
function onOrient(e, abs) {
  let h;
  if (typeof e.webkitCompassHeading === 'number' && !isNaN(e.webkitCompassHeading)) h = e.webkitCompassHeading;
  else if ((abs || e.absolute) && e.alpha != null) h = 360 - e.alpha;
  else return;
  if (abs) gotAbs = true;
  if (!hasCompass) { hasCompass = true; setFollow(true); meEl.classList.add('has'); }
  magHeading = norm(h + screenAngle());
  $('enable').hidden = true;
}
function startSensors() {
  if (sensorsOn) return; sensorsOn = true;
  if ('ondeviceorientationabsolute' in window) addEventListener('deviceorientationabsolute', e => onOrient(e, true));
  addEventListener('deviceorientation', e => { if (!gotAbs) onOrient(e, false); });
}
if (typeof DeviceOrientationEvent !== 'undefined') {
  startSensors();
  if (typeof DeviceOrientationEvent.requestPermission === 'function') {
    setTimeout(() => { if (!hasCompass) $('enable').hidden = false; }, 800);
    $('enable').addEventListener('click', async () => {
      try {
        const r = await DeviceOrientationEvent.requestPermission();
        if (r === 'granted') $('enable').hidden = true;
        else note('Sem permissão para a bússola. No iPhone: Ajustes › Safari › Movimento e Orientação, e recarregue.');
      } catch (err) { note('Não consegui ativar a bússola: ' + err.message); }
    });
  }
}
function setFollow(on) {
  follow = on && hasCompass;
  $('cMode').textContent = follow ? 'bússola' : 'norte';
  if (!follow) map.easeTo({ bearing: 0, duration: 400 });
}
$('compass').addEventListener('click', () => {
  if (!hasCompass) { note('A bússola do aparelho ainda não respondeu. No iPhone, toque em “Ativar bússola”.'); map.easeTo({ bearing: 0 }); return; }
  setFollow(!follow);
});

/* ---------- laço de animação ---------- */
let shown = null, lastSheet = 0;
function frame() {
  const th = trueHeading();
  if (th != null) {
    shown = shown == null ? th : shown + (((th - shown + 540) % 360) - 180) * 0.2;
    shown = norm(shown);
    meMarker.setRotation(shown);
    if (follow) {
      const diff = Math.abs(((shown - map.getBearing() + 540) % 360) - 180);
      if (diff > 0.8) map.setBearing(shown);
    }
  }
  const B = map.getBearing();
  $('cRose').setAttribute('transform', `rotate(${-B})`);
  $('cN').setAttribute('transform', `rotate(${B} 0 -27)`);
  if (point) {
    const d = point.dir[hi];
    $('cWind').style.display = '';
    $('cWind').setAttribute('transform', `rotate(${d - B})`);
    $('sArrow').setAttribute('transform', `rotate(${d - B})`);
    if (focus) {
      const p = map.project([focus.lon, focus.lat]), tip = $('tip');
      tip.style.display = 'flex';
      tip.style.left = p.x + 'px'; tip.style.top = (p.y - 22) + 'px';
      tip.innerHTML = `<svg viewBox="-20 -20 40 40"><g transform="rotate(${d - B})"><path d="M0 -15 L0 8" stroke="#7fd1ff" stroke-width="4" stroke-linecap="round"/><path d="M0 16 L-7 5 L7 5 Z" fill="#7fd1ff"/></g></svg>${fmt(point.spd[hi])} ${unit}`;
    }
  }
  if (th != null && focus && focus.mine && performance.now() - lastSheet > 600) { lastSheet = performance.now(); renderSheet(); }
  stepParts();
  moving = false;
  requestAnimationFrame(frame);
}

/* ---------- eventos do mapa ---------- */
function placeLayers() {
  const cc = map.getCanvasContainer(), mc = map.getCanvas();
  const w = map.getContainer().clientWidth + 'px', h = map.getContainer().clientHeight + 'px';
  for (const c of [heat, cv]) { c.style.width = w; c.style.height = h; }
  if (heat.parentNode !== cc) { mc.after(heat); heat.after(cv); }
}
map.on('load', () => { placeLayers(); resetParts(); loadGrid(true); requestAnimationFrame(frame); });
map.on('move', () => { moving = true; drawHeat(); });
map.on('moveend', () => loadGrid(false));
map.on('resize', () => { placeLayers(); resetParts(); drawHeat(); });
map.on('dragstart', () => { track = false; });
map.on('rotatestart', e => { if (e.originalEvent) setFollow(false); });
map.on('click', e => {
  focus = { lat: e.lngLat.lat, lon: e.lngLat.lng, mine: false };
  if (!pin) { const el = document.createElement('div'); el.className = 'pin'; pin = new maplibregl.Marker({ element: el }); }
  pin.setLngLat(e.lngLat).addTo(map);
  track = false; renderSheet(); loadPoint();
});
map.on('error', e => { if (e && e.error && /style|tiles/i.test(String(e.error.message))) note('O mapa não carregou. Confira a internet.'); });
$('locate').addEventListener('click', () => {
  backToMe();
  if (!me) { note('Procurando sua localização…'); locateMe(); return; }
  map.easeTo({ center: [me.lon, me.lat], zoom: Math.max(map.getZoom(), zoomFor(me.acc)), duration: 600 });
  centered = { ...me };
  loadPoint();
});

/* ---------- GPS ---------- */
function km(a, b) {
  const r = Math.PI / 180, x = Math.sin((b.lat - a.lat) * r / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin((b.lon - a.lon) * r / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(x));
}
let lastLoad = null, lastLoadAt = 0, centered = null, watchId = null;
function zoomFor(acc) { return acc > 3000 ? 12 : acc > 500 ? 14 : 16; }
function onPos(p) {
  const fix = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy || 9999, t: p.timestamp || Date.now() };
  // ignora leitura mais imprecisa que a atual se a atual for recente
  if (me && fix.acc > me.acc * 2 && fix.t - me.t < 60e3) return;
  me = fix;
  store.set('lastPos', JSON.stringify({ lat: me.lat, lon: me.lon }));
  try { decl = window.declinacao(me.lat, me.lon); } catch (e) { decl = 0; }
  meMarker.setLngLat([me.lon, me.lat]).addTo(map);
  if (!centered || (track && (centered.acc > 2 * me.acc + 20 || km(centered, me) > 0.03))) {
    const z = (!centered || centered.acc > 2 * me.acc + 20) ? zoomFor(me.acc) : map.getZoom();
    if (!centered) map.jumpTo({ center: [me.lon, me.lat], zoom: z });
    else map.easeTo({ center: [me.lon, me.lat], zoom: z, duration: 500 });
    centered = { ...me };
    track = true;
  }
  if (!focus || focus.mine || focus.provisional) {
    const wasMine = focus && focus.mine;
    focus = { lat: me.lat, lon: me.lon, mine: true };
    renderSheet();
    if (!wasMine || !lastLoad || km(lastLoad, me) > 2 || Date.now() - lastLoadAt > 15 * 60e3) { lastLoad = { ...me }; lastLoadAt = Date.now(); loadPoint(); }
  }
  if ($('msg').textContent.startsWith('Procurando') || /localiza/.test($('msg').textContent)) note('');
}
function onPosErr(err) {
  if (err.code === 3 && me) return;                // só demorou; já temos posição
  if (!focus) { const c = map.getCenter(); focus = { lat: c.lat, lon: c.lng, mine: false, provisional: true }; renderSheet(); loadPoint(); }
  note({ 1: 'Sem permissão de localização. Libere nas configurações do navegador para este site, ou toque no mapa para ver o vento de um ponto.', 2: 'Não consegui obter sua localização. Confira se o GPS está ligado.', 3: 'Procurando sua localização pelo GPS…' }[err.code] || err.message);
}
function locateMe() {
  if (!('geolocation' in navigator)) return onPosErr({ code: 0, message: 'Este navegador não oferece localização.' });
  // leitura rápida (pode vir da rede) e depois o GPS preciso, sem usar posição guardada
  navigator.geolocation.getCurrentPosition(onPos, () => {}, { enableHighAccuracy: false, maximumAge: 60000, timeout: 8000 });
  navigator.geolocation.getCurrentPosition(onPos, onPosErr, { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
  if (watchId == null) watchId = navigator.geolocation.watchPosition(onPos, onPosErr, { enableHighAccuracy: true, maximumAge: 0, timeout: 60000 });
}
function backToMe() {
  if (pin) pin.remove();
  track = true; centered = null;
  if (me) { focus = { lat: me.lat, lon: me.lon, mine: true }; renderSheet(); }
  else if (focus && !focus.mine) focus.provisional = true;
}
if (!isSecureContext) note('Abra esta página por https:// para usar GPS e bússola.');
else note('Procurando sua localização…');
locateMe();
// ao voltar para o app (desbloquear o celular), localiza de novo e centraliza em você
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { backToMe(); me = me && { ...me, acc: 1e9 }; locateMe(); }
});
setInterval(() => { if (focus && Date.now() - lastLoadAt > 15 * 60e3) { lastLoadAt = Date.now(); loadPoint(); loadGrid(true); } }, 60e3);
}
