// A small live line chart. values: numbers, oldest first. Drawn as SVG so it scales cleanly.
// tick changes with every new sample: a ring pings out of the newest point.
export default function Sparkline({ values, height = 72, label, tick }) {
  const w = 300;
  const h = height;
  const pad = 4;
  if (values.length < 2) {
    return <svg className="spark" viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`${label}: collecting data`} />;
  }
  const max = Math.max(...values, 1);
  const step = (w - pad * 2) / (values.length - 1);
  const pts = values.map((v, i) => [pad + i * step, h - pad - (v / max) * (h - pad * 2)]);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const area = `${line} L${pts.at(-1)[0].toFixed(1)},${h} L${pts[0][0].toFixed(1)},${h} Z`;
  const [lx, ly] = pts.at(-1);
  return (
    <svg className="spark" viewBox={`0 0 ${w} ${h}`} role="img"
      aria-label={`${label}, last ${values.length} samples, peak ${max}`}>
      <path d={area} className="spark-area" />
      <path d={line} className="spark-line" />
      <circle key={tick} cx={lx} cy={ly} r="3.5" className="spark-ping" />
      <circle cx={lx} cy={ly} r="3.5" className="spark-dot" />
    </svg>
  );
}
