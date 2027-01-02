// Shared logic for the task page (browser) and the Lock Screen renderer (Node).
(function (root) {
  const PAL = ['#3DD6D0', '#FF6B5A', '#FFC93C', '#8BE36A', '#B58CFF', '#5AA9FF'];
  const TRACK = 'rgba(255,255,255,0.10)';
  const DOW = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const DAYNAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  // Dates are plain 'YYYY-MM-DD' strings, handled at noon UTC so no time zone can shift the day.
  const toD = (s) => new Date(s + 'T12:00:00Z');
  const fromD = (d) => d.toISOString().slice(0, 10);
  const addDays = (s, n) => { const d = toD(s); d.setUTCDate(d.getUTCDate() + n); return fromD(d); };
  const dow = (s) => toD(s).getUTCDay();
  const weekStart = (s) => addDays(s, -dow(s));
  const todayIn = (tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const shortDate = (s) => MONTHS[toD(s).getUTCMonth()].slice(0, 3) + ' ' + toD(s).getUTCDate();
  const longDate = (s) => DAYNAMES[dow(s)] + ', ' + MONTHS[toD(s).getUTCMonth()] + ' ' + toD(s).getUTCDate();
  const monthKey = (s) => s.slice(0, 7);
  const monthName = (key) => MONTHS[Number(key.slice(5, 7)) - 1];

  // Mon to Fri in the week just before the first Sunday of a month.
  function isPrepDay(s) {
    const w = dow(s);
    if (w < 1 || w > 5) return false;
    const nextSunday = addDays(s, 7 - w);
    return toD(nextSunday).getUTCDate() <= 7;
  }
  function nextPrepWeek(from) {
    let s = from;
    for (let i = 0; i < 60; i++) { if (isPrepDay(s) && dow(s) === 1) return s; s = addDays(s, 1); }
    return null;
  }

  // The tasks shown for one day: what was loaded for that date, or the weekly template, plus recurring items.
  function tasksFor(data, s) {
    const loaded = data.days && data.days[s];
    const base = loaded || (data.template && data.template[DOW[dow(s)]]) || [];
    const out = base.map((t, i) => ({ ...t, id: t.id || ('t' + i) }));
    for (const r of data.recurring || []) {
      if (r.rule === 'weekdays-before-first-sunday' && isPrepDay(s) && !out.some((t) => t.id === r.id)) {
        out.push({ id: r.id, text: r.text, project: r.project, kids: r.kids });
      }
    }
    // WWJ pipeline items: on their due day, and also on today while the pipeline still lists them after it.
    for (const t of PIPE.items) {
      if (out.some((x) => x.id === t.id)) continue;
      const late = PIPE.today && t.due < PIPE.today && s === PIPE.today;
      if (t.due === s || late) out.push({ ...t, late: !!late });
    }
    return out;
  }
  // Added to-dos: the day keeps its own copy of the plan once something is added, so template ids (and ticks) carry over.
  // A day from the weekly template is copied into days (same ids) before it's changed.
  function ensureDay(data, s) {
    data.days = data.days || {};
    if (!data.days[s]) {
      const base = (data.template && data.template[DOW[dow(s)]]) || [];
      data.days[s] = base.map((t, i) => ({ ...t, id: t.id || ('t' + i) }));
    }
    return data.days[s];
  }
  function addTask(data, s, task) {
    const list = ensureDay(data, s);
    if (!list.some((t) => t.id === task.id)) list.push(task);
  }
  // Moves a to-do one place up (dir -1) or down (dir 1) in that day's list.
  function moveTask(data, s, id, dir) {
    const list = ensureDay(data, s);
    const i = list.findIndex((t) => t.id === id), j = i + dir;
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
  }
  function removeTask(data, s, id) {
    if (data.days && data.days[s]) data.days[s] = data.days[s].filter((t) => !(t.id === id && t.added));
    if (data.done) delete data.done[s + ':' + id];
  }
  function applyEdit(data, e) {
    if (e.op === 'add') addTask(data, e.day, e.task);
    else if (e.op === 'del') removeTask(data, e.day, e.id);
    else if (e.op === 'move') moveTask(data, e.day, e.id, e.dir);
    else if (e.op === 'skip') { data.skip = data.skip || {}; if (e.on) data.skip[e.key] = true; else delete data.skip[e.key]; }
  }
  const doneKey = (s, id) => s + ':' + id;
  const isDone = (data, s, id) => !!(data.done && data.done[doneKey(s, id)]);
  // A task's tick is saved under its own date; a pipeline item carried forward keeps its due date.
  const keyFor = (s, t) => doneKey(t.doneOn || s, t.id);
  const taskDone = (data, s, t) => !!(data.done && data.done[keyFor(s, t)]);
  // A to-do skipped for the day stays on the list, greyed out, but leaves the day's counts and outlines.
  const isSkipped = (data, s, t) => !!(data.skip && data.skip[keyFor(s, t)]);
  const activeTasks = (data, s) => tasksFor(data, s).filter((t) => !isSkipped(data, s, t));

  // WWJ pipeline "Needs you" items from the Marketing site's status.json.
  const PIPE = { items: [], today: null };
  const WD = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  function dueDate(text, from) {
    const t = String(text || '').toLowerCase();
    if (/tomorrow/.test(t)) return addDays(from, 1);
    const md = t.match(/(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/);
    if (md) {
      let y = md[3] ? Number(md[3].length === 2 ? '20' + md[3] : md[3]) : Number(from.slice(0, 4));
      let d = y + '-' + String(md[1]).padStart(2, '0') + '-' + String(md[2]).padStart(2, '0');
      if (!md[3] && d < addDays(from, -60)) d = (y + 1) + d.slice(4);
      return d;
    }
    const w = WD.findIndex((x) => new RegExp('\\b' + x).test(t));
    if (w >= 0) { let d = from; while (dow(d) !== w) d = addDays(d, 1); return d; }
    return from;
  }
  function hashId(str) { let h = 5381; for (const c of String(str)) h = ((h * 33) ^ c.charCodeAt(0)) >>> 0; return 'p' + h.toString(36); }
  function setPipeline(status, today) {
    const from = (status && status.updated ? String(status.updated).slice(0, 10) : null) || today;
    PIPE.today = today || null;
    PIPE.items = ((status && status.needs_you) || []).filter((n) => n && n.what).map((n) => {
      const due = dueDate(n.due, from);
      return { id: hashId(n.what), text: n.what, project: 'wwj', pipeline: true, due, doneOn: due, dueLabel: n.due || '', urgent: !!n.urgent };
    });
  }

  function weekStats(data, anyDay) {
    const start = weekStart(anyDay);
    const dates = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(start, i));
    const habits = (data.habits || []).map((h) => ({ ...h, done: 0 }));
    for (const s of dates) for (const t of tasksFor(data, s)) {
      if (t.habit && isDone(data, s, t.id)) {
        const h = habits.find((x) => x.key === t.habit); if (!h) continue;
        h.done++;
        if (h.style === 'split') { h.halves = h.halves || dates.map(() => ({})); h.halves[dates.indexOf(s)][t.half === 'pm' ? 'pm' : 'am'] = true; }
      }
    }
    // Project bars count every ticked task tagged with that project, on any date: its number if it has one, else 1.
    const adds = {};
    for (const s of Object.keys(data.days || {})) for (const t of data.days[s]) {
      if (t.project && isDone(data, s, t.id || '')) adds[t.project] = (adds[t.project] || 0) + (t.adds || 1);
    }
    const projects = (data.projects || []).map((p) => ({ ...p, done: (p.base || 0) + (adds[p.key] || 0) }));
      // Habits are counted above, so this row counts the day's project tasks (pipeline items and sermon prep included) and every to-do added by hand.
    const dayTasks = activeTasks(data, anyDay).filter((t) => !t.habit && (t.project || t.added));
    const today = { date: anyDay, total: dayTasks.length, done: dayTasks.filter((t) => taskDone(data, anyDay, t)).length };
    // Every to-do on the day's list, habits included, for the line at the top.
    const allTasks = activeTasks(data, anyDay);
    const day = { total: allTasks.length, done: allTasks.filter((t) => taskDone(data, anyDay, t)).length };
    // What's still open on that day: drawn as outlined blocks on the habit and TODAY rows.
    const left = { habits: {}, items: [], dow: dow(anyDay) };
    for (const t of allTasks) {
      if (taskDone(data, anyDay, t)) continue;
      left.items.push(t.text);
      if (t.habit) { const o = left.habits[t.habit] = left.habits[t.habit] || {}; o[t.half === 'pm' ? 'pm' : 'am'] = true; }
    }
    return { start, dates, week: shortDate(start) + ' to ' + shortDate(dates[6]), habits, projects, today, day, left };
  }

  const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const STAR = (fill, size, label) => '<svg width="' + size + '" height="' + size + '" viewBox="0 0 24 24" ' +
    (label ? 'role="img" aria-label="' + label + '"' : 'aria-hidden="true"') +
    '><path d="M12 2.5l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4l-5.9 3.1 1.2-6.5L2.5 9.4l6.6-.9z" fill="' + fill + '"></path></svg>';

  // The Blocks dashboard, 393 points wide. Its height follows the rows, about 364 points for 6 habits and 3 projects.
  const NAME_W = 118, COUNT_W = 40;
  function row(name, segs, count, color, star, gap, mark) {
    // mark: a color puts a dot before the name (something open today); 'dim' greys the name.
    const dot = mark && mark !== 'dim' ? '<span style="display:inline-block;width:7px;height:7px;border-radius:4px;background:' + mark + ';margin-right:6px;vertical-align:1px"></span>' : '';
    return '<div style="display:flex;align-items:center;gap:10px;height:20px">' +
      '<div style="width:' + NAME_W + 'px;font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;' + (mark === 'dim' ? 'color:#7A7A7A' : '') + '">' + dot + esc(name) + '</div>' +
      '<div style="flex:1;display:flex;gap:' + gap + 'px">' + segs + '</div>' +
      '<div style="width:' + COUNT_W + 'px;text-align:right;font-size:13px;font-weight:700;color:' + color + '">' + count + '</div>' +
      '<div style="width:16px;height:16px;display:flex;align-items:center;justify-content:center">' + (star ? STAR(star, 16, 'Goal met') : '') + '</div></div>';
  }
  const seg = (on, color, h, r) => '<div style="flex:1;height:' + h + 'px;border-radius:' + r + 'px;background:' + (on ? color : TRACK) + '"></div>';
  // Mockup: a block whose to-do is still open today, drawn as an outline or as a dot.
  const openSeg = (mode, color, h, r, extra) => mode === 'outline'
    ? '<div style="flex:1;height:' + h + 'px;border-radius:' + r + 'px;box-sizing:border-box;border:2px solid ' + color + ';' + (extra || '') + '"></div>'
    : '<div style="flex:1;height:' + h + 'px;border-radius:' + r + 'px;background:' + TRACK + ';display:flex;align-items:center;justify-content:center;' + (extra || '') + '"><div style="width:6px;height:6px;border-radius:3px;background:' + color + '"></div></div>';

  // opts.todayLabel names the day row ("Today" by default).
  function blocksHTML(st, opts) {
    opts = opts || {};
    // Open to-dos show as outlined blocks unless opts.left says otherwise (other styles were mockups).
    const L = opts.left || (st.left ? Object.assign({ mode: 'outline' }, st.left) : null), M = L && L.mode;
    const markSeg = M === 'outline' || M === 'dot';
    const habitRow = (h, i) => {
      const color = h.color || PAL[i % PAL.length];
      const open = L && L.habits[h.key];
      let segs = '';
      if (h.style === 'split') {
        // Seven day blocks, each split: top half for the AM dose, bottom half for PM.
        const hv = h.halves || [];
        for (let k = 0; k < 7; k++) {
          const d = hv[k] || {};
          const half = (on, isPm) => {
            const rad = isPm ? 'border-radius:1px 1px 4px 4px' : 'border-radius:4px 4px 1px 1px';
            if (!on && markSeg && open && k === L.dow && open[isPm ? 'pm' : 'am']) return openSeg(M, color, 7, 0, rad).replace('flex:1;', 'flex:none;');
            return '<div style="height:7px;' + rad + ';background:' + (on ? color : TRACK) + '"></div>';
          };
          segs += '<div style="flex:1;display:flex;flex-direction:column;gap:2px">' + half(d.am, false) + half(d.pm, true) + '</div>';
        }
      } else for (let k = 0; k < h.goal; k++) {
        segs += (markSeg && open && k === h.done) ? openSeg(M, color, 16, 4) : seg(k < h.done, color, 16, 4);
      }
      let name = h.name;
      return row(name, segs, h.done + '/' + h.goal, color, h.done >= h.goal ? color : '', 4, M === 'name' ? (open ? color : 'dim') : '');
    };
    const top = st.habits.map((h, i) => (h.place === 'after-today' ? '' : habitRow(h, i))).join('');
    const afterToday = st.habits.map((h, i) => (h.place === 'after-today' ? habitRow(h, i) : '')).join('');
    let today = '';
    if (st.today && st.today.total > 0) {
      const t = st.today, color = '#F2F2F2';
      let segs = '';
      for (let k = 0; k < t.total; k++) segs += (markSeg && k >= t.done) ? openSeg(M, color, 16, 4) : seg(k < t.done, color, 16, 4);
      today = row((opts.todayLabel || 'Today').toUpperCase(), segs, t.done + '/' + t.total, color, t.done >= t.total ? '#FFC93C' : '', 4, M === 'name' ? (t.done < t.total ? color : 'dim') : '');
    }
    const projects = st.projects.map((p, i) => {
      const color = p.color || PAL[i % PAL.length];
      const filled = Math.round(Math.min(p.done / p.total, 1) * 10);
      let segs = '';
      for (let k = 0; k < 10; k++) segs += seg(k < filled, color, 8, 2);
      return row(p.name, segs, p.done + '/' + p.total, color, p.done >= p.total ? color : '', 3, M === 'name' ? 'dim' : '');
    }).join('');
    const stars = st.habits.filter((h) => h.done >= h.goal).length;
    // One list, no gaps: habits, Today, any habit placed after Today, then projects.
    const lbl = 'font-size:12px;font-weight:700;letter-spacing:0.1em;color:#9A9A9A';
    const dayName = (opts.todayLabel || 'Today').toUpperCase();
    const head = '<div style="display:flex;justify-content:space-between;align-items:baseline">' +
      '<div style="' + lbl + '">' + esc(dayName) + '</div>' +
      (M === 'list' && L.items.length
        ? '<div style="font-size:12px;font-weight:600;color:#FFC93C;max-width:250px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + L.items.length + ' left: ' + esc(L.items.join(' · ')) + '</div></div>'
        : '<div style="font-size:12px;font-weight:600;color:#9A9A9A">' + st.day.done + ' of ' + st.day.total + ' tasks done</div></div>');
    const foot = '<div style="display:flex;justify-content:space-between;align-items:baseline">' +
      '<div style="' + lbl + '">THIS WEEK</div>' +
      '<div style="display:flex;align-items:center;gap:5px;font-size:12px;font-weight:600;color:#9A9A9A">' + STAR('#FFC93C', 13) + '<span>' + stars + ' of ' + st.habits.length + ' goals met</span></div></div>';
    return '<div style="width:393px;box-sizing:border-box;padding:10px 20px 6px;background:#141414;font-family:Inter,system-ui,sans-serif;color:#EDEDED;display:flex;flex-direction:column;gap:9px">' +
      head + '<div style="display:flex;flex-direction:column;gap:5px">' + top + today + afterToday + projects + '</div>' + foot + '</div>';
  }

  const api = { PAL, DOW, addDays, dow, weekStart, todayIn, shortDate, longDate, monthKey, monthName, isPrepDay, nextPrepWeek, tasksFor, doneKey, isDone, keyFor, taskDone, isSkipped, activeTasks, setPipeline, dueDate, applyEdit, weekStats, blocksHTML, esc };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Dash = api;
})(typeof window !== 'undefined' ? window : globalThis);
