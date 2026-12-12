import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, X } from "lucide-react";

export interface ChartFocusPoint {
  label: string;
  value: number;
  detail?: string;
}

interface Props {
  title: string;
  caption?: string;
  points: ChartFocusPoint[];
  formatValue: (n: number) => string;
  onClose: () => void;
}

function arcGeometry(width: number, height: number, progress: number) {
  const cx = width * 0.82;
  const cy = height * 0.5;
  const radius = Math.min(height * 0.44, width * 0.72);
  // First point sits at the top of the arc, then travels leftward down to the bottom.
  const angle = Math.PI * 1.5 - Math.PI * progress;
  return {
    cx,
    cy,
    radius,
    angle,
    x: cx + Math.cos(angle) * (radius - 2),
    y: cy + Math.sin(angle) * (radius - 2),
    bellyX: cx - radius + 2,
    bellyY: cy,
  };
}

/**
 * Light focus scene for a chart. Scroll or drag to scrub a tick ring;
 * the active point glows coral and a line connects it to its card.
 */
const ChartFocus = ({ title, caption, points, formatValue, onClose }: Props) => {
  const [index, setIndex] = useState(0);
  const [burst, setBurst] = useState(0);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const statRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [lines, setLines] = useState<{ card: { x1: number; y1: number; x2: number; y2: number }; stat: { x1: number; y1: number; x2: number; y2: number } | null } | null>(null);

  const count = points.length;
  const safe = count === 0 ? 0 : Math.min(index, count - 1);
  const active = points[safe];
  const total = points.reduce((sum, point) => sum + Math.max(point.value, 0), 0);
  const pct = active && total > 0 ? Math.round((Math.max(active.value, 0) / total) * 100) : 0;
  const progress = count <= 1 ? 0.5 : safe / (count - 1);

  const go = (next: number) => {
    const clamped = Math.max(0, Math.min(count - 1, next));
    setIndex((current) => {
      if (clamped !== current) setBurst((n) => n + 1);
      return clamped;
    });
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      if (event.key === "ArrowDown" || event.key === "ArrowRight") {
        event.preventDefault();
        go(safe + 1);
      }
      if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
        event.preventDefault();
        go(safe - 1);
      }
    };
    window.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
    };
  }, [safe, count, onClose]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    let pending = 0;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      pending += event.deltaY;
      if (Math.abs(pending) < 48) return;
      const dir = pending > 0 ? 1 : -1;
      pending = 0;
      setIndex((current) => {
        const next = Math.max(0, Math.min(count - 1, current + dir));
        if (next !== current) setBurst((n) => n + 1);
        return next;
      });
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, [count]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    let frame = 0;
    const started = performance.now();

    const draw = (now: number) => {
      const dpr = window.devicePixelRatio || 1;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (width === 0 || height === 0) {
        frame = requestAnimationFrame(draw);
        return;
      }
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const geo = arcGeometry(width, height, progress);
      const ticks = 78;
      for (let i = 0; i < ticks; i++) {
        const t = i / (ticks - 1);
        const angle = Math.PI * 1.5 - Math.PI * t;
        const inner = geo.radius - 22;
        const outer = geo.radius - (i % 5 === 0 ? 0 : 9);
        const hot = Math.abs(t - progress) < 0.035;
        ctx.strokeStyle = hot ? "rgba(234, 90, 12, 0.95)" : "rgba(234, 90, 12, 0.22)";
        ctx.lineWidth = hot ? 2.2 : 1.15;
        ctx.beginPath();
        ctx.moveTo(geo.cx + Math.cos(angle) * inner, geo.cy + Math.sin(angle) * inner);
        ctx.lineTo(geo.cx + Math.cos(angle) * outer, geo.cy + Math.sin(angle) * outer);
        ctx.stroke();
      }

      const glowX = geo.cx + Math.cos(geo.angle) * (geo.radius * 0.45);
      const glowY = geo.cy + Math.sin(geo.angle) * (geo.radius * 0.45);
      const glow = ctx.createRadialGradient(glowX, glowY, 0, glowX, glowY, geo.radius * 0.85);
      glow.addColorStop(0, "rgba(255, 92, 40, 0.42)");
      glow.addColorStop(0.45, "rgba(255, 120, 60, 0.16)");
      glow.addColorStop(1, "rgba(255, 120, 60, 0)");
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(glowX, glowY, geo.radius * 0.85, 0, Math.PI * 2);
      ctx.fill();

      const elapsed = (now - started) / 1000;
      for (let i = 0; i < 56; i++) {
        const life = (elapsed * 0.55 + ((i * 47 + burst * 19) % 100) / 100) % 1;
        const spread = (i - 28) * 0.01 * (1 - life * 0.4);
        const angle = geo.angle + spread;
        const dist = geo.radius - 36 + life * (54 + (i % 7) * 6);
        ctx.fillStyle = `rgba(${220 + (i % 30)}, ${60 + (i % 50)}, ${12 + (i % 20)}, ${(1 - life) * 0.8})`;
        ctx.beginPath();
        ctx.arc(geo.cx + Math.cos(angle) * dist, geo.cy + Math.sin(angle) * dist, 1.1 + (i % 3) * 0.7, 0, Math.PI * 2);
        ctx.fill();
      }

      frame = requestAnimationFrame(draw);
    };

    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [progress, burst]);

  useEffect(() => {
    const measure = () => {
      const stage = stageRef.current;
      const canvas = canvasRef.current;
      const card = cardRefs.current[safe];
      if (!stage || !canvas || !card) {
        setLines(null);
        return;
      }
      const stageBox = stage.getBoundingClientRect();
      const canvasBox = canvas.getBoundingClientRect();
      const cardBox = card.getBoundingClientRect();
      const geo = arcGeometry(canvasBox.width, canvasBox.height, progress);
      const x1 = canvasBox.left - stageBox.left + geo.x;
      const y1 = canvasBox.top - stageBox.top + geo.y;
      const cardLine = {
        x1,
        y1,
        x2: cardBox.left - stageBox.left + 8,
        y2: cardBox.top - stageBox.top + cardBox.height / 2,
      };
      const stat = statRef.current?.getBoundingClientRect();
      const statLine = stat
        ? {
            x1: stat.right - stageBox.left,
            y1: stat.top - stageBox.top + 28,
            x2: canvasBox.left - stageBox.left + geo.bellyX,
            y2: canvasBox.top - stageBox.top + geo.bellyY,
          }
        : null;
      const next = { card: cardLine, stat: statLine };
      setLines((current) => {
        const same =
          current &&
          Math.abs(current.card.x1 - next.card.x1) < 0.5 &&
          Math.abs(current.card.y1 - next.card.y1) < 0.5 &&
          Math.abs(current.card.x2 - next.card.x2) < 0.5 &&
          Math.abs(current.card.y2 - next.card.y2) < 0.5 &&
          ((current.stat == null && next.stat == null) ||
            (current.stat != null &&
              next.stat != null &&
              Math.abs(current.stat.x1 - next.stat.x1) < 0.5 &&
              Math.abs(current.stat.y1 - next.stat.y1) < 0.5));
        return same ? current : next;
      });
    };
    measure();
    const id = window.setInterval(measure, 250);
    window.addEventListener("resize", measure);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("resize", measure);
    };
  }, [safe, progress, count, burst]);

  useEffect(() => {
    cardRefs.current[safe]?.scrollIntoView({ block: "nearest" });
  }, [safe]);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest("button")) return;
    const startY = event.clientY;
    let walked = 0;
    const move = (ev: PointerEvent) => {
      const delta = ev.clientY - startY - walked;
      if (Math.abs(delta) < 36) return;
      const dir = delta > 0 ? 1 : -1;
      walked += dir * 36;
      setIndex((current) => {
        const next = Math.max(0, Math.min(count - 1, current + dir));
        if (next !== current) setBurst((n) => n + 1);
        return next;
      });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <div className="fixed inset-0 z-[70] flex flex-col bg-[#f7f5f3] text-ink" role="dialog" aria-modal="true" aria-label={title}>
      <header className="flex items-center justify-between px-5 py-4 sm:px-8">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-neutral-400">Chart</p>
          <h2 className="text-lg font-semibold">{title}</h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-full bg-white p-2 text-neutral-500 shadow-card hover:text-ink"
          aria-label="Close chart"
        >
          <X className="h-5 w-5" />
        </button>
      </header>

      <div
        ref={stageRef}
        onPointerDown={onPointerDown}
        className="relative grid min-h-0 flex-1 grid-cols-1 items-stretch gap-6 px-5 pb-16 lg:grid-cols-[minmax(0,1fr)_minmax(260px,380px)] lg:px-10"
      >
        {lines && (
          <svg className="pointer-events-none absolute inset-0 z-20 h-full w-full" aria-hidden="true">
            {lines.stat && (
              <line
                x1={lines.stat.x1}
                y1={lines.stat.y1}
                x2={lines.stat.x2}
                y2={lines.stat.y2}
                stroke="rgba(234,90,12,0.45)"
                strokeWidth="1.25"
              />
            )}
            <line
              x1={lines.card.x1}
              y1={lines.card.y1}
              x2={lines.card.x2}
              y2={lines.card.y2}
              stroke="rgba(234,90,12,0.75)"
              strokeWidth="1.5"
            />
            <circle cx={lines.card.x1} cy={lines.card.y1} r="4" fill="#ea5a0c" />
            <circle cx={lines.card.x2} cy={lines.card.y2} r="4" fill="#ea5a0c" />
          </svg>
        )}

        <div className="relative flex min-h-[460px] items-center justify-start lg:min-h-0">
          <div className="pointer-events-none absolute right-[6%] top-1/2 h-72 w-72 -translate-y-1/2 rounded-full bg-[#ff5a28]/40 blur-3xl" />
          <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 h-full w-full" />
          {active ? (
            <div ref={statRef} key={safe} className="chart-stat relative z-10 max-w-xs">
              <p className="text-6xl font-bold tracking-tight sm:text-7xl">
                {pct}
                <span className="text-3xl font-semibold text-neutral-400">%</span>
              </p>
              <p className="mt-3 text-base font-semibold leading-snug">{active.label}</p>
              <p className="mt-1 text-sm text-neutral-500">{active.detail || formatValue(active.value)}</p>
              <span className="mt-4 inline-flex rounded-full bg-white px-3 py-1 text-xs font-medium text-neutral-500 shadow-card">
                {caption || "From this chart"}
              </span>
            </div>
          ) : (
            <p className="relative z-10 text-sm text-neutral-500">Nothing to explore in this chart yet.</p>
          )}
        </div>

        <div className="relative z-10 flex max-h-[46vh] flex-col gap-3 overflow-y-auto pr-1 lg:max-h-[min(70vh,640px)] lg:justify-center">
          {points.map((point, i) => {
            const share = total > 0 ? Math.round((Math.max(point.value, 0) / total) * 100) : 0;
            const on = i === safe;
            return (
              <button
                key={`${point.label}-${i}`}
                ref={(node) => {
                  cardRefs.current[i] = node;
                }}
                type="button"
                onClick={() => go(i)}
                className={`flex items-center gap-3 rounded-[22px] bg-white px-4 py-3 text-left transition ${
                  on ? "shadow-[0_0_36px_rgba(255,90,40,0.38)] ring-1 ring-[#ff5a28]/50" : "shadow-card hover:bg-neutral-50"
                }`}
              >
                <span className={`flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-2xl text-white ${on ? "bg-[#ff4d1c]" : "bg-[#ff7a45]"}`}>
                  <span className="text-xs font-bold">{share}</span>
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold">{point.label}</span>
                  <span className="block truncate text-xs text-neutral-500">{formatValue(point.value)}</span>
                </span>
              </button>
            );
          })}
        </div>

        <div className="absolute bottom-4 right-5 z-30 flex gap-2 sm:right-8">
          <button
            type="button"
            onClick={() => go(safe - 1)}
            disabled={safe <= 0}
            className="flex h-11 w-11 items-center justify-center rounded-full bg-white text-ink shadow-card disabled:opacity-40"
            aria-label="Previous point"
          >
            <ChevronUp className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={() => go(safe + 1)}
            disabled={safe >= count - 1}
            className="flex h-11 w-11 items-center justify-center rounded-full bg-white text-ink shadow-card disabled:opacity-40"
            aria-label="Next point"
          >
            <ChevronDown className="h-5 w-5" />
          </button>
        </div>
      </div>
      <p className="pointer-events-none absolute bottom-4 left-5 text-xs text-neutral-400 sm:left-8">Scroll or drag to move through the chart</p>
    </div>
  );
};

export default ChartFocus;
