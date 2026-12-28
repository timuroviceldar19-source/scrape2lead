(function () {
  "use strict";
  const D = typeof HUNTER !== "undefined" ? HUNTER : null;
  if (!D) return;

  const esc = (s) => String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

  const safeHref = (u) => {
    if (!u || typeof u !== "string") return null;
    try {
      const p = new URL(u);
      return p.protocol === "https:" && !p.username && !p.password ? p.href : null;
    } catch { return null; }
  };

  const fmtNum = (n) => Math.round(Number(n) || 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, "\u00a0");

  const fmtMoney = (n) => {
    const v = Number(n) || 0;
    const abs = Math.abs(v);
    if (abs >= 1_000_000_000) {
      const b = (v / 1_000_000_000).toFixed(2).replace(/\.0+$/, "").replace(/(\.\d)0$/, "$1").replace(".", ",");
      return `${b}\u00a0млрд\u00a0₸`;
    }
    if (abs >= 1_000_000) {
      const m = (v / 1_000_000).toFixed(abs >= 10_000_000 ? 1 : 2).replace(/\.0+$/, "").replace(".", ",");
      return `${m}\u00a0млн\u00a0₸`;
    }
    if (abs >= 1_000) {
      return `${fmtNum(Math.round(v / 1_000))}\u00a0тыс.\u00a0₸`;
    }
    return `${fmtNum(v)}\u00a0₸`;
  };

  const fmtMoneyExact = (n) => `${fmtNum(n)}\u00a0₸`;

  function copyTextToClipboard(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      return navigator.clipboard.writeText(text).then(() => true).catch(() => fallbackCopy(text));
    }
    return Promise.resolve(fallbackCopy(text));
  }

  function fallbackCopy(text) {
    const prev = document.activeElement;
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    document.body.removeChild(ta);
    if (prev && typeof prev.focus === "function") {
      try { prev.focus(); } catch { /* ignore */ }
    }
    return ok;
  }

  const state = {
    tab: "day",
    actPeriod: "day",
    showAllActions: false,
    openDebtKey: null,
    dynPeriod: "day",
    selectedDynIdx: -1,
    oppBucket: "upcoming",
    oppGroup: "all",
    oppQuery: "",
    oppShowAll: false
  };

  // Выбираем непустую корзину возможностей по умолчанию
  if (!D.opportunities.buckets.upcoming.length) {
    if (D.opportunities.buckets.new.length) state.oppBucket = "new";
    else if (D.opportunities.buckets.inWork.length) state.oppBucket = "inWork";
    else state.oppBucket = "noNextAction";
  }

  // ---------- Freshness & Header ----------
  function renderFreshness() {
    const f = D.freshness;
    const nameEl = document.getElementById("hunterName");
    const dateEl = document.getElementById("hunterDate");
    const wdEl = document.getElementById("hunterWd");
    const absEl = document.getElementById("hunterAbsence");
    const freshEl = document.getElementById("hunterFreshLine");
    const fillEl = document.getElementById("monthFill");
    const liveEl = document.getElementById("live");
    const liveText = document.getElementById("liveText");

    if (nameEl) nameEl.textContent = D.viewer.name;
    if (dateEl) dateEl.textContent = f.dateLabel;
    if (wdEl) wdEl.textContent = f.wdLabel;
    if (fillEl) fillEl.style.width = `${Math.max(0, Math.min(100, f.monthFillPct || 0))}%`;

    if (absEl) {
      if (D.commercial.absenceNotice) {
        absEl.textContent = D.commercial.absenceNotice;
        absEl.hidden = false;
      } else {
        absEl.hidden = true;
      }
    }

    const parts = [`CRM: ${f.generatedAt}`];
    if (f.registerAsOf) parts.push(`ОП: ${f.registerAsOf}`);
    if (f.radarAsOf) parts.push(`Радар: ${f.radarAsOf}`);
    if (freshEl) freshEl.textContent = parts.join(" · ");

    if (liveEl && liveText) {
      liveText.textContent = `Обновлено ${f.generatedAt.replace(/\s*\(UTC\+5\)/, "")}`;
      const m = f.generatedAt.match(/(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})/);
      if (m) {
        const genMs = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00+05:00`);
        const ageMin = Math.floor((Date.now() - genMs) / 60000);
        liveEl.classList.toggle("stale", Number.isFinite(ageMin) && ageMin >= 90);
      }
    }
  }

  // ---------- Persistent Monthly Commercial Strip ----------
  function renderCommercialStrip() {
    const c = D.commercial;
    const strip = document.getElementById("commercialStrip");
    if (!strip) return;

    const fillPct = c.revenuePlan > 0 ? Math.min(100, Math.round((c.revenueFact / c.revenuePlan) * 100)) : 0;
    const paceTick = c.workDaysTotal > 0 ? Math.min(100, Math.round((c.workDaysDone / c.workDaysTotal) * 100)) : 0;

    strip.innerHTML = `
      <div class="hkpi is-${esc(c.paceCls)}">
        <span class="hkpi-label">Продажи · ${esc(c.monthLabel)}</span>
        <span class="hkpi-val">${esc(fmtMoney(c.revenueFact))}</span>
        <span class="hkpi-sub">
          <span>${c.revenuePlan > 0 ? `план ${esc(fmtMoney(c.revenuePlan))}` : "план в ОП не задан"}</span>
        </span>
        ${c.revenuePlan > 0 ? `<div class="hkpi-bar"><span class="${esc(c.paceCls)}" style="width:${fillPct}%"></span><b style="left:${paceTick}%" title="План на сегодня"></b></div>` : ""}
      </div>

      <div class="hkpi is-${c.planPct !== null && c.planPct >= 100 ? "good" : "idle"}">
        <span class="hkpi-label">Выполнение плана</span>
        <span class="hkpi-val ${c.planPct !== null && c.planPct >= 100 ? "good" : ""}">${c.planPct !== null ? `${c.planPct}%` : "—"}</span>
        <span class="hkpi-sub">
          <span>${c.remaining > 0 ? `осталось ${esc(fmtMoney(c.remaining))}` : c.revenuePlan > 0 ? "план закрыт" : "нет плана"}</span>
        </span>
      </div>

      <div class="hkpi is-${esc(c.paceCls)}">
        <span class="hkpi-label">Темп на дату</span>
        <span class="hkpi-val ${esc(c.paceCls)}">${c.pacePct !== null ? `${c.pacePct}%` : "—"}</span>
        <span class="hkpi-sub">
          <span>${esc(c.paceLabel)}</span>
          ${c.expectedToDate > 0 ? `<span class="mono">норма ${esc(fmtMoney(c.expectedToDate))}</span>` : ""}
        </span>
      </div>

      <div class="hkpi is-idle">
        <span class="hkpi-label">Договоры (месяц)</span>
        <span class="hkpi-val">${c.contractsFact} <span style="font-size:14px;font-weight:400;color:var(--ink-3)">/ ${c.contractsPlan}</span></span>
        <span class="hkpi-sub">
          <span>${esc(c.sourceLabel)}</span>
          ${c.partnerContracts > 0 ? `<span class="mono">+${c.partnerContracts} партн.</span>` : ""}
        </span>
      </div>
    `;
  }

  // ---------- Tab 1: Мой день ----------
  function renderCoachStrip() {
    const el = document.getElementById("coachStrip");
    if (!el) return;
    const c = D.commercial;
    el.className = `hunter-coach ${c.paceCls}`;
    el.innerHTML = `
      <div class="hunter-coach-main">${esc(c.coachLine)}</div>
      <div class="hunter-coach-sub">${esc(c.coachSub)}</div>
    `;
  }

  function renderActionCard(a) {
    const dealHref = safeHref(a.dealUrl);
    const portalHref = safeHref(a.portalUrl);
    const timerAttr = a.endAtIso ? ` data-hunter-timer="${esc(a.endAtIso)}"` : "";
    return `
      <article class="hact-card">
        <div class="hact-rail ${esc(a.severity)}" aria-hidden="true"></div>
        <div class="hact-body">
          <div class="hact-top">
            <span class="hact-cat ${esc(a.severity)}">${a.rank}. ${esc(a.categoryLabel)}</span>
            <span class="hact-due"${timerAttr}>${esc(a.dueLabel)}</span>
          </div>
          <div class="hact-title">${esc(a.title)}</div>
          <div class="hact-sub">
            <span>${esc(a.subtitle)}</span>
            ${a.amount > 0 ? `<span class="mono" style="font-weight:600;color:var(--ink)">${esc(fmtMoney(a.amount))}</span>` : ""}
          </div>
          <div class="hact-links">
            ${dealHref ? `<a class="hlink-btn hlink-btn--primary" href="${esc(dealHref)}" target="_blank" rel="noopener noreferrer">Открыть сделку ↗</a>` : ""}
            ${portalHref ? `<a class="hlink-btn" href="${esc(portalHref)}" target="_blank" rel="noopener noreferrer">${esc(a.portalLabel || "Портал ↗")} ↗</a>` : ""}
          </div>
        </div>
      </article>
    `;
  }

  function renderTopActions() {
    const meta = document.getElementById("topActionsMeta");
    const box = document.getElementById("topActionsList");
    if (!box) return;
    const total = D.day.totalActions;
    if (meta) meta.textContent = total > 0 ? `всего ${total}` : "всё чисто";

    if (total === 0) {
      box.innerHTML = `<div class="hunter-empty-good">Срочных действий на сегодня нет ✓</div>`;
      return;
    }

    const visible = state.showAllActions ? [...D.day.top3, ...D.day.moreActions] : D.day.top3;
    let html = `<div class="hact-list">${visible.map(renderActionCard).join("")}</div>`;
    if (D.day.moreActions.length > 0) {
      const label = state.showAllActions
        ? "Свернуть до Топ-3"
        : `Показать остальные действия (${D.day.moreActions.length})`;
      html += `<button type="button" class="btn hact-more-btn" id="toggleMoreActionsBtn">${esc(label)}</button>`;
    }
    box.innerHTML = html;

    const btn = document.getElementById("toggleMoreActionsBtn");
    if (btn) {
      btn.addEventListener("click", () => {
        state.showAllActions = !state.showAllActions;
        renderTopActions();
      });
    }
    updateLiveTimers();
  }

  function renderActivities() {
    const body = document.getElementById("activityBody");
    if (!body) return;
    const periodData = D.day.activities[state.actPeriod] || D.day.activities.day;

    const seg = document.getElementById("activityPeriodSeg");
    if (seg) {
      seg.querySelectorAll("button[data-ap]").forEach((btn) => {
        btn.setAttribute("aria-pressed", btn.getAttribute("data-ap") === state.actPeriod ? "true" : "false");
      });
    }

    const cardsHtml = periodData.metrics.map((m) => {
      if (m.key === "calls") {
        const attempts = m.attempts || 0;
        const okPct = attempts > 0 ? Math.min(100, Math.round((m.fact / attempts) * 100)) : 0;
        const missPct = attempts > 0 ? Math.max(0, 100 - okPct) : 0;
        return `
          <div class="hmet hmet--wide">
            <div class="hmet-head">
              <span class="hmet-name">${esc(m.label)}</span>
              <span class="hmet-status ${esc(m.cls)}">${esc(m.statusText)}</span>
            </div>
            <div class="hmet-num">${m.fact} <span>/ ${m.target}</span></div>
            <div class="hmet-sub">${attempts} попыток · ${m.answerRatePct ?? 0}% дозвон · ${m.durationMinutes ?? 0} мин</div>
            ${attempts > 0 ? `<div class="hcalls-bar" title="Дозвоны ${m.fact} из ${attempts} попыток"><span class="hcalls-ok" style="width:${okPct}%"></span><span class="hcalls-miss" style="width:${missPct}%"></span></div>` : ""}
          </div>
        `;
      }

      if (!m.tracked) {
        return `
          <div class="hmet hmet--muted">
            <div class="hmet-head">
              <span class="hmet-name">${esc(m.label)}</span>
              <span class="hmet-status idle">не подключено</span>
            </div>
            <div class="hmet-sub">${esc(m.untrackedReason || m.statusText)}</div>
          </div>
        `;
      }

      const subParts = [];
      if (m.amount && m.amount > 0) subParts.push(fmtMoney(m.amount));
      if (m.partnerContracts && m.partnerContracts > 0) subParts.push(`+${m.partnerContracts} партн.`);
      const wideCls = m.key === "contracts" ? " hmet--wide" : "";
      return `
        <div class="hmet${wideCls}">
          <div class="hmet-head">
            <span class="hmet-name">${esc(m.label)}</span>
            <span class="hmet-status ${esc(m.cls)}">${esc(m.statusText)}</span>
          </div>
          <div class="hmet-num">${m.fact} <span>/ ${m.target}</span></div>
          ${subParts.length ? `<div class="hmet-sub">${esc(subParts.join(" · "))}</div>` : ""}
        </div>
      `;
    }).join("");

    body.innerHTML = `<div class="hact-grid">${cardsHtml}</div>`;
  }

  function renderDebts() {
    const meta = document.getElementById("debtsMeta");
    const body = document.getElementById("debtsBody");
    if (!body) return;
    if (meta) meta.textContent = D.day.debtsTotal > 0 ? `всего ${D.day.debtsTotal}` : "чисто";

    if (D.day.debtsTotal === 0) {
      body.innerHTML = `<div class="hunter-empty-good">Долгов нет ✓</div>`;
      return;
    }

    const nonZero = D.day.debts.filter((b) => b.count > 0);
    const chipsHtml = nonZero.map((b) => {
      const open = state.openDebtKey === b.key;
      return `<button type="button" class="hdebt-chip ${esc(b.cls)}${open ? " is-open" : ""}" data-debt-key="${esc(b.key)}" aria-expanded="${open ? "true" : "false"}"><span>${esc(b.label)}</span><span class="cnt">${b.count}</span></button>`;
    }).join("");

    let drawerHtml = "";
    const activeBucket = nonZero.find((b) => b.key === state.openDebtKey);
    if (activeBucket) {
      const rowsHtml = activeBucket.items.map((it) => {
        const dealHref = safeHref(it.dealUrl);
        const portalHref = safeHref(it.portalUrl);
        return `
          <div class="hdebt-row">
            <div class="hdebt-row-main">
              <div class="hdebt-row-title">${esc(it.title)}</div>
              <div class="hdebt-row-sub">${esc(it.subtitle)}${it.amount ? ` · ${esc(fmtMoney(it.amount))}` : ""}</div>
            </div>
            <div class="hact-links">
              ${dealHref ? `<a class="hlink-btn" href="${esc(dealHref)}" target="_blank" rel="noopener noreferrer">Сделка ↗</a>` : ""}
              ${portalHref ? `<a class="hlink-btn" href="${esc(portalHref)}" target="_blank" rel="noopener noreferrer">План ↗</a>` : ""}
            </div>
          </div>
        `;
      }).join("");
      const over = activeBucket.overflow > 0 ? `<div class="hres-note">И ещё ${activeBucket.overflow} в Битрикс24.</div>` : "";
      drawerHtml = `<div class="hdebt-drawer">${rowsHtml}${over}</div>`;
    }

    body.innerHTML = `<div class="hdebt-chips">${chipsHtml}</div>${drawerHtml}`;
    body.querySelectorAll("button[data-debt-key]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.getAttribute("data-debt-key");
        state.openDebtKey = state.openDebtKey === key ? null : key;
        renderDebts();
      });
    });
  }

  // ---------- Tab 2: Мои результаты ----------
  function renderResultsMoney() {
    const c = D.commercial;
    const grid = document.getElementById("resultsMoneyGrid");
    const meta = document.getElementById("resSourceMeta");
    if (meta) meta.textContent = c.sourceLabel;
    if (!grid) return;

    const valStr = c.val !== null ? fmtMoney(c.val) : "—";
    const marginStr = c.marginPct !== null ? `${String(c.marginPct).replace(".", ",")}%` : "—";
    const bonusNote = c.rowsMissingVal > 0
      ? `Предварительный расчёт по реестру ОП (${c.sourceLabel}). По ${c.rowsMissingVal} сделкам вал ещё не внесён в ОП.`
      : `Предварительный расчёт по утверждённой мотивации из сверенного реестра ОП (${c.sourceLabel}).`;

    grid.innerHTML = `
      <div class="hres-cards">
        <div class="hkpi is-${esc(c.paceCls)}">
          <span class="hkpi-label">Продажи (факт / план)</span>
          <span class="hkpi-val">${esc(fmtMoney(c.revenueFact))}</span>
          <span class="hkpi-sub">${c.revenuePlan > 0 ? `из ${esc(fmtMoney(c.revenuePlan))} (${c.planPct ?? 0}%)` : "план не задан"}</span>
        </div>
        <div class="hkpi is-idle">
          <span class="hkpi-label">Договоры</span>
          <span class="hkpi-val">${c.contractsFact} <span style="font-size:14px;font-weight:400;color:var(--ink-3)">/ ${c.contractsPlan}</span></span>
          <span class="hkpi-sub">${c.partnerContracts > 0 ? `+${c.partnerContracts} партн. (${esc(fmtMoney(c.partnerSale))})` : "основные договоры"}</span>
        </div>
        <div class="hkpi is-idle">
          <span class="hkpi-label">Валовая прибыль</span>
          <span class="hkpi-val">${esc(valStr)}</span>
          <span class="hkpi-sub">${c.hasVal ? "из реестра ОП" : "колонка вала не заполнена"}</span>
        </div>
        <div class="hkpi is-${c.marginPct !== null ? (c.marginPct >= 15 ? "good" : c.marginPct >= 10 ? "warn" : "bad") : "idle"}">
          <span class="hkpi-label">Маржинальность</span>
          <span class="hkpi-val">${esc(marginStr)}</span>
          <span class="hkpi-sub">вал / выручка без НДС</span>
        </div>
        <div class="hkpi is-good">
          <span class="hkpi-label">Предвар. бонус МОП</span>
          <span class="hkpi-val good">${esc(fmtMoney(c.bonusMop))}</span>
          <span class="hkpi-sub">по колонке ОП</span>
        </div>
      </div>
      <div class="hres-note">${esc(bonusNote)}</div>
    `;
  }

  function getDynSeries() {
    if (state.dynPeriod === "week") {
      return D.results.weekly.map((w) => ({
        label: w.weekLabel,
        value: w.cumSale,
        periodSale: w.sale,
        contracts: w.contracts,
        calls: w.calls,
        planLine: 0,
        deals: w.deals
      }));
    }
    if (state.dynPeriod === "month") {
      return D.results.monthly.map((m) => ({
        label: m.label,
        value: m.sale,
        periodSale: m.sale,
        contracts: m.contracts,
        calls: 0,
        planLine: m.plan,
        deals: [],
        planPct: m.planPct,
        val: m.val,
        marginPct: m.marginPct
      }));
    }
    return D.results.daily.map((d) => ({
      label: d.label,
      value: d.cumSale,
      periodSale: d.sale,
      contracts: d.contracts,
      calls: d.calls,
      planLine: d.planLine,
      deals: d.deals
    }));
  }

  function renderResultsDynamics() {
    const chartEl = document.getElementById("resultsChart");
    const detailEl = document.getElementById("resultsDetail");
    const seg = document.getElementById("resultsDynSeg");
    if (seg) {
      seg.querySelectorAll("button[data-dp]").forEach((b) => {
        b.setAttribute("aria-pressed", b.getAttribute("data-dp") === state.dynPeriod ? "true" : "false");
      });
    }
    if (!chartEl || !detailEl) return;

    const series = getDynSeries();
    if (!series.length) {
      chartEl.innerHTML = `<div class="hres-note">Нет данных за выбранный период.</div>`;
      detailEl.innerHTML = `<div class="hres-note">Выберите период с данными.</div>`;
      return;
    }

    if (state.selectedDynIdx < 0 || state.selectedDynIdx >= series.length) {
      let pick = series.length - 1;
      for (let i = series.length - 1; i >= 0; i--) {
        if (series[i].deals.length > 0 || series[i].periodSale > 0) { pick = i; break; }
      }
      state.selectedDynIdx = pick;
    }

    const W = 560;
    const H = 200;
    const padL = 56;
    const padR = 16;
    const padT = 16;
    const padB = 28;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const maxVal = Math.max(
      1,
      ...series.map((s) => Math.max(s.value, s.planLine || 0))
    );

    const xOf = (i) => series.length === 1 ? padL + plotW / 2 : padL + (i / (series.length - 1)) * plotW;
    const yOf = (v) => padT + plotH - (v / maxVal) * plotH;

    let svgParts = [];
    // Горизонтальные сетки (0%, 50%, 100%)
    for (const frac of [0, 0.5, 1]) {
      const y = yOf(maxVal * frac);
      svgParts.push(`<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="var(--rule-2)" stroke-width="1"/>`);
      svgParts.push(`<text x="${padL - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-family="var(--mono)" font-size="10" fill="var(--ink-3)">${esc(fmtMoney(maxVal * frac))}</text>`);
    }

    if (state.dynPeriod === "month") {
      const barW = Math.max(18, Math.min(48, plotW / Math.max(1, series.length) - 10));
      series.forEach((pt, i) => {
        const cx = padL + ((i + 0.5) / series.length) * plotW;
        const y = yOf(pt.value);
        const h = Math.max(2, padT + plotH - y);
        const sel = i === state.selectedDynIdx;
        svgParts.push(`<rect class="hunter-chart-point" data-didx="${i}" x="${(cx - barW / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="4" fill="${sel ? "var(--good)" : "var(--ink)"}" opacity="${sel ? "1" : "0.78"}"/>`);
        if (pt.planLine > 0) {
          const py = yOf(pt.planLine);
          svgParts.push(`<line x1="${(cx - barW / 2 - 3).toFixed(1)}" y1="${py.toFixed(1)}" x2="${(cx + barW / 2 + 3).toFixed(1)}" y2="${py.toFixed(1)}" stroke="var(--bad)" stroke-width="1.5" stroke-dasharray="3 2"/>`);
        }
        svgParts.push(`<text x="${cx.toFixed(1)}" y="${H - 8}" text-anchor="middle" font-family="var(--mono)" font-size="10" fill="var(--ink-3)">${esc(pt.label)}</text>`);
      });
    } else {
      // Пунктирная линия плана (для дня)
      if (state.dynPeriod === "day" && series.some((s) => s.planLine > 0)) {
        const planPts = series.map((pt, i) => `${xOf(i).toFixed(1)},${yOf(pt.planLine).toFixed(1)}`).join(" ");
        svgParts.push(`<polyline fill="none" stroke="var(--ink-3)" stroke-width="1.5" stroke-dasharray="4 3" points="${planPts}"/>`);
      }
      const linePts = series.map((pt, i) => `${xOf(i).toFixed(1)},${yOf(pt.value).toFixed(1)}`).join(" ");
      svgParts.push(`<polyline fill="none" stroke="var(--ink)" stroke-width="2.2" points="${linePts}"/>`);

      const stepLabel = Math.max(1, Math.ceil(series.length / 6));
      series.forEach((pt, i) => {
        const cx = xOf(i);
        const cy = yOf(pt.value);
        const sel = i === state.selectedDynIdx;
        const r = sel ? 5.5 : pt.periodSale > 0 ? 4 : 2.5;
        svgParts.push(`<circle class="hunter-chart-point" data-didx="${i}" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r}" fill="${sel ? "var(--good)" : pt.periodSale > 0 ? "var(--ink)" : "var(--sheet)"}" stroke="var(--ink)" stroke-width="1.5"/>`);
        if (i === 0 || i === series.length - 1 || i % stepLabel === 0) {
          svgParts.push(`<text x="${cx.toFixed(1)}" y="${H - 8}" text-anchor="middle" font-family="var(--mono)" font-size="10" fill="var(--ink-3)">${esc(pt.label)}</text>`);
        }
      });
    }

    chartEl.innerHTML = `<svg class="hunter-chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="График накопительной динамики">${svgParts.join("")}</svg>`;
    chartEl.querySelectorAll("[data-didx]").forEach((el) => {
      el.addEventListener("click", () => {
        state.selectedDynIdx = Number(el.getAttribute("data-didx"));
        renderResultsDynamics();
      });
    });

    const cur = series[state.selectedDynIdx];
    const kpiParts = [`+${fmtMoney(cur.periodSale)}`, `дог.: ${cur.contracts}`];
    if (state.dynPeriod !== "month") kpiParts.push(`накоп.: ${fmtMoney(cur.value)}`);
    if (cur.calls > 0) kpiParts.push(`дозвоны: ${cur.calls}`);
    if (cur.planPct !== undefined && cur.planPct !== null) kpiParts.push(`план: ${cur.planPct}%`);
    if (cur.marginPct !== undefined && cur.marginPct !== null) kpiParts.push(`маржа: ${cur.marginPct}%`);

    let dealsHtml = "";
    if (cur.deals && cur.deals.length > 0) {
      dealsHtml = `<div class="hunter-detail-list">${cur.deals.map((d) => `
        <div class="hunter-detail-item">
          <div style="font-weight:600;color:var(--ink)">${esc(d.customer)}</div>
          <div style="color:var(--ink-2)">${esc(d.product)}</div>
          <div class="mono" style="margin-top:3px;color:var(--ink)">${esc(fmtMoneyExact(d.sale))}${d.val !== null ? ` · вал ${esc(fmtMoney(d.val))}` : ""}${d.bonusMop > 0 ? ` · бонус ${esc(fmtMoney(d.bonusMop))}` : ""}</div>
        </div>
      `).join("")}</div>`;
    } else if (state.dynPeriod === "month") {
      dealsHtml = `<div class="hres-note">Итог месяца: выручка ${esc(fmtMoney(cur.value))}${cur.planLine > 0 ? ` из ${esc(fmtMoney(cur.planLine))}` : ""}.</div>`;
    } else {
      dealsHtml = `<div class="hres-note">В выбранном периоде нет закрытых договоров в ОП. Нажмите на любую точку графика для расшифровки.</div>`;
    }

    detailEl.innerHTML = `
      <div class="hunter-detail-title">${esc(cur.label)}</div>
      <div class="hunter-detail-kpis">${esc(kpiParts.join(" · "))}</div>
      ${dealsHtml}
    `;
  }

  function renderChatReportAndRows() {
    const pre = document.getElementById("chatReportPre");
    if (pre) pre.textContent = D.results.chatReport;

    const tbl = document.getElementById("resRowsTable");
    if (tbl) {
      if (!D.results.rows.length) {
        tbl.innerHTML = `<div class="hres-note">За текущий месяц строк в реестре ОП пока нет.</div>`;
      } else {
        tbl.innerHTML = `
          <div class="hunter-table-wrap">
            <table class="hunter-table">
              <thead><tr><th>Контрагент</th><th>Товар</th><th class="num">Продажа</th><th class="num">Вал</th><th class="num">Бонус МОП</th></tr></thead>
              <tbody>
                ${D.results.rows.map((r) => `
                  <tr>
                    <td>${esc(r.customer)}${r.partner ? " <span class=\"hopp-badge\">партн.</span>" : ""}</td>
                    <td>${esc(r.product)}</td>
                    <td class="num">${esc(fmtMoneyExact(r.sale))}</td>
                    <td class="num">${r.val !== null ? esc(fmtMoneyExact(r.val)) : "—"}</td>
                    <td class="num">${esc(fmtMoneyExact(r.bonusMop))}</td>
                  </tr>
                `).join("")}
              </tbody>
            </table>
          </div>
        `;
      }
    }
  }

  // ---------- Tab 3: Мои возможности ----------
  const BUCKET_META = [
    { key: "upcoming", label: "Ближайшие сроки" },
    { key: "new", label: "Новые" },
    { key: "inWork", label: "В работе" },
    { key: "noNextAction", label: "Без след. шага" }
  ];

  function renderOpportunities() {
    const groupSeg = document.getElementById("oppGroupSeg");
    if (groupSeg) {
      groupSeg.hidden = !D.opportunities.hasKt;
      groupSeg.querySelectorAll("button[data-og]").forEach((b) => {
        b.setAttribute("aria-pressed", b.getAttribute("data-og") === state.oppGroup ? "true" : "false");
      });
    }

    const q = state.oppQuery.trim().toLowerCase();
    const filterList = (list) => list.filter((item) => {
      if (state.oppGroup !== "all" && item.productGroup && item.productGroup !== state.oppGroup) return false;
      if (!q) return true;
      return `${item.title} ${item.customer} ${item.customerBin || ""} ${item.planNumber || ""} ${item.lotNumber || ""}`.toLowerCase().includes(q);
    });

    const tabsEl = document.getElementById("oppBucketTabs");
    if (tabsEl) {
      tabsEl.innerHTML = BUCKET_META.map((bm) => {
        const items = filterList(D.opportunities.buckets[bm.key] || []);
        const sum = items.reduce((s, x) => s + (x.amount || 0), 0);
        const active = state.oppBucket === bm.key;
        return `<button type="button" class="hbucket-btn" role="tab" data-ob="${bm.key}" aria-selected="${active ? "true" : "false"}"><span>${esc(bm.label)}</span><span class="mono">${items.length}${sum > 0 ? ` · ${esc(fmtMoney(sum))}` : ""}</span></button>`;
      }).join("");
      tabsEl.querySelectorAll("button[data-ob]").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.oppBucket = btn.getAttribute("data-ob");
          state.oppShowAll = false;
          renderOpportunities();
        });
      });
    }

    const listEl = document.getElementById("oppList");
    if (!listEl) return;
    const activeItems = filterList(D.opportunities.buckets[state.oppBucket] || []);
    if (!activeItems.length) {
      listEl.innerHTML = `<div class="hres-note">В этой категории нет записей по текущему фильтру.</div>`;
      return;
    }

    const CAP = 10;
    const shown = state.oppShowAll ? activeItems : activeItems.slice(0, CAP);
    const rowsHtml = shown.map((it) => {
      const dealHref = safeHref(it.dealUrl);
      const portalHref = safeHref(it.portalUrl);
      const timerAttr = it.endAtIso ? ` data-hunter-timer="${esc(it.endAtIso)}"` : "";
      return `
        <div class="hopp-row">
          <div style="min-width:0">
            <div class="hopp-meta">
              <span class="hopp-badge">${esc(it.kindLabel)}</span>
              ${it.productGroup ? `<span class="hopp-badge">${esc(it.productGroup)}</span>` : ""}
              <span class="hopp-badge ${esc(it.statusCls)}"${timerAttr}>${esc(it.status)}</span>
              ${it.boughtFromUsBefore ? `<span class="hopp-badge good">покупал у нас</span>` : ""}
              ${it.deadlineLabel && it.deadlineLabel !== "—" ? `<span class="mono" style="font-size:11px;color:var(--ink-3)">${esc(it.deadlineLabel)}</span>` : ""}
            </div>
            <div class="hact-title">${esc(it.customer)}</div>
            <div style="font-size:12.5px;color:var(--ink-2)">${esc(it.title)}${it.planNumber ? ` · план ${esc(it.planNumber)}` : ""}${it.lotNumber ? ` · лот ${esc(it.lotNumber)}` : ""}</div>
          </div>
          <div class="hopp-right">
            <div class="hopp-sum">${esc(fmtMoney(it.amount))}</div>
            <div class="hact-links">
              ${dealHref ? `<a class="hlink-btn hlink-btn--primary" href="${esc(dealHref)}" target="_blank" rel="noopener noreferrer">Сделка ↗</a>` : ""}
              ${portalHref ? `<a class="hlink-btn" href="${esc(portalHref)}" target="_blank" rel="noopener noreferrer">${esc(it.portalLabel || "Портал")} ↗</a>` : ""}
            </div>
          </div>
        </div>
      `;
    }).join("");

    const moreBtn = activeItems.length > CAP
      ? `<button type="button" class="btn hact-more-btn" id="oppMoreBtn">${state.oppShowAll ? "Свернуть список" : `Показать ещё (${activeItems.length - CAP})`}</button>`
      : "";

    listEl.innerHTML = `<div class="hopp-list">${rowsHtml}</div>${moreBtn}`;
    const btn = document.getElementById("oppMoreBtn");
    if (btn) {
      btn.addEventListener("click", () => {
        state.oppShowAll = !state.oppShowAll;
        renderOpportunities();
      });
    }
    updateLiveTimers();
  }

  function renderOpportunitiesAnalytics() {
    const a = D.opportunities.analytics;
    const hint = document.getElementById("oppAnalyticsSummaryHint");
    const body = document.getElementById("oppAnalyticsBody");
    if (hint) {
      hint.textContent = a.coverageRatio !== null
        ? `пайплайн ${a.coverageRatio}× к остатку`
        : `${a.openPipelineCount} в работе`;
    }
    if (!body) return;

    const f = a.funnel;
    const monthsHtml = a.futureMonths.length
      ? a.futureMonths.map((m) => `<div class="hanal-row"><span>${esc(m.label)} (${m.count})</span><span class="mono">${esc(fmtMoney(m.sum))}</span></div>`).join("")
      : `<div class="hres-note">Нет открытых планов на будущие месяцы.</div>`;

    body.innerHTML = `
      <div class="hanal-box">
        <h3>Прогноз и обеспеченность</h3>
        <div style="font-size:12.5px;color:var(--ink-2)">${esc(a.forecastSummary)}</div>
        <div class="hanal-row"><span>Открытый пайплайн (${a.openPipelineCount})</span><span class="mono">${esc(fmtMoney(a.openPipelineSum))}</span></div>
        <div class="hanal-row"><span>Обеспеченность остатка</span><span class="mono">${esc(a.coverageLabel)}</span></div>
      </div>

      <div class="hanal-box">
        <h3>Конверсия моих планов</h3>
        <div class="hanal-row"><span>Планы → Лоты</span><span class="mono">${f.planToLotPct !== null ? `${f.planToLotPct}%` : "—"} (${f.lotsCount}/${f.plansCount})</span></div>
        <div class="hanal-row"><span>Лоты → Победы</span><span class="mono">${f.lotToWinPct !== null ? `${f.lotToWinPct}%` : "—"} (${f.wonCount}/${f.lotsCount})</span></div>
        <div class="hanal-row"><span>Сумма побед</span><span class="mono">${esc(fmtMoney(f.wonSum))}</span></div>
        ${f.isSmallSample ? `<div class="hres-note">Предварительно: решённых закупок меньше 10 (${f.decidedCount}).</div>` : ""}
      </div>

      <div class="hanal-box">
        <h3>Планы по будущим месяцам</h3>
        ${monthsHtml}
        <div class="hact-links" style="margin-top:8px">
          <a class="hlink-btn" href="./detail.html#radar-ip">Подробный Радар →</a>
          <a class="hlink-btn" href="./detail.html#plans-ip">Подробные Планы →</a>
          <a class="hlink-btn" href="./reg.html">Реестр ОП →</a>
        </div>
      </div>
    `;
  }

  // ---------- Live Countdown Timers ----------
  function updateLiveTimers() {
    const now = Date.now();
    document.querySelectorAll("[data-hunter-timer]").forEach((el) => {
      const iso = el.getAttribute("data-hunter-timer");
      if (!iso) return;
      const ms = Date.parse(iso);
      if (!Number.isFinite(ms)) return;
      const diffMin = Math.round((ms - now) / 60000);
      if (diffMin <= 0) { el.textContent = "Срок вышел"; return; }
      if (diffMin < 60) { el.textContent = `Осталось ${diffMin} мин`; return; }
      if (diffMin < 1440) {
        const h = Math.floor(diffMin / 60);
        const m = diffMin % 60;
        el.textContent = `Осталось ${h} ч ${m} м`;
        return;
      }
      el.textContent = `Осталось ${Math.ceil(diffMin / 1440)} дн.`;
    });
  }

  // ---------- Tab Routing ----------
  function setTab(tabName, pushHash) {
    const valid = tabName === "results" || tabName === "opportunities" ? tabName : "day";
    state.tab = valid;
    document.querySelectorAll(".hunter-nav a[data-htab]").forEach((a) => {
      a.classList.toggle("on", a.getAttribute("data-htab") === valid);
    });
    for (const id of ["day", "results", "opportunities"]) {
      const el = document.getElementById(`tab-${id}`);
      if (el) el.classList.toggle("on", id === valid);
    }
    if (pushHash && location.hash !== `#${valid}`) {
      try { history.replaceState(null, "", `#${valid}`); } catch { /* ignore */ }
    }
  }

  function syncTabFromHash() {
    const h = (location.hash || "").replace(/^#/, "").split("?")[0];
    if (h === "results") setTab("results", false);
    else if (h === "opportunities" || h.startsWith("radar") || h.startsWith("plans")) setTab("opportunities", false);
    else setTab("day", false);
  }

  // ---------- Quick Search Modal ----------
  function buildSearchIndex() {
    const out = [];
    for (const a of [...D.day.top3, ...D.day.moreActions]) {
      out.push({ tag: a.categoryLabel, title: a.title, sub: a.subtitle, amount: a.amount, href: safeHref(a.dealUrl) || safeHref(a.portalUrl) });
    }
    for (const key of ["upcoming", "new", "inWork", "noNextAction"]) {
      for (const it of D.opportunities.buckets[key] || []) {
        out.push({ tag: it.kindLabel, title: `${it.customer} — ${it.title}`, sub: `${it.planNumber || it.lotNumber || ""} ${it.status}`, amount: it.amount, href: safeHref(it.dealUrl) || safeHref(it.portalUrl) });
      }
    }
    for (const r of D.results.rows) {
      out.push({ tag: "Реестр ОП", title: `${r.customer} — ${r.product}`, sub: r.channel, amount: r.sale, href: null });
    }
    return out;
  }

  const searchIndex = buildSearchIndex();

  function wireEvents() {
    document.querySelectorAll(".hunter-nav a[data-htab]").forEach((a) => {
      a.addEventListener("click", (e) => {
        e.preventDefault();
        setTab(a.getAttribute("data-htab"), true);
      });
    });
    window.addEventListener("hashchange", syncTabFromHash);

    const actSeg = document.getElementById("activityPeriodSeg");
    if (actSeg) {
      actSeg.addEventListener("click", (e) => {
        const btn = e.target.closest("button[data-ap]");
        if (!btn) return;
        state.actPeriod = btn.getAttribute("data-ap");
        renderActivities();
      });
    }

    const dynSeg = document.getElementById("resultsDynSeg");
    if (dynSeg) {
      dynSeg.addEventListener("click", (e) => {
        const btn = e.target.closest("button[data-dp]");
        if (!btn) return;
        state.dynPeriod = btn.getAttribute("data-dp");
        state.selectedDynIdx = -1;
        renderResultsDynamics();
      });
    }

    const copyBtn = document.getElementById("copyReportBtn");
    const copyStatus = document.getElementById("copyStatus");
    if (copyBtn) {
      copyBtn.addEventListener("click", () => {
        copyTextToClipboard(D.results.chatReport).then((ok) => {
          if (copyStatus) {
            copyStatus.textContent = ok ? "Скопировано ✓" : "Не удалось скопировать — выделите текст";
            setTimeout(() => { if (copyStatus.textContent) copyStatus.textContent = ""; }, 3500);
          }
        });
      });
    }

    const oppGroupSeg = document.getElementById("oppGroupSeg");
    if (oppGroupSeg) {
      oppGroupSeg.addEventListener("click", (e) => {
        const btn = e.target.closest("button[data-og]");
        if (!btn) return;
        state.oppGroup = btn.getAttribute("data-og");
        state.oppShowAll = false;
        renderOpportunities();
      });
    }

    const oppSearch = document.getElementById("oppSearch");
    if (oppSearch) {
      oppSearch.addEventListener("input", () => {
        state.oppQuery = oppSearch.value;
        state.oppShowAll = false;
        renderOpportunities();
      });
    }

    const refreshBtn = document.getElementById("refreshBtn");
    if (refreshBtn) {
      refreshBtn.addEventListener("click", () => location.reload());
    }

    const modal = document.getElementById("searchModal");
    const searchBtn = document.getElementById("searchBtn");
    const searchInput = document.getElementById("quickSearchInput");
    const searchResults = document.getElementById("searchResults");

    const renderSearch = (qRaw) => {
      if (!searchResults) return;
      const q = (qRaw || "").trim().toLowerCase();
      const hits = q
        ? searchIndex.filter((x) => `${x.title} ${x.sub} ${x.tag}`.toLowerCase().includes(q)).slice(0, 12)
        : searchIndex.slice(0, 8);
      if (!hits.length) {
        searchResults.innerHTML = `<div class="hres-note" style="padding:12px">Ничего не найдено</div>`;
        return;
      }
      searchResults.innerHTML = hits.map((h) => {
        const inner = `<div style="display:flex;justify-content:space-between;gap:8px;align-items:center"><div><span class="hopp-badge">${esc(h.tag)}</span> <strong style="color:var(--ink)">${esc(h.title)}</strong></div>${h.amount ? `<span class="mono" style="white-space:nowrap">${esc(fmtMoney(h.amount))}</span>` : ""}</div>`;
        return h.href
          ? `<a class="hdebt-row" style="text-decoration:none" href="${esc(h.href)}" target="_blank" rel="noopener noreferrer">${inner}</a>`
          : `<div class="hdebt-row">${inner}</div>`;
      }).join("");
    };

    const openSearch = () => {
      if (!modal || typeof modal.showModal !== "function") return;
      modal.showModal();
      if (searchInput) { searchInput.value = ""; searchInput.focus(); }
      renderSearch("");
    };

    if (searchBtn) searchBtn.addEventListener("click", openSearch);
    if (searchInput) searchInput.addEventListener("input", () => renderSearch(searchInput.value));
    if (modal) {
      modal.addEventListener("click", (e) => { if (e.target === modal) modal.close(); });
    }

    document.addEventListener("keydown", (e) => {
      const tag = (e.target && e.target.tagName) || "";
      const typing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
      if ((e.key === "k" || e.key === "K") && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        openSearch();
        return;
      }
      if (typing) return;
      if (e.key === "/") {
        e.preventDefault();
        openSearch();
      } else if (state.tab === "day" && (e.key === "1" || e.key === "2" || e.key === "3")) {
        state.actPeriod = e.key === "1" ? "day" : e.key === "2" ? "week" : "month";
        renderActivities();
      }
    });
  }

  // ---------- Init ----------
  renderFreshness();
  renderCommercialStrip();
  renderCoachStrip();
  renderTopActions();
  renderActivities();
  renderDebts();
  renderResultsMoney();
  renderResultsDynamics();
  renderChatReportAndRows();
  renderOpportunities();
  renderOpportunitiesAnalytics();
  wireEvents();
  syncTabFromHash();
  setInterval(updateLiveTimers, 60000);
})();
