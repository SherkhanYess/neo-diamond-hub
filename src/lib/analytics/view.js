// «Аналитика дохода» в хабе (Коммерция): те же строки, что лист владельца, плюс раздел «Итого»
// (в листе он считается формулами из разделов «новые» и «постоянные»).
const NEW = "новые клиенты";
const OLD = "постоянные клиенты";

const find = (rows, section, match) =>
  rows.find((r) => r.section === section && !r.parent && r.match === match);

function sumRows(match, kind, parts) {
  const xs = parts.filter(Boolean);
  if (!xs.length) return null;
  const byDay = {};
  for (const d of Object.keys(xs[0].byDay)) {
    const vs = xs.map((x) => x.byDay[d]);
    byDay[d] = vs.every((v) => v == null)
      ? null
      : vs.reduce((a, v) => a + (v || 0), 0);
  }
  return {
    section: "итого",
    parent: null,
    match,
    kind,
    total: xs.reduce((a, x) => a + (x.total || 0), 0),
    byDay,
  };
}

// Расчётные строки — как формулы листа (владелец 26–27.11), по дню и за месяц:
// процент игнора = 1 − диалоги ÷ заявки; стоимость заявки = кол-во бюджета ÷ кол-во заявок.
const SHEET = {
  "процент игнора": [
    "кол-во состоявшихся диалогов",
    "кол-во заявок",
    (a, b) => 1 - a / b,
  ],
  "стоимость заявки": ["кол-во бюджета", "кол-во заявок", (a, b) => a / b],
};
function sheetRow(row, rows) {
  const [an, bn, f] = SHEET[row.match];
  const a = find(rows, NEW, an);
  const b = find(rows, NEW, bn);
  if (!a || !b) return row;
  const of = (x, y) => (y ? f(x || 0, y) : null);
  const byDay = {};
  for (const d of Object.keys(row.byDay))
    byDay[d] = b.byDay[d] == null ? null : of(a.byDay[d], b.byDay[d]);
  return { ...row, total: of(a.total, b.total), byDay };
}

/** Строки месяца с разделом «Итого» сверху: кол-во продаж и сумма продаж (новые + постоянные). */
export function viewRows(month) {
  const rows = (month?.rows ?? []).map((r, _, all) =>
    r.section === NEW && !r.parent && SHEET[r.match] ? sheetRow(r, all) : r,
  );
  const total = [
    sumRows("кол-во продаж", "count", [
      find(rows, NEW, "кол-во продаж - новые клиенты"),
      find(rows, OLD, "кол-во продаж - постоянные клиенты"),
    ]),
    sumRows("сумма продаж", "money", [
      find(rows, NEW, "сумма продаж"),
      find(rows, OLD, "сумма продаж"),
    ]),
  ].filter(Boolean);
  return [...total, ...rows];
}

/** Месяцы для выбора: с первого месяца листа по текущий (YYYY-MM). */
export function monthList(first, current) {
  const out = [];
  let [y, m] = first.split("-").map(Number);
  const [cy, cm] = current.split("-").map(Number);
  while (y < cy || (y === cy && m <= cm)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out.reverse();
}
