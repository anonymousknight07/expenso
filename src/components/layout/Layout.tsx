import React, { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import type { User } from "@supabase/supabase-js";
import { supabase } from "../../lib/supabase";
import Navbar from "./Navbar";
import Footer from "./Footer";
import Sidebar from "./Sidebar";
import Topbar from "./Topbar";

interface LayoutProps {
  children: React.ReactNode;
}

const Layout: React.FC<LayoutProps> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const location = useLocation();

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      setUser(session?.user ?? null);
      setReady(true);
    });
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_e, session) => setUser(session?.user ?? null));
    return () => subscription.unsubscribe();
  }, []);


  useEffect(() => setDrawerOpen(false), [location.pathname]);

  // Signed-in: app shell with floating sidebar
  if (user) {
    return (
      <div className="min-h-screen bg-canvas lg:flex lg:gap-4 lg:p-4">
        <Sidebar user={user} open={drawerOpen} onClose={() => setDrawerOpen(false)} />
        <div className="flex min-h-screen min-w-0 flex-1 flex-col lg:min-h-[calc(100vh-2rem)]">
          <Topbar user={user} onMenu={() => setDrawerOpen(true)} />
          <main className="flex-grow">{children}</main>
        </div>
      </div>
    );
  }

  // Signed-out / marketing pages
  return (
    <div className="flex min-h-screen flex-col bg-canvas">
      <Navbar />
      <main className="flex-grow">{ready ? children : null}</main>
      <Footer />
    </div>
  );
};

export default Layout;
