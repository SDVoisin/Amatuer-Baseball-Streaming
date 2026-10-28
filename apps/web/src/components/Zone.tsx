/**
 * Tap targets for pitch location (strike zone, catcher's view) and batted-ball direction (spray).
 */

const ZW = 220;
const ZH = 260;
// Zone coordinates: x -1..1 = plate edges, y 0..1 = bottom..top of the zone. The view shows a margin.
const X0 = -1.7;
const X1 = 1.7;
const Y0 = -0.55;
const Y1 = 1.55;
const toPx = (x: number, y: number) => [((x - X0) / (X1 - X0)) * ZW, ZH - ((y - Y0) / (Y1 - Y0)) * ZH] as const;

export function StrikeZone({
  value,
  onChange,
  dots = [],
  size = 1,
}: {
  value: { x: number; y: number } | null;
  onChange?: (v: { x: number; y: number }) => void;
  dots?: { x: number; y: number; label?: string; color?: string }[];
  size?: number;
}) {
  const [zx0, zy0] = toPx(-1, 1);
  const [zx1, zy1] = toPx(1, 0);
  const zw = zx1 - zx0;
  const zh = zy1 - zy0;
  const onClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!onChange) return;
    const r = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * ZW;
    const py = ((e.clientY - r.top) / r.height) * ZH;
    const x = X0 + (px / ZW) * (X1 - X0);
    const y = Y0 + ((ZH - py) / ZH) * (Y1 - Y0);
    onChange({ x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 });
  };
  return (
    <svg
      className="zone-svg"
      width={ZW * size}
      height={ZH * size}
      viewBox={`0 0 ${ZW} ${ZH}`}
      onClick={onClick}
      role={onChange ? "button" : "img"}
      aria-label={onChange ? "Tap where the pitch crossed the plate" : "Pitch locations"}
    >
      <rect x="0" y="0" width={ZW} height={ZH} fill="#eef2ef" rx="4" />
      <rect x={zx0} y={zy0} width={zw} height={zh} fill="#fff" stroke="#18211c" strokeWidth="2" />
      {[1, 2].map((i) => (
        <g key={i} stroke="#b7c3bb" strokeWidth="1">
          <line x1={zx0 + (zw * i) / 3} x2={zx0 + (zw * i) / 3} y1={zy0} y2={zy1} />
          <line y1={zy0 + (zh * i) / 3} y2={zy0 + (zh * i) / 3} x1={zx0} x2={zx1} />
        </g>
      ))}
      {/* home plate, for orientation */}
      <path d={`M${zx0} ${ZH - 18} h${zw} l-8 8 h${-(zw - 16)} z`} fill="#d6ddd8" />
      {dots.map((d, i) => {
        const [px, py] = toPx(d.x, d.y);
        return (
          <g key={i}>
            <circle cx={px} cy={py} r="9" fill={d.color ?? "#4c5a52"} opacity="0.85" />
            {d.label && (
              <text x={px} y={py + 4} textAnchor="middle" fontSize="11" fontWeight="700" fill="#fff">
                {d.label}
              </text>
            )}
          </g>
        );
      })}
      {value && (() => {
        const [px, py] = toPx(value.x, value.y);
        return <circle cx={px} cy={py} r="10" fill="none" stroke="#e2483d" strokeWidth="3" />;
      })()}
    </svg>
  );
}

// Spray field: home plate at the bottom; 1 px = 1.15 ft.
const FW = 320;
const FH = 300;
const HX = FW / 2;
const HY = FH - 14;
const FT = 1 / 1.15;

export function sprayToPx(angleDeg: number, ft: number) {
  const a = (angleDeg * Math.PI) / 180;
  return [HX + Math.sin(a) * ft * FT, HY - Math.cos(a) * ft * FT] as const;
}

export function SprayField({
  value,
  onChange,
  dots = [],
}: {
  value?: { angle: number; ft: number } | null;
  onChange?: (v: { angle: number; ft: number }) => void;
  dots?: { angle: number; ft: number; color: string; title?: string }[];
}) {
  const onClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!onChange) return;
    const r = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * FW;
    const py = ((e.clientY - r.top) / r.height) * FH;
    const dx = px - HX;
    const dy = HY - py;
    const angle = Math.max(-60, Math.min(60, (Math.atan2(dx, dy) * 180) / Math.PI));
    const ft = Math.min(450, Math.hypot(dx, dy) / FT);
    onChange({ angle: Math.round(angle), ft: Math.round(ft) });
  };
  const fence = 330;
  const [lx, ly] = sprayToPx(-45, fence);
  const [rx, ry] = sprayToPx(45, fence);
  const [b1x, b1y] = sprayToPx(45, 90);
  const [b2x, b2y] = sprayToPx(0, 127);
  const [b3x, b3y] = sprayToPx(-45, 90);
  const [ix0, iy0] = sprayToPx(-45, 150);
  const [ix1, iy1] = sprayToPx(45, 150);
  return (
    <svg
      className="zone-svg chart-svg"
      viewBox={`0 0 ${FW} ${FH}`}
      width="100%"
      style={{ maxWidth: FW }}
      onClick={onClick}
      role={onChange ? "button" : "img"}
      aria-label={onChange ? "Tap where the ball went" : "Spray chart"}
    >
      <path d={`M${HX} ${HY} L${lx} ${ly} A${fence * FT} ${fence * FT} 0 0 1 ${rx} ${ry} Z`} fill="#dfe9e2" stroke="#b7c3bb" />
      <path d={`M${HX} ${HY} L${ix0} ${iy0} A${150 * FT} ${150 * FT} 0 0 1 ${ix1} ${iy1} Z`} fill="#eadfd0" />
      <path d={`M${HX} ${HY} L${b1x} ${b1y} L${b2x} ${b2y} L${b3x} ${b3y} Z`} fill="#dfe9e2" stroke="#fff" strokeWidth="2" />
      {dots.map((d, i) => {
        const [px, py] = sprayToPx(d.angle, d.ft);
        return (
          <circle key={i} cx={px} cy={py} r="5" fill={d.color} stroke="#fff" strokeWidth="1">
            {d.title && <title>{d.title}</title>}
          </circle>
        );
      })}
      {value && (() => {
        const [px, py] = sprayToPx(value.angle, value.ft);
        return (
          <>
            <line x1={HX} y1={HY} x2={px} y2={py} stroke="#e2483d" strokeWidth="2" strokeDasharray="4 3" />
            <circle cx={px} cy={py} r="7" fill="#e2483d" />
          </>
        );
      })()}
    </svg>
  );
}

/** Who most likely fielded a ball hit at this angle. */
export function fielderFor(angle: number, ft: number, battedBallType: string | null): string {
  const ground = battedBallType === "ground_ball" || battedBallType === "bunt" || (ft < 140 && battedBallType !== "popup");
  if (ground) return angle < -22 ? "3B" : angle < 0 ? "SS" : angle < 22 ? "2B" : "1B";
  if (ft < 150) return angle < -25 ? "3B" : angle < 0 ? "SS" : angle < 25 ? "2B" : "1B";
  return angle < -15 ? "LF" : angle <= 15 ? "CF" : "RF";
}
