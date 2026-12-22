import { useEffect, useRef, useState } from "react";
import { Menu, ChevronDown, CalendarDays, Bell } from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";
import type { User } from "@supabase/supabase-js";
import { useCurrency } from "../../contexts/CurrencyContext";
import { SalarySettingsModal } from "../common/SalarySettingsModal";
import { ALL_ITEMS } from "./navItems";
import {
  AppNotification,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from "../../services/notificationService";

interface Props {
  user: User;
  onMenu: () => void;
}

const Topbar = ({ user, onMenu }: Props) => {
  const { currency, setCurrency, availableCurrencies, payCycleType, salaryDay } = useCurrency();
  const [currencyOpen, setCurrencyOpen] = useState(false);
  const [salaryOpen, setSalaryOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [notes, setNotes] = useState<AppNotification[]>([]);
  const ref = useRef<HTMLDivElement>(null);
  const notesRef = useRef<HTMLDivElement>(null);
  const location = useLocation();
  const navigate = useNavigate();

  const unread = notes.filter((note) => !note.read_at).length;

  const refreshNotes = () => {
    listNotifications()
      .then(setNotes)
      .catch(() => setNotes([]));
  };

  useEffect(() => {
    refreshNotes();
    const timer = window.setInterval(refreshNotes, 20000);
    const onVisible = () => {
      if (document.visibilityState === "visible") refreshNotes();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [user, location.pathname]);

  useEffect(() => {
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setCurrencyOpen(false);
      if (notesRef.current && !notesRef.current.contains(e.target as Node)) setNotesOpen(false);
    };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);

  const openNote = async (note: AppNotification) => {
    setNotesOpen(false);
    if (!note.read_at) {
      setNotes((current) => current.map((item) => (item.id === note.id ? { ...item, read_at: new Date().toISOString() } : item)));
      markNotificationRead(note.id).catch(() => refreshNotes());
    }
    if (note.href) navigate(note.href);
  };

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

        <div className="relative" ref={notesRef}>
          <button
            type="button"
            onClick={() => setNotesOpen((open) => !open)}
            className="relative flex h-10 w-10 items-center justify-center rounded-full bg-white text-ink shadow-card transition hover:bg-neutral-50"
            aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}
          >
            <Bell className="h-4 w-4" />
            {unread > 0 && (
              <span className="absolute -right-0.5 -top-0.5 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-yellow px-1 text-[10px] font-bold text-white">
                {unread > 9 ? "9+" : unread}
              </span>
            )}
          </button>
          {notesOpen && (
            <div className="fixed inset-x-3 top-16 z-50 mt-1 overflow-hidden rounded-2xl sm:absolute sm:inset-x-auto sm:right-0 sm:mt-2 sm:w-80 bg-white shadow-pop ring-1 ring-black/5">
              <div className="flex items-center justify-between px-4 py-3">
                <p className="text-sm font-semibold text-ink">Notifications</p>
                {unread > 0 && (
                  <button
                    type="button"
                    className="text-xs font-medium text-yellow-600 hover:text-yellow-700"
                    onClick={() => {
                      setNotes((current) => current.map((item) => ({ ...item, read_at: item.read_at ?? new Date().toISOString() })));
                      markAllNotificationsRead().catch(() => refreshNotes());
                    }}
                  >
                    Mark all read
                  </button>
                )}
              </div>
              <div className="max-h-[60vh] overflow-y-auto border-t border-black/5 sm:max-h-80">
                {notes.length === 0 ? (
                  <p className="px-4 py-6 text-sm text-neutral-500">No notifications yet.</p>
                ) : (
                  notes.map((note) => (
                    <button
                      key={note.id}
                      type="button"
                      onClick={() => openNote(note)}
                      className={`block w-full px-4 py-3 text-left transition hover:bg-black/[0.03] ${note.read_at ? "" : "bg-yellow-50/60"}`}
                    >
                      <p className="break-words text-sm font-semibold text-ink">{note.title}</p>
                      <p className="mt-0.5 break-words text-xs leading-snug text-neutral-600">{note.body}</p>
                      <p className="mt-1 text-[11px] text-neutral-400">{new Date(note.created_at).toLocaleString()}</p>
                    </button>
                  ))
                )}
              </div>
            </div>
          )}
        </div>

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
