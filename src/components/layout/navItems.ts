import {
  Sparkles, LayoutDashboard, Receipt, Wallet, PiggyBank, Users, BarChart3,
  Repeat, HandCoins, Smartphone, FileUp, Trophy, Newspaper, ScanLine, Banknote,
  type LucideIcon,
} from "lucide-react";

export interface NavItem {
  name: string;
  path: string;
  icon: LucideIcon;
}

export const PRIMARY_ITEMS: NavItem[] = [
  { name: "Penny AI", path: "/assistant", icon: Sparkles },
  { name: "Dashboard", path: "/dashboard", icon: LayoutDashboard },
  { name: "Expenses", path: "/expenses", icon: Receipt },
  { name: "Income", path: "/income", icon: Banknote },
  { name: "Budget", path: "/budget", icon: PiggyBank },
  { name: "Groups", path: "/groups", icon: Users },
  { name: "Reports", path: "/reports", icon: BarChart3 },
];

export const MORE_ITEMS: NavItem[] = [
  { name: "Recurring", path: "/recurring", icon: Repeat },
  { name: "Spent on Me", path: "/spent-on-me", icon: HandCoins },
  { name: "UPI Sync", path: "/upi-sync", icon: Smartphone },
  { name: "Import Statement", path: "/import", icon: FileUp },
  { name: "Achievements", path: "/achievements", icon: Trophy },
  { name: "Market News", path: "/market", icon: Newspaper },
  { name: "Receipt Scan", path: "/receipt-scanner", icon: ScanLine },
];

export const ALL_ITEMS = [...PRIMARY_ITEMS, ...MORE_ITEMS];
// Wallet kept exported-by-import for potential reuse
export { Wallet };
