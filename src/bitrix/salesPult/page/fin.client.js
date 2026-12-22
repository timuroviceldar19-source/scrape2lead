// Страница «Финансы»: ежедневный отчёт финансиста из чата Битрикс24.
(function () {
  "use strict";

  const P = typeof PAYLOAD !== "undefined" ? PAYLOAD : {};
  const F = P.finance || { snapshots: [] };
  const R = F.report;
  const I = INSIGHTS;
  const el = document.getElementById("tab-fin");

  const MONTHS = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь"];
  const MONTHS_GEN = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const nf0 = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });
  const nf1 = new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const nf2 = new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const sign = (n) => (n < 0 ? "−" : "");
  const NB = String.fromCharCode(160);
  /** Число для таблиц: «12,3 млн», «250 тыс», «57». */
  function amt(n) {
    const a = Math.abs(n || 0);
    if (a >= 1e9) return `${sign(n)}${nf1.format(a / 1e9)}${NB}млрд`;
    if (a >= 1e6) return `${sign(n)}${nf1.format(a / 1e6)}${NB}млн`;
    if (a >= 1e3) return `${sign(n)}${nf0.format(Math.round(a / 1e3))}${NB}тыс`;
    return `${sign(n)}${nf0.format(Math.round(a))}`;
  }
  const money = (n) => `${amt(n)}${NB}₸`;
  const full = (n) => `${sign(n)}${nf0.format(Math.round(Math.abs(n || 0)))}${NB}₸`;
  /** Меньше половины тенге — пусто, а не «0». */
  const has = (n) => Math.abs(n || 0) >= 0.5;
  const ddmm = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}` : "—");
  const ddmmyyyy = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : "—");
  const dayMonth = (iso) => `${Number(iso.slice(8, 10))} ${MONTHS_GEN[Number(iso.slice(5, 7)) - 1]}`;
  const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000);
  const plural = (n, f) => {
    const a = Math.abs(n) % 100, b = a % 10;
    return `${nf0.format(n)} ${a > 10 && a < 20 ? f[2] : b === 1 ? f[0] : b > 1 && b < 5 ? f[1] : f[2]}`;
  };
  const short = (s, n) => {
    s = String(s || "").replace(/\s+/g, " ").trim();
    return s.length > n ? s.slice(0, n - 1) + "…" : s;
  };
  const almaty = (iso) => {
    const ms = Date.parse(iso || "");
    if (Number.isNaN(ms)) return "";
    const d = new Date(ms + 5 * 3600000).toISOString();
    return `${d.slice(8, 10)}.${d.slice(5, 7)} ${d.slice(11, 16)}`;
  };
  let blockNo = 0;
  const idx = () => String(++blockNo).padStart(2, "0");
  const head = (title, meta = "") => `<div class="block-head"><h2><span class="idx">${idx()}</span>${title}</h2><span class="meta">${meta}</span></div>`;
  const today = (P.asOfDate || (R && R.dataDate) || "").slice(0, 10);

  function setLabels() {
    const dateLabel = document.getElementById("dateLabel");
    const srcLabel = document.getElementById("srcLabel");
    const liveText = document.getElementById("liveText");
    if (liveText && P.generatedAt) liveText.textContent = P.generatedAt;
    if (!R) return;
    if (dateLabel) dateLabel.textContent = `Данные на ${ddmm(R.dataDate)}${R.periodLabel ? ` · период ${R.periodLabel}` : ""}`;
    if (srcLabel && F.file) srcLabel.textContent = `${F.file.name} · загружен ${almaty(F.file.uploadedAt)}`;
    const foot = document.getElementById("footSource");
    if (foot && F.file) foot.textContent = `Источник: «${F.file.name}» из чата «Финансовый отчет» Битрикс24, загружен ${almaty(F.file.uploadedAt)}`;
  }

  /* ---------- история: одна строка вместо поштучных графиков-заглушек ---------- */
  function historyLine() {
    const snaps = (F.snapshots || []).filter((s) => s && s.dataDate).slice().sort((a, b) => a.dataDate.localeCompare(b.dataDate));
    if (snaps.length < 2) {
      return `<p class="fin-note">Графики под цифрами появятся, когда в чате накопится несколько дней отчётов.</p>`;
    }
    const first = snaps[0], last = snaps[snaps.length - 1];
    const labels = { cash: "деньги", inventory: "ТМЦ", debtors: "дебиторка", payables: "кредиторка", loans: "кредиты", paymentsDue: "платежи" };
    const changes = Object.keys(labels).map((key) => {
      const pts = snaps.filter((s) => typeof s[key] === "number");
      if (pts.length < 2) return "";
      return `${labels[key]} ${money(pts[0][key])} → ${money(pts[pts.length - 1][key])}`;
    }).filter(Boolean).join(" · ");
    return `<p class="fin-history" id="finHistory">История: ${plural(snaps.length, ["срез", "среза", "срезов"])} с ${ddmmyyyy(first.dataDate)} по ${ddmmyyyy(last.dataDate)}${changes ? ` · ${changes}` : ""}. Графики не рисуются: показываем одной строкой, без пустых спарклайнов.</p>`;
  }

  function tileDeltas(key) {
    const { prevDay, week } = I.deltas[key];
    const direction = key === "cash" ? 1 : key === "inventory" ? 0 : -1;
    const delta = (entry, period) => {
      const impact = entry.change * direction;
      return `<span>за ${period} <b class="${impact > 0 ? "good" : impact < 0 ? "bad" : ""}">${entry.change > 0 ? "+" : ""}${money(entry.change)}</b></span>`;
    };
    const values = [
      prevDay && delta(prevDay, prevDay.days === 1 ? "день" : `${prevDay.days} дн.`),
      week && week.days !== prevDay?.days && delta(week, `${week.days} дн.`)
    ].filter(Boolean);
    return values.length ? `<div class="fin-deltas">${values.join("")}</div>` : "";
  }

  const copyButton = (key, label) => `<button type="button" class="btn" data-fin-copy="${key}">${label}</button><span class="fin-copy-status" role="status"></span>`;

  function taxPosition() {
    const gap = I.cashGap;
    return `С учётом КПН к оплате <b>${money(I.totalWithTax)}</b> · ${gap < 0 ? `не хватает <b class="bad">${money(-gap)}</b>` : `запас <b>${money(gap)}</b>`}`;
  }

  function tile(label, value, sub, key, cls = "") {
    return `<div class="fin-tile ${cls}"><span class="label">${label}</span>
      <div class="v">${value}</div>${sub ? `<div class="sub">${sub}</div>` : ""}${tileDeltas(key)}</div>`;
  }

  /* ---------- 01: деньги и долги ---------- */
  function overview() {
    const cash = R.cash.total;
    const due = R.payments[0] ? R.payments[0].total : 0;
    const loans = R.liabilities.filter((x) => /^кредит(?!ор)/i.test(x.label));
    const payables = R.liabilities.find((x) => /^кредитор/i.test(x.label)) || R.balances.find((x) => x.code === "3310");
    const cf = R.cashFlow;
    const big = (n) => {
      const unit = (amt(n).match(/(млн|млрд|тыс)$/) || [""])[0];
      return `${unit ? amt(n).slice(0, -unit.length - 1) : amt(n)}<small> ${unit}${NB}₸</small>`;
    };

    const cashSub = cf
      ? `вчера ${money(cf.prev)}${cf.spent != null ? ` · потрачено ${money(cf.spent)} (движение ДС за день)` : ""} · пришло ${money(R.incomingTotal)}`
      : `пришло за день ${money(R.incomingTotal)}`;
    const cover = due ? cash / due : 0;
    const calendarSub = due
      ? (cash >= due ? `денег на счетах хватает` : `<span class="warn">на счетах ${Math.round(cover * 100)}% · не хватает ${money(due - cash)}</span>`)
      : "";
    const dueSub = calendarSub + (R.tax ? `<span class="fin-tax-position">${taxPosition()}</span>` : "");
    const byPay = I.debt.byPayment;
    const bal1210 = (R.balances || []).find((x) => x.code === "1210");
    const debtBase = bal1210 && Math.abs(bal1210.total - R.debtors.total) >= 0.5
      ? `<br>база: список должников · баланс (1210): ${money(bal1210.total)} — требуется сверка`
      : `<br>база: список должников`;
    const debtSub = (byPay
      ? `${byPay.overdue.count ? `<span class="bad">просрочено ${money(byPay.overdue.total)} (${byPay.overdue.count})</span>` : "просроченных нет"}<br>непросрочено ${money(byPay.current.total)}${R.problemDebts ? `<br>проблемные ${money(R.problemDebts.total)}` : ""}`
      : `старше 30 дней ${money(I.debt.over30.total)}${I.debt.over60.count ? `<br><span class="bad">старше 60 дней ${money(I.debt.over60.total)}</span>` : ""}${R.problemDebts ? `<br>проблемные ${money(R.problemDebts.total)}` : ""}`) + debtBase;
    const stockParts = [`база: ТМЦ из листа «Ежед.»`];
    if (R.stock && R.stock.length) {
      if (I.stock.explainedByExcluded) {
        stockParts.push(`ведомости 1С: ${money(I.stock.statementTotal)} (в т.ч. брак/списание ${money(I.stock.excludedTotal)})`);
      } else if (I.stock.mismatch && I.stock.excludedTotal > 0) {
        stockParts.push(`ведомости 1С: ${money(I.stock.statementTotal)} · <span class="warn">Δ ${money(Math.abs(I.stock.diff))} (брак/списание ${money(I.stock.excludedTotal)}, остаток ${money(Math.abs(I.stock.residualDiff))})</span>`);
      } else if (I.stock.mismatch) {
        stockParts.push(`ведомости 1С: ${money(I.stock.statementTotal)} · <span class="warn">Δ ${money(Math.abs(I.stock.diff))} — требуется сверка</span>`);
      } else {
        stockParts.push(`ведомости 1С: ${money(I.stock.statementTotal)}`);
      }
      if (I.stock.count) stockParts.push(`без расхода ${money(I.stock.total)} (${I.stock.count} поз.)`);
    } else {
      stockParts.push("материальных ведомостей 1С нет");
    }
    const stockSub = stockParts.join("<br>");

    let s = `<section class="block" id="f-overview">${head("Деньги и долги", `на ${dayMonth(R.dataDate)}`)}
      <div class="fin-tiles">
        ${tile("Деньги на счетах", big(cash), cashSub, "cash")}
        ${tile(esc(R.payments[0] ? R.payments[0].label : "Календарь платежей"), big(due), dueSub, "paymentsDue", cash < due ? "is-bad" : "")}
        ${tile("Дебиторка", big(R.debtors.total), debtSub, "debtors")}
        ${tile("Кредиторка", payables ? big(payables.total) : "—", payables ? "долги поставщикам" : "", "payables")}
        ${tile(loans.length ? esc(loans.map((x) => x.label).join(", ")) : "Кредиты", loans.length ? big(loans.reduce((s, x) => s + x.total, 0)) : "—", loans.length ? "остаток по графику" : "", "loans")}
        ${tile("Товар на складе", big(R.cash.inventory), stockSub, "inventory")}
      </div>
      <nav class="fin-jumps" aria-label="Быстрый переход">
        <a class="btn" href="#f-debtors">${byPay ? "Просрочка" : "Дебиторы &gt;60д"}</a>
        ${R.payments.length || R.tax ? '<a class="btn" href="#f-payments">Платежи</a>' : ""}
        ${R.stock?.length ? `<a class="btn" href="${I.stock.count ? "#stockFocus" : "#f-stock"}">Склад без расхода</a>` : ""}
        ${F.realization && (F.realization.clientTmc || F.realization.tmcClient) ? '<a class="btn" href="#f-realization">Реализация</a>' : ""}
        ${R.pnl.current ? '<a class="btn" href="#f-pnl">Прибыль</a>' : ""}
      </nav>
      ${historyLine()}`;
    return s + `</section>`;
  }

  /* ---------- 05: прибыль: две базы рядом (счета 6xxx–8xxx без НДС и отчёт о реализации без НДС) ---------- */
  function profitContourHtml() {
    const cur = R && R.pnl ? R.pnl.current : null;
    if (!cur) return "";
    const curStart = `${cur.date.slice(0, 8)}01`;
    const curLabel = `1–${Number(cur.date.slice(8, 10))} ${MONTHS_GEN[Number(cur.date.slice(5, 7)) - 1]}`;
    const pnlRev = cur.revenue.total, pnlProfit = cur.profit.total;
    const pnlMargin = cur.revenue.total ? Math.round((cur.profit.total / cur.revenue.total) * 100) : null;
    const co = activeRealCompany();
    const rep = activeRealReport();
    const t = rep ? rep.totals : null;
    const realHasProfit = Boolean(rep && rep.hasProfit && t && t.profit != null);
    const realProfit = realHasProfit ? t.profit : null;
    const realRev = t && t.sumNoTax != null ? t.sumNoTax : null;
    const realMg = realHasProfit ? realMargin(t) : null;
    const realPeriod = rep && rep.periodLabel ? rep.periodLabel : "";
    const company = co && co.company ? co.company : "";
    const baseNoVat = rep ? `отчёт о реализации${rep.excludesVgo ? " (без ВГО и НДС)" : " (без НДС)"}` : "";
    const exact = (n) => `${sign(n)}${nf2.format(Math.abs(n || 0))}${NB}₸`;
    const pcls = (n) => (n < 0 ? "bad" : "");
    const main = realHasProfit
      ? `<div class="fin-profit-main" id="profitMain">
          <span class="fin-profit-kicker">Валовая прибыль без НДС · ${esc(realPeriod)}${company ? ` · ${esc(company)}` : ""}</span>
          <div class="fin-profit-value ${pcls(realProfit)}">${money(realProfit)} <small>${esc(exact(realProfit))}</small></div>
          <div class="fin-profit-sub">валовая маржа ${esc(realPct(realMg))} · база: ${esc(baseNoVat)} · до операционных расходов</div>
        </div>`
      : `<div class="fin-profit-main" id="profitMain">
          <span class="fin-profit-kicker">Прибыль до налогов (без НДС) · ${esc(curLabel)} · предварительно</span>
          <div class="fin-profit-value ${pcls(pnlProfit)}">${money(pnlProfit)} <small>${esc(full(pnlProfit))}</small></div>
          <div class="fin-profit-sub">${pnlMargin !== null ? `${pnlMargin}% выручки · ` : ""}база: счета бухгалтерии (6xxx–8xxx, без НДС)${rep ? "" : " · отчёта о реализации нет — вторая база не показана"}</div>
        </div>`;
    const left = `<div class="fin-bridge-base">
        <div class="fin-bridge-head"><span class="fin-bridge-tag">Счета 6xxx–8xxx</span><span class="fin-bridge-source">счета бухгалтерии · вся группа</span></div>
        <div class="fin-bridge-period">${esc(curLabel)} · предварительно · ${esc(curStart.slice(0, 4))}</div>
        <dl class="fin-bridge-rows">
          <div><dt>Выручка (6xxx, без НДС)</dt><dd><b>${money(pnlRev)}</b><span>${full(pnlRev)}</span></dd></div>
          <div><dt>Прибыль до налогов</dt><dd><b class="${pcls(pnlProfit)}">${money(pnlProfit)}</b><span>${full(pnlProfit)}</span></dd></div>
        </dl>
        <div class="fin-bridge-sub">${pnlMargin !== null ? `${pnlMargin}% выручки · ` : ""}после всех расходов (7100–8100) · детализация по компаниям — в таблице ниже</div>
      </div>`;
    const right = rep
      ? `<div class="fin-bridge-base is-main">
          <div class="fin-bridge-head"><span class="fin-bridge-tag">Реализация 1С</span><span class="fin-bridge-source">${rep.excludesVgo ? "отчёт о реализации (без ВГО и НДС)" : "отчёт о реализации (без НДС)"}</span></div>
          <div class="fin-bridge-period">${esc(realPeriod)}${company ? ` · ${esc(company)}` : ""}</div>
          <dl class="fin-bridge-rows">
            <div><dt>Выручка без НДС</dt><dd><b>${money(realRev)}</b><span>${exact(realRev)}</span></dd></div>
            ${realHasProfit
              ? `<div><dt>Валовая прибыль (Profit)</dt><dd><b class="${pcls(realProfit)}">${money(realProfit)}</b><span>${exact(realProfit)}</span></dd></div>`
              : `<div><dt>Валовая прибыль (Profit)</dt><dd><span>в отчёте о реализации нет колонки прибыли</span></dd></div>`}
          </dl>
          <div class="fin-bridge-sub">${realHasProfit ? `валовая маржа ${esc(realPct(realMg))} · ` : ""}до операционных и адм. расходов · база: ${esc(baseNoVat)}</div>
        </div>`
      : `<div class="fin-bridge-base is-missing">
          <div class="fin-bridge-head"><span class="fin-bridge-tag">Реализация 1С</span><span class="fin-bridge-source">отчёт о реализации (без НДС)</span></div>
          <p class="fin-bridge-sub">Отчёт о реализации (без НДС) не загружен — показана только операционная прибыль по счетам бухгалтерии.</p>
        </div>`;
    const note = `<p class="fin-note fin-bridge-note">Обе базы ведутся без НДС и не вычитаются друг из друга: слева — прибыль до налогов по счетам бухгалтерии всей группы (${esc(curLabel)}, предварительно, после всех расходов 7100–8100); справа — ${rep ? `валовая прибыль (Profit, без операционных расходов) по «Отчёту о реализации» (${esc(realPeriod)}${company ? `, ${esc(company)}` : ""})` : "отчёт о реализации не загружен"}. Из-за разных периодов, состава компаний и уровня прибыли (операционная vs валовая) дельта между карточками не считается.</p>`;
    return `${main}
      <div class="fin-bridge" id="profitBridge" role="group" aria-label="Две базы прибыли">
        <div class="fin-bridge-title"><h3>Две базы прибыли: счета бухгалтерии и отчёт о реализации</h3><span>обе без НДС · рядом для справки, без вычитания</span></div>
        <div class="fin-bridge-grid">${left}${right}</div>
        ${note}
      </div>`;
  }

  function pnl() {
    const cur = R.pnl.current, prev = R.pnl.previous;
    if (!cur) return "";
    const curStart = `${cur.date.slice(0, 8)}01`;
    const curLabel = `1–${Number(cur.date.slice(8, 10))} ${MONTHS_GEN[Number(cur.date.slice(5, 7)) - 1]}`;
    const prevLabel = prev ? MONTHS[Number(prev.date.slice(5, 7)) - 1] : "";
    const rows = R.companies.map((name, i) => ({
      name, rev: cur.revenue.values[i], cost: cur.cost.values[i], exp: cur.expenses.values[i], profit: cur.profit.values[i],
      prevProfit: prev ? prev.profit.values[i] : null
    })).filter((x) => x.rev || x.cost || x.exp || x.profit || x.prevProfit);
    const cell = (n, cls = "") => `<span class="num ${cls}">${has(n) ? esc(amt(n)) : "—"}</span>`;
    const pcls = (n) => (n < 0 ? "bad" : "");
    const margin = cur.revenue.total ? Math.round((cur.profit.total / cur.revenue.total) * 100) : null;
    let s = `<section class="block" id="f-pnl">${head(`Прибыль: ${curLabel}`, `по счетам бухгалтерии (6xxx–8xxx, без НДС) · предварительно (${esc(curLabel)}) · ${esc(curStart.slice(0, 4))}`)}
      <div id="profitContour">${profitContourHtml()}</div>
      <p class="lead">По счетам бухгалтерии (без НДС, вся группа): выручка <b>${money(cur.revenue.total)}</b>, прибыль до налогов <b class="${pcls(cur.profit.total)}">${money(cur.profit.total)}</b>${margin !== null ? ` (${margin}% выручки)` : ""}.${prev ? ` За ${prevLabel} целиком прибыль была ${money(prev.profit.total)} при выручке ${money(prev.revenue.total)}.` : ""}</p>
      <p class="fin-table-caption" id="pnlTableCaption">Счета бухгалтерии (6xxx–8xxx, без НДС) · ${esc(curLabel)} (предварительно) — детализация по компаниям. Формулы и суммы файла не менялись.</p>
      <div class="fin-scroll"><div class="rows fin-pnl${prev ? "" : " no-prev"}"><div class="r head"><span class="label">Компания</span><span class="label n">Выручка</span><span class="label n">Себестоимость</span><span class="label n">Расходы</span><span class="label n">Прибыль</span>${prev ? `<span class="label n">${esc(prevLabel)}, прибыль</span>` : ""}</div>`;
    for (const x of rows) {
      s += `<div class="r body"><span class="nm" data-l="Компания">${esc(x.name)}</span>${cell(x.rev)}${cell(x.cost)}${cell(x.exp)}${cell(x.profit, pcls(x.profit))}${prev ? cell(x.prevProfit, pcls(x.prevProfit)) : ""}</div>`;
    }
    s += `<div class="r body total"><span class="nm">Итого</span>${cell(cur.revenue.total)}${cell(cur.cost.total)}${cell(cur.expenses.total)}${cell(cur.profit.total, pcls(cur.profit.total))}${prev ? cell(prev.profit.total, pcls(prev.profit.total)) : ""}</div></div></div>`;
    if (R.tax) {
      const parts = R.companies.map((n, i) => (R.tax.values[i] ? `${esc(n)} ${money(R.tax.values[i])}` : "")).filter(Boolean).join(" · ");
      s += `<p class="fin-note">${esc(R.tax.label)} к оплате (оценка на ${ddmm(R.tax.date)}): <b>${money(R.tax.total)}</b>${parts ? ` — ${parts}` : ""}.</p>`;
    }
    return s + `</section>`;
  }

  /* ---------- 03: платежи ---------- */
  // Все списки свёрнуты, как просили: сверху итог, раскрывается по клику.
  const paymentRows = (list, index) => list.items.map((item, i) => ({ ...item, hint: I.paymentHints?.[index]?.[i] ?? null }))
    .sort((a, b) => b.amount - a.amount);

  function payList(list, index) {
    const rows = paymentRows(list, index);
    const dueBadge = (hint) => hint
      ? ` <span class="fin-due${hint.isSoon ? " warn" : ""}">до ${ddmm(hint.date)} · ${hint.days} дн.</span>`
      : "";
    const word = index === 0 ? ["платёж", "платежа", "платежей"] : ["строка", "строки", "строк"];
    return `<details class="fin-more"><summary>${esc(list.label)} <span class="dim">${plural(rows.length, word)} · ${money(list.total)}</span></summary>
      <div class="rows fin-pay"><div class="r head"><span class="label">Кому</span><span class="label">За что</span><span class="label n">Сумма</span></div>
      ${rows.map((x) => `<div class="r body"><span class="nm" title="${esc(x.payee)}">${esc(short(x.payee, 90))}${x.tag ? ` <span class="partner-tag">${esc(x.tag)}</span>` : ""}${dueBadge(x.hint)}</span><span class="dim">${esc(x.basis || "")}</span><span class="num">${esc(amt(x.amount))}</span></div>`).join("")}
      <div class="r body total"><span class="nm">Итого</span><span></span><span class="num">${esc(amt(list.total))}</span></div></div></details>`;
  }

  function payments() {
    if (!R.payments.length && !R.tax) return "";
    const main = R.payments[0];
    let s = `<section class="block" id="f-payments">${head("Платежи", "как в календаре финансиста")}`;
    if (main || R.tax?.total > 0) {
      const gap = (main?.total ?? 0) - R.cash.total;
      const calendar = main ? `По календарю к оплате <b>${money(main.total)}</b>, на счетах <b>${money(R.cash.total)}</b>${gap > 0 ? ` — не хватает <b class="bad">${money(gap)}</b>` : " — денег хватает"}.` : "";
      s += `<p class="lead">${calendar}${R.tax?.total > 0 ? ` <span class="fin-tax-position">${taxPosition()}.</span>` : ""}</p>`;
    }
    s += R.payments.map(payList).join("");
    s += `<div class="fin-actions">${R.tax ? `<span>КПН к оплате <b>${money(R.tax.total)}</b></span>` : ""}${copyButton("payments", "Скопировать календарь")}</div>`;
    return s + `</section>`;
  }

  /* ---------- 02: дебиторы ---------- */
  let debtFilter = "";
  let debtAge = 0; // 0 = все, 30 = старше 30 дней, 60 = старше 60 дней
  let debtAll = false;
  const debtGroups = {
    overdue: { company: "", all: false },
    current: { company: "", all: false }
  };
  const AGE_FILTERS = [
    { days: 0, label: "Все" },
    { days: 30, label: "Старше 30 дней" },
    { days: 60, label: "Старше 60 дней" }
  ];
  // Сортировка по клику на заголовок: сначала от большего к меньшему (у «№ иска» — от А до Я),
  // повторный клик — наоборот. Строки без значения всегда в конце.
  let debtSort = { key: "amount", dir: -1 };
  function ageCls(days) {
    return days > 60 ? "bad" : days > 30 ? "warn" : "";
  }
  const debtDays = (x) => (x.saleDate && today ? daysBetween(x.saleDate, today) : null);
  /** Дней до даты оплаты на дату сборки; меньше нуля — просрочено. */
  const payDays = (x) => (x.paymentDate && today ? daysBetween(today, x.paymentDate) : null);
  const isOverdueDebtor = (x) => {
    const n = payDays(x);
    return n !== null && n < 0;
  };
  const dayValue = (iso) => (iso ? Date.parse(iso) : null);
  const debtCollator = new Intl.Collator("ru", { sensitivity: "base", numeric: true });
  const DEBT_SORTS = {
    amount: { get: (x) => x.amount },
    days: { get: debtDays },
    payDate: { get: (x) => dayValue(x.paymentDate) },
    toPay: { get: payDays },
    claimDate: { get: (x) => dayValue(x.claimDate) },
    claimNo: { get: (x) => x.claimNumber || null, text: true }
  };
  const firstDir = (key) => (DEBT_SORTS[key] && DEBT_SORTS[key].text ? 1 : -1);
  function debtCompare(a, b) {
    const s = DEBT_SORTS[debtSort.key] || DEBT_SORTS.amount;
    const va = s.get(a), vb = s.get(b);
    if (va !== vb) {
      if (va === null) return 1;
      if (vb === null) return -1;
      const c = s.text ? debtCollator.compare(va, vb) : va - vb;
      if (c) return c * debtSort.dir;
    }
    return b.amount - a.amount;
  }
  // Необязательные колонки — те, что есть в файле (list.columns). «До оплаты» считается от
  // «Даты оплаты», поэтому без неё не показывается.
  function debtExtras(list) {
    const cols = (list && list.columns) || [];
    const out = [];
    if (cols.includes("paymentDate")) out.push("payDate");
    if (cols.includes("paymentDate") && cols.includes("daysToPay")) out.push("toPay");
    if (cols.includes("claimDate")) out.push("claimDate");
    if (cols.includes("claimNumber")) out.push("claimNo");
    return out;
  }
  const EXTRA_WIDTH = { payDate: "82px", toPay: "88px", claimDate: "84px", claimNo: "minmax(90px, 1.2fr)" };
  // Ширины колонок из файла — переменной на таблице: сетку задаёт fin.css, и на телефоне её
  // можно перестроить без !important.
  const debtExtraWidths = (extras) => extras.map((k) => EXTRA_WIDTH[k]).join(" ");
  /** Дата для таблицы: «05.12», год — если не текущий. */
  const shortDate = (iso) => (iso ? ddmm(iso) + (iso.slice(0, 4) !== today.slice(0, 4) ? "." + iso.slice(2, 4) : "") : "—");
  function payDaysText(n) {
    if (n === null) return "—";
    if (n === 0) return "сегодня";
    return n < 0 ? `−${plural(-n, ["день", "дня", "дней"])}` : plural(n, ["день", "дня", "дней"]);
  }
  const payDaysTitle = (n) => (n === null ? "" : n < 0 ? `просрочено на ${plural(-n, ["день", "дня", "дней"])}` : n === 0 ? "оплата сегодня" : `до оплаты ${plural(n, ["день", "дня", "дней"])}`);
  function extraCell(key, x) {
    if (key === "payDate") return `<span class="num dim">${shortDate(x.paymentDate)}</span>`;
    if (key === "toPay") {
      const n = payDays(x);
      return `<span class="num ${n !== null && n < 0 ? "bad" : ""}"${n !== null ? ` title="${esc(payDaysTitle(n))}"` : ""}>${payDaysText(n)}</span>`;
    }
    if (key === "claimDate") return `<span class="num dim">${shortDate(x.claimDate)}</span>`;
    return `<span class="fin-debt-claim"${x.claimNumber ? ` title="${esc(x.claimNumber)}"` : ""}>${x.claimNumber ? esc(short(x.claimNumber, 60)) : "—"}</span>`;
  }
  /** На телефоне колонок нет: дата оплаты и иск — строкой под названием. */
  function debtMobileLine(x, extras) {
    const parts = [];
    if (extras.includes("payDate") && x.paymentDate) {
      const n = payDays(x);
      parts.push(`оплата ${esc(shortDate(x.paymentDate))}${n !== null && extras.includes("toPay") ? ` · <span class="${n < 0 ? "bad" : ""}">${esc(payDaysTitle(n))}</span>` : ""}`);
    }
    if (x.claimDate || x.claimNumber) parts.push(`иск${x.claimDate ? " " + esc(shortDate(x.claimDate)) : ""}${x.claimNumber ? " · " + esc(short(x.claimNumber, 60)) : ""}`);
    return parts.length ? `<span class="fin-debt-m">${parts.join(" · ")}</span>` : "";
  }
  function debtRowHtml(x, extras) {
    const days = debtDays(x);
    return `<div class="r body"><span class="nm" title="${esc(x.name)}">${esc(short(x.name, 80))}${x.note ? `<span class="fin-debt-note">${esc(x.note)}</span>` : ""}${debtMobileLine(x, extras)}</span>
      <span class="dim">${esc(x.company)}</span><span class="num">${esc(amt(x.amount))}</span>
      <span class="num dim">${shortDate(x.saleDate)}</span>
      <span class="num ${days !== null ? ageCls(days) : ""}">${days !== null ? plural(days, ["день", "дня", "дней"]) : "—"}</span>${extras.map((k) => extraCell(k, x)).join("")}</div>`;
  }
  function debtTotalRow(list, count, totalSum) {
    const extras = debtExtras(list);
    return `<div class="r total"><span class="nm">Итого</span><span class="dim">${plural(count, ["долг", "долга", "долгов"])}</span><span class="num">${esc(amt(totalSum))}</span><span></span><span></span>${extras.map(() => "<span></span>").join("")}</div>`;
  }
  // Фильтры по компании и возрасту — только для основного списка: кнопки стоят внутри него.
  function debtRows(list, limit, byCompany) {
    const extras = debtExtras(list);
    const rows = list.rows.filter((x) => {
      if (byCompany && debtFilter && x.company !== debtFilter) return false;
      if (byCompany && debtAge > 0) {
        const days = debtDays(x);
        if (days === null || days <= debtAge) return false;
      }
      return true;
    }).sort(debtCompare);
    const shown = limit ? rows.slice(0, limit) : rows;
    const html = shown.map((x) => debtRowHtml(x, extras)).join("");
    return { html, total: rows.length, sum: rows.reduce((s, x) => s + x.amount, 0) };
  }
  function debtGroupRows(list, kind, limit) {
    const state = debtGroups[kind];
    const extras = debtExtras(list);
    const inGroup = list.rows.filter((x) => (kind === "overdue" ? isOverdueDebtor(x) : !isOverdueDebtor(x)));
    const rows = inGroup.filter((x) => !state.company || x.company === state.company).sort(debtCompare);
    const shown = limit ? rows.slice(0, limit) : rows;
    const html = shown.map((x) => debtRowHtml(x, extras)).join("");
    return { html, total: rows.length, sum: rows.reduce((s, x) => s + x.amount, 0), groupTotal: inGroup.length, inGroup };
  }
  // Как сортировка на «Планах»: заголовок колонки с aria-sort, внутри кнопка, стрелки ↓ ↑ ↕.
  function sortBtn(key, label, what, full) {
    const on = debtSort.key === key;
    const ariaSort = on ? (debtSort.dir > 0 ? "ascending" : "descending") : "none";
    const arrow = on ? (debtSort.dir > 0 ? "↑" : "↓") : "↕";
    const nextDir = on ? -debtSort.dir : firstDir(key);
    const next = DEBT_SORTS[key].text ? (nextDir > 0 ? "от А до Я" : "от Я до А") : nextDir < 0 ? "от большего к меньшему" : "от меньшего к большему";
    const cls = DEBT_SORTS[key].text ? "label" : "label n";
    return `<span class="${cls}" role="columnheader" aria-sort="${ariaSort}"><button type="button" class="fin-sort" data-sort="${key}" title="${full ? esc(full) + ". " : ""}Сортировать ${what}: ${next}">${label} <span class="ar" aria-hidden="true">${arrow}</span></button></span>`;
  }
  const EXTRA_HEAD = {
    payDate: ["Оплата", "по дате оплаты", "Дата оплаты"],
    toPay: ["До оплаты", "по дням до оплаты", "Дней до оплаты; минус — просрочено"],
    claimDate: ["Иск подан", "по дате подачи иска", "Дата подачи иска"],
    claimNo: ["№ иска", "по номеру иска", "Номер иска"]
  };
  const debtHead = (list) => {
    const extras = debtExtras(list);
    return `<div class="r head fin-sortable"><span class="label">Должник</span><span class="label">Компания</span>${sortBtn("amount", "Сумма", "по сумме")}<span class="label n">Реализация</span>${sortBtn("days", "Прошло", "по дням с реализации")}${extras.map((k) => sortBtn(k, EXTRA_HEAD[k][0], EXTRA_HEAD[k][1], EXTRA_HEAD[k][2])).join("")}</div>`;
  };
  /** Таблица с колонками из файла шире экрана ноутбука не бывает, но на узком окне прокручивается. */
  const debtTable = (list, inner) => {
    const extras = debtExtras(list);
    return extras.length
      ? `<div class="fin-scroll"><div class="rows fin-debt wide" style="--debt-extra: ${debtExtraWidths(extras)}">${inner}</div></div>`
      : `<div class="rows fin-debt">${inner}</div>`;
  };

  function debtMainHtml() {
    const D = R.debtors;
    const companyGroup = D.companies.length > 1
      ? `<div class="fin-debt-filter-group"><span class="label">Компания</span><div class="chips" id="debtChips" role="group" aria-label="Компания">${["", ...D.companies].map((c) => `<button type="button" data-c="${esc(c)}" aria-pressed="${String(c === debtFilter)}">${c ? esc(c) : "Все"}</button>`).join("")}</div></div>`
      : "";
    const ageGroup = `<div class="fin-debt-filter-group"><span class="label">Возраст</span><div class="chips" id="debtAgeChips" role="group" aria-label="Возраст с даты реализации">${AGE_FILTERS.map((f) => `<button type="button" data-age="${f.days}" aria-pressed="${String(f.days === debtAge)}">${esc(f.label)}</button>`).join("")}</div></div>`;
    const main = debtRows(D, debtAll ? 0 : 12, true);
    const asOfText = today ? `Отсчёт возраста с даты реализации на ${esc(ddmmyyyy(today))}` : "Возраст с даты реализации";
    const filterSummary = (debtFilter || debtAge > 0) ? ` · по фильтру: ${plural(main.total, ["долг", "долга", "долгов"])} на ${money(main.sum)}` : "";
    const bodyHtml = main.html || `<div class="fin-debt-empty">По выбранным фильтрам долгов нет.</div>`;
    let s = `<div class="fin-debt-filters">${companyGroup}${ageGroup}</div>`;
    s += `<div class="fin-debt-meta">${asOfText}${filterSummary}</div>`;
    s += debtTable(D, `${debtHead(D)}${bodyHtml}`);
    if (main.total > 12) {
      s += `<button type="button" class="btn fin-showall" id="debtAll">${debtAll ? "Свернуть" : `Показать все ${main.total} на ${money(main.sum)}`}</button>`;
    }
    return s;
  }
  function debtGroupHtml(kind) {
    const D = R.debtors;
    const state = debtGroups[kind];
    const res = debtGroupRows(D, kind, state.all ? 0 : 12);
    if (!res.groupTotal) {
      return `<div class="fin-debt-empty">${kind === "overdue" ? "Просроченных долгов нет." : "Непросроченных долгов нет."}</div>`;
    }
    const companies = D.companies.filter((c) => res.inGroup.some((x) => x.company === c));
    const companyGroup = companies.length > 1
      ? `<div class="fin-debt-filters"><div class="fin-debt-filter-group"><span class="label">Компания</span><div class="chips" role="group" aria-label="Компания">${["", ...companies].map((c) => `<button type="button" data-debt-group="${kind}" data-c="${esc(c)}" aria-pressed="${String(c === state.company)}">${c ? esc(c) : "Все"}</button>`).join("")}</div></div></div>`
      : "";
    const undated = kind === "current" ? res.inGroup.filter((x) => !x.paymentDate && (!state.company || x.company === state.company)) : [];
    const undatedSum = undated.reduce((s, x) => s + x.amount, 0);
    const baseMeta = kind === "overdue"
      ? `Срок оплаты прошёл до ${esc(ddmmyyyy(today))}`
      : `Срок оплаты от ${esc(ddmmyyyy(today))}`;
    const undatedMeta = undated.length ? ` · без даты оплаты: ${undated.length} на ${money(undatedSum)}` : "";
    const filterMeta = state.company ? ` · по фильтру: ${plural(res.total, ["долг", "долга", "долгов"])} на ${money(res.sum)}` : "";
    const bodyHtml = res.html
      ? `${res.html}${debtTotalRow(D, res.total, res.sum)}`
      : `<div class="fin-debt-empty">По выбранной компании долгов нет.</div>`;
    let s = `${companyGroup}<div class="fin-debt-meta">${baseMeta}${undatedMeta}${filterMeta}</div>`;
    s += debtTable(D, `${debtHead(D)}${bodyHtml}`);
    if (res.total > 12) {
      s += `<button type="button" class="btn fin-showall" data-debt-all="${kind}">${state.all ? "Свернуть" : `Показать все ${res.total} на ${money(res.sum)}`}</button>`;
    }
    return s;
  }
  const debtProblemHtml = () => debtTable(R.problemDebts, `${debtHead(R.problemDebts)}${debtRows(R.problemDebts, 0).html}`);

  function debtFocus() {
    const byPay = I.debt.byPayment;
    const summary = ({ count, total }) => `${plural(count, ["долг", "долга", "долгов"])} · ${money(total)}`;
    if (byPay) {
      const { overdue, current } = byPay;
      const rows = overdue.top5.map((x) => `<li><span><strong>${esc(x.name)}</strong><span class="fin-focus-meta">${esc(x.company)} · оплата ${ddmmyyyy(x.paymentDate)}</span></span>
        <span class="fin-focus-value">${money(x.amount)}<span class="fin-focus-meta bad">−${plural(x.overdueDays, ["день", "дня", "дней"])}</span></span></li>`).join("");
      return `<div class="fin-debt-focus">
        <h3>Дебиторы по сроку оплаты</h3>
        <p class="lead fin-focus-meta">На ${ddmmyyyy(today)}${debtExtras(R.debtors).includes("toPay") ? " · «До оплаты» — дней до даты оплаты, с минусом и красным — просрочено" : ""}</p>
        <div class="fin-age-summary"><span>Просроченная <b class="${overdue.count ? "bad" : ""}">${summary(overdue)}</b></span><span>Непросроченная <b>${summary(current)}</b></span></div>
        ${rows ? `<ol class="fin-focus-list" aria-label="Топ-5 просроченных должников">${rows}</ol>
          <div class="fin-actions"><button type="button" class="btn" data-debt-open="overdue">Открыть просроченные (${overdue.count})</button>${copyButton("debt", "Скопировать для чата")}</div>`
          : `<p class="fin-note">Просроченных долгов на ${ddmmyyyy(today)} нет.</p>`}
        </div>`;
    }
    const { over30, over60, top5 } = I.debt;
    const age = over60.count ? 60 : 30;
    const rows = top5.map((x) => `<li><span><strong>${esc(x.name)}</strong><span class="fin-focus-meta">${esc(x.company)} · ${ddmmyyyy(x.saleDate)}</span></span>
      <span class="fin-focus-value">${money(x.amount)}<span class="fin-focus-meta ${ageCls(x.days)}">${x.days} дн.</span></span></li>`).join("");
    return `<div class="fin-debt-focus">
      <h3>Долги с даты реализации</h3>
      <p class="lead fin-focus-meta">Возраст на ${ddmmyyyy(today)}${debtExtras(R.debtors).includes("toPay") ? " · «До оплаты» — дней до даты оплаты, с минусом и красным — просрочено" : ""}</p>
      <div class="fin-age-summary"><span>Старше 30 дней <b>${summary(over30)}</b></span><span>Старше 60 дней <b class="${over60.count ? "bad" : ""}">${summary(over60)}</b></span></div>
      ${rows ? `<ol class="fin-focus-list" aria-label="Топ-5 должников старше 30 дней">${rows}</ol>
        <div class="fin-actions"><button type="button" class="btn" data-debt-focus="${age}">Показать всех старше ${age} дн.</button>${copyButton("debt", "Скопировать для чата")}</div>` : ""}
      </div>`;
  }

  // Как в «Платежах»: шапка с итогом, списки свёрнуты. Перерисовывается только содержимое,
  // поэтому раскрытый блок не закрывается от фильтра или сортировки.
  function debtorsBlock() {
    const D = R.debtors;
    const byPay = I.debt.byPayment;
    const byCompany = D.companies.map((c, i) => `${esc(c)} ${money(D.totals[i])}`).join(" · ");
    const companyList = (xs) => xs.map((x) => `${esc(x.company)} ${money(x.total)}`).join(" · ");
    const bal1210 = (R.balances || []).find((x) => x.code === "1210");
    const balanceNote = bal1210
      ? (Math.abs(bal1210.total - D.total) >= 0.5
          ? `<p class="fin-note fin-base-note" id="debtBalanceNote">Базы дебиторки: список должников — <b>${money(D.total)}</b> (${full(D.total)}); в балансе (счёт 1210) — <b>${money(bal1210.total)}</b> (${full(bal1210.total)}). Расхождение <b>${full(Math.abs(bal1210.total - D.total))}</b> — разные базы, требуется сверка (суммы не изменялись).</p>`
          : `<p class="fin-note fin-base-note" id="debtBalanceNote">База дебиторки: список должников и баланс (счёт 1210) совпадают — <b>${money(D.total)}</b> (${full(D.total)}).</p>`)
      : "";
    let s = `${head("Дебиторы", `${plural(D.rows.length, ["долг", "долга", "долгов"])} · ${money(D.total)}`)}
      ${debtFocus()}
      ${byCompany ? `<p class="fin-note">${byCompany}.</p>` : ""}
      ${balanceNote}`;
    if (byPay) {
      const { overdue, current } = byPay;
      const overMeta = overdue.count
        ? `<span class="bad">${plural(overdue.count, ["долг", "долга", "долгов"])} · ${money(overdue.total)}</span>${overdue.byCompany.length > 1 ? ` · ${companyList(overdue.byCompany)}` : ""}`
        : `нет · 0${NB}₸`;
      const curMeta = current.count
        ? `${plural(current.count, ["долг", "долга", "долгов"])} · ${money(current.total)}${current.byCompany.length > 1 ? ` · ${companyList(current.byCompany)}` : ""}`
        : `нет · 0${NB}₸`;
      s += `<details class="fin-more" id="debtOverdueBox"><summary>Просроченная задолженность <span class="dim">${overMeta}</span></summary>
          <div id="debtOverdue">${debtGroupHtml("overdue")}</div></details>
        <details class="fin-more" id="debtCurrentBox"><summary>Непросроченная задолженность <span class="dim">${curMeta}</span></summary>
          <div id="debtCurrent">${debtGroupHtml("current")}</div></details>`;
    } else {
      s += `<details class="fin-more" id="debtMainBox"><summary>Список дебиторов <span class="dim">${plural(D.rows.length, ["долг", "долга", "долгов"])} · ${money(D.total)}</span></summary>
        <div id="debtMain">${debtMainHtml()}</div></details>`;
    }
    if (R.problemDebts && R.problemDebts.rows.length) {
      const pd = R.problemDebts.rows;
      s += `<details class="fin-more" id="debtProblemBox"><summary>Проблемные долги <span class="dim">${plural(pd.length, ["долг", "долга", "долгов"])} · ${money(pd.reduce((a, x) => a + x.amount, 0))} · суды, исполнительные листы, списания</span></summary>
        <div id="debtProblem">${debtProblemHtml()}</div></details>`;
    }
    return s;
  }

  /* ---------- 06: деньги по банкам ---------- */
  function cashBlock() {
    const C = R.cash;
    const used = C.banks.map((_, i) => i).filter((i) => has(C.byBank[i]) || C.rows.some((r) => has(r.byBank[i])));
    const tpl = `grid-template-columns: minmax(120px, 1.3fr) repeat(${used.length + 2}, minmax(0, 1fr));`;
    const cell = (n) => `<span class="num">${has(n) ? esc(amt(n)) : "—"}</span>`;
    let s = `<section class="block" id="f-cash">${head("Деньги по банкам", `всего ${money(C.total)} · ТМЦ ${money(C.inventory)}`)}
      <div class="fin-scroll"><div class="rows fin-cash"><div class="r head" style="${tpl}"><span class="label">Компания</span>${used.map((i) => `<span class="label n">${esc(C.banks[i])}</span>`).join("")}<span class="label n">Всего</span><span class="label n">ТМЦ</span></div>`;
    for (const r of C.rows) {
      s += `<div class="r body" style="${tpl}"><span class="nm">${esc(r.company)}</span>${used.map((i) => cell(r.byBank[i])).join("")}${cell(r.total)}${cell(r.inventory)}</div>`;
    }
    s += `<div class="r body total" style="${tpl}"><span class="nm">Итого</span>${used.map((i) => cell(C.byBank[i])).join("")}${cell(C.total)}${cell(C.inventory)}</div></div></div>`;
    if (R.cashFlow) {
      const cf = R.cashFlow;
      s += `<p class="fin-note">Остаток ${cf.prevDate ? `на ${ddmm(cf.prevDate)}` : "вчера"}: ${full(cf.prev)} → сейчас ${full(cf.today)}.${cf.withoutIncoming != null ? ` Без поступлений было бы ${full(cf.withoutIncoming)}.` : ""}${cf.spent != null ? ` Потрачено ${full(cf.spent)} — это движение денег за день по выписке, не платежи из календаря.` : ""}</p>`;
    }
    return s + `</section>`;
  }

  /* ---------- 04: склад по материальным ведомостям 1С ---------- */
  // Листы «Мат вед …» из того же файла: компания — кнопкой, склады — свёрнутыми списками,
  // поиск по названию товара раскрывает склады, где он есть.
  const nfq = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 3 });
  let stockPick = "";
  let stockQuery = "";
  let stockMode = "all";
  const stockList = () => [...(R.stock || [])].sort((a, b) => b.total.end - a.total.end);
  const qty = (n, unit) => (n ? `${nfq.format(n)}${unit ? NB + esc(unit) : ""}` : "—");
  const searchKey = (s) => String(s || "").toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ").trim();
  const stockGone = (item) => !item.endQty && !item.endSum;
  // Спрос открытых лотов Радара и планов по строке склада: ключ позиции и спрос считает сервер (stock/availability.ts).
  const demandByKey = new Map((Array.isArray(P.stockDemand) ? P.stockDemand : []).map((d) => [d.key, d]));
  const DEMAND_TITLE = "Открытые лоты Радара (подать сегодня и обсуждение) и открытые планы того же вида и диагонали; план, по которому есть лот, — один раз.";
  function demandText(x) {
    const d = x.stockKey ? demandByKey.get(x.stockKey) : null;
    if (!d || !(d.lots > 0)) return "";
    return `спрос: ${plural(d.lots, ["лот", "лота", "лотов"])} на ${nfq.format(d.qty)} шт${d.approxLots ? ` · из них ${nf0.format(d.approxLots)} без диагонали в названии` : ""}`;
  }
  const demandHtml = (x) => {
    const text = demandText(x);
    return text ? `<span class="fin-focus-meta fin-stock-demand" title="${esc(DEMAND_TITLE)}">${esc(text)}</span>` : "";
  };
  const stockStagnant = (moves, item) => moves === true && item.startQty > 0 && !(item.outQty > 0) && item.endSum > 0;
  const matchesStock = (words, name, stagnant, gone) =>
    (stockMode !== "stagnant" || stagnant) && (stockMode !== "present" || !gone) && words.every((word) => name.includes(word));

  function stockSums(x, moves) {
    return `на начало ${money(x.start)}${moves ? ` · приход ${money(x.in || 0)} · расход ${money(x.out || 0)}` : ""} · на конец <b>${money(x.end)}</b>`;
  }

  // Сортировка по любому столбцу: числа — сначала от большего, название — от А до Я, повторный
  // клик — наоборот. Одна на все склады и обе компании; по умолчанию — сумма на конец.
  let stockSort = { key: "endSum", dir: -1 };
  const STOCK_COLS = [
    { key: "name", label: "Товар", what: "по названию" },
    { key: "startQty", label: "На начало", what: "по остатку на начало" },
    { key: "inQty", label: "Приход", what: "по приходу", moves: true },
    { key: "outQty", label: "Расход", what: "по расходу", moves: true },
    { key: "endQty", label: "На конец", what: "по остатку на конец" },
    { key: "endSum", label: "Сумма", what: "по сумме на конец" }
  ];
  const collator = new Intl.Collator("ru", { sensitivity: "base", numeric: true });
  // у компании без прихода и расхода сортировка по ним показывается как по сумме
  const stockSortFor = (moves) => (!moves && (stockSort.key === "inQty" || stockSort.key === "outQty") ? { key: "endSum", dir: -1 } : stockSort);
  function stockCompare(sort) {
    return (a, b) => {
      const byName = collator.compare(a.name, b.name);
      if (sort.key === "name") return byName * sort.dir;
      return ((a[sort.key] || 0) - (b[sort.key] || 0)) * sort.dir || b.endSum - a.endSum || byName;
    };
  }
  function stockSortBtn(c, sort) {
    const on = sort.key === c.key;
    const ariaSort = on ? (sort.dir > 0 ? "ascending" : "descending") : "none";
    const arrow = on ? (sort.dir > 0 ? "↑" : "↓") : "↕";
    const nextDir = on ? -sort.dir : c.key === "name" ? 1 : -1;
    const next = c.key === "name" ? (nextDir > 0 ? "от А до Я" : "от Я до А") : nextDir < 0 ? "от большего к меньшему" : "от меньшего к большему";
    return `<span class="label${c.key === "name" ? "" : " n"}" role="columnheader" aria-sort="${ariaSort}"><button type="button" class="fin-sort" data-stock-sort="${c.key}" title="Сортировать ${c.what}: ${next}">${c.label} <span class="ar" aria-hidden="true">${arrow}</span></button></span>`;
  }
  const stockWarehouses = (S) => [...S.warehouses].sort((a, b) => b.sums.end - a.sums.end || b.sums.start - a.sums.start);
  function stockTableHtml(w, moves) {
    const sort = stockSortFor(moves);
    const headRow = `<div class="r head fin-sortable">${STOCK_COLS.filter((c) => moves || !c.moves).map((c) => stockSortBtn(c, sort)).join("")}</div>`;
    const rows = [...w.items].sort(stockCompare(sort)).map((x) => {
      const gone = stockGone(x);
      const stagnant = stockStagnant(moves, x);
      const q0 = (n) => `${nfq.format(n || 0)}${x.unit ? NB + esc(x.unit) : ""}`;
      const mob = `остаток ${nfq.format(x.startQty || 0)} → ${q0(x.endQty)}${x.inQty ? ` · приход ${nfq.format(x.inQty)}` : ""}${x.outQty ? ` · расход ${nfq.format(x.outQty)}` : ""}${stagnant ? " · без расхода" : ""}`;
      return `<div class="r body${gone ? " is-gone" : ""}${stagnant ? " is-stagnant" : ""}" data-n="${esc(searchKey(x.name))}"><span class="nm" title="${esc(x.name)}">${esc(short(x.name, 110))}<span class="fin-stock-m">${mob}</span></span>
          <span class="num dim">${qty(x.startQty, x.unit)}</span>${moves ? `<span class="num dim">${qty(x.inQty)}</span><span class="num dim">${qty(x.outQty)}</span>` : ""}<span class="num">${qty(x.endQty, x.unit)}</span><span class="num">${has(x.endSum) ? esc(amt(x.endSum)) : "—"}</span></div>`;
    }).join("");
    return headRow + rows;
  }

  function stockBodyHtml() {
    const S = stockList().find((x) => x.company === stockPick);
    if (!S) return "";
    const moves = S.hasMoves;
    let s = `<p class="fin-note">${esc(S.company)}: ${stockSums(S.total, moves)}.${moves ? "" : " Прихода и расхода в выгрузке этой компании нет."}</p>`;
    s += stockWarehouses(S).map((w, i) => `<details class="fin-more fin-wh" data-wh="${i}"><summary>${esc(w.name)} <span class="dim">${plural(w.items.length, ["позиция", "позиции", "позиций"])} · ${money(w.sums.end)}</span></summary>
        <p class="fin-note">${stockSums(w.sums, moves)}</p><div class="rows fin-stock${moves ? " moves" : ""}">${stockTableHtml(w, moves)}</div></details>`).join("");
    return s;
  }

  // Сортировка перерисовывает только таблицы внутри складов: раскрытые склады остаются раскрытыми,
  // поиск и фильтр режима применяются заново.
  function resortStock() {
    const S = stockList().find((x) => x.company === stockPick);
    if (!S) return;
    const whs = stockWarehouses(S);
    for (const box of document.querySelectorAll("#stockBody details.fin-wh")) {
      const w = whs[Number(box.dataset.wh)];
      const table = box.querySelector(".fin-stock");
      if (w && table) table.innerHTML = stockTableHtml(w, S.hasMoves);
    }
    applyStockSearch();
  }

  function stockFocus() {
    const { count, total, top5 } = I.stock;
    if (!count) return "";
    return `<div class="fin-stock-stagnant" id="stockFocus">
      <h3>Без расхода за период · ${money(total)}</h3>
      <div class="fin-focus-meta">${plural(count, ["позиция", "позиции", "позиций"])}</div>
      <ol class="fin-focus-list" aria-label="Топ-5 позиций без расхода">${top5.map((x) => `<li>
        <span><strong>${esc(x.name)}</strong><span class="fin-focus-meta">${esc(x.company)} · ${esc(x.warehouse)} · ${qty(x.endQty, x.unit)}</span>${demandHtml(x)}</span>
        <span class="fin-focus-value">${money(x.endSum)}</span></li>`).join("")}</ol>
      <div class="fin-actions">${copyButton("stock", "Скопировать для ОП")}</div>
    </div>`;
  }

  function stockReconcileHtml() {
    const excl = I.stock.excludedWarehouses || [];
    const exclList = excl.map((w) => `«${esc(w.name)}» ${full(w.amount)}`).join(", ");
    if (I.stock.explainedByExcluded) {
      return `<p class="fin-note" id="stockReconcileNote">Сверка баз склада: материальная ведомость 1С — ${full(I.stock.statementTotal)}; за вычетом складов брака/списания (${exclList}; всего ${full(I.stock.excludedTotal)}) совпадает с ТМЦ в листе «Ежед.» (${full(R.cash.inventory)}).</p>`;
    }
    if (!I.stock.mismatch) return "";
    if (I.stock.excludedTotal > 0) {
      return `<p class="note-warn">Сверка баз склада: ТМЦ в листе «Ежед.» — ${full(R.cash.inventory)}; материальная ведомость 1С — ${full(I.stock.statementTotal)}, разница ${full(Math.abs(I.stock.diff))}. Из них ${full(I.stock.excludedTotal)} — склады брака/списания (${exclList}); остаток ${full(Math.abs(I.stock.residualDiff))} — требуется сверка.</p>`;
    }
    return `<p class="note-warn">Сверка баз склада: ТМЦ в листе «Ежед.» — ${full(R.cash.inventory)}; материальная ведомость 1С — ${full(I.stock.statementTotal)}. Это разные базы (ТМЦ ежедневного отчёта vs остатки складов 1С), разница ${full(Math.abs(I.stock.diff))} — требуется сверка.</p>`;
  }

  function stockBlock() {
    const list = stockList();
    if (!list.length) return "";
    if (!list.some((x) => x.company === stockPick)) stockPick = list[0].company;
    const period = list[0].period ? ` за ${esc(list[0].period.toLowerCase())}` : "";
    const chips = list.length > 1
      ? `<div class="chips" id="stockChips" role="group" aria-label="Компания">${list.map((x) => `<button type="button" data-c="${esc(x.company)}" aria-pressed="${String(x.company === stockPick)}">${esc(x.company)}</button>`).join("")}</div>`
      : "";
    return `<section class="block" id="f-stock">${head("Склад", `материальная ведомость 1С${period}`)}
      <p class="lead">Остаток на конец периода: ${list.map((x) => `${esc(x.company)} <b>${money(x.total.end)}</b>`).join(" · ")}. Склады свёрнуты, поиск раскрывает те, где есть товар.</p>
      ${stockFocus()}
      ${stockReconcileHtml()}
      ${chips}<div class="chips" id="stockModeChips" role="group" aria-label="Позиции склада">
        <button type="button" data-mode="all" aria-pressed="true">Все</button>
        <button type="button" data-mode="stagnant" aria-pressed="false">Без расхода</button>
        <button type="button" data-mode="present" aria-pressed="false">Скрыть выбывшие</button>
      </div>
      <div class="fin-stock-search"><input type="search" id="stockQ" class="plan-search-input" placeholder="Найти товар: ноутбук, монитор, RTX…" aria-label="Найти товар на складе" value="${esc(stockQuery)}" autocomplete="off"><span id="stockFound" class="dim" aria-live="polite"></span></div>
      <div id="stockBody">${stockBodyHtml()}</div></section>`;
  }

  // Поиск без перерисовки: прячем строки и склады, раскрываем склады с найденным,
  // а при пустом запросе закрываем то, что раскрыл поиск (раскрытое руками не трогаем).
  function applyStockSearch() {
    const body = document.getElementById("stockBody");
    const found = document.getElementById("stockFound");
    if (!body) return;
    const words = searchKey(stockQuery).split(" ").filter(Boolean);
    const filtered = words.length > 0 || stockMode !== "all";
    let hits = 0;
    for (const box of body.querySelectorAll("details.fin-wh")) {
      let boxHits = 0;
      for (const row of box.querySelectorAll(".r.body")) {
        const ok = matchesStock(words, row.dataset.n, row.classList.contains("is-stagnant"), row.classList.contains("is-gone"));
        row.hidden = !ok;
        if (ok) boxHits++;
      }
      box.hidden = filtered && !boxHits;
      if (filtered && boxHits && !box.open) { box.open = true; box.dataset.auto = "1"; }
      if (!filtered && box.dataset.auto) { box.open = false; delete box.dataset.auto; }
      hits += boxHits;
    }
    if (found) found.textContent = filtered ? (hits ? `найдено: ${plural(hits, ["позиция", "позиции", "позиций"])}` : "ничего не найдено") : "";
    // на кнопках компаний — сколько найдено у каждой, чтобы не переключать вслепую
    for (const b of document.querySelectorAll("#stockChips button")) {
      const S = stockList().find((x) => x.company === b.dataset.c);
      if (!S) continue;
      const n = filtered ? S.warehouses.reduce((a, w) => a + w.items.filter((x) =>
        matchesStock(words, searchKey(x.name), stockStagnant(S.hasMoves, x), stockGone(x))).length, 0) : null;
      b.textContent = n === null ? S.company : `${S.company} · ${n}`;
    }
  }

  /* ---------- 07: поступления ---------- */
  function incomingBlock() {
    let s = `<section class="block" id="f-incoming">${head("Поступления за день", money(R.incomingTotal))}`;
    if (!R.incoming.length) return s + `<p class="lead">Поступлений в отчёте нет.</p></section>`;
    s += `<div class="rows fin-in"><div class="r head"><span class="label">От кого</span><span class="label">Кому</span><span class="label n">Сумма</span></div>
      ${[...R.incoming].sort((a, b) => b.amount - a.amount).map((x) => `<div class="r body"><span class="nm" title="${esc(x.payer)}">${esc(short(x.payer, 90))}</span><span class="dim">${esc(x.company)}</span><span class="num">${esc(full(x.amount))}</span></div>`).join("")}</div>`;
    return s + `</section>`;
  }

  /* ---------- 08: счета и курсы ---------- */
  function balanceBlock() {
    const lines = R.balances.filter((x) => x.total);
    if (!lines.length && !R.rates.length) return "";
    const balDate = (R.pnl && R.pnl.current && R.pnl.current.date) || R.dataDate;
    let s = `<section class="block" id="f-balance">${head("Счета на конец дня", `данные на ${ddmm(balDate)}`)}`;
    if (lines.length) {
      s += `<div class="rows fin-bal"><div class="r head"><span class="label">Счёт</span><span class="label">По компаниям</span><span class="label n">Всего</span></div>
        ${lines.map((x) => `<div class="r body"><span class="nm">${esc(x.label)} <span class="dim">${esc(x.code)}</span></span><span class="dim">${R.companies.map((c, i) => (x.values[i] ? `${esc(c)} ${esc(amt(x.values[i]))}` : "")).filter(Boolean).join(" · ")}</span><span class="num">${esc(amt(x.total))}</span></div>`).join("")}</div>`;
    }
    if (R.rates.length) {
      s += `<p class="fin-note">${R.rates.map((x) => `${esc(x.label)}: ${nf2.format(x.value)}`).join(" · ")}</p>`;
    }
    return s + `</section>`;
  }

  /* ---------- отчёт о реализации (Клиент-ТМЦ и ТМЦ-Клиент, с поддержкой нескольких компаний) ---------- */
  const REAL = F.realization || null;
  const realCompanies = () => {
    if (!REAL) return [];
    if (Array.isArray(REAL.companies) && REAL.companies.length) return REAL.companies;
    if (REAL.clientTmc || REAL.tmcClient) {
      const first = REAL.clientTmc || REAL.tmcClient;
      return [{ id: "main", company: first.organization || first.sheetName || "Компания", clientTmc: REAL.clientTmc, tmcClient: REAL.tmcClient }];
    }
    return [];
  };
  let realCompanyId = realCompanies()[0]?.id || "";
  let realMode = REAL && REAL.clientTmc ? "client-tmc" : "tmc-client";
  // Месяц из файла за несколько месяцев («2026-02») или "all" — весь период файла.
  let realPeriod = "all";
  const REAL_MONTHS_S = ["Янв", "Фев", "Мар", "Апр", "Май", "Июн", "Июл", "Авг", "Сен", "Окт", "Ноя", "Дек"];
  let realQuery = "";
  let realSort = { key: "sumNoTax", dir: -1 };
  const realOpen = new Set();
  let realShowAll = false;
  const REAL_LIMIT = 30;
  const realNorm = (s) => String(s || "").toLowerCase().replace(/ё/g, "е").trim();
  const realMargin = (m) => (m && m.profit != null && Math.abs(m.sumNoTax) >= 0.5 ? m.profit / m.sumNoTax : null);
  const realPct = (v) => (v == null ? "—" : `${sign(v)}${nf1.format(Math.abs(v) * 100)}%`);
  const realMetricVal = (node, key) => {
    const m = node.metrics;
    if (key === "name") return node.name;
    if (key === "margin") return realMargin(m);
    if (key === "profit") return m.profit ?? null;
    if (key === "cost") return m.cost ?? null;
    return m[key] ?? 0;
  };
  function realCompare(a, b) {
    if (realSort.key === "name") return realSort.dir * debtCollator.compare(a.name, b.name);
    const va = realMetricVal(a, realSort.key);
    const vb = realMetricVal(b, realSort.key);
    if (va == null && vb == null) return 0;
    if (va == null) return 1;
    if (vb == null) return -1;
    if (va !== vb) return realSort.dir * (va - vb);
    return b.metrics.sumNoTax - a.metrics.sumNoTax;
  }
  function activeRealCompany() {
    const list = realCompanies();
    if (!list.length) return null;
    return list.find((c) => c.id === realCompanyId) || list[0];
  }
  function realPeriodsOf(co) {
    const r = co && (co.clientTmc || co.tmcClient);
    return (r && r.periods) || [];
  }
  /** Отчёт выбранного месяца, если файл за несколько месяцев и месяц выбран; иначе отчёт за весь период. */
  function realReportFor(rep) {
    if (!rep || realPeriod === "all" || !rep.periods) return rep;
    return rep.periods.find((p) => p.month === realPeriod) || rep;
  }
  function activeRealReport() {
    const co = activeRealCompany();
    if (!co) return null;
    return realReportFor(realMode === "tmc-client" ? (co.tmcClient || co.clientTmc) : (co.clientTmc || co.tmcClient));
  }
  /** «Январь 2026» + «Ноябрь 2026» -> «Январь–Ноябрь 2026». */
  function realSpanLabel(first, last) {
    if (!first || first === last) return first || "";
    const [m1, y1] = first.split(" ");
    const [m2, y2] = last.split(" ");
    return y1 && y1 === y2 ? `${m1}–${m2} ${y1}` : `${first} – ${last}`;
  }
  /** Подпись периода для сводки по компаниям: выбранный месяц или общий охват всех компаний. */
  function realSummaryPeriod(list) {
    const all = list.flatMap(realPeriodsOf).filter((p) => p.month).sort((a, b) => a.month.localeCompare(b.month));
    if (!all.length) return "";
    if (realPeriod !== "all") return (all.find((p) => p.month === realPeriod) || {}).periodLabel || "";
    return realSpanLabel(all[0].periodLabel, all[all.length - 1].periodLabel);
  }
  function filterRealTree(nodes, words) {
    if (!words.length) return nodes.map((n, i) => ({ node: n, id: String(i), autoOpen: false, children: n.children?.map((c1, j) => ({ node: c1, id: `${i}:${j}`, autoOpen: false, children: c1.children?.map((c2, k) => ({ node: c2, id: `${i}:${j}:${k}` })) })) }));
    const match = (s) => { const h = realNorm(s); return words.every((w) => h.includes(w)); };
    const out = [];
    for (let i = 0; i < nodes.length; i++) {
      const n0 = nodes[i];
      const m0 = match(n0.name);
      const kids1 = [];
      for (let j = 0; j < (n0.children || []).length; j++) {
        const n1 = n0.children[j];
        const m1 = m0 || match(n1.name);
        const kids2 = [];
        for (let k = 0; k < (n1.children || []).length; k++) {
          const n2 = n1.children[k];
          if (m1 || match(n2.name)) kids2.push({ node: n2, id: `${i}:${j}:${k}` });
        }
        if (m1 || kids2.length) kids1.push({ node: n1, id: `${i}:${j}`, autoOpen: kids2.length > 0, children: kids2 });
      }
      if (m0 || kids1.length) out.push({ node: n0, id: String(i), autoOpen: kids1.length > 0, children: kids1 });
    }
    return out;
  }
  function realRowCells(m, hasProfit, levelLabel) {
    const numCell = (v, isQty = false, cls = "") => {
      if (v == null || Math.abs(v) < (isQty ? 0.005 : 0.5)) return `<td class="num zero">—</td>`;
      const c = [cls, v < 0 ? "bad" : ""].filter(Boolean).join(" ");
      const txt = isQty ? nf0.format(Math.round(v)) : amt(v);
      const tip = isQty ? `${nf0.format(v)}` : full(v);
      return `<td class="num ${c}" title="${esc(tip)}">${esc(txt)}</td>`;
    };
    const mg = realMargin(m);
    const mgCls = mg != null && mg < 0 ? "bad" : "";
    return `${numCell(m.qtyNet, true)}${numCell(m.sumNoTax)}${hasProfit ? `${numCell(m.cost)}${numCell(m.profit)}<td class="num ${mgCls}">${esc(realPct(mg))}</td>` : ""}`;
  }
  function realBodyHtml() {
    const rep = activeRealReport();
    if (!rep) return "";
    const words = realNorm(realQuery).split(/\s+/).filter(Boolean);
    const tree = filterRealTree(rep.nodes, words);
    tree.sort((a, b) => realCompare(a.node, b.node));
    const showAll = realShowAll || words.length > 0 || tree.length <= REAL_LIMIT + 10;
    const shown = showAll ? tree : tree.slice(0, REAL_LIMIT);
    const hiddenCount = tree.length - shown.length;

    const sortHead = (key, label, right = true) => {
      const active = realSort.key === key;
      const aria = active ? (realSort.dir > 0 ? "ascending" : "descending") : "none";
      const ar = active ? (realSort.dir > 0 ? "↑" : "↓") : "↕";
      return `<th class="${right ? "n" : ""}" aria-sort="${aria}"><button type="button" class="fin-sort" data-real-sort="${key}">${label} <span class="ar" aria-hidden="true">${ar}</span></button></th>`;
    };

    let rowsHtml = "";
    for (const e0 of shown) {
      const n0 = e0.node;
      const kids1 = e0.children || [];
      const hasK1 = kids1.length > 0;
      const k0 = `l0:${rep.kind}:${e0.id}`;
      const open0 = hasK1 && (e0.autoOpen || realOpen.has(k0));
      const label0 = hasK1
        ? `<button type="button" class="fin-tree-btn" data-real-toggle="${esc(k0)}" aria-expanded="${open0 ? "true" : "false"}"><span class="fin-tree-chev" aria-hidden="true">▸</span><span>${esc(n0.name)}<span class="fin-tree-pill">${kids1.length}</span></span></button>`
        : `<span>${esc(n0.name)}</span>`;
      rowsHtml += `<tr class="fin-real-l0${hasK1 ? " is-branch" : ""}"${hasK1 ? ` data-real-row="${esc(k0)}"` : ""}><td>${label0}</td>${realRowCells(n0.metrics, rep.hasProfit, rep.levels[0])}</tr>`;

      if (open0) {
        const sorted1 = [...kids1].sort((a, b) => realCompare(a.node, b.node));
        for (const e1 of sorted1) {
          const n1 = e1.node;
          const kids2 = e1.children || [];
          const hasK2 = kids2.length > 0;
          const k1 = `l1:${rep.kind}:${e1.id}`;
          const open1 = hasK2 && (e1.autoOpen || realOpen.has(k1));
          const label1 = hasK2
            ? `<button type="button" class="fin-tree-btn" data-real-toggle="${esc(k1)}" aria-expanded="${open1 ? "true" : "false"}"><span class="fin-tree-chev" aria-hidden="true">▸</span><span>${esc(n1.name)}<span class="fin-tree-pill">${kids2.length}</span></span></button>`
            : `<span>${esc(n1.name)}</span>`;
          rowsHtml += `<tr class="fin-real-l1${hasK2 ? " is-branch" : ""}"${hasK2 ? ` data-real-row="${esc(k1)}"` : ""}><td>${label1}</td>${realRowCells(n1.metrics, rep.hasProfit, rep.levels[1])}</tr>`;

          if (open1) {
            const sorted2 = [...kids2].sort((a, b) => realCompare(a.node, b.node));
            for (const e2 of sorted2) {
              rowsHtml += `<tr class="fin-real-l2"><td>${esc(e2.node.name)}</td>${realRowCells(e2.node.metrics, rep.hasProfit, rep.levels[2])}</tr>`;
            }
          }
        }
      }
    }

    if (!rowsHtml) {
      rowsHtml = `<tr><td colspan="${rep.hasProfit ? 6 : 3}" class="fin-debt-empty">Ничего не найдено по запросу.</td></tr>`;
    } else {
      rowsHtml += `<tr class="fin-real-total"><td>${rep.excludesVgo ? "Итого без ВГО" : "Итого"}</td>${realRowCells(rep.totals, rep.hasProfit, "Итого")}</tr>`;
    }

    const fileInfo = REAL.files && REAL.files[rep.kind];
    const sourceHint = rep.derived
      ? `Разрез построен автоматически из второго файла отчёта о реализации.`
      : fileInfo
        ? `Файл: «${fileInfo.name}»${fileInfo.uploadedAt ? ` · загружен ${almaty(fileInfo.uploadedAt)}` : ""}.`
        : "";

    const hasL2 = rep.nodes.some((n0) => n0.children && n0.children.some((n1) => n1.children && n1.children.length));
    const levelTitle = hasL2
      ? `${esc(rep.levels[0])} → ${esc(rep.levels[1])} → ${esc(rep.levels[2])}`
      : (rep.kind === "tmc-client" ? `${esc(rep.levels[0])} → ${esc(rep.levels[2])}` : `${esc(rep.levels[0])} → ${esc(rep.levels[1])}`);

    return `<div class="fin-scroll"><table class="fin-real-table">
      <thead><tr>
        ${sortHead("name", levelTitle, false)}
        ${sortHead("qtyNet", "Кол-во")}
        ${sortHead("sumNoTax", "Выручка без НДС")}
        ${rep.hasProfit ? `${sortHead("cost", "Себестоимость без НДС")}${sortHead("profit", "Прибыль без НДС")}${sortHead("margin", "Маржа")}` : ""}
      </tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table></div>
    ${hiddenCount > 0 ? `<button type="button" class="btn fin-showall" id="realShowAll">Показать все ${tree.length} (ещё ${hiddenCount})</button>` : (realShowAll && tree.length > REAL_LIMIT + 10 ? `<button type="button" class="btn fin-showall" id="realShowAll">Свернуть до топ-${REAL_LIMIT}</button>` : "")}
    ${sourceHint ? `<p class="fin-note">${esc(sourceHint)}</p>` : ""}`;
  }
  function realInnerHtml() {
    const co = activeRealCompany();
    const rep = activeRealReport();
    if (!co || !rep) return "";
    const list = realCompanies();
    const t = rep.totals;
    const mg = realMargin(t);
    const bigNum = (n) => {
      const f = amt(n);
      const u = (f.match(/(млн|млрд|тыс)$/) || [""])[0];
      return `${u ? f.slice(0, -u.length - 1) : f}<small> ${u}${NB}₸</small>`;
    };
    const anyNoVgo = list.some((c) => (c.clientTmc || c.tmcClient)?.excludesVgo);
    const summaryPeriod = realSummaryPeriod(list);
    const companySummary = list.length > 1
      ? `<p class="lead">Выручка без НДС${anyNoVgo ? " (без ВГО)" : ""}${summaryPeriod ? ` за ${esc(summaryPeriod)}` : ""} по ${list.length} компаниям: ${list.map((c) => {
          const base = c.clientTmc || c.tmcClient;
          const r = realPeriod === "all" || !base?.periods ? base : base.periods.find((p) => p.month === realPeriod);
          return `${esc(c.company)} <b>${money(r ? r.totals.sumNoTax : 0)}</b>`;
        }).join(" · ")}.</p>`
      : "";
    const periods = realPeriodsOf(co).filter((p) => p.month);
    const manyYears = new Set(periods.map((p) => p.month.slice(0, 4))).size > 1;
    const periodChips = periods.length > 1
      ? `<div class="chips" id="realPeriodChips" role="group" aria-label="Месяц отчёта о реализации">${[{ month: "all", label: "Весь период", title: (co.clientTmc || co.tmcClient).periodLabel || "" }, ...periods.map((p) => ({
          month: p.month,
          label: `${REAL_MONTHS_S[Number(p.month.slice(5, 7)) - 1]}${manyYears ? ` ${p.month.slice(2, 4)}` : ""}`,
          title: p.periodLabel || ""
        }))].map((x) => `<button type="button" data-real-period="${esc(x.month)}" title="${esc(x.title)}" aria-pressed="${x.month === realPeriod ? "true" : "false"}">${esc(x.label)}</button>`).join("")}</div>`
      : "";
    const companyChips = list.length > 1
      ? `<div class="chips" id="realCompanyChips" role="group" aria-label="Компания отчёта о реализации">${list.map((c) =>
          `<button type="button" data-real-company="${esc(c.id)}" aria-pressed="${c.id === co.id ? "true" : "false"}">${esc(c.company)}</button>`
        ).join("")}</div>`
      : "";
    const revSub = [
      `${nf0.format(Math.round(t.qtyNet))} шт`,
      t.qtyReturn ? `возврат ${nf0.format(Math.round(t.qtyReturn))} шт` : "",
      rep.excludesVgo ? "без ВГО" : ""
    ].filter(Boolean).join(" · ");
    const costShare = Math.abs(t.sumNoTax) >= 0.5 ? `${nf1.format(Math.abs((t.cost || 0) / t.sumNoTax) * 100)}% от выручки` : "";

    return `${companySummary}
      ${REAL.notice ? `<div class="note-warn">${esc(REAL.notice)}</div>` : ""}
      ${rep.warnings && rep.warnings.length ? `<div class="note-warn">Сверка отчёта о реализации: ${rep.warnings.map(esc).join("; ")}.</div>` : ""}
      ${companyChips}
      ${periodChips}
      <div class="fin-real-kpis${rep.hasProfit ? "" : " no-profit"}">
        <div class="fin-tile"><span class="label">Выручка без НДС</span><div class="v">${bigNum(t.sumNoTax)}</div><div class="sub">${esc(revSub)}</div></div>
        ${rep.hasProfit ? `
          <div class="fin-tile"><span class="label">Себестоимость (без НДС)</span><div class="v">${bigNum(t.cost || 0)}</div>${costShare ? `<div class="sub">${esc(costShare)}</div>` : ""}</div>
          <div class="fin-tile${(t.profit || 0) < 0 ? " is-bad" : ""}"><span class="label">Прибыль (без НДС)</span><div class="v">${bigNum(t.profit || 0)}</div><div class="sub">маржа ${esc(realPct(mg))}</div></div>
        ` : ""}
      </div>
      <div class="fin-real-bar">
        <div class="chips" id="realModeChips" role="group" aria-label="Разрез отчёта о реализации">
          ${co.clientTmc ? `<button type="button" data-real-mode="client-tmc" aria-pressed="${realMode === "client-tmc" ? "true" : "false"}">Клиент → ТМЦ</button>` : ""}
          ${co.tmcClient ? `<button type="button" data-real-mode="tmc-client" aria-pressed="${realMode === "tmc-client" ? "true" : "false"}">ТМЦ → Клиент</button>` : ""}
        </div>
        <div class="fin-real-controls">
          <input type="search" id="realQ" class="fin-real-search" value="${esc(realQuery)}" placeholder="Поиск по клиенту, группе или товару…" aria-label="Поиск по отчёту о реализации">
          <button type="button" class="btn" id="realToggleAll">${realOpen.size ? "Свернуть всё" : "Раскрыть уровни"}</button>
        </div>
      </div>
      <div id="realBody">${realBodyHtml()}</div>`;
  }
  function realMetaText(co, rep) {
    return [rep.periodLabel, co.company, rep.excludesVgo ? "без ВГО и НДС" : "без НДС"].filter(Boolean).join(" · ") || "выгрузка 1С";
  }
  function realizationBlock() {
    const co = activeRealCompany();
    const rep = activeRealReport();
    if (!REAL || !co || !rep) return "";
    const meta = realMetaText(co, rep);
    return `<section class="block" id="f-realization">${head("Отчёт о реализации", `<span id="realMeta">${esc(meta)}</span>`)}<div id="realContent">${realInnerHtml()}</div></section>`;
  }
  function rerenderRealization(full = false) {
    const contour = document.getElementById("profitContour");
    if (full) {
      const content = document.getElementById("realContent");
      const metaEl = document.getElementById("realMeta");
      const co = activeRealCompany();
      const rep = activeRealReport();
      if (metaEl && co && rep) metaEl.textContent = realMetaText(co, rep);
      if (content) {
        content.innerHTML = realInnerHtml();
        if (contour) contour.innerHTML = profitContourHtml();
        return;
      }
    }
    const body = document.getElementById("realBody");
    if (body) {
      body.innerHTML = realBodyHtml();
      const btn = document.getElementById("realToggleAll");
      if (btn) btn.textContent = realOpen.size ? "Свернуть всё" : "Раскрыть уровни";
    }
    if (contour) contour.innerHTML = profitContourHtml();
  }

  function warningsBlock() {
    if (!R.warnings || !R.warnings.length) return "";
    return `<section class="block" id="f-warnings"><div class="note-warn">Сверка итогов в файле: ${R.warnings.map(esc).join("; ")}.</div></section>`;
  }

  function render() {
    if (!el) return;
    if (!R) {
      el.innerHTML = `<section class="block"><p class="lead">${esc(F.error || "Финансового отчёта пока нет.")}</p>${F.notice ? `<div class="note-warn">${esc(F.notice)}</div>` : ""}</section>${realizationBlock()}`;
      return;
    }
    blockNo = 0;
    let s = "";
    if (F.notice) s += `<div class="note-warn">${esc(F.notice)}</div>`;
    s += warningsBlock() + overview();
    s += `<section class="block" id="f-debtors">${debtorsBlock()}</section>`;
    s += payments() + stockBlock() + pnl() + realizationBlock() + cashBlock() + incomingBlock() + balanceBlock();
    el.innerHTML = s;
    if (stockQuery) applyStockSearch();
  }

  function rerenderDebtors() {
    const main = document.getElementById("debtMain");
    if (main) main.innerHTML = debtMainHtml();
    const overdue = document.getElementById("debtOverdue");
    if (overdue) overdue.innerHTML = debtGroupHtml("overdue");
    const current = document.getElementById("debtCurrent");
    if (current) current.innerHTML = debtGroupHtml("current");
    const problem = document.getElementById("debtProblem");
    if (problem) problem.innerHTML = debtProblemHtml();
  }

  el?.addEventListener("input", (e) => {
    if (e.target.id === "stockQ") {
      stockQuery = e.target.value;
      applyStockSearch();
      return;
    }
    if (e.target.id === "realQ") {
      realQuery = e.target.value;
      rerenderRealization();
    }
  });

  function copyText(key) {
    if (key === "debt") {
      const byPay = I.debt.byPayment;
      if (byPay) {
        if (!byPay.overdue.count) return `Просроченных долгов на ${ddmmyyyy(today)} нет.`;
        return [`Просроченная задолженность · ${full(byPay.overdue.total)} (${plural(byPay.overdue.count, ["долг", "долга", "долгов"])}) · на ${ddmmyyyy(today)}`,
          ...byPay.overdue.top10.map((x, i) => `${i + 1}. ${x.name} · ${x.company} · ${full(x.amount)} · оплата ${ddmmyyyy(x.paymentDate)} · просрочено ${x.overdueDays} дн.`)].join("\n");
      }
      return [`Должники старше 30 дней с даты реализации · на ${ddmmyyyy(today)}`,
        ...I.debt.top10.map((x, i) => `${i + 1}. ${x.name} · ${x.company} · ${full(x.amount)} · реализация ${ddmmyyyy(x.saleDate)} · ${x.days} дн.`)].join("\n");
    }
    if (key === "stock") {
      return [`Без расхода за период · ${full(I.stock.total)} (${I.stock.count} поз.)`,
        ...I.stock.top5.map((x, i) => `${i + 1}. ${x.name} · ${x.company} · ${x.warehouse} · ${nfq.format(x.endQty)}${x.unit ? " " + x.unit : ""} · ${full(x.endSum)}${[demandText(x)].filter(Boolean).map((t) => ` · ${t}`).join("")}`)].join("\n");
    }
    const main = R.payments[0];
    return [`Календарь платежей · на ${ddmmyyyy(today)}`,
      ...(main ? paymentRows(main, 0).map((x) => [x.payee, full(x.amount), x.basis, x.hint && `до ${ddmmyyyy(x.hint.date)}`].filter(Boolean).join(" · ")) : []),
      `По календарю ${full(main?.total ?? 0)} · на счетах ${full(R.cash.total)}`,
      ...(R.tax ? [`КПН ${full(R.tax.total)} · всего к оплате ${full(I.totalWithTax)}`,
        I.cashGap < 0 ? `Не хватает ${full(-I.cashGap)}` : `Запас ${full(I.cashGap)}`] : [])
    ].join("\n");
  }

  async function copyFinance(button) {
    const status = button.nextElementSibling;
    const content = copyText(button.dataset.finCopy);
    try {
      await navigator.clipboard.writeText(content);
      status.textContent = "Скопировано";
    } catch {
      // Для локального файла и браузеров без Clipboard API.
      const field = document.createElement("textarea");
      field.value = content;
      field.readOnly = true;
      field.className = "fin-copy-field";
      field.setAttribute("aria-label", "Текст для копирования");
      button.parentElement.append(field);
      field.select();
      let copied = false;
      try { copied = document.execCommand("copy"); } catch { /* Текст остаётся доступен для ручного копирования. */ }
      if (copied) {
        field.remove();
        button.focus();
      } else {
        field.classList.add("is-visible");
      }
      status.textContent = copied ? "Скопировано" : "Выделенный текст можно скопировать вручную";
    }
  }

  el?.addEventListener("click", (e) => {
    const copy = e.target.closest("[data-fin-copy]");
    if (copy) {
      copy.parentElement.querySelector(".fin-copy-field")?.remove();
      copyFinance(copy);
      return;
    }
    const debtOpen = e.target.closest("[data-debt-open]");
    if (debtOpen) {
      const kind = debtOpen.dataset.debtOpen;
      if (debtGroups[kind]) {
        debtGroups[kind].company = "";
        debtGroups[kind].all = true;
        const boxId = kind === "overdue" ? "debtOverdueBox" : "debtCurrentBox";
        const box = document.getElementById(boxId);
        if (box) box.open = true;
        rerenderDebtors();
        box?.scrollIntoView({ block: "start" });
        (box?.querySelector(`[data-debt-group="${kind}"][data-c=""]`) || box?.querySelector("summary"))?.focus({ preventScroll: true });
      }
      return;
    }
    const groupChip = e.target.closest("[data-debt-group]");
    if (groupChip) {
      const kind = groupChip.dataset.debtGroup;
      const c = groupChip.dataset.c || "";
      if (debtGroups[kind]) {
        debtGroups[kind].company = c;
        rerenderDebtors();
        [...document.querySelectorAll(`[data-debt-group="${kind}"]`)].find((b) => (b.dataset.c || "") === c)?.focus();
      }
      return;
    }
    const groupAll = e.target.closest("[data-debt-all]");
    if (groupAll) {
      const kind = groupAll.dataset.debtAll;
      if (debtGroups[kind]) {
        debtGroups[kind].all = !debtGroups[kind].all;
        rerenderDebtors();
        const boxId = kind === "overdue" ? "debtOverdueBox" : "debtCurrentBox";
        if (!debtGroups[kind].all) document.getElementById(boxId)?.scrollIntoView({ block: "start" });
        document.querySelector(`[data-debt-all="${kind}"]`)?.focus();
      }
      return;
    }
    const debtAction = e.target.closest("[data-debt-focus]");
    if (debtAction) {
      debtAge = Number(debtAction.dataset.debtFocus);
      debtFilter = "";
      debtAll = true;
      const box = document.getElementById("debtMainBox");
      if (box) box.open = true;
      rerenderDebtors();
      box?.scrollIntoView({ block: "start" });
      box?.querySelector(`[data-age="${debtAge}"]`)?.focus({ preventScroll: true });
      return;
    }
    const mode = e.target.closest("#stockModeChips button");
    if (mode) {
      stockMode = mode.dataset.mode;
      for (const b of mode.parentElement.children) b.setAttribute("aria-pressed", String(b === mode));
      applyStockSearch();
      return;
    }
    const stockChip = e.target.closest("#stockChips button");
    if (stockChip) {
      stockPick = stockChip.dataset.c || "";
      for (const b of document.querySelectorAll("#stockChips button")) b.setAttribute("aria-pressed", String(b === stockChip));
      const body = document.getElementById("stockBody");
      if (body) body.innerHTML = stockBodyHtml();
      applyStockSearch();
      return;
    }
    const chip = e.target.closest("#debtChips button");
    if (chip) {
      const c = chip.dataset.c || "";
      debtFilter = c;
      rerenderDebtors();
      [...document.querySelectorAll("#debtChips button")].find((b) => (b.dataset.c || "") === c)?.focus();
      return;
    }
    const ageChip = e.target.closest("#debtAgeChips button");
    if (ageChip) {
      const age = Number(ageChip.dataset.age || "0") || 0;
      debtAge = age;
      rerenderDebtors();
      document.querySelector(`#debtAgeChips button[data-age="${age}"]`)?.focus();
      return;
    }
    const realCompBtn = e.target.closest("#realCompanyChips button");
    if (realCompBtn) {
      const cid = realCompBtn.dataset.realCompany || "";
      if (cid && cid !== realCompanyId) {
        realCompanyId = cid;
        if (realPeriod !== "all" && !realPeriodsOf(activeRealCompany()).some((p) => p.month === realPeriod)) realPeriod = "all";
        realOpen.clear();
        realShowAll = false;
        rerenderRealization(true);
        document.querySelector(`#realCompanyChips button[data-real-company="${CSS.escape(cid)}"]`)?.focus({ preventScroll: true });
      }
      return;
    }
    const realPeriodBtn = e.target.closest("#realPeriodChips button");
    if (realPeriodBtn) {
      const month = realPeriodBtn.dataset.realPeriod || "all";
      if (month !== realPeriod) {
        realPeriod = month;
        realOpen.clear();
        realShowAll = false;
        rerenderRealization(true);
        document.querySelector(`#realPeriodChips button[data-real-period="${CSS.escape(month)}"]`)?.focus({ preventScroll: true });
      }
      return;
    }
    const realModeBtn = e.target.closest("#realModeChips button");
    if (realModeBtn) {
      realMode = realModeBtn.dataset.realMode;
      realShowAll = false;
      for (const b of document.querySelectorAll("#realModeChips button")) b.setAttribute("aria-pressed", String(b === realModeBtn));
      rerenderRealization();
      return;
    }
    if (e.target.closest("#realToggleAll")) {
      const rep = activeRealReport();
      if (realOpen.size) {
        realOpen.clear();
      } else if (rep) {
        for (let i = 0; i < rep.nodes.length; i++) {
          realOpen.add(`l0:${rep.kind}:${i}`);
          for (let j = 0; j < (rep.nodes[i].children || []).length; j++) {
            realOpen.add(`l1:${rep.kind}:${i}:${j}`);
          }
        }
      }
      rerenderRealization();
      document.getElementById("realToggleAll")?.focus();
      return;
    }
    if (e.target.closest("#realShowAll")) {
      realShowAll = !realShowAll;
      rerenderRealization();
      document.getElementById("realShowAll")?.focus();
      return;
    }
    const realSortBtn = e.target.closest("[data-real-sort]");
    if (realSortBtn) {
      const key = realSortBtn.dataset.realSort;
      realSort = realSort.key === key ? { key, dir: -realSort.dir } : { key, dir: key === "name" ? 1 : -1 };
      rerenderRealization();
      document.querySelector(`[data-real-sort="${key}"]`)?.focus();
      return;
    }
    const realToggle = e.target.closest("[data-real-toggle], [data-real-row]");
    if (realToggle) {
      const k = realToggle.dataset.realToggle || realToggle.dataset.realRow;
      if (realOpen.has(k)) realOpen.delete(k);
      else realOpen.add(k);
      rerenderRealization();
      document.querySelector(`button[data-real-toggle="${CSS.escape(k)}"]`)?.focus({ preventScroll: true });
      return;
    }
    const stockSortEl = e.target.closest("[data-stock-sort]");
    if (stockSortEl) {
      const key = stockSortEl.dataset.stockSort;
      const box = stockSortEl.closest("details.fin-wh");
      // переключаем от того, что сейчас видно (у компании без прихода видна сортировка по сумме)
      const shown = stockList().find((x) => x.company === stockPick);
      const cur = stockSortFor(shown ? shown.hasMoves : true);
      stockSort = cur.key === key ? { key, dir: -cur.dir } : { key, dir: key === "name" ? 1 : -1 };
      resortStock();
      box?.querySelector(`[data-stock-sort="${key}"]`)?.focus();
      return;
    }
    const sort = e.target.closest(".fin-sort");
    if (sort) {
      const key = sort.dataset.sort;
      debtSort = debtSort.key === key ? { key, dir: -debtSort.dir } : { key, dir: firstDir(key) };
      const box = sort.closest("#debtMain, #debtOverdue, #debtCurrent, #debtProblem");
      rerenderDebtors();
      // кнопку перерисовали — фокус возвращаем на новую, чтобы клавиатура не теряла место
      box?.querySelector(`.fin-sort[data-sort="${key}"]`)?.focus();
      return;
    }
    if (e.target.closest("#debtAll")) {
      debtAll = !debtAll;
      rerenderDebtors();
      if (!debtAll) document.getElementById("debtMainBox")?.scrollIntoView({ block: "start" });
      document.getElementById("debtAll")?.focus();
    }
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
    moveInd();
  }
  measureHeader();
  if (typeof ResizeObserver !== "undefined") {
    const headerObserver = new ResizeObserver(measureHeader);
    if (bar) headerObserver.observe(bar);
    if (nav) headerObserver.observe(nav);
    if (dateline) headerObserver.observe(dateline);
  }
  addEventListener("resize", moveInd);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(moveInd);
  setTimeout(moveInd, 0);
})();
