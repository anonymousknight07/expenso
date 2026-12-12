import { Link, useLocation, useNavigate } from "react-router-dom";
import { useEffect, useState } from "react";
import { LogOut, X, ArrowRight } from "lucide-react";
import type { User } from "@supabase/supabase-js";
import { supabase } from "../../lib/supabase";
import { listMyInvitations } from "../../services/groupService";
import { PRIMARY_ITEMS, MORE_ITEMS, type NavItem } from "./navItems";

interface Props {
  user: User;
  open: boolean;
  onClose: () => void;
}

const Sidebar = ({ user, open, onClose }: Props) => {
  const location = useLocation();
  const navigate = useNavigate();
  const [pendingInvites, setPendingInvites] = useState(0);

  useEffect(() => {
    const refresh = () =>
      listMyInvitations()
        .then((rows) => setPendingInvites(rows.length))
        .catch(() => setPendingInvites(0));
    refresh();
    window.addEventListener("expenso:invitations-changed", refresh);
    return () => window.removeEventListener("expenso:invitations-changed", refresh);
  }, [user, location.pathname]);

  const isActive = (path: string) =>
    location.pathname === path || location.pathname.startsWith(`${path}/`);

  const signOut = async () => {
    await supabase.auth.signOut();
    navigate("/");
  };

  const renderItem = (item: NavItem) => {
    const Icon = item.icon;
    const active = isActive(item.path);
    return (
      <Link
        key={item.path}
        to={item.path}
        onClick={onClose}
        className={`group flex items-center gap-3 rounded-full px-4 py-2.5 text-sm font-medium transition-colors ${
          active ? "bg-ink text-white" : "text-neutral-600 hover:bg-black/[0.05] hover:text-ink"
        }`}
      >
        <Icon className="h-[18px] w-[18px] flex-shrink-0" strokeWidth={active ? 2.2 : 1.8} />
        <span className="flex-1 truncate">{item.name}</span>
        {item.path === "/groups" && pendingInvites > 0 && (
          <span className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-yellow px-1 text-[10px] font-bold text-white">
            {pendingInvites}
          </span>
        )}
      </Link>
    );
  };

  return (
    <>
      {open && (
        <div className="fixed inset-0 z-40 bg-black/[0.05] backdrop-blur-sm lg:hidden" onClick={onClose} />
      )}
      <aside
        className={`fixed inset-y-0 left-0 z-50 flex w-[272px] flex-col bg-white p-4 shadow-pop transition-transform duration-300 lg:sticky lg:top-4 lg:z-auto lg:h-[calc(100vh-2rem)] lg:w-[248px] lg:flex-shrink-0 lg:translate-x-0 lg:rounded-[28px] lg:shadow-card ${
          open ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="mb-5 flex items-center justify-between px-2 pt-1">
          <Link to="/assistant" onClick={onClose} className="flex items-center gap-2.5">
            <img src="/logo-mark.png" alt="" className="h-8 w-8 rounded-xl object-contain" />
            <span className="text-lg font-bold tracking-tight text-ink">Expenso</span>
          </Link>
          <button onClick={onClose} className="rounded-full p-1.5 text-neutral-500 hover:bg-black/5 lg:hidden" aria-label="Close menu">
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav className="flex-1 space-y-1 overflow-y-auto pr-1">
          {PRIMARY_ITEMS.map(renderItem)}
          <p className="px-4 pb-1 pt-4 text-[11px] font-semibold uppercase tracking-wider text-neutral-400">More tools</p>
          {MORE_ITEMS.map(renderItem)}
        </nav>

        <Link
          to="/assistant"
          onClick={onClose}
          className="hero-gradient mt-3 block p-4 !rounded-3xl"
        >
          <p className="relative z-10 text-xs font-medium text-white/70">Penny AI</p>
          <p className="relative z-10 mt-1 text-lg font-semibold leading-tight text-white">
            Say it.<br />
            <span className="text-ember-200">Penny logs it.</span>
          </p>
          <span className="relative z-10 mt-3 inline-flex h-8 w-8 items-center justify-center rounded-full bg-white text-ink">
            <ArrowRight className="h-4 w-4" />
          </span>
        </Link>

        <button
          onClick={signOut}
          className="mt-3 flex items-center gap-3 rounded-full px-4 py-2.5 text-sm font-medium text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-ink"
        >
          <LogOut className="h-[18px] w-[18px]" strokeWidth={1.8} />
          Sign out
        </button>
      </aside>
    </>
  );
};

export default Sidebar;
