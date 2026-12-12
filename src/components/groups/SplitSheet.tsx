import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, X } from "lucide-react";
import { previewEqualSplit } from "../../services/groupService";

export interface SplitPerson {
  id: string;
  name: string; // "You" for the current user
}

interface Props {
  total: number;
  payer: SplitPerson;
  people: SplitPerson[]; // everyone else who can be dragged onto the bill
  initial?: string[]; // ids already on the bill
  formatMoney: (n: number) => string;
  readOnly?: boolean;
  /** Save the split. Resolve true to play the exit animation. */
  onConfirm: (participantIds: string[]) => Promise<boolean>;
  onClose: () => void;
}

type Phase = "open" | "saving" | "merging" | "done";

const STAGE_W = 320;
const STAGE_H = 260;
const SPRING = "transform 560ms cubic-bezier(0.34, 1.45, 0.5, 1)";
const PALETTE = ["#f472b6", "#60a5fa", "#fbbf24", "#34d399", "#a78bfa", "#fb923c", "#22d3ee", "#f87171"];

const colorFor = (id: string) => {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
};
const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("") || "?";

/** Slot (relative to stage centre) and radius for each blob; index 0 is the payer. */
function layout(count: number): { x: number; y: number; r: number }[] {
  if (count <= 1) return [{ x: 0, y: 0, r: 70 }];
  if (count === 2) return [{ x: -50, y: 0, r: 56 }, { x: 52, y: 0, r: 50 }];
  if (count === 3) return [{ x: 0, y: 0, r: 46 }, { x: -90, y: 0, r: 42 }, { x: 90, y: 0, r: 42 }];
  const k = count - 1;
  const ring = 90;
  const r = Math.max(24, Math.min(38, ring * Math.sin(Math.PI / k) - 2));
  const out = [{ x: 0, y: 0, r: Math.max(30, r + 4) }];
  for (let i = 0; i < k; i++) {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / k;
    out.push({ x: Math.cos(a) * ring, y: Math.sin(a) * ring + 6, r });
  }
  return out;
}

const Avatar = ({ p, size }: { p: SplitPerson; size: number }) => (
  <span
    className="flex items-center justify-center rounded-full font-semibold text-white"
    style={{ width: size, height: size, background: colorFor(p.id), fontSize: size * 0.38 }}
  >
    {initials(p.name)}
  </span>
);

/** Bottom sheet: drag friends onto the bill and it splits into gooey blobs, one per person. */
const SplitSheet = ({ total, payer, people, initial = [], formatMoney, readOnly, onConfirm, onClose }: Props) => {
  const [onBill, setOnBill] = useState<string[]>(() => initial.filter((id) => id !== payer.id));
  const [phase, setPhase] = useState<Phase>("open");
  // Blob positions that override the layout for one frame (spawn point) or while dragging.
  const [override, setOverride] = useState<Record<string, { x: number; y: number }>>({});
  const [dragBlob, setDragBlob] = useState<string | null>(null);
  const [ghost, setGhost] = useState<{ p: SplitPerson; x: number; y: number } | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const filterId = useMemo(() => `goo-${Math.random().toString(36).slice(2)}`, []);

  const byId = useMemo(() => Object.fromEntries([payer, ...people].map((p) => [p.id, p])), [payer, people]);
  const nodes = [payer.id, ...onBill];
  const shares = previewEqualSplit(total, nodes);
  const slots = layout(nodes.length);
  const requested = onBill.reduce((s, id) => s + (shares[id] ?? 0), 0);

  // Freshly spawned blobs start at their override point, then spring to their slot next frame.
  useLayoutEffect(() => {
    const fresh = Object.keys(override).filter((id) => id !== dragBlob);
    if (fresh.length === 0) return;
    const raf = requestAnimationFrame(() =>
      requestAnimationFrame(() =>
        setOverride((o) => {
          const next = { ...o };
          fresh.forEach((id) => delete next[id]);
          return next;
        })
      )
    );
    return () => cancelAnimationFrame(raf);
  }, [override, dragBlob]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && phase === "open" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase, onClose]);

  const stagePoint = (clientX: number, clientY: number) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const sx = STAGE_W / rect.width;
    return {
      x: (clientX - rect.left) * sx - STAGE_W / 2,
      y: (clientY - rect.top) * sx - STAGE_H / 2,
      inside: clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom,
    };
  };

  const add = (id: string, at?: { x: number; y: number }) => {
    if (onBill.includes(id)) return;
    setOverride((o) => ({ ...o, [id]: at ?? { x: 0, y: 0 } }));
    setOnBill((b) => [...b, id]);
    navigator.vibrate?.(8);
  };
  const remove = (id: string) => setOnBill((b) => b.filter((x) => x !== id));

  // ── Drag an avatar from the row onto the bill ─────────────────
  const startAvatarDrag = (p: SplitPerson, ev: React.PointerEvent) => {
    if (readOnly || phase !== "open") return;
    const startX = ev.clientX;
    const startY = ev.clientY;
    let moved = false;
    const move = (e: PointerEvent) => {
      if (!moved && Math.hypot(e.clientX - startX, e.clientY - startY) < 6) return;
      moved = true;
      setGhost({ p, x: e.clientX, y: e.clientY });
    };
    const up = (e: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setGhost(null);
      if (!moved) {
        if (onBill.includes(p.id)) remove(p.id);
        else add(p.id);
        return;
      }
      const pt = stagePoint(e.clientX, e.clientY);
      if (pt?.inside) add(p.id, { x: pt.x, y: pt.y });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  // ── Pull a blob off the bill ──────────────────────────────────
  const startBlobDrag = (id: string, slot: { x: number; y: number }, ev: React.PointerEvent) => {
    if (readOnly || phase !== "open" || id === payer.id) return;
    ev.preventDefault();
    setDragBlob(id);
    const move = (e: PointerEvent) => {
      const pt = stagePoint(e.clientX, e.clientY);
      if (pt) setOverride((o) => ({ ...o, [id]: { x: pt.x, y: pt.y } }));
    };
    const up = (e: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      const pt = stagePoint(e.clientX, e.clientY);
      setDragBlob(null);
      setOverride((o) => {
        const next = { ...o };
        delete next[id];
        return next;
      });
      if (pt && Math.hypot(pt.x - slot.x, pt.y - slot.y) > 70) remove(id);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const confirm = async () => {
    if (phase !== "open") return;
    setPhase("saving");
    const ok = await onConfirm([payer.id, ...onBill]);
    if (!ok) return setPhase("open");
    setPhase("merging"); // blobs pull back into one, then the sheet folds into a pill
    window.setTimeout(() => setPhase("done"), 900);
    window.setTimeout(onClose, 3200);
  };

  const pos = (id: string, i: number) => {
    if (phase === "merging" || phase === "done") return { x: 0, y: 0, r: slots[0].r };
    const o = override[id];
    return { ...slots[i], ...(o ?? {}) };
  };

  const ctaLabel =
    onBill.length === 0
      ? "Keep it all on me"
      : payer.name === "You"
        ? `Request ${formatMoney(requested)}`
        : `Split ${formatMoney(requested)}`;

  if (phase === "done") {
    return (
      <div className="pointer-events-none fixed inset-x-0 bottom-6 z-[70] flex justify-center">
        <div className="split-sent inline-flex items-center gap-2 rounded-full bg-ink px-4 py-2.5 text-sm font-semibold text-white shadow-pop">
          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-500">
            <Check className="h-3.5 w-3.5" strokeWidth={3} />
          </span>
          {onBill.length === 0 ? "Expense added" : payer.name === "You" ? "Requests sent" : "Split saved"}
        </div>
      </div>
    );
  }

  return (
    <div
      className={`fixed inset-0 z-[60] flex items-end justify-center p-2 sm:items-center ${phase === "merging" ? "split-scrim-out" : "split-scrim-in"}`}
      onClick={() => phase === "open" && onClose()}
      role="dialog"
      aria-label={`Split ${formatMoney(total)}`}
    >
      <div
        className={`w-full max-w-md select-none rounded-[32px] bg-[#0c0c0d] p-5 text-white shadow-2xl ${phase === "merging" ? "split-sheet-out" : "split-sheet-in"}`}
        onClick={(e) => e.stopPropagation()}
        style={{ touchAction: "none" }}
      >
        <div className="flex items-start justify-between">
          <div>
            <h3 className="text-xl font-bold tracking-tight !text-white">Split {formatMoney(total)}</h3>
            <p className="text-xs text-white/45">
              {readOnly ? "How this bill is split" : "Drag friends onto the bill · pull them off to remove"}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-full bg-white/10 text-white/70 hover:bg-white/20"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Stage: gooey blobs (filtered SVG) with crisp labels on top */}
        <div ref={stageRef} className="relative mx-auto my-2 w-full max-w-[320px]" style={{ aspectRatio: `${STAGE_W} / ${STAGE_H}` }}>
          <svg viewBox={`${-STAGE_W / 2} ${-STAGE_H / 2} ${STAGE_W} ${STAGE_H}`} className="absolute inset-0 h-full w-full" aria-hidden>
            <defs>
              <filter id={filterId} x="-50%" y="-50%" width="200%" height="200%">
                <feGaussianBlur in="SourceGraphic" stdDeviation="9" result="blur" />
                <feColorMatrix in="blur" mode="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -9" />
              </filter>
            </defs>
            <g filter={`url(#${filterId})`}>
              {nodes.map((id, i) => {
                const p = pos(id, i);
                return (
                  <circle
                    key={id}
                    r={1}
                    fill="#fff"
                    style={{
                      transform: `translate(${p.x}px, ${p.y}px) scale(${p.r})`,
                      transition: dragBlob === id ? "none" : SPRING,
                    }}
                  />
                );
              })}
            </g>
          </svg>
          {nodes.map((id, i) => {
            const p = pos(id, i);
            const person = byId[id];
            const isPayer = id === payer.id;
            const hidden = phase === "merging" && !isPayer;
            const big = p.r >= 56;
            return (
              <div
                key={id}
                onPointerDown={(e) => startBlobDrag(id, slots[i], e)}
                className={`absolute flex -translate-x-1/2 -translate-y-1/2 flex-col items-center justify-center rounded-full text-ink ${isPayer || readOnly ? "" : "cursor-grab active:cursor-grabbing"}`}
                style={{
                  left: `${50 + (p.x / STAGE_W) * 100}%`,
                  top: `${50 + (p.y / STAGE_H) * 100}%`,
                  width: `${((p.r * 2) / STAGE_W) * 100}%`,
                  aspectRatio: "1",
                  transition:
                    dragBlob === id
                      ? "opacity 200ms"
                      : "left 560ms cubic-bezier(0.34,1.45,0.5,1), top 560ms cubic-bezier(0.34,1.45,0.5,1), width 560ms, opacity 200ms",
                  opacity: hidden ? 0 : 1,
                  touchAction: "none",
                }}
              >
                {isPayer ? (
                  <span className="text-[9px] font-medium text-neutral-400">{payer.name === "You" ? "You pay" : `${payer.name} pays`}</span>
                ) : (
                  person && <Avatar p={person} size={Math.max(14, p.r * 0.42)} />
                )}
                <span className={`font-bold tabular-nums tracking-tight ${big ? "text-2xl" : p.r >= 40 ? "text-sm" : "text-xs"}`}>
                  {formatMoney(phase === "merging" ? total : shares[id] ?? 0)}
                </span>
              </div>
            );
          })}
        </div>

        {/* Friends row */}
        <div className="flex justify-center gap-4 overflow-x-auto pb-1">
          {people.map((p) => {
            const picked = onBill.includes(p.id);
            return (
              <button
                key={p.id}
                type="button"
                onPointerDown={(e) => startAvatarDrag(p, e)}
                className={`flex w-14 flex-shrink-0 flex-col items-center gap-1 transition ${picked ? "opacity-100" : "opacity-80 hover:opacity-100"} ${readOnly ? "cursor-default" : "cursor-grab"}`}
                style={{ touchAction: "none" }}
              >
                <span className="relative">
                  <span className={ghost?.p.id === p.id ? "opacity-30" : ""}>
                    <Avatar p={p} size={44} />
                  </span>
                  {picked && (
                    <span className="absolute -bottom-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-white text-ink ring-2 ring-[#0c0c0d]">
                      <Check className="h-2.5 w-2.5" strokeWidth={3.5} />
                    </span>
                  )}
                </span>
                <span className={`w-full truncate text-center text-[11px] ${picked ? "text-white" : "text-white/45"}`}>{p.name}</span>
              </button>
            );
          })}
          {people.length === 0 && <p className="py-3 text-xs text-white/45">Invite people to the group to split with them.</p>}
        </div>

        {!readOnly && (
          <button
            type="button"
            onClick={confirm}
            disabled={phase !== "open"}
            className={`mt-4 w-full rounded-full py-3.5 text-sm font-semibold transition ${
              onBill.length > 0 ? "bg-white text-ink hover:bg-neutral-200" : "bg-white/10 text-white/70 hover:bg-white/15"
            } disabled:opacity-70`}
          >
            {phase === "saving" ? "Saving…" : ctaLabel}
          </button>
        )}
      </div>

      {ghost && (
        <div className="pointer-events-none fixed z-[80] -translate-x-1/2 -translate-y-1/2 scale-110 drop-shadow-xl" style={{ left: ghost.x, top: ghost.y }}>
          <Avatar p={ghost.p} size={48} />
        </div>
      )}
    </div>
  );
};

export default SplitSheet;
