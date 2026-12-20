import React, { useMemo, useState } from "react";

/**
 * Demo fixture: CSV -> interactive dashboard.
 * Paste CSV (or pass `csv` prop), get a sortable table + bar chart.
 * No network, no libraries beyond react — passes deny-by-default.
 */
const DEFAULT_CSV = `month,revenue,signups
Jan,12400,312
Feb,15800,401
Mar,14200,365
Apr,19900,520
May,23400,610
Jun,21700,574`;

export default function CsvDashboard({ csv = DEFAULT_CSV }: { csv?: string }) {
  const [text, setText] = useState(csv);
  const [sortKey, setSortKey] = useState<string | null>(null);

  const { headers, rows } = useMemo(() => {
    const lines = text.trim().split("\n").filter(Boolean);
    const headers = (lines[0] ?? "").split(",").map((h) => h.trim());
    let rows = lines.slice(1).map((line) => {
      const cells = line.split(",").map((c) => c.trim());
      return Object.fromEntries(headers.map((h, i) => [h, cells[i] ?? ""]));
    });
    if (sortKey) {
      rows = [...rows].sort((a, b) => {
        const av = Number(a[sortKey]);
        const bv = Number(b[sortKey]);
        return Number.isNaN(av) || Number.isNaN(bv)
          ? String(a[sortKey]).localeCompare(String(b[sortKey]))
          : av - bv;
      });
    }
    return { headers, rows };
  }, [text, sortKey]);

  const numericKey = headers.find((h) =>
    rows.every((r) => !Number.isNaN(Number(r[h])))
  );
  const max = numericKey
    ? Math.max(...rows.map((r) => Number(r[numericKey])), 1)
    : 1;

  return (
    <div style={{ fontFamily: "system-ui", padding: 16, maxWidth: 720 }}>
      <h2 style={{ margin: "0 0 12px" }}>CSV Dashboard</h2>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={5}
        style={{ width: "100%", fontFamily: "monospace", marginBottom: 16 }}
      />
      {numericKey &&
        rows.map((row, i) => (
          <div
            key={i}
            style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}
          >
            <span style={{ width: 48, fontSize: 12 }}>{row[headers[0]]}</span>
            <div
              style={{
                height: 16,
                width: `${(Number(row[numericKey]) / max) * 100}%`,
                background: "#2563eb",
                borderRadius: 3,
              }}
            />
            <span style={{ fontSize: 12 }}>{row[numericKey]}</span>
          </div>
        ))}
      <table style={{ borderCollapse: "collapse", marginTop: 16, width: "100%" }}>
        <thead>
          <tr>
            {headers.map((h) => (
              <th
                key={h}
                onClick={() => setSortKey(h)}
                style={{
                  textAlign: "left",
                  borderBottom: "2px solid #ddd",
                  padding: 6,
                  cursor: "pointer",
                }}
              >
                {h} ↕
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {headers.map((h) => (
                <td key={h} style={{ borderBottom: "1px solid #eee", padding: 6 }}>
                  {row[h]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
