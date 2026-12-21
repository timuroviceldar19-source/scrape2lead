(function () {
  const META = window.__SUPPLIERS_META__ || { feeds: [], countsByCategory: {}, totalOffers: 0, usdKztRate: 500 };
  const B24_EMBED = window.__B24_EMBED__ || null;

  function authHeaders(extra) {
    const h = Object.assign({}, extra || {});
    if (B24_EMBED && B24_EMBED.token) {
      h["Authorization"] = `Bearer ${B24_EMBED.token}`;
    }
    return h;
  }

  const CATEGORIES = [
    { id: "all", label: "Все категории" },
    { id: "pc", label: "ПК" },
    { id: "monoblock", label: "Моноблоки" },
    { id: "laptop", label: "Ноутбуки" },
    { id: "components", label: "Комплектующие" },
    { id: "panel", label: "Панели" },
    { id: "printer", label: "Принтеры" }
  ];
  const CAT_LABEL = Object.fromEntries(CATEGORIES.map((c) => [c.id, c.label]));

  const state = {
    offers: [],
    filtered: [],
    category: "all",
    supplier: "all",
    sort: "price_asc",
    query: "",
    limit: 100,
    markupPct: 20,
    cart: [] // { offer, quantity, sellPrice }
  };

  const els = {
    liveText: document.getElementById("liveText"),
    heroStats: document.getElementById("heroStats"),
    searchInput: document.getElementById("searchInput"),
    supplierFilter: document.getElementById("supplierFilter"),
    sortSelect: document.getElementById("sortSelect"),
    categoryPills: document.getElementById("categoryPills"),
    resultsCount: document.getElementById("resultsCount"),
    noQtyResults: document.getElementById("noQtyResults"),
    ratePill: document.getElementById("ratePill"),
    offersBody: document.getElementById("offersBody"),
    moreRow: document.getElementById("moreRow"),
    loadMoreBtn: document.getElementById("loadMoreBtn"),
    kpCount: document.getElementById("kpCount"),
    clearCartBtn: document.getElementById("clearCartBtn"),
    dealIdInput: document.getElementById("dealIdInput"),
    markupPresets: document.getElementById("markupPresets"),
    kpItems: document.getElementById("kpItems"),
    kpSummary: document.getElementById("kpSummary"),
    sumCost: document.getElementById("sumCost"),
    sumMargin: document.getElementById("sumMargin"),
    sumSell: document.getElementById("sumSell"),
    sendDealBtn: document.getElementById("sendDealBtn"),
    copyListBtn: document.getElementById("copyListBtn"),
    kpStatus: document.getElementById("kpStatus"),
    feedsSummaryCount: document.getElementById("feedsSummaryCount"),
    feedsGrid: document.getElementById("feedsGrid")
  };

  function esc(str) {
    return String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  }

  function fmtKzt(num) {
    return `${Math.round(Number(num) || 0).toLocaleString("ru-RU")} ₸`;
  }

  function fmtDateShort(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
    return d.toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  }

  function fmtDateOnly(iso) {
    if (!iso) return "";
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso));
    if (m) return `${m[3]}.${m[2]}.${m[1]}`;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleDateString("ru-RU");
  }

  // Честная подпись курса: значение не подменяем, показываем источник и дату файла прайса (если она есть).
  function ratePillText(meta) {
    const rate = (meta && meta.usdKztRate) || 500;
    const base = `Курс ${rate} ₸/$`;
    const source = meta && meta.usdKztRateSource;
    if (source === "supplier-pricelist") {
      const label = (meta && meta.usdKztRateSourceLabel) || "поставщик не указан";
      const asOf = meta && meta.usdKztRateAsOf
        ? `файл прайса от ${fmtDateOnly(meta.usdKztRateAsOf)}`
        : "дата файла не указана";
      return `${base} · курс прайса поставщика (${label}) · ${asOf} · уточнить`;
    }
    if (source === "manual") {
      return `${base} · задан при сборке · без даты, уточнить`;
    }
    if (source === "default") {
      return `${base} · значение по умолчанию · без даты, уточнить`;
    }
    return `${base} · источник не указан · без даты, уточнить`;
  }

  function calcSellPrice(cost, pct) {
    const raw = cost * (1 + pct / 100);
    return Math.ceil(raw / 100) * 100;
  }

  // Поставщик указал «в наличии», но не дал числового остатка (stockQty == null).
  function hasUnknownQty(offer) {
    return offer.stockQty == null;
  }

  function stockText(offer) {
    return hasUnknownQty(offer) ? "кол-во не указано" : offer.stockLabel;
  }

  function updateNoQtyNotes() {
    const totalUnknown = state.offers.filter(hasUnknownQty).length;
    const filteredUnknown = state.filtered.filter(hasUnknownQty).length;
    const heroEl = document.getElementById("heroNoQty");
    if (heroEl) {
      heroEl.textContent = totalUnknown > 0 ? `кол-во не указано у ${totalUnknown.toLocaleString("ru-RU")}` : "";
    }
    if (els.noQtyResults) {
      els.noQtyResults.textContent = filteredUnknown > 0 ? `кол-во не указано у ${filteredUnknown.toLocaleString("ru-RU")}` : "";
    }
  }

  function showStatus(kind, html) {
    els.kpStatus.className = `kp-status ${kind}`;
    els.kpStatus.innerHTML = html;
    els.kpStatus.hidden = false;
  }

  function clearStatus() {
    els.kpStatus.hidden = true;
    els.kpStatus.innerHTML = "";
  }

  function renderHeaderAndMeta() {
    const okFeeds = (META.feeds || []).filter((f) => f.status === "ok").length;
    els.liveText.textContent = `Обновлено ${fmtDateShort(META.generatedAt)} · ${okFeeds} из ${(META.feeds || []).length} поставщиков`;
    const rateText = ratePillText(META);
    els.ratePill.textContent = rateText;
    els.ratePill.title = rateText;

    els.heroStats.innerHTML = `
      <div class="stat-chip"><span class="label">Позиций в наличии</span><span class="stat-val">${(META.totalOffers || 0).toLocaleString("ru-RU")}</span><span class="stat-note" id="heroNoQty"></span></div>
      <div class="stat-chip"><span class="label">Поставщиков</span><span class="stat-val">${okFeeds}</span></div>
    `;

    els.feedsSummaryCount.textContent = `${okFeeds} активных из ${(META.feeds || []).length}`;
    els.feedsGrid.innerHTML = (META.feeds || []).map((f) => `
      <div class="feed-card">
        <div class="feed-card-top">
          <span>${esc(f.supplier)}</span>
          <span class="feed-dot ${esc(f.status)}" title="${esc(f.status)}"></span>
        </div>
        <div class="feed-meta">${f.offerCount.toLocaleString("ru-RU")} поз. · ${fmtDateShort(f.updatedAt)}</div>
        ${f.message ? `<div class="feed-meta">${esc(f.message)}</div>` : ""}
      </div>
    `).join("");

    // Заполнить список поставщиков.
    const opts = ['<option value="all">Все поставщики</option>'];
    for (const f of META.feeds || []) {
      if (f.offerCount > 0) {
        opts.push(`<option value="${esc(f.supplierKey)}">${esc(f.supplier)} (${f.offerCount})</option>`);
      }
    }
    els.supplierFilter.innerHTML = opts.join("");

    // Встроенный режим внутри карточки сделки Bitrix24 (без email).
    if (B24_EMBED) {
      document.body.classList.add("b24-embed");
      if (B24_EMBED.dealId) {
        els.dealIdInput.value = String(B24_EMBED.dealId);
      }
      const banner = document.createElement("div");
      banner.className = "b24-banner";
      const dealLabel = B24_EMBED.dealId ? `Сделка #${B24_EMBED.dealId}` : "Bitrix24";
      banner.innerHTML = `<span><b>${esc(dealLabel)}</b> · ${esc(B24_EMBED.userName || "Сотрудник Bitrix24")}</span><span class="mono">Обновлено ${fmtDateShort(META.generatedAt)}</span>`;
      const mainEl = document.querySelector("main.page");
      if (mainEl) mainEl.prepend(banner);
    }

    // Предзаполнить dealId из ?dealId=... (для встраивания в карточку Bitrix24).
    const params = new URLSearchParams(window.location.search);
    const dealId = params.get("dealId") || params.get("deal_id");
    if (dealId && /^\d+$/.test(dealId)) {
      els.dealIdInput.value = dealId;
    }
  }

  function renderCategoryPills() {
    const counts = META.countsByCategory || {};
    els.categoryPills.innerHTML = CATEGORIES.map((cat) => {
      const cnt = cat.id === "all" ? (META.totalOffers || state.offers.length) : (counts[cat.id] || 0);
      const active = state.category === cat.id ? " active" : "";
      return `<button type="button" class="cat-pill${active}" data-cat="${cat.id}" role="tab" aria-selected="${state.category === cat.id}">${esc(cat.label)} <span class="cnt">${cnt.toLocaleString("ru-RU")}</span></button>`;
    }).join("");
  }

  function applyFilterAndRender() {
    const tokens = state.query
      .toLowerCase()
      .trim()
      .split(/\s+/)
      .filter(Boolean);

    const list = state.offers.filter((offer) => {
      if (state.category !== "all" && offer.category !== state.category) return false;
      if (state.supplier !== "all" && offer.supplierKey !== state.supplier) return false;
      if (tokens.length > 0) {
        for (let i = 0; i < tokens.length; i++) {
          if (!offer._hay.includes(tokens[i])) return false;
        }
      }
      return true;
    });

    if (state.sort === "price_asc") {
      list.sort((a, b) => a.priceKzt - b.priceKzt);
    } else if (state.sort === "price_desc") {
      list.sort((a, b) => b.priceKzt - a.priceKzt);
    } else if (state.sort === "stock_desc") {
      list.sort((a, b) => (b.stockQty ?? 1) - (a.stockQty ?? 1) || a.priceKzt - b.priceKzt);
    } else if (state.sort === "name_asc") {
      list.sort((a, b) => a.name.localeCompare(b.name, "ru"));
    }

    state.filtered = list;
    updateNoQtyNotes();
    renderTable();
  }

  function cartItemById(id) {
    return state.cart.find((item) => item.offer.id === id);
  }

  function renderTable() {
    const total = state.filtered.length;
    const shown = state.filtered.slice(0, state.limit);
    els.resultsCount.textContent = total === 0
      ? "Ничего не найдено — попробуйте упростить запрос"
      : `Показано ${shown.length.toLocaleString("ru-RU")} из ${total.toLocaleString("ru-RU")} позиций`;

    if (shown.length === 0) {
      els.offersBody.innerHTML = '<tr><td colspan="6" class="empty-cell">По выбранным фильтрам товаров в наличии нет.</td></tr>';
      els.moreRow.hidden = true;
      return;
    }

    els.offersBody.innerHTML = shown.map((o) => {
      const inCart = cartItemById(o.id);
      const btnCls = inCart ? "add-btn in-cart" : "add-btn";
      const btnLabel = inCart ? `✓ В КП (${inCart.quantity})` : "+ В КП";
      const usdNote = o.originalCurrency === "USD" && o.originalPrice ? `<span class="price-sub">$${o.originalPrice}</span>` : "";
      const metaParts = [];
      if (o.sku) metaParts.push(`Арт: ${esc(o.sku)}`);
      if (o.warranty && o.warranty !== "0") metaParts.push(`Гарантия: ${esc(o.warranty)}`);
      const unknownQty = hasUnknownQty(o);
      return `
        <tr>
          <td>
            <div class="item-name">${esc(o.name)}</div>
            ${metaParts.length ? `<div class="item-meta">${metaParts.join(" · ")}</div>` : ""}
          </td>
          <td><span class="cat-tag">${esc(CAT_LABEL[o.category] || o.category)}</span></td>
          <td><span class="sup-tag">${esc(o.supplier)}</span></td>
          <td class="num-col"><span class="stock-pill${unknownQty ? " unknown" : ""}">${esc(stockText(o))}</span></td>
          <td class="num-col"><span class="price-main">${fmtKzt(o.priceKzt)}</span>${usdNote}</td>
          <td class="act-col"><button type="button" class="${btnCls}" data-add="${esc(o.id)}">${btnLabel}</button></td>
        </tr>
      `;
    }).join("");

    const remaining = total - shown.length;
    if (remaining > 0) {
      els.moreRow.hidden = false;
      els.loadMoreBtn.textContent = `Показать ещё (${Math.min(remaining, 100)} из ${remaining})`;
    } else {
      els.moreRow.hidden = true;
    }
  }

  function renderCart() {
    els.kpCount.textContent = String(state.cart.length);
    els.clearCartBtn.hidden = state.cart.length === 0;
    const hasItems = state.cart.length > 0;
    els.sendDealBtn.disabled = !hasItems;
    els.copyListBtn.disabled = !hasItems;

    if (!hasItems) {
      els.kpItems.innerHTML = `
        <div class="kp-empty">
          <p>Нажмите <b>+ В КП</b> напротив нужных позиций слева.</p>
          <p class="muted">Цена продажи = закупка + наценка (НДС 16% не добавляется — уточнить). Цену можно поправить вручную перед отправкой в Bitrix24.</p>
        </div>
      `;
      els.kpSummary.hidden = true;
      return;
    }

    els.kpItems.innerHTML = state.cart.map((item, idx) => `
      <div class="kp-item">
        <div class="kp-item-top">
          <div>
            <div class="kp-item-title">${esc(item.offer.name)}</div>
            <div class="kp-item-sup">${esc(item.offer.supplier)} · Закуп ${fmtKzt(item.offer.priceKzt)} · Ост. ${esc(stockText(item.offer))}</div>
          </div>
          <button type="button" class="rm-btn" data-rm="${idx}" title="Убрать" aria-label="Убрать позицию">×</button>
        </div>
        <div class="kp-item-inputs">
          <label class="mini-field">
            <span>Кол-во</span>
            <input type="number" min="1" step="1" value="${item.quantity}" data-qty="${idx}">
          </label>
          <label class="mini-field">
            <span>Цена продажи (₸)</span>
            <input type="number" min="1" step="100" value="${item.sellPrice}" data-sell="${idx}">
          </label>
        </div>
      </div>
    `).join("");

    updateCartTotals();
  }

  function updateCartTotals() {
    let totalCost = 0;
    let totalSell = 0;
    for (const item of state.cart) {
      totalCost += item.offer.priceKzt * item.quantity;
      totalSell += item.sellPrice * item.quantity;
    }
    const margin = totalSell - totalCost;
    const marginPct = totalCost > 0 ? Math.round((margin / totalCost) * 100) : 0;

    els.sumCost.textContent = fmtKzt(totalCost);
    els.sumSell.textContent = fmtKzt(totalSell);
    els.sumMargin.textContent = `${fmtKzt(margin)} (${marginPct >= 0 ? "+" : ""}${marginPct}%)`;
    els.kpSummary.hidden = state.cart.length === 0;
  }

  function addToCart(offerId) {
    const existing = cartItemById(offerId);
    if (existing) {
      existing.quantity += 1;
    } else {
      const offer = state.offers.find((o) => o.id === offerId);
      if (!offer) return;
      state.cart.push({
        offer,
        quantity: 1,
        sellPrice: calcSellPrice(offer.priceKzt, state.markupPct)
      });
    }
    clearStatus();
    renderCart();
    renderTable();
  }

  function applyMarkupToCart(pct) {
    state.markupPct = pct;
    for (const item of state.cart) {
      item.sellPrice = calcSellPrice(item.offer.priceKzt, pct);
    }
    for (const btn of els.markupPresets.querySelectorAll(".preset-btn")) {
      btn.classList.toggle("active", Number(btn.dataset.markup) === pct);
    }
    renderCart();
  }

  async function sendToBitrixDeal() {
    clearStatus();
    const rawDealId = els.dealIdInput.value.replace(/\D/g, "");
    const dealId = Number(rawDealId);
    if (!Number.isInteger(dealId) || dealId <= 0) {
      showStatus("err", "Укажите номер (ID) сделки Bitrix24, например <b>59412</b>.");
      els.dealIdInput.focus();
      return;
    }

    const rows = state.cart.map((item) => ({
      name: item.offer.name,
      price: Number(item.sellPrice),
      quantity: Number(item.quantity),
      sku: item.offer.sku || undefined,
      supplier: item.offer.supplier
    }));

    els.sendDealBtn.disabled = true;
    els.sendDealBtn.textContent = "Отправляем в Bitrix24...";

    try {
      const res = await fetch("/api/deal-add-products", {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ dealId, rows })
      });
      const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
      if (!res.ok || !data.ok) {
        showStatus("err", esc(data.error || `Ошибка отправки (HTTP ${res.status})`));
        return;
      }
      const nextHint = B24_EMBED
        ? " Перейдите на вкладку <b>«Товары»</b> (или обновите карточку), чтобы увидеть позиции и сформировать КП."
        : META.portal
        ? ` <a href="${esc(META.portal)}/crm/deal/details/${dealId}/" target="_blank" rel="noopener">Открыть сделку #${dealId} →</a>`
        : "";
      showStatus(
        "ok",
        `Добавлено <b>${data.addedCount}</b> поз. в сделку #${dealId} (всего в сделке: ${data.totalRows}). В сделку передана ставка НДС 16% (цена с НДС 16% — уточнить).${nextHint}`
      );
    } catch {
      showStatus("err", "Не удалось связаться с сервером. Используйте кнопку «Скопировать список».");
    } finally {
      els.sendDealBtn.disabled = state.cart.length === 0;
      els.sendDealBtn.textContent = "Отправить в сделку Bitrix24";
    }
  }

  async function copyListToClipboard() {
    const lines = state.cart.map((item, i) =>
      `${i + 1}. ${item.offer.name} — ${item.quantity} шт × ${fmtKzt(item.sellPrice)} = ${fmtKzt(item.sellPrice * item.quantity)} (поставщик: ${item.offer.supplier}, закуп: ${fmtKzt(item.offer.priceKzt)})`
    );
    const total = state.cart.reduce((s, x) => s + x.sellPrice * x.quantity, 0);
    lines.push(`Итого (цена с НДС 16% — уточнить): ${fmtKzt(total)}`);
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      showStatus("info", "Список скопирован в буфер обмена — можно вставить в чат или Excel.");
    } catch {
      showStatus("err", "Браузер заблокировал копирование в буфер обмена.");
    }
  }

  // Events
  let searchTimer = null;
  els.searchInput.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.query = els.searchInput.value;
      state.limit = 100;
      applyFilterAndRender();
    }, 80);
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "/" && document.activeElement !== els.searchInput && !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName || "")) {
      e.preventDefault();
      els.searchInput.focus();
    }
  });

  els.supplierFilter.addEventListener("change", () => {
    state.supplier = els.supplierFilter.value;
    state.limit = 100;
    applyFilterAndRender();
  });

  els.sortSelect.addEventListener("change", () => {
    state.sort = els.sortSelect.value;
    applyFilterAndRender();
  });

  els.categoryPills.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-cat]");
    if (!btn) return;
    state.category = btn.dataset.cat;
    state.limit = 100;
    renderCategoryPills();
    applyFilterAndRender();
  });

  els.offersBody.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-add]");
    if (!btn) return;
    addToCart(btn.dataset.add);
  });

  els.loadMoreBtn.addEventListener("click", () => {
    state.limit += 100;
    renderTable();
  });

  els.clearCartBtn.addEventListener("click", () => {
    state.cart = [];
    clearStatus();
    renderCart();
    renderTable();
  });

  els.markupPresets.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-markup]");
    if (!btn) return;
    applyMarkupToCart(Number(btn.dataset.markup));
  });

  els.kpItems.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-rm]");
    if (!btn) return;
    state.cart.splice(Number(btn.dataset.rm), 1);
    renderCart();
    renderTable();
  });

  els.kpItems.addEventListener("input", (e) => {
    const target = e.target;
    if (target.dataset.qty !== undefined) {
      const idx = Number(target.dataset.qty);
      const val = Math.max(1, Math.floor(Number(target.value) || 1));
      if (state.cart[idx]) {
        state.cart[idx].quantity = val;
        updateCartTotals();
      }
    } else if (target.dataset.sell !== undefined) {
      const idx = Number(target.dataset.sell);
      const val = Math.max(1, Number(target.value) || 1);
      if (state.cart[idx]) {
        state.cart[idx].sellPrice = val;
        updateCartTotals();
      }
    }
  });

  els.sendDealBtn.addEventListener("click", sendToBitrixDeal);
  els.copyListBtn.addEventListener("click", copyListToClipboard);

  async function init() {
    renderHeaderAndMeta();
    renderCategoryPills();
    renderCart();

    try {
      const res = await fetch("./suppliers.json", { cache: "no-store", headers: authHeaders() });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload = await res.json();
      state.offers = (payload.offers || []).map((o) => ({
        ...o,
        _hay: `${o.name} ${o.sku || ""} ${o.supplier} ${o.sourceCategory || ""}`.toLowerCase()
      }));
      applyFilterAndRender();
    } catch {
      els.resultsCount.textContent = "Не удалось загрузить suppliers.json";
      els.offersBody.innerHTML = '<tr><td colspan="6" class="empty-cell">Не удалось загрузить каталог поставщиков (<code>suppliers.json</code>).</td></tr>';
    }
  }

  init();
})();
