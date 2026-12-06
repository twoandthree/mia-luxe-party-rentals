// availability-picker.js — replaces the native date input + fixed time list in booking.js.
// Draws a month calendar from Square's live availability (via your doGet) and lists only
// start times that are really open for the chosen event length.
//
// HTML (put where the current date/time inputs are):
//   <div id="mlp-picker"></div>
//   <label>Special requests (optional)</label>
//   <textarea id="special-requests" maxlength="1000"
//     placeholder="Different hours, setup needs, anything we should know"></textarea>
//
// Usage:
//   const picker = createAvailabilityPicker(document.getElementById('mlp-picker'), {
//     endpoint: BOOKING_ENDPOINT,          // same /exec URL as booking-submit.js
//     getHours: () => eventHours,          // the event length your cart uses (2–6)
//     onChange: (sel) => { selected = sel; }  // { date:'YYYY-MM-DD', startTime:'HH:MM', special:true|false } or null
//   });
//   // When the cart's hours change: picker.refresh();
//   // When submitting: event.date = selected.date; event.startTime = selected.startTime;
//   //                  event.specialRequests = document.getElementById('special-requests').value;

function createAvailabilityPicker(root, opts) {
  const MAX_DAYS_AHEAD = 180;            // matches Square booking settings
  const MIN_DAYS_AHEAD = 7;
  const cache = new Map();               // `${month}|${hours}` -> days[]
  const today = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Phoenix' }));
  today.setHours(0, 0, 0, 0);
  const minDate = addDays(today, MIN_DAYS_AHEAD), maxDate = addDays(today, MAX_DAYS_AHEAD);
  let view = new Date(minDate.getFullYear(), minDate.getMonth(), 1);
  let selDate = null, selTime = null, loadSeq = 0;

  root.classList.add('mlp-picker');
  root.innerHTML = `
    <div class="mlp-head">
      <button type="button" class="mlp-nav" data-dir="-1" aria-label="Previous month">‹</button>
      <div class="mlp-month" aria-live="polite"></div>
      <button type="button" class="mlp-nav" data-dir="1" aria-label="Next month">›</button>
    </div>
    <div class="mlp-grid" role="grid"></div>
    <div class="mlp-legend">
      <span><i class="dot open"></i>Sunday, open</span>
      <span><i class="dot special"></i>Special request</span>
      <span><i class="dot full"></i>Booked</span>
    </div>
    <div class="mlp-times"></div>`;
  const $month = root.querySelector('.mlp-month');
  const $grid = root.querySelector('.mlp-grid');
  const $times = root.querySelector('.mlp-times');
  root.querySelectorAll('.mlp-nav').forEach(b => b.addEventListener('click', () => {
    view = new Date(view.getFullYear(), view.getMonth() + Number(b.dataset.dir), 1);
    render();
  }));

  async function loadMonth(month, hours) {
    const key = month + '|' + hours;
    if (cache.has(key)) return cache.get(key);
    const url = `${opts.endpoint}?action=month&month=${month}&hours=${hours}`;
    const data = await (await fetch(url)).json();
    if (!data.ok) throw new Error(data.error || 'Could not load availability');
    const byDate = Object.fromEntries(data.days.map(d => [d.date, d]));
    cache.set(key, byDate);
    return byDate;
  }

  async function render() {
    const seq = ++loadSeq;
    const hours = Number(opts.getHours() || 2);
    const month = ymd(view).slice(0, 7);
    $month.textContent = view.toLocaleString('en-US', { month: 'long', year: 'numeric' });
    root.querySelector('[data-dir="-1"]').disabled = view <= new Date(minDate.getFullYear(), minDate.getMonth(), 1);
    root.querySelector('[data-dir="1"]').disabled = view >= new Date(maxDate.getFullYear(), maxDate.getMonth(), 1);
    $grid.innerHTML = '<div class="mlp-loading">Checking availability…</div>';

    let days;
    try { days = await loadMonth(month, hours); }
    catch (e) { if (seq === loadSeq) $grid.innerHTML = `<div class="mlp-error">${e.message}. Please refresh.</div>`; return; }
    if (seq !== loadSeq) return;         // a newer render started

    const cells = ['S', 'M', 'T', 'W', 'T', 'F', 'S'].map(d => `<div class="mlp-dow">${d}</div>`);
    for (let i = 0; i < view.getDay(); i++) cells.push('<div></div>');
    const last = new Date(view.getFullYear(), view.getMonth() + 1, 0).getDate();
    for (let n = 1; n <= last; n++) {
      const d = new Date(view.getFullYear(), view.getMonth(), n);
      const date = ymd(d), info = days[date];
      const inRange = d >= minDate && d <= maxDate;
      const open = inRange && info && !info.blocked && info.times.length > 0;
      const cls = !inRange ? 'out' : !open ? 'full' : info.special ? 'special' : 'open';
      const label = d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }) +
        (cls === 'open' ? ', available' : cls === 'special' ? ', special request' : cls === 'full' ? ', booked' : '');
      cells.push(`<button type="button" class="mlp-day ${cls}${date === selDate ? ' sel' : ''}"
        data-date="${date}" ${open ? '' : 'disabled'} aria-label="${label}">${n}</button>`);
    }
    $grid.innerHTML = cells.join('');
    $grid.querySelectorAll('.mlp-day:not([disabled])').forEach(b =>
      b.addEventListener('click', () => { selDate = b.dataset.date; selTime = null; render(); emit(); }));

    // If the selected day/time no longer fits (e.g. hours changed), clear it.
    if (selDate && selDate.slice(0, 7) === month) {
      const info = days[selDate];
      if (!info || !info.times.length) { selDate = null; selTime = null; emit(); }
      else if (selTime && !info.times.includes(selTime)) { selTime = null; emit(); }
    }
    renderTimes(selDate && selDate.slice(0, 7) === month ? days[selDate] : null, hours);
  }

  function renderTimes(info, hours) {
    if (!info) { $times.innerHTML = '<p class="mlp-hint">Pick a date to see open start times.</p>'; return; }
    const pretty = new Date(info.date + 'T12:00:00').toLocaleDateString('en-US',
      { weekday: 'long', month: 'long', day: 'numeric' });
    $times.innerHTML = `
      <p class="mlp-day-title">${pretty}</p>
      ${info.special ? `<p class="mlp-special-note">Weekday events are special requests. Sheila reviews
        each one and you'll get your deposit invoice once she confirms. Need different hours?
        Add them under Special requests.</p>` : ''}
      <div class="mlp-chips">${info.times.map(t => `
        <button type="button" class="mlp-chip${t === selTime ? ' sel' : ''}" data-t="${t}">
          ${fmt(t)} – ${fmt(addHours(t, hours))}</button>`).join('')}</div>
      <p class="mlp-hint">Times include ${hours} hours of party time. We schedule setup and cleanup around it.</p>`;
    $times.querySelectorAll('.mlp-chip').forEach(b => b.addEventListener('click', () => {
      selTime = b.dataset.t; renderTimes(info, hours); emit();
    }));
  }

  function emit() {
    if (!opts.onChange) return;
    const info = selDate && [...cache.values()].map(m => m[selDate]).find(Boolean);
    opts.onChange(selDate && selTime ? { date: selDate, startTime: selTime, special: !!(info && info.special) } : null);
  }

  // Helpers
  function ymd(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
  function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
  function addHours(t, h) { const [H, M] = t.split(':').map(Number); return `${String(H + h).padStart(2, '0')}:${String(M).padStart(2, '0')}`; }
  function fmt(t) { const [H, M] = t.split(':').map(Number); return `${(H % 12) || 12}:${String(M).padStart(2, '0')} ${H < 12 ? 'AM' : 'PM'}`; }

  render();
  return {
    refresh() { render(); },                       // call when the cart's event hours change
    clearCache() { cache.clear(); render(); },     // call after a "just booked" error
    get value() { return selDate && selTime ? { date: selDate, startTime: selTime } : null; },
  };
}

/* Suggested CSS (matches your pink style; adjust colors to your variables)
.mlp-picker { background:#fff; border:1px solid #f3d9e3; border-radius:20px; padding:20px; }
.mlp-head { display:flex; align-items:center; justify-content:space-between; margin-bottom:12px; }
.mlp-month { font-family:Georgia,serif; font-weight:700; font-size:1.25rem; color:#2b1a22; }
.mlp-nav { border:0; background:#fbeef3; color:#a8426b; width:36px; height:36px; border-radius:50%; font-size:1.3rem; cursor:pointer; }
.mlp-nav:disabled { opacity:.35; cursor:default; }
.mlp-grid { display:grid; grid-template-columns:repeat(7,1fr); gap:6px; }
.mlp-dow { text-align:center; font-size:.75rem; font-weight:700; color:#9a7a88; padding:4px 0; }
.mlp-day { aspect-ratio:1; border-radius:12px; border:1px solid transparent; background:none; font-size:1rem; cursor:pointer; position:relative; }
.mlp-day.open { background:#fbeef3; color:#7d2450; font-weight:700; }
.mlp-day.special { color:#5d4a52; border-color:#eadde3; }
.mlp-day.full { color:#c9b8bf; text-decoration:line-through; cursor:default; }
.mlp-day.out { color:#e1d6db; cursor:default; }
.mlp-day.sel { background:#a8426b; color:#fff; border-color:#a8426b; }
.mlp-legend { display:flex; gap:16px; flex-wrap:wrap; font-size:.8rem; color:#7a6670; margin:12px 0; }
.mlp-legend .dot { display:inline-block; width:10px; height:10px; border-radius:50%; margin-right:6px; vertical-align:middle; }
.dot.open { background:#e7a9c1; } .dot.special { border:1px solid #c9b8bf; } .dot.full { background:#e6dde1; }
.mlp-chips { display:flex; flex-wrap:wrap; gap:8px; }
.mlp-chip { border:1px solid #eadde3; background:#fff; border-radius:999px; padding:10px 16px; cursor:pointer; font-weight:600; color:#4a3640; }
.mlp-chip.sel { background:#a8426b; color:#fff; border-color:#a8426b; }
.mlp-day-title { font-weight:700; margin:8px 0; }
.mlp-special-note { background:#fff6e9; border:1px solid #f4dfb8; border-radius:12px; padding:10px 12px; font-size:.9rem; color:#6b4e1f; }
.mlp-hint { font-size:.85rem; color:#8a7580; }
.mlp-loading, .mlp-error { grid-column:1/-1; text-align:center; padding:40px 0; color:#8a7580; }
*/
