/* budget-charts.js — 家計簿アプリのグラフ部品（ライブラリを使わず SVG で描く）。
   方針（dataviz の決まりごと）：
   - 線は2px、棒は太さ24px以下で先端だけ4px丸め、積み上げの区切りは背景色の2pxのすき間
   - 目盛り線は細く控えめに。y軸は1本だけ
   - 色は系列（もの）に固定で付ける。文字は文字色で書き、系列の色では書かない
   - 2系列以上なら凡例を必ず出す。ホバーでツールチップ（値が先、名前が後）
   - ラベルなど外から来た文字列は textContent で入れる（innerHTML に混ぜない） */
(function (root) {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';

  function css(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
  function el(tag, attrs, parent) {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v);
    if (parent) parent.appendChild(e);
    return e;
  }
  function text(parent, x, y, str, attrs) {
    const t = el('text', { x, y, fill: css('--text2'), 'font-size': 11, ...attrs }, parent);
    t.textContent = str;
    return t;
  }

  /* 金額の書き方：軸は「万」単位にまとめ、ツールチップや値ラベルは円で全部書く */
  /* 割合はいつも小数第1位まで書く（例：21.0%） */
  function pctStr(p) { return (Math.round(p * 10) / 10).toFixed(1) + '%'; }
  function yen(n) { return (n < 0 ? '-' : '') + '¥' + Math.abs(Math.round(n)).toLocaleString('ja-JP'); }
  function axisYen(v, step) {
    if (Math.abs(step) >= 10000) {
      const man = v / 10000;
      return (Number.isInteger(man) ? man : man.toFixed(1)) + '万';
    }
    return Math.round(v).toLocaleString('ja-JP');
  }
  function niceScale(min, max, count = 4) {
    if (max === min) max = min + 1;
    const raw = (max - min) / count;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const norm = raw / mag;
    const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
    const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
    const ticks = [];
    for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Number.isInteger(step) ? Math.round(v) : Number(v.toFixed(6)));
    return { lo, hi, step, ticks };
  }
  function monthTick(m, i, all) {
    // m = 'YYMM'。1月（と先頭）は年も書く
    const mo = Number(m.slice(2));
    return (mo === 1 || i === 0) ? `${m.slice(0, 2)}年${mo}月` : `${mo}月`;
  }
  function tickEvery(n, width) { const fit = Math.max(1, Math.floor(width / 46)); return Math.max(1, Math.ceil(n / fit)); }

  /* ── ツールチップ（画面に1つだけ） ── */
  let tip = null;
  function tooltip() {
    if (tip) return tip;
    tip = document.createElement('div');
    tip.className = 'chart-tip';
    document.body.appendChild(tip);
    return tip;
  }
  /* rows: [{ value, label, color, line(true=線のキー) , strong }] */
  function showTip(evt, title, rows) {
    const t = tooltip();
    t.replaceChildren();
    if (title) { const h = document.createElement('div'); h.className = 'chart-tip-title'; h.textContent = title; t.appendChild(h); }
    for (const r of rows) {
      const row = document.createElement('div'); row.className = 'chart-tip-row';
      const key = document.createElement('span'); key.className = r.line ? 'chart-key-line' : 'chart-key-box';
      if (r.color) key.style.background = r.color; else key.style.visibility = 'hidden';
      const v = document.createElement('b'); v.textContent = r.value;
      const l = document.createElement('span'); l.className = 'chart-tip-label'; l.textContent = r.label;
      row.append(key, v, l); t.appendChild(row);
    }
    t.style.display = 'block';
    const pad = 14, w = t.offsetWidth, h = t.offsetHeight;
    let x = evt.clientX + pad, y = evt.clientY + pad;
    if (x + w > innerWidth - 8) x = evt.clientX - w - pad;
    if (y + h > innerHeight - 8) y = evt.clientY - h - pad;
    t.style.left = x + 'px'; t.style.top = y + 'px';
  }
  function hideTip() { if (tip) tip.style.display = 'none'; }
  // スマホではタップで出たツールチップが残るので、スクロールしたら消す
  window.addEventListener('scroll', hideTip, { passive: true });

  /* 凡例：棒なら四角、線なら短い線 */
  function legend(container, items, kind) {
    const box = document.createElement('div'); box.className = 'chart-legend';
    for (const it of items) {
      const s = document.createElement('span'); s.className = 'chart-legend-item';
      const k = document.createElement('i'); k.className = (it.kind || kind) === 'line' ? 'chart-key-line' : 'chart-key-box'; k.style.background = it.color;
      const l = document.createElement('span'); l.textContent = it.name;
      s.append(k, l); box.appendChild(s);
    }
    container.appendChild(box);
  }

  function frame(container, height, margin) {
    container.replaceChildren();
    const width = Math.max(280, container.clientWidth || 600);
    const svg = el('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img' }, container);
    const plot = { x: margin.l, y: margin.t, w: width - margin.l - margin.r, h: height - margin.t - margin.b };
    return { svg, width, height, plot };
  }
  function yAxis(svg, plot, scale, fmt) {
    const g = el('g', {}, svg);
    for (const v of scale.ticks) {
      const y = plot.y + plot.h - (v - scale.lo) / (scale.hi - scale.lo) * plot.h;
      el('line', { x1: plot.x, x2: plot.x + plot.w, y1: y, y2: y, stroke: v === 0 ? css('--axis') : css('--grid'), 'stroke-width': 1, 'shape-rendering': 'crispEdges' }, g);
      text(g, plot.x - 6, y + 4, fmt ? fmt(v) : axisYen(v, scale.step), { 'text-anchor': 'end', class: 'chart-num' });
    }
    return v => plot.y + plot.h - (v - scale.lo) / (scale.hi - scale.lo) * plot.h;
  }
  function xAxis(svg, plot, months, xOf, labelOf) {
    const every = tickEvery(months.length, plot.w);
    months.forEach((m, i) => {
      if (i % every !== 0 && i !== months.length - 1) return;
      text(svg, xOf(i), plot.y + plot.h + 16, labelOf ? labelOf(i) : monthTick(m, i, months), { 'text-anchor': 'middle' });
    });
  }
  /* 上の角だけ丸めた棒（下は基準線で四角） */
  function barPath(x, y, w, h, r, roundTop) {
    if (h <= 0) return '';
    r = Math.min(r, w / 2, h);
    if (!roundTop || r <= 0) return `M${x},${y}h${w}v${h}h${-w}z`;
    return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}z`;
  }

  /* ── 折れ線（月ごと、複数系列） ──
     opts: { months, series:[{name, values, color}], extraRows(i) → ツールチップに足す行, focus(index) } */
  function lineChart(container, opts) {
    const { months, series } = opts;
    container.replaceChildren();
    const chartBox = document.createElement('div'); container.appendChild(chartBox);
    const { svg, plot } = frame(chartBox, opts.height || 240, { l: 52, r: 64, t: 12, b: 26 });
    const all = series.flatMap(s => s.values);
    const scale = niceScale(Math.min(0, ...all), Math.max(...all, 1));
    // opts.fmt：値の書き方（既定は円）。opts.axisFmt：縦軸の目盛りの書き方
    const fmtV = opts.fmt || yen;
    const yOf = yAxis(svg, plot, scale, opts.axisFmt);
    const step = months.length > 1 ? plot.w / (months.length - 1) : 0;
    const xOf = i => plot.x + (months.length > 1 ? i * step : plot.w / 2);
    xAxis(svg, plot, months, xOf);
    if (opts.focus != null && opts.focus >= 0) {
      el('line', { x1: xOf(opts.focus), x2: xOf(opts.focus), y1: plot.y, y2: plot.y + plot.h, stroke: css('--axis'), 'stroke-width': 1 }, svg);
    }
    for (const s of series) {
      const d = s.values.map((v, i) => `${i ? 'L' : 'M'}${xOf(i)},${yOf(v)}`).join('');
      el('path', { d, fill: 'none', stroke: s.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, svg);
    }
    // 終点の点と名前（近すぎて重なるときは名前を出さず、凡例とツールチップに任せる）
    const ends = series.map(s => ({ s, y: yOf(s.values[s.values.length - 1]) }));
    const tooClose = ends.some((a, i) => ends.some((b, j) => i < j && Math.abs(a.y - b.y) < 14));
    for (const { s, y } of ends) {
      el('circle', { cx: xOf(months.length - 1), cy: y, r: 4, fill: s.color, stroke: css('--surface'), 'stroke-width': 2 }, svg);
      if (!tooClose) text(svg, xOf(months.length - 1) + 8, y + 4, s.name, { fill: css('--text') });
    }
    // 十字線とツールチップ（月にスナップ）
    const cross = el('line', { y1: plot.y, y2: plot.y + plot.h, stroke: css('--text3'), 'stroke-width': 1, visibility: 'hidden' }, svg);
    const dots = series.map(s => el('circle', { r: 4, fill: s.color, stroke: css('--surface'), 'stroke-width': 2, visibility: 'hidden' }, svg));
    const hit = el('rect', { x: plot.x - step / 2, y: plot.y, width: plot.w + step, height: plot.h, fill: 'transparent' }, svg);
    const at = evt => {
      const r = svg.getBoundingClientRect();
      const i = Math.max(0, Math.min(months.length - 1, Math.round((evt.clientX - r.left - plot.x) / (step || 1))));
      return i;
    };
    hit.addEventListener('pointermove', evt => {
      const i = at(evt);
      cross.setAttribute('x1', xOf(i)); cross.setAttribute('x2', xOf(i)); cross.setAttribute('visibility', 'visible');
      series.forEach((s, k) => { dots[k].setAttribute('cx', xOf(i)); dots[k].setAttribute('cy', yOf(s.values[i])); dots[k].setAttribute('visibility', 'visible'); });
      const rows = series.map(s => ({ value: fmtV(s.values[i]), label: s.name, color: s.color, line: true }));
      showTip(evt, monthTick(months[i], 0, months), rows.concat(opts.extraRows ? opts.extraRows(i) : []));
    });
    hit.addEventListener('pointerleave', () => { cross.setAttribute('visibility', 'hidden'); dots.forEach(d => d.setAttribute('visibility', 'hidden')); hideTip(); });
    if (opts.onClick) hit.addEventListener('click', evt => opts.onClick(at(evt)));
    hit.style.cursor = opts.onClick ? 'pointer' : 'default';
    if (series.length > 1) legend(container, series, 'line');
  }

  /* ── 積み上げ縦棒（月ごとの内訳） ──
     opts: { months, groups:[{name, color, values}], focus, onClick(i) } */
  function stackedColumns(container, opts) {
    // opts.percent: 各月の支出合計を100%として、項目の割合で積む
    const { months, groups } = opts;
    const pct = !!opts.percent;
    container.replaceChildren();
    const chartBox = document.createElement('div'); container.appendChild(chartBox);
    // 左右の余白は上の収入・支出のグラフとそろえる（月の位置が縦に並ぶように）
    const { svg, plot } = frame(chartBox, opts.height || 280, { l: 56, r: 56, t: 12, b: 26 });
    const totals = months.map((_, i) => groups.reduce((s, g) => s + Math.max(0, g.values[i]), 0));
    const scale = pct ? { lo: 0, hi: 100, step: 25, ticks: [0, 25, 50, 75, 100] } : niceScale(0, Math.max(...totals, 1));
    const yOf = yAxis(svg, plot, scale, pct ? v => pctStr(v) : null);
    const band = plot.w / months.length;
    const bw = Math.min(24, band * 0.62);
    const xOf = i => plot.x + band * i + band / 2;
    // opts.labels：月の代わりに出す見出し（給与と賞与が同じ月にあるときなど）。opts.titles：ツールチップの見出し
    const labelOf = opts.labels ? i => opts.labels[i] : null;
    const titleOf = (m, i) => opts.titles ? opts.titles[i] : monthTick(m, 0, months);
    xAxis(svg, plot, months, xOf, labelOf);
    if (opts.focus != null && opts.focus >= 0) {
      const bg = el('rect', { x: plot.x + band * opts.focus, y: plot.y, width: band, height: plot.h, fill: css('--soft') });
      svg.insertBefore(bg, svg.firstChild);
    }
    const share = (v, i) => totals[i] > 0 ? v / totals[i] * 100 : 0;
    const pctText = pctStr;
    const totalRow = i => ({ value: yen(totals[i]), label: opts.totalLabel || 'この月の支出合計' });
    const GAP = 2;
    months.forEach((m, i) => {
      let acc = 0;
      const segs = groups.map(g => ({ g, v: Math.max(0, g.values[i]) })).filter(x => x.v > 0);
      segs.forEach((x, k) => {
        const h0 = pct ? share(x.v, i) : x.v;
        const y0 = yOf(acc), y1 = yOf(acc + h0);
        acc += h0;
        const top = k === segs.length - 1;
        const h = Math.max(0, (y0 - y1) - (k > 0 ? GAP : 0));
        const p = el('path', { d: barPath(xOf(i) - bw / 2, y1, bw, h, 4, top), fill: x.g.color, class: 'chart-mark' }, svg);
        p.addEventListener('pointermove', evt => showTip(evt, titleOf(m, i), pct ? [
          { value: pctText(share(x.v, i)), label: x.g.name + '（' + yen(x.v) + '）', color: x.g.color },
          totalRow(i),
        ] : [
          { value: yen(x.v), label: x.g.name, color: x.g.color },
          totalRow(i),
          ...(opts.extraRows ? opts.extraRows(i) : []),
        ]));
        p.addEventListener('pointerleave', hideTip);
        if (opts.onClick) { p.style.cursor = 'pointer'; p.addEventListener('click', () => opts.onClick(i)); }
      });
      // 棒のない部分もクリックできるように（月の帯全体）
      if (opts.onClick) {
        const hitR = el('rect', { x: plot.x + band * i, y: plot.y, width: band, height: plot.h, fill: 'transparent' }, svg);
        svg.insertBefore(hitR, svg.children[1] || null);
        hitR.style.cursor = 'pointer';
        hitR.addEventListener('click', () => opts.onClick(i));
        hitR.addEventListener('pointermove', evt => showTip(evt, titleOf(m, i), [totalRow(i), ...(opts.extraRows ? opts.extraRows(i) : [])]));
        hitR.addEventListener('pointerleave', hideTip);
      }
    });
    // opts.marks(i)：棒の上に出す印（{ text, color }。金額が合わないときの「!」など）
    if (opts.marks) months.forEach((m, i) => {
      const mk = opts.marks(i);
      if (!mk) return;
      const y = (pct ? yOf(100) : yOf(totals[i])) - 8;
      el('circle', { cx: xOf(i), cy: y - 4, r: 8, fill: mk.color }, svg);
      text(svg, xOf(i), y, mk.text, { 'text-anchor': 'middle', fill: css('--surface'), 'font-weight': 700 });
    });
    // 割合のときは、凡例に注目する月の割合を添える
    const f = opts.focus;
    legend(container, pct && f != null && f >= 0 && totals[f] > 0
      ? groups.map(g => ({ ...g, name: g.name + ' ' + pctText(share(Math.max(0, g.values[f]), f)) })) : groups, 'box');
  }

  /* ── 横棒（多い順） ──
     opts: { items:[{key, label, group, value, avg, color}], selected(key), onClick(item) }
     ラベルは「大項目（小さく）＋中項目」。行全体（ラベルも棒も）がクリックの対象 */
  function hBars(container, opts) {
    const items = opts.items;
    container.replaceChildren();
    const rowH = 28;
    const need = it => (it.group ? it.group.length * 10 + 8 : 0) + it.label.length * 12 + 12;
    // ラベル幅は画面の4割まで（スマホで棒が細くなりすぎないように）
    const cw = container.clientWidth || 600;
    const labelW = Math.min(210, Math.round(cw * 0.42), Math.max(80, ...items.map(need)));
    const { svg, plot } = frame(container, Math.max(60, items.length * rowH + 16), { l: labelW, r: 84, t: 6, b: 10 });
    const max = Math.max(1, ...items.map(it => Math.max(it.value, it.avg || 0)));
    const xOf = v => plot.x + Math.max(0, v) / max * plot.w;
    el('line', { x1: plot.x, x2: plot.x, y1: plot.y, y2: plot.y + items.length * rowH, stroke: css('--axis'), 'stroke-width': 1 }, svg);
    items.forEach((it, i) => {
      const cy = plot.y + i * rowH + rowH / 2;
      const sel = opts.selected === it.key;
      if (sel) el('rect', { x: 0, y: cy - rowH / 2, width: plot.x + plot.w + 84, height: rowH, rx: 6, fill: css('--soft') }, svg);
      const t = el('text', { x: plot.x - 8, y: cy + 4, 'text-anchor': 'end', fill: css('--text'), 'font-size': 12, 'font-weight': sel ? 700 : 400 }, svg);
      if (it.group) {
        const g = el('tspan', { fill: css('--text3'), 'font-size': 10 }, t); g.textContent = it.group + ' ';
      }
      const m = el('tspan', {}, t); m.textContent = it.label;
      const w = xOf(it.value) - plot.x;
      if (w > 0) {
        el('path', { d: `M${plot.x},${cy - 8}h${Math.max(0, w - 4)}q4,0 4,4v8q0,4 -4,4h${-Math.max(0, w - 4)}z`, fill: it.color || opts.color, opacity: opts.selected && !sel ? 0.5 : 1 }, svg);
      }
      if (it.avg != null && it.avg > 0) {
        el('line', { x1: xOf(it.avg), x2: xOf(it.avg), y1: cy - 11, y2: cy + 11, stroke: css('--text'), 'stroke-width': 2 }, svg);
      }
      text(svg, xOf(Math.max(it.value, it.avg || 0)) + 8, cy + 4, yen(it.value), { fill: css('--text'), class: 'chart-num' });
      // 当たり判定は行全体。描いたものの上に重ねて、どこを押しても同じ動きにする
      const hitR = el('rect', { x: 0, y: cy - rowH / 2, width: plot.x + plot.w + 84, height: rowH, fill: 'transparent' }, svg);
      const fullName = (it.group ? it.group + '／' : '') + it.label;
      hitR.addEventListener('pointermove', evt => showTip(evt, fullName, [
        { value: yen(it.value), label: opts.valueLabel || 'この月', color: it.color || opts.color },
        ...(it.avg != null ? [{ value: yen(it.avg), label: '期間の月平均', color: css('--text'), line: true }] : []),
      ]));
      hitR.addEventListener('pointerleave', hideTip);
      if (opts.onClick) { hitR.style.cursor = 'pointer'; hitR.addEventListener('click', () => opts.onClick(it)); }
    });
  }

  /* ── 収入・支出（折れ線）と収支（縦棒）を、月をそろえて上下に並べる ──
     上下で y の目盛りは別（同じ円だが、収支は幅が小さいので別にした方が読める）。月の位置は共通。
     opts: { months, income, expense, net, colors:{income, expense, pos, neg}, focus, onClick(i), extraRows(i) } */
  function flowChart(container, opts) {
    const { months } = opts;
    const C = opts.colors;
    container.replaceChildren();
    const chartBox = document.createElement('div'); container.appendChild(chartBox);
    const H1 = 220, H2 = 150, GAP = 40;
    const { svg, plot } = frame(chartBox, H1 + GAP + H2, { l: 56, r: 56, t: 12, b: 26 });
    const top = { x: plot.x, y: plot.y, w: plot.w, h: H1 - 12 - 8 };
    const bot = { x: plot.x, y: plot.y + top.h + GAP, w: plot.w, h: plot.h - top.h - GAP };
    const band = plot.w / months.length;
    const xOf = i => plot.x + band * i + band / 2;
    if (opts.focus != null && opts.focus >= 0) {
      el('rect', { x: plot.x + band * opts.focus, y: plot.y, width: band, height: plot.h, fill: css('--soft') }, svg);
    }
    // 上：収入と支出
    const s1 = niceScale(0, Math.max(...opts.income, ...opts.expense, 1));
    const y1 = yAxis(svg, top, s1);
    const series = [{ name: '収入', values: opts.income, color: C.income }, { name: '支出', values: opts.expense, color: C.expense }];
    for (const s of series) {
      el('path', { d: s.values.map((v, i) => `${i ? 'L' : 'M'}${xOf(i)},${y1(v)}`).join(''), fill: 'none', stroke: s.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, svg);
    }
    const ends = series.map(s => ({ s, y: y1(s.values[s.values.length - 1]) }));
    const tooClose = Math.abs(ends[0].y - ends[1].y) < 14;
    for (const { s, y } of ends) {
      el('circle', { cx: xOf(months.length - 1), cy: y, r: 4, fill: s.color, stroke: css('--surface'), 'stroke-width': 2 }, svg);
      if (!tooClose) text(svg, xOf(months.length - 1) + 8, y + 4, s.name, { fill: css('--text') });
    }
    // 下：収支（プラスは上、マイナスは下）
    text(svg, bot.x, bot.y - 10, '収支（収入 − 支出）', { fill: css('--text2') });
    const s2 = niceScale(Math.min(0, ...opts.net), Math.max(0, ...opts.net, 1), 3);
    const y2 = yAxis(svg, bot, s2);
    const bw = Math.min(24, band * 0.62);
    opts.net.forEach((v, i) => {
      if (!v) return;
      const y = y2(v), y0 = y2(0);
      const d = v > 0 ? barPath(xOf(i) - bw / 2, y, bw, y0 - y, 4, true)
        : (() => { const h = y - y0, x = xOf(i) - bw / 2, r = Math.min(4, bw / 2, h); return `M${x},${y0}H${x + bw}V${y - r}Q${x + bw},${y} ${x + bw - r},${y}H${x + r}Q${x},${y} ${x},${y - r}z`; })();
      el('path', { d, fill: v > 0 ? C.pos : C.neg }, svg);
    });
    xAxis(svg, plot, months, xOf);
    // 十字線とツールチップ（月の帯ごと。上下どちらの段でも同じ）
    const cross = el('line', { y1: plot.y, y2: plot.y + plot.h, stroke: css('--text3'), 'stroke-width': 1, visibility: 'hidden' }, svg);
    const dots = series.map(s => el('circle', { r: 4, fill: s.color, stroke: css('--surface'), 'stroke-width': 2, visibility: 'hidden' }, svg));
    const hit = el('rect', { x: plot.x, y: plot.y, width: plot.w, height: plot.h, fill: 'transparent' }, svg);
    const at = evt => {
      const r = svg.getBoundingClientRect();
      return Math.max(0, Math.min(months.length - 1, Math.floor((evt.clientX - r.left - plot.x) / band)));
    };
    const sign = n => (n > 0 ? '+' : n < 0 ? '−' : '±') + '¥' + Math.abs(Math.round(n)).toLocaleString('ja-JP');
    hit.addEventListener('pointermove', evt => {
      const i = at(evt);
      cross.setAttribute('x1', xOf(i)); cross.setAttribute('x2', xOf(i)); cross.setAttribute('visibility', 'visible');
      series.forEach((s, k) => { dots[k].setAttribute('cx', xOf(i)); dots[k].setAttribute('cy', y1(s.values[i])); dots[k].setAttribute('visibility', 'visible'); });
      const n = opts.net[i];
      showTip(evt, monthTick(months[i], 0, months), [
        ...series.map(s => ({ value: yen(s.values[i]), label: s.name, color: s.color, line: true })),
        { value: sign(n), label: '収支', color: n >= 0 ? C.pos : C.neg },
        ...(opts.extraRows ? opts.extraRows(i) : []),
      ]);
    });
    hit.addEventListener('pointerleave', () => { cross.setAttribute('visibility', 'hidden'); dots.forEach(d => d.setAttribute('visibility', 'hidden')); hideTip(); });
    if (opts.onClick) { hit.style.cursor = 'pointer'; hit.addEventListener('click', evt => opts.onClick(at(evt))); }
    legend(container, [
      { name: '収入', color: C.income, kind: 'line' }, { name: '支出', color: C.expense, kind: 'line' },
      { name: '収支（黒字）', color: C.pos }, { name: '収支（赤字）', color: C.neg },
    ], 'mixed');
  }

  /* ── 1系列の縦棒（あるカテゴリの推移）。注目月だけ色を付け、ほかは控えめの灰色 ──
     opts: { months, values, color, focus, avg, onClick(i) } */
  function columns(container, opts) {
    // 1つの中項目の月ごとの額。左右の余白と注目する月の帯は、ほかの推移のグラフとそろえる
    const { months, values } = opts;
    container.replaceChildren();
    const { svg, plot } = frame(container, opts.height || 280, { l: 56, r: 56, t: 12, b: 26 });
    const scale = niceScale(Math.min(0, ...values), Math.max(...values, opts.avg || 0, 1));
    const yOf = yAxis(svg, plot, scale);
    const band = plot.w / months.length;
    const bw = Math.min(24, band * 0.62);
    const xOf = i => plot.x + band * i + band / 2;
    xAxis(svg, plot, months, xOf);
    if (opts.focus != null && opts.focus >= 0) {
      const bg = el('rect', { x: plot.x + band * opts.focus, y: plot.y, width: band, height: plot.h, fill: css('--soft') });
      svg.insertBefore(bg, svg.firstChild);
    }
    values.forEach((v, i) => {
      const y = yOf(Math.max(0, v)), y0 = yOf(0);
      el('path', { d: barPath(xOf(i) - bw / 2, Math.min(y, y0), bw, Math.abs(y0 - y), 4, v >= 0), fill: opts.color, class: 'chart-mark' }, svg);
    });
    if (opts.avg != null) {
      const y = yOf(opts.avg);
      el('line', { x1: plot.x, x2: plot.x + plot.w, y1: y, y2: y, stroke: css('--text'), 'stroke-width': 1, 'stroke-dasharray': '4 3' }, svg);
      text(svg, plot.x + plot.w + 6, y - 2, '平均', { fill: css('--text2') });
      text(svg, plot.x + plot.w + 6, y + 11, axisYen(opts.avg, scale.step), { fill: css('--text2'), class: 'chart-num' });
    }
    // 当たり判定は月の帯全体（棒の上に重ねる）
    values.forEach((v, i) => {
      const hitR = el('rect', { x: plot.x + band * i, y: plot.y, width: band, height: plot.h, fill: 'transparent' }, svg);
      hitR.addEventListener('pointermove', evt => showTip(evt, monthTick(months[i], 0, months), [
        { value: yen(v), label: opts.name || '', color: opts.color },
        ...(opts.extraRows ? opts.extraRows(i) : []),
        ...(opts.avg != null ? [{ value: yen(opts.avg), label: '期間の月平均', color: css('--text'), line: true }] : []),
      ]));
      hitR.addEventListener('pointerleave', hideTip);
      if (opts.onClick) { hitR.style.cursor = 'pointer'; hitR.addEventListener('click', () => opts.onClick(i)); }
    });
  }

  /* ── 棒（左の縦軸）と折れ線（右の縦軸）を1つにまとめたグラフ ──
     opts: { months, bars:{name, color, values, fmt, axisFmt}, line:{name, color, values, fmt, axisFmt}, marks(i), extraRows(i), onClick(i) }
     棒と線の値は別の目盛り。どちらの軸がどちらかは、軸の見出しと凡例の色で示す */
  function comboChart(container, opts) {
    const { months, bars, line } = opts;
    container.replaceChildren();
    const chartBox = document.createElement('div'); container.appendChild(chartBox);
    const { svg, plot } = frame(chartBox, opts.height || 260, { l: 56, r: 56, t: 22, b: 26 });
    const bVals = bars.values.map(v => v == null ? 0 : v), lVals = line.values;
    const sb = niceScale(0, Math.max(...bVals, 1)), sl = niceScale(0, Math.max(...lVals.filter(v => v != null), 1));
    // 2つの目盛りの本数をそろえて、横の目盛り線を共有する
    const n = Math.max(sb.ticks.length, sl.ticks.length) - 1;
    sb.hi = sb.lo + sb.step * n; sl.hi = sl.lo + sl.step * n;
    sb.ticks = Array.from({ length: n + 1 }, (_, k) => sb.lo + sb.step * k);
    sl.ticks = Array.from({ length: n + 1 }, (_, k) => Number((sl.lo + sl.step * k).toFixed(6)));
    const yB = yAxis(svg, plot, sb, bars.axisFmt);
    const yL = v => plot.y + plot.h - (v - sl.lo) / (sl.hi - sl.lo) * plot.h;
    for (const v of sl.ticks) text(svg, plot.x + plot.w + 6, yL(v) + 4, line.axisFmt ? line.axisFmt(v) : String(v), { class: 'chart-num', fill: line.color });
    text(svg, plot.x - 6, plot.y - 10, bars.name, { 'text-anchor': 'end', fill: css('--text2') });
    text(svg, plot.x + plot.w + 6, plot.y - 10, line.name, { fill: css('--text2') });
    const band = plot.w / months.length;
    const bw = Math.min(24, band * 0.62);
    const xOf = i => plot.x + band * i + band / 2;
    xAxis(svg, plot, months, xOf);
    bVals.forEach((v, i) => {
      if (!v) return;
      const y = yB(v), y0 = yB(0);
      el('path', { d: barPath(xOf(i) - bw / 2, y, bw, y0 - y, 4, true), fill: bars.color, class: 'chart-mark' }, svg);
    });
    // 線：値のない月で途切れさせる。点も打つ（1つだけの月も見えるように）
    let d = '', pen = false;
    lVals.forEach((v, i) => { if (v == null) { pen = false; return; } d += `${pen ? 'L' : 'M'}${xOf(i)},${yL(v)}`; pen = true; });
    el('path', { d, fill: 'none', stroke: css('--surface'), 'stroke-width': 5, 'stroke-linejoin': 'round' }, svg);
    el('path', { d, fill: 'none', stroke: line.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, svg);
    lVals.forEach((v, i) => { if (v != null) el('circle', { cx: xOf(i), cy: yL(v), r: 3, fill: line.color, stroke: css('--surface'), 'stroke-width': 1.5 }, svg); });
    if (opts.marks) bVals.forEach((v, i) => {
      const mk = opts.marks(i);
      if (!mk) return;
      const y = Math.min(yB(v), lVals[i] != null ? yL(lVals[i]) : Infinity) - 14;
      el('circle', { cx: xOf(i), cy: y - 4, r: 8, fill: mk.color }, svg);
      text(svg, xOf(i), y, mk.text, { 'text-anchor': 'middle', fill: css('--surface'), 'font-weight': 700 });
    });
    months.forEach((m, i) => {
      const hitR = el('rect', { x: plot.x + band * i, y: plot.y, width: band, height: plot.h, fill: 'transparent' }, svg);
      hitR.addEventListener('pointermove', evt => showTip(evt, monthTick(m, 0, months), [
        ...(bars.values[i] != null ? [{ value: (bars.fmt || yen)(bars.values[i]), label: bars.name, color: bars.color }] : []),
        ...(lVals[i] != null ? [{ value: line.fmt ? line.fmt(lVals[i]) : String(lVals[i]), label: line.name, color: line.color, line: true }] : []),
        ...(opts.extraRows ? opts.extraRows(i) : []),
      ]));
      hitR.addEventListener('pointerleave', hideTip);
      if (opts.onClick) { hitR.style.cursor = 'pointer'; hitR.addEventListener('click', () => opts.onClick(i)); }
    });
    legend(container, [{ name: bars.name + '（左の目盛り）', color: bars.color, kind: 'box' }, { name: line.name + '（右の目盛り）', color: line.color, kind: 'line' }], 'box');
  }

  /* ── ドーナツ（1か月の内訳） ──
     opts: { items:[{name, value, color}], title, size }
     右（狭い画面では下）に、名前・金額・割合の一覧を添える */
  function donut(container, opts) {
    container.replaceChildren();
    const items = opts.items.filter(it => it.value > 0);
    const total = items.reduce((a, it) => a + it.value, 0);
    const wrap = document.createElement('div'); wrap.className = 'donut-wrap'; container.appendChild(wrap);
    const size = opts.size || 200, r = size / 2, r0 = r * 0.6;
    const svg = el('svg', { width: size, height: size, viewBox: `0 0 ${size} ${size}`, role: 'img', class: 'donut' }, wrap);
    const pctText = v => pctStr(total > 0 ? v / total * 100 : 0);
    const pt = (a, rr) => [r + rr * Math.sin(a), r - rr * Math.cos(a)];
    let a0 = 0;
    for (const it of items) {
      const a1 = a0 + it.value / total * Math.PI * 2;
      let d;
      if (items.length === 1) {
        d = `M${r},${r - r}A${r},${r} 0 1 1 ${r - 0.01},${0}ZM${r},${r - r0}A${r0},${r0} 0 1 0 ${r + 0.01},${r - r0}Z`;
      } else {
        const big = a1 - a0 > Math.PI ? 1 : 0;
        const [x1, y1] = pt(a0, r), [x2, y2] = pt(a1, r), [x3, y3] = pt(a1, r0), [x4, y4] = pt(a0, r0);
        d = `M${x1},${y1}A${r},${r} 0 ${big} 1 ${x2},${y2}L${x3},${y3}A${r0},${r0} 0 ${big} 0 ${x4},${y4}Z`;
      }
      // 隣とのすき間は面の色の線で作る
      const p = el('path', { d, fill: it.color, stroke: css('--surface'), 'stroke-width': 2, 'stroke-linejoin': 'round', class: 'chart-mark', 'fill-rule': 'evenodd' }, svg);
      p.addEventListener('pointermove', evt => showTip(evt, opts.title || '', [
        { value: pctText(it.value), label: it.name + '（' + yen(it.value) + '）', color: it.color },
        { value: yen(total), label: 'この月の支出合計' },
      ]));
      p.addEventListener('pointerleave', hideTip);
      a0 = a1;
    }
    const t1 = text(svg, r, r - 4, '支出', { 'text-anchor': 'middle', fill: css('--text2'), 'font-size': 12 });
    const t2 = text(svg, r, r + 16, yen(total), { 'text-anchor': 'middle', fill: css('--text'), 'font-size': 15, 'font-weight': 700, class: 'chart-num' });
    if (!items.length) t2.textContent = '¥0';
    const list = document.createElement('div'); list.className = 'donut-list'; wrap.appendChild(list);
    for (const it of items) {
      const row = document.createElement('div'); row.className = 'donut-row';
      const k = document.createElement('i'); k.className = 'chart-key-box'; k.style.background = it.color;
      const n = document.createElement('span'); n.className = 'donut-name'; n.textContent = it.name;
      const v = document.createElement('span'); v.className = 'donut-val chart-num'; v.textContent = yen(it.value);
      const pc = document.createElement('span'); pc.className = 'donut-pct chart-num'; pc.textContent = pctText(it.value);
      row.append(k, n, v, pc); list.appendChild(row);
    }
  }

  /* ── 小さな推移（KPI の下） ── */
  function sparkline(container, values, focus) {
    container.replaceChildren();
    const w = Math.max(120, container.clientWidth || 160), h = 28;
    const svg = el('svg', { width: w, height: h, viewBox: `0 0 ${w} ${h}`, 'aria-hidden': 'true' }, container);
    if (values.length < 2) return;
    const lo = Math.min(...values), hi = Math.max(...values);
    const yOf = v => h - 4 - (hi === lo ? 0.5 : (v - lo) / (hi - lo)) * (h - 8);
    const xOf = i => 4 + i * (w - 8) / (values.length - 1);
    el('path', { d: values.map((v, i) => `${i ? 'L' : 'M'}${xOf(i)},${yOf(v)}`).join(''), fill: 'none', stroke: css('--deemph'), 'stroke-width': 2, 'stroke-linejoin': 'round' }, svg);
    if (focus != null && focus >= 0) el('circle', { cx: xOf(focus), cy: yOf(values[focus]), r: 4, fill: css('--s1'), stroke: css('--surface'), 'stroke-width': 2 }, svg);
  }

  root.BudgetCharts = { comboChart, lineChart, flowChart, stackedColumns, hBars, columns, donut, sparkline, hideTip, yen, pctStr, monthTick };
})(window);
