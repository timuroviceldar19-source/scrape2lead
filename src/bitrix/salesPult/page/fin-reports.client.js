// Страница «Фин. отчёты»: ОПиУ и бухгалтерский баланс по компаниям с многоуровневой расшифровкой статей.
(function () {
  "use strict";

  const P = typeof PAYLOAD !== "undefined" ? PAYLOAD : {};
  const O = P.opiu || {};
  const REPORTS = Array.isArray(O.reports) && O.reports.length ? O.reports : (O.report ? [O.report] : []);
  const BALANCES = Array.isArray(O.balances) ? O.balances : [];
  const el = document.getElementById("tab-fin-reports");

  const MONTHS_SHORT = ["Янв", "Фев", "Мар", "Апр", "Май", "Июн", "Июл", "Авг", "Сен", "Окт", "Ноя", "Дек"];
  const NB = String.fromCharCode(160);
  const nf0 = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });
  const nf1 = new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const sign = (n) => (n < 0 ? "−" : "");
  const plural = (n, f) => {
    const a = Math.abs(n) % 100, b = a % 10;
    return `${nf0.format(n)} ${a > 10 && a < 20 ? f[2] : b === 1 ? f[0] : b > 1 && b < 5 ? f[1] : f[2]}`;
  };

  function amt(n) {
    const a = Math.abs(n || 0);
    if (a >= 1e9) return `${sign(n)}${nf1.format(a / 1e9)}${NB}млрд`;
    if (a >= 1e6) return `${sign(n)}${nf1.format(a / 1e6)}${NB}млн`;
    if (a >= 1e3) return `${sign(n)}${nf0.format(Math.round(a / 1e3))}${NB}тыс`;
    return `${sign(n)}${nf0.format(Math.round(a))}`;
  }
  const money = (n) => `${amt(n)}${NB}₸`;
  const fullMoney = (n) => `${sign(n)}${nf0.format(Math.round(Math.abs(n || 0)))}${NB}₸`;
  const pct = (n) => `${sign(n)}${nf1.format(Math.abs(n || 0) * 100)}%`;
  const big = (n) => {
    const formatted = amt(n);
    const unit = (formatted.match(/(млн|млрд|тыс)$/) || [""])[0];
    return `${unit ? formatted.slice(0, -unit.length - 1) : formatted}<small> ${unit}${NB}₸</small>`;
  };
  const almaty = (iso) => {
    const ms = Date.parse(iso || "");
    if (Number.isNaN(ms)) return "";
    const d = new Date(ms + 5 * 3600000).toISOString();
    return `${d.slice(8, 10)}.${d.slice(5, 7)} ${d.slice(11, 16)}`;
  };
  const norm = (s) => String(s || "").toLowerCase().replace(/ё/g, "е").trim();

  const companyId = (rep, idx) => rep.id || `c${idx}`;
  const companyName = (rep, idx) => rep.organization || rep.sheetName || `Компания ${idx + 1}`;

  // Состояние интерфейса
  let reportTab = REPORTS.length ? "opiu" : (BALANCES.length ? "balance" : "opiu"); // "opiu" | "balance"
  let selectedCompany = REPORTS.length ? companyId(REPORTS[0], 0) : (BALANCES.length ? companyId(BALANCES[0], 0) : null);
  let viewMode = "years"; // "years" | "YYYY" (помесячно за выбранный год)
  const openSections = new Set(); // ключи раскрытых строк ОПиУ (например "013", "014")
  const openGroups = new Set();   // `${sectionKey}::${groupIndex}` — раскрытые жирные группы 2-го уровня
  const sectionQuery = new Map(); // поиск внутри конкретной расшифровки ОПиУ
  const sectionShowAll = new Set(); // показать все строки расшифровки ОПиУ (> 30)

  // Состояние вкладки «Баланс»
  let balShowEmpty = false;
  const balOpenSections = new Set();
  const balOpenGroups = new Set();
  const balSectionQuery = new Map();
  const balSectionShowAll = new Set();

  const DEFAULT_LIMIT = 30;

  function activeEntry() {
    if (!REPORTS.length) return null;
    const idx = REPORTS.findIndex((r, i) => companyId(r, i) === selectedCompany);
    const safeIdx = idx >= 0 ? idx : 0;
    return { report: REPORTS[safeIdx], idx: safeIdx, name: companyName(REPORTS[safeIdx], safeIdx) };
  }

  function activeBalanceEntry() {
    if (!BALANCES.length) return null;
    const idx = BALANCES.findIndex((r, i) => companyId(r, i) === selectedCompany);
    const safeIdx = idx >= 0 ? idx : 0;
    return { report: BALANCES[safeIdx], idx: safeIdx, name: companyName(BALANCES[safeIdx], safeIdx) };
  }

  function findRow(report, code) {
    return report.rows.find((r) => r.code === code);
  }

  // Честные подписи периодов: собираем фактические месяцы «YYYY-MM» из данных отчёта.
  const MONTHS_GEN_SHORT = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];

  function monthsCaption(months) {
    const list = [...new Set((months || []).filter((m) => typeof m === "string" && /^\d{4}-\d{2}$/.test(m)))].sort();
    if (!list.length) return "";
    const first = list[0];
    const last = list[list.length - 1];
    const fy = first.slice(0, 4);
    const ly = last.slice(0, 4);
    const fm = MONTHS_GEN_SHORT[Number(first.slice(5, 7)) - 1];
    const lm = MONTHS_GEN_SHORT[Number(last.slice(5, 7)) - 1];
    if (!fm || !lm) return "";
    if (first === last) return `${fm} ${fy}`;
    if (fy === ly) return `${fm}–${lm} ${fy}`;
    return `${fm} ${fy} – ${lm} ${ly}`;
  }

  function reportMonths(rep) {
    const own = Array.isArray(rep.months) ? rep.months : [];
    if (own.length) return own;
    const all = [];
    for (const y of rep.years || []) {
      if (Array.isArray(y.months)) all.push(...y.months);
    }
    return all;
  }

  /** Подпись года: фактические месяцы вместо голого «2026 г.», если месяцы известны. */
  function yearLabel(y) {
    return monthsCaption(y && y.months) || (y && y.label) || "";
  }

  function yearSpan(rep) {
    if (!rep.years.length) return rep.periodLabel || "";
    const actual = monthsCaption(reportMonths(rep));
    if (actual) return actual;
    return rep.years.length > 1
      ? `${rep.years[0].year}–${rep.years[rep.years.length - 1].year} (${rep.periodLabel})`
      : rep.periodLabel;
  }

  function setLabels() {
    const dateLabel = document.getElementById("dateLabel");
    const srcLabel = document.getElementById("srcLabel");
    const liveText = document.getElementById("liveText");
    if (liveText && P.generatedAt) liveText.textContent = P.generatedAt;
    if (srcLabel && O.file) srcLabel.textContent = `${O.file.name} · загружен ${almaty(O.file.uploadedAt)}`;
    const foot = document.getElementById("footSource");
    if (foot && O.file) {
      foot.textContent = `Источник: «${O.file.name}» из чата «Финансовый отчет» Битрикс24, загружен ${almaty(O.file.uploadedAt)}`;
    }
    if (!dateLabel) return;
    if (reportTab === "balance" && BALANCES.length) {
      const bEntry = activeBalanceEntry();
      if (!bEntry) return;
      const B = bEntry.report;
      const span = B.dates.length > 1 ? `${B.dates[0].label}–${B.dates[B.dates.length - 1].label}` : B.asOfLabel;
      dateLabel.textContent = `Баланс · ${bEntry.name} · ${span}${B.unitLabel ? ` · ${B.unitLabel}` : ""}`;
      return;
    }
    if (!REPORTS.length) return;
    const entry = activeEntry();
    if (!entry) return;
    const R = entry.report;
    const prefix = R.isConsolidated
      ? entry.name
      : (REPORTS.length > 1 ? `ОПиУ · ${entry.name}` : "ОПиУ");
    dateLabel.textContent = `${prefix} · ${yearSpan(R)}${R.unitLabel ? ` · ${R.unitLabel}` : ""}`;
  }

  /** Возвращает описание видимых числовых колонок для текущего режима. */
  function activeColumns(R) {
    if (viewMode === "years") {
      return R.years.map((y, idx) => ({
        key: `y:${idx}`,
        label: yearLabel(y),
        isTotal: idx === R.years.length - 1,
        readRow: (row) => row.years[idx],
        readItem: (item) => item.years[idx] || 0
      }));
    }
    const yrIdx = R.years.findIndex((y) => y.year === viewMode);
    const safeIdx = yrIdx >= 0 ? yrIdx : R.years.length - 1;
    const yr = R.years[safeIdx];
    const cols = yr.months.map((ym) => {
      const mIdx = Number(ym.slice(5, 7)) - 1;
      return {
        key: `m:${ym}`,
        label: MONTHS_SHORT[mIdx] || ym,
        isTotal: false,
        readRow: (row) => (row.months && ym in row.months ? row.months[ym] : null),
        readItem: (item) => (item.months && item.months[ym] ? item.months[ym] : 0)
      };
    });
    cols.push({
      key: `yt:${safeIdx}`,
      label: yearLabel(yr),
      isTotal: true,
      readRow: (row) => row.years[safeIdx],
      readItem: (item) => item.years[safeIdx] || 0
    });
    return cols;
  }

  function extractKpisForYear(R, yrIdx) {
    const val = (row, idx) => (row && idx >= 0 && row.years[idx] != null ? row.years[idx] : 0);
    const revRow = findRow(R, "010");
    const grossRow = findRow(R, "012");
    const opRow = findRow(R, "020");
    const netRow = findRow(R, "300") || findRow(R, "200") || findRow(R, "500");
    const marginRow = R.rows.find((r) => norm(r.label) === "маржа");
    const markupRow = R.rows.find((r) => norm(r.label) === "наценка");
    const opMarginRow = R.rows.find((r) => norm(r.label).startsWith("рентабельность операционной"));
    const rosRow = R.rows.find((r) => norm(r.label) === "ros");

    const rev = val(revRow, yrIdx);
    const gross = val(grossRow, yrIdx);
    const op = val(opRow, yrIdx);
    const net = val(netRow, yrIdx);

    const marginVal = marginRow && marginRow.years[yrIdx] != null ? marginRow.years[yrIdx] : (rev ? gross / rev : null);
    const markupVal = markupRow && markupRow.years[yrIdx] != null ? markupRow.years[yrIdx] : null;
    const opMarginVal = opMarginRow && opMarginRow.years[yrIdx] != null && opMarginRow.years[yrIdx] !== 0
      ? opMarginRow.years[yrIdx]
      : (rev ? op / rev : null);
    const rosVal = rosRow && rosRow.years[yrIdx] != null ? rosRow.years[yrIdx] : (rev ? net / rev : null);
    const rosFromFile = Boolean(rosRow && rosRow.years[yrIdx] != null);
    const netDupRows = netRow && netRow.code ? R.rows.filter((r) => r.code === netRow.code).length : 0;

    return { revRow, grossRow, opRow, netRow, rev, gross, op, net, marginVal, markupVal, opMarginVal, rosVal, rosFromFile, netDupRows };
  }

  function renderReportSwitcher() {
    if (!BALANCES.length || !REPORTS.length) return "";
    return `<section class="fr-report-tabs" id="fr-report-tabs" aria-label="Вид финансового отчёта">
      <div class="chips" role="group" aria-label="Переключатель ОПиУ и Баланс">
        <button type="button" data-fr-report="opiu" aria-pressed="${reportTab === "opiu" ? "true" : "false"}">ОПиУ (${REPORTS.length})</button>
        <button type="button" data-fr-report="balance" aria-pressed="${reportTab === "balance" ? "true" : "false"}">Баланс (${BALANCES.length})</button>
      </div>
      <span class="fr-companies-hint">${reportTab === "balance" ? "бухгалтерский баланс с расшифровками по компаниям" : "консолидированный и по компаниям"}</span>
    </section>`;
  }

  function renderCompanySwitcher() {
    const list = reportTab === "balance" ? BALANCES : REPORTS;
    if (list.length <= 1) return "";
    const activeCid = reportTab === "balance"
      ? (activeBalanceEntry() ? companyId(activeBalanceEntry().report, activeBalanceEntry().idx) : "")
      : (activeEntry() ? companyId(activeEntry().report, activeEntry().idx) : "");
    const hasCons = reportTab !== "balance" && list.some((r) => r.isConsolidated);
    const labelText = reportTab === "balance"
      ? `Компании (${list.length})`
      : (hasCons ? `ОПиУ (${list.length})` : `Компании (${list.length})`);
    const hintText = reportTab === "balance"
      ? "по компаниям отдельно, без консолидированного"
      : "каждый ОПиУ подписан названием компании";
    return `<section class="fr-companies" id="fr-companies" aria-label="Компании">
      <div class="fr-companies-head">
        <span class="label">${labelText}</span>
        <span class="fr-companies-hint">${hintText}</span>
      </div>
      <div class="chips fr-company-chips" role="group" aria-label="Выбор компании">
        ${list.map((rep, idx) => {
          const cid = companyId(rep, idx);
          const active = activeCid === cid;
          const cls = rep.isConsolidated ? ' class="fr-chip-cons"' : "";
          return `<button type="button"${cls} data-fr-company="${esc(cid)}" aria-pressed="${active ? "true" : "false"}">${esc(companyName(rep, idx))}</button>`;
        }).join("")}
      </div>
    </section>`;
  }

  function renderCompanyBanner(entry) {
    const R = entry.report;
    const kicker = R.isConsolidated ? "Консолидированный ОПиУ" : "Отчёт о прибылях и убытках (ОПиУ)";
    return `<div class="fr-company-banner" id="fr-company-banner">
      <div class="fr-company-banner-main">
        <span class="fr-company-kicker">${kicker}</span>
        <h2 class="fr-company-title">${esc(entry.name)}</h2>
      </div>
      <div class="fr-company-banner-meta">
        <span>${esc(yearSpan(R))}</span>
        ${R.unitLabel ? `<span>${esc(R.unitLabel)}</span>` : ""}
      </div>
    </div>`;
  }

  function renderSummary(entry) {
    const R = entry.report;
    const yrIdx = viewMode === "years"
      ? R.years.length - 1
      : Math.max(0, R.years.findIndex((y) => y.year === viewMode));
    const yr = R.years[yrIdx];
    const prevIdx = yrIdx > 0 ? yrIdx - 1 : -1;
    const prevYr = prevIdx >= 0 ? R.years[prevIdx] : null;

    const k = extractKpisForYear(R, yrIdx);
    const val = (row, idx) => (row && idx >= 0 && row.years[idx] != null ? row.years[idx] : 0);

    const prevNote = (row) => {
      if (!prevYr || !row) return "";
      const pv = val(row, prevIdx);
      return `${esc(yearLabel(prevYr))}: <b>${money(pv)}</b>`;
    };

    const tileHtml = (label, value, sub, bad) =>
      `<div class="fr-tile${bad ? " is-bad" : ""}"><span class="label">${label}</span><div class="v">${big(value)}</div><div class="sub">${sub}</div></div>`;

    // ROS не пересчитываем: показываем значение из файла (или честный расчёт) и подписываем базу.
    const rosBase = k.rosVal != null ? (() => {
      const parts = [k.rosFromFile ? "база ROS: строка ROS файла" : "расчёт: чистая прибыль / выручка"];
      if (k.netRow) {
        parts.push(`прибыль по строке ${esc(k.netRow.code)} — <b>${money(k.net)}</b>${k.netDupRows > 1 ? ` (первая из ${k.netDupRows} строк ${esc(k.netRow.code)} в файле, до «Расходов 2025 года»)` : ""}`);
      }
      if (k.revRow) parts.push(`выручка 010 — <b>${money(k.rev)}</b>`);
      return parts.join("; ");
    })() : "";

    return `<section class="block" id="fr-summary">
      <div class="block-head"><h2><span class="idx">01</span>Ключевые показатели · ${esc(entry.name)} · ${esc(yearLabel(yr))}</h2><span class="meta">${esc(entry.name)}${R.unitLabel ? ` · ${esc(R.unitLabel)}` : ""}</span></div>
      <div class="fr-tiles">
        ${tileHtml("Выручка", k.rev, prevNote(k.revRow) || "строка 010", false)}
        ${tileHtml("Валовая прибыль", k.gross, `${k.marginVal != null ? `маржа <b>${pct(k.marginVal)}</b>` : ""}${k.markupVal != null ? ` · наценка <b>${pct(k.markupVal)}</b>` : ""}${prevYr ? `<br>${prevNote(k.grossRow)}` : ""}`, k.gross < 0)}
        ${tileHtml("Операционная прибыль", k.op, `${k.opMarginVal != null ? `рентабельность <b class="${k.opMarginVal < 0 ? "bad" : ""}">${pct(k.opMarginVal)}</b>` : ""}${prevYr ? `<br>${prevNote(k.opRow)}` : ""}`, k.op < 0)}
        ${tileHtml("Чистая прибыль", k.net, `${k.rosVal != null ? `ROS <b class="${k.rosVal < 0 ? "bad" : ""}">${pct(k.rosVal)}</b>${rosBase ? `<br><span class="fr-base">${rosBase}</span>` : ""}` : ""}${prevYr ? `<br>${prevNote(k.netRow)}` : ""}`, k.net < 0)}
      </div>
    </section>`;
  }

  function formatCell(value, isPercent, isTotalCol) {
    const cls = ["num"];
    if (isTotalCol) cls.push("total-col");
    if (value == null || (isPercent ? Math.abs(value) < 0.00005 : Math.abs(value) < 0.5)) {
      cls.push("zero");
      return `<td class="${cls.join(" ")}">—</td>`;
    }
    if (value < 0) cls.push("bad");
    const display = isPercent ? pct(value) : amt(value);
    const tip = isPercent ? pct(value) : fullMoney(value);
    return `<td class="${cls.join(" ")}" title="${esc(tip)}">${esc(display)}</td>`;
  }

  function itemSortWeight(item, cols) {
    const last = cols[cols.length - 1];
    return Math.abs(last ? last.readItem(item) : 0);
  }

  function itemHasNonZero(item, cols) {
    return cols.some((c) => Math.abs(c.readItem(item)) >= 0.5);
  }

  function renderBreakdownRows(R, row, cols) {
    const sec = R.breakdowns[row.breakdownKey];
    if (!sec) return "";
    const colSpan = cols.length + 1;
    const rawQuery = sectionQuery.get(sec.key) || "";
    const words = norm(rawQuery).split(/\s+/).filter(Boolean);
    const matches = (label) => {
      if (!words.length) return true;
      const hay = norm(label);
      return words.every((w) => hay.includes(w));
    };

    // Фильтруем по ненулевым значениям в текущем периоде и по поисковой строке
    const prepared = [];
    for (let origIdx = 0; origIdx < sec.items.length; origIdx++) {
      const item = sec.items[origIdx];
      const visibleChildren = item.children
        ? item.children
            .map((ch, cIdx) => ({ ch, cIdx }))
            .filter(({ ch }) => itemHasNonZero(ch, cols))
        : null;
      const selfVisible = itemHasNonZero(item, cols) || (visibleChildren && visibleChildren.length > 0);
      if (!selfVisible) continue;

      if (words.length) {
        const selfMatch = matches(item.label);
        if (visibleChildren) {
          const matchingKids = selfMatch ? visibleChildren : visibleChildren.filter(({ ch }) => matches(ch.label));
          if (!selfMatch && matchingKids.length === 0) continue;
          prepared.push({ item, origIdx, children: matchingKids, autoOpen: !selfMatch && matchingKids.length > 0 });
        } else {
          if (!selfMatch) continue;
          prepared.push({ item, origIdx, children: null, autoOpen: false });
        }
      } else {
        prepared.push({ item, origIdx, children: visibleChildren, autoOpen: false });
      }
    }

    prepared.sort((a, b) => itemSortWeight(b.item, cols) - itemSortWeight(a.item, cols));
    const showAll = sectionShowAll.has(sec.key) || words.length > 0 || prepared.length <= DEFAULT_LIMIT + 10;
    const shown = showAll ? prepared : prepared.slice(0, DEFAULT_LIMIT);
    const hiddenCount = prepared.length - shown.length;

    let html = `<tr class="fr-bd-bar" data-bd-bar="${esc(sec.key)}"><td colspan="${colSpan}">
      <div class="fr-bd-controls">
        <input type="search" class="fr-bd-search" data-bd-search="${esc(sec.key)}" value="${esc(rawQuery)}" placeholder="${sec.hasGroups ? "Поиск по статье или контрагенту…" : "Поиск по расшифровке…"}" aria-label="Поиск по расшифровке ${esc(row.label)}">
        <span class="fr-bd-meta">${plural(prepared.length, sec.hasGroups ? ["статья", "статьи", "статей"] : ["позиция", "позиции", "позиций"])}${sec.hasGroups ? " · нажмите на строку для раскрытия" : ""}</span>
      </div>
    </td></tr>`;

    if (!shown.length) {
      html += `<tr><td colspan="${colSpan}" class="fr-empty">${words.length ? "Ничего не найдено по запросу." : "Нет сумм за выбранный период."}</td></tr>`;
      return html;
    }

    for (const entry of shown) {
      const { item, origIdx, children, autoOpen } = entry;
      const hasKids = Boolean(children && children.length > 0);
      const groupKey = `${sec.key}::${origIdx}`;
      const isGroupOpen = hasKids && (autoOpen || openGroups.has(groupKey));

      const cells = cols.map((c) => formatCell(c.readItem(item), false, c.isTotal)).join("");
      if (hasKids) {
        html += `<tr class="fr-lvl1 is-group" data-group-toggle="${esc(groupKey)}">
          <td>
            <button type="button" class="fr-toggle" data-group-toggle="${esc(groupKey)}" aria-expanded="${isGroupOpen ? "true" : "false"}">
              <span class="fr-chev" aria-hidden="true">▸</span>
              <span>${esc(item.label)}<span class="fr-pill">${children.length}</span></span>
            </button>
          </td>
          ${cells}
        </tr>`;
        if (isGroupOpen) {
          const sortedKids = [...children].sort((a, b) => itemSortWeight(b.ch, cols) - itemSortWeight(a.ch, cols));
          for (const { ch } of sortedKids) {
            const kCells = cols.map((c) => formatCell(c.readItem(ch), false, c.isTotal)).join("");
            html += `<tr class="fr-lvl2"><td>${esc(ch.label)}</td>${kCells}</tr>`;
          }
        }
      } else {
        html += `<tr class="fr-lvl1"><td>${esc(item.label)}</td>${cells}</tr>`;
      }
    }

    if (hiddenCount > 0) {
      html += `<tr class="fr-bd-more"><td colspan="${colSpan}"><button type="button" class="btn" data-bd-all="${esc(sec.key)}">Показать все ${prepared.length} (ещё ${hiddenCount})</button></td></tr>`;
    } else if (sectionShowAll.has(sec.key) && prepared.length > DEFAULT_LIMIT + 10) {
      html += `<tr class="fr-bd-more"><td colspan="${colSpan}"><button type="button" class="btn" data-bd-all="${esc(sec.key)}">Свернуть до топ-${DEFAULT_LIMIT}</button></td></tr>`;
    }

    return html;
  }

  function cellText(value, isPercent) {
    if (value == null || (isPercent ? Math.abs(value) < 0.00005 : Math.abs(value) < 0.5)) return "—";
    return isPercent ? pct(value) : amt(value);
  }

  function safePeriodLabel(y) {
    return monthsCaption(y && y.months) || String(y && y.year ? y.year : "");
  }

  function shortMonthLabel(ym) {
    const mi = Number(String(ym).slice(5, 7)) - 1;
    return `${MONTHS_GEN_SHORT[mi] || ym} ${String(ym).slice(0, 4)}`;
  }

  function companyReports() {
    return REPORTS.map((rep, idx) => ({ rep, idx, id: companyId(rep, idx), name: companyName(rep, idx) }))
      .filter((x) => !x.rep.isConsolidated);
  }

  function compactCompanyKey(s) {
    return norm(s)
      .replace(/\b(?:тоо|ип|ао|ооо)\b/g, " ")
      .replace(/[«»"'()]/g, " ")
      .replace(/т(?=9)/g, "t")
      .replace(/[^a-zа-я0-9]+/g, "");
  }

  function findCompanyForLabel(label, companies) {
    const key = norm(label);
    const ckey = compactCompanyKey(label);
    if (!key && !ckey) return null;
    return companies.find(({ rep, name }) => {
      const raw = [rep.organization, rep.sheetName, rep.id, name].filter(Boolean);
      const variants = raw.map(norm).filter(Boolean);
      if (key && variants.some((v) => v === key || v.includes(key) || key.includes(v))) return true;
      const cvariants = raw.map(compactCompanyKey).filter(Boolean);
      return Boolean(ckey && cvariants.some((v) => v === ckey || v.includes(ckey) || ckey.includes(v)));
    }) || null;
  }

  // Порог сверки 5 ₸: убирает ложные расхождения ±1 ₸ от округления долей тенге по 7 компаниям.
  const CONS_EPS = 5;

  const VGO_CODE_LABELS = {
    "010": "выручка 010",
    "011": "себестоимость 011",
    "013": "расходы по реализации 013",
    "014": "адм. расходы 014",
    "024": "прочие доходы 024",
    "025": "прочие расходы 025"
  };

  function vgoElimYear(R, code, yi) {
    const el = R.eliminations;
    if (!el) return 0;
    const get = (c) => (el.byCode && el.byCode[c] && el.byCode[c].years ? el.byCode[c].years[yi] || 0 : 0);
    if (code === "010" || code === "011" || code === "013" || code === "014" || code === "024" || code === "025") return -get(code);
    if (code === "012") return -(get("010") - get("011"));
    if (code === "020") return -(get("010") - get("011") - get("013") - get("014"));
    if (code === "100" || code === "200" || code === "300" || code === "500") {
      if (el.profitImpact && el.profitImpact.years && el.profitImpact.years[yi] != null && Math.abs(el.profitImpact.years[yi]) >= 0.5) {
        return el.profitImpact.years[yi];
      }
      return -(get("010") + get("024") - get("011") - get("013") - get("014") - get("025"));
    }
    return 0;
  }

  function vgoElimCompanyMonth(R, code, companyLabel, ym) {
    const el = R.eliminations;
    if (!el || !el.byCode) return 0;
    const lk = compactCompanyKey(companyLabel);
    if (!lk) return 0;
    const get = (c) => {
      const entry = el.byCode[c];
      if (!entry || !entry.byCompany) return 0;
      let sum = 0;
      for (const co of entry.byCompany) {
        const ck = compactCompanyKey(co.label);
        if (ck && (ck === lk || ck.includes(lk) || lk.includes(ck))) {
          sum += (co.months && co.months[ym]) || 0;
        }
      }
      return sum;
    };
    if (code === "010" || code === "011" || code === "013" || code === "014" || code === "024" || code === "025") return -get(code);
    if (code === "012") return -(get("010") - get("011"));
    if (code === "020") return -(get("010") - get("011") - get("013") - get("014"));
    if (code === "100" || code === "200" || code === "300" || code === "500") {
      return -(get("010") + get("024") - get("011") - get("013") - get("014") - get("025"));
    }
    return 0;
  }

  // Сверка консолидации с ОПиУ компаний: учитывает таблицу ВГО файла (если есть), выравнивает месяцы и игнорирует ±1 ₸ округления.
  function buildConsolidationIssues(R, companies) {
    const extraPeriods = [];
    const extraMonthsByCoYear = new Map();
    for (let yi = 0; yi < (R.years || []).length; yi++) {
      const yr = R.years[yi];
      const consMonths = new Set(yr.months || []);
      if (!consMonths.size) continue;
      for (const co of companies) {
        const ci = (co.rep.years || []).findIndex((cy) => String(cy.year) === String(yr.year));
        if (ci < 0) continue;
        const cy = co.rep.years[ci];
        const extra = (cy.months || []).filter((ym) => !consMonths.has(ym));
        if (!extra.length) continue;
        extraMonthsByCoYear.set(`${yr.year}|${co.id}`, extra);
        const revRow = findRow(co.rep, "010");
        const profRow = findRow(co.rep, "200") || findRow(co.rep, "100");
        const rev = extra.reduce((s, ym) => s + ((revRow && revRow.months && revRow.months[ym]) || 0), 0);
        const profit = extra.reduce((s, ym) => s + ((profRow && profRow.months && profRow.months[ym]) || 0), 0);
        if (Math.abs(rev) >= CONS_EPS || Math.abs(profit) >= CONS_EPS) {
          extraPeriods.push({ year: yr.year, company: co.name, months: extra, rev, profit });
        }
      }
    }

    const yearIssues = [];
    const vgoUsedYears = new Set();
    const seenCodes = new Set();
    for (const row of R.rows) {
      if (!/^\d{3}$/.test(row.code || "") || seenCodes.has(row.code)) continue;
      seenCodes.add(row.code);
      for (let yi = 0; yi < (R.years || []).length; yi++) {
        const yr = R.years[yi];
        const consVal = row.years ? row.years[yi] : null;
        if (consVal == null) continue;
        let sum = 0;
        let matched = false;
        for (const co of companies) {
          const crow = findRow(co.rep, row.code);
          if (!crow) continue;
          const ci = (co.rep.years || []).findIndex((cy) => String(cy.year) === String(yr.year));
          if (ci < 0 || crow.years?.[ci] == null) continue;
          let val = crow.years[ci];
          const extra = extraMonthsByCoYear.get(`${yr.year}|${co.id}`);
          if (extra && extra.length && crow.months) {
            const extraSum = extra.reduce((s, ym) => s + (crow.months[ym] || 0), 0);
            val -= extraSum;
          }
          sum += val;
          matched = true;
        }
        if (!matched) continue;
        const rawDiff = consVal - sum;
        if (Math.abs(rawDiff) < CONS_EPS) continue;
        const vgoAdj = vgoElimYear(R, row.code, yi);
        const vgoApplies = Math.abs(vgoAdj) >= CONS_EPS && Math.abs(rawDiff - vgoAdj) < Math.abs(rawDiff);
        if (vgoApplies) {
          vgoUsedYears.add(yi);
          const residual = rawDiff - vgoAdj;
          if (Math.abs(residual) < CONS_EPS) continue;
          yearIssues.push({ code: row.code, year: yr, cons: consVal, sum, diff: rawDiff, vgo: vgoAdj, residual });
        } else {
          yearIssues.push({ code: row.code, year: yr, cons: consVal, sum, diff: rawDiff, vgo: 0, residual: rawDiff });
        }
      }
    }

    const monthIssues = [];
    let vgoUsedInMonths = false;
    const seenMonth = new Set();
    for (const row of R.rows) {
      if (!/^\d{3}$/.test(row.code || "") || !row.breakdownKey) continue;
      const sec = R.breakdowns[row.breakdownKey];
      if (!sec) continue;
      for (const item of sec.items || []) {
        const co = findCompanyForLabel(item.label, companies);
        if (!co) continue;
        const crow = findRow(co.rep, row.code);
        if (!crow || !crow.months || !item.months) continue;
        const months = Object.keys(item.months).filter((ym) => ym in crow.months).sort().reverse();
        for (const ym of months) {
          const key = `${row.code}|${norm(item.label)}|${ym}`;
          if (seenMonth.has(key)) continue;
          const iv = item.months[ym] || 0;
          const cv = crow.months[ym] || 0;
          const rawDiff = iv - cv;
          if (Math.abs(rawDiff) < CONS_EPS) continue;
          const vgoAdj = vgoElimCompanyMonth(R, row.code, item.label, ym);
          const vgoApplies = Math.abs(vgoAdj) >= CONS_EPS && Math.abs(rawDiff - vgoAdj) < Math.abs(rawDiff);
          if (vgoApplies) {
            vgoUsedInMonths = true;
            const residual = rawDiff - vgoAdj;
            if (Math.abs(residual) < CONS_EPS) continue;
            seenMonth.add(key);
            monthIssues.push({
              code: row.code,
              companyLabel: item.label,
              companyId: co.id,
              ym,
              cons: iv,
              companyVal: cv,
              vgo: vgoAdj,
              residual
            });
          } else {
            seenMonth.add(key);
            monthIssues.push({
              code: row.code,
              companyLabel: item.label,
              companyId: co.id,
              ym,
              cons: iv,
              companyVal: cv,
              vgo: 0,
              residual: rawDiff
            });
          }
        }
      }
    }
    return { yearIssues, monthIssues, extraPeriods, vgoUsedYears, vgoUsedInMonths };
  }

  function renderVgoSummary(R, usedYearIndices) {
    const el = R.eliminations;
    if (!el || !usedYearIndices.size) return "";
    const blocks = [];
    for (const yi of [...usedYearIndices].sort((a, b) => a - b)) {
      const yr = R.years[yi];
      const parts = [];
      for (const code of ["010", "011", "013", "014", "024", "025"]) {
        const v = el.byCode && el.byCode[code] && el.byCode[code].years ? el.byCode[code].years[yi] || 0 : 0;
        if (Math.abs(v) >= CONS_EPS) parts.push(`${VGO_CODE_LABELS[code]} — ${amt(v)}`);
      }
      const impact = el.profitImpact && el.profitImpact.years ? el.profitImpact.years[yi] || 0 : 0;
      if (Math.abs(impact) >= CONS_EPS) parts.push(`влияние на прибыль 100 — ${amt(impact)}`);
      if (parts.length) {
        blocks.push(`за ${esc(safePeriodLabel(yr))}: ${parts.join(", ")}`);
      }
    }
    return blocks.length ? `<p>Исключения ВГО из нижней таблицы файла (${blocks.join("; ")}).</p>` : "";
  }

  function renderConsolidationNote(entry) {
    const R = entry.report;
    if (!R.isConsolidated) return "";
    const companies = companyReports();
    if (!companies.length) {
      return `<section class="fr-disclosure" id="fr-consolidation-note" role="note" aria-label="Сверка консолидации с компаниями">
        <p><b>Консолидация ≠ сумме компаний — требуется сверка.</b> В файле нет отдельных ОПиУ компаний для сверки; консолидированные строки показаны как есть, без пересчёта.</p>
      </section>`;
    }
    const issues = buildConsolidationIssues(R, companies);
    const vgoApplied = issues.vgoUsedYears.size > 0 || issues.vgoUsedInMonths;
    const vgoHtml = renderVgoSummary(R, issues.vgoUsedYears);

    if (!issues.yearIssues.length && !issues.monthIssues.length && !issues.extraPeriods.length) {
      if (!vgoApplied) return "";
      return `<p class="fr-note" id="fr-consolidation-ok">Консолидация «${esc(entry.name)}» сходится с суммой ОПиУ компаний (${esc(companies.map((c) => c.name).join(", "))}) с учётом исключений ВГО из файла.</p>`;
    }

    const extraHtml = issues.extraPeriods.length
      ? `<p>Месяцы в ОПиУ компаний, не вошедшие в консолидацию: ${issues.extraPeriods.map((x) => {
          const mTxt = x.months.map(shortMonthLabel).join(", ");
          const figs = [];
          if (Math.abs(x.rev) >= CONS_EPS) figs.push(`выручка ${amt(x.rev)}`);
          if (Math.abs(x.profit) >= CONS_EPS) figs.push(`прибыль ${amt(x.profit)}`);
          return `${esc(x.company)} (${esc(mTxt)}${figs.length ? `: ${figs.join(", ")}` : ""})`;
        }).join("; ")}.</p>`
      : "";

    const yearTxt = issues.yearIssues.map((x) => {
      if (x.vgo) {
        return `строка ${esc(x.code)} (${esc(safePeriodLabel(x.year))}): в консолидации ${amt(x.cons)}, сумма ОПиУ компаний за период ${amt(x.sum)}, ВГО ${amt(x.vgo)} (остаток сверх ВГО ${amt(x.residual)})`;
      }
      return `строка ${esc(x.code)} (${esc(safePeriodLabel(x.year))}): в консолидации ${amt(x.cons)}, сумма ОПиУ компаний ${amt(x.sum)} (расхождение ${amt(x.diff)})`;
    }).join("; ");

    const monthExamples = issues.monthIssues.slice(0, 3).map((x) => {
      if (x.vgo) {
        return `${esc(x.companyLabel)}, строка ${esc(x.code)}, ${esc(shortMonthLabel(x.ym))}: в консолидации ${amt(x.cons)}, в ОПиУ компании ${amt(x.companyVal)}, ВГО ${amt(x.vgo)} (остаток ${amt(x.residual)})`;
      }
      return `${esc(x.companyLabel)}, строка ${esc(x.code)}, ${esc(shortMonthLabel(x.ym))}: в консолидации ${amt(x.cons)}, в ОПиУ компании ${amt(x.companyVal)}`;
    }).join("; ");
    const monthCount = issues.monthIssues.length;

    const leadDesc = yearTxt
      ? `${vgoApplied ? "Остаточные расхождения сверх ВГО и периода" : `Консолидированные строки «${esc(entry.name)}» не равны сумме ОПиУ компаний (${esc(companies.map((c) => c.name).join(", "))})`}: ${yearTxt}.`
      : `Консолидированные строки «${esc(entry.name)}» отличаются от ОПиУ компаний (${esc(companies.map((c) => c.name).join(", "))}).`;
    const subTxt = vgoApplied
      ? "Суммы ВГО учтены из нижней таблицы файла; выше показаны только остаточные расхождения сверх ВГО и расхождения периодов. Строки не суммируются и не пересчитываются."
      : "Причины расхождений в файле не расшифрованы; строки не суммируются и не пересчитываются.";

    return `<section class="fr-disclosure" id="fr-consolidation-note" role="note" aria-label="Сверка консолидации с компаниями">
      <p><b>Консолидация ≠ сумме компаний — требуется сверка.</b> ${leadDesc}</p>
      ${vgoHtml}
      ${extraHtml}
      ${monthExamples ? `<p>${vgoApplied ? "Остаточные расхождения по компаниям и месяцам" : "Расхождения по компаниям и месяцам"} (всего ${plural(monthCount, ["расхождение", "расхождения", "расхождений"])}): ${monthExamples}${monthCount > 3 ? `; и ещё ${plural(monthCount - 3, ["расхождение", "расхождения", "расхождений"])}` : ""}.</p>` : ""}
      <p class="fr-disclosure-sub">${subTxt}</p>
    </section>`;
  }

  function renderTable(entry) {
    const R = entry.report;
    const cols = activeColumns(R);
    const yearsDesc = [...R.years].reverse();
    const hasOpen = openSections.size > 0;
    const colSpan = cols.length + 1;

    let chips = `<div class="chips" role="group" aria-label="Период ОПиУ">
      <button type="button" data-fr-mode="years" aria-pressed="${viewMode === "years" ? "true" : "false"}">Годовая статика</button>
      ${yearsDesc.filter((y) => y.months.length > 0).map((y) =>
        `<button type="button" data-fr-mode="${esc(y.year)}" aria-pressed="${viewMode === y.year ? "true" : "false"}">${esc(y.year)} по мес.</button>`
      ).join("")}
    </div>`;

    // Повторные строки итога (тот же код и подпись, например 200/500): одна строка в таблице, вторая — пояснением.
    const firstByKey = new Map();
    const dupOf = new Map();
    for (const row of R.rows) {
      if (!/^\d{3}$/.test(row.code || "")) continue;
      const key = `${row.code}|${norm(row.label)}`;
      const first = firstByKey.get(key);
      if (first) dupOf.set(row, first);
      else firstByKey.set(key, row);
    }

    // «Расходы YYYY года» — отдельная база прошлого года, стоящая в колонке текущего года.
    const priorRows = [];
    for (const row of R.rows) {
      const m = /^Расходы\s+(\d{4})\s+года$/i.exec(String(row.label || "").trim());
      if (!m) continue;
      const nonzero = cols.map((c) => ({ label: c.label, value: c.readRow(row) }))
        .filter((x) => Math.abs(Number(x.value) || 0) >= 0.5);
      const ownIdx = R.years.findIndex((y) => String(y.year) === m[1]);
      priorRows.push({ row, labelYear: m[1], nonzero, ownVal: ownIdx >= 0 ? row.years?.[ownIdx] : null });
    }
    const priorByRow = new Map(priorRows.map((x) => [x.row, x]));
    const priorRowLabel = priorRows.length ? priorRows[0].row.label : "";
    const lastColLabel = cols[cols.length - 1]?.label || "";
    const sepDone = new Set();

    let tbody = "";
    for (const row of R.rows) {
      if (dupOf.has(row)) {
        const first = dupOf.get(row);
        const firstVals = cols.map((c) => `${esc(c.label)}: ${esc(cellText(c.readRow(first), first.isPercent))}`).join(" · ");
        const dupVals = cols.map((c) => `${esc(c.label)}: ${esc(cellText(c.readRow(row), row.isPercent))}`).join(" · ");
        const hasBd = Boolean(row.breakdownKey && R.breakdowns[row.breakdownKey]);
        const dupOpen = hasBd && openSections.has(row.breakdownKey);
        const reason = priorRowLabel
          ? `Вторая строка ${esc(row.code)} «${esc(row.label)}» в файле — другая база (после «${esc(priorRowLabel)}»).`
          : `Повтор строки ${esc(row.code)} «${esc(row.label)}» в файле.`;
        tbody += `<tr class="fr-dup-note" data-dup-code="${esc(row.code)}"><td colspan="${colSpan}">
          <b>${reason}</b> В файле: ${dupVals}. Не суммируется с первой строкой ${esc(row.code)} (${firstVals}) — в таблице одна строка итога, вторая показана только как пояснение; требуется сверка.
          ${hasBd ? `<div><button type="button" class="btn fr-dup-toggle" data-sec-toggle="${esc(row.breakdownKey)}" aria-expanded="${dupOpen ? "true" : "false"}">${dupOpen ? "Скрыть" : "Показать"} расшифровку второй строки ${esc(row.code)}</button></div>` : ""}
        </td></tr>`;
        if (dupOpen) tbody += renderBreakdownRows(R, row, cols);
        continue;
      }

      const prior = priorByRow.get(row);
      if (prior && !sepDone.has(prior)) {
        sepDone.add(prior);
        const colLabels = prior.nonzero.map((x) => x.label).join(", ");
        const ownTxt = prior.ownVal == null ? "нет данных" : (Math.abs(prior.ownVal) < 0.5 ? "0" : amt(prior.ownVal));
        tbody += `<tr class="fr-prior-sep"><td colspan="${colSpan}"><b>Расходы прошлого года (${esc(prior.labelYear)})</b> — в файле сумма стоит в колонке «${esc(colLabels)}» (в ${esc(prior.labelYear)} — ${esc(ownTxt)}); это отдельная база, не смешивается с ${esc(lastColLabel)}, требуется сверка.</td></tr>`;
      }

      const hasBreakdown = Boolean(row.breakdownKey && R.breakdowns[row.breakdownKey]);
      const isOpen = hasBreakdown && openSections.has(row.breakdownKey);
      const sec = hasBreakdown ? R.breakdowns[row.breakdownKey] : null;
      const cls = ["fr-row"];
      if (row.isBold) cls.push("is-bold");
      if (row.isPercent) cls.push("is-pct");
      if (hasBreakdown) cls.push("is-expandable");
      if (prior) cls.push("is-prior-year");

      const codeBadge = /^\d{3}$/.test(row.code) ? `<span class="fr-code">${esc(row.code)}</span>` : "";
      const activeCount = sec ? sec.items.filter((it) => itemHasNonZero(it, cols)).length : 0;
      const countBadge = hasBreakdown && activeCount > 0 ? `<span class="fr-pill">${activeCount}</span>` : "";

      const priorBadge = prior
        ? `<span class="fr-year-badge">${esc(prior.labelYear)} год · сумма в колонке «${esc(prior.nonzero.map((x) => x.label).join(", "))}» (в ${esc(prior.labelYear)} — ${Math.abs(Number(prior.ownVal) || 0) < 0.5 ? "0" : esc(cellText(prior.ownVal, false))}) · отдельная база, не смешивать с ${esc(lastColLabel)} — требуется сверка</span>`
        : "";
      const toggleBtn = hasBreakdown
        ? `<button type="button" class="fr-toggle" data-sec-toggle="${esc(row.breakdownKey)}" aria-expanded="${isOpen ? "true" : "false"}">
            <span class="fr-chev" aria-hidden="true">▸</span>
            <span>${codeBadge}${esc(row.label)}${countBadge}</span>
          </button>`
        : `${codeBadge}${esc(row.label)}`;
      const firstCell = prior ? `<div class="fr-prior-cell">${toggleBtn}${priorBadge}</div>` : toggleBtn;

      const cells = cols.map((c) => formatCell(c.readRow(row), row.isPercent, c.isTotal)).join("");
      tbody += `<tr class="${cls.join(" ")}"${hasBreakdown ? ` data-sec-row="${esc(row.breakdownKey)}"` : ""}><td>${firstCell}</td>${cells}</tr>`;
      if (isOpen) tbody += renderBreakdownRows(R, row, cols);
    }

    return `<section class="block" id="fr-opiu">
      <div class="block-head">
        <h2><span class="idx">02</span>Отчёт о прибылях и убытках (ОПиУ) · ${esc(entry.name)}</h2>
        <span class="meta">нажмите на строку со стрелкой ▸ для расшифровки</span>
      </div>
      <div class="fr-toolbar">
        ${chips}
        <div class="fr-toolbar-actions">
          ${hasOpen ? `<button type="button" class="btn" id="frCollapseAll">Свернуть расшифровки</button>` : ""}
        </div>
      </div>
      <div class="fr-table-wrap">
        <table class="fr-table">
          <thead>
            <tr>
              <th>Показатель</th>
              ${cols.map((c) => `<th${c.isTotal ? ' class="total-col"' : ""}>${esc(c.label)}</th>`).join("")}
            </tr>
          </thead>
          <tbody>${tbody}</tbody>
        </table>
      </div>
      ${R.note ? `<p class="fr-note">${esc(R.note)}</p>` : ""}
    </section>`;
  }

  /* ---------- Бухгалтерский баланс («Баланс_*» + «Расш. Баланса_*») ---------- */

  function balVal(B, code, idx) {
    const row = B.rows.find((r) => r.code === code);
    return row && idx >= 0 && row.values[idx] != null ? row.values[idx] : 0;
  }

  function renderBalanceBanner(entry) {
    const B = entry.report;
    const span = B.dates.length > 1 ? `${B.dates[0].label} – ${B.dates[B.dates.length - 1].label}` : B.asOfLabel;
    const statusBadge = B.isBalanced
      ? `<span class="fr-bal-status is-ok">Баланс сходится</span>`
      : `<span class="fr-bal-status is-warn">Есть расхождение</span>`;
    return `<div class="fr-company-banner" id="fr-company-banner">
      <div class="fr-company-banner-main">
        <span class="fr-company-kicker">Бухгалтерский баланс (форма № 1-Б)</span>
        <h2 class="fr-company-title">${esc(entry.name)}</h2>
      </div>
      <div class="fr-company-banner-meta">
        <span>${esc(span)}</span>
        ${B.unitLabel ? `<span>${esc(B.unitLabel)}</span>` : ""}
        ${statusBadge}
      </div>
    </div>`;
  }

  function renderBalanceSummary(entry) {
    const B = entry.report;
    const lastIdx = B.dates.length - 1;
    const prevIdx = lastIdx > 0 ? lastIdx - 1 : -1;
    const prevLabel = prevIdx >= 0 ? B.dates[prevIdx].label : "";

    const assets = balVal(B, "ASSETS", lastIdx);
    const curAssets = balVal(B, "100", lastIdx);
    const nonCurAssets = balVal(B, "200", lastIdx);
    const cash = balVal(B, "010", lastIdx);
    const liab = balVal(B, "300", lastIdx) + balVal(B, "400", lastIdx);
    const equity = balVal(B, "500", lastIdx);

    const prevAssets = prevIdx >= 0 ? balVal(B, "ASSETS", prevIdx) : 0;
    const prevCash = prevIdx >= 0 ? balVal(B, "010", prevIdx) : 0;
    const prevLiab = prevIdx >= 0 ? balVal(B, "300", prevIdx) + balVal(B, "400", prevIdx) : 0;
    const prevEquity = prevIdx >= 0 ? balVal(B, "500", prevIdx) : 0;

    const shareTxt = (v) => (Math.abs(assets) >= 1 ? pct(v / assets) : "—");
    const prevLine = (v) => (prevLabel ? `<br>${esc(prevLabel)}: <b>${money(v)}</b>` : "");
    const tileHtml = (label, value, sub, bad) =>
      `<div class="fr-tile${bad ? " is-bad" : ""}"><span class="label">${label}</span><div class="v">${big(value)}</div><div class="sub">${sub}</div></div>`;

    return `<section class="block" id="fr-summary">
      <div class="block-head"><h2><span class="idx">01</span>Ключевые показатели · ${esc(entry.name)} · на ${esc(B.asOfLabel)}</h2><span class="meta">${esc(entry.name)}${B.unitLabel ? ` · ${esc(B.unitLabel)}` : ""}</span></div>
      <div class="fr-tiles">
        ${tileHtml("Всего активы (Баланс)", assets, `краткоср. <b>${money(curAssets)}</b> · долгоср. <b>${money(nonCurAssets)}</b>${prevLine(prevAssets)}`, assets < 0)}
        ${tileHtml("Денежные средства", cash, `доля <b>${shareTxt(cash)}</b> активов${prevLine(prevCash)}`, cash < 0)}
        ${tileHtml("Обязательства", liab, `доля <b>${shareTxt(liab)}</b> пассивов${prevLine(prevLiab)}`, false)}
        ${tileHtml("Капитал", equity, `автономия <b class="${equity < 0 ? "bad" : ""}">${shareTxt(equity)}</b>${prevLine(prevEquity)}`, equity < 0)}
      </div>
    </section>`;
  }

  const isAccountOrdered = (label) => /^(?:сч[её]т\s+\d|\d{4}[,.\s]|закрытый результат|незакрытые счета)/i.test(String(label || "").trim());

  function sortBalanceItems(entries, lastIdx) {
    if (entries.length <= 1) return entries;
    const allAccounts = entries.every((e) => isAccountOrdered(e.item.label));
    if (allAccounts) return entries;
    return [...entries].sort((a, b) => Math.abs(b.item.values[lastIdx] || 0) - Math.abs(a.item.values[lastIdx] || 0));
  }

  function renderBalanceBreakdownRows(B, row, assetsLast) {
    const sec = B.breakdowns[row.breakdownKey];
    if (!sec) return "";
    const lastIdx = B.dates.length - 1;
    const colSpan = B.dates.length + 2;
    const rawQuery = balSectionQuery.get(sec.key) || "";
    const words = norm(rawQuery).split(/\s+/).filter(Boolean);
    const matches = (label) => {
      if (!words.length) return true;
      const hay = norm(label);
      return words.every((w) => hay.includes(w));
    };

    function filterNodes(items, prefix) {
      const out = [];
      for (let origIdx = 0; origIdx < items.length; origIdx++) {
        const item = items[origIdx];
        const key = `${prefix}::${origIdx}`;
        const selfMatch = matches(item.label);
        const kids = item.children && item.children.length
          ? (words.length && selfMatch
              ? item.children.map((ch, cIdx) => ({
                  item: ch,
                  key: `${key}::${cIdx}`,
                  autoOpen: false,
                  children: ch.children ? ch.children.map((g, gIdx) => ({ item: g, key: `${key}::${cIdx}::${gIdx}`, autoOpen: false, children: null })) : null
                }))
              : filterNodes(item.children, key))
          : null;
        if (words.length) {
          if (!selfMatch && (!kids || !kids.length)) continue;
          out.push({ item, key, autoOpen: !selfMatch && Boolean(kids && kids.length), children: kids });
        } else {
          out.push({ item, key, autoOpen: false, children: kids });
        }
      }
      return sortBalanceItems(out, lastIdx);
    }

    const prepared = filterNodes(sec.items, sec.key);
    const showAll = balSectionShowAll.has(sec.key) || words.length > 0 || prepared.length <= DEFAULT_LIMIT + 10;
    const shown = showAll ? prepared : prepared.slice(0, DEFAULT_LIMIT);
    const hiddenCount = prepared.length - shown.length;

    let html = `<tr class="fr-bd-bar" data-bd-bar="${esc(sec.key)}"><td colspan="${colSpan}">
      <div class="fr-bd-controls">
        <input type="search" class="fr-bd-search" data-bd-search="${esc(sec.key)}" value="${esc(rawQuery)}" placeholder="Поиск по счёту или контрагенту…" aria-label="Поиск по расшифровке ${esc(row.label)}">
        <span class="fr-bd-meta">${plural(prepared.length, sec.hasGroups ? ["счёт", "счёта", "счетов"] : ["позиция", "позиции", "позиций"])}${sec.hasGroups ? " · нажмите на строку для раскрытия" : ""}</span>
      </div>
    </td></tr>`;

    if (!shown.length) {
      html += `<tr><td colspan="${colSpan}" class="fr-empty">Ничего не найдено по запросу.</td></tr>`;
      return html;
    }

    const shareCell = (v) => {
      if (Math.abs(assetsLast) < 1 || v == null || Math.abs(v / assetsLast) < 0.0005) {
        return `<td class="num zero">—</td>`;
      }
      return `<td class="num${v < 0 ? " bad" : ""}">${esc(pct(v / assetsLast))}</td>`;
    };

    function renderLevel(entries, depth) {
      const lvlCls = depth === 1 ? "fr-lvl1" : (depth === 2 ? "fr-lvl2" : "fr-lvl3");
      for (const e of entries) {
        const hasKids = Boolean(e.children && e.children.length > 0);
        const isOpen = hasKids && (e.autoOpen || balOpenGroups.has(e.key));
        const valCells = B.dates.map((_, idx) => formatCell(e.item.values[idx] ?? 0, false, idx === lastIdx)).join("");
        const sc = shareCell(e.item.values[lastIdx] ?? 0);
        if (hasKids) {
          html += `<tr class="${lvlCls} is-group" data-group-toggle="${esc(e.key)}">
            <td>
              <button type="button" class="fr-toggle" data-group-toggle="${esc(e.key)}" aria-expanded="${isOpen ? "true" : "false"}">
                <span class="fr-chev" aria-hidden="true">▸</span>
                <span>${esc(e.item.label)}<span class="fr-pill">${e.children.length}</span></span>
              </button>
            </td>
            ${valCells}${sc}
          </tr>`;
          if (isOpen) renderLevel(e.children, depth + 1);
        } else {
          html += `<tr class="${lvlCls}"><td>${esc(e.item.label)}</td>${valCells}${sc}</tr>`;
        }
      }
    }

    renderLevel(shown, 1);

    if (hiddenCount > 0) {
      html += `<tr class="fr-bd-more"><td colspan="${colSpan}"><button type="button" class="btn" data-bd-all="${esc(sec.key)}">Показать все ${prepared.length} (ещё ${hiddenCount})</button></td></tr>`;
    } else if (balSectionShowAll.has(sec.key) && prepared.length > DEFAULT_LIMIT + 10) {
      html += `<tr class="fr-bd-more"><td colspan="${colSpan}"><button type="button" class="btn" data-bd-all="${esc(sec.key)}">Свернуть до топ-${DEFAULT_LIMIT}</button></td></tr>`;
    }
    return html;
  }

  function renderBalanceTable(entry) {
    const B = entry.report;
    const lastIdx = B.dates.length - 1;
    const colSpan = B.dates.length + 2;
    const assetsLast = balVal(B, "ASSETS", lastIdx);
    const emptyCount = B.rows.filter((r) => r.isEmpty).length;
    const expandableKeys = B.rows.filter((r) => (!r.isEmpty || balShowEmpty) && r.breakdownKey && B.breakdowns[r.breakdownKey]).map((r) => r.breakdownKey);
    const allExpanded = expandableKeys.length > 0 && expandableKeys.every((k) => balOpenSections.has(k));

    let tbody = "";
    for (const row of B.rows) {
      if (row.isEmpty && !balShowEmpty) continue;
      if (row.kind === "section") {
        tbody += `<tr class="fr-row is-section"><td colspan="${colSpan}">${esc(row.label)}</td></tr>`;
        continue;
      }
      if (row.kind === "subsection") {
        tbody += `<tr class="fr-row is-subsection"><td colspan="${colSpan}">${esc(row.label)}</td></tr>`;
        continue;
      }
      const hasBreakdown = Boolean(row.breakdownKey && B.breakdowns[row.breakdownKey]);
      const isOpen = hasBreakdown && balOpenSections.has(row.breakdownKey);
      const sec = hasBreakdown ? B.breakdowns[row.breakdownKey] : null;
      const cls = ["fr-row"];
      if (row.kind === "subtotal") cls.push("is-bold");
      if (row.kind === "total") cls.push("is-bold", "is-total");
      if (hasBreakdown) cls.push("is-expandable");

      const codeBadge = /^\d{3}$/.test(row.code) ? `<span class="fr-code">${esc(row.code)}</span>` : "";
      const countBadge = hasBreakdown && sec.items.length > 0 ? `<span class="fr-pill">${sec.items.length}</span>` : "";
      const firstCell = hasBreakdown
        ? `<button type="button" class="fr-toggle" data-sec-toggle="${esc(row.breakdownKey)}" aria-expanded="${isOpen ? "true" : "false"}">
            <span class="fr-chev" aria-hidden="true">▸</span>
            <span>${codeBadge}${esc(row.label)}${countBadge}</span>
          </button>`
        : `${codeBadge}${esc(row.label)}`;

      const valCells = B.dates.map((_, idx) => formatCell(row.values[idx], false, idx === lastIdx)).join("");
      const shareCell = row.share != null && Math.abs(row.share) >= 0.0005
        ? `<td class="num${row.share < 0 ? " bad" : ""}">${esc(pct(row.share))}</td>`
        : `<td class="num zero">—</td>`;

      tbody += `<tr class="${cls.join(" ")}"${hasBreakdown ? ` data-sec-row="${esc(row.breakdownKey)}"` : ""}><td>${firstCell}</td>${valCells}${shareCell}</tr>`;
      if (isOpen) tbody += renderBalanceBreakdownRows(B, row, assetsLast);
    }

    return `<section class="block" id="fr-balance">
      <div class="block-head">
        <h2><span class="idx">02</span>Бухгалтерский баланс · ${esc(entry.name)}</h2>
        <span class="meta">нажмите на строку со стрелкой ▸ для расшифровки счетов</span>
      </div>
      <div class="fr-toolbar">
        <div class="fr-toolbar-actions">
          ${expandableKeys.length ? `<button type="button" class="btn" id="frExpandAll">${allExpanded ? "Свернуть всё" : "Раскрыть всё"}</button>` : ""}
          ${emptyCount > 0 ? `<button type="button" class="btn" id="frToggleEmpty" aria-pressed="${balShowEmpty ? "true" : "false"}">${balShowEmpty ? "Скрыть нулевые строки" : `Показать нулевые строки (${emptyCount})`}</button>` : ""}
        </div>
      </div>
      <div class="fr-table-wrap">
        <table class="fr-table">
          <thead>
            <tr>
              <th>Статья баланса</th>
              ${B.dates.map((d, idx) => `<th${idx === lastIdx ? ' class="total-col"' : ""}>${esc(d.label)}</th>`).join("")}
              <th>Доля</th>
            </tr>
          </thead>
          <tbody>${tbody}</tbody>
        </table>
      </div>
    </section>`;
  }

  function selectReportTab(nextTab) {
    if (nextTab === reportTab) return;
    if (nextTab === "balance" && !BALANCES.length) return;
    if (nextTab === "opiu" && !REPORTS.length) return;
    reportTab = nextTab;
    const targetList = reportTab === "balance" ? BALANCES : REPORTS;
    const hasCurrent = targetList.some((r, i) => companyId(r, i) === selectedCompany);
    if (!hasCurrent && targetList.length) {
      selectedCompany = companyId(targetList[0], 0);
    }
    setLabels();
    render();
  }

  function selectCompany(cid) {
    if (selectedCompany === cid) return;
    selectedCompany = cid;
    if (reportTab === "balance") {
      balOpenSections.clear();
      balOpenGroups.clear();
      balSectionQuery.clear();
      balSectionShowAll.clear();
    } else {
      openSections.clear();
      openGroups.clear();
      sectionQuery.clear();
      sectionShowAll.clear();
      const entry = activeEntry();
      if (entry && viewMode !== "years") {
        const hasYr = entry.report.years.some((y) => y.year === viewMode && y.months.length > 0);
        if (!hasYr) viewMode = "years";
      }
    }
    setLabels();
    render();
  }

  function syncTableOverflow() {
    for (const wrap of document.querySelectorAll("#tab-fin-reports .fr-table-wrap")) {
      wrap.classList.toggle("is-hscroll", wrap.scrollWidth > wrap.clientWidth + 1);
    }
  }

  function render() {
    if (!el) return;
    if (!REPORTS.length && !BALANCES.length) {
      el.innerHTML = `<section class="block"><p class="lead">${esc(O.error || "Финансовый отчёт (ОПиУ) пока не загружен. Положите файл с листом «ОПиУ» в чат «Финансовый отчет» Битрикс24.")}</p>${O.notice ? `<div class="note-warn">${esc(O.notice)}</div>` : ""}</section>`;
      return;
    }
    let html = "";
    if (O.notice) html += `<div class="note-warn">${esc(O.notice)}</div>`;
    html += renderReportSwitcher();
    html += renderCompanySwitcher();

    if (reportTab === "balance" && BALANCES.length) {
      const bEntry = activeBalanceEntry();
      const B = bEntry.report;
      if (B.warnings && B.warnings.length) {
        html += `<section class="block" id="f-warnings"><div class="note-warn">Сверка баланса (${esc(bEntry.name)}): ${B.warnings.map(esc).join("; ")}.</div></section>`;
      }
      html += renderBalanceBanner(bEntry) + renderBalanceSummary(bEntry) + renderBalanceTable(bEntry);
      el.innerHTML = html;
      syncTableOverflow();
      return;
    }

    const entry = activeEntry();
    const R = entry.report;
    if (R.warnings && R.warnings.length) {
      html += `<section class="block" id="f-warnings"><div class="note-warn">Сверка расшифровки ОПиУ (${esc(entry.name)}): ${R.warnings.map(esc).join("; ")}.</div></section>`;
    }
    html += renderCompanyBanner(entry) + renderSummary(entry) + renderConsolidationNote(entry) + renderTable(entry);
    el.innerHTML = html;
    syncTableOverflow();
  }

  function rerenderTablePreservingFocus(selector, selectionStart) {
    const isBal = reportTab === "balance" && BALANCES.length > 0;
    const hostId = isBal ? "fr-balance" : "fr-opiu";
    const entry = isBal ? activeBalanceEntry() : activeEntry();
    const host = document.getElementById(hostId);
    if (!host || !entry) {
      render();
      return;
    }
    const wrap = host.querySelector(".fr-table-wrap");
    const scrollLeft = wrap ? wrap.scrollLeft : 0;
    const temp = document.createElement("div");
    temp.innerHTML = isBal ? renderBalanceTable(entry) : renderTable(entry);
    host.replaceWith(temp.firstElementChild);
    const nextWrap = document.querySelector(`#${hostId} .fr-table-wrap`);
    if (nextWrap) nextWrap.scrollLeft = scrollLeft;
    syncTableOverflow();
    if (selector) {
      const target = document.querySelector(selector);
      if (target) {
        target.focus({ preventScroll: true });
        if (typeof selectionStart === "number" && "setSelectionRange" in target) {
          target.setSelectionRange(selectionStart, selectionStart);
        }
      }
    }
  }

  el?.addEventListener("click", (e) => {
    const reportBtn = e.target.closest("[data-fr-report]");
    if (reportBtn) {
      const next = reportBtn.dataset.frReport;
      selectReportTab(next);
      document.querySelector(`[data-fr-report="${CSS.escape(next)}"]`)?.focus({ preventScroll: true });
      return;
    }
    const compBtn = e.target.closest("[data-fr-company]");
    if (compBtn) {
      const cid = compBtn.dataset.frCompany;
      selectCompany(cid);
      document.querySelector(`[data-fr-company="${CSS.escape(cid)}"]`)?.focus({ preventScroll: true });
      return;
    }
    const modeBtn = e.target.closest("[data-fr-mode]");
    if (modeBtn) {
      viewMode = modeBtn.dataset.frMode;
      render();
      document.querySelector(`[data-fr-mode="${CSS.escape(viewMode)}"]`)?.focus({ preventScroll: true });
      return;
    }
    if (e.target.closest("#frToggleEmpty")) {
      balShowEmpty = !balShowEmpty;
      rerenderTablePreservingFocus("#frToggleEmpty");
      return;
    }
    if (e.target.closest("#frExpandAll")) {
      const bEntry = activeBalanceEntry();
      if (bEntry) {
        const B = bEntry.report;
        const keys = B.rows.filter((r) => (!r.isEmpty || balShowEmpty) && r.breakdownKey && B.breakdowns[r.breakdownKey]).map((r) => r.breakdownKey);
        const allOpen = keys.length > 0 && keys.every((k) => balOpenSections.has(k));
        if (allOpen) {
          balOpenSections.clear();
          balOpenGroups.clear();
        } else {
          for (const k of keys) balOpenSections.add(k);
        }
        rerenderTablePreservingFocus("#frExpandAll");
      }
      return;
    }
    if (e.target.closest("#frCollapseAll")) {
      openSections.clear();
      openGroups.clear();
      rerenderTablePreservingFocus();
      return;
    }
    const isBal = reportTab === "balance";
    const secSet = isBal ? balOpenSections : openSections;
    const grpSet = isBal ? balOpenGroups : openGroups;
    const allSet = isBal ? balSectionShowAll : sectionShowAll;

    const showAllBtn = e.target.closest("[data-bd-all]");
    if (showAllBtn) {
      const key = showAllBtn.dataset.bdAll;
      if (allSet.has(key)) allSet.delete(key);
      else allSet.add(key);
      rerenderTablePreservingFocus(`[data-bd-all="${CSS.escape(key)}"]`);
      return;
    }
    const groupToggle = e.target.closest("[data-group-toggle]");
    if (groupToggle) {
      const gk = groupToggle.dataset.groupToggle;
      if (grpSet.has(gk)) grpSet.delete(gk);
      else grpSet.add(gk);
      rerenderTablePreservingFocus(`button[data-group-toggle="${CSS.escape(gk)}"]`);
      return;
    }
    const secToggle = e.target.closest("[data-sec-toggle], [data-sec-row]");
    if (secToggle) {
      const key = secToggle.dataset.secToggle || secToggle.dataset.secRow;
      if (secSet.has(key)) secSet.delete(key);
      else secSet.add(key);
      rerenderTablePreservingFocus(`button[data-sec-toggle="${CSS.escape(key)}"]`);
    }
  });

  el?.addEventListener("input", (e) => {
    const input = e.target.closest("[data-bd-search]");
    if (!input) return;
    const key = input.dataset.bdSearch;
    const qMap = reportTab === "balance" ? balSectionQuery : sectionQuery;
    qMap.set(key, input.value);
    rerenderTablePreservingFocus(`input[data-bd-search="${CSS.escape(key)}"]`, input.selectionStart);
  });

  function syncNavOverflow(nav, link) {
    if (!nav) return;
    const overflowing = nav.scrollWidth > nav.clientWidth + 2;
    nav.classList.toggle("is-overflowing", overflowing);
    if (!overflowing) {
      delete nav.dataset.indScrolled;
      return;
    }
    if (link && !nav.dataset.indScrolled) {
      const left = link.offsetLeft;
      const right = left + link.offsetWidth;
      if (left < nav.scrollLeft || right > nav.scrollLeft + nav.clientWidth) {
        nav.scrollLeft = Math.max(0, left - (nav.clientWidth - link.offsetWidth) / 2);
      }
      nav.dataset.indScrolled = "1";
    }
  }

  function moveInd() {
    const nav = document.querySelector(".sections");
    const ind = document.querySelector(".sections .ind");
    const link = document.querySelector(".sections a[aria-current='page']");
    syncNavOverflow(nav, link);
    if (!ind || !link) return;
    const css = getComputedStyle(link);
    const left = parseFloat(css.paddingLeft) || 0;
    const right = parseFloat(css.paddingRight) || 0;
    ind.style.left = link.offsetLeft + left + "px";
    ind.style.width = Math.max(0, link.offsetWidth - left - right) + "px";
  }

  setLabels();
  render();
  const bar = document.querySelector(".bar");
  const nav = document.querySelector(".sections");
  const dateline = document.querySelector(".dateline");
  function measureHeader() {
    if (bar) document.documentElement.style.setProperty("--bar-height", bar.getBoundingClientRect().height + "px");
    if (dateline) document.documentElement.style.setProperty("--fin-date-height", dateline.getBoundingClientRect().height + "px");
    syncTableOverflow();
    moveInd();
  }
  measureHeader();
  if (typeof ResizeObserver !== "undefined") {
    const headerObserver = new ResizeObserver(measureHeader);
    if (bar) headerObserver.observe(bar);
    if (nav) headerObserver.observe(nav);
    if (dateline) headerObserver.observe(dateline);
    if (el) headerObserver.observe(el);
  }
  addEventListener("resize", moveInd);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(measureHeader);
  setTimeout(measureHeader, 0);
})();
