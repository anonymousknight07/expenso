import { useEffect, useRef, useState } from "react";
import { Menu, ChevronDown, CalendarDays } from "lucide-react";
import { useLocation } from "react-router-dom";
import type { User } from "@supabase/supabase-js";
import { useCurrency } from "../../contexts/CurrencyContext";
import { SalarySettingsModal } from "../common/SalarySettingsModal";
import { ALL_ITEMS } from "./navItems";

interface Props {
  user: User;
  onMenu: () => void;
}

const Topbar = ({ user, onMenu }: Props) => {
  const { currency, setCurrency, availableCurrencies, payCycleType, salaryDay } = useCurrency();
  const [currencyOpen, setCurrencyOpen] = useState(false);
  const [salaryOpen, setSalaryOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const location = useLocation();

  useEffect(() => {
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setCurrencyOpen(false);
    };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);

  const current = ALL_ITEMS.find(
    (i) => location.pathname === i.path || location.pathname.startsWith(`${i.path}/`)
  );
  const initial = (user.email ?? "U").charAt(0).toUpperCase();

  return (
    <>
      <header className="sticky top-0 z-30 flex items-center gap-3 bg-canvas/85 px-4 py-3 backdrop-blur-md lg:static lg:bg-transparent lg:px-2 lg:pb-3 lg:pt-0 lg:backdrop-blur-none">
        <button
          onClick={onMenu}
          className="rounded-full bg-white p-2.5 text-ink shadow-card lg:hidden"
          aria-label="Open menu"
        >
          <Menu className="h-5 w-5" />
        </button>
        <h2 className="flex-1 truncate text-base font-semibold text-ink lg:pl-2 lg:text-lg">
          {current?.name ?? "Expenso"}
        </h2>

        <button
          onClick={() => setSalaryOpen(true)}
          title="Payday & Cycle Settings"
          className="hidden items-center gap-2 rounded-full bg-white px-4 py-2 text-sm font-medium text-ink shadow-card transition hover:bg-neutral-50 sm:flex"
        >
          <CalendarDays className="h-4 w-4 text-yellow" />
          {payCycleType === "salary" ? `Payday · ${salaryDay}th` : "Calendar month"}
        </button>

        <div className="relative" ref={ref}>
          <button
            onClick={() => setCurrencyOpen((o) => !o)}
            className="flex items-center gap-1.5 rounded-full bg-white px-4 py-2 text-sm font-medium text-ink shadow-card transition hover:bg-neutral-50"
          >
            {currency.code}
            <ChevronDown className={`h-3.5 w-3.5 text-neutral-500 transition-transform ${currencyOpen ? "rotate-180" : ""}`} />
          </button>
          {currencyOpen && (
            <div className="absolute right-0 z-50 mt-2 max-h-64 w-52 overflow-y-auto rounded-2xl bg-white py-1.5 shadow-pop ring-1 ring-black/5">
              {availableCurrencies.map((c) => (
                <button
                  key={c.code}
                  onClick={() => {
                    setCurrency(c);
                    setCurrencyOpen(false);
                  }}
                  className={`block w-full px-4 py-2 text-left text-sm transition-colors hover:bg-black/[0.04] ${
                    c.code === currency.code ? "font-semibold text-ink" : "text-neutral-600"
                  }`}
                >
                  {c.code} <span className="text-neutral-400">({c.symbol})</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div
          title={user.email ?? ""}
          className="flex h-10 w-10 items-center justify-center rounded-full bg-ink text-sm font-semibold text-white"
        >
          {initial}
        </div>
      </header>
      <SalarySettingsModal isOpen={salaryOpen} onClose={() => setSalaryOpen(false)} />
    </>
  );
};

export default Topbar;
