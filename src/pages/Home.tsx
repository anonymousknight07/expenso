import { ArrowRight, Sparkles, Receipt, PiggyBank, TrendingUp, BarChart3, ArrowUpRight, ArrowDownRight, ChevronDown } from 'lucide-react';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { User } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';

const CommunityMap = lazy(() => import('../components/community/CommunityMap'));

const FEATURES = [
  { icon: Receipt, title: 'Expense tracking', body: 'Every rupee categorised, searchable and ready to review.' },
  { icon: PiggyBank, title: 'Budget planning', body: 'Set limits by category and watch progress fill in real time.' },
  { icon: TrendingUp, title: 'Income management', body: 'Track multiple sources and see how your earnings move.' },
  { icon: BarChart3, title: 'Smart analytics', body: 'Reports that explain your habits, not just list them.' },
];

const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const VALUES = [1240.5, 1480.2, 1310.75, 1690.4, 1560.1, 1920.8, 1548.24, 2010.6, 1740.3, 1880.9, 1620.45, 2150.0];
const RANGES = { 'Year': 12, '6 months': 6, '3 months': 3 } as const;
type Range = keyof typeof RANGES;

const CARDS = [
  { label: 'Balance', tail: '•••• 9286', whole: '₹12,680', cents: '.42', delta: '2.46% this month', up: true },
  { label: 'Savings', tail: 'Goal 62%', whole: '₹48,210', cents: '.00', delta: '8.10% this month', up: true },
  { label: 'Spent this month', tail: 'Budget ₹30k', whole: '₹18,904', cents: '.75', delta: '1.84% vs last', up: false },
];

const money = (n: number) => {
  const [w, c] = n.toFixed(2).split('.');
  return { whole: '₹' + Number(w).toLocaleString('en-IN'), cents: '.' + c };
};

/** Swipeable stack of frosted cards: drag left/right (mouse or touch) to cycle. */
const CardStack = () => {
  const [top, setTop] = useState(0);
  const [dx, setDx] = useState(0);
  const [dragging, setDragging] = useState(false);
  const startX = useRef(0);
  const n = CARDS.length;

  const finish = () => {
    if (!dragging) return;
    setDragging(false);
    if (Math.abs(dx) > 70) setTop((t) => (dx < 0 ? (t + 1) % n : (t - 1 + n) % n));
    setDx(0);
  };

  return (
    <div className="mx-auto w-full max-w-sm select-none lg:mt-4">
      <div
        className="relative h-[210px] touch-pan-y cursor-grab active:cursor-grabbing"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') setTop((t) => (t - 1 + n) % n);
          if (e.key === 'ArrowRight') setTop((t) => (t + 1) % n);
        }}
        onPointerDown={(e) => {
          startX.current = e.clientX;
          setDragging(true);
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => dragging && setDx(e.clientX - startX.current)}
        onPointerUp={finish}
        onPointerCancel={finish}
      >
        {[2, 1, 0].map((depth) => {
          const c = CARDS[(top + depth) % n];
          const isTop = depth === 0;
          const style: React.CSSProperties = isTop
            ? { transform: `translateX(${dx}px) rotate(${dx / 18}deg)`, opacity: 1 - Math.min(Math.abs(dx) / 500, 0.4), transition: dragging ? 'none' : 'transform .35s cubic-bezier(.2,.8,.2,1), opacity .35s' }
            : { transform: `translateY(${-depth * 12}px) scale(${1 - depth * 0.05})`, opacity: 1 - depth * 0.3, transition: 'transform .35s, opacity .35s' };
          return (
            <div key={(top + depth) % n} style={{ ...style, zIndex: 10 - depth }} className="absolute inset-x-0 bottom-0 rounded-[28px] bg-white/20 p-6 text-center backdrop-blur-md ring-1 ring-white/20">
              <div className="flex items-center justify-between text-xs text-white/80"><span>{c.tail}</span><span>{c.label}</span></div>
              <p className="mt-5 text-4xl font-semibold tracking-tight text-white">{c.whole}<span className="text-white/60">{c.cents}</span></p>
              <span className="mt-3 inline-flex items-center gap-1 rounded-full bg-white/20 px-3 py-1 text-xs text-white">
                {c.up ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />} {c.delta}
              </span>
            </div>
          );
        })}
      </div>
      <div className="mt-4 flex items-center justify-center gap-2">
        {CARDS.map((_, i) => (
          <button key={i} aria-label={`Show card ${i + 1}`} onClick={() => setTop(i)} className={`h-1.5 rounded-full transition-all ${i === top ? 'w-6 bg-white' : 'w-1.5 bg-white/50'}`} />
        ))}
      </div>
      <p className="mt-2 text-center text-[11px] text-white/60">Swipe or drag to switch cards</p>
    </div>
  );
};

/** Interactive overview: hover / touch / drag across bars, switch range. */
const OverviewChart = () => {
  const [range, setRange] = useState<Range>('Year');
  const [menu, setMenu] = useState(false);
  const count = RANGES[range];
  const data = VALUES.slice(12 - count).map((v, i) => ({ v, m: MONTHS[12 - count + i] }));
  const [sel, setSel] = useState(data.length > 6 ? 6 : data.length - 1);
  const idx = Math.min(sel, data.length - 1);
  const max = Math.max(...data.map((d) => d.v));
  const cur = data[idx];
  const prev = data[idx - 1]?.v ?? VALUES[12 - count - 1] ?? cur.v;
  const pct = ((cur.v - prev) / prev) * 100;
  const { whole, cents } = money(cur.v);
  const ref = useRef<HTMLDivElement>(null);
  const scrub = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    const i = Math.floor(((clientX - r.left) / r.width) * data.length);
    setSel(Math.max(0, Math.min(data.length - 1, i)));
  };

  return (
    <div className="glass-card relative z-10 p-6 lg:col-span-3">
      <div className="flex items-center justify-between">
        <p className="stat-label">Overview</p>
        <div className="relative">
          <button onClick={() => setMenu((m) => !m)} className="inline-flex items-center gap-1 rounded-full bg-black/[0.05] px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-black/10">
            {range} <ChevronDown className="h-3 w-3" />
          </button>
          {menu && (
            <div className="absolute right-0 z-30 mt-2 w-32 rounded-2xl bg-white py-1 shadow-pop ring-1 ring-black/5">
              {(Object.keys(RANGES) as Range[]).map((r) => (
                <button key={r} onClick={() => { setRange(r); setSel(RANGES[r] - 1 > 5 ? 6 : RANGES[r] - 1); setMenu(false); }} className={`block w-full px-4 py-2 text-left text-sm hover:bg-black/[0.04] ${r === range ? 'font-semibold' : 'text-neutral-600'}`}>{r}</button>
              ))}
            </div>
          )}
        </div>
      </div>
      <p className="amt mt-2 text-4xl font-semibold tracking-tight">{whole}<i>{cents}</i></p>
      <p className="mt-1 text-sm text-neutral-500">for {cur.m} 2026</p>

      <div
        ref={ref}
        className="relative mt-10 flex h-40 touch-none cursor-crosshair items-end gap-1.5 sm:gap-2"
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); scrub(e.clientX); }}
        onPointerMove={(e) => scrub(e.clientX)}
      >
        {data.map((d, i) => (
          <div key={d.m} className="relative flex h-full flex-1 items-end">
            {i === idx && (
              <div className={`pointer-events-none absolute z-10 whitespace-nowrap ${i === 0 ? 'left-0' : i === data.length - 1 ? 'right-0' : 'left-1/2 -translate-x-1/2'} rounded-2xl bg-ink px-3 py-1.5 text-xs text-white shadow-pop`}
                   style={{ bottom: `calc(${(d.v / max) * 100}% + 10px)`, top: 'auto', height: 'fit-content' }}>
                <span className="font-semibold">{money(d.v).whole}</span>
                <span className={`ml-2 rounded-full bg-white px-1.5 py-0.5 text-[10px] font-semibold ${pct >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>{pct >= 0 ? '↗' : '↘'} {Math.abs(pct).toFixed(2)}%</span>
              </div>
            )}
            <div className={`w-full rounded-full transition-all duration-300 ${i === idx ? 'bg-ink' : 'bg-neutral-200 hover:bg-neutral-300'}`} style={{ height: `${(d.v / max) * 88}%` }} />
          </div>
        ))}
      </div>
      <div className="mt-2 flex gap-1.5 sm:gap-2">
        {data.map((d, i) => (
          <span key={d.m} className={`flex min-w-0 flex-1 justify-center text-[11px] ${i === idx ? 'font-semibold text-ink' : 'text-neutral-400'}`}>
            {/* Twelve labels don't fit on a phone: show every second one, always including the chosen month */}
            <span className={data.length > 6 && i % 2 !== idx % 2 ? 'hidden sm:inline' : ''}>{d.m}</span>
          </span>
        ))}
      </div>
    </div>
  );
};

const Home = () => {
  const navigate = useNavigate();
  const [user, setUser] = useState<User | null>(null);

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => setUser(session?.user ?? null));
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_e, session) => setUser(session?.user ?? null));
    return () => subscription.unsubscribe();
  }, []);

  const start = () => navigate(user ? '/assistant' : '/register');

  return (
    <div className="mx-auto max-w-6xl px-4 pb-12 pt-6">
      {/* Hero */}
      <section className="hero-gradient px-6 pb-24 pt-12 sm:px-12 sm:pt-16 lg:min-h-[560px]">
        <div className="relative z-10 grid gap-10 lg:grid-cols-[1.15fr_1fr] lg:items-start">
          <div>
            <p className="text-sm text-white/75">Track your balance, recent activity, and financial goals.</p>
            <h1 className="mt-3 text-5xl font-semibold leading-[1.02] tracking-tight text-white sm:text-6xl lg:text-7xl">
              All spent?<br />No saving?<br />Meet Expenso.
            </h1>
            <p className="mt-6 max-w-md text-base text-white/80">
              Tell <span className="font-semibold text-white">Penny</span>, your AI finance assistant, what you earned or spent in plain language. It handles the rest. No forms, no friction.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <button onClick={start} className="inline-flex items-center gap-2 rounded-full bg-white px-6 py-3 text-sm font-medium text-ink transition hover:bg-neutral-100">
                <Sparkles className="h-4 w-4" /> Get started
              </button>
              <button onClick={() => navigate('/login')} className="inline-flex items-center gap-2 rounded-full bg-white px-6 py-3 text-sm font-medium text-ink transition hover:bg-neutral-100">
                Login <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>

          <CardStack />
        </div>
      </section>

      {/* Bento */}
      <section className="-mt-16 grid grid-cols-1 gap-4 px-2 sm:px-4 lg:grid-cols-4">
        <OverviewChart />

        <div className="glass-card relative z-10 flex flex-col justify-between p-6">
          <div className="flex h-10 w-10 items-center justify-center rounded-full bg-ink text-white"><Sparkles className="h-5 w-5" /></div>
          <div className="mt-8">
            <p className="text-xl font-semibold leading-snug">“I spent ₹450 on dinner yesterday.”</p>
            <p className="mt-2 text-sm text-neutral-500">Penny logs it, tags it, and updates your budget instantly.</p>
          </div>
        </div>

        {FEATURES.map(({ icon: Icon, title, body }) => (
          <div key={title} className="glass-card p-6 transition-transform hover:-translate-y-0.5">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-yellow/10 text-yellow"><Icon className="h-5 w-5" /></div>
            <h3 className="mt-5 text-lg">{title}</h3>
            <p className="mt-1 text-sm text-neutral-500">{body}</p>
          </div>
        ))}
      </section>

      <Suspense fallback={null}>
        <CommunityMap signedIn={!!user} onJoin={start} />
      </Suspense>
    </div>
  );
};

export default Home;
