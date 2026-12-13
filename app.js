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
let legendWx = false;
const RSTOPS = [[0.1,[160,210,255]],[0.5,[90,170,250]],[1,[40,120,235]],[2,[30,180,90]],[5,[240,200,40]],[10,[240,110,30]],[20,[210,30,60]],[40,[150,40,170]]];
function rcolor(p) {
  if (p < 0.1) return null;
  for (let i = 1; i < RSTOPS.length; i++) if (p <= RSTOPS[i][0]) { const [a, ca] = RSTOPS[i - 1], [b, cb] = RSTOPS[i], t = (p - a) / (b - a); return ca.map((c, k) => Math.round(c + (cb[k] - c) * t)); }
  return RSTOPS[RSTOPS.length - 1][1];
}
function drawLegend() {
  if (legendWx) {
    $('bar').style.background = `linear-gradient(90deg,${RSTOPS.map(([, c], i) => `rgb(${c}) ${(i / (RSTOPS.length - 1) * 100).toFixed(1)}%`).join(',')})`;
    $('bar').innerHTML = RSTOPS.map(([p]) => `<span>${String(p).replace('.', ',')}</span>`).join('');
    $('unit').textContent = 'mm/h';
    return;
  }
  const max = 90;
  $('bar').style.background = `linear-gradient(90deg,${STOPS.map(([s, c]) => `rgb(${c}) ${(s / max * 100).toFixed(1)}%`).join(',')})`;
  const marks = unit === 'km/h' ? [0, 20, 40, 60, 80] : unit === 'm/s' ? [0, 5, 10, 15, 20, 25] : [0, 10, 20, 30, 40];
  $('bar').innerHTML = marks.map(m => `<span>${m}</span>`).join('');
  $('unit').textContent = unit;
}
drawLegend();
$('unit').addEventListener('click', () => {
  if (legendWx) return;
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
  return { u, v, s: Math.hypot(u, v), p: g.pr ? bl(g.pr[row]) : 0 };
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
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lats.join(',')}&longitude=${lons.join(',')}&hourly=wind_speed_10m,wind_direction_10m,precipitation&forecast_days=3&timezone=auto&wind_speed_unit=kmh`;
    const r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status);
    let j = await r.json(); if (!Array.isArray(j)) j = [j];
    const times = j[0].hourly.time, T = times.length;
    const u = [], v = [], pr = [];
    for (let t = 0; t < T; t++) {
      const U = new Float32Array(N * N), V = new Float32Array(N * N), PR = new Float32Array(N * N);
      for (let i = 0; i < N * N; i++) PR[i] = +(j[i].hourly.precipitation || [])[t] || 0;
      pr.push(PR);
      for (let i = 0; i < N * N; i++) {
        const sp = +j[i].hourly.wind_speed_10m[t] || 0, dir = +j[i].hourly.wind_direction_10m[t] || 0;
        const to = (dir + 180) * Math.PI / 180;
        U[i] = sp * Math.sin(to); V[i] = sp * Math.cos(to);
      }
      u.push(U); v.push(V);
    }
    const pos = {}; times.forEach((t, i) => pos[t] = i);
    grid = { lat0, lon0, dlat: d, dlon: d, nx: N, ny: N, u, v, pr, times, pos, idx: [] };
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
  renderSun(); renderSeason();
  $('coords').textContent = `${dm(focus.lat, 'N', 'S', 2)}  ${dm(focus.lon, 'L', 'O', 3)}`;
  $('place').textContent = focus.mine ? `Você está aqui${me && me.acc ? ` (±${Math.round(me.acc)} m)` : ''}` : (focus.name ? focus.name + ' · ' : 'Ponto escolhido no mapa · ') + 'toque na seta para voltar a você';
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
  renderSheet(); drawHeat(); if (mode === 'wx') renderWx(true);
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
    const o = (y * W + x) * 4;
    if (mode === 'wx') { const c = rcolor(sm.p); if (!c) continue; D[o] = c[0]; D[o + 1] = c[1]; D[o + 2] = c[2]; D[o + 3] = 230; continue; }
    const c = color(sm.s);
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


/* ---------- SOL ---------- */
const RAD = Math.PI / 180;
function sunPos(date, lat, lon) {
  const d = date.valueOf() / 864e5 - 0.5 + 2440588 - 2451545;
  const M = RAD * (357.5291 + 0.98560028 * d);
  const C = RAD * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
  const L = M + C + RAD * 102.9372 + Math.PI, e = RAD * 23.4397;
  const dec = Math.asin(Math.sin(e) * Math.sin(L)), ra = Math.atan2(Math.sin(L) * Math.cos(e), Math.cos(L));
  const lw = RAD * -lon, phi = RAD * lat;
  const H = RAD * (280.16 + 360.9856235 * d) - lw - ra;
  const az = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi));
  const alt = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H));
  return { az: norm(az / RAD + 180), alt: alt / RAD };
}
let mode = location.hash === '#sol' ? 'sun' : location.hash === '#tempo' ? 'wx' : location.hash === '#vento' ? 'wind' : (['sun', 'wx'].includes(store.get('mode')) ? store.get('mode') : 'wind');
let dayOff = 0, tMin = null, dayCache = {};
function dayStart() { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + dayOff); return d; }
function nowMin() { const n = new Date(); return n.getHours() * 60 + n.getMinutes(); }
const hm = m => `${Math.floor(m / 60)}:${String(Math.round(m % 60)).padStart(2, '0')}`;
function dayInfo(lat, lon) {
  const ds = dayStart(), key = `${lat.toFixed(3)},${lon.toFixed(3)},${ds.valueOf()}`;
  if (dayCache[key]) return dayCache[key];
  const H0 = -0.833, pts = [];
  let rise = null, set = null, noon = null, prev = null;
  for (let m = 0; m <= 1440; m++) {
    const p = sunPos(new Date(ds.valueOf() + m * 60e3), lat, lon); p.m = m;
    if (prev) {
      if (prev.alt < H0 && p.alt >= H0 && rise == null) rise = { m: m - (p.alt - H0) / (p.alt - prev.alt), az: p.az };
      if (prev.alt >= H0 && p.alt < H0) set = { m: m - (p.alt - H0) / (p.alt - prev.alt), az: p.az };
    }
    if (!noon || p.alt > noon.alt) noon = p;
    if (m % 5 === 0) pts.push(p);
    prev = p;
  }
  return dayCache[key] = { rise, set, noon, pts };
}
function setMode(m) {
  mode = m; store.set('mode', m);
  document.body.classList.toggle('sun', m === 'sun');
  document.body.classList.toggle('wx', m === 'wx');
  for (const b of $('modes').children) b.setAttribute('aria-selected', b.dataset.m === m);
  $('windInfo').hidden = m !== 'wind'; $('sunInfo').hidden = m !== 'sun'; $('wxInfo').hidden = m !== 'wx';
  try { history.replaceState(null, '', m === 'sun' ? '#sol' : m === 'wx' ? '#tempo' : '#vento'); } catch (e) {}
  legendWx = m === 'wx'; drawLegend();
  if (m === 'sun') { stopPlay(); renderSun(); } else { resetParts(); drawHeat(); }
  if (m === 'wx') { if (!wx || wx.key !== wxKey()) loadWx(); else renderWx(); }
  sunKey = '';
}
$('modes').addEventListener('click', e => { const b = e.target.closest('button'); if (b) setMode(b.dataset.m); });
$('tSlider').addEventListener('input', e => { tMin = +e.target.value; renderSun(); });
$('dPrev').addEventListener('click', () => { dayOff--; renderSun(); });
$('dNext').addEventListener('click', () => { dayOff++; renderSun(); });
$('dDay').addEventListener('click', () => { dayOff = 0; tMin = null; renderSun(); });
$('dDate').addEventListener('change', e => {
  const v = e.target.value; if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return;
  const [y, mo, d] = v.split('-').map(Number), t = new Date(); t.setHours(0, 0, 0, 0);
  dayOff = Math.round((new Date(y, mo - 1, d) - t) / 864e5); renderSun();
});
$('mList').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; const t = new Date(); t.setHours(0, 0, 0, 0); const d = new Date(+b.dataset.t); d.setHours(0, 0, 0, 0); dayOff = Math.round((d - t) / 864e5); tMin = null; renderSun(); $('sheet').querySelector('#full').scrollTop = 0; });
function renderSun() {
  if (!focus) return;
  renderSeason();
  if (mode !== 'sun') return;
  const di = dayInfo(focus.lat, focus.lon), m = tMin == null ? nowMin() : tMin;
  $('tSlider').value = m; $('tLab').textContent = hm(m);
  const ds = dayStart();
  $('dDay').textContent = dayOff === 0 ? 'hoje' : 'voltar a hoje';
  const iso = `${ds.getFullYear()}-${String(ds.getMonth() + 1).padStart(2, '0')}-${String(ds.getDate()).padStart(2, '0')}`;
  if ($('dDate').value !== iso) $('dDate').value = iso;
  renderMarcos(ds.getFullYear());
  $('sRise').textContent = di.rise ? hm(di.rise.m) : '—';
  $('sRiseDir').textContent = di.rise ? `${p16(di.rise.az)} ${Math.round(di.rise.az)}°` : 'não nasce';
  $('sSet').textContent = di.set ? hm(di.set.m) : '—';
  $('sSetDir').textContent = di.set ? `${p16(di.set.az)} ${Math.round(di.set.az)}°` : 'não se põe';
  if (di.rise && di.set) { const L = di.set.m - di.rise.m; $('sLen').textContent = `${Math.floor(L / 60)}h${String(Math.round(L % 60)).padStart(2, '0')}`; }
  else $('sLen').textContent = '—';
  $('sNoon').textContent = `pico ${hm(di.noon.m)}, ${Math.round(di.noon.alt)}°`;
  const p = sunPos(new Date(ds.valueOf() + m * 60e3), focus.lat, focus.lon);
  $('sNow').innerHTML = p.alt > -0.833
    ? `Às ${hm(m)} o sol está a <b>${Math.round(p.alt)}°</b> de altura, na direção <b>${p16(p.az)} ${Math.round(p.az)}°</b>.`
    : `Às ${hm(m)} o sol está abaixo do horizonte (na direção ${p16(p.az)}).`;
  const h = trueHeading();
  if (focus.mine && h != null && p.alt > -0.833) {
    const r = norm(p.az - h);
    $('sRel').textContent = 'Para onde você olha, o sol fica ' + ['à sua frente', 'à frente, à direita', 'à sua direita', 'atrás, à direita', 'nas suas costas', 'atrás, à esquerda', 'à sua esquerda', 'à frente, à esquerda'][Math.round(r / 45) % 8] + '.';
  } else $('sRel').textContent = focus.mine ? '' : 'Ponto escolhido no mapa.';
  sunKey = '';
}

/* ---------- estações ---------- */
function eclLon(t) {                 // longitude aparente do sol (Meeus, baixa precisão ~0,01°)
  const T = (t / 864e5 + 2440587.5 - 2451545.0 + 69 / 86400) / 36525;
  const L0 = 280.46646 + 36000.76983 * T + 0.0003032 * T * T;
  const M = RAD * (357.52911 + 35999.05029 * T - 0.0001537 * T * T);
  const C = (1.914602 - 0.004817 * T) * Math.sin(M) + (0.019993 - 0.000101 * T) * Math.sin(2 * M) + 0.000289 * Math.sin(3 * M);
  const om = RAD * (125.04 - 1934.136 * T);
  return norm(L0 + C - 0.00569 - 0.00478 * Math.sin(om));
}
const evCache = {};
function yearEvents(y) {            // instantes em que o sol cruza 0°, 90°, 180°, 270°
  if (evCache[y]) return evCache[y];
  const out = [];
  for (const [k, mo] of [[0, 2], [90, 5], [180, 8], [270, 11]]) {
    let a = Date.UTC(y, mo, 10), b = Date.UTC(y, mo, 30);
    const g = t => ((eclLon(t) - k + 540) % 360) - 180;
    for (let i = 0; i < 40; i++) { const m = (a + b) / 2; if (g(m) < 0) a = m; else b = m; }
    out.push({ k, t: (a + b) / 2 });
  }
  return evCache[y] = out;
}
function seasonAt(date, lat) {
  const y = date.getFullYear(), t = date.valueOf();
  const all = [...yearEvents(y - 1), ...yearEvents(y), ...yearEvents(y + 1)];
  let i = all.length - 1; while (i > 0 && all[i].t > t) i--;
  const cur = all[i], next = all[i + 1];
  const south = lat < 0;
  const nameN = { 0: 'Primavera', 90: 'Verão', 180: 'Outono', 270: 'Inverno' }, nameS = { 0: 'Outono', 90: 'Inverno', 180: 'Primavera', 270: 'Verão' };
  return { name: (south ? nameS : nameN)[cur.k], start: new Date(cur.t), end: new Date(next.t), south };
}
const dmy = d => d.toLocaleDateString('pt-BR', { day: 'numeric', month: 'short' });
function renderSeason() {
  if (!focus) return;
  const ref = mode === 'sun' ? new Date(dayStart().valueOf() + 12 * 3600e3) : new Date();
  const s = seasonAt(ref, focus.lat);
  const left = Math.ceil((s.end - ref) / 864e5);
  if (!$('seasonList').hidden) renderSeasonList(ref, focus.lat);
  $('season').textContent = `${s.name} no Hemisfério ${s.south ? 'Sul' : 'Norte'} · de ${dmy(s.start)} a ${dmy(s.end)} (${left === 1 ? 'falta 1 dia' : `faltam ${left} dias`}) ${$('seasonList').hidden ? '▾' : '▴'}`;
}
$('season').addEventListener('click', () => { const l = $('seasonList'); l.hidden = !l.hidden; $('season').setAttribute('aria-expanded', !l.hidden); renderSeason(); });
function renderSeasonList(ref, lat) {
  const y = ref.getFullYear(), south = lat < 0;
  const ev = [...yearEvents(y - 1), ...yearEvents(y), ...yearEvents(y + 1)];
  const nameS = { 0: 'Outono', 90: 'Inverno', 180: 'Primavera', 270: 'Verão' }, nameN = { 0: 'Primavera', 90: 'Verão', 180: 'Outono', 270: 'Inverno' };
  // as 4 estações que começam no ano de referência, mais a que está em curso no início dele
  const rows = [];
  for (let i = 0; i < ev.length - 1; i++) {
    const a = ev[i], b = ev[i + 1], ya = new Date(a.t).getFullYear(), yb = new Date(b.t).getFullYear();
    if (ya === y || (ya === y - 1 && yb === y)) rows.push({ n: (south ? nameS : nameN)[a.k], a: new Date(a.t), b: new Date(b.t) });
  }
  const full = d => d.toLocaleDateString('pt-BR', { day: 'numeric', month: 'short', year: 'numeric' });
  $('seasonList').innerHTML = rows.map(r => { const now = ref >= r.a && ref < r.b; return `<b class="${now ? 'now' : ''}">${r.n}</b><span>${full(r.a)} até ${full(r.b)}${now ? ' · agora' : ''}</span>`; }).join('');
}
let marcosYear = null;
function renderMarcos(y) {
  if (!focus) return;
  const key = y + ',' + focus.lat.toFixed(2);
  if (marcosYear === key) return; marcosYear = key;
  $('mYear').textContent = y;
  const south = focus.lat < 0;
  const names = { 0: 'Equinócio de março', 90: 'Solstício de junho', 180: 'Equinócio de setembro', 270: 'Solstício de dezembro' };
  const startsS = { 0: 'outono', 90: 'inverno', 180: 'primavera', 270: 'verão' }, startsN = { 0: 'primavera', 90: 'verão', 180: 'outono', 270: 'inverno' };
  $('mList').innerHTML = yearEvents(y).map(ev => {
    const d = new Date(ev.t), save = dayOff;
    const t = new Date(); t.setHours(0, 0, 0, 0); const dd = new Date(d); dd.setHours(0, 0, 0, 0);
    dayOff = Math.round((dd - t) / 864e5); const di = dayInfo(focus.lat, focus.lon); dayOff = save;
    const len = di.rise && di.set ? di.set.m - di.rise.m : null;
    const extra = ev.k === 0 || ev.k === 180 ? 'dia e noite quase iguais' : (len != null ? `dia de ${Math.floor(len / 60)}h${String(Math.round(len % 60)).padStart(2, '0')}` : '');
    return `<button data-t="${ev.t}"><b>${names[ev.k]}</b><b class="r">${d.toLocaleDateString('pt-BR', { day: 'numeric', month: 'short' })} ${d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</b><span>Começa o ${(south ? startsS : startsN)[ev.k]} · ${extra}</span><span class="r">nasce ${di.rise ? `${p16(di.rise.az)} ${Math.round(di.rise.az)}°` : '—'}</span></button>`;
  }).join('') + '<span style="display:block;font-size:12px;margin-top:6px">Toque num evento para ver o sol nesse dia.</span>';
}

let sunKey = '';
function ringSvg(c, R, P, fill) {
  const f = n => n.toFixed(1);
  let s = `<circle cx="${f(c.x)}" cy="${f(c.y)}" r="${f(R)}" fill="${fill}" stroke="#16303f" stroke-width="2" stroke-opacity=".6"/>`;
  for (let a = 0; a < 360; a += 15) { const [x1, y1] = P(a, R), [x2, y2] = P(a, R - (a % 90 ? 6 : 12)); s += `<line x1="${f(x1)}" y1="${f(y1)}" x2="${f(x2)}" y2="${f(y2)}" stroke="#16303f" stroke-opacity=".7" stroke-width="${a % 90 ? 1 : 2}"/>`; }
  for (const [a, t] of [[0, 'N'], [90, 'L'], [180, 'S'], [270, 'O']]) { const [x, y] = P(a, R + 16); s += `<text x="${f(x)}" y="${f(y)}" text-anchor="middle" dominant-baseline="central" font-size="16" fill="${a ? '#16303f' : '#e4002b'}">${t}</text>`; }
  for (const [a, t] of [[45, 'NE'], [135, 'SE'], [225, 'SO'], [315, 'NO']]) { const [x, y] = P(a, R + 14); s += `<text x="${f(x)}" y="${f(y)}" text-anchor="middle" dominant-baseline="central" font-size="11" fill="#16303f">${t}</text>`; }
  return s;
}
function drawWindRing() {
  const svg = $('sunsvg'), W = svg.clientWidth, Hh = svg.clientHeight;
  const c = map.project([focus.lon, focus.lat]), B = map.getBearing();
  const d = point ? point.dir[hi] : null;
  const key = ['w', Math.round(c.x), Math.round(c.y), B.toFixed(1), W, Hh, d, focus.lat, focus.lon].join('|');
  if (key === sunKey) return; sunKey = key;
  const R = Math.max(80, Math.min(W, Hh) * 0.36), f = n => n.toFixed(1);
  const P = (az, r) => [c.x + r * Math.sin((az - B) * RAD), c.y - r * Math.cos((az - B) * RAD)];
  let s = ringSvg(c, R, P, 'none');
  if (d != null) {
    const [tx, ty] = P(d, R - 4), [hx, hy] = P(d + 180, R - 26), [ax, ay] = P(d + 180, R - 2);
    const [l1x, l1y] = P(d + 180 - 9, R - 30), [l2x, l2y] = P(d + 180 + 9, R - 30);
    s += `<line x1="${f(tx)}" y1="${f(ty)}" x2="${f(hx)}" y2="${f(hy)}" stroke="#16303f" stroke-width="5" stroke-linecap="round" stroke-opacity=".85"/>`;
    s += `<path d="M${f(ax)} ${f(ay)} L${f(l1x)} ${f(l1y)} L${f(l2x)} ${f(l2y)} Z" fill="#16303f" fill-opacity=".85"/>`;
    s += `<circle cx="${f(tx)}" cy="${f(ty)}" r="15" fill="#16303f"/><text x="${f(tx)}" y="${f(ty)}" text-anchor="middle" dominant-baseline="central" font-size="12" fill="#fff" style="stroke:none">DE</text>`;
  }
  svg.innerHTML = s;
}

function drawSun() {
  if (!focus) return;
  if (mode !== 'sun') return drawWindRing();
  const svg = $('sunsvg'), W = svg.clientWidth, Hh = svg.clientHeight;
  const c = map.project([focus.lon, focus.lat]), B = map.getBearing();
  const m = tMin == null ? nowMin() : tMin;
  const key = [Math.round(c.x), Math.round(c.y), B.toFixed(1), W, Hh, m, dayOff, focus.lat, focus.lon].join('|');
  if (key === sunKey) return; sunKey = key;
  const di = dayInfo(focus.lat, focus.lon), R = Math.max(90, Math.min(W, Hh) * 0.4);
  const P = (az, r) => [c.x + r * Math.sin((az - B) * RAD), c.y - r * Math.cos((az - B) * RAD)];
  const f = n => n.toFixed(1);
  let s = ringSvg(c, R, P, 'rgba(255,210,63,.12)');
  for (const a of [30, 60]) s += `<circle cx="${f(c.x)}" cy="${f(c.y)}" r="${f(R * (1 - a / 90))}" fill="none" stroke="#16303f" stroke-opacity=".25" stroke-dasharray="4 5"/>`;
  const ray = (ev, col, lab) => {
    if (!ev) return;
    const [x, y] = P(ev.az, R + 4), [lx, ly] = P(ev.az, R + 34);
    s += `<line x1="${f(c.x)}" y1="${f(c.y)}" x2="${f(x)}" y2="${f(y)}" stroke="${col}" stroke-width="3" stroke-linecap="round"/>`;
    s += `<circle cx="${f(x)}" cy="${f(y)}" r="7" fill="${col}" stroke="#fff" stroke-width="2"/>`;
    const txt = `${lab} ${hm(ev.m)}`, tw = txt.length * 7.6 + 16;
    const bx = Math.min(W - tw / 2 - 6, Math.max(tw / 2 + 6, lx)), by = Math.min(Hh - 18, Math.max(18, ly));
    s += `<rect x="${f(bx - tw / 2)}" y="${f(by - 13)}" width="${f(tw)}" height="26" rx="13" fill="${col}"/><text x="${f(bx)}" y="${f(by)}" text-anchor="middle" dominant-baseline="central" font-size="14" fill="#fff" style="stroke:none">${txt}</text>`;
  };
  { const save = dayOff, y = dayStart().getFullYear(), t0 = new Date(); t0.setHours(0, 0, 0, 0);
    for (const ev of yearEvents(y).filter(e => e.k === 90 || e.k === 270)) {
      const dd = new Date(ev.t); dd.setHours(0, 0, 0, 0); dayOff = Math.round((dd - t0) / 864e5);
      const dj = dayInfo(focus.lat, focus.lon);
      for (const e2 of [dj.rise, dj.set]) if (e2) { const [x, yy] = P(e2.az, R), [lx, ly] = P(e2.az, R - 14); s += `<line x1="${f(c.x)}" y1="${f(c.y)}" x2="${f(x)}" y2="${f(yy)}" stroke="#16303f" stroke-opacity=".45" stroke-width="1.5" stroke-dasharray="5 5"/><text x="${f(lx)}" y="${f(ly)}" text-anchor="middle" dominant-baseline="central" font-size="10" fill="#16303f">${ev.k === 90 ? 'jun' : 'dez'}</text>`; }
    }
    dayOff = save; }
  ray(di.rise, '#ff9f1c', 'nasce'); ray(di.set, '#d9468c', 'se põe');
  const up = di.pts.filter(p => p.alt > -0.833);
  if (up.length > 1) s += `<polyline points="${up.map(p => P(p.az, R * (1 - Math.max(0, p.alt) / 90)).map(f).join(',')).join(' ')}" fill="none" stroke="#f0a500" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"/>`;
  for (const p of di.pts) if (p.m % 60 === 0 && p.alt > 0) {
    const r = R * (1 - p.alt / 90), [x, y] = P(p.az, r), [lx, ly] = P(p.az, Math.max(0, r - 16));
    s += `<circle cx="${f(x)}" cy="${f(y)}" r="3.5" fill="#fff" stroke="#f0a500" stroke-width="2"/><text x="${f(lx)}" y="${f(ly)}" text-anchor="middle" dominant-baseline="central" font-size="11" fill="#7a4b00">${p.m / 60}h</text>`;
  }
  const sp = sunPos(new Date(dayStart().valueOf() + m * 60e3), focus.lat, focus.lon);
  if (sp.alt > -0.833) {
    const [x, y] = P(sp.az, R * (1 - Math.max(0, sp.alt) / 90)), [sx, sy] = P(sp.az + 180, R * 0.45);
    s += `<line x1="${f(c.x)}" y1="${f(c.y)}" x2="${f(sx)}" y2="${f(sy)}" stroke="#16303f" stroke-opacity=".6" stroke-width="3" stroke-dasharray="2 5" stroke-linecap="round"/>`;
    const [tx, ty] = P(sp.az + 180, R * 0.45 + 14);
    s += `<text x="${f(tx)}" y="${f(ty)}" text-anchor="middle" dominant-baseline="central" font-size="11" fill="#16303f">sombra</text>`;
    s += `<line x1="${f(c.x)}" y1="${f(c.y)}" x2="${f(x)}" y2="${f(y)}" stroke="#ffb800" stroke-width="2"/>`;
    s += `<circle cx="${f(x)}" cy="${f(y)}" r="16" fill="#ffd23f" fill-opacity=".35"/><circle cx="${f(x)}" cy="${f(y)}" r="10" fill="#ffd23f" stroke="#fff" stroke-width="2.5"/>`;
  } else {
    const [x, y] = P(sp.az, R);
    s += `<circle cx="${f(x)}" cy="${f(y)}" r="8" fill="#fff" stroke="#888" stroke-width="2" stroke-dasharray="3 3"/>`;
  }
  svg.innerHTML = s;
}


/* ---------- TEMPO ---------- */
const WMO = { 0: ['☀', 'Céu limpo'], 1: ['🌤', 'Predomínio de sol'], 2: ['⛅', 'Parcialmente nublado'], 3: ['☁', 'Nublado'], 45: ['🌫', 'Nevoeiro'], 48: ['🌫', 'Nevoeiro com geada'],
  51: ['🌦', 'Garoa fraca'], 53: ['🌦', 'Garoa'], 55: ['🌧', 'Garoa forte'], 56: ['🌧', 'Garoa congelante'], 57: ['🌧', 'Garoa congelante'],
  61: ['🌦', 'Chuva fraca'], 63: ['🌧', 'Chuva moderada'], 65: ['🌧', 'Chuva forte'], 66: ['🌧', 'Chuva congelante'], 67: ['🌧', 'Chuva congelante'],
  71: ['🌨', 'Neve fraca'], 73: ['🌨', 'Neve'], 75: ['🌨', 'Neve forte'], 77: ['🌨', 'Grãos de neve'],
  80: ['🌦', 'Pancadas fracas'], 81: ['🌧', 'Pancadas de chuva'], 82: ['⛈', 'Pancadas fortes'], 85: ['🌨', 'Pancadas de neve'], 86: ['🌨', 'Pancadas de neve'],
  95: ['⛈', 'Trovoada'], 96: ['⛈', 'Trovoada com granizo'], 99: ['⛈', 'Trovoada com granizo'] };
const wxIcon = c => (WMO[c] || ['', ''])[0], wxText = c => (WMO[c] || ['', '—'])[1].toLowerCase();
const mm = v => (v == null ? '–' : (Math.round(v * 10) / 10).toLocaleString('pt-BR'));
let wx = null, wxBusy = 0;
const wxKey = () => focus ? focus.lat.toFixed(3) + ',' + focus.lon.toFixed(3) : '';
async function loadWx() {
  if (!focus) return;
  const key = wxKey(), seq = ++wxBusy;
  const H = 'temperature_2m,apparent_temperature,precipitation,precipitation_probability,rain,showers,weather_code,cloud_cover,relative_humidity_2m,dew_point_2m,visibility,cape,pressure_msl';
  const D = 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,rain_sum,showers_sum,precipitation_hours,precipitation_probability_max,uv_index_max';
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${focus.lat.toFixed(4)}&longitude=${focus.lon.toFixed(4)}&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,cloud_cover,pressure_msl,precipitation&hourly=${H}&daily=${D}&past_days=7&forecast_days=8&timezone=auto`;
  $('wxNow').textContent = 'Carregando previsão…';
  try {
    const r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json(); if (seq !== wxBusy) return;
    const idx = {}; j.hourly.time.forEach((t, i) => idx[t] = i);
    const now = nowIndex(j.hourly.time, j.utc_offset_seconds);
    wx = { key, j, h: j.hourly, d: j.daily, c: j.current, now, at: t => (t && idx[t] != null ? idx[t] : null), today: j.hourly.time[now].slice(0, 10) };
    renderWx();
  } catch (e) { $('wxNow').textContent = 'Não consegui baixar a previsão (' + e.message + '). Toque em Tempo de novo para tentar.'; }
}
function sum(a, i0, i1) { let s = 0; for (let i = Math.max(0, i0); i < Math.min(a.length, i1); i++) s += +a[i] || 0; return s; }
function maxIdx(a, i0, i1) { let b = -1, v = -Infinity; for (let i = Math.max(0, i0); i < Math.min(a.length, i1); i++) if ((+a[i] || 0) > v) { v = +a[i] || 0; b = i; } return b; }
const hh = t => t.slice(11, 13) + 'h';
const dayName = (iso, today) => { if (iso === today) return 'hoje'; const d = new Date(iso + 'T12:00'); return d.toLocaleDateString('pt-BR', { weekday: 'short', day: 'numeric' }); };
function renderWx(onlyHour) {
  if (!wx || mode !== 'wx') return;
  const { h, d, c, now } = wx, P = h.precipitation, PP = h.precipitation_probability;
  const k = wx.at(hours[hi]) ?? now;
  // hora escolhida
  $('wxSel').innerHTML = `<b>${hh(h.time[k])}${k === now ? ' (agora)' : ''}:</b> ${wxIcon(h.weather_code[k])} ${wxText(h.weather_code[k])}, ${Math.round(h.temperature_2m[k])}°, chuva ${mm(P[k])} mm (${PP[k] ?? '–'}%), nuvens ${h.cloud_cover[k]}%, umidade ${h.relative_humidity_2m[k]}%`;
  for (const b of $('wxHours').children) b.setAttribute('aria-selected', b.dataset.i == hi);
  if (onlyHour) return;
  // agora
  $('wxNow').innerHTML = `<div class="wxbig">${wxIcon(c.weather_code)} ${Math.round(c.temperature_2m)}°</div><div><b>${(WMO[c.weather_code] || ['', '—'])[1]}</b><br>Sensação ${Math.round(c.apparent_temperature)}° · umidade ${c.relative_humidity_2m}% · nuvens ${c.cloud_cover}% · pressão ${Math.round(c.pressure_msl)} hPa</div>`;
  // próxima chuva
  let nx = -1; for (let i = now; i < Math.min(P.length, now + 48); i++) if ((+P[i] || 0) >= 0.2 || (PP[i] || 0) >= 50) { nx = i; break; }
  let next;
  if (nx < 0) next = 'Sem chuva relevante prevista nas próximas 48 horas.';
  else if (nx === now) { let e = nx; while (e < P.length && ((+P[e] || 0) >= 0.2 || (PP[e] || 0) >= 50)) e++; next = `Chuva agora ou na próxima hora (${mm(P[nx])} mm, ${PP[nx] ?? '–'}%), até cerca de ${hh(h.time[Math.min(e, P.length - 1)])}.`; }
  else next = `Próxima chuva: ${dayName(h.time[nx].slice(0, 10), wx.today)} às ${hh(h.time[nx])} (${mm(P[nx])} mm, chance de ${PP[nx] ?? '–'}%).`;
  $('wxNext').textContent = next;
  // indicadores
  const pk = maxIdx(P, now, now + 24), cp = maxIdx(h.cape, now, now + 24), capeV = +h.cape[cp] || 0;
  const capeTxt = capeV < 300 ? 'baixo' : capeV < 1000 ? 'moderado' : capeV < 2500 ? 'alto' : 'muito alto';
  const rainHrs = P.slice(now, now + 24).filter(v => (+v || 0) >= 0.1).length;
  const ti = d.time.indexOf(wx.today);
  const probMaxHoje = ti >= 0 ? d.precipitation_probability_max[ti] : null;
  const tiles = [
    ['Próximas 24 h', `${mm(sum(P, now, now + 24))} mm`],
    ['Próximos 7 dias', `${mm(sum(P, now, now + 168))} mm`],
    ['Últimas 24 h', `${mm(sum(P, now - 24, now))} mm`],
    ['Últimos 7 dias', `${mm(sum(P, now - 168, now))} mm`],
    ['Chance máx. hoje', `${probMaxHoje ?? '–'}%`],
    ['Pico em 24 h', pk >= 0 && +P[pk] > 0 ? `${mm(P[pk])} mm/h às ${hh(h.time[pk])}` : 'sem chuva'],
    ['Horas com chuva', `${rainHrs} de 24`],
    ['Chuva / pancadas 24 h', `${mm(sum(h.rain, now, now + 24))} / ${mm(sum(h.showers, now, now + 24))} mm`],
    ['Potencial de tempestade', `${capeTxt} (${Math.round(capeV)} J/kg)`],
    ['Ponto de orvalho', `${Math.round(h.dew_point_2m[now])}°`],
    ['Visibilidade', `${h.visibility[now] != null ? Math.round(h.visibility[now] / 100) / 10 : '–'} km`],
    ['UV máx. hoje', `${ti >= 0 ? Math.round(d.uv_index_max[ti]) : '–'}`]
  ];
  $('wxTiles').innerHTML = tiles.map(([a, b]) => `<div><span>${a}</span><b>${b}</b></div>`).join('');
  // horas (mesma linha do tempo do vento)
  const maxP = Math.max(2, ...hours.map(t => +P[wx.at(t)] || 0));
  $('wxHours').innerHTML = hours.map((t, i) => {
    const q = wx.at(t); if (q == null) return '';
    const p = +P[q] || 0;
    return `<button class="wh" data-i="${i}" aria-selected="${i === hi}"><span class="t">${hh(t)}</span><span class="ic">${wxIcon(h.weather_code[q])}</span><b>${Math.round(h.temperature_2m[q])}°</b><span class="pb"><i style="height:${Math.round(p / maxP * 100)}%"></i></span><span class="mm">${p ? mm(p) : ''}</span><span class="pp">${PP[q] ?? '–'}%</span></button>`;
  }).join('');
  // dias
  $('wxDays').innerHTML = d.time.map((t, i) => t < wx.today ? '' : `<div class="wd"><span class="dn">${dayName(t, wx.today)}</span><span>${wxIcon(d.weather_code[i])} ${wxText(d.weather_code[i])}</span><span class="tt"><b>${Math.round(d.temperature_2m_max[i])}°</b> ${Math.round(d.temperature_2m_min[i])}°</span><span class="rr">${mm(d.precipitation_sum[i])} mm · ${d.precipitation_probability_max[i] ?? '–'}%${d.precipitation_hours[i] ? ` · ${Math.round(d.precipitation_hours[i])} h` : ''}</span></div>`).join('');
  renderWx(true);
  $('upd').textContent = 'Previsão atualizada às ' + new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}
$('wxHours').addEventListener('click', e => { const b = e.target.closest('.wh'); if (b) { stopPlay(); setHour(+b.dataset.i); } });
$('wxPlay').addEventListener('click', () => $('play').click());

/* ---------- busca de lugar ---------- */
function closeSearch() { $('searchBox').hidden = true; }
$('search').addEventListener('click', () => { const b = $('searchBox'); b.hidden = !b.hidden; if (!b.hidden) { $('q').value = ''; $('results').innerHTML = ''; $('q').focus(); } });
let qT = null;
$('q').addEventListener('input', () => { clearTimeout(qT); qT = setTimeout(doSearch, 350); });
$('searchBox').addEventListener('submit', e => { e.preventDefault(); clearTimeout(qT); doSearch(); });
async function doSearch() {
  const q = $('q').value.trim(); if (q.length < 2) { $('results').innerHTML = ''; return; }
  try {
    const r = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=8&language=pt&format=json`);
    const j = await r.json();
    const list = j.results || [];
    $('results').innerHTML = list.length ? '' : '<li class="none">Nenhum lugar encontrado.</li>';
    for (const it of list) {
      const li = document.createElement('li'), b = document.createElement('button');
      b.textContent = [it.name, it.admin1, it.country].filter(Boolean).join(', ');
      b.addEventListener('click', () => {
        closeSearch();
        map.flyTo({ center: [it.longitude, it.latitude], zoom: 11, duration: 900 });
        setFocusPoint(it.latitude, it.longitude, it.name + (it.admin1 ? ' – ' + it.admin1 : ''));
      });
      li.append(b); $('results').append(li);
    }
  } catch (e) { $('results').innerHTML = '<li class="none">Não consegui buscar agora.</li>'; }
}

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
    $('cWind').style.display = mode === 'sun' ? 'none' : '';
    $('cWind').setAttribute('transform', `rotate(${d - B})`);
    $('sArrow').setAttribute('transform', `rotate(${d - B})`);
    if (focus) {
      const p = map.project([focus.lon, focus.lat]), tip = $('tip');
      tip.style.display = 'flex';
      tip.style.left = p.x + 'px'; tip.style.top = (p.y - 22) + 'px';
      if (mode === 'wx' && wx) { const k = wx.at(hours[hi]); tip.innerHTML = k == null ? '…' : `${Math.round(wx.h.temperature_2m[k])}° · ${mm(wx.h.precipitation[k])} mm · ${wx.h.precipitation_probability[k] ?? '–'}%`; } else
      tip.innerHTML = `<svg viewBox="-20 -20 40 40"><g transform="rotate(${d - B})"><path d="M0 -15 L0 8" stroke="#7fd1ff" stroke-width="4" stroke-linecap="round"/><path d="M0 16 L-7 5 L7 5 Z" fill="#7fd1ff"/></g></svg>${fmt(point.spd[hi])} ${unit}`;
    }
  }
  if (th != null && focus && focus.mine && performance.now() - lastSheet > 600) { lastSheet = performance.now(); if (mode === 'sun') renderSun(); else renderSheet(); }
  drawSun();
  if (mode === 'sun') { if (tMin == null && performance.now() - lastSheet > 30e3) { lastSheet = performance.now(); renderSun(); } }
  else stepParts();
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
map.on('move', () => { moving = true; if (mode !== 'sun') drawHeat(); });
map.on('moveend', () => loadGrid(false));
map.on('resize', () => { placeLayers(); resetParts(); drawHeat(); });
map.on('dragstart', () => { track = false; });
map.on('rotatestart', e => { if (e.originalEvent) setFollow(false); });
function setFocusPoint(lat, lon, name) {
  focus = { lat, lon, mine: false, name };
  if (!pin) { const el = document.createElement('div'); el.className = 'pin'; pin = new maplibregl.Marker({ element: el }); }
  pin.setLngLat([lon, lat]).addTo(map);
  track = false; renderSheet(); loadPoint(); if (mode === 'wx') loadWx();
}
map.on('click', e => { if (!$('searchBox').hidden) return closeSearch(); setFocusPoint(e.lngLat.lat, e.lngLat.lng); });
map.on('error', e => { if (e && e.error && /style|tiles/i.test(String(e.error.message))) note('O mapa não carregou. Confira a internet.'); });
$('locate').addEventListener('click', () => {
  backToMe();
  if (!me) { note('Procurando sua localização…'); locateMe(); return; }
  map.easeTo({ center: [me.lon, me.lat], zoom: Math.max(map.getZoom(), zoomFor(me.acc)), duration: 600 });
  centered = { ...me };
  loadPoint(); if (mode === 'wx') loadWx();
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
    if (!wasMine || !lastLoad || km(lastLoad, me) > 2 || Date.now() - lastLoadAt > 15 * 60e3) { lastLoad = { ...me }; lastLoadAt = Date.now(); loadPoint(); if (mode === 'wx') loadWx(); }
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
setMode(mode);
let mini = store.get('mini') === '1';
function setMini(v) { mini = v; store.set('mini', v ? '1' : '0'); document.body.classList.toggle('mini', v); $('grab').setAttribute('aria-expanded', !v); $('grabTxt').textContent = v ? 'mostrar painel ▴' : 'ocultar painel ▾'; setTimeout(() => map.resize(), 50); }
$('grab').addEventListener('click', () => setMini(!mini));
$('peek').addEventListener('click', () => setMini(false));
let ty0 = null;
$('sheet').addEventListener('touchstart', e => { ty0 = e.target.closest('#grab,#peek') ? e.touches[0].clientY : null; }, { passive: true });
$('sheet').addEventListener('touchend', e => { if (ty0 == null) return; const dy = e.changedTouches[0].clientY - ty0; ty0 = null; if (dy > 50 && !mini) setMini(true); else if (dy < -50 && mini) setMini(false); }, { passive: true });
setMini(mini);
function renderPeek() {
  if (!focus) return;
  let t = '';
  if (mode === 'sun') {
    const di = dayInfo(focus.lat, focus.lon), m = tMin == null ? nowMin() : tMin, p = sunPos(new Date(dayStart().valueOf() + m * 60e3), focus.lat, focus.lon);
    t = `☀ ${p.alt > -0.833 ? `${Math.round(p.alt)}° · ${p16(p.az)}` : 'abaixo do horizonte'}  ·  nasce ${di.rise ? hm(di.rise.m) : '—'}  ·  põe ${di.set ? hm(di.set.m) : '—'}`;
  } else if (mode === 'wx' && wx) { const k = wx.at(hours[hi]) ?? wx.now; t = `${Math.round(wx.h.temperature_2m[k])}° ${wxText(wx.h.weather_code[k])} · chuva ${mm(wx.h.precipitation[k])} mm · ${wx.h.precipitation_probability[k] ?? '–'}%`; }
  else if (point) t = `Vento de ${p16(point.dir[hi])} ${Math.round(point.dir[hi])}°  ·  ${fmt(point.spd[hi])} ${unit}  ·  ${hours[hi] ? hours[hi].slice(11, 13) + 'h' : ''}`;
  else t = 'Carregando…';
  const se = $('season').textContent.split(' no ')[0]; $('peek').textContent = se ? `${t}  ·  ${se}` : t;
}
setInterval(renderPeek, 1000);
if (!isSecureContext) note('Abra esta página por https:// para usar GPS e bússola.');
else note('Procurando sua localização…');
locateMe();
// ao voltar para o app (desbloquear o celular), localiza de novo e centraliza em você
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { backToMe(); me = me && { ...me, acc: 1e9 }; locateMe(); }
});
setInterval(() => { if (focus && Date.now() - lastLoadAt > 15 * 60e3) { lastLoadAt = Date.now(); loadPoint(); loadGrid(true); } }, 60e3);
}
