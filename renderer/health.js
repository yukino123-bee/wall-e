'use strict';
// The startup check, drawn: a hero time, stat tiles with meters, and status chips. Plain DOM, no libraries.
(function () {
  const ICON = { ok: '✓', warn: '!', bad: '✕' };
  const WORD = { ok: 'good', warn: 'watch', bad: 'problem' };
  const VERDICT = { ok: 'All good', warn: 'Needs a look', bad: 'Problem found' };

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  // A horizontal meter. The fill grows into place with a CSS animation.
  function meter(percent, level, name) {
    const pct = Math.max(0, Math.min(100, Math.round(percent)));
    const m = el('div', 'h-meter ' + level);
    m.setAttribute('role', 'meter');
    m.setAttribute('aria-label', name);
    m.setAttribute('aria-valuemin', '0');
    m.setAttribute('aria-valuemax', '100');
    m.setAttribute('aria-valuenow', String(pct));
    const fill = el('div', 'h-fill');
    fill.style.width = Math.max(pct, 2) + '%';
    m.appendChild(fill);
    return m;
  }

  // Status never rides on colour alone: a symbol and a word go with it.
  function badge(level) {
    const b = el('span', 'h-badge');
    b.append(el('span', 'h-icon ' + level, ICON[level]), document.createTextNode(' ' + WORD[level]));
    return b;
  }

  // rows: [{ name, percent, level, caption }]
  function tile(label, value, level, rows, sub, tip, wide) {
    const t = el('div', 'h-tile ' + level + (wide ? ' wide' : ''));
    t.title = tip;
    const head = el('div', 'h-head');
    head.appendChild(el('span', 'h-label', label));
    if (level !== 'ok') head.appendChild(badge(level));
    t.append(head, el('div', 'h-value', value));
    const box = el('div', 'h-rows');
    for (const r of rows) {
      const one = el('div', 'h-row');
      if (r.caption) one.appendChild(el('div', 'h-cap', r.caption));
      one.appendChild(meter(r.percent, r.level, `${label} ${r.name}`));
      box.appendChild(one);
    }
    t.appendChild(box);
    if (sub) t.appendChild(el('div', 'h-sub', sub));
    return t;
  }

  function chip(level, text, tip) {
    const c = el('div', 'h-chip');
    if (tip) c.title = tip;
    if (level) c.appendChild(el('span', 'h-icon ' + level, ICON[level]));
    c.appendChild(el('span', null, text));
    return c;
  }

  function createHealthCard(d) {
    const card = el('div', 'msg health');
    const top = el('div', 'h-top');
    top.appendChild(el('span', 'h-hello', `${d.greeting}, Mark`));
    const v = el('span', 'h-verdict ' + d.verdict);
    v.append(el('span', 'h-icon ' + d.verdict, ICON[d.verdict]), document.createTextNode(' ' + VERDICT[d.verdict]));
    top.appendChild(v);
    card.appendChild(top);

    const hero = el('div', 'h-hero');
    hero.append(el('div', 'h-time', d.clock), el('div', 'h-date', d.date));
    card.appendChild(hero);

    const grid = el('div', 'h-grid');
    const t = d.tiles;
    if (t.battery) {
      const b = t.battery;
      const rows = [{ name: 'charge', percent: b.percent, level: b.level, caption: 'Charge' }];
      if (b.health !== null) rows.push({ name: 'health', percent: b.health, level: b.healthLevel, caption: 'Health' });
      const level = b.level !== 'ok' ? b.level : b.healthLevel;
      const sub = `${b.charging ? 'charging' : b.status}${b.health !== null ? ` · health ${b.health}%` : ''}${b.cycles ? ` · ${b.cycles} cycles` : ''}`;
      grid.appendChild(tile('Battery', b.percent + '%', level, rows, sub, `Battery ${b.percent}%, ${b.status}. Health is capacity compared with new.`, true));
    }
    grid.appendChild(tile('CPU', t.cpu.percent + '%', t.cpu.level, [{ name: 'busy', percent: t.cpu.percent, level: t.cpu.level }],
      `${t.cpu.cores} cores · load ${t.cpu.load}`, 'How busy the processor was over the last moment.'));
    grid.appendChild(tile('Memory', t.memory.percent + '%', t.memory.level, [{ name: 'used', percent: t.memory.percent, level: t.memory.level }],
      'in use', 'Share of memory in use.'));
    if (t.disk) {
      grid.appendChild(tile('Disk', t.disk.percent + '%', t.disk.level, [{ name: 'full', percent: t.disk.percent, level: t.disk.level }],
        `${t.disk.freeGb} GB free`, 'How full the disk with your home folder is.'));
    }
    if (t.temp) {
      grid.appendChild(tile('Temperature', t.temp.celsius + '°C', t.temp.level, [{ name: 'of 100 degrees', percent: t.temp.celsius, level: t.temp.level }],
        'hottest sensor', 'Hottest sensor, on a 0 to 100 degree scale.'));
    }
    // An odd tile left over at the end takes the full row instead of leaving a gap.
    const small = [...grid.children].filter((c) => !c.classList.contains('wide'));
    if (small.length % 2) small[small.length - 1].classList.add('wide');
    card.appendChild(grid);

    const chips = el('div', 'h-chips');
    chips.appendChild(chip(t.internet.level, t.internet.online ? `Online${t.internet.pingMs ? ` · ${t.internet.pingMs} ms` : ''}` : 'Offline', 'Internet connection'));
    chips.appendChild(chip(null, `Up ${d.uptimeHours} h`, 'Time since the computer started'));
    card.appendChild(chips);

    for (const w of d.warnings) {
      const line = el('div', 'h-warn');
      line.append(el('span', 'h-icon warn', ICON.warn), document.createTextNode(' ' + w.charAt(0).toUpperCase() + w.slice(1) + '.'));
      card.appendChild(line);
    }
    return card;
  }

  window.createHealthCard = createHealthCard;
}());
