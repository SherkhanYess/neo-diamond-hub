import { Fragment, useEffect, useMemo, useState } from "react";
import { converterMatrix } from "../../lib/v2/marketing";
import { loadConverterEntries, loadUtmRules } from "../../lib/v2/loaders";
import { fmtValue } from "../v2/PlanFactTree";
import MultiSelect from "../Reports/MultiSelect";

// Маркетинг → «Конвертеры»: каждый конвертер по всем источникам (например, «Сайт-каталог» —
// из Instagram, TikTok, 2ГИС и прямые заходы вместе), с фильтром по источникам.
const PENDING = new Set(["entry", "cr_entry_lead"]);
const COLS = [
  {
    key: "entry",
    label: "Посещения",
    fmt: "int",
    hint: "Сайт — визиты сайта; профиль — просмотры профиля Instagram; реклама — клики по ссылке; н/д — не меряется",
  },
  { key: "cr_entry_lead", label: "Посещение → заявка", fmt: "pct" },
  {
    key: "leads",
    label: "Заявки",
    fmt: "int",
    hint: "Уникальные: первая заявка клиента",
  },
  { key: "repeats", label: "Повторные", fmt: "int" },
  { key: "cr_lead_qual", label: "Заявка → квал", fmt: "pct" },
  { key: "quals", label: "Квалы", fmt: "int" },
  { key: "held", label: "Встречи", fmt: "int" },
  { key: "sales", label: "Продажи", fmt: "int" },
  { key: "revenue", label: "Выручка", fmt: "money" },
  { key: "budget", label: "Вложения", fmt: "money" },
  { key: "cpl", label: "Цена заявки", fmt: "money" },
  { key: "cpq", label: "Цена квала", fmt: "money" },
  { key: "roas", label: "ROAS", fmt: "ratio1" },
  { key: "ignore_share", label: "Игнор", fmt: "pct" },
];

function readSel() {
  try {
    const v = JSON.parse(localStorage.getItem("mkt.conv.sources") || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export default function ConvertersView({ d, period }) {
  const [sourceSel, setSourceSelState] = useState(readSel);
  const [entries, setEntries] = useState(null); // null — посещения ещё считаются;
  const [open, setOpen] = useState({});
  const setSourceSel = (v) => {
    setSourceSelState(v);
    try {
      localStorage.setItem("mkt.conv.sources", JSON.stringify(v));
    } catch {
      /* ignore */
    }
  };

  const converters = useMemo(
    () => d.dict.converters.filter((c) => !c.is_archived),
    [d.dict.converters],
  );
  const sources = useMemo(
    () => d.dict.sources.filter((s) => !s.is_archived),
    [d.dict.sources],
  );

  useEffect(() => {
    if (!converters.length) return;
    let gone = false;
    loadUtmRules(d.brandId)
      .then((rules) =>
        loadConverterEntries(period, converters, d.adStats, rules, { adsOnly: !!d.cityId }),
      )
      .then((m) => !gone && setEntries(m))
      .catch(() => !gone && setEntries(new Map()));
    return () => {
      gone = true;
    };
  }, [period, converters, d.adStats, d.brandId, d.cityId]);

  const rows = useMemo(
    () =>
      converterMatrix({
        deals: d.deals,
        events: d.events,
        stages: d.stages,
        converters,
        sources,
        sourceSel,
        spendByConverter: d.spend.byConverter,
        spendKnown: d.spendBrands.has(d.brandId),
        entries: entries ?? new Map(),
        brandId: d.brandId,
      }),
    [
      d.deals,
      d.events,
      d.stages,
      converters,
      sources,
      sourceSel,
      d.spend,
      d.spendBrands,
      d.brandId,
      entries,
    ],
  );

  return (
    <div>
      <div className="v2__controls">
        <div className="v2__ctrl">
          <span>Источники спроса</span>
          <MultiSelect
            options={sources}
            value={sourceSel}
            onChange={setSourceSel}
          />
        </div>
      </div>
      <div className="rep__table-wrap">
        <table className="rep__table pft">
          <thead>
            <tr>
              <th className="rep__lcol">Конвертер / источник</th>
              {COLS.map((c) => (
                <th key={c.key} title={c.hint || ""}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const many = r.children.length > 1;
              const isOpen = open[r.name] ?? false;
              return (
                <Fragment key={r.name}>
                  <tr
                    className={`pft__row pft__row--d0 ${many ? "rep__clickable" : ""}`}
                    onClick={() =>
                      many && setOpen((o) => ({ ...o, [r.name]: !isOpen }))
                    }
                  >
                    <td className="rep__lcol pft__name">
                      <span className="mx__caret">
                        {many ? (isOpen ? "▾" : "▸") : ""}
                      </span>
                      {r.name}
                      {!many && r.children[0] && (
                        <span style={{ color: "var(--ink-400)" }}>
                          {" "}
                          · {r.children[0].source}
                        </span>
                      )}
                    </td>
                    {COLS.map((c) => (
                      <td key={c.key} className="rep__num mono">
                        {!entries && PENDING.has(c.key)
                          ? "…"
                          : fmtValue(c.fmt, r[c.key])}
                      </td>
                    ))}
                  </tr>
                  {many &&
                    isOpen &&
                    r.children.map((k) => (
                      <tr
                        key={k.converter.id}
                        className="pft__row pft__row--d1"
                      >
                        <td
                          className="rep__lcol pft__name"
                          style={{ paddingLeft: 34 }}
                        >
                          {k.source}
                        </td>
                        {COLS.map((c) => (
                          <td key={c.key} className="rep__num mono">
                            {!entries && PENDING.has(c.key)
                              ? "…"
                              : fmtValue(c.fmt, k[c.key])}
                          </td>
                        ))}
                      </tr>
                    ))}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="v2__note">
        Один конвертер по всем источникам: строка — сумма выбранных источников,
        ▸ раскрывает по источникам. Посещения сайта — визиты taena.neodiamond.kz
        по тому, откуда пришли (метки Instagram, TikTok, 2ГИС; без метки — «Без
        источника»); визит, где открыли гид, — в «Гайд-каталоге», остальные — в
        «Сайт-каталоге». Профиль — просмотры профиля Instagram, реклама — клики
        по ссылке; «н/д» — не меряется. Заявки — по заявкам периода, продажи и
        выручка — по дате продажи.
      </p>
    </div>
  );
}
