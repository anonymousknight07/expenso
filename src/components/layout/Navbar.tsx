import { Link } from "react-router-dom";

/** Public (signed-out) top bar — floating white pill, like the reference header. */
const Navbar = () => (
  <header className="sticky top-0 z-50 px-4 pt-4">
    <div className="mx-auto flex h-14 max-w-6xl items-center justify-between rounded-full bg-white px-3 pl-5 shadow-card">
      <Link to="/" className="flex items-center gap-2.5">
        <img src="/logo-mark.png" alt="" className="h-7 w-7 object-contain" />
        <span className="text-lg font-bold tracking-tight text-ink">Expenso</span>
      </Link>
      <div className="flex items-center gap-1">
        <Link to="/login" className="rounded-full px-4 py-2 text-sm font-medium text-neutral-600 transition-colors hover:bg-black/[0.05] hover:text-ink">
          Login
        </Link>
        <Link to="/register" className="rounded-full bg-ink px-5 py-2 text-sm font-medium text-white transition-colors hover:bg-neutral-800">
          Sign up
        </Link>
      </div>
    </div>
  </header>
);

export default Navbar;
