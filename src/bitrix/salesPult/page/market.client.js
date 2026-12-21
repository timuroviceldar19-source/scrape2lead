// Client-side rendering for "Рынок ИП" and "Рынок КТ" tabs
(function () {
  "use strict";

  const MONTHS = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь"];
  const MONTHS_S = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const nf0 = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });
  const nf1 = new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const NB = "\u00a0";
  const fmt = (n) => nf0.format(Math.round(n || 0));
  const mln = (n) => nf1.format((n || 0) / 1e6);
  const money = (n) => `${mln(n)}${NB}млн${NB}₸`;
  const pct = (x) => `${Math.round((x || 0) * 100)}%`;
  const pct1 = (x) => `${nf1.format((x || 0) * 100)}%`;
  const plural = (n, f) => {
    const a = Math.abs(n) % 100, b = a % 10;
    const w = a > 10 && a < 20 ? f[2] : b === 1 ? f[0] : b > 1 && b < 5 ? f[1] : f[2];
    return `${fmt(n)}${NB}${w}`;
  };
  const ddmm = (d) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
  // Из комплектов и мультимедийных систем на рынок идёт только стоимость панелей: подписи говорят об этом прямо.
  const PANEL_SHARE_KINDS = { "Учебные комплекты": ["Панели в учебных комплектах", "Комплект (панели)"], "Мультимедийные системы": ["Панели в мультимедийных системах", "Мультимедиа (панели)"] };
  const kindLabel = (kind, long = false) => PANEL_SHARE_KINDS[kind]?.[long ? 0 : 1] ?? kind;
  const formatMarketUpdatedAt = (raw) => {
    if (typeof raw !== "string") return "";
    const s = raw.trim();
    if (!s) return "";
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return ddmm(s);
    if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(s)) {
      if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
        const ms = Date.parse(s);
        if (!Number.isNaN(ms)) {
          const d = new Date(ms + 5 * 3600000).toISOString();
          return `${d.slice(8, 10)}.${d.slice(5, 7)} ${d.slice(11, 16)} (UTC+5)`;
        }
      }
      return `${s.slice(8, 10)}.${s.slice(5, 7)} ${s.slice(11, 16)} (UTC+5)`;
    }
    const ms = Date.parse(s);
    if (!Number.isNaN(ms)) {
      const d = new Date(ms + 5 * 3600000).toISOString();
      return `${d.slice(8, 10)}.${d.slice(5, 7)} ${d.slice(11, 16)} (UTC+5)`;
    }
    return s;
  };
  const short = (s, n = 70) => {
    s = String(s || "").replace(/\s+/g, " ").trim();
    return s.length > n ? s.slice(0, n - 1) + "…" : s;
  };
  const head = (idx, title, meta = "") => `<div class="block-head"><h2><span class="idx">${idx}</span>${title}</h2><span class="meta">${meta}</span></div>`;
  const bar = (w, cls = "", tick) => `<div class="hbar"><span class="${cls}" data-w="${Math.max(0, Math.min(100, w)).toFixed(1)}"></span>${tick != null ? `<i style="left:${Math.min(100, tick)}%"></i>` : ""}</div>`;
  const contractRow = (url, cls, cells) => /^https:\/\//.test(url || "")
    ? `<a class="r ${cls}" href="${esc(url)}" target="_blank" rel="noopener noreferrer" title="Открыть договор на портале госзакупок">${cells}</a>`
    : `<div class="r ${cls}">${cells}</div>`;
  const tooShort = (name, n) => short(String(name || "").replace(/^Товарищество с ограниченной ответственностью/i, "ТОО"), n);

  const ALL_PAGE_SIZE = 50;
  const contractCache = new Map();
  const allStates = {
    ip: { open: false, month: "", status: "idle", data: null, limit: ALL_PAGE_SIZE, reqId: 0, controller: null, pane: null, totalSummary: null },
    kt: { open: false, month: "", status: "idle", data: null, limit: ALL_PAGE_SIZE, reqId: 0, controller: null, pane: null, totalSummary: null }
  };

  function abortAllContractsRequest(st) {
    st.reqId += 1;
    if (st.controller) {
      try { st.controller.abort(); } catch {}
      st.controller = null;
    }
  }

  function isPaneHiddenTab(pane) {
    return Boolean(pane && pane.classList.contains("tab") && !pane.classList.contains("on"));
  }

  function renderAllContractsPanel(groupSlug) {
    const st = allStates[groupSlug];
    const pane = st.pane;
    if (!pane || !pane.isConnected) return;
    const toggleBtn = pane.querySelector("[data-market-all-toggle]");
    const panel = pane.querySelector(`#market-all-panel-${groupSlug}`);
    if (!toggleBtn || !panel) return;

    toggleBtn.setAttribute("aria-expanded", st.open ? "true" : "false");
    panel.hidden = !st.open;
    if (!st.open) {
      panel.innerHTML = "";
      return;
    }

    if (st.status === "loading") {
      panel.innerHTML = '<div class="market-all-state" role="status" aria-live="polite">Загрузка договоров…</div>';
      return;
    }
    if (st.status === "unavailable") {
      panel.innerHTML = '<div class="market-all-state" role="status">Доступен только краткий список: подробный перечень договоров за этот месяц недоступен (локальный файл или не выгружен).</div>';
      return;
    }
    if (st.status === "error") {
      panel.innerHTML = '<div class="market-all-state" role="alert"><span>Не удалось загрузить список договоров за месяц.</span><button type="button" class="btn market-all-retry" data-market-all-retry>Повторить</button></div>';
      return;
    }
    if (st.status !== "loaded" || !st.data) {
      panel.innerHTML = "";
      return;
    }

    const contracts = Array.isArray(st.data.contracts) ? st.data.contracts : [];
    if (contracts.length === 0) {
      panel.innerHTML = '<div class="market-all-state" role="status">Договоров за этот месяц нет</div>';
      return;
    }

    const shownCount = Math.min(st.limit, contracts.length);
    const listSum = contracts.reduce((acc, c) => acc + (c.sum || 0), 0);
    const summaryContracts = st.totalSummary?.contracts ?? contracts.length;
    const summarySum = st.totalSummary?.sum ?? listSum;
    const matchesSummary = contracts.length === summaryContracts && Math.abs(listSum - summarySum) < 1;
    const reconText = matchesSummary
      ? `Итого: ${plural(contracts.length, ["договор", "договора", "договоров"])} на ${money(listSum)} (совпадает со сводкой)`
      : `Итого в списке: ${plural(contracts.length, ["договор", "договора", "договоров"])} на ${money(listSum)} · в сводке: ${plural(summaryContracts, ["договор", "договора", "договоров"])} на ${money(summarySum)}`;

    const rowsHtml = contracts.slice(0, shownCount).map((c) => {
      const url = c.id ? `https://procurement.gov.kz/ru/egzcontract/cpublic/show/${encodeURIComponent(c.id)}` : "";
      return contractRow(
        url,
        c.us ? "us" : "",
        `<span class="num">${ddmm(c.date)}</span><span class="market-all-cust" title="${esc(c.customer)}">${esc(short(c.customer, 70))}</span><span class="market-all-supp" title="${esc(c.supplier)}">${esc(tooShort(c.supplier, 34))}</span><span>${esc(kindLabel(c.kind))}</span><span class="num">${fmt(c.qty)}</span><span class="num">${mln(c.sum)}${NB}млн</span><span class="dim">${esc(c.method)}</span>`
      );
    }).join("");

    const remaining = contracts.length - shownCount;
    const moreBtnHtml = remaining > 0
      ? `<button type="button" class="btn market-all-more" data-market-all-more>Показать ещё (${fmt(Math.min(ALL_PAGE_SIZE, remaining))} из ${fmt(remaining)})</button>`
      : "";
    const collapseBtnHtml = '<button type="button" class="btn market-all-collapse" data-market-all-collapse>Свернуть список</button>';

    panel.innerHTML = `<div class="market-all-summary"><span>Показано ${fmt(shownCount)} из ${fmt(contracts.length)}</span><span>${esc(reconText)}</span></div>
      <div class="rows market-all-rows" role="region" aria-label="Все договоры за месяц">
        <div class="r head"><span class="label">Дата</span><span class="label">Заказчик</span><span class="label">Поставщик</span><span class="label">Товар</span><span class="label">Шт</span><span class="label">Сумма</span><span class="label">Канал</span></div>
        ${rowsHtml}
      </div>
      <div class="market-all-footer">${moreBtnHtml}${collapseBtnHtml}</div>`;
  }

  async function loadMonthContracts(groupSlug) {
    const st = allStates[groupSlug];
    const pane = st.pane;
    const month = st.month;
    if (!pane || !pane.isConnected || !st.open || !validMonth(month) || isPaneHiddenTab(pane)) return;

    abortAllContractsRequest(st);
    const reqId = st.reqId;
    const cacheKey = `${groupSlug}:${month}`;

    if (contractCache.has(cacheKey)) {
      st.status = "loaded";
      st.data = contractCache.get(cacheKey);
      st.limit = ALL_PAGE_SIZE;
      renderAllContractsPanel(groupSlug);
      return;
    }

    if ((typeof location !== "undefined" && location.protocol === "file:") || typeof fetch !== "function") {
      st.status = "unavailable";
      st.data = null;
      renderAllContractsPanel(groupSlug);
      return;
    }

    const controller = typeof AbortController === "function" ? new AbortController() : null;
    st.controller = controller;
    st.status = "loading";
    st.data = null;
    renderAllContractsPanel(groupSlug);

    try {
      const path = typeof location !== "undefined" ? location.pathname : "";
      const base = /\/market\/$/.test(path) ? "../market/" : "./market/";
      const url = `${base}${groupSlug}/${encodeURIComponent(month)}.json`;
      const res = await fetch(url, controller ? { signal: controller.signal, credentials: "same-origin" } : { credentials: "same-origin" });

      if (st.reqId !== reqId || !st.open || st.month !== month || !pane.isConnected || isPaneHiddenTab(pane)) {
        return;
      }

      if (res.status === 404) {
        st.controller = null;
        st.status = "unavailable";
        st.data = null;
        renderAllContractsPanel(groupSlug);
        return;
      }

      if (!res.ok) {
        st.controller = null;
        st.status = "error";
        st.data = null;
        renderAllContractsPanel(groupSlug);
        return;
      }

      const payload = await res.json();
      if (st.reqId !== reqId || !st.open || st.month !== month || !pane.isConnected || isPaneHiddenTab(pane)) {
        return;
      }

      if (!payload || !Array.isArray(payload.contracts)) {
        st.controller = null;
        st.status = "error";
        st.data = null;
        renderAllContractsPanel(groupSlug);
        return;
      }

      st.controller = null;
      contractCache.set(cacheKey, payload);
      st.status = "loaded";
      st.data = payload;
      st.limit = ALL_PAGE_SIZE;
      renderAllContractsPanel(groupSlug);
    } catch (err) {
      if (err && err.name === "AbortError") return;
      if (st.reqId !== reqId || !st.open || st.month !== month || !pane.isConnected || isPaneHiddenTab(pane)) {
        return;
      }
      st.controller = null;
      st.status = "error";
      st.data = null;
      renderAllContractsPanel(groupSlug);
    }
  }

  function closeAllContracts(groupSlug, restoreFocus) {
    const st = allStates[groupSlug];
    st.open = false;
    abortAllContractsRequest(st);
    st.status = "idle";
    renderAllContractsPanel(groupSlug);
    if (restoreFocus) {
      st.pane?.querySelector("[data-market-all-toggle]")?.focus({ preventScroll: true });
    }
  }

  function ensurePaneLifecycle(groupSlug, pane) {
    if (pane.__marketAllWired) return;
    pane.__marketAllWired = true;
    const st = allStates[groupSlug];

    if (typeof MutationObserver === "function" && pane.classList.contains("tab")) {
      const observer = new MutationObserver(() => {
        if (!pane.classList.contains("on")) {
          abortAllContractsRequest(st);
          if (st.status === "loading") {
            st.status = "idle";
            renderAllContractsPanel(groupSlug);
          }
        } else if (st.open && st.status === "idle") {
          void loadMonthContracts(groupSlug);
        }
      });
      observer.observe(pane, { attributes: true, attributeFilter: ["class"] });
    }

    pane.addEventListener("click", (e) => {
      const toggleBtn = e.target.closest("[data-market-all-toggle]");
      if (toggleBtn) {
        if (st.open) {
          closeAllContracts(groupSlug, true);
        } else {
          st.open = true;
          void loadMonthContracts(groupSlug);
        }
        return;
      }
      if (e.target.closest("[data-market-all-collapse]")) {
        closeAllContracts(groupSlug, true);
        return;
      }
      if (e.target.closest("[data-market-all-retry]")) {
        void loadMonthContracts(groupSlug);
        pane.querySelector("[data-market-all-toggle]")?.focus({ preventScroll: true });
        return;
      }
      if (e.target.closest("[data-market-all-more]")) {
        st.limit += ALL_PAGE_SIZE;
        renderAllContractsPanel(groupSlug);
        const nextMore = pane.querySelector("[data-market-all-more]");
        if (nextMore) {
          nextMore.focus({ preventScroll: true });
        } else {
          pane.querySelector("[data-market-all-collapse]")?.focus({ preventScroll: true });
        }
      }
    });

    pane.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || !st.open) return;
      const section = pane.querySelector("[data-market-all-section]");
      if (!section) return;
      if (section.contains(document.activeElement) || document.activeElement === document.body) {
        e.preventDefault();
        closeAllContracts(groupSlug, true);
      }
    });
  }

  const validMonth = (month) => typeof month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
  window.__marketMonths = function (groupView) {
    if (!groupView) return [];
    return [...new Set([groupView.month, ...(groupView.months || []).map(m => m.m),
      ...Object.keys(groupView.monthViews || {})].filter(validMonth))].sort();
  };

  window.__marketViewForMonth = function (groupView, monthKey) {
    if (!groupView) return null;
    if (!validMonth(monthKey)) return groupView;
    if (groupView.monthViews && Object.prototype.hasOwnProperty.call(groupView.monthViews, monthKey)) {
      return { ...groupView, ...groupView.monthViews[monthKey], months: groupView.months, monthViews: groupView.monthViews };
    }
    if (monthKey === groupView.month) return groupView;
    const item = (groupView.months || []).find(m => m.m === monthKey);
    if (!item) return groupView;
    return {
      group: groupView.group, month: item.m,
      total: { sum: item.sum, contracts: item.contracts, qty: 0, suppliers: 0, customers: 0 },
      us: { sum: item.us, contracts: 0, qty: 0, rank: 0, share: item.sum > 0 ? item.us / item.sum : 0 },
      prev: { sum: 0, contracts: 0, toDay: "" }, othersSum: 0,
      suppliers: [], methods: [], kinds: [], lost: [], customers: [],
      months: groupView.months, ourCompanies: groupView.ourCompanies, legacySummary: true
    };
  };

  window.__renderMarketTab = function (key, MK, el, selectedMonth) {
    if (!el) return;
    const isIp = key === "ip" || key === "ИП";
    const groupSlug = isIp ? "ip" : "kt";
    const otherSlug = isIp ? "kt" : "ip";
    abortAllContractsRequest(allStates[otherSlug]);
    if (allStates[otherSlug].status === "loading") {
      allStates[otherSlug].status = "idle";
      renderAllContractsPanel(otherSlug);
    }

    const baseView = isIp ? MK?.ip : MK?.kt;
    const V = window.__marketViewForMonth(baseView, selectedMonth);
    if (!V) {
      abortAllContractsRequest(allStates[groupSlug]);
      allStates[groupSlug].open = false;
      allStates[groupSlug].status = "idle";
      allStates[groupSlug].data = null;
      el.innerHTML = `<section class="block"><p class="lead">${esc(MK?.error || "Данные рынка ещё собираются.")}</p></section>`;
      return;
    }

    const st = allStates[groupSlug];
    if (st.month !== V.month) {
      abortAllContractsRequest(st);
      st.month = V.month;
      st.limit = ALL_PAGE_SIZE;
      st.data = null;
      st.status = "idle";
    }
    st.pane = el;
    st.totalSummary = { contracts: V.total?.contracts ?? 0, sum: V.total?.sum ?? 0 };
    ensurePaneLifecycle(groupSlug, el);

    const title = isIp ? "интерактивных панелей и учебного оборудования" : "компьютерной техники";
    const M = Number(V.month.slice(5, 7));
    const delta = V.prev.sum ? V.total.sum / V.prev.sum - 1 : 0;
    const second = V.suppliers.find((x) => !x.us) ?? { name: "—", sum: 0 };
    const leader = V.suppliers[0] ?? { name: "—", sum: 0 };
    const verdict = V.us.rank === 1
      ? `Мы первые: <b>${money(V.us.sum)}</b>, у второго места (${esc(short(second.name, 40))}) ${money(second.sum)}.`
      : `Мы на <b>${V.us.rank || "—"}-м месте</b> с ${money(V.us.sum)}. Лидер — ${esc(short(leader.name, 40))}: ${money(leader.sum)}, это ${pct1(V.total.sum ? leader.sum / V.total.sum : 0)} рынка.`;

    const upd = formatMarketUpdatedAt(MK?.updatedAt);
    const isStale = Boolean(MK?.stale);
    const freshnessHtml = isStale
      ? (upd
          ? `<div class="note-warn">Данные рынка не обновлены с ${esc(upd)}</div>`
          : `<div class="note-warn">Данные рынка устарели · Дата обновления неизвестна</div>`)
      : (upd
          ? `<div class="source-freshness">Данные рынка обновлены ${esc(upd)}</div>`
          : `<div class="source-freshness is-unknown">Дата обновления неизвестна</div>`);

    const roundedDelta = Math.round(delta * 100);
    const deltaText = roundedDelta === 0 ? "0%" : `${roundedDelta > 0 ? "+" : "−"}${Math.abs(roundedDelta)}%`;
    const deltaCls = roundedDelta === 0 ? "" : (roundedDelta > 0 ? "good" : "bad");

    const kitsSum = (V.kinds || []).filter(k => k.kind in PANEL_SHARE_KINDS).reduce((sum, k) => sum + k.sum, 0);
    const scopeHtml = isIp && !V.legacySummary
      ? `<p class="market-scope">Отдельные панели и доски: <b>${mln(V.total.sum - kitsSum)}${NB}млн${NB}₸</b><br>Панели внутри учебных комплектов и мультимедийных систем: <b>${mln(kitsSum)}${NB}млн${NB}₸</b> (только стоимость панелей, не весь договор)</p>`
      : "";
    const pending = isIp ? MK?.educationPending?.[V.month] : null;
    const pendingHtml = pending?.contracts > 0
      ? `<details class="education-pending"><summary>На проверке: ${plural(pending.contracts, ["договор", "договора", "договоров"])} на ${mln(pending.sum)}${NB}млн${NB}₸, в суммы не входят</summary><ul>${pending.ids.map(id => `<li><a href="https://procurement.gov.kz/ru/egzcontract/cpublic/show/${esc(id)}" target="_blank" rel="noopener noreferrer">Договор ${esc(id)}</a></li>`).join("")}</ul></details>`
      : "";
    const ytdHtml = V.ytd
      ? `<div class="ytd-box" style="margin-top: 20px; padding-top: 14px; border-top: 1px solid var(--rule-2);">
          <span class="label" style="display:block;margin-bottom:8px;">С января по ${MONTHS[M - 1]} ${V.month.slice(0, 4)} года</span>
          <div class="readout" style="border:0;padding:0;">
            <div><span class="label">Доля F3 и партнёров</span><div class="v">${pct1(V.ytd.share)}<small> · ${mln(V.ytd.sum)}${NB}млн</small></div></div>
            <div><span class="label">Место F3 и партнёров</span><div class="v">${V.ytd.rank || "—"}<small> из ${V.ytd.totalSuppliers}</small></div></div>
            <div><span class="label">Договоры компаний с начала года</span><div class="v" style="font-size:12px;line-height:1.4;margin-top:4px;">${V.ytd.companies.map((c) => `<div><b>${esc(c.name)}:</b> договоры на ${mln(c.sum)}${NB}млн${NB}₸ <span class="dim">— ${pct1(c.share)} всего рынка</span></div>`).join("")}</div></div>
          </div>
        </div>`
      : "";

    const moreContracts = (x, list) => {
      const rest = x.contracts - list.length;
      return rest > 0 ? `<p class="more">и ещё ${plural(rest, ["договор", "договора", "договоров"])} поменьше</p>` : "";
    };

    // A supplier row opens the supplier's contracts: whom it sold to; the F3 row also shows which of our companies signed.
    const supplierCells = (x, i) => `<span class="rk">${i + 1}</span><span class="nm" title="${esc(x.name + (x.details ? ` (${x.details})` : ""))}"><span>${esc(tooShort(x.name, 44))}</span>${x.details ? `<span class="dim" style="display:block;font-size:10px;line-height:1.2;margin-top:2px;">${esc(x.details)}</span>` : ""}</span>${bar(V.suppliers[0]?.sum ? x.sum / V.suppliers[0].sum * 100 : 0, x.us ? "ink" : "")}<span class="num">${mln(x.sum)}${NB}млн</span><span class="num">${x.contracts}</span>`;
    const supplierContracts = (x) => {
      const list = x.contractList || [];
      return `<div class="cust-list rows">${list.map((c) => contractRow(c.url, c.us ? "us" : "", `<span class="num">${ddmm(c.date)}</span><span class="cust" title="${esc(c.customer)}">${esc(short(c.customer, 90))}<span class="dim sub">${esc(x.us ? `${tooShort(c.supplier, 30)} · ${kindLabel(c.kind)}` : kindLabel(c.kind))}</span></span><span class="num">${fmt(c.qty)}${NB}шт</span><span class="num">${mln(c.sum)}${NB}млн</span>`)).join("")}${moreContracts(x, list)}</div>`;
    };
    const supplierRow = (x, i) => (x.contractList || []).length
      ? `<details class="cust-d"><summary class="r${x.us ? " us" : ""}">${supplierCells(x, i)}</summary>${supplierContracts(x)}</details>`
      : `<div class="r${x.us ? " us" : ""}">${supplierCells(x, i)}</div>`;

    let s = `${freshnessHtml}${V.legacySummary ? `<p class="note-warn">Доступна сводка месяца. Детальная разбивка появится после обновления кэша.</p>` : ""}<section class="block reveal">${head("01", `Рынок ${title} · ${MONTHS[M - 1]}`, "госзакупки, все каналы · без НДС · нажмите на поставщика, чтобы увидеть договоры")}
    <div class="hero"><div>
      <span class="label">Объём рынка</span>
      <div class="hero-num"><span class="big">${fmt(V.total.sum / 1e6)}</span><span class="of">млн${NB}₸</span></div>
      <div class="hero-amt">${plural(V.total.contracts, ["договор", "договора", "договоров"])} <span class="muted">· ${plural(V.total.suppliers, ["поставщик", "поставщика", "поставщиков"])}</span></div>
      ${scopeHtml}
      ${pendingHtml}
      <div class="readout">
        <div><span class="label">Доля F3 и партнёров</span><div class="v">${pct1(V.us.share)}<small> · ${mln(V.us.sum)}${NB}млн</small></div></div>
        <div><span class="label">Место F3 и партнёров</span><div class="v">${V.us.rank || "—"}<small> из ${V.total.suppliers}</small></div></div>
        <div><span class="label">К 1–${Number(V.prev.toDay)} ${MONTHS_S[M >= 2 ? M - 2 : 11]}</span><div class="v ${deltaCls}">${deltaText}<small> рынок</small></div></div>
      </div>
      <p class="verdict">${verdict}</p>
      ${ytdHtml}
    </div><div><div class="share rows"><div class="r head"><span></span><span class="label">Поставщик</span><span class="label">Доля рынка</span><span class="label">Сумма</span><span class="label">Дог.</span></div>
      ${V.suppliers.slice(0, 10).map(supplierRow).join("")}
      <div class="r"><span></span><span class="dim">Остальные ${Math.max(0, V.total.suppliers - 10)}</span><span></span><span class="num">${mln(V.othersSum + V.suppliers.slice(10).reduce((a, x) => a + x.sum, 0))}${NB}млн</span><span></span></div>
    </div></div></div></section>`;

    // 02 По месяцам
    const months = (V.months || []).slice(-12);
    const mMax = months.length ? Math.max(...months.map((m) => m.sum)) : 1;
    const latestMonth = MK?.asOf ? MK.asOf.slice(0, 7) : baseView.month;
    const currentView = window.__marketViewForMonth(baseView, latestMonth);
    const toDayNum = currentView?.month === latestMonth && currentView.prev?.toDay ? Number(currentView.prev.toDay) : null;
    const firstOurMonth = months.find((m) => m.us > 0)?.m;
    const firstMonthWithUsNote = (firstOurMonth && months.length > 0 && firstOurMonth > months[0]?.m)
      ? `<p class="note-src" style="margin-top: 6px; font-size: 11px;">* До ${MONTHS[Number(firstOurMonth.slice(5)) - 1]} ${firstOurMonth.slice(0, 4)} года договоров F3 и партнёров на портале госзакупок нет.</p>`
      : "";
    const incompleteMonthNote = toDayNum
      ? `<p class="note-src mobile-note" style="margin-top: 6px; font-size: 11px;">* Данные за текущий месяц по ${toDayNum}-е число.</p>`
      : "";

    const ourCompanies = V.ourCompanies || [];
    const unitLabel = isIp ? `млн${NB}₸` : `<span class="desktop">млн${NB}₸</span><span class="mobile">млрд${NB}₸</span>`;
    const darkLabel = ourCompanies.length > 1
      ? `${ourCompanies.map((c) => esc(c.name)).join(" и ")} тёмным`
      : "наша часть тёмным";
    const metaUnits = `весь рынок · ${darkLabel} · ${unitLabel}`;

    const legendHtml = ourCompanies.length > 0
      ? `<div class="legend" style="margin-top: 14px;">
          ${ourCompanies.map((c, i) => `<span><i class="sq our-${i}"></i>${esc(c.name)}</span>`).join("")}
          <span><i class="sq other"></i>остальной рынок</span>
        </div>`
      : "";

    s += `<section class="block reveal">${head("02", "По месяцам", metaUnits)}
    <div class="months">${months.map((m) => {
      const desktopLab = fmt(m.sum / 1e6);
      const mobileLab = !isIp ? nf1.format(m.sum / 1e9) : desktopLab;
      let cumBottom = 0;
      const bars = (m.ourCompanies && m.ourCompanies.length > 0)
        ? m.ourCompanies.map((c, i) => {
            const hPct = m.sum > 0 ? (c.sum / m.sum * 100) : 0;
            const bPct = cumBottom;
            cumBottom += hPct;
            const cSlug = c.name.toLowerCase().replace(/[^a-z0-9а-яё]+/g, "-");
            return `<div class="our our-${i} our-${cSlug}" data-company="${esc(c.name)}" data-h="${hPct.toFixed(1)}" style="bottom:${bPct.toFixed(1)}%" title="${esc(c.name)}: ${money(c.sum)}"></div>`;
          }).join("")
        : `<div class="our" data-h="${(m.sum ? m.us / m.sum * 100 : 0).toFixed(1)}"></div>`;
      return `<div class="col" role="button" tabindex="0" aria-current="${m.m === V.month}" data-m="${esc(m.m)}" title="${MONTHS[Number(m.m.slice(5)) - 1]}: рынок ${money(m.sum)}, мы ${money(m.us)}"><div class="tot" data-h="${(m.sum / mMax * 100).toFixed(1)}"><span class="lab"><span class="desktop">${desktopLab}</span><span class="mobile">${mobileLab}</span></span>${bars}</div></div>`;
    }).join("")}</div>
    <div class="mlabels">${months.map((m) => {
      const isCurrent = m.m === latestMonth;
      const mIdx = Number(m.m.slice(5)) - 1;
      const desktopName = isCurrent && toDayNum ? `${MONTHS_S[mIdx]} · по ${toDayNum}` : MONTHS_S[mIdx];
      const mobileName = isCurrent && toDayNum ? `${MONTHS_S[mIdx]}*` : MONTHS_S[mIdx];
      const mPct = pct(m.sum ? m.us / m.sum : 0);
      return `<span role="button" tabindex="0" data-m="${esc(m.m)}" aria-current="${m.m === V.month}"><span class="m-name"><span class="desktop">${desktopName}</span><span class="mobile">${mobileName}</span></span><span class="m-pct">${mPct}</span></span>`;
    }).join("")}</div>
    ${legendHtml}
    ${incompleteMonthNote}${firstMonthWithUsNote}</section>`;

    // 03 Каналы и цены
    const big = V.methods[0] ?? { name: "—", sum: 0, us: 0 };
    const best = [...V.methods].filter((x) => x.sum > V.total.sum * 0.05).sort((x, y) => (y.us / y.sum) - (x.us / x.sum))[0] ?? big;
    const chLead = big === best
      ? `Больше всего денег в канале «${esc(big.name)}»: ${money(big.sum)}, и здесь же наша самая большая доля — ${pct(big.sum ? big.us / big.sum : 0)}.`
      : `Больше всего денег в канале «${esc(big.name)}»: ${money(big.sum)}, наша доля там <b>${pct(big.sum ? big.us / big.sum : 0)}</b>. Сильнее всего мы в канале «${esc(best.name)}»: ${pct(best.sum ? best.us / best.sum : 0)}.`;

    s += `<section class="block reveal">${head("03", "Каналы и цены", `${MONTHS[M - 1]}`)}<p class="lead">${chLead}</p><div class="two">
    <div><div class="sub-h"><h3>Как покупают</h3><span class="label">рынок · наша доля</span></div><div class="meth rows">
      ${V.methods.map((x) => `<div class="r"><span>${esc(x.name)} <span class="dim">${x.contracts}</span></span>${bar(V.methods[0]?.sum ? x.sum / V.methods[0].sum * 100 : 0, "", null)}<span class="num">${mln(x.sum)}${NB}млн</span><span class="num">${pct(x.sum ? x.us / x.sum : 0)}</span></div>`).join("")}</div></div>
    <div><div class="sub-h"><h3>Цена за штуку</h3><span class="label">полоса — средние 50% рынка, ● — наша</span></div><div class="price rows">
      ${V.kinds.map((k) => {
        const hi = Math.max(k.p75, k.usMed || 0) * 1.15 || 1;
        const X = (v) => (v / hi * 100).toFixed(1);
        return `<div class="r"><span>${esc(kindLabel(k.kind, true))} <span class="dim">${plural(Math.round(k.qty), ["шт", "шт", "шт"])}</span></span><div class="range"><span class="ax"></span><span class="iqr" style="left:${X(k.p25)}%;width:${(Number(X(k.p75)) - Number(X(k.p25))).toFixed(1)}%"></span><span class="med" style="left:${X(k.med)}%"></span>${k.usMed ? `<span class="usm" style="left:${X(k.usMed)}%"></span>` : ""}</div><span class="num">${fmt(k.med)}${NB}<span class="dim">₸${NB}рынок</span></span><span class="num">${k.usMed ? fmt(k.usMed) : "—"}${NB}<span class="dim">₸${NB}мы</span></span></div>`;
      }).join("")}</div></div>
  </div></section>`;

    // 04 Крупные договоры не у нас
    s += `<section class="block reveal">${head("04", "Крупные договоры не у нас", `${MONTHS[M - 1]} · топ-10 по сумме · строка открывает договор`)}<div class="lost rows">
    <div class="r head"><span class="label">Дата</span><span class="label">Заказчик</span><span class="label">Поставщик</span><span class="label">Товар</span><span class="label">Шт</span><span class="label">Сумма</span><span class="label">Канал</span></div>
    ${V.lost.map((x) => contractRow(x.url, "", `<span class="num">${ddmm(x.date)}</span><span class="cust" title="${esc(x.customer)}">${esc(short(x.customer, 70))}</span><span class="cust" title="${esc(x.supplier)}">${esc(tooShort(x.supplier, 34))}</span><span>${esc(kindLabel(x.kind))}</span><span class="num">${fmt(x.qty)}</span><span class="num">${mln(x.sum)}${NB}млн</span><span class="dim">${esc(x.method)}</span>`)).join("")}</div></section>`;

    // 05 Крупнейшие заказчики
    // A customer row opens the list of the customer's contracts; each one links to the portal.
    const customerCells = (x) => `<span class="cust" title="${esc(x.name)}">${esc(short(x.name, 100))}</span><span class="num">${mln(x.sum)}${NB}млн</span><span class="num">${x.contracts}</span><div>${bar(x.sum ? x.us / x.sum * 100 : 0, "ink")}<span class="dim">${x.us ? money(x.us) : "ничего"}</span></div>`;
    const customerContracts = (x) => {
      const list = x.contractList || [];
      return `<div class="cust-list rows">${list.map((c) => contractRow(c.url, c.us ? "us" : "", `<span class="num">${ddmm(c.date)}</span><span class="cust" title="${esc(c.supplier)}">${esc(tooShort(c.supplier, 60))}</span><span>${esc(kindLabel(c.kind))}</span><span class="num">${fmt(c.qty)}${NB}шт</span><span class="num">${mln(c.sum)}${NB}млн</span>`)).join("")}${moreContracts(x, list)}</div>`;
    };
    s += `<section class="block reveal">${head("05", "Крупнейшие заказчики", `${MONTHS[M - 1]} · наша доля у каждого · нажмите, чтобы увидеть договоры`)}<div class="cust rows">
    <div class="r head"><span class="label">Заказчик</span><span class="label">Купил</span><span class="label">Дог.</span><span class="label">У нас</span></div>
    ${V.customers.map((x) => (x.contractList || []).length
      ? `<details class="cust-d"><summary class="r">${customerCells(x)}</summary>${customerContracts(x)}</details>`
      : `<div class="r">${customerCells(x)}</div>`).join("")}</div>
    <p class="note-src">Договоры госзакупок по дате подписания, все способы закупки, включая электронный магазин. Суммы позиций без НДС. Расторгнутые и заменённые доп. соглашением версии не считаются. ${isIp ? "Коды ЕНС ТРУ: 262030.100.000021 панель интерактивная, 262030.100.000043 доска интерактивная, 279020.100.* панель жидкокристаллическая, только если в описании позиции сказано «интерактивная»; Учебные комплекты (329959.900.000019) и мультимедийные системы (262030.100.000011/13) считаются только стоимостью панелей внутри: число панелей и диагональ — из документов закупки, цена — медиана отдельных договоров на панели той же диагонали за то же полугодие, но не больше суммы договора. Комплекты и системы без интерактивной панели не считаются." : "Коды ЕНС ТРУ: компьютеры 262013.000.000011/12, системные блоки 262040.000.000267/268, ноутбуки 262011.100.*, МФУ 262018.900.*, принтеры 262016.300.000015–19, мониторы 262017.100.*."}</p></section>`;

    const panelId = `market-all-panel-${groupSlug}`;
    s += `<section class="block reveal market-all-block" data-market-all-section="${groupSlug}">
      ${head("06", "Все договоры за месяц", `${MONTHS[M - 1]} · ${plural(V.total.contracts, ["договор", "договора", "договоров"])}`)}
      <div class="market-all-actions">
        <button type="button" class="btn market-all-toggle" data-market-all-toggle aria-expanded="${st.open ? "true" : "false"}" aria-controls="${panelId}">Все договоры за месяц</button>
      </div>
      <div id="${panelId}" class="market-all-panel" ${st.open ? "" : "hidden"}></div>
    </section>`;

    el.innerHTML = s;
    el.querySelectorAll("[data-h]").forEach((b) => { b.style.height = b.dataset.h + "%"; });
    el.querySelectorAll("[data-w]").forEach((b) => { b.style.width = b.dataset.w + "%"; });
    if (st.open) {
      if (st.status === "loaded" && st.data) {
        renderAllContractsPanel(groupSlug);
      } else {
        void loadMonthContracts(groupSlug);
      }
    }
  };
})();
