// Bootstrap runner for standalone market.html
(function () {
  "use strict";

  const P = typeof PAYLOAD !== "undefined" && PAYLOAD ? PAYLOAD : {};
  const MK = P.market || {};
  const MONTHS = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] || c));
  const ddmm = (iso) => { if (!iso) return "—"; const parts = String(iso).slice(0, 10).split("-"); return parts.length === 3 ? `${parts[2]}.${parts[1]}` : iso; };
  const formatAlmatyDateTime = (raw) => {
    const s = String(raw == null ? "" : raw).trim();
    if (!s) return "";
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return ddmm(s);
    const utc5 = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::\d{2})?(?:\s*\(UTC\+5\))?$/.exec(s);
    if (utc5) return `${utc5[3]}.${utc5[2]} ${utc5[4]}:${utc5[5]} (UTC+5)`;
    const ms = Date.parse(s);
    if (Number.isNaN(ms)) return s;
    const d = new Date(ms + 5 * 3600000).toISOString();
    return `${d.slice(8, 10)}.${d.slice(5, 7)} ${d.slice(11, 16)} (UTC+5)`;
  };

  // «Финансы» есть только в полном варианте пульта; менеджеру дополнительно скрываются «Конкуренты».
  const IS_MANAGER = Boolean(P.viewer && P.viewer.kind === "manager");
  if (P.viewer) {
    document.querySelectorAll('a[href="./fin.html"], a[href="./fin-reports.html"]').forEach((a) => a.remove());
  }
  if (IS_MANAGER) {
    document.querySelectorAll('a[href="./#competitors-ip"]').forEach((a) => a.remove());
  }

  const panes = { ip: document.getElementById("tab-ip"), kt: document.getElementById("tab-kt") };
  const productSwitch = document.getElementById("productSwitch");
  const marketMonths = document.getElementById("marketMonths");
  const validMonth = (month) => typeof month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
  const state = {
    current: "ip",
    selected: { ip: null, kt: null },
    rendered: { ip: null, kt: null }
  };

  function animate(root) {
    if (!root) return;
    root.querySelectorAll("[data-w]").forEach((b) => { b.style.width = b.dataset.w + "%"; });
    root.querySelectorAll("[data-h]").forEach((b) => { b.style.height = b.dataset.h + "%"; });
  }

  const io = "IntersectionObserver" in window
    ? new IntersectionObserver((es) => es.forEach((e) => {
        if (e.isIntersecting) {
          e.target.classList.add("in");
          animate(e.target);
          io.unobserve(e.target);
        }
      }), { threshold: 0.08 })
    : null;

  function observe() {
    document.querySelectorAll(".reveal:not(.in)").forEach((s) => {
      if (io) io.observe(s);
      else {
        s.classList.add("in");
        animate(s);
      }
    });
  }

  function groupBase(key) {
    return key === "kt" ? MK.kt : MK.ip;
  }
  function groupMonths(key) {
    return window.__marketMonths ? window.__marketMonths(groupBase(key)) : [];
  }
  function defaultMonth(key) {
    const base = groupBase(key);
    const months = groupMonths(key);
    if (base && validMonth(base.month) && months.includes(base.month)) return base.month;
    if (months.length) return months[months.length - 1];
    return base && validMonth(base.month) ? base.month : null;
  }
  function normalizeMonth(key, month) {
    const months = groupMonths(key);
    if (validMonth(month) && months.includes(month)) return month;
    return defaultMonth(key);
  }

  function parseHash(raw) {
    const cleaned = String(raw || "").replace(/^#/, "");
    const qIdx = cleaned.indexOf("?");
    const pathPart = qIdx === -1 ? cleaned : cleaned.slice(0, qIdx);
    const [rawProduct = "", rawMonth = ""] = pathPart.split("/");
    return {
      product: rawProduct === "kt" ? "kt" : "ip",
      month: rawMonth || ""
    };
  }

  function buildMonths() {
    if (!marketMonths) return;
    const months = groupMonths(state.current);
    marketMonths.hidden = months.length === 0;
    const multipleYears = new Set(months.map((m) => m.slice(0, 4))).size > 1;
    marketMonths.innerHTML = months.map((month) => {
      const name = MONTHS[Number(month.slice(5)) - 1] || month;
      const label = name[0].toUpperCase() + name.slice(1);
      const fullLabel = `${label} ${month.slice(0, 4)}`;
      return `<button type="button" data-month="${esc(month)}" title="${esc(fullLabel)}" aria-pressed="${month === state.selected[state.current]}">${multipleYears ? esc(fullLabel) : esc(label)}</button>`;
    }).join("");
  }

  function syncMonthButtons() {
    if (!marketMonths) return;
    const selected = state.selected[state.current];
    marketMonths.querySelectorAll("button[data-month]").forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.month === selected));
    });
  }

  function syncProductButtons() {
    if (!productSwitch) return;
    productSwitch.querySelectorAll("button[data-product]").forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.product === state.current));
    });
  }

  function updateChrome() {
    const base = groupBase(state.current);
    const mkUpd = formatAlmatyDateTime(MK?.updatedAt);
    const srcLabel = document.getElementById("srcLabel");
    if (srcLabel) {
      if (MK?.stale && mkUpd) srcLabel.textContent = `госзакупки · zakup.gov.kz · не обновлены с ${mkUpd}`;
      else if (mkUpd) srcLabel.textContent = `госзакупки · zakup.gov.kz · обновлено ${mkUpd}`;
      else srcLabel.textContent = "госзакупки · zakup.gov.kz · Дата обновления неизвестна";
    }
    const dateLabel = document.getElementById("dateLabel");
    if (dateLabel) dateLabel.textContent = `Данные на ${base?.asOf || MK?.asOf || P.asOfDate || ""}`;
    const footSource = document.getElementById("footSource");
    if (footSource) footSource.textContent = "Источник: API госзакупок, договоры по дате подписания";
    const liveText = document.getElementById("liveText");
    if (liveText && P.generatedAt) liveText.textContent = P.generatedAt;
  }

  function renderCurrent() {
    Object.keys(panes).forEach((key) => {
      const pane = panes[key];
      if (pane) pane.classList.toggle("on", key === state.current);
    });
    syncProductButtons();
    const pane = panes[state.current];
    const month = state.selected[state.current];
    if (pane && window.__renderMarketTab && state.rendered[state.current] !== month) {
      window.__renderMarketTab(state.current, MK, pane, month);
      state.rendered[state.current] = month;
    }
    updateChrome();
    animate(pane);
    observe();
    syncStickyHeights();
  }

  function writeHash() {
    const month = state.selected[state.current];
    const target = month ? `#${state.current}/${month}` : `#${state.current}`;
    if (location.hash === target) return;
    if (history.replaceState) {
      try { history.replaceState(null, "", target); return; } catch (e) {}
    }
    location.hash = target;
  }

  function applyRoute(product, monthRaw) {
    state.current = product === "kt" ? "kt" : "ip";
    state.selected[state.current] = normalizeMonth(state.current, monthRaw);
    buildMonths();
    renderCurrent();
  }

  function selectMonth(month) {
    const next = normalizeMonth(state.current, month);
    if (next === state.selected[state.current]) return;
    state.selected[state.current] = next;
    syncMonthButtons();
    renderCurrent();
    writeHash();
  }

  if (marketMonths) {
    marketMonths.addEventListener("click", (e) => {
      const button = e.target.closest("button[data-month]");
      if (button) selectMonth(button.dataset.month);
    });
  }
  if (productSwitch) {
    productSwitch.addEventListener("click", (e) => {
      const button = e.target.closest("button[data-product]");
      if (!button) return;
      const product = button.dataset.product === "kt" ? "kt" : "ip";
      if (product === state.current) return;
      state.current = product;
      state.selected[product] = normalizeMonth(product, state.selected[product]);
      buildMonths();
      renderCurrent();
      writeHash();
    });
  }
  ["ip", "kt"].forEach((key) => {
    const pane = panes[key];
    if (!pane) return;
    pane.addEventListener("click", (e) => {
      const month = e.target.closest(".months .col[data-m], .mlabels > span[data-m]");
      if (month && key === state.current) selectMonth(month.dataset.m);
    });
    pane.addEventListener("keydown", (e) => {
      if ((e.key === "Enter" || e.key === " ") && e.target.matches(".months .col[data-m], .mlabels > span[data-m]")) {
        e.preventDefault();
        if (key === state.current) selectMonth(e.target.dataset.m);
      }
    });
  });

  addEventListener("hashchange", () => {
    const parsed = parseHash(location.hash);
    applyRoute(parsed.product, parsed.month);
  });

  function stickyPeriodHeight() {
    const dateline = document.querySelector(".dateline");
    return dateline && getComputedStyle(dateline).position === "sticky" ? dateline.offsetHeight : 0;
  }

  function syncStickyHeights() {
    const bar = document.querySelector(".bar");
    if (bar) document.documentElement.style.setProperty("--bar-height", bar.offsetHeight + "px");
    document.documentElement.style.setProperty("--period-height", stickyPeriodHeight() + "px");
  }

  function syncNavOverflow(nav, activeLink) {
    if (!nav) return;
    const overflowing = nav.scrollWidth > nav.clientWidth + 2;
    nav.classList.toggle("is-overflowing", overflowing);
    if (!overflowing) {
      delete nav.dataset.indScrolled;
      return;
    }
    if (activeLink && !nav.dataset.indScrolled) {
      const left = activeLink.offsetLeft;
      const right = left + activeLink.offsetWidth;
      if (left < nav.scrollLeft || right > nav.scrollLeft + nav.clientWidth) {
        nav.scrollLeft = Math.max(0, left - (nav.clientWidth - activeLink.offsetWidth) / 2);
      }
      nav.dataset.indScrolled = "1";
    }
  }

  function moveInd() {
    const nav = document.querySelector(".sections");
    const secInd = document.querySelector(".sections .ind");
    const activeLink = document.querySelector(".sections a[aria-current='page']");
    syncNavOverflow(nav, activeLink);
    if (!secInd || !activeLink) return;
    const linkStyle = getComputedStyle(activeLink);
    const left = parseFloat(linkStyle.paddingLeft) || 0;
    const right = parseFloat(linkStyle.paddingRight) || 0;
    secInd.style.left = activeLink.offsetLeft + left + "px";
    secInd.style.width = Math.max(0, activeLink.offsetWidth - left - right) + "px";
  }

  const initial = parseHash(location.hash);
  applyRoute(initial.product, initial.month);

  if (typeof ResizeObserver !== "undefined") {
    const headerBar = document.querySelector(".bar");
    const headerNav = document.querySelector(".sections");
    const headerObserver = new ResizeObserver(() => {
      moveInd();
      syncStickyHeights();
    });
    if (headerBar) headerObserver.observe(headerBar);
    if (headerNav) headerObserver.observe(headerNav);
  }
  addEventListener("resize", () => {
    moveInd();
    syncStickyHeights();
  });
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => {
      moveInd();
      syncStickyHeights();
    });
  }
  setTimeout(() => {
    moveInd();
    syncStickyHeights();
  }, 0);
})();
