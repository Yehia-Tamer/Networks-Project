// Open connections over the last two minutes, stacked by protocol (one band per transport).
// Drawn as SVG from the server's once-a-second samples, so it is full the moment the page opens.
import { PROTOCOLS } from "./protocols";

export default function StackedArea({ series, height = 96 }) {
  const w = 300;
  const h = height;
  const n = series.ws?.length ?? 0;
  if (n < 2) return <svg className="spark" viewBox={`0 0 ${w} ${h}`} role="img" aria-label="Collecting data" />;

  const totals = Array.from({ length: n }, (_, i) => PROTOCOLS.reduce((s, p) => s + (series[p]?.[i] ?? 0), 0));
  const max = Math.max(...totals, 1);
  const x = (i) => (i / (n - 1)) * w;
  const y = (v) => h - (v / max) * (h - 6);

  // Connection counts are whole numbers that change at an instant, so each band is drawn as
  // steps (flat, then straight up or down), not as slopes between samples.
  const steps = (values) => values.flatMap((v, i) => {
    const pts = [[x(i), y(v)]];
    if (i < n - 1) pts.push([x(i + 1), y(v)]);
    return pts;
  });
  const base = new Array(n).fill(0);
  const bands = PROTOCOLS.map((p) => {
    const top = base.map((b, i) => b + (series[p]?.[i] ?? 0));
    const upper = steps(top);
    const lower = steps(base).reverse();
    base.splice(0, n, ...top);
    const path = [...upper, ...lower].map(([px, py]) => `${px.toFixed(1)},${py.toFixed(1)}`).join(" L");
    return { p, d: `M${path} Z`, empty: !series[p]?.some(Boolean) };
  });

  return (
    <svg className="spark stacked" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img"
      aria-label={`Open connections, now ${totals.at(-1)}, peak ${max}`}>
      {bands.filter((b) => !b.empty).map((b) => <path key={b.p} d={b.d} className={`band is-${b.p}`} />)}
    </svg>
  );
}
