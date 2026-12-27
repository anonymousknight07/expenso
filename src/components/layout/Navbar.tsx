import { Link } from "react-router-dom";

/** Public (signed-out) top bar — floating white pill, like the reference header. */
const Navbar = () => (
  <header className="sticky top-0 z-50 px-4 pt-4">
    <div className="mx-auto flex h-14 max-w-6xl items-center justify-between rounded-full bg-white pl-4 pr-2 shadow-card sm:pl-5 sm:pr-3">
      <Link to="/" className="flex shrink-0 items-center gap-2 sm:gap-2.5">
        <img src="/logo-mark.png" alt="" className="h-7 w-7 object-contain" />
        <span className="text-lg font-bold tracking-tight text-ink">Expenso</span>
      </Link>
      <div className="flex shrink-0 items-center sm:gap-1">
        <Link to="/login" className="whitespace-nowrap rounded-full px-3 py-2 text-sm sm:px-4 font-medium text-neutral-600 transition-colors hover:bg-black/[0.05] hover:text-ink">
          Login
        </Link>
        <Link to="/register" className="whitespace-nowrap rounded-full bg-ink px-4 py-2 text-sm sm:px-5 font-medium text-white transition-colors hover:bg-neutral-800">
          Sign up
        </Link>
      </div>
    </div>
  </header>
);

export default Navbar;
