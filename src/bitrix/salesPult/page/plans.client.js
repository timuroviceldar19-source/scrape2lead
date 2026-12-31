(function () {
  "use strict";

  function stickyPeriodOffset() {
    const bar = document.querySelector(".bar");
    const dl = document.querySelector(".dateline");
    const barBottom = bar ? Math.max(0, bar.getBoundingClientRect().bottom) : 0;
    const dlSticky = dl && getComputedStyle(dl).position === "sticky";
    return barBottom + (dlSticky ? dl.getBoundingClientRect().height : 0);
  }
  const NB = "\u00a0";
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = n => new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 }).format(n || 0);
  const mln = n => new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 }).format((n || 0) / 1e6);
  const money = n => `${mln(n)}${NB}млн${NB}₸`;
  const plural = (n, f) => {
    const a = Math.abs(n) % 100, b = a % 10;
    return `${fmt(n)}${NB}${a > 10 && a < 20 ? f[2] : b === 1 ? f[0] : b > 1 && b < 5 ? f[1] : f[2]}`;
  };
  const WIN_SHARE_MIN_DECIDED = 10;
  const winShare = (won, lost) => won + lost > 0 ? Math.round(won / (won + lost) * 100) : 0;
  const validMonth = m => typeof m === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
  const validYearAll = m => typeof m === "string" && /^\d{4}-all$/.test(m);
  const monthName = m => m === "all" ? "все месяцы" : validYearAll(m) ? `${m.slice(0, 4)} год` : new Intl.DateTimeFormat("ru-RU", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${m}-01T00:00:00Z`));
  const safeHttps = url => {
    try { const u = new URL(String(url || "")); return u.protocol === "https:" && !u.username && !u.password ? u.href : ""; }
    catch { return ""; }
  };
  const dealUrlForId = id => {
    if (!id) return "";
    const portal = typeof PAYLOAD !== "undefined" && PAYLOAD && PAYLOAD.portal ? String(PAYLOAD.portal).replace(/\/+$/, "") : "";
    return portal ? `${portal}/crm/deal/details/${encodeURIComponent(id)}/` : "";
  };
  const fmtShortDate = value => {
    const s = String(value || "").trim();
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
    if (m) return `${m[3]}.${m[2]}`;
    const ms = Date.parse(s);
    if (!Number.isFinite(ms)) return "";
    const iso = new Date(ms + 5 * 3_600_000).toISOString();
    return `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
  };
  window.__planMonths = group => group ? ["all", ...[...new Set((group.months || []).map(m => m.m).filter(validMonth))].sort()] : [];
  window.__planYears = group => group ? [...new Set((group.months || []).map(m => m.m).filter(validMonth).map(m => m.slice(0, 4)))].sort() : [];
  window.__planMonthMatch = (dealMonth, active) => {
    if (active === "all") return true;
    if (validYearAll(active)) return String(dealMonth || "").startsWith(`${active.slice(0, 4)}-`);
    return dealMonth === active;
  };
  const PLAN_CUT_PARTS = ["inWork", "won", "lost", "cancelled", "cancelledFailed", "cancelledOther", "inWorkNew", "inWorkPublished", "inWorkWithLot", "inWorkWithoutLot", "inWorkOther"];
  const emptyPlanCut = () => {
    const cut = {};
    for (const key of PLAN_CUT_PARTS) cut[key] = { sum: 0, count: 0 };
    return cut;
  };
  const mergePlanCut = (target, source) => {
    for (const key of PLAN_CUT_PARTS) {
      const part = source && source[key];
      if (!part) continue;
      target[key].sum += Number(part.sum) || 0;
      target[key].count += Number(part.count) || 0;
    }
    return target;
  };
  // Запасной разрез для срезов без cut (ручные/старые данные): только из легаси-полей total.
  function legacyPlanCut(total) {
    const cut = emptyPlanCut();
    const t = total || {};
    const closedSum = (t.wonSum || 0) + (t.lostSum || 0) + (t.cancelledSum || 0);
    const closedCount = (t.wonCount || 0) + (t.lostCount || 0) + (t.cancelledCount || 0);
    cut.won = { sum: t.wonSum || 0, count: t.wonCount || 0 };
    cut.lost = { sum: t.lostSum || 0, count: t.lostCount || 0 };
    cut.cancelled = { sum: t.cancelledSum || 0, count: t.cancelledCount || 0 };
    cut.cancelledOther = { ...cut.cancelled };
    cut.inWork = { sum: (t.sum || 0) - closedSum, count: (t.count || 0) - closedCount };
    cut.inWorkPublished = { sum: t.publishedSum || 0, count: t.publishedCount || 0 };
    cut.inWorkWithLot = { sum: t.withLotSum || 0, count: t.withLotCount || 0 };
    cut.inWorkWithoutLot = { sum: t.publishedWithoutLotSum || 0, count: t.publishedWithoutLotCount || 0 };
    cut.inWorkNew = { sum: t.newSum || 0, count: t.newCount || 0 };
    cut.inWorkOther = {
      sum: Math.max(0, cut.inWork.sum - cut.inWorkPublished.sum - cut.inWorkNew.sum),
      count: Math.max(0, cut.inWork.count - cut.inWorkPublished.count - cut.inWorkNew.count)
    };
    return cut;
  }
  const planFunnelFromCut = (cut, total) => ({
    plans: { sum: Number(total?.sum) || 0, count: Number(total?.count) || 0 },
    lots: { ...(cut?.inWorkWithLot || { sum: 0, count: 0 }) },
    won: { ...(cut?.won || { sum: 0, count: 0 }) }
  });
  const PLAN_SUMMARY_CSS = `
.plans-summary .plans-outcomes.plans-cut { grid-template-columns: repeat(4, minmax(0, 1fr)); border-top: 1px solid var(--rule-2); border-bottom: 0; }
.plans-summary .plans-outcomes.plans-cut > .plan-cut-tile { padding: 14px 14px 12px 0; border-left: 1px solid var(--rule); border-top: 0; min-width: 0; }
.plans-summary .plans-outcomes.plans-cut > .plan-cut-tile:first-child { padding-left: 0; border-left: 0; }
.plans-summary .plans-outcomes.plans-cut .plan-cut-tile .v { font: 400 clamp(15px, 1.25vw, 18px)/1.25 var(--mono); letter-spacing: -0.03em; margin-top: 6px; white-space: normal; overflow-wrap: anywhere; }
.plans-summary .plans-outcomes.plans-cut .plan-cut-tile .v small { font-size: 12px; color: var(--ink-3); letter-spacing: 0; }
.plans-summary .plan-cut-sub { display: block; margin-top: 6px; font-size: 11px; line-height: 1.35; color: var(--ink-3); overflow-wrap: anywhere; }
.plans-summary .plans-cut-meta { display: flex; flex-wrap: wrap; gap: 6px 14px; align-items: baseline; margin: 10px 0 0; font-size: 12px; color: var(--ink-3); }
.plans-summary .plan-new7-chip { display: inline-flex; flex-wrap: wrap; gap: 4px; padding: 4px 8px; border: 1px dashed var(--rule-3); border-radius: 99px; font: 400 11px/1.4 var(--mono); color: var(--ink-2); max-width: 100%; overflow-wrap: anywhere; }
.plans-summary .plan-cut-check { font: 400 11.5px/1.4 var(--mono); color: var(--ink-2); overflow-wrap: anywhere; }
.plans-summary .plans-open-parts { margin-top: 14px; }
.plans-summary .plans-open-parts .plan-open-part { min-width: 0; overflow-wrap: anywhere; }
.plans-summary .plans-open-parts .plan-open-part .v { white-space: normal; overflow-wrap: anywhere; }
.plans-summary .plan-part-note { display: block; margin-top: 5px; font-size: 11px; line-height: 1.35; color: var(--ink-3); }
.plans-summary .plan-lot-total { margin-top: 8px; padding-top: 8px; border-top: 1px dashed var(--rule-2); }
.plans-summary .plan-lot-label { display: block; font: 500 11px/1.2 var(--mono); letter-spacing: .05em; text-transform: uppercase; color: var(--ink-3); }
.plans-summary .plan-lot-total .v { font-size: clamp(14px, 1.1vw, 16px); white-space: normal; overflow-wrap: anywhere; }
.plans-summary .plan-lot-total .sub { display: block; margin-top: 3px; font-size: 11px; line-height: 1.35; color: var(--ink-3); overflow-wrap: anywhere; }
.plans-summary .plan-win-total { margin-top: 8px; padding-top: 8px; border-top: 1px dashed var(--rule-2); }
.plans-summary .plan-win-total .label { display: block; }
.plans-summary .plan-win-total .v { font-size: clamp(12px, 0.95vw, 14px); white-space: normal; overflow-wrap: anywhere; }
.plans-summary .plan-win-total .v small { display: inline; margin-top: 0; }
.plans-summary .plan-funnel { margin-top: 20px; border: 1px solid var(--rule-2); border-radius: 10px; padding: 14px 16px; background: var(--sheet); min-width: 0; }
.plans-summary .plan-funnel-head { display: flex; flex-wrap: wrap; gap: 4px 12px; align-items: baseline; justify-content: space-between; margin-bottom: 10px; }
.plans-summary .plan-funnel-steps { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr) auto minmax(0, 1fr); gap: 10px; align-items: stretch; }
.plans-summary .plan-funnel-step { min-width: 0; overflow-wrap: anywhere; }
.plans-summary .plan-funnel-name { font: 500 12px var(--mono); letter-spacing: .06em; text-transform: uppercase; color: var(--ink-3); }
.plans-summary .plan-funnel-step .v { font: 400 16px/1.25 var(--mono); letter-spacing: -0.02em; margin-top: 4px; white-space: normal; overflow-wrap: anywhere; }
.plans-summary .plan-funnel-step .v small { font-size: 11px; color: var(--ink-3); }
.plans-summary .plan-funnel-step .sub { display: block; margin-top: 3px; font-size: 11px; line-height: 1.35; color: var(--ink-3); }
.plans-summary .plan-funnel-bar { height: 5px; border-radius: 99px; background: var(--rule-2); overflow: hidden; margin-top: 8px; }
.plans-summary .plan-funnel-bar span { display: block; height: 100%; border-radius: 99px; background: var(--ink); }
.plans-summary .plan-funnel-arrow { align-self: center; color: var(--ink-3); font-size: 16px; }
@media (max-width: 760px) {
  .plans-summary .plans-outcomes.plans-cut { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 12px; }
  .plans-summary .plans-outcomes.plans-cut > .plan-cut-tile { padding: 12px 0; border-left: 0; border-top: 1px solid var(--rule); }
  .plans-summary .plans-outcomes.plans-cut > .plan-cut-tile:nth-child(-n+2) { border-top: 0; }
  .plans-summary .plans-outcomes.plans-cut > .plan-cut-tile:nth-child(2n) { padding-left: 12px; border-left: 1px solid var(--rule); }
  .plans-summary .plan-funnel-steps { grid-template-columns: 1fr; }
  .plans-summary .plan-funnel-arrow { display: none; }
  .plans-summary .plans-cut-meta { flex-direction: column; align-items: flex-start; }
}
`;
  function aggregateYearSlice(group, year) {
    const prefix = `${year}-`;
    const yearMonthKeys = [...new Set((group.months || []).map(m => m.m).filter(m => validMonth(m) && m.startsWith(prefix)))].sort();
    const slices = yearMonthKeys.map(k => group.monthViews?.[k]).filter(Boolean);
    const total = {
      sum: 0, count: 0, qty: 0, customers: 0,
      openSum: 0, openCount: 0, newSum: 0, newCount: 0,
      publishedSum: 0, publishedCount: 0, createdLast7dCount: 0, createdLast7dSum: 0,
      wonSum: 0, wonCount: 0, lostSum: 0, lostCount: 0, cancelledSum: 0, cancelledCount: 0,
      withLotCount: 0, withLotSum: 0, publishedWithoutLotCount: 0, publishedWithoutLotSum: 0
    };
    const cut = emptyPlanCut();
    const mgrs = new Map(), methods = new Map(), kinds = new Map(), statuses = new Map(), customers = new Map(), comps = new Map(), seenLostIds = new Set();
    let former = null, lostCount = 0, unknownCount = 0;
    const customerKeys = new Set();
    const mergePlans = (target, incoming) => {
      const seen = new Set(target.map(p => p.id));
      const merged = [...target];
      for (const p of incoming || []) {
        if (!seen.has(p.id)) { seen.add(p.id); merged.push(p); }
      }
      return merged.sort((a, b) => (b.sum || 0) - (a.sum || 0)).slice(0, 20);
    };
    for (const s of slices) {
      for (const k of Object.keys(total)) total[k] += s.total?.[k] || 0;
      mergePlanCut(cut, s.cut || legacyPlanCut(s.total));
      if (s.formerManagers) {
        former = former
          ? { people: Math.max(former.people, s.formerManagers.people || 0), count: former.count + (s.formerManagers.count || 0), sum: former.sum + (s.formerManagers.sum || 0), openCount: former.openCount + (s.formerManagers.openCount || 0), openSum: former.openSum + (s.formerManagers.openSum || 0) }
          : { ...s.formerManagers };
      }
      for (const m of s.managers || []) {
        const prev = mgrs.get(m.id);
        mgrs.set(m.id, prev ? {
          ...prev, sum: prev.sum + m.sum, count: prev.count + m.count, openCount: prev.openCount + m.openCount,
          openSum: prev.openSum + m.openSum, newCount: prev.newCount + m.newCount, wonCount: prev.wonCount + m.wonCount,
          wonSum: prev.wonSum + m.wonSum, lostCount: prev.lostCount + m.lostCount, planList: mergePlans(prev.planList, m.planList)
        } : { ...m, planList: [...(m.planList || [])] });
      }
      for (const m of s.methods || []) {
        const prev = methods.get(m.name);
        methods.set(m.name, prev ? { ...prev, sum: prev.sum + m.sum, count: prev.count + m.count, openCount: prev.openCount + m.openCount } : { ...m });
      }
      for (const k of s.kinds || []) {
        const prev = kinds.get(k.kind);
        const qty = (prev?.qty || 0) + (k.qty || 0);
        const sumVal = (prev?.sum || 0) + (k.sum || 0);
        kinds.set(k.kind, { kind: k.kind, sum: sumVal, count: (prev?.count || 0) + (k.count || 0), qty, avgPrice: qty > 0 ? Math.round(sumVal / qty) : 0 });
      }
      for (const st of s.statuses || []) {
        const prev = statuses.get(st.status);
        statuses.set(st.status, prev ? { ...prev, sum: prev.sum + st.sum, count: prev.count + st.count } : { ...st });
      }
      for (const c of s.customers || []) {
        const ck = c.bin || c.name;
        customerKeys.add(ck);
        const prev = customers.get(ck);
        customers.set(ck, prev ? { ...prev, sum: prev.sum + c.sum, count: prev.count + c.count, openSum: prev.openSum + c.openSum, openCount: prev.openCount + c.openCount, planList: mergePlans(prev.planList, c.planList) } : { ...c, planList: [...(c.planList || [])] });
      }
      if (s.lostTo) {
        lostCount += s.lostTo.lostCount || 0;
        unknownCount += s.lostTo.unknownCount || 0;
        for (const c of s.lostTo.competitors || []) {
          const prev = comps.get(c.bin);
          const deals = [...(prev?.deals || [])];
          for (const d of c.deals || []) {
            if (!seenLostIds.has(d.id)) { seenLostIds.add(d.id); deals.push(d); }
          }
          deals.sort((a, b) => (b.planSum || 0) - (a.planSum || 0));
          comps.set(c.bin, prev ? {
            ...prev, count: prev.count + c.count, planSum: prev.planSum + c.planSum, contractSum: prev.contractSum + c.contractSum,
            knownSumCount: prev.knownSumCount + c.knownSumCount, cheaperCount: prev.cheaperCount + c.cheaperCount, deals: deals.slice(0, 20)
          } : { ...c, deals: deals.slice(0, 20) });
        }
      }
    }
    if (customerKeys.size > 0) total.customers = Math.max(customerKeys.size, slices.length === 1 ? total.customers : customerKeys.size);
    const bySum = arr => arr.sort((a, b) => (b.sum || 0) - (a.sum || 0));
    const competitors = [...comps.values()].sort((a, b) => b.count - a.count || b.planSum - a.planSum).slice(0, 15);
    return {
      total,
      cut,
      funnel: planFunnelFromCut(cut, total),
      managers: bySum([...mgrs.values()]),
      ...(former ? { formerManagers: former } : {}),
      methods: bySum([...methods.values()]),
      kinds: bySum([...kinds.values()]),
      statuses: bySum([...statuses.values()]),
      customers: bySum([...customers.values()]).slice(0, 15),
      lostTo: { lostCount, companies: comps.size, unknownCount, competitors }
    };
  }
  window.__planViewForMonth = function (group, month) {
    if (!group) return null;
    if (month === "all" || validMonth(month)) {
      if (group.monthViews && Object.prototype.hasOwnProperty.call(group.monthViews, month)) return group.monthViews[month];
      return group.monthViews && Object.prototype.hasOwnProperty.call(group.monthViews, "all") ? group.monthViews.all : group;
    }
    if (validYearAll(month)) {
      if (group.monthViews && Object.prototype.hasOwnProperty.call(group.monthViews, month)) return group.monthViews[month];
      const year = month.slice(0, 4);
      if (window.__planYears(group).includes(year)) return aggregateYearSlice(group, year);
    }
    return group.monthViews && Object.prototype.hasOwnProperty.call(group.monthViews, "all") ? group.monthViews.all : group;
  };
  const head = (i, title, meta = "") => `<div class="block-head"><h2><span class="idx">${i}</span>${title}</h2><span class="meta">${meta}</span></div>`;
  const bar = (value, max, cls = "") => `<div class="hbar"><span class="${cls}" style="width:${max > 0 ? Math.max(0, Math.min(100, value / max * 100)) : 0}%"></span></div>`;
  const link = (url, label) => {
    const valid = safeHttps(url);
    return valid ? `<a href="${esc(valid)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>` : esc(label);
  };
  const lifecycleLabels = {
    plan: [["План", "is-active"], ["Лот", "is-idle"], ["Итог", "is-idle"]],
    "published-no-lot": [["План", "is-done"], ["Лот?", "is-idle"], ["Итог", "is-idle"]],
    "lot-active": [["План", "is-done"], ["Лот", "is-active"], ["Итог", "is-idle"]],
    "lot-expired": [["План", "is-done"], ["Лот", "is-active"], ["Итог", "is-idle"]],
    "lot-closed": [["План", "is-done"], ["Лот", "is-done"], ["Итог", "is-idle"]],
    won: [["План", "is-done"], ["Лот", "is-done"], ["Выигран", "is-done"]],
    lost: [["План", "is-done"], ["Лот", "is-done"], ["Проигран", "is-active"]],
    cancelled: [["План", "is-done"], ["Лот", "is-idle"], ["Отменён", "is-idle"]]
  };
  function renderLifecycle(stage) {
    const steps = lifecycleLabels[stage];
    if (!steps) return "";
    return `<div class="plan-lifecycle" aria-label="Стадия: ${esc(steps.map(s => s[0]).join(" → "))}">${steps.map(([label, cls], i) => `${i ? '<span class="lc-arrow" aria-hidden="true">→</span>' : ""}<span class="lc-step ${cls}">${label}</span>`).join("")}</div>`;
  }
  function renderLotBadge(lot, groupKey, compact) {
    if (!lot || !lot.lotNumber) return "";
    const endShort = fmtShortDate(lot.endAt);
    let cls = "is-closed";
    let text = `Лот${NB}${lot.lotNumber}`;
    if (lot.isActive === true) {
      cls = "is-active";
      text = `Лот${NB}${lot.lotNumber}${endShort ? `${NB}·${NB}до${NB}${endShort}` : ""}`;
    } else if (lot.isExpired === true) {
      cls = "is-stale";
      text = compact
        ? `${lot.lotNumber}${NB}·${NB}истёк${endShort ? `${NB}${endShort}` : ""}`
        : `CRM: ${lot.status || "Опубликован"}${NB}·${NB}приём истёк${endShort ? `${NB}${endShort}` : ""}`;
    } else if (lot.status && !compact) {
      text = `Лот${NB}${lot.lotNumber}${NB}·${NB}${lot.status}`;
    }
    const ol = lot.isConsolidated ? `<span class="plan-lot-ol" title="Сводный лот">ОЛ</span>` : "";
    const extUrl = safeHttps(lot.lotUrl);
    const badge = lot.inRadar === true
      ? `<a class="plan-lot-badge ${cls}" href="#radar-${groupKey}?q=${encodeURIComponent(lot.lotNumber)}" title="Открыть лот ${esc(lot.lotNumber)} в Радаре">${esc(text)}${ol}</a>`
      : extUrl
        ? `<a class="plan-lot-badge ${cls}" href="${esc(extUrl)}" target="_blank" rel="noopener noreferrer" title="Открыть лот ${esc(lot.lotNumber)} на портале">${esc(text)}${ol}${NB}↗</a>`
        : `<span class="plan-lot-badge ${cls}">${esc(text)}${ol}</span>`;
    const crmUrl = lot.id ? dealUrlForId(lot.id) : "";
    const crmLink = crmUrl ? `<a class="plan-lot-crm" href="${esc(crmUrl)}" target="_blank" rel="noopener noreferrer" title="Открыть сделку лота в Bitrix24">CRM${NB}↗</a>` : "";
    return `${badge}${crmLink ? ` ${crmLink}` : ""}`;
  }
  function renderLotWidgets(deal, lotIndex, groupKey) {
    const refs = Array.isArray(deal.lotRefs) ? deal.lotRefs.filter(r => lotIndex && Object.prototype.hasOwnProperty.call(lotIndex, r)) : [];
    if (!refs.length) return "";
    const primary = lotIndex[refs[0]];
    const primaryHtml = `<div class="plan-lot-row">${renderLotBadge(primary, groupKey, false)}</div>`;
    if (refs.length === 1) return primaryHtml;
    const chainHtml = `<details class="plan-lot-chain"><summary>+${fmt(refs.length - 1)}${NB}переобъявл.</summary><ul class="plan-lot-chain-list">${refs.map(ref => `<li>${renderLotBadge(lotIndex[ref], groupKey, true)}</li>`).join("")}</ul></details>`;
    return primaryHtml + chainHtml;
  }
  function applyHighlight(el) {
    if (!el) return;
    el.classList.remove("pult-highlight");
    void el.offsetWidth;
    el.classList.add("pult-highlight");
    setTimeout(() => el.classList.remove("pult-highlight"), 2600);
    if (typeof el.scrollIntoView === "function") el.scrollIntoView({ behavior: "smooth", block: "center" });
  }
  const pct = (part, whole) => whole > 0 ? Math.round((part / whole - 1) * 100) : null;
  const signedPct = p => p === null ? "" : p === 0 ? "как в плане" : `${p > 0 ? "+" : "−"}${fmt(Math.abs(p))}%`;
  const lostList = deals => `<div class="cust-list rows">${deals.map(d => {
    const diff = d.contractSum === null ? null : pct(d.contractSum, d.planSum);
    return `<div class="r lost-row"><span>${esc(d.month)}</span><span>${link(d.dealUrl, d.planNumber || d.id)} · ${esc(d.customerName)}<span class="dim sub">${esc(d.itemName)} · ${esc(d.managerName)}</span></span><span class="num">план ${money(d.planSum)}</span><span class="num">${d.contractSum === null ? "сумма договора неизвестна" : `договор ${money(d.contractSum)}${diff === null ? "" : ` · ${signedPct(diff)}`}`}</span></div>`;
  }).join("")}</div>`;
  const lostToBlock = (L, idx) => {
    const rows = L.competitors.map((c, i) => `<details class="cust-d lost-d"><summary class="r"><span class="rk">${fmt(i + 1)}</span><span class="cust">${esc(c.name)}<span class="dim sub">БИН ${esc(c.bin)}</span></span><span data-l="закупок">${fmt(c.count)}</span><span class="num" data-l="по плану">${money(c.planSum)}</span><span class="num" data-l="по договорам">${c.knownSumCount ? money(c.contractSum) : "—"}</span><span data-l="дешевле плана">${c.knownSumCount ? `${fmt(c.cheaperCount)} из ${fmt(c.knownSumCount)}` : "—"}</span></summary>${lostList(c.deals)}${c.count > c.deals.length ? `<p class="muted lost-more">и ещё ${fmt(c.count - c.deals.length)} помельче</p>` : ""}</details>`).join("");
    const shown = L.competitors.length < L.companies ? ` · показаны ${fmt(L.competitors.length)} с наибольшим числом` : "";
    return `${head(idx, "Кому проиграли", L.lostCount ? `${fmt(L.lostCount)}${NB}закупок · ${fmt(L.companies)}${NB}компаний${shown}` : "")}
      ${L.lostCount ? `<div class="table-scroll"><div class="lost-to rows"><div class="r head"><span>Место</span><span>Победитель</span><span>Закупок</span><span>По плану</span><span>По договорам</span><span>Дешевле плана</span></div>${rows}</div></div>
      ${L.unknownCount ? `<p class="muted lost-unknown">ещё ${fmt(L.unknownCount)} без данных о победителе</p>` : ""}
      <p class="note-src">Победитель и сумма договора — из комментария робота «Итог закупки» в сделке. «Дешевле плана» — договор меньше суммы плана больше чем на 0,5%. Если договор закрыл только часть количества, процент по сделке занижен.</p>` : `<p class="muted">Проигранных закупок нет</p>`}`;
  };
  const list = (plans, lotIndex, groupKey) => `<div class="cust-list rows">${plans.map(d => {
    const lotHint = d.lotRefs?.length && lotIndex?.[d.lotRefs[0]] ? `<span class="plan-lot-row">${renderLotBadge(lotIndex[d.lotRefs[0]], groupKey, true)}</span>` : "";
    return `<div class="r plan-list-row"><span>${esc(d.month)}</span><span>${link(d.dealUrl, d.planNumber || d.id)} · ${esc(d.customerName)}<span class="dim sub">${esc(d.itemName)}</span>${lotHint}</span><span>${fmt(d.qty)}${NB}шт.</span><span class="num">${money(d.sum)} · ${link(d.planUrl, "План ↗")}</span></div>`;
  }).join("")}</div>`;

  // Общая прокрутка выбранной кнопки для месяцев и строк фильтров.
  window.__scrollPlanSelection = row => {
    const button = row?.querySelector('[aria-pressed="true"]');
    if (button) row.scrollLeft += button.getBoundingClientRect().left - row.getBoundingClientRect().left - 16;
  };

  const tableStates = new Map();
  const filterLabels = { managerId: "Менеджер", kind: "Вид товара", portalStatus: "Статус портала", method: "Способ закупки" };

  const validBin = value => /^\d{12}$/.test(String(value ?? "").trim()) ? String(value).trim() : "";
  const normalizeName = value => {
    let name = " " + String(value || "").toLowerCase().replace(/ё/g, "е").replace(/["«»„“]/g, " ").replace(/\s+/g, " ") + " ";
    name = name.replace(/ коммунальное государственное казенное предприятие /g, " кгкп ");
    name = name.replace(/ коммунальное государственное учреждение /g, " кгу ");
    name = name.replace(/ государственное коммунальное казенное предприятие /g, " гккп ");
    name = name.replace(/ государственное коммунальное предприятие /g, " гкп ");
    name = name.replace(/ товарищество с ограниченной ответственностью /g, " тоо ");
    name = name.replace(/ некоммерческое акционерное общество /g, " нао ");
    return name.replace(/\s+/g, " ").trim();
  };
  function append(map, key, item) {
    if (!key) return;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
  }
  function customerIndex() {
    const byBin = new Map(), byName = new Map(), withoutBin = new Map();
    return {
      add(bin, name, item) {
        const key = validBin(bin);
        const norm = normalizeName(name);
        append(byBin, key, item);
        append(byName, norm, item);
        if (!key) append(withoutBin, norm, item);
      },
      find(bin, name) {
        const key = validBin(bin);
        const norm = normalizeName(name);
        return key ? byBin.get(key) || withoutBin.get(norm) || [] : byName.get(norm) || [];
      }
    };
  }

  const views = group => group ? [group, ...Object.entries(group.monthViews || {}).filter(([key]) => key !== "all").map(([, view]) => view)] : [];
  function buildCustomerIndices(plans, market, competitors) {
    const bought = customerIndex();
    const lost = customerIndex();
    const rememberPurchase = (bin, name) => bought.add(bin, name, true);
    const crmLosses = new Map(), protocolLosses = new Map();
    const rememberProtocolLoss = (lot, bin, name, diff) => {
      if ((!bin && !name) || (!lot.annoId && !lot.lotNumber)) return;
      const key = JSON.stringify([lot.annoId, lot.lotNumber, bin || normalizeName(name)]);
      const prev = protocolLosses.get(key);
      protocolLosses.set(key, {
        bin, name: prev?.name || name,
        customerBin: validBin(prev?.customerBin) || lot.customerBin,
        customerName: prev?.customerName || lot.customerName, diff: prev?.diff ?? diff
      });
    };
    for (const key of ["ip", "kt"]) {
      for (const c of plans?.[key]?.wonCustomers || []) rememberPurchase(c.bin, c.name);
      for (const slice of views(plans?.[key])) {
        for (const c of slice.customers || []) {
          if (c.wonCount > 0 || c.planList?.some(p => p.outcomeCategory === "won")) rememberPurchase(c.bin, c.name);
        }
        for (const c of slice.lostTo?.competitors || []) {
          for (const d of c.deals || []) {
            if (crmLosses.has(d.id)) continue;
            crmLosses.set(d.id, {
              bin: c.bin, name: c.name, customerBin: d.customerBin, customerName: d.customerName,
              diff: d.contractSum == null ? null : pct(d.contractSum, d.planSum)
            });
          }
        }
      }
      for (const slice of views(market?.[key])) {
        for (const c of slice.customers || []) {
          if (c.us > 0 || c.contractList?.some(item => item.us)) rememberPurchase(c.bin, c.name);
        }
        for (const supplier of slice.suppliers || []) {
          if (!supplier.us) continue;
          for (const c of supplier.contractList || []) rememberPurchase(c.customerBin, c.customer);
        }
      }
      for (const slice of views(competitors?.[key])) {
        for (const c of slice.competitors || []) {
          for (const lot of c.lotList || []) {
            if (!lot.isWinner) continue;
            if (c.us) rememberPurchase(lot.customerBin, lot.customerName);
            else {
              const diff = Number.isFinite(lot.discountPct) ? -lot.discountPct :
                lot.bidTotalPrice == null ? null : pct(lot.bidTotalPrice, lot.plannedSum);
              rememberProtocolLoss(lot, c.bin, c.name, diff);
            }
          }
        }
        for (const rival of slice.headToHead || []) {
          for (const lot of rival.lots || []) {
            if (lot.weWon) rememberPurchase(lot.customerBin, lot.customerName);
            else if (lot.rivalWon) {
              const diff = Number.isFinite(lot.winnerDiscountPct) ? -lot.winnerDiscountPct : null;
              rememberProtocolLoss(lot, lot.winnerBin || rival.bin, lot.winnerName || rival.name, diff);
            }
          }
        }
      }
    }
    for (const d of [...protocolLosses.values(), ...crmLosses.values()]) {
      lost.add(d.customerBin, d.customerName, d);
    }
    return { bought, lost };
  }

  function buildTemplateIndex(group) {
    const customers = customerIndex();
    const byLot = new Map(), byAnnouncement = new Map();
    for (const template of group?.specTemplates || []) {
      for (const lot of template.lots || []) {
        const match = { template, lot };
        append(byLot, lot.lotNumber, match);
        append(byAnnouncement, lot.annoId, match);
        customers.add(lot.customerBin, lot.customerName, match);
      }
    }
    return item => {
      const announcement = item.annoId || String(item.announceUrl || item.lotUrl || "").match(/\/announce\/index\/(\d+)(?:[/?#]|$)/)?.[1];
      const history = customers.find(item.customerBin, item.customerName);
      const direct = byLot.get(item.lotNumber) || byAnnouncement.get(announcement);
      const match = (direct || history).reduce((best, match) => {
        if (!best) return match;
        if (match.lot.strength !== best.lot.strength) return match.lot.strength === "strong" ? match : best;
        return match.lot.sharePct > best.lot.sharePct ? match : best;
      }, null);
      if (!match) return null;
      return {
        template: match.template,
        historical: !direct,
        strong: match.lot.strength === "strong" || history.some(m => m.template === match.template && m.lot.strength === "strong")
      };
    };
  }

  const diagonal = value => String(value || "").match(/(?:^|\D)(65|75|86)\s*(?:["″”»]|дюйм|$)/i)?.[1];
  function priceKind(label) {
    const name = normalizeName(label);
    if (name === "компьютеры и моноблоки") return name;
    const kinds = [
      [/панел|^(65|75|86)\b/, "панель"], [/доск/, "доска"], [/учебн.*комплект/, "учебный комплект"],
      [/системн.*блок/, "системный блок"], [/моноблок/, "моноблок"], [/компьютер/, "компьютер"],
      [/ноутбук/, "ноутбук"], [/монитор/, "монитор"], [/мфу|многофункциональн/, "мфу"], [/принтер/, "принтер"]
    ];
    return kinds.find(([pattern]) => pattern.test(name))?.[1] || name;
  }
  function priceKey(label) {
    const kind = priceKind(label);
    const size = kind === "панель" && diagonal(label);
    return size ? `панель ${size}` : kind;
  }
  function buildPriceIndex(group, market) {
    const prices = new Map();
    for (const row of market?.kinds || []) {
      const med = [row.med, row.usMed].find(value => Number.isFinite(value) && value > 0);
      if (med) prices.set(priceKey(row.kind), med);
    }
    const compRows = group ? [...(group.prices?.rows || []), group.prices?.kitsRow].filter(Boolean) : [];
    for (const row of compRows) {
      const med = [row.compWinner?.med, row.ourWinner?.med].find(value => Number.isFinite(value) && value > 0);
      if (med) prices.set(priceKey(row.label || row.kind), med);
    }
    return item => {
      let kind = priceKind(item.kind);
      if (item.kind === "МФУ и принтеры" || item.kind === "Компьютеры и системные блоки") {
        const type = priceKind(item.itemName);
        if (["мфу", "принтер", "компьютер", "системный блок"].includes(type)) kind = type;
        else if (item.truCode?.startsWith("262016")) kind = "принтер";
        else if (item.truCode?.startsWith("262040")) kind = "системный блок";
        else if (item.kind === "Компьютеры и системные блоки") kind = "компьютер";
      }
      const size = kind === "панель" && (diagonal(item.itemName) || diagonal(item.kind));
      return (size && prices.get(`панель ${size}`)) || prices.get(kind) ||
        (["компьютер", "моноблок"].includes(kind) && prices.get("компьютеры и моноблоки"));
    };
  }

  function lossTags(losses, customerBin) {
    const rivals = new Map();
    for (const loss of losses) append(rivals, loss.bin || normalizeName(loss.name), loss);
    const labels = [...rivals.values()].sort((a, b) => b.length - a.length).map(items => {
      const known = items.map(d => d.diff).filter(Number.isFinite);
      const average = known.length ? Math.round(known.reduce((sum, value) => sum + value, 0) / known.length) : null;
      return [items[0].name || items[0].bin, `${fmt(items.length)}×`, signedPct(average)].filter(Boolean).join(" · ");
    });
    if (!losses.length) return "";
    const title = label => `${esc(label)}. Процент — среднее отклонение цены победы от плана по известным ценам.`;
    if (!customerBin || !losses.some(d => validBin(d.customerBin) === customerBin)) {
      return `<span class="tag warn" title="${title(labels.join("; "))}">ранее забрал конкурент</span>`;
    }
    return labels.map(label => `<span class="tag warn" title="${title(label)}">забирал ${esc(label)}</span>`).join("");
  }

  window.__buildWinHintsIndex = function (payload, key) {
    const { plans, competitors } = payload || {};
    // Рынок вынесен на market.html; для подсказок в основном PAYLOAD идёт компактная выжимка marketHints.
    const market = payload?.marketHints || payload?.market;
    const { bought, lost } = buildCustomerIndices(plans, market, competitors);
    const findTemplate = buildTemplateIndex(competitors?.[key]);
    const findPrice = buildPriceIndex(competitors?.[key], market?.[key]);
    const cache = new WeakMap();
    return (item, unitPrice) => {
      if (cache.has(item)) return cache.get(item);
      const losses = lost.find(item.customerBin, item.customerName);
      const match = findTemplate(item);
      const winner = match?.template.winners?.[0];
      const template = match ? `<span class="tag warn"${match.historical ? ' title="Ранее найден у этого заказчика"' : ""}>Шаблон ТС: ${esc(match.template.templateName)}${winner ? ` · побеждал ${esc(winner.name)} (${esc(winner.sharePct)}%)` : ""}${match.strong ? " · сильное совпадение" : ""}</span>` : "";
      const customerTags = [
        bought.find(item.customerBin, item.customerName).length ? '<span class="tag good">покупал у нас</span>' : "",
        lossTags(losses, validBin(item.customerBin)), template
      ].join("");
      const median = findPrice(item);
      const status = unitPrice * 100 >= median * 115 ? "good" : unitPrice * 100 < median * 90 ? "bad" : "";
      const statusText = status === "good" ? "запас" : status === "bad" ? "низкая цена" : "";
      const result = {
        risk: Boolean(losses.length || match),
        customerHtml: customerTags ? `<span class="win-hints">${customerTags}</span>` : "",
        priceHtml: unitPrice > 0 && median > 0 ? `<span class="win-price ${status}">~${fmt(unitPrice)}/шт · победы ~${fmt(median)}${statusText ? ` · ${statusText}` : ""}</span>` : ""
      };
      cache.set(item, result);
      return result;
    };
  };

  function readTableState(key) {
    let saved;
    try { saved = JSON.parse(sessionStorage.getItem(key) || "null"); } catch { /* Хранилище может быть недоступно. */ }
    const filters = {};
    for (const field of Object.keys(filterLabels)) filters[field] = typeof saved?.filters?.[field] === "string" ? saved.filters[field] : "";
    return { filters, sort: ["sum", "month", "qty"].includes(saved?.sort) ? saved.sort : "sum",
      direction: saved?.direction === "asc" ? "asc" : "desc", limit: 50, quick: "all", storageKey: key, manualFilter: !!saved?.manualFilter, searchQuery: "", lastSyncedMe: typeof saved?.lastSyncedMe === "string" ? saved.lastSyncedMe : undefined };
  }
  function saveTableState(state) {
    try { sessionStorage.setItem(state.storageKey, JSON.stringify({ filters: state.filters, sort: state.sort, direction: state.direction, manualFilter: state.manualFilter, lastSyncedMe: state.lastSyncedMe })); }
    catch { /* Настройки продолжают работать в памяти. */ }
  }
  const quickLabels = {
    all: "Все", new: "Новая · ждёт разбора", former: "Ушедшие — переназначить",
    due: "Месяц наступил/прошёл", risk: "Риск ТС / конкурента",
    hasLot: "Есть лот", publishedNoLot: "Опубликован без лота"
  };

  window.__applyPlanDeepLink = function (tab, query) {
    const stateKey = tab === "plans-kt" ? "plans-kt" : "plans-ip";
    if (!tableStates.has(stateKey)) tableStates.set(stateKey, readTableState(`sales-pult:plans:${stateKey}`));
    const state = tableStates.get(stateKey);
    const payload = typeof PAYLOAD === "undefined" ? null : PAYLOAD;
    const viewer = payload && payload.viewer && payload.viewer.kind === "manager" ? payload.viewer : null;
    state.quick = "all";
    state.filters.method = "";
    state.filters.kind = "";
    state.filters.portalStatus = "";
    if (!viewer) {
      let me = "";
      try { me = localStorage.getItem("pult-me") || ""; } catch {}
      state.lastSyncedMe = me;
      state.manualFilter = true;
      state.filters.managerId = "";
    }
    state.searchQuery = String(query || "");
    state.limit = 50;
    state.pendingHighlight = String(query || "").trim().toLowerCase();
    saveTableState(state);
  };

  function renderOpenPlans(base, el, active, state, asOfMonth) {
    const source = base.openPlans || [];
    const lotIndex = base.lotIndex || {};
    const groupKey = base.group === "КТ" ? "kt" : "ip";
    let me = "";
    try { me = localStorage.getItem("pult-me") || ""; } catch {}
    if (state.lastSyncedMe !== me) {
      state.lastSyncedMe = me;
      state.manualFilter = false;
      state.filters.managerId = me && source.some(d => String(d.managerId) === me) ? me : "";
    } else if (me && !state.manualFilter && !state.filters.managerId && source.some(d => String(d.managerId) === me)) {
      state.filters.managerId = me;
    }
    const choicesByKey = new Map(Object.keys(filterLabels).map(key => [key,
      new Map(source.map(d => [String(d[key] ?? ""), key === "managerId" ? d.managerName : d[key]]).filter(([value]) => value))]));
    for (const key of Object.keys(filterLabels)) if (!choicesByKey.get(key).has(state.filters[key])) state.filters[key] = "";
    saveTableState(state);

    const hintsFor = d => state.winHintsIndex(d, d.price || (d.qty > 0 ? d.sum / d.qty : 0));
    const quickChecks = {
      all: () => true,
      new: d => d.isNewStage,
      former: d => d.isFormerManager,
      due: d => validMonth(d.month) && d.month <= asOfMonth,
      risk: d => hintsFor(d).risk,
      hasLot: d => Array.isArray(d.lotRefs) && d.lotRefs.length > 0,
      publishedNoLot: d => d.lifecycleStage === "published-no-lot"
    };
    const sortHead = (key, label) => `<span role="columnheader" aria-sort="none"><button type="button" data-plan-sort="${key}" data-label="${label}">${label}</button></span>`;
    const open = el.querySelector(".plans-open");
    const filterHtml = Object.entries(filterLabels).map(([key, label]) => {
      const button = (value, name) => `<button type="button" data-plan-filter="${key}" data-value="${esc(value)}">${esc(name)}</button>`;
      return `<fieldset class="plan-filter-group"><legend>${label}</legend><div class="chips">${button("", "Все")}${[...choicesByKey.get(key)].sort((a, b) => String(a[1]).localeCompare(String(b[1]), "ru")).map(([value, name]) => button(value, name)).join("")}</div></fieldset>`;
    }).join("");
    const quickHtml = Object.keys(quickLabels).map(key => `<button type="button" data-plan-quick="${key}">${quickLabels[key]}</button>`).join("");
    open.innerHTML = `${head("05", "Открытые планы")}
      <div class="plan-search-wrap">
        <input type="search" class="plan-search-input" aria-label="Поиск по открытым планам" placeholder="Поиск по заказчику, БИН, номеру плана, лота или товару…" value="${esc(state.searchQuery)}">
        <button type="button" class="btn" data-plan-copy>Скопировать выборку для чата</button>
        <span class="plan-copy-status" aria-live="polite"></span>
      </div>
      <div class="plan-quick-filters chips" role="group" aria-label="Быстрые фильтры действий">${quickHtml}</div>
      <div class="plan-filters" role="group" aria-label="Фильтры открытых планов">${filterHtml}</div>
      <div class="table-scroll"><div class="rows plans-table" role="table" aria-label="Открытые планы">
        <div class="r head" role="row">${sortHead("month", "Месяц")}<span role="columnheader">Заказчик</span><span role="columnheader">Товар / вид</span>${sortHead("qty", "Кол-во")}${sortHead("sum", "Сумма")}<span role="columnheader">Статус портала</span><span role="columnheader">Менеджер</span></div>
        <div role="rowgroup"></div>
      </div></div>
      <p class="muted" role="status" data-plan-empty hidden></p>
      <button type="button" class="btn plans-more" data-plan-more hidden>Показать ещё</button>`;

    const rows = open.querySelector('[role="rowgroup"]');
    const counter = open.querySelector(".block-head .meta");
    const empty = open.querySelector("[data-plan-empty]");
    const more = open.querySelector("[data-plan-more]");
    const copy = open.querySelector("[data-plan-copy]");
    const copyStatus = open.querySelector(".plan-copy-status");
    const quickButtons = [...open.querySelectorAll("[data-plan-quick]")];
    const filterButtons = [...open.querySelectorAll("[data-plan-filter]")];
    const sortButtons = [...open.querySelectorAll("[data-plan-sort]")];
    let matches = [];

    function updateControls() {
      for (const button of filterButtons) button.setAttribute("aria-pressed", String(state.filters[button.dataset.planFilter] === button.dataset.value));
      for (const button of sortButtons) {
        const selected = state.sort === button.dataset.planSort;
        button.dataset.direction = selected ? state.direction : "";
        button.textContent = button.dataset.label + (selected ? state.direction === "asc" ? " ↑" : " ↓" : " ↕");
        button.parentElement.setAttribute("aria-sort", selected ? state.direction === "asc" ? "ascending" : "descending" : "none");
      }
    }

    function updateResults() {
      const q = state.searchQuery.trim().toLowerCase();
      const eligible = source.filter(d => {
        if (!window.__planMonthMatch(d.month, active)) return false;
        for (const key of Object.keys(filterLabels)) {
          if (state.filters[key] && String(d[key] ?? "") !== state.filters[key]) return false;
        }
        const lotNums = Array.isArray(d.lotRefs) ? d.lotRefs.join(" ") : "";
        return !q || `${d.customerName || ""} ${d.customerBin || ""} ${d.planNumber || ""} ${d.id || ""} ${lotNums} ${d.itemName || ""} ${d.truCode || ""} ${d.managerName || ""}`.toLowerCase().includes(q);
      });
      for (const button of quickButtons) {
        const key = button.dataset.planQuick;
        const count = key === "all" ? eligible.length : eligible.filter(quickChecks[key]).length;
        button.hidden = (key === "former" || key === "risk" || key === "hasLot" || key === "publishedNoLot") && !count && state.quick !== key;
        button.textContent = key === "all" ? quickLabels[key] : `${quickLabels[key]} (${fmt(count)})`;
        button.setAttribute("aria-pressed", String(state.quick === key));
      }
      matches = eligible.filter(quickChecks[state.quick]);
      matches.sort((a, b) => {
        const cmp = state.sort === "month" ? String(a.month).localeCompare(String(b.month)) : (a[state.sort] || 0) - (b[state.sort] || 0);
        return (state.direction === "asc" ? cmp : -cmp) || String(a.id).localeCompare(String(b.id), "ru", { numeric: true });
      });
      rows.innerHTML = matches.slice(0, state.limit).map(d => {
        const hints = hintsFor(d);
        const searchKeys = [d.planNumber, d.id, ...(d.lotRefs || [])].filter(Boolean).join(" ");
        return `<div class="r" role="row" data-plan-id="${esc(d.id)}" data-search-keys="${esc(searchKeys)}">
          <span role="cell">${esc(d.month)}<span class="sub">${link(d.dealUrl, `Сделка ${d.id} ↗`)} · ${link(d.planUrl, `План ${d.planNumber} ↗`)}</span></span>
          <span role="cell">${esc(d.customerName)}<span class="dim sub">${esc(d.customerBin)}</span>${hints.customerHtml}</span>
          <span role="cell">${esc(d.itemName)}<span class="dim sub">${[d.truCode, d.kind].filter(Boolean).map(esc).join(" · ")}</span>${window.__stockHint ? window.__stockHint(d) : ""}</span>
          <span role="cell" data-label="Количество">${fmt(d.qty)}${NB}шт.</span>
          <span role="cell" class="num" data-label="Сумма">${money(d.sum)}${hints.priceHtml}</span>
          <span role="cell" data-label="Статус портала">${esc(d.portalStatus)}${renderLifecycle(d.lifecycleStage)}${renderLotWidgets(d, lotIndex, groupKey)}</span>
          <span role="cell" data-label="Менеджер">${esc(d.managerName)}${d.isNewStage ? '<span class="bad sub">Новая · ждёт разбора</span>' : ""}${d.isFormerManager ? '<span class="bad sub">Ушедший · переназначить</span>' : ""}</span>
        </div>`;
      }).join("");
      counter.textContent = `Показано ${fmt(Math.min(state.limit, matches.length))} из ${fmt(matches.length)}`;
      empty.hidden = matches.length > 0;
      if (!empty.hidden) empty.textContent = Object.values(state.filters).some(Boolean) || q || state.quick !== "all"
        ? "Ничего не найдено. Измените фильтры или месяц." : "Открытых планов нет";
      more.hidden = matches.length <= state.limit;
      copy.disabled = !matches.length;
      copyStatus.textContent = "";
      if (window.__enhanceXScroll) window.__enhanceXScroll(open);
    }

    const search = open.querySelector(".plan-search-input");
    search.addEventListener("input", () => {
      state.searchQuery = search.value;
      state.limit = 50;
      updateResults();
    });
    copy.addEventListener("click", async () => {
      const selection = matches.slice(0, 15);
      const text = selection.map(d => `${d.customerName} · ${d.itemName} · ${fmt(d.sum)}${NB}₸${d.dealUrl ? ` · ${d.dealUrl}` : ""}`).join("\n");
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
        copy.focus({ preventScroll: true });
      }
      copyStatus.textContent = copied ? `Скопировано: ${fmt(selection.length)}` : "Не удалось скопировать выборку";
    });
    open.onclick = event => {
      const button = event.target.closest("button");
      if (!button) return;
      const previousLimit = state.limit;
      if (button.dataset.planFilter) {
        state.filters[button.dataset.planFilter] = button.dataset.value;
        state.manualFilter = true;
        state.limit = 50;
      } else if (button.dataset.planQuick) {
        state.quick = button.dataset.planQuick;
        state.limit = 50;
      } else if (button === more) state.limit += 50;
      else if (button.dataset.planSort) {
        const key = button.dataset.planSort;
        state.direction = state.sort === key && state.direction === "desc" ? "asc" : "desc";
        state.sort = key;
        state.limit = 50;
      } else return;
      saveTableState(state);
      updateControls();
      updateResults();
      if (button.dataset.planFilter) {
        const offset = stickyPeriodOffset() + 16;
        const target = window.matchMedia("(max-width: 760px)").matches ? open.querySelector(".plan-quick-filters") : open;
        window.scrollTo({ top: scrollY + target.getBoundingClientRect().top - offset, behavior: "instant" });
      } else if (button === more) {
        rows.children[previousLimit]?.querySelector("a")?.focus({ preventScroll: true });
      }
    };
    updateControls();
    updateResults();
    open.querySelectorAll(".plan-filter-group .chips").forEach(window.__scrollPlanSelection);
    if (state.pendingHighlight) {
      const q = state.pendingHighlight;
      state.pendingHighlight = "";
      const rowEls = [...rows.querySelectorAll("[data-plan-id]")];
      const match = rowEls.find(r => (r.dataset.searchKeys || "").toLowerCase().includes(q) || (r.dataset.planId || "").toLowerCase() === q) || rowEls[0];
      if (match) requestAnimationFrame(() => applyHighlight(match));
      else requestAnimationFrame(() => applyHighlight(open.querySelector(".plan-search-input")));
    }
  }

  window.__renderPlansTab = function (key, PLANS, el, selectedMonth) {
    if (!el) return;
    const base = key === "plans-ip" || key === "ИП" ? PLANS?.ip : PLANS?.kt;
    const V = window.__planViewForMonth(base, selectedMonth);
    if (!V) { el.innerHTML = `<section class="block"><p class="lead">${esc(PLANS?.error || "Данные планов ещё собираются.")}</p></section>`; return; }
    const years = window.__planYears(base);
    const isValidSelection = selectedMonth === "all"
      || window.__planMonths(base).includes(selectedMonth)
      || (validYearAll(selectedMonth) && years.includes(selectedMonth.slice(0, 4)));
    const active = isValidSelection ? selectedMonth : "all";
    const total = V.total;
    const groupKey = base.group === "КТ" ? "kt" : "ip";
    const lotIndex = base.lotIndex || {};
    const title = key === "plans-ip" || key === "ИП" ? "интерактивных панелей" : "компьютерной техники";
    const cut = mergePlanCut(emptyPlanCut(), V.cut || legacyPlanCut(total));
    const funnel = planFunnelFromCut(cut, total);
    const sharePct = (part, whole) => whole > 0 ? Math.round(part / whole * 100) : 0;
    const tileValue = slice => `${money(slice.sum)}<small>${NB}·${NB}${fmt(slice.count)}${NB}шт.</small>`;
    const cutTotalSum = cut.inWork.sum + cut.won.sum + cut.lost.sum + cut.cancelled.sum;
    const cutTotalCount = cut.inWork.count + cut.won.count + cut.lost.count + cut.cancelled.count;
    const decided = total.wonCount + total.lostCount;
    const totalShare = winShare(total.wonCount, total.lostCount);
    // До 10 решённых доля честно помечается «предварительно» с числом решённых, от 10 — прежняя полоска/процент.
    const totalWinShare = decided === 0
      ? `<div class="plan-win-total"><span class="label">Доля побед</span><div class="v">нет итогов<small>пока нет решённых закупок</small></div></div>`
      : decided < WIN_SHARE_MIN_DECIDED
        ? `<div class="plan-win-total"><span class="label">Доля побед</span><div class="v">предварительно<small> (${fmt(total.wonCount)} из ${fmt(decided)} решённых, ${fmt(totalShare)}%)</small></div></div>`
        : `<div class="plan-win-total"><span class="label">Доля побед</span><div class="v">${fmt(totalShare)}%<small>${total.wonSum + total.lostSum === 0 ? "" : `по сумме ${fmt(winShare(total.wonSum, total.lostSum))}% · `}из ${fmt(decided)} с итогом</small></div></div>`;
    // Непересекающийся разрез: каждая закупка ровно в одной плитке верхнего уровня; сумма плиток = итог.
    const cutTile = (key, label, slice, extra = "") => `<div class="plan-cut-tile" role="listitem" data-plan-cut="${key}" data-sum="${Number(slice.sum) || 0}" data-count="${Number(slice.count) || 0}"><span class="label">${label}</span><div class="v">${tileValue(slice)}</div>${extra}</div>`;
    const cancelledNote = `<span class="dim sub plan-cut-sub"><span data-plan-sub="cancelledFailed" data-sum="${Number(cut.cancelledFailed.sum) || 0}" data-count="${Number(cut.cancelledFailed.count) || 0}">в т.ч. закупка не состоялась: ${money(cut.cancelledFailed.sum)} · ${fmt(cut.cancelledFailed.count)}${NB}шт.</span> · <span data-plan-sub="cancelledOther" data-sum="${Number(cut.cancelledOther.sum) || 0}" data-count="${Number(cut.cancelledOther.count) || 0}">отменена: ${money(cut.cancelledOther.sum)} · ${fmt(cut.cancelledOther.count)}${NB}шт.</span></span>`;
    const cutTilesHtml = `<div class="readout plans-outcomes plans-cut" role="list" aria-label="Разрез планов: непересекающиеся доли" data-plan-cut-check-sum="${cutTotalSum}" data-plan-cut-check-count="${cutTotalCount}">
      ${cutTile("inWork", "В работе", cut.inWork, '<span class="dim sub plan-cut-sub">= Ждут разбора + Опубликовано / Договор + прочие открытые</span>')}
      ${cutTile("won", "Забрали мы (F3 + партнёр)", cut.won, totalWinShare)}
      ${cutTile("lost", "Ушло конкурентам", cut.lost)}
      ${cutTile("cancelled", "Отменено / изменено", cut.cancelled, cancelledNote)}
    </div>`;
    const pubSum = cut.inWorkPublished.sum;
    const pubCount = cut.inWorkPublished.count;
    const withLotSum = cut.inWorkWithLot.sum;
    const withLotCount = cut.inWorkWithLot.count;
    const noLotSum = cut.inWorkWithoutLot.sum;
    const noLotCount = cut.inWorkWithoutLot.count;
    // Одна доля опубликованного: вышли в лот + без лота = опубликованная база; процент — только в подписи базы.
    const lotSubParts = [];
    if (pubCount > 0) lotSubParts.push(`${fmt(withLotCount)} из ${fmt(pubCount)} опубл. (${fmt(sharePct(withLotCount, pubCount))}%)`);
    if (noLotCount > 0) lotSubParts.push(`без лота: ${fmt(noLotCount)}${NB}опубл. · ${money(noLotSum)}`);
    const openPartsHtml = `<div class="readout plans-open-parts" data-plan-open-parts aria-label="Подплитки внутри «В работе»">
      <div class="plan-open-part" data-plan-part="inWorkNew" data-sum="${Number(cut.inWorkNew.sum) || 0}" data-count="${Number(cut.inWorkNew.count) || 0}">
        <span class="label">Ждут разбора (стадия «Новая»)</span>
        <div class="v">${tileValue(cut.inWorkNew)}</div>
        <span class="dim sub plan-part-note">входят в «В работе»; опубликованные сюда не входят</span>
      </div>
      <div class="plan-open-part" data-plan-part="inWorkPublished" data-sum="${Number(pubSum) || 0}" data-count="${Number(pubCount) || 0}">
        <span class="label">Опубликовано / Договор</span>
        <div class="v">${tileValue(cut.inWorkPublished)}</div>
        <div class="plan-lot-total" data-plan-part="inWorkWithLot" data-sum="${Number(withLotSum) || 0}" data-count="${Number(withLotCount) || 0}" data-without-sum="${Number(noLotSum) || 0}" data-without-count="${Number(noLotCount) || 0}">
          <span class="plan-lot-label">в т.ч. вышли в лот</span>
          <div class="v">${money(withLotSum)}<small>${NB}·${NB}${fmt(withLotCount)}${NB}шт.</small></div>
          ${lotSubParts.length ? `<span class="dim sub">${lotSubParts.join(" · ")}</span>` : ""}
        </div>
      </div>
      <div class="plan-open-part" data-plan-part="inWorkOther" data-sum="${Number(cut.inWorkOther.sum) || 0}" data-count="${Number(cut.inWorkOther.count) || 0}">
        <span class="label">Прочие открытые (черновики и др.)</span>
        <div class="v">${tileValue(cut.inWorkOther)}</div>
        <span class="dim sub plan-part-note">входят в «В работе»; не опубликованы</span>
      </div>
    </div>`;
    const funnelPlans = funnel.plans, funnelLots = funnel.lots, funnelWon = funnel.won;
    const lotShare = sharePct(funnelLots.sum, funnelPlans.sum);
    const wonLotShare = sharePct(funnelWon.sum, funnelLots.sum);
    const wonPlanShare = sharePct(funnelWon.sum, funnelPlans.sum);
    const funnelHtml = `<div class="plan-funnel" data-plan-funnel>
      <div class="plan-funnel-head"><span class="label">Воронка: План → Лот → Победа</span><span class="dim sub">КП и заявки не отслеживаются</span></div>
      <div class="plan-funnel-steps">
        <div class="plan-funnel-step" data-funnel-step="plan" data-sum="${Number(funnelPlans.sum) || 0}" data-count="${Number(funnelPlans.count) || 0}" data-share="100">
          <span class="plan-funnel-name">План</span>
          <div class="v">${money(funnelPlans.sum)}<small>${NB}·${NB}${fmt(funnelPlans.count)}${NB}шт.</small></div>
          <span class="dim sub">все собранные планы · 100%</span>
          <div class="plan-funnel-bar"><span style="width:100%"></span></div>
        </div>
        <span class="plan-funnel-arrow" aria-hidden="true">→</span>
        <div class="plan-funnel-step" data-funnel-step="lot" data-sum="${Number(funnelLots.sum) || 0}" data-count="${Number(funnelLots.count) || 0}" data-share="${lotShare}">
          <span class="plan-funnel-name">Лот</span>
          <div class="v">${money(funnelLots.sum)}<small>${NB}·${NB}${fmt(funnelLots.count)}${NB}шт.</small></div>
          <span class="dim sub">вышли в лот · ${fmt(lotShare)}% от плана</span>
          <div class="plan-funnel-bar"><span style="width:${Math.max(0, Math.min(100, funnelPlans.sum > 0 ? funnelLots.sum / funnelPlans.sum * 100 : 0))}%"></span></div>
        </div>
        <span class="plan-funnel-arrow" aria-hidden="true">→</span>
        <div class="plan-funnel-step" data-funnel-step="won" data-sum="${Number(funnelWon.sum) || 0}" data-count="${Number(funnelWon.count) || 0}" data-share="${wonLotShare}" data-share-plan="${wonPlanShare}">
          <span class="plan-funnel-name">Победа</span>
          <div class="v">${money(funnelWon.sum)}<small>${NB}·${NB}${fmt(funnelWon.count)}${NB}шт.</small></div>
          <span class="dim sub">забрали мы · ${fmt(wonLotShare)}% от лота · ${fmt(wonPlanShare)}% от плана</span>
          <div class="plan-funnel-bar"><span style="width:${Math.max(0, Math.min(100, funnelPlans.sum > 0 ? funnelWon.sum / funnelPlans.sum * 100 : 0))}%"></span></div>
        </div>
      </div>
    </div>`;
    const managerCells = (m, i) => {
      const share = winShare(m.wonCount, m.lostCount);
      const decidedM = m.wonCount + m.lostCount;
      const shareCell = decidedM === 0
        ? `<span class="plan-win-share" data-l="доля побед">нет итогов</span>`
        : decidedM < WIN_SHARE_MIN_DECIDED
          ? `<span class="plan-win-share" data-l="доля побед" title="предварительно (${fmt(m.wonCount)} из ${fmt(decidedM)} решённых, ${fmt(share)}%)">предварительно: ${fmt(m.wonCount)} из ${fmt(decidedM)} · ${fmt(share)}%</span>`
          : `<span class="plan-win-share" data-l="доля побед"><span class="hbar"><span style="width:${esc(share)}%"></span></span><span>${fmt(share)}%</span></span>`;
      return `<span class="rk">${fmt(i + 1)}</span><span class="nm" title="${esc(m.name)}"><span>${esc(m.name)}</span></span>${shareCell}<span class="plan-win-counts" data-l="Выиграл / Проиграл"><span class="plan-win-desktop">${fmt(m.wonCount)}${NB}/${NB}${fmt(m.lostCount)}</span><span class="plan-win-mobile">выиграл ${fmt(m.wonCount)} · проиграл ${fmt(m.lostCount)}</span></span><span class="num" data-l="Сумма">${money(m.sum)}</span><span class="num" data-l="Шт. / В работе / Новых">${fmt(m.count)}${NB}/${NB}${fmt(m.openCount)}${NB}/${NB}<b class="${m.newCount ? "bad" : ""}">${fmt(m.newCount)}</b></span>`;
    };
    // Закупки ушедших сотрудников остаются в итогах, но своей строки в таблице не получают.
    const F = V.formerManagers;
    const formerNote = F ? `<p class="note-src plan-former">Ушедшие сотрудники в таблице не показаны (${fmt(F.people)}${NB}чел.): ${plural(F.count, ["закупка", "закупки", "закупок"])} на ${money(F.sum)}, из них ${F.openCount ? `<b class="bad">в работе ${fmt(F.openCount)}</b> на ${money(F.openSum)}` : "в работе нет"}. В итогах страницы они учтены.</p>` : "";
    let chartMonths = base.months || [];
    let chartNote = "";
    if (validYearAll(active) || (validMonth(active) && years.length > 1)) {
      const targetYear = active.slice(0, 4);
      chartMonths = chartMonths.filter(m => String(m.m || "").startsWith(`${targetYear}-`));
    } else if (active === "all" && chartMonths.length > 12) {
      const totalMonths = chartMonths.length;
      chartMonths = chartMonths.slice(-12);
      chartNote = ` · Показаны последние 12${NB}мес. из ${fmt(totalMonths)}`;
    }
    const maxMonth = Math.max(1, ...chartMonths.map(m => m.sum));
    const monthAttrs = m => `data-m="${esc(m.m)}" role="button" tabindex="0" aria-label="${esc(monthName(m.m))}" aria-current="${m.m === active}"`;
    if (!document.getElementById("plan-summary-styles")) {
      const style = document.createElement("style");
      style.id = "plan-summary-styles";
      style.textContent = PLAN_SUMMARY_CSS;
      document.head.appendChild(style);
    }
    const tocItems = [
      ["plans-summary", "Сводка"],
      ["plans-months", "По месяцам"],
      ["plans-breakdown", "Способы и товары"],
      ["plans-lost", "Кому проиграли"],
      ["plans-open", "Открытые планы"],
      ["plans-customers", "Заказчики"]
    ];
    const tocHtml = `<nav class="toc plans-toc" aria-label="Содержание страницы"><details class="toc-details"><summary>Содержание</summary><div class="toc-list">${tocItems.map(([cls, label]) => `<button type="button" data-plan-toc="${cls}">${esc(label)}</button>`).join("")}</div></details></nav>`;
    el.innerHTML = `${tocHtml}
      <section class="block plans-summary" data-slice="${active}" data-plan-total-sum="${Number(total.sum) || 0}" data-plan-total-count="${Number(total.count) || 0}">
        ${head("01", `Планы ${title} · ${esc(monthName(active))}`)}
        <div class="hero"><div>
          <span class="label">Общая сумма собранных планов</span>
          <div class="hero-num"><span class="big">${mln(total.sum)}</span><span class="of">млн${NB}₸</span></div>
          <p data-plan-count="${total.count}">${fmt(total.count)} пунктов · ${fmt(total.customers)} заказчиков</p>
          <p class="plans-summary-actions"><button type="button" class="btn plans-find-open" data-plan-find-open>Найти открытый план</button></p>
          ${cutTilesHtml}
          <div class="plans-cut-meta">
            <span class="plan-new7-chip" data-plan-new7 data-sum="${Number(total.createdLast7dSum) || 0}" data-count="${Number(total.createdLast7dCount) || 0}">Новые за 7 дней (по дате создания, вне разреза): ${money(total.createdLast7dSum)} · ${fmt(total.createdLast7dCount)}${NB}шт.</span>
            <span class="plan-cut-check" data-plan-cut-check>Σ плиток разреза = итог: ${money(cutTotalSum)} · ${fmt(cutTotalCount)}${NB}шт.</span>
          </div>
          ${openPartsHtml}
        </div><div class="table-scroll"><div class="share rows"><h3>По менеджерам</h3>
          <div class="r head"><span>№</span><span>Менеджер</span><span>Доля побед</span><span>Выиграл / Проиграл</span><span>Сумма</span><span>Шт. / В работе / Новых</span></div>
          ${V.managers.map((m, i) => m.planList.length ? `<details class="cust-d"><summary class="r">${managerCells(m, i)}</summary>${list(m.planList, lotIndex, groupKey)}</details>` : `<div class="r">${managerCells(m, i)}</div>`).join("") || '<p class="muted">Планов нет</p>'}
          ${formerNote}<p class="note-src">Доля побед — выигранные (F3 и партнёр) из закупок с известным итогом; показывается от 10 итогов, до 10 решённых — предварительно (N из M решённых, X%)</p>
        </div></div></div>
        ${funnelHtml}
      </section>
      <section class="block plans-months">${head("02", "По планируемым месяцам", `Тёмная часть: в работе + выигранные нами${chartNote}`)}
        <div class="plans-months-scroll">
          <div class="months">${chartMonths.map(m => `<div class="col" ${monthAttrs(m)} title="${esc(monthName(m.m))}: ${money(m.sum)}, ${fmt(m.count)}${NB}планов"><div class="tot" style="height:${Math.max(0, m.sum / maxMonth * 100)}%"><span class="lab">${mln(m.sum)}</span><div class="our" style="height:${m.sum > 0 ? Math.max(0, Math.min(100, m.activeSum / m.sum * 100)) : 0}%"></div></div></div>`).join("")}</div>
          <div class="mlabels">${chartMonths.map(m => `<span ${monthAttrs(m)}>${esc(m.m)}</span>`).join("")}</div>
        </div>
      </section>
      <section class="block plans-breakdown" data-slice="${active}">${head("03", "Способы закупки и товары")}
        <div class="two"><div class="meth rows"><h3>Способы закупки</h3><div class="r head"><span>Способ</span><span>Планов</span><span>Объём</span><span>Сумма</span><span>В работе</span></div>
          ${V.methods.map(m => `<div class="r"><span>${esc(m.name)}</span><span data-l="Планов">${fmt(m.count)}</span><div data-l="Объём">${bar(m.sum, total.sum)}</div><span class="num" data-l="Сумма">${money(m.sum)}</span><span data-l="В работе">${fmt(m.openCount)}</span></div>`).join("")}
        </div><div><h3>Виды товаров</h3><div class="rows plans-kinds"><div class="r head"><span>Вид</span><span>Шт.</span><span>Средняя цена</span><span>Сумма</span></div>
          ${V.kinds.map(k => `<div class="r"><span>${esc(k.kind)}</span><span data-l="Шт.">${fmt(k.qty)}</span><span data-l="Средняя цена">${fmt(k.avgPrice)}${NB}₸</span><span class="num" data-l="Сумма">${money(k.sum)}</span></div>`).join("")}</div>
          <h3>Статусы на портале</h3><div class="rows plans-statuses">${V.statuses.map(s => `<div class="r"><span>${esc(s.status)}</span><span data-l="Планов">${fmt(s.count)}${NB}шт.</span><span class="num" data-l="Сумма">${money(s.sum)}</span></div>`).join("")}</div>
        </div></div>
      </section>
      <section class="block plans-lost" data-slice="${active}">${V.lostTo ? lostToBlock(V.lostTo, "04") : ""}</section>
      <section class="block plans-open" data-slice="${active}"></section>
      <section class="block plans-customers" data-slice="${active}">${head("06", "Крупнейшие заказчики по планам", "Топ-15")}
        <div class="cust rows"><div class="r head"><span>Заказчик / БИН</span><span>Сумма планов</span><span>Пунктов</span><span>В работе</span></div>
          ${V.customers.map(c => `<details class="cust-d"><summary class="r"><span class="cust">${esc(c.name)}<span class="dim sub">${esc(c.bin)}</span></span><span class="num">${money(c.sum)}</span><span>${fmt(c.count)}</span><span>${money(c.openSum)} · ${fmt(c.openCount)}${NB}шт.${bar(c.openSum, c.sum, "ink")}</span></summary>${list(c.planList, lotIndex, groupKey)}</details>`).join("")}
        </div>
      </section>`;
    const stateKey = base.group === "ИП" ? "plans-ip" : "plans-kt";
    if (!tableStates.has(stateKey)) tableStates.set(stateKey, readTableState(`sales-pult:plans:${stateKey}`));
    const state = tableStates.get(stateKey);
    if (state.month !== active) state.limit = 50;
    state.month = active;
    const payload = typeof PAYLOAD === "undefined" ? {} : PAYLOAD;
    if (state.plans !== PLANS || state.competitors !== payload.competitors) {
      state.plans = PLANS;
      state.competitors = payload.competitors;
      state.winHintsIndex = window.__buildWinHintsIndex({ ...payload, plans: PLANS }, stateKey === "plans-ip" ? "ip" : "kt");
    }
    const asOfMonth = String(PLANS.asOf || payload.asOfDate || "").slice(0, 7);
    renderOpenPlans(base, el, active, state, asOfMonth);
    if (!el.dataset.planTocBound) {
      el.dataset.planTocBound = "1";
      el.addEventListener("click", event => {
        const tocBtn = event.target.closest("[data-plan-toc]");
        if (!tocBtn) return;
        const target = el.querySelector("." + tocBtn.dataset.planToc);
        if (!target) return;
        const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        target.closest(".reveal")?.classList.add("in");
        const top = Math.max(0, window.scrollY + target.getBoundingClientRect().top - stickyPeriodOffset() - 16);
        window.scrollTo({ top, behavior: reduce ? "instant" : "smooth" });
        const details = tocBtn.closest("details");
        if (details) details.open = false;
      });
    }
    if (window.__enhanceXScroll) window.__enhanceXScroll(el);
    const findOpenBtn = el.querySelector("[data-plan-find-open]");
    if (findOpenBtn) {
      findOpenBtn.addEventListener("click", () => {
        const openSection = el.querySelector(".plans-open");
        const input = el.querySelector(".plan-search-input");
        const target = openSection || input;
        if (target) {
          const offset = stickyPeriodOffset() + 16;
          window.scrollTo({
            top: Math.max(0, window.scrollY + target.getBoundingClientRect().top - offset),
            behavior: "instant"
          });
        }
        if (input) input.focus({ preventScroll: true });
      });
    }
  };
})();
