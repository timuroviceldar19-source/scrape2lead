// Bootstrap runner for standalone reg.html
(function () {
  "use strict";

  const P = typeof PAYLOAD !== "undefined" ? PAYLOAD : {};
  const R = P.register;
  // «Финансы» есть только в полном варианте пульта; менеджеру дополнительно скрываются «Конкуренты».
  const IS_MANAGER = Boolean(P.viewer && P.viewer.kind === "manager");
  if (P.viewer) {
    document.querySelectorAll('a[href="./fin.html"], a[href="./fin-reports.html"]').forEach((a) => a.remove());
  }
  if (IS_MANAGER) {
    document.querySelectorAll('a[href="./#competitors-ip"]').forEach((a) => a.remove());
    const footAudience = document.getElementById("footAudience");
    if (footAudience) footAudience.textContent = "Личный вид менеджера · только ваши договоры";
  }
  const regEl = document.getElementById("tab-reg");

  /* ---------- W2-H: горизонтальная прокрутка ---------- */
  const XS_SELECTOR = ".table-scroll, .fin-scroll, .fr-table-wrap, .table-wrap, .comp-chart, .plans-months-scroll, .months-scroll, .chips, .mlabels, .plan-quick-filters, [data-xscroll-container]";
  const XS_HINT_SELECTOR = ".table-scroll, .fin-scroll, .fr-table-wrap, .table-wrap";
  const escHtml = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] || c));
  function xscrollLabel(el) {
    const labelled = el.closest("[aria-label]");
    if (labelled && labelled !== el) return labelled.getAttribute("aria-label");
    const sec = el.closest("section, .block");
    const h = sec ? sec.querySelector("h2, h3, .block-head") : null;
    if (h) {
      const t = (h.textContent || "").replace(/\s+/g, " ").trim();
      if (t) return t.slice(0, 80);
    }
    return "Прокручиваемая область";
  }
  function syncXScrollState(el) {
    const over = el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 2;
    el.classList.toggle("at-end", !over || el.scrollLeft + el.clientWidth >= el.scrollWidth - 2);
    el.dataset.xscrollOver = over ? "1" : "0";
  }
  function enhanceXScroll(root) {
    const scope = root && root.querySelectorAll ? root : document;
    const all = [];
    if (scope !== document && scope.matches && scope.matches(XS_SELECTOR)) all.push(scope);
    scope.querySelectorAll(XS_SELECTOR).forEach((el) => all.push(el));
    all.forEach((el) => {
      if (el.classList.contains("sections") || el.classList.contains("periods") || el.classList.contains("skip-link")) return;
      if (el.closest(".dateline, dialog, .sr-only, [hidden]")) return;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") return;
      const scrollable = cs.overflowX === "auto" || cs.overflowX === "scroll";
      const over = scrollable && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 2;
      const hint = el.nextElementSibling && el.nextElementSibling.classList && el.nextElementSibling.classList.contains("xscroll-hint") ? el.nextElementSibling : null;
      if (!over) {
        el.classList.remove("is-xscroll", "at-end");
        el.dataset.xscrollOver = "0";
        if (el.dataset.xscrollAddedTabindex) { el.removeAttribute("tabindex"); delete el.dataset.xscrollAddedTabindex; }
        if (el.dataset.xscrollAddedRole) { el.removeAttribute("role"); delete el.dataset.xscrollAddedRole; }
        if (el.dataset.xscrollAddedLabel) { el.removeAttribute("aria-label"); delete el.dataset.xscrollAddedLabel; }
        if (hint) hint.remove();
        return;
      }
      el.classList.add("is-xscroll");
      if (!el.dataset.xscrollBound) {
        el.dataset.xscrollBound = "1";
        el.addEventListener("scroll", () => syncXScrollState(el), { passive: true });
      }
      const tag = el.tagName ? el.tagName.toLowerCase() : "";
      const focusable = el.hasAttribute("tabindex") || /^(a|button|input|select|textarea|summary)$/.test(tag);
      if (!focusable) { el.setAttribute("tabindex", "0"); el.dataset.xscrollAddedTabindex = "1"; }
      if (!el.hasAttribute("role")) { el.setAttribute("role", "region"); el.dataset.xscrollAddedRole = "1"; }
      if (!el.hasAttribute("aria-label")) { el.setAttribute("aria-label", xscrollLabel(el)); el.dataset.xscrollAddedLabel = "1"; }
      syncXScrollState(el);
      if (el.matches(XS_HINT_SELECTOR) && !el.closest(".dateline, dialog")) {
        const text = "→ таблицу можно прокрутить";
        if (!hint) {
          const p = document.createElement("p");
          p.className = "xscroll-hint";
          p.setAttribute("aria-hidden", "true");
          p.textContent = text;
          el.insertAdjacentElement("afterend", p);
        } else if (hint.textContent !== text) hint.textContent = text;
      }
    });
  }
  let xscrollRaf = 0;
  function scheduleXScroll() {
    if (xscrollRaf) return;
    xscrollRaf = requestAnimationFrame(() => { xscrollRaf = 0; enhanceXScroll(regEl || document); });
  }

  /* ---------- W2-H: содержание страницы реестра ---------- */
  function buildToc() {
    if (!regEl) return;
    const secs = [...regEl.querySelectorAll("section[id^='r-']")].filter((sec) => sec.querySelector("h2"));
    let toc = regEl.querySelector(":scope > nav.page-toc");
    if (secs.length < 2) { if (toc) toc.remove(); return; }
    const sig = secs.map((sec) => sec.id).join(",");
    if (toc && toc.dataset.tocSig === sig) return;
    if (!toc) {
      toc = document.createElement("nav");
      toc.className = "toc page-toc";
      toc.setAttribute("aria-label", "Содержание страницы");
      regEl.insertBefore(toc, regEl.firstChild);
    }
    toc.dataset.tocSig = sig;
    toc.innerHTML = `<details class="toc-details"><summary>Содержание</summary><div class="toc-list">${secs.map((sec) => {
      const h = sec.querySelector("h2");
      const label = (h ? h.textContent : sec.id).replace(/^\s*\d+\s*/, "").replace(/\s+/g, " ").trim();
      return `<button type="button" data-toc-target="${escHtml(sec.id)}">${escHtml(label)}</button>`;
    }).join("")}</div></details>`;
  }
  function scrollToRegTarget(target) {
    if (!target) return;
    syncStickyHeights();
    const revealSec = target.closest(".reveal");
    if (revealSec) {
      revealSec.classList.add("in");
      animate(revealSec);
    }
    const barBottom = document.querySelector(".bar")?.getBoundingClientRect().bottom || 0;
    const stickyBottom = Math.max(barBottom, 0) + stickyPeriodHeight();
    const top = Math.max(0, window.scrollY + target.getBoundingClientRect().top - stickyBottom - 16);
    window.scrollTo({ top, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  }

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

  const months = window.__registerMonths(R);
  const picker = document.getElementById("registerMonths");
  const buttons = new Map();
  if (picker) {
    for (const month of months) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.month = month;
      button.textContent = new Intl.DateTimeFormat("ru-RU", { month: "long", year: "numeric" })
        .format(new Date(Number(month.slice(0, 4)), Number(month.slice(5)) - 1, 1)).replace(/ г\.$/, "");
      button.textContent = button.textContent[0].toUpperCase() + button.textContent.slice(1);
      button.addEventListener("click", () => {
        if (location.hash !== `#${month}`) location.hash = month;
        renderMonth();
      });
      picker.appendChild(button);
      buttons.set(month, button);
    }
  }

  function stickyPeriodHeight() {
    const dateline = document.querySelector(".dateline");
    return dateline && getComputedStyle(dateline).position === "sticky" ? dateline.offsetHeight : 0;
  }

  function syncStickyHeights() {
    const bar = document.querySelector(".bar");
    if (bar) document.documentElement.style.setProperty("--bar-height", bar.offsetHeight + "px");
    document.documentElement.style.setProperty("--period-height", stickyPeriodHeight() + "px");
  }

  let resizeChart;
  let renderedMonth;
  let rendered = false;
  function renderMonth() {
    const requested = location.hash.slice(1);
    const selected = months.includes(requested) ? requested : R?.month || months[0];
    if (rendered && renderedMonth === selected) return;
    rendered = true;
    renderedMonth = selected;
    const activeView = window.__registerViewForMonth(R, selected);
    resizeChart = window.__renderRegisterTab(activeView, regEl, selected === P.asOfDate?.slice(0, 7) ? (P.reconciliation || { closedNotInRegister: [], possibleDuplicates: [] }) : null, P.portal, months[0]);
    buttons.forEach((button, month) => button.setAttribute("aria-pressed", String(month === selected)));
    const dateLabel = document.getElementById("dateLabel");
    if (dateLabel) dateLabel.textContent = `Данные на ${activeView?.asOf || P.asOfDate || ""}`;
    const srcLabel = document.getElementById("srcLabel");
    if (srcLabel) srcLabel.textContent = activeView?.file ? `${activeView.file} · Диск Битрикс24` : "";
    const footSource = document.getElementById("footSource");
    if (footSource && activeView?.file) footSource.textContent = `Источник: реестр РОПа «${activeView.file}», папка «Реестр ОП» на Диске Битрикс24 · сверка со сделками Битрикс24`;
    animate(regEl);
    observe();
    syncStickyHeights();
    buildToc();
    scheduleXScroll();
  }
  addEventListener("hashchange", renderMonth);
  renderMonth();
  const liveText = document.getElementById("liveText");
  if (liveText && P.generatedAt) liveText.textContent = P.generatedAt;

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
    resizeChart?.();
    moveInd();
    syncStickyHeights();
    scheduleXScroll();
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

  document.addEventListener("click", (e) => {
    const tocBtn = e.target.closest("[data-toc-target]");
    if (tocBtn && regEl && regEl.contains(tocBtn)) {
      e.preventDefault();
      const target = document.getElementById(tocBtn.dataset.tocTarget);
      if (target) {
        scrollToRegTarget(target);
        const details = tocBtn.closest("details");
        if (details) details.open = false;
      }
      return;
    }
    const anchor = e.target.closest('a[href^="#r-"]');
    if (anchor && regEl && regEl.contains(anchor)) {
      const target = document.getElementById(anchor.getAttribute("href").slice(1));
      if (target) {
        e.preventDefault();
        scrollToRegTarget(target);
      }
      return;
    }
    if (e.target.closest("a, button")) return;
    const row = e.target.closest(".r.body[role='button']");
    if (row) {
      const open = row.getAttribute("aria-expanded") !== "true";
      row.setAttribute("aria-expanded", String(open));
      if (row.nextElementSibling) row.nextElementSibling.classList.toggle("open", open);
    }
  });

  document.addEventListener("click", () => { setTimeout(scheduleXScroll, 0); }, true);
  if (regEl && typeof MutationObserver !== "undefined") {
    const mo = new MutationObserver(() => scheduleXScroll());
    mo.observe(regEl, { childList: true, subtree: true });
  }

  document.addEventListener("keydown", (e) => {
    if (e.target.closest("a, button")) return;
    if ((e.key === "Enter" || e.key === " ") && e.target.matches(".r.body[role='button']")) {
      if (e.key === " ") e.preventDefault();
      e.target.click();
    }
  });
})();
