// Client-side rendering for "Радар" tab
(function () {
  "use strict";

  const NB = "\u00a0";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const nf0 = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });
  const nf1 = new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const fmt = (n) => nf0.format(Math.round(n || 0));
  const mln = (n) => nf1.format((n || 0) / 1e6);
  const money = (n) => `${mln(n)}${NB}млн${NB}₸`;
  const safeHttps = (url) => {
    try {
      const u = new URL(String(url || ""));
      return u.protocol === "https:" && !u.username && !u.password ? u.href : "";
    } catch {
      return "";
    }
  };
  const link = (url, text) => {
    const safe = safeHttps(url);
    return safe ? `<a href="${esc(safe)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>` : esc(text);
  };
  const dealUrlForId = (id) => {
    if (!id) return "";
    const portal = typeof PAYLOAD !== "undefined" && PAYLOAD && PAYLOAD.portal ? String(PAYLOAD.portal).replace(/\/+$/, "") : "";
    return portal ? `${portal}/crm/deal/details/${encodeURIComponent(id)}/` : "";
  };
  const planWord = (n) => {
    const a = Math.abs(n) % 100, b = a % 10;
    return a > 10 && a < 20 ? "планов" : b === 1 ? "план" : b > 1 && b < 5 ? "плана" : "планов";
  };
  const renderPlanOrigin = (card, groupKey) => {
    const linked = Array.isArray(card.linkedPlans) ? card.linkedPlans : [];
    const foreignCount = Number(card.foreignPlanCount) || 0;
    if (!linked.length && !foreignCount) return "";
    const renderItem = (p, prefix) => {
      const num = String(p.planNumber || "").trim();
      const href = `#plans-${groupKey}?q=${encodeURIComponent(num || p.id || "")}`;
      const planLink = num ? `<a href="${esc(href)}" data-pult-deeplink="plans">${prefix}№${esc(num)}</a>` : "";
      const mgr = p.managerName ? `<span>${esc(p.managerName)}</span>` : "";
      const dealHref = safeHttps(p.dealUrl) || (p.id ? dealUrlForId(p.id) : "");
      const crm = dealHref ? link(dealHref, "Сделка плана ↗") : "";
      return [planLink, mgr, crm].filter(Boolean).join(" · ");
    };
    const isSingle = !card.isConsolidated && linked.length === 1 && foreignCount === 0;
    if (isSingle) {
      return `<div class="radar-plan-origin">${renderItem(linked[0], `Из${NB}плана${NB}`)}</div>`;
    }
    const totalCount = foreignCount > 0
      ? linked.length + foreignCount
      : Math.max(linked.length, Number(card.linkedPlanCount) || 0);
    const summary = foreignCount > 0
      ? `Сводный: ${fmt(totalCount)}${NB}${planWord(totalCount)} (ваших:${NB}${fmt(linked.length)})`
      : `Сводный: ${fmt(totalCount)}${NB}${planWord(totalCount)}`;
    if (!linked.length) {
      return `<div class="radar-plan-origin"><span>${summary}</span></div>`;
    }
    return `<div class="radar-plan-origin"><details><summary>${summary}</summary><ul class="radar-plan-origin-list">${linked.map((p) => `<li>${renderItem(p, `План${NB}`)}</li>`).join("")}</ul></details></div>`;
  };

  function shortCustomerName(name) {
    if (!name) return "";
    let s = String(name).trim();
    s = s.replace(/коммунальное\s+государственное\s+казенное\s+предприятие/gi, "КГКП");
    s = s.replace(/коммунальное\s+государственное\s+учреждение/gi, "КГУ");
    s = s.replace(/государственное\s+коммунальное\s+казенное\s+предприятие/gi, "ГККП");
    s = s.replace(/государственное\s+коммунальное\s+предприятие/gi, "ГКП");
    s = s.replace(/товарищество\s+с\s+ограниченной\s+ответственностью/gi, "ТОО");
    s = s.replace(/некоммерческое\s+акционерное\s+общество/gi, "НАО");
    s = s.replace(/акционерное\s+общество/gi, "АО");
    s = s.replace(/\s+/g, " ").trim();
    return s;
  }

  const radarStates = new Map();

  function getState(tab) {
    let st = radarStates.get(tab);
    if (!st) {
      st = {
        managerId: "",
        manualFilter: false,
        lastSyncedMe: "",
        method: "",
        timeFilter: "all",
        searchQuery: "",
        pendingHighlight: "",
        missedOpen: false,
        expandedCol: { submitToday: false, discussion: false, secondChance: false }
      };
      radarStates.set(tab, st);
    }
    return st;
  }

  // Срок приёма — время Алматы (UTC+5), те же правила, что parseAlmatyTimestamp в radar/aggregate.ts:
  // «YYYY-MM-DD HH:mm[:ss]»; дата без времени — конец дня 23:59:59; строка со смещением — как есть.
  const ALMATY_OFFSET_MS = 5 * 3_600_000;
  function parseAlmatyEnd(value) {
    const s = String(value || "").trim();
    if (!s) return null;
    if (/^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
      const ms = Date.parse(s);
      return Number.isFinite(ms) ? ms : null;
    }
    const m = /^(\d{4}-\d{2}-\d{2})(?:[T\s](\d{2}:\d{2})(?::(\d{2}))?)?/.exec(s);
    if (!m) return null;
    const ms = Date.parse(`${m[1]}T${m[2] ? `${m[2]}:${m[3] || "00"}` : "23:59:59"}+05:00`);
    return Number.isFinite(ms) ? ms : null;
  }

  /** Карточке с понятным сроком нужен живой таймер: срок кладётся в data-end и пересчитывается от часов браузера. */
  const liveEnd = (card) => card.column !== "secondChance" && card.column !== "missed" && parseAlmatyEnd(card.endAt) !== null ? card.endAt : "";

  // Пороги прежние: меньше 4 ч — красный, меньше 48 ч — жёлтый. Минуты округляются вниз: таймер не обещает лишнего.
  function badgeState(msLeft, endAt) {
    if (msLeft == null) return endAt ? { cls: "", text: `до ${endAt.slice(5)}` } : null;
    if (msLeft <= 0) return { cls: "bad", text: "приём окончен" };
    const h = msLeft / 3_600_000;
    const minutes = Math.floor(msLeft / 60_000);
    const hoursMinutes = `осталось ${Math.floor(minutes / 60)} ч${minutes % 60 ? ` ${minutes % 60} мин` : ""}`;
    if (h < 1) return { cls: "bad", text: `осталось ${Math.max(1, minutes)} мин` };
    if (h < 4) return { cls: "bad", text: hoursMinutes };
    if (h < 24) return { cls: "warn", text: hoursMinutes };
    if (h <= 48) return { cls: "warn", text: `осталось ${Math.floor(h)} ч` };
    return { cls: "", text: `до ${endAt ? endAt.slice(5) : "—"}` };
  }

  function msLeftOf(card, nowMs) {
    const endMs = parseAlmatyEnd(card.endAt);
    if (endMs !== null) return endMs - nowMs;
    return card.hoursLeft == null ? null : card.hoursLeft * 3_600_000;
  }

  function formatTimeBadge(card, nowMs = Date.now()) {
    if (card.column === "secondChance") {
      return `<span class="radar-badge dim">не состоялась</span>`;
    }
    const st = badgeState(msLeftOf(card, nowMs), card.endAt);
    if (!st) return "";
    const live = liveEnd(card) ? ` data-radar-timer role="timer"` : "";
    return `<span class="radar-badge${st.cls ? ` ${st.cls}` : ""}"${live}>${esc(st.text)}</span>`;
  }

  // Один минутный таймер на страницу: обновляет только текст и цвет бейджей, разметку, поиск и фокус не трогает.
  // Карточка, у которой приём закрылся уже в браузере, остаётся на месте с бейджем «приём окончен».
  let liveTimer = null;
  function refreshLiveBadges() {
    const now = Date.now();
    document.querySelectorAll(".radar-card[data-end]").forEach((el) => {
      const badge = el.querySelector("[data-radar-timer]");
      const st = badge && badgeState(msLeftOf({ endAt: el.dataset.end, hoursLeft: null }, now), el.dataset.end);
      if (!st) return;
      const cls = `radar-badge${st.cls ? ` ${st.cls}` : ""}`;
      if (badge.className !== cls) badge.className = cls;
      if (badge.textContent !== st.text) badge.textContent = st.text;
    });
  }
  function ensureLiveTimer() {
    if (liveTimer !== null) return;
    liveTimer = setInterval(refreshLiveBadges, 60_000);
    // Фоновая вкладка получает таймеры с опозданием: при возвращении обновляем сразу.
    document.addEventListener("visibilitychange", () => { if (!document.hidden) refreshLiveBadges(); });
  }

  // Карточки последнего рендера для кнопки «Скопировать для чата»: текст собирается в момент клика,
  // чтобы «Запас времени» был актуальным. Ключ включает вкладку/тип/колонку, чтобы не было коллизий.
  const radarCopyCards = new Map();
  function registerCopyCard(card, groupKey) {
    const key = `${groupKey}:${card.sourceType || "lot"}:${card.id}:${card.column || ""}`;
    radarCopyCards.set(key, card);
    return key;
  }
  function formatDeadline(endAt) {
    const ms = parseAlmatyEnd(endAt);
    if (ms === null) return "";
    const iso = new Date(ms + ALMATY_OFFSET_MS).toISOString();
    const hasTime = /\d{2}:\d{2}/.test(String(endAt).slice(10));
    return `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}${hasTime ? ` ${iso.slice(11, 16)}` : ""}`;
  }
  function reserveText(card, nowMs) {
    if (card.column === "secondChance") return "закупка не состоялась";
    if (card.column === "missed") return "срок подачи истёк";
    const msLeft = msLeftOf(card, nowMs);
    if (msLeft == null) return "не указан";
    if (msLeft <= 0) return "приём окончен";
    const totalMin = Math.max(1, Math.floor(msLeft / 60_000));
    const days = Math.floor(totalMin / 1440);
    const hours = Math.floor((totalMin % 1440) / 60);
    const minutes = totalMin % 60;
    if (days > 0) return `осталось ${days} д${hours ? ` ${hours} ч` : ""}`;
    if (hours > 0) return `осталось ${hours} ч${minutes ? ` ${minutes} мин` : ""}`;
    return `осталось ${minutes} мин`;
  }
  function buildChatCopyText(card, nowMs = Date.now()) {
    const lotLabel = card.sourceType === "plan"
      ? `План №${card.planNumber || card.id}`
      : `Лот ${card.lotNumber || "—"}`;
    const deadline = formatDeadline(card.endAt);
    const lotUrl = safeHttps(card.lotUrl) || safeHttps(card.announceUrl) || safeHttps(card.dealUrl);
    const customer = card.customerName || "не указан";
    const customerBin = card.customerBin && !customer.includes(String(card.customerBin))
      ? ` (БИН ${card.customerBin})`
      : "";
    return [
      `${lotLabel} — ${card.itemName || card.title || ""}`.trim(),
      `Заказчик: ${customer}${customerBin}`,
      `Сумма: ${money(card.sum)}`,
      `Срок подачи: ${deadline ? `${deadline} (Алматы)` : card.column === "secondChance" ? "закупка не состоялась" : "не указан"}`,
      `Запас времени: ${reserveText(card, nowMs)}`,
      `Ссылка: ${lotUrl || "нет"}`
    ].join("\n");
  }
  async function copyTextToClipboard(text) {
    let copied = false;
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        copied = true;
      } catch { /* Попробуем запасной способ через выделение. */ }
    }
    if (!copied) {
      const field = document.createElement("textarea");
      field.value = text;
      field.readOnly = true;
      field.style.cssText = "position:fixed;top:0;left:0;opacity:0";
      document.body.append(field);
      field.select();
      try { copied = document.execCommand("copy"); } catch { /* Игнорируем отказ браузера. */ }
      field.remove();
    }
    return copied;
  }

  function renderCard(card, hintsFor, groupKey) {
    const hints = hintsFor?.(card, card.qty > 0 ? card.sum / card.qty : 0);

    const dealLabel = `Сделка #${card.id} ↗`;
    const lotLink = card.lotUrl || card.announceUrl;
    const lotLabel = card.sourceType === "plan" ? "План ЭГЗ ↗" : "Лот ЭГЗ ↗";
    const end = liveEnd(card);
    const searchKeys = [card.lotNumber, card.planNumber, ...(card.linkedPlans || []).map((p) => p.planNumber)].filter(Boolean).join(" ");
    const copyKey = registerCopyCard(card, groupKey);

    return `
      <div class="radar-card" data-deal-id="${esc(card.id)}" data-search-keys="${esc(searchKeys)}"${end ? ` data-end="${esc(end)}"` : ""}>
        <div class="radar-card-head">
          <div class="radar-card-item">
            <strong>${esc(card.itemName)}</strong>${card.qty ? ` <span class="dim">· ${fmt(card.qty)}${NB}шт.</span>` : ""}
            <div class="radar-card-meta"><span class="tag method">${esc(card.method)}</span>${card.kind ? ` <span class="dim">${esc(card.kind)}</span>` : ""}</div>
          </div>
          <div class="radar-card-right">
            ${formatTimeBadge(card)}
            <div class="radar-card-sum num">${money(card.sum)}</div>
          </div>
        </div>
        ${hints?.priceHtml || ""}
        ${window.__stockHint ? window.__stockHint(card) : ""}
        <div class="radar-card-cust" title="${esc(card.customerName)}">
          <span class="cust-name">${esc(shortCustomerName(card.customerName))}</span>
          ${card.customerBin ? `<span class="dim sub">${esc(card.customerBin)}</span>` : ""}
          ${hints?.customerHtml || ""}
        </div>
        ${renderPlanOrigin(card, groupKey)}
        <div class="radar-card-foot">
          <span class="radar-mgr">${esc(card.managerName)}</span>
          <div class="radar-links">
            ${card.dealUrl ? link(card.dealUrl, dealLabel) : ""}
            ${lotLink ? `${card.dealUrl ? " · " : ""}${link(lotLink, lotLabel)}` : ""}
          </div>
          <div class="radar-card-copy" style="flex-basis:100%;display:flex;flex-wrap:wrap;align-items:center;gap:6px;min-width:0;">
            <button type="button" class="btn radar-copy-btn" data-radar-copy="${esc(copyKey)}" style="padding:3px 8px;font-size:11px;line-height:1.3;">Скопировать для чата</button>
            <span class="radar-copy-status" aria-live="polite" style="font-size:11px;color:var(--ink-2);"></span>
          </div>
        </div>
      </div>
    `;
  }

  const lotWord = (n) => {
    const a = Math.abs(n) % 100, b = a % 10;
    return a > 10 && a < 20 ? "лотов" : b === 1 ? "лот" : b > 1 && b < 5 ? "лота" : "лотов";
  };
  const dealWord = (n) => {
    const a = Math.abs(n) % 100, b = a % 10;
    return a > 10 && a < 20 ? "закупок" : b === 1 ? "закупка" : b > 1 && b < 5 ? "закупки" : "закупок";
  };

  function renderColumn(colKey, title, idx, cards, state, hintsFor, groupKey) {
    const limit = state.expandedCol[colKey] ? cards.length : 6;
    const visibleCards = cards.slice(0, limit);
    const sum = cards.reduce((acc, c) => acc + (c.sum || 0), 0);
    const countLabel = colKey === "secondChance" ? dealWord(cards.length) : lotWord(cards.length);

    return `
      <div class="radar-col" data-col="${colKey}">
        <div class="radar-col-head">
          <h3><span class="idx">${idx}</span>${title}</h3>
          <span class="radar-col-meta">${fmt(cards.length)}${NB}${countLabel} · <span class="num">${money(sum)}</span></span>
        </div>
        <div class="radar-card-list">
          ${visibleCards.length > 0
            ? visibleCards.map(c => renderCard(c, hintsFor, groupKey)).join("")
            : `<p class="muted">Нет закупок</p>`}
        </div>
        ${cards.length > 6 && !state.expandedCol[colKey]
          ? `<button type="button" class="btn radar-col-more" data-radar-expand="${colKey}">Показать все (${fmt(cards.length)}) →</button>`
          : ""}
      </div>
    `;
  }

  /** Когда закрылся приём, по Алматы: «20.11 18:00»; для даты без времени — только «20.11». */
  function formatClosedAt(endAt) {
    const ms = parseAlmatyEnd(endAt);
    if (ms === null) return "";
    const iso = new Date(ms + ALMATY_OFFSET_MS).toISOString();
    const day = `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
    return /\d{2}:\d{2}/.test(String(endAt).slice(10)) ? `${day} ${iso.slice(11, 16)}` : day;
  }

  function renderMissedRow(card, groupKey) {
    const lotLink = card.lotUrl || card.announceUrl;
    const closedAt = formatClosedAt(card.endAt);
    const searchKeys = [card.lotNumber, card.planNumber, ...(card.linkedPlans || []).map((p) => p.planNumber)].filter(Boolean).join(" ");
    const copyKey = registerCopyCard(card, groupKey);
    return `
      <li class="radar-missed-row" data-deal-id="${esc(card.id)}" data-search-keys="${esc(searchKeys)}">
        <div class="radar-missed-main">
          <strong>${esc(card.itemName)}</strong>${card.qty ? ` <span class="dim">· ${fmt(card.qty)}${NB}шт.</span>` : ""}
          <span class="radar-missed-cust" title="${esc(card.customerName)}">${esc(shortCustomerName(card.customerName))}</span>
        </div>
        <div class="radar-missed-sum num">${money(card.sum)}</div>
        <div class="radar-missed-foot">
          ${closedAt ? `<span class="radar-badge bad">приём закрыт ${esc(closedAt)}</span>` : ""}
          <span class="radar-mgr">${esc(card.managerName)}</span>
          <span class="radar-links">${card.dealUrl ? link(card.dealUrl, `Сделка #${card.id} ↗`) : ""}${lotLink ? `${card.dealUrl ? " · " : ""}${link(lotLink, "Лот ЭГЗ ↗")}` : ""}</span>
          <span class="radar-copy-wrap" style="display:inline-flex;flex-wrap:wrap;align-items:center;gap:6px;min-width:0;">
            <button type="button" class="btn radar-copy-btn" data-radar-copy="${esc(copyKey)}" style="padding:3px 8px;font-size:11px;line-height:1.3;">Скопировать для чата</button>
            <span class="radar-copy-status" aria-live="polite" style="font-size:11px;color:var(--ink-2);"></span>
          </span>
        </div>
        ${renderPlanOrigin(card, groupKey)}
      </li>
    `;
  }

  // Пропущенные сроки за 7 дней: срок подачи прошёл, а сделка так и стоит в «Новой». Без таких лотов блока нет.
  function renderMissed(baseCount, cards, open, groupKey) {
    if (!baseCount) return "";
    const sum = cards.reduce((acc, c) => acc + (c.sum || 0), 0);
    return `
      <details class="radar-missed"${open ? " open" : ""}>
        <summary>
          <span class="radar-missed-title">Пропущенные сроки за 7 дней</span>
          <span class="radar-missed-meta">${fmt(cards.length)}${NB}${lotWord(cards.length)} · <span class="num">${money(sum)}</span></span>
        </summary>
        <p class="radar-missed-note">Приём заявок закончился, а сделка осталась в стадии «Новая». Свежие сверху.</p>
        ${cards.length
          ? `<ul class="radar-missed-list" role="list">${cards.map((c) => renderMissedRow(c, groupKey)).join("")}</ul>`
          : `<p class="muted">Нет закупок</p>`}
      </details>
    `;
  }

  function applyHighlight(el) {
    if (!el) return;
    el.classList.remove("pult-highlight");
    void el.offsetWidth;
    el.classList.add("pult-highlight");
    setTimeout(() => el.classList.remove("pult-highlight"), 2600);
    if (typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }

  // Диплинк: либо строка запроса как есть («q=школа&f=48h», «f=today»), либо прежний простой текст поиска («88417401»).
  window.__applyRadarDeepLink = function (tab, rawQuery) {
    const raw = String(rawQuery == null ? "" : rawQuery);
    let q = raw;
    let f = "";
    let params = null;
    try { params = new URLSearchParams(raw); } catch (e) {}
    if (params && raw.includes("=") && (params.has("q") || params.has("f"))) {
      q = params.get("q") || "";
      const rawF = params.get("f") || "";
      f = rawF === "today" || rawF === "48h" ? rawF : "";
    }
    const state = getState(tab);
    const payload = typeof PAYLOAD === "undefined" ? null : PAYLOAD;
    const viewer = payload && payload.viewer && payload.viewer.kind === "manager" ? payload.viewer : null;
    // Фильтр «Срок подачи» из ссылки; конфликтующие фильтры (способ, менеджер, прежний поиск) сбрасываются.
    state.timeFilter = f || "all";
    state.method = "";
    if (!viewer) {
      let me = "";
      try { me = localStorage.getItem("pult-me") || ""; } catch (e) {}
      state.lastSyncedMe = me;
      state.manualFilter = true;
      state.managerId = "";
    }
    state.searchQuery = q;
    state.pendingHighlight = q.trim().toLowerCase();
    state.expandedCol = { submitToday: true, discussion: true, secondChance: true };
    state.missedOpen = false;
    const groupKey = tab === "radar-kt" ? "kt" : "ip";
    const missed = payload?.radar?.[groupKey]?.missed || [];
    const needle = state.pendingHighlight;
    if (needle && missed.some((c) => `${c.lotNumber || ""} ${c.planNumber || ""} ${c.id || ""} ${(c.linkedPlans || []).map((p) => p.planNumber || "").join(" ")} ${c.customerName || ""} ${c.itemName || ""}`.toLowerCase().includes(needle))) {
      state.missedOpen = true;
    }
  };

  window.__renderRadarTab = function (tab, radarView, container) {
    if (!container) return;
    const groupKey = tab === "radar-kt" ? "kt" : "ip";
    const group = radarView ? radarView[groupKey] : null;

    if (!group) {
      container.innerHTML = `<div class="block"><p class="muted">Данные Радара не загружены</p></div>`;
      return;
    }

    const state = getState(tab);
    const payload = typeof PAYLOAD === "undefined" ? null : PAYLOAD;
    // Вид менеджера: в радаре уже только его карточки, фильтр «Менеджер» не нужен.
    const viewer = payload && payload.viewer && payload.viewer.kind === "manager" ? payload.viewer : null;
    const missedAll = group.missed || [];

    if (viewer) {
      state.managerId = "";
    } else {
      // Sync with global "Я — …" (localStorage "pult-me")
      let me = "";
      try { me = localStorage.getItem("pult-me") || ""; } catch (e) {}
      if (state.lastSyncedMe !== me) {
        state.lastSyncedMe = me;
        state.manualFilter = false;
        state.managerId = me;
      }
    }

    const hintsSig = `${Boolean(payload?.plans?.ip || payload?.plans?.kt)}:${Boolean(payload?.competitors?.ip || payload?.competitors?.kt)}`;
    if ((!state.hintsFor || state.hintsSig !== hintsSig) && typeof window.__buildWinHintsIndex === "function") {
      state.hintsSig = hintsSig;
      state.hintsFor = window.__buildWinHintsIndex(payload, groupKey);
    }

    // Available managers & methods (over all cards in group)
    const allCards = [...group.submitToday, ...group.discussion, ...group.secondChance, ...missedAll];
    const managersMap = new Map();
    for (const c of allCards) {
      if (c.managerId && c.managerName) managersMap.set(String(c.managerId), c.managerName);
    }
    const managers = [...managersMap.entries()].sort((a, b) => a[1].localeCompare(b[1], "ru"));
    const methods = [...new Set(allCards.map(c => c.method).filter(Boolean))].sort();

    // Reset stale manager/method if no longer present
    if (state.managerId && !managersMap.has(state.managerId)) {
      // keep managerId if synced from "Я — …" so "Нет закупок" stays accurate for that manager
    }
    if (state.method && !methods.includes(state.method)) {
      state.method = "";
    }

    const filterByMgrMethod = (card) => {
      if (state.managerId) {
        const ownManager = String(card.managerId || "") === state.managerId;
        // Сводный лот принадлежит команде: менеджер, чей план входит в лот, тоже должен его видеть.
        const linkedManager = Boolean(card.isConsolidated) && Array.isArray(card.linkedPlans)
          && card.linkedPlans.some((p) => String(p.managerId || "") === state.managerId);
        if (!ownManager && !linkedManager) return false;
      }
      if (state.method && card.method !== state.method) return false;
      return true;
    };

    const matchesSearch = (card) => {
      const q = (state.searchQuery || "").trim().toLowerCase();
      if (!q) return true;
      const linkedNums = (card.linkedPlans || []).map((p) => p.planNumber || "").join(" ");
      const text = `${card.itemName} ${card.lotNumber || ""} ${card.planNumber || ""} ${linkedNums} ${card.id || ""} ${card.customerName} ${card.customerBin} ${card.method} ${card.managerName}`.toLowerCase();
      return text.includes(q);
    };

    const sumOf = (arr) => arr.reduce((acc, c) => acc + (c.sum || 0), 0);

    const submitColTitles = {
      all: "Все в приёме",
      today: "Сегодня",
      "48h": "До 48 часов"
    };

    const computeViewData = () => {
      const baseSubmit = group.submitToday.filter(filterByMgrMethod);
      const baseDisc = group.discussion.filter(filterByMgrMethod);
      const baseSecond = group.secondChance.filter(filterByMgrMethod);
      const baseMissed = missedAll.filter(filterByMgrMethod);

      const todayCards = baseSubmit.filter(c => c.isToday);
      const within48hCards = baseSubmit.filter(c => c.isToday || c.isWithin48h);

      const foundSubmitBase = baseSubmit.filter(matchesSearch);
      let submitCards = foundSubmitBase;
      if (state.timeFilter === "today") {
        submitCards = submitCards.filter(c => c.isToday);
      } else if (state.timeFilter === "48h") {
        submitCards = submitCards.filter(c => c.isToday || c.isWithin48h);
      }
      const foundDisc = baseDisc.filter(matchesSearch);
      const foundSecond = baseSecond.filter(matchesSearch);
      const foundMissed = baseMissed.filter(matchesSearch);

      const query = (state.searchQuery || "").trim();
      const isSearch = query.length > 0;

      if (isSearch) {
        // В режиме поиска KPI считаются по найденным карточкам (все колонки, включая пропущенные).
        const foundToday = foundSubmitBase.filter(c => c.isToday);
        const foundWithin48h = foundSubmitBase.filter(c => c.isToday || c.isWithin48h);
        return {
          missedCount: foundMissed.length,
          missedSum: sumOf(foundMissed),
          missedCards: foundMissed,
          todayCount: foundToday.length,
          todaySum: sumOf(foundToday),
          within48hCount: foundWithin48h.length,
          within48hSum: sumOf(foundWithin48h),
          totalCount: submitCards.length + foundDisc.length + foundSecond.length,
          totalSum: sumOf(submitCards) + sumOf(foundDisc) + sumOf(foundSecond),
          discCount: foundDisc.length,
          discSum: sumOf(foundDisc),
          secondCount: foundSecond.length,
          secondSum: sumOf(foundSecond),
          submitCards,
          discCards: foundDisc,
          secondCards: foundSecond,
          submitColTitle: submitColTitles[state.timeFilter] || "Все в приёме",
          isSearch: true,
          searchQuery: query,
          foundAny: submitCards.length + foundDisc.length + foundSecond.length + foundMissed.length > 0
        };
      }

      return {
        missedCount: baseMissed.length,
        missedSum: sumOf(baseMissed),
        missedCards: baseMissed,
        todayCount: todayCards.length,
        todaySum: sumOf(todayCards),
        within48hCount: within48hCards.length,
        within48hSum: sumOf(within48hCards),
        totalCount: baseSubmit.length + baseDisc.length + baseSecond.length,
        totalSum: sumOf(baseSubmit) + sumOf(baseDisc) + sumOf(baseSecond),
        discCount: baseDisc.length,
        discSum: sumOf(baseDisc),
        secondCount: baseSecond.length,
        secondSum: sumOf(baseSecond),
        submitCards,
        discCards: foundDisc,
        secondCards: foundSecond,
        submitColTitle: submitColTitles[state.timeFilter] || "Все в приёме",
        isSearch: false,
        searchQuery: "",
        foundAny: true
      };
    };

    const renderKpisHtml = (d) => `
      ${d.isSearch ? `<div class="radar-kpi-caption" role="status" style="grid-column:1/-1;margin:0;padding:8px 12px;border:1px solid var(--rule-2);border-radius:8px;background:var(--sheet);font:500 12px var(--mono);color:var(--ink-2);min-width:0;overflow-wrap:anywhere;">Найдено по запросу: «${esc(d.searchQuery)}»</div>` : ""}
      <div class="tile">
        <span class="label">В работе на радаре</span>
        <div class="v">${fmt(d.totalCount)}${NB}<small>${lotWord(d.totalCount)}</small></div>
        <div class="sub">${money(d.totalSum)}</div>
      </div>
      <div class="tile tile-submit-counters">
        <span class="label">Сроки подачи</span>
        <div class="radar-deadline-counters">
          <div class="radar-deadline-item" data-radar-counter="today">
            <div class="radar-deadline-title">До конца дня</div>
            <div class="v bad">${fmt(d.todayCount)}${NB}<small>${lotWord(d.todayCount)}</small></div>
            <div class="sub">${money(d.todaySum)}</div>
          </div>
          <div class="radar-deadline-item" data-radar-counter="48h">
            <div class="radar-deadline-title">До 48 часов <span class="radar-deadline-note">(включая сегодня)</span></div>
            <div class="v warn">${fmt(d.within48hCount)}${NB}<small>${lotWord(d.within48hCount)}</small></div>
            <div class="sub">${money(d.within48hSum)}</div>
          </div>
        </div>
      </div>
      <div class="tile">
        <span class="label">Обсуждение КД</span>
        <div class="v">${fmt(d.discCount)}${NB}<small>${lotWord(d.discCount)}</small></div>
        <div class="sub">${money(d.discSum)}</div>
      </div>
      <div class="tile">
        <span class="label">Второй шанс (ИОИ)</span>
        <div class="v good">${fmt(d.secondCount)}${NB}<small>${dealWord(d.secondCount)}</small></div>
        <div class="sub">${money(d.secondSum)}</div>
      </div>
      <div class="tile tile-missed${d.missedCount > 0 ? " is-bad" : ""}" data-radar-counter="missed">
        <span class="label">Пропущенные сроки</span>
        <div class="v${d.missedCount > 0 ? " bad" : ""}">${fmt(d.missedCount)}${NB}<small>${lotWord(d.missedCount)}</small></div>
        <div class="sub">${money(d.missedSum)} · за 7 дней</div>
      </div>
    `;

    const renderGridHtml = (d) => `
      ${d.isSearch && !d.foundAny ? `<p class="radar-empty muted" role="status" style="grid-column:1/-1;margin:0;font-size:13px;">Ничего не найдено</p>` : ""}
      ${renderColumn("submitToday", d.submitColTitle, "01", d.submitCards, state, state.hintsFor, groupKey)}
      ${renderColumn("discussion", "Успеть с замечанием", "02", d.discCards, state, state.hintsFor, groupKey)}
      ${renderColumn("secondChance", "Второй шанс", "03", d.secondCards, state, state.hintsFor, groupKey)}
    `;

    const prevInput = container.querySelector(".radar-search-input");
    const savedSelection = prevInput && document.activeElement === prevInput
      ? {
          start: prevInput.selectionStart,
          end: prevInput.selectionEnd,
          dir: prevInput.selectionDirection || "none"
        }
      : null;

    const initialData = computeViewData();

    const html = `
      <section class="block reveal in radar-section">
        <div class="radar-kpis kpis">
          ${renderKpisHtml(initialData)}
        </div>

        <div class="radar-filters-bar">
          <div class="radar-search-wrap">
            <input type="search" class="radar-search-input" placeholder="Поиск по заказчику, БИН, номеру лота или товару…" value="${esc(state.searchQuery)}">
          </div>

          <div class="radar-chips-row">
            ${viewer ? "" : `
            <div class="radar-filter-group">
              <span class="filter-legend">Менеджер:</span>
              <div class="chips">
                <button type="button" data-radar-mgr="" aria-pressed="${String(!state.managerId)}">Вся команда</button>
                ${managers.map(([id, name]) => `<button type="button" data-radar-mgr="${esc(id)}" aria-pressed="${String(state.managerId === id)}">${esc(name)}</button>`).join("")}
              </div>
            </div>
            `}

            ${methods.length > 1 ? `
              <div class="radar-filter-group">
                <span class="filter-legend">Способ:</span>
                <div class="chips">
                  <button type="button" data-radar-method="" aria-pressed="${String(!state.method)}">Все</button>
                  ${methods.map(m => `<button type="button" data-radar-method="${esc(m)}" aria-pressed="${String(state.method === m)}">${esc(m)}</button>`).join("")}
                </div>
              </div>
            ` : ""}

            <div class="radar-filter-group">
              <span class="filter-legend">Срок подачи:</span>
              <div class="chips">
                <button type="button" data-radar-time="all" aria-pressed="${String(state.timeFilter === "all")}">Все в приёме</button>
                <button type="button" data-radar-time="48h" aria-pressed="${String(state.timeFilter === "48h")}">До 48 ч</button>
                <button type="button" data-radar-time="today" aria-pressed="${String(state.timeFilter === "today")}">Сегодня</button>
              </div>
            </div>
          </div>
        </div>

        <div class="radar-grid">
          ${renderGridHtml(initialData)}
        </div>

        <div class="radar-missed-wrap"></div>
      </section>
    `;

    container.innerHTML = html;
    if (window.__enhanceXScroll) window.__enhanceXScroll(container);

    const kpisEl = container.querySelector(".radar-kpis");
    const gridEl = container.querySelector(".radar-grid");
    const missedEl = container.querySelector(".radar-missed-wrap");

    // toggle не всплывает: слушаем каждый новый <details>, чтобы раскрытый список пережил фильтры и поиск.
    const renderMissedBlock = (d) => {
      if (!missedEl) return;
      missedEl.innerHTML = renderMissed(d.missedCount, d.missedCards, state.missedOpen, groupKey);
      const details = missedEl.querySelector("details.radar-missed");
      if (details) details.addEventListener("toggle", () => { state.missedOpen = details.open; if (window.__enhanceXScroll) window.__enhanceXScroll(missedEl); });
      if (window.__enhanceXScroll) window.__enhanceXScroll(missedEl);
    };
    renderMissedBlock(initialData);
    ensureLiveTimer();
    if (state.pendingHighlight) {
      const q = state.pendingHighlight;
      state.pendingHighlight = "";
      const cards = [...container.querySelectorAll(".radar-card, .radar-missed-row")];
      const match = cards.find((el) => (el.dataset.searchKeys || "").toLowerCase().includes(q) || (el.dataset.dealId || "").toLowerCase() === q) || cards[0];
      if (match) requestAnimationFrame(() => applyHighlight(match));
    }

    const updateDynamicContent = () => {
      const d = computeViewData();
      if (kpisEl) kpisEl.innerHTML = renderKpisHtml(d);
      if (gridEl) gridEl.innerHTML = renderGridHtml(d);
      renderMissedBlock(d);
      if (window.__enhanceXScroll) window.__enhanceXScroll(container);
    };

    const syncPressedChips = () => {
      container.querySelectorAll("button[data-radar-mgr]").forEach(btn => {
        btn.setAttribute("aria-pressed", String((btn.dataset.radarMgr || "") === state.managerId));
      });
      container.querySelectorAll("button[data-radar-method]").forEach(btn => {
        btn.setAttribute("aria-pressed", String((btn.dataset.radarMethod || "") === state.method));
      });
      container.querySelectorAll("button[data-radar-time]").forEach(btn => {
        btn.setAttribute("aria-pressed", String((btn.dataset.radarTime || "all") === state.timeFilter));
      });
    };

    // ?q= и текущий ?f= в hash: replaceState без новой записи истории и без перерисовки input (курсор/выделение целы).
    const syncHashQuery = () => {
      const q = (state.searchQuery || "").trim();
      const params = new URLSearchParams();
      if (q) params.set("q", q);
      if (state.timeFilter === "today" || state.timeFilter === "48h") params.set("f", state.timeFilter);
      const qs = params.toString();
      const next = `#${tab}${qs ? `?${qs}` : ""}`;
      if (window.location.hash === next) return;
      try {
        history.replaceState(null, "", next);
      } catch { /* file:// или запрет истории: поиск продолжает работать. */ }
    };

    // Wire search input: update only the columns without touching the input element, preserving cursor & selection
    const searchInput = container.querySelector(".radar-search-input");
    if (searchInput) {
      if (savedSelection) {
        searchInput.focus();
        if (savedSelection.start !== null && savedSelection.end !== null) {
          searchInput.setSelectionRange(savedSelection.start, savedSelection.end, savedSelection.dir);
        }
      }
      searchInput.addEventListener("input", () => {
        state.searchQuery = searchInput.value;
        const d = computeViewData();
        if (kpisEl) kpisEl.innerHTML = renderKpisHtml(d);
        if (gridEl) gridEl.innerHTML = renderGridHtml(d);
        renderMissedBlock(d);
        if (window.__enhanceXScroll) window.__enhanceXScroll(container);
        syncHashQuery();
      });
    }

    // Wire clicks on filters and expand buttons
    container.onclick = (e) => {
      const copyBtn = e.target.closest("button[data-radar-copy]");
      if (copyBtn) {
        e.preventDefault();
        const card = radarCopyCards.get(copyBtn.dataset.radarCopy || "");
        const statusEl = copyBtn.closest(".radar-card, .radar-missed-row")?.querySelector(".radar-copy-status");
        if (!card) {
          if (statusEl) statusEl.textContent = "Не удалось скопировать";
          return;
        }
        const text = buildChatCopyText(card);
        copyTextToClipboard(text).then((copied) => {
          if (statusEl) statusEl.textContent = copied ? "Скопировано" : "Не удалось скопировать";
        });
        return;
      }

      const expandBtn = e.target.closest("button[data-radar-expand]");
      if (expandBtn) {
        const col = expandBtn.dataset.radarExpand;
        state.expandedCol[col] = true;
        const d = computeViewData();
        if (gridEl) gridEl.innerHTML = renderGridHtml(d);
        if (window.__enhanceXScroll) window.__enhanceXScroll(container);
        return;
      }

      const mgrBtn = e.target.closest("button[data-radar-mgr]");
      if (mgrBtn) {
        state.managerId = mgrBtn.dataset.radarMgr || "";
        state.manualFilter = true;
        syncPressedChips();
        updateDynamicContent();
        return;
      }

      const methodBtn = e.target.closest("button[data-radar-method]");
      if (methodBtn) {
        state.method = methodBtn.dataset.radarMethod || "";
        syncPressedChips();
        updateDynamicContent();
        return;
      }

      const timeBtn = e.target.closest("button[data-radar-time]");
      if (timeBtn) {
        state.timeFilter = timeBtn.dataset.radarTime || "all";
        syncPressedChips();
        updateDynamicContent();
        syncHashQuery();
        return;
      }
    };
  };
})();
