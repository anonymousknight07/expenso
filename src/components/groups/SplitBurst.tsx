import { useEffect } from "react";
import { Plus } from "lucide-react";

export interface SplitShare {
  name: string;
  amount: number;
}

interface Props {
  description: string;
  total: number;
  shares: SplitShare[];
  formatMoney: (n: number) => string;
  onClose: () => void;
}

/** The total breaks apart into each person's share, then a + Split pill lands. */
const SplitBurst = ({ description, total, shares, formatMoney, onClose }: Props) => {
  useEffect(() => {
    const t = window.setTimeout(onClose, 2800);
    return () => window.clearTimeout(t);
  }, [onClose]);

  const others = shares.filter((s) => s.name !== "You").length;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-ink/55 p-6 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-label="Split added"
    >
      <div className="w-full max-w-md" onClick={(e) => e.stopPropagation()}>
        <p className="text-center text-sm font-medium text-white/70">{description}</p>
        <p className="split-total mt-2 text-center text-4xl font-bold tracking-tight text-white">{formatMoney(total)}</p>

        <div className="relative mx-auto mt-8 h-24">
          {shares.map((share, i) => {
            const spread = shares.length <= 1 ? 0 : ((i / (shares.length - 1)) - 0.5) * Math.min(320, 72 * shares.length);
            return (
              <div
                key={`${share.name}-${i}`}
                className="split-chip absolute left-1/2 top-0 w-28 rounded-2xl bg-white px-3 py-2 text-center shadow-pop"
                style={{ ["--x" as string]: `${spread}px`, animationDelay: `${160 + i * 80}ms` }}
              >
                <p className="truncate text-[11px] font-medium text-neutral-500">{share.name}</p>
                <p className="text-sm font-bold text-ink">{formatMoney(share.amount)}</p>
              </div>
            );
          })}
        </div>

        <div className="mt-6 flex flex-col items-center gap-3">
          <span className="split-pill inline-flex items-center gap-1 rounded-full bg-ink px-3 py-1.5 text-xs font-semibold text-white shadow-pop">
            <Plus className="h-3.5 w-3.5" strokeWidth={2.4} />
            Split
          </span>
          {others > 0 && (
            <p className="split-note text-center text-xs text-white/70">
              {others === 1 ? "They'll get a notification about this split." : "Everyone else in this split will get a notification."}
            </p>
          )}
        </div>
      </div>
    </div>
  );
};

export default SplitBurst;
