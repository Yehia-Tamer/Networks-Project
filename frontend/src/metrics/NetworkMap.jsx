// The live network map: the laptop in the middle, every open connection around it, one link
// each, drawn in its protocol's colour (UDP dashed: there is no connection, only datagrams).
// Every second the page compares each connection's frame counters with the last poll; for each
// frame that moved, a dot travels along that link, toward the laptop for frames in and toward the
// phone for frames out. Your own devices are yellow, like your messages.
// Owner: Eyad
import { useEffect, useMemo, useRef, useState } from "react";
import { colorFor, initials } from "../ui/format";
import { useMediaQuery } from "../ui/hooks";
import { PROTOCOL_NAMES } from "./protocols";

const MAX_DOTS_PER_LINK = 4;

// Two drawings: wide (a flat ellipse) and phone-sized (taller than wide), each in its own units,
// so the labels stay readable at either width.
const LAYOUTS = {
  wide: { w: 640, h: 330, rx: 250, ry: 112 },
  narrow: { w: 360, h: 420, rx: 128, ry: 150 },
};

// Spread n nodes on an ellipse around the laptop, starting at the top.
function placeNodes(n, { w, h, rx, ry }) {
  const cx = w / 2;
  const cy = h / 2 - 6;
  const rX = n <= 2 ? rx * 0.84 : rx;
  return Array.from({ length: n }, (_, i) => {
    const angle = -Math.PI / 2 + (i / Math.max(n, 1)) * Math.PI * 2 + (n === 2 ? Math.PI / 2 : 0);
    return { x: cx + rX * Math.cos(angle), y: cy + ry * Math.sin(angle) };
  });
}

export default function NetworkMap({ connections, names, me, serverLabel, reducedMotion }) {
  const narrow = useMediaQuery("(max-width: 560px)");
  const layout = LAYOUTS[narrow ? "narrow" : "wide"];
  const W = layout.w;
  const H = layout.h;
  const CX = W / 2;
  const CY = H / 2 - 6;
  const prev = useRef(new Map()); // connection id -> { frames_in, frames_out }
  const [dots, setDots] = useState([]);
  const dotSeq = useRef(0);

  const nodes = useMemo(() => {
    const list = [...connections].sort((a, b) => a.id - b.id).slice(0, 14);
    const spots = placeNodes(list.length, layout);
    return list.map((c, i) => ({ ...c, ...spots[i] }));
  }, [connections, layout]);

  // New frames since the last poll -> dots on the links.
  useEffect(() => {
    const next = new Map();
    const fresh = [];
    for (const n of nodes) {
      const before = prev.current.get(n.id);
      next.set(n.id, { frames_in: n.frames_in, frames_out: n.frames_out });
      if (!before || reducedMotion) continue;
      const add = (count, inbound) => {
        for (let k = 0; k < Math.min(count, MAX_DOTS_PER_LINK); k += 1) {
          fresh.push({ id: ++dotSeq.current, node: n.id, inbound, delay: k * 140 + (inbound ? 0 : 260), protocol: n.protocol });
        }
      };
      add(n.frames_in - before.frames_in, true);
      add(n.frames_out - before.frames_out, false);
    }
    prev.current = next;
    if (fresh.length) {
      setDots((d) => [...d, ...fresh].slice(-120));
      const ids = new Set(fresh.map((f) => f.id));
      setTimeout(() => setDots((d) => d.filter((x) => !ids.has(x.id))), 1800);
    }
  }, [nodes, reducedMotion]);

  const byId = new Map(nodes.map((n) => [n.id, n]));

  return (
    <figure className={`netmap${narrow ? " is-narrow" : ""}`}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img"
        aria-label={`${nodes.length} open connection${nodes.length === 1 ? "" : "s"} to the laptop`}>
        {/* links */}
        {nodes.map((n) => (
          <line key={`l${n.id}`} x1={CX} y1={CY} x2={n.x} y2={n.y}
            className={`net-link is-${n.protocol}`} />
        ))}

        {/* packets in flight */}
        {dots.map((d) => {
          const n = byId.get(d.node);
          if (!n) return null;
          const [x1, y1, x2, y2] = d.inbound ? [n.x, n.y, CX, CY] : [CX, CY, n.x, n.y];
          return (
            <circle key={d.id} r="4.5" className={`net-packet is-${d.protocol}`}
              style={{ "--x1": `${x1}px`, "--y1": `${y1}px`, "--x2": `${x2}px`, "--y2": `${y2}px`, animationDelay: `${d.delay}ms` }} />
          );
        })}

        {/* the laptop */}
        <g className="net-server" transform={`translate(${CX} ${CY})`}>
          <rect x="-58" y="-30" width="116" height="60" rx="16" />
          <text y="-4" className="net-server-name">Laptop</text>
          <text y="15" className="net-server-addr">{serverLabel}</text>
        </g>

        {/* the phones */}
        {nodes.map((n) => {
          const mine = n.user_id === me;
          const name = names[n.user_id] ?? `User ${n.user_id}`;
          const c = colorFor(n.user_id);
          const below = n.y >= CY;
          return (
            <g key={n.id} className={`net-node${mine ? " is-me" : ""}`} transform={`translate(${n.x} ${n.y})`}>
              <title>{`${name}, ${PROTOCOL_NAMES[n.protocol]} from ${n.peer}`}</title>
              <circle r="21" className="net-node-ring" />
              <circle r="18" style={mine ? undefined : { fill: c.bg }} className="net-node-dot" />
              <text y="5" className="net-node-initials" style={mine ? undefined : { fill: c.fg }}>{initials(name)}</text>
              <text y={below ? 38 : -30} className="net-node-label">{mine ? "You" : name.split(" ")[0]}</text>
              <text y={below ? 52 : -44} className={`net-node-proto is-${n.protocol}`}>{PROTOCOL_NAMES[n.protocol]}</text>
            </g>
          );
        })}

        {!nodes.length && <text x={CX} y={CY + 62} className="net-empty">No phones connected right now</text>}
      </svg>
      <figcaption className="net-legend">
        {Object.entries(PROTOCOL_NAMES).map(([key, label]) => (
          <span key={key} className={`legend-item is-${key}`}><i />{label}</span>
        ))}
        <span className="legend-note">Dots are frames moving, as they happen</span>
      </figcaption>
    </figure>
  );
}
