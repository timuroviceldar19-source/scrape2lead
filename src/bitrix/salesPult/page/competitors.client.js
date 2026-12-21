// Client-side rendering for "Конкуренты ИП" and "Конкуренты КТ" tabs
(function () {
  "use strict";

  const MONTHS = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь"];
  const MONTHS_S = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
  const NBSP = "\u00a0";
  const cleanQuotes = (s) => String(s ?? "").replace(/""+/g, '"');
  const esc = (s) => cleanQuotes(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const nf0 = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });
  const nf1 = new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const fmt = (n) => nf0.format(Math.round(n || 0));
  const mln = (n) => nf1.format((n || 0) / 1e6);
  const money = (n) => (n == null ? "—" : n >= 1e6 ? `${mln(n)}${NBSP}млн${NBSP}₸` : `${fmt(n)}${NBSP}₸`);
  const fmtPct1 = (n) => (n == null ? "—" : `${nf1.format(n)}%`);
  const ddmm = (d) => (d && d.length >= 10 ? `${d.slice(8, 10)}.${d.slice(5, 7)}` : "—");
  const formatAlmatyUpdated = (raw) => {
    const s = String(raw ?? "").trim();
    if (!s) return "";
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return ddmm(s);
    const utc5 = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::\d{2})?(?:\s*\(UTC\+5\))?$/.exec(s);
    if (utc5) return `${utc5[3]}.${utc5[2]} ${utc5[4]}:${utc5[5]} (UTC+5)`;
    const ms = Date.parse(s);
    if (Number.isNaN(ms)) return s;
    const d = new Date(ms + 5 * 3600000).toISOString();
    return `${d.slice(8, 10)}.${d.slice(5, 7)} ${d.slice(11, 16)} (UTC+5)`;
  };
  const plural = (n, f) => {
    const a = Math.abs(n) % 100, b = a % 10;
    return `${fmt(n)} ${a > 10 && a < 20 ? f[2] : b === 1 ? f[0] : b > 1 && b < 5 ? f[1] : f[2]}`;
  };
  const short = (s, n = 72) => {
    const t = cleanQuotes(s).replace(/\s+/g, " ").trim();
    return t.length > n ? t.slice(0, n - 1) + "…" : t;
  };
  const tooShort = (s, n = 44) =>
    short(cleanQuotes(s).replace(/^(?:Товарищество с ограниченной ответственностью|ТОО)\s*/i, "ТОО ").replace(/\s+/g, " "), n);

  const head = (idx, title, meta = "") => `<div class="block-head"><h2><span class="idx">${idx}</span>${title}</h2><span class="meta">${meta}</span></div>`;
  const link = (url, label) => {
    let ok = false;
    try { const u = new URL(url); ok = u.protocol === "https:"; } catch {}
    return ok ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>` : esc(label);
  };

  const validMonth = (m) => typeof m === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
  const monthLabel = (m) => {
    if (!validMonth(m)) return "весь период";
    const idx = Number(m.slice(5, 7)) - 1;
    return `${MONTHS[idx] || m} ${m.slice(0, 4)}`;
  };

  // Фактические месяцы периода группы (для подписи «авг–окт 2026» вместо голого «2026»).
  const groupMonths = (base) => {
    if (!base) return [];
    const keys = [
      ...((base.months || []).map((m) => m && m.m)),
      ...Object.keys(base.monthViews || {})
    ].filter(validMonth);
    return [...new Set(keys)].sort();
  };
  const periodLabel = (base, period) => {
    if (validMonth(period)) return monthLabel(period);
    const months = groupMonths(base);
    if (!months.length) return "весь период";
    if (months.length === 1) return monthLabel(months[0]);
    const first = months[0], last = months[months.length - 1];
    const y1 = first.slice(0, 4), y2 = last.slice(0, 4);
    const m1 = MONTHS_S[Number(first.slice(5, 7)) - 1] || first.slice(5, 7);
    const m2 = MONTHS_S[Number(last.slice(5, 7)) - 1] || last.slice(5, 7);
    return y1 === y2 ? `${m1}–${m2} ${y1}` : `${m1} ${y1} – ${m2} ${y2}`;
  };

  window.__competitorsMonths = function (groupView) {
    if (!groupView) return [];
    return ["all", ...groupMonths(groupView)];
  };

  window.__competitorsViewForPeriod = function (groupView, period) {
    if (!groupView) return null;
    const key = period === "all" || validMonth(period) ? period : "all";
    if (groupView.monthViews && Object.prototype.hasOwnProperty.call(groupView.monthViews, key)) {
      return groupView.monthViews[key];
    }
    if (groupView.monthViews && Object.prototype.hasOwnProperty.call(groupView.monthViews, "all")) {
      return groupView.monthViews.all;
    }
    return groupView;
  };

  function priceCell(t) {
    if (!t || !t.n) return `<span class="dim">—</span>`;
    return `<span class="num">${fmt(t.med)}${NBSP}₸</span><span class="dim sub">${fmt(t.min)}–${fmt(t.max)} · n=${fmt(t.n)}</span>`;
  }

  const hasLossesData = (L) => {
    if (!L) return false;
    const R = L.rejected || {};
    const H = L.lostHeadToHead || {};
    return Boolean(
      R.count || (R.byReason && R.byReason.length) ||
      H.byPrice?.count || H.byCondDiscount?.count ||
      L.recentCheaper?.count
    );
  };

  // 01 «Потери по причинам»: только рендер готового V.losses (считает src/kz/competitors/losses.ts).
  function renderLosses(L, idx, groupKey, periodText, isAllPeriod) {
    const R = L.rejected;
    const H = L.lostHeadToHead;
    const headingId = `comp-losses-h-${groupKey}`;
    const maxSum = Math.max(1, ...R.byReason.map((r) => r.sumOur));

    const totalHtml = R.count
      ? `<p class="loss-total">Отклонено <b>${plural(R.count, ["заявка", "заявки", "заявок"])}</b> на <b>${money(R.sumOur)}</b>${R.cheaperCount
          ? `, из них <b class="bad">${fmt(R.cheaperCount)}</b> при цене ниже победителя — это <b class="bad">${money(R.cheaperSumOur)}</b>`
          : ""}</p>`
      : `<p class="loss-total">Отклонённых заявок группы за ${isAllPeriod ? "период" : "месяц"} нет.</p>`;

    const recent = L.recentCheaper;
    const recentHtml = recent && recent.count
      ? `<p class="loss-recent"><span class="tag bad">за ${plural(recent.days, ["день", "дня", "дней"])}</span> ${plural(recent.count, ["отклонение", "отклонения", "отклонений"])} при цене ниже победителя на ${money(recent.sumOur)}: ${recent.lots.map((l) => link(l.url, l.lotNumber)).join(", ")}</p>`
      : "";

    const main = R.byReason.find((r) => r.key !== "other");
    // Что делать по главной причине: у каждой категории своё действие (несоответствие ТС — не про документы).
    const LOSS_ACTIONS = {
      tech_mismatch: "Сверяйте характеристики товара с ТС заказчика до подачи.",
      software_docs: "Подготовьте документы на ПО заранее, до следующих подач.",
      manufacturer_letter: "Запросите письма производителя заранее, до следующих подач.",
      security: "Проверяйте обеспечение заявки до подачи.",
      documents: "Исправьте этот пакет документов до следующих подач."
    };
    const actionHtml = main
      ? `<p class="loss-action">Главная причина — <b>«${esc(main.label)}»</b>: ${plural(main.count, ["лот", "лота", "лотов"])} на ${money(main.sumOur)}. ${esc(LOSS_ACTIONS[main.key] || LOSS_ACTIONS.documents)}</p>`
      : "";

    const reasonsHtml = R.byReason.map((r) => {
      const w = Math.max(2, (r.sumOur / maxSum) * 100);
      const lotsHtml = r.lots.map((l) => {
        const pct = l.cheaper && l.ourPrice != null && l.winnerPrice ? ((l.winnerPrice - l.ourPrice) / l.winnerPrice) * 100 : null;
        const badge = l.cheaper
          ? `<span class="tag bad">${pct != null && pct >= 0.05 ? `ниже победителя на ${nf1.format(pct)}%` : "дешевле победителя"}</span>`
          : "";
        return `<div class="r loss-lot">
          <span class="num">${ddmm(l.date)}</span>
          <span class="cust">${link(l.url, l.lotNumber)} · ${esc(l.ourCompany)}</span>
          <span>${badge}</span>
          <span class="num">${l.ourPrice != null ? money(l.ourPrice) : "—"}<span class="dim sub">${l.winnerPrice != null ? `победитель ${money(l.winnerPrice)}` : ""}</span></span>
        </div>`;
      }).join("");
      const more = r.count > r.lots.length
        ? `<p class="more">и ещё ${plural(r.count - r.lots.length, ["лот", "лота", "лотов"])}</p>`
        : "";
      return `<details class="cust-d loss-d" data-loss-reason="${esc(r.key)}"><summary class="r loss-row">
          <span class="cust loss-nm">${esc(r.label)}<span class="dim sub">${r.cheaperCount ? `ниже цены победителя: ${fmt(r.cheaperCount)}` : "все дороже победителя или без итога"}</span></span>
          <span class="loss-bar" aria-hidden="true"><span class="hbar"><span class="bad" style="width:${w.toFixed(1)}%"></span></span></span>
          <span class="num">${plural(r.count, ["лот", "лота", "лотов"])}</span>
          <span class="num">${money(r.sumOur)}</span>
        </summary><div class="cust-list rows">${lotsHtml}${more}</div></details>`;
    }).join("");

    const h2hHtml = H.byPrice.count || H.byCondDiscount.count
      ? `<p class="loss-h2h">Проиграли по цене: <b>${plural(H.byPrice.count, ["лот", "лота", "лотов"])}</b>${H.byPrice.count ? ` на ${money(H.byPrice.sumOur)}, дороже победителей на ${money(Math.max(0, H.byPrice.sumGap))}` : ""} · по условной скидке: <b>${plural(H.byCondDiscount.count, ["лот", "лота", "лотов"])}</b>${H.byCondDiscount.count ? ` на ${money(H.byCondDiscount.sumOur)}` : ""}</p>`
      : `<p class="loss-h2h">Проигрышей по цене и по условной скидке за ${isAllPeriod ? "период" : "месяц"} нет.</p>`;

    return `<section class="block reveal in comp-losses" aria-labelledby="${headingId}">
      <div class="block-head"><h2 id="${headingId}"><span class="idx">${idx}</span>Потери по причинам · ${esc(periodText)}</h2><span class="meta">F3 и партнёры · без НДС · лот считается один раз</span></div>
      ${totalHtml}
      ${recentHtml}
      ${actionHtml}
      ${reasonsHtml ? `<div class="loss-reasons rows">${reasonsHtml}</div>` : ""}
      ${h2hHtml}
    </section>`;
  }

  const TOP_ROWS_LIMIT = 15;
  const expandedState = new WeakMap();

  window.__renderCompetitorsTab = function (key, COMP, el, selectedPeriod) {
    if (!el) return;
    const isIp = key === "competitors-ip" || key === "ИП";
    const base = isIp ? COMP?.ip : COMP?.kt;
    const V = window.__competitorsViewForPeriod(base, selectedPeriod);
    const updatedText = formatAlmatyUpdated(COMP?.updatedAt);
    const freshnessBanner = COMP?.stale
      ? (updatedText
          ? `<div class="note-warn">Данные конкурентов не обновлены с ${esc(updatedText)}</div>`
          : `<div class="note-warn">Данные конкурентов устарели · Дата обновления неизвестна</div>`)
      : (updatedText
          ? `<div class="source-freshness">Данные конкурентов обновлены ${esc(updatedText)}</div>`
          : `<div class="source-freshness is-unknown">Дата обновления неизвестна</div>`);
    if (!V || !base) {
      el.innerHTML = `${freshnessBanner}<section class="block"><p class="lead">${esc(COMP?.error || "Данные конкурентов ещё собираются.")}</p></section>`;
      if (window.__enhanceXScroll) window.__enhanceXScroll(el);
      return;
    }

    const activePeriod = window.__competitorsMonths(base).includes(selectedPeriod) ? selectedPeriod : "all";
    const scopeKey = `${key}:${activePeriod}`;
    let exp = expandedState.get(el);
    if (!exp || exp.scope !== scopeKey) {
      exp = { scope: scopeKey, competitors: false };
      expandedState.set(el, exp);
    }
    const periodText = periodLabel(base, activePeriod);
    const isAllPeriod = activePeriod === "all";
    const S = V.summary || {};
    let blockNo = 0;
    const nextIdx = () => String(++blockNo).padStart(2, "0");
    let html = freshnessBanner;

    // 01 Потери по причинам — только если есть реальные данные (иначе блок не рендерится).
    if (hasLossesData(V.losses)) {
      html += renderLosses(V.losses, nextIdx(), isIp ? "ip" : "kt", periodText, isAllPeriod);
    }

    // 02 Кто забирает лоты: сводка открытых конкурсов + помесячный график + рейтинг участников.
    const comps = Array.isArray(V.competitors) ? V.competitors : [];
    const hasRankingData = comps.length > 0;
    if (hasRankingData) {
      const months = base.months || [];
      const maxLots = Math.max(1, ...months.map((m) => m.lots || 0));
      const useSumBars = months.some((m) => m.wonSum > 0);
      const barMax = useSumBars ? Math.max(1, ...months.map((m) => m.wonSum)) : maxLots;

      const chartHtml = months.length
        ? `<div class="comp-chart" style="--m-count:${months.length}">
          <div class="months">${months.map((m) => {
            const val = useSumBars ? m.wonSum : m.lots;
            const hPct = Math.max(2, (val / barMax) * 100);
            const ourPct = val > 0 && useSumBars ? Math.min(100, (m.ourWonSum / val) * 100) : 0;
            const lab = useSumBars ? fmt(m.wonSum / 1e6) : fmt(m.lots);
            return `<div class="col" role="button" tabindex="0" data-m="${esc(m.m)}" aria-current="${String(m.m === activePeriod)}" title="${esc(monthLabel(m.m))}: ${fmt(m.lots)} лотов, побед на ${money(m.wonSum)}"><div class="tot" style="height:${hPct.toFixed(1)}%"><span class="lab">${lab}</span><div class="our" style="height:${ourPct.toFixed(1)}%"></div></div></div>`;
          }).join("")}</div>
          <div class="mlabels">${months.map((m) => {
            const mIdx = Number(m.m.slice(5)) - 1;
            const wonShare = m.lots ? Math.round((m.wonLots / m.lots) * 100) : 0;
            return `<span role="button" tabindex="0" data-m="${esc(m.m)}" aria-current="${String(m.m === activePeriod)}"><span class="m-name">${MONTHS_S[mIdx] || m.m}</span><span class="m-pct">${fmt(m.lots)}${NBSP}л.<br>${wonShare}%</span></span>`;
          }).join("")}</div>
        </div>`
        : "";

      const heroHtml = `<div class="hero comp-hero">
        <div>
          <span class="label">Состоялось лотов</span>
          <div class="hero-num"><span class="big">${fmt(S.wonLots)}</span><span class="of" data-comp-lots="${fmt(S.lotsTotal)}">/ ${fmt(S.lotsTotal)}</span></div>
          <div class="hero-amt">${money(S.wonSum)} <span class="muted">сумма побед${S.ourWinsCount ? ` · наши (F3 + партнёры): ${fmt(S.ourWinsCount)} на ${money(S.ourWinsSum)}` : ""}</span></div>
          <div class="readout comp-readout">
            <div><span class="label">Заявок / отклонено</span><div class="v">${fmt(S.bidsTotal)}<small> · ${fmtPct1(S.rejectedSharePct)} откл. (${fmt(S.bidsRejected)})</small></div></div>
            <div><span class="label">Скидка от плана</span><div class="v">${fmtPct1(S.avgDiscountPct)}<small>${S.medianDiscountPct != null ? ` · мед. ${fmtPct1(S.medianDiscountPct)}` : ""}</small></div></div>
          </div>
        </div>
        ${chartHtml ? `<div>${chartHtml}</div>` : ""}
      </div>`;

      const indexedComps = comps.map((c, idx) => ({ c, idx }));
      const collapsedComps = indexedComps.filter(({ c, idx }) => idx < TOP_ROWS_LIMIT || c.us);
      const visibleComps = exp.competitors ? indexedComps : collapsedComps;
      const hasMoreComps = indexedComps.length > collapsedComps.length;

      const compRowsHtml = visibleComps.map(({ c, idx }) => {
        const lotsHtml = c.lotList.map((l) => {
          const outcomeTag = l.isWinner
            ? `<span class="tag good">Победа</span>`
            : l.isSecond
            ? `<span class="tag">2-е место</span>`
            : l.admittedStatus === "Отклонен"
            ? `<span class="tag warn">Отклонён</span>`
            : `<span class="tag">Допущен</span>`;
          return `<div class="r comp-lot-row${c.us ? " us" : ""}">
            <span class="num">${ddmm(l.date)}</span>
            <span class="cust" title="${esc(l.customerName)}">${link(l.url, l.lotNumber)} · ${esc(short(l.customerName, 70))}<span class="dim sub">${esc(l.kind)} · ${esc(l.status)}${l.rejectionShort ? ` · Причина: ${esc(l.rejectionShort)}` : ""}</span></span>
            <span>${outcomeTag}</span>
            <span class="num">${l.bidTotalPrice != null ? money(l.bidTotalPrice) : "—"}<span class="dim sub">${l.discountPct != null ? `скидка ${fmtPct1(l.discountPct)}` : ""}${l.otpKtpPct > 0 ? ` · ОТП ${fmtPct1(l.otpKtpPct)}` : ""}</span></span>
          </div>`;
        }).join("");
        const moreLots = c.totalLotsInList > c.lotList.length
          ? `<p class="more">и ещё ${plural(c.totalLotsInList - c.lotList.length, ["лот", "лота", "лотов"])}</p>`
          : "";
        const nameBlock = `<span class="nm" title="${esc(c.name)}">${esc(tooShort(c.name, 42))}${c.us ? ' <span class="tag good">мы</span>' : ""}<span class="dim sub">БИН ${esc(c.bin)}</span></span>`;
        const summaryRow = `<span class="rk">${idx + 1}</span>${nameBlock}<span class="num" data-l="Заявок">${fmt(c.bids)}</span><span class="num" data-l="Доп. / Откл.">${fmt(c.admitted)} / ${fmt(c.rejected)}</span><span class="num" data-l="Побед (2-х)">${fmt(c.wins)}${c.secondPlaces ? ` (${fmt(c.secondPlaces)})` : ""}</span><span class="num" data-l="Победы / допуски">${fmtPct1(c.winRateAdmittedPct)}</span><span class="num" data-l="Сумма побед">${money(c.wonSum)}</span><span class="num" data-l="Мед. скидка">${fmtPct1(c.medianDiscountPct)}</span><span class="num" data-l="Усл. скидка">${fmtPct1(c.meanCondDiscountPct)}</span><span class="num" data-l="ОТП/КТП">${fmt(c.otpKtpCount)}</span>`;
        return `<details class="cust-d"><summary class="r${c.us ? " us" : ""}">${summaryRow}</summary><div class="cust-list rows">${lotsHtml}${moreLots}</div></details>`;
      }).join("");

      const compMoreBtn = hasMoreComps
        ? `<div class="comp-more-wrap"><button type="button" class="btn-toggle-portal comp-more-btn" data-comp-more="competitors">${exp.competitors ? "Свернуть до топ-15" : `Показать всех (${fmt(comps.length)})`}</button></div>`
        : "";

      html += `<section class="block reveal in">
        ${head(nextIdx(), `Кто забирает лоты · ${esc(periodText)}`, `открытые конкурсы · ${fmt(S.wonLots)} из ${fmt(S.lotsTotal)} лотов · ${fmt(V.competitorsTotal ?? comps.length)} участников · без НДС`)}
        ${heroHtml}
        <div class="comp-table rows">
          <div class="r head"><span></span><span class="label">Участник / БИН</span><span class="label">Заявок</span><span class="label">Доп./Откл.</span><span class="label">Побед (2-х)</span><span class="label">Победы / допуски</span><span class="label">Сумма побед</span><span class="label">Мед. скидка</span><span class="label">Усл. скидка</span><span class="label">ОТП/КТП</span></div>
          ${compRowsHtml || '<p class="muted">Участников за этот период нет</p>'}
        </div>
        ${compMoreBtn}
      </section>`;
    }

    // 03 Цены против F3 — только если есть реальные строки с данными (иначе блок не рендерится).
    const priceRowsReal = [
      ...((V.prices && Array.isArray(V.prices.rows)) ? V.prices.rows : []),
      ...((V.prices && V.prices.kitsRow) ? [V.prices.kitsRow] : [])
    ].filter((row) => row && [row.plan, row.compAdmitted, row.compWinner, row.ourAdmitted, row.ourWinner]
      .some((s) => s && Number(s.n) > 0));

    if (priceRowsReal.length) {
      const renderPriceRow = (row) => `<div class="r">
        <span class="nm">${esc(row.label)} <span class="dim">${plural(row.lotsCount, ["лот", "лота", "лотов"])}</span></span>
        <span data-l="План">${priceCell(row.plan)}</span>
        <span data-l="Конкуренты (допущ.)">${priceCell(row.compAdmitted)}</span>
        <span data-l="Конкуренты (победы)">${priceCell(row.compWinner)}</span>
        <span data-l="Наши (допущ.)">${priceCell(row.ourAdmitted)}</span>
        <span data-l="Наши (победы)">${priceCell(row.ourWinner)}</span>
      </div>`;
      const hasKits = Boolean(V.prices && V.prices.kitsRow && priceRowsReal.includes(V.prices.kitsRow));
      const excludedTypos = Number(V.prices && V.prices.excludedTypoCount) || 0;
      html += `<section class="block reveal in">
        ${head(nextIdx(), `Цены против F3 · ${esc(periodText)}`, `без НДС · однотоварные лоты${hasKits ? " · комплекты отдельно" : ""}${excludedTypos ? ` · отсечено опечаток: ${fmt(excludedTypos)}` : ""}`)}
        <div class="comp-prices rows">
          <div class="r head"><span class="label">${isIp ? "Диагональ / группа" : "Вид техники"}</span><span class="label">План</span><span class="label">Конкуренты допущ.</span><span class="label">Конкуренты победы</span><span class="label">Наши допущ.</span><span class="label">Наши победы</span></div>
          ${priceRowsReal.map(renderPriceRow).join("")}
        </div>
      </section>`;
    }

    // Если данных нет ни в одном блоке — один короткий empty-state без индекса и пустого заголовка.
    if (blockNo === 0) {
      html += `<section class="block reveal in"><p class="lead">Данных конкурентов за ${esc(periodText)} нет.</p></section>`;
    }

    el.innerHTML = html;
    el.querySelectorAll("[data-comp-more]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (btn.getAttribute("data-comp-more") === "competitors") {
          exp.competitors = !exp.competitors;
          window.__renderCompetitorsTab(key, COMP, el, selectedPeriod);
        }
      });
    });
    if (window.__enhanceXScroll) window.__enhanceXScroll(el);
  };
})();
