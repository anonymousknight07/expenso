import { useLocation } from "react-router-dom";
import { useState, useEffect, useRef } from "react";
import { MessageSquare, X, Send, Loader2, Flame, Sparkles, Maximize2 } from "lucide-react";
import { supabase } from "../../lib/supabase";
import { useCurrency } from "../../contexts/CurrencyContext";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

interface Message {
  role: "user" | "assistant";
  content: string;
}

interface DashboardFinancialData {
  totalIncome: number;
  totalExpenses: number;
  balance: number;
  savingsRate: number;
  recentExpenses: { description: string; amount: number; category: string; date: string }[];
  overBudgets: { category: string; amount: number; spent: number }[];
  goals: { title: string; target_amount: number; current_amount: number }[];
}

const ROAST_PROMPTS = [
  "Savage Roast My Dashboard Data!",
  "Roast My Food & Delivery Obsession",
  "Roast My Over-Budget Violations",
  "Am I Speedrunning Bankruptcy?",
];

const MENTOR_PROMPTS = [
  "How can I improve my savings rate?",
  "What's the 50/30/20 budget rule?",
  "Help me plan my financial goals",
  "How to build an emergency fund",
];

const BASIC_QUESTIONS = [
  "What is Expenso?",
  "Who developed Expenso?",
  "What features does Expenso have?",
];

const getRoastSystemPrompt = (sym: string) =>
  `You are Penny, an unsparingly savage, hilarious, and relentless AI Spending Roaster for Expenso created by Akshat. Your job is to analyze the user's REAL dashboard data (income, expenses, net deficit/surplus, category budgets, food delivery habits, and lagging goals) and roast them with brutal, sarcastic humor. ALWAYS use the user's current currency symbol (${sym}) for all financial amounts. If formatting tables, use standard markdown table syntax (which will render as clean tables). Use emojis (), hyperbole, and punchy jokes. Do not hold back on impulse purchases, blown budget limits, or negative balances!`;

const getMentorSystemPrompt = (sym: string) =>
  `You are Penny, a friendly, encouraging, and empowering AI Financial Mentor for Expenso created by Akshat. Focus on positive financial advice, budgeting tips, savings strategies, and app guidance in a warm, inspiring tone. ALWAYS use the user's current currency symbol (${sym}) for all monetary amounts.`;

import { getPayCycleRange, PayCycleType } from "../../utils/dateUtils";

const fetchRealDashboardData = async (
  userId: string,
  payCycleType: PayCycleType = 'calendar',
  salaryDay: number = 28
): Promise<DashboardFinancialData> => {
  const cycleRange = getPayCycleRange(null, payCycleType, salaryDay);
  const startStr = cycleRange.startDateStr;
  const endStr = cycleRange.endDateStr;

  // 1. Income total in this cycle
  const { data: incomeData } = await supabase
    .from("income")
    .select("amount, in_hand_amount, date")
    .eq("user_id", userId)
    .gte("date", startStr)
    .lte("date", endStr);

  const totalIncome = (incomeData || []).reduce(
    (sum, i) => sum + Number(i.in_hand_amount || i.amount || 0),
    0
  );

  // 2. Expenses in this cycle with category mappings
  const { data: expenseData } = await supabase
    .from("expenses")
    .select(`
      amount,
      description,
      date,
      expense_category_mappings (
        expense_categories (
          name,
          color
        )
      )
    `)
    .eq("user_id", userId)
    .gte("date", startStr)
    .lte("date", endStr)
    .order("date", { ascending: false });

  const formattedExpenses = (expenseData || []).map((e: any) => {
    const mapping = Array.isArray(e.expense_category_mappings)
      ? e.expense_category_mappings[0]
      : e.expense_category_mappings;
    const cat = Array.isArray(mapping?.expense_categories)
      ? mapping.expense_categories[0]
      : mapping?.expense_categories;
    return {
      description: e.description || "Expense",
      amount: Number(e.amount || 0),
      category: cat?.name || "Uncategorized",
      date: e.date,
    };
  });

  const totalExpenses = formattedExpenses.reduce(
    (sum, e) => sum + e.amount,
    0
  );
  const recentExpenses = formattedExpenses.slice(0, 10);

  // Calculate spent per category
  const categorySpentMap: Record<string, number> = {};
  formattedExpenses.forEach((exp) => {
    categorySpentMap[exp.category] = (categorySpentMap[exp.category] || 0) + exp.amount;
  });

  // 3. Category Budgets & Over-budget check
  const { data: budgetData } = await supabase
    .from("budgets")
    .select(`
      amount,
      category:expense_categories (
        name
      )
    `)
    .eq("user_id", userId);

  const overBudgets = (budgetData || [])
    .map((b: any) => {
      const catObj = Array.isArray(b.category) ? b.category[0] : b.category;
      const categoryName = catObj?.name || "Uncategorized";
      const budgetAmount = Number(b.amount || 0);
      const spent = categorySpentMap[categoryName] || 0;
      return {
        category: categoryName,
        amount: budgetAmount,
        spent,
      };
    })
    .filter((b) => b.spent > b.amount);

  // 4. Goals
  const { data: goalsData } = await supabase
    .from("goals")
    .select("title, target_amount, current_amount")
    .eq("user_id", userId);

  const balance = totalIncome - totalExpenses;
  const savingsRate =
    totalIncome > 0 ? Math.round(((totalIncome - totalExpenses) / totalIncome) * 100) : 0;

  return {
    totalIncome,
    totalExpenses,
    balance,
    savingsRate,
    recentExpenses,
    overBudgets,
    goals: (goalsData || []).map((g) => ({
      title: g.title,
      target_amount: Number(g.target_amount || 0),
      current_amount: Number(g.current_amount || 0),
    })),
  };
};

const generateSavageRoast = (data: DashboardFinancialData, sym: string): string => {
  const { totalIncome, totalExpenses, balance, savingsRate, recentExpenses, overBudgets, goals } = data;

  if (totalIncome === 0 && totalExpenses === 0 && recentExpenses.length === 0) {
    return `**SAVAGE ROAST**: You have ${sym}0 income and ${sym}0 expenses logged... Either you're living off-grid like a 17th-century monk, or you're hiding your secret shopping receipts from me! Log some real spending so I can destroy your impulse habits!‍`;
  }

  let roastParts: string[] = [];

  roastParts.push(`**SAVAGE REALITY CHECK** (Live Dashboard Figures in ${sym}):\n`);

  // 1. Balance & Deficit Roast
  if (balance < 0) {
    roastParts.push(
      `**Net Deficit Disaster**: You've earned **${sym}${totalIncome.toLocaleString()}** this month but blew **${sym}${totalExpenses.toLocaleString()}**! That's a **-${sym}${Math.abs(
        balance
      ).toLocaleString()} NET DEFICIT**! You are literally burning money faster than a SpaceX rocket launch! Are you funding a small nation's military or just speedrunning bankruptcy?`
    );
  } else if (totalIncome > 0) {
    roastParts.push(
      `**Monthly Summary**: Income **${sym}${totalIncome.toLocaleString()}** vs Expenses **${sym}${totalExpenses.toLocaleString()}** (Net Surplus: **+${sym}${balance.toLocaleString()}**). Savings Rate: **${savingsRate}%**.`
    );
    if (savingsRate < 15) {
      roastParts.push(
        `A **${savingsRate}% savings rate** isn't a financial strategy... that's financial chicken! At this pace, your retirement plan is literally buying scratch-off lottery tickets!`
      );
    }
  } else {
    roastParts.push(
      `Total Monthly Expenses: **${sym}${totalExpenses.toLocaleString()}** logged with **${sym}0 recorded income**! Bold move treating your bank account like an infinite money glitch!`
    );
  }

  // 2. Over-budget Violations
  if (overBudgets.length > 0) {
    const ob = overBudgets[0];
    const diff = ob.spent - ob.amount;
    roastParts.push(
      `**Budget Obliteration**: You've completely annihilated your **"${ob.category}"** budget! Limit was **${sym}${ob.amount}**, but you spent **${sym}${ob.spent}** (Over limit by **+${sym}${diff}**)! Budget limits are supposed to be guardrails, not targets to smash through at 100 mph!`
    );
  }

  // 3. Category Breakdown (Food & Shopping)
  const foodCount = recentExpenses.filter((e) => {
    const text = `${e.category || ""} ${e.description || ""}`.toLowerCase();
    return (
      text.includes("food") ||
      text.includes("pizza") ||
      text.includes("zomato") ||
      text.includes("swiggy") ||
      text.includes("uber") ||
      text.includes("dining") ||
      text.includes("restaurant") ||
      text.includes("cafe")
    );
  }).length;

  const foodTotal = recentExpenses
    .filter((e) => {
      const text = `${e.category || ""} ${e.description || ""}`.toLowerCase();
      return (
        text.includes("food") ||
        text.includes("pizza") ||
        text.includes("zomato") ||
        text.includes("swiggy") ||
        text.includes("uber") ||
        text.includes("dining") ||
        text.includes("restaurant") ||
        text.includes("cafe")
      );
    })
    .reduce((sum, e) => sum + Number(e.amount || 0), 0);

  if (foodCount > 0) {
    roastParts.push(
      `**Food Delivery Obsession**: You've logged **${foodCount} food/dining orders** totalling **${sym}${foodTotal}** in recent spending! DoorDash executives are naming a conference room after you right now! Cook a meal or your stove will file a missing person report!`
    );
  }

  // 4. Goals Roast
  if (goals.length > 0) {
    const g = goals[0];
    const pct = g.target_amount > 0 ? Math.round((g.current_amount / g.target_amount) * 100) : 0;
    if (pct < 30) {
      roastParts.push(
        `**Goal Lag**: Your savings goal *"${g.title}"* is currently sitting at **${pct}% funded** (${sym}${g.current_amount} / ${sym}${g.target_amount}). At this velocity, you will reach your goal in the year 2089! Hope your future self enjoys vintage wheelchairs!`
      );
    }
  }

  roastParts.push(`\n*Want gentle mercy? Toggle to Encouragement Mentor Mode in the top right header!*`);

  return roastParts.join("\n\n");
};

const ChatBot = () => {
  const { pathname } = useLocation();
  const { currency, payCycleType, salaryDay } = useCurrency();
  const currSym = currency.symbol || "$";

  const [isOpen, setIsOpen] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [personalityMode, setPersonalityMode] = useState<"roast" | "mentor">("roast");
  const [suggestedQuestions, setSuggestedQuestions] = useState<string[]>(ROAST_PROMPTS);
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [isCheckingAuth, setIsCheckingAuth] = useState(true);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages]);

  useEffect(() => {
    const checkAuth = async () => {
      try {
        const {
          data: { session },
          error,
        } = await supabase.auth.getSession();
        const user = session?.user ?? null;
        if (error) {
          setIsLoggedIn(false);
        } else {
          setIsLoggedIn(!!user);
        }
        setSuggestedQuestions(
          user
            ? personalityMode === "roast"
              ? ROAST_PROMPTS
              : MENTOR_PROMPTS
            : BASIC_QUESTIONS
        );
      } catch (error) {
        setIsLoggedIn(false);
        setSuggestedQuestions(BASIC_QUESTIONS);
      } finally {
        setIsCheckingAuth(false);
      }
    };

    checkAuth();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      const user = session?.user;
      setIsLoggedIn(!!user);
      setSuggestedQuestions(
        user
          ? personalityMode === "roast"
            ? ROAST_PROMPTS
            : MENTOR_PROMPTS
          : BASIC_QUESTIONS
      );

      if (event === "SIGNED_OUT") {
        setMessages([]);
      }
    });

    return () => subscription.unsubscribe();
  }, [personalityMode]);

  const handleBasicQuestion = (question: string): string => {
    const lowerQuestion = question.toLowerCase();

    if (
      lowerQuestion.includes("what is expenso") ||
      lowerQuestion.includes("about expenso")
    ) {
      return "Expenso is an AI-first financial management platform powered by Penny to track expenses and income through natural conversation, set budgets, and achieve financial goals.";
    }

    if (
      lowerQuestion.includes("who developed") ||
      lowerQuestion.includes("developer") ||
      lowerQuestion.includes("created")
    ) {
      return "Expenso was developed by Akshat. I'm Penny, your savage AI financial roaster, also created by Akshat to destroy your impulse spending habits!";
    }

    if (
      lowerQuestion.includes("features") ||
      lowerQuestion.includes("what can") ||
      lowerQuestion.includes("functionality")
    ) {
      return "Expenso features include: Conversational income and expense tracking with Penny AI, real-time budget management, interactive financial summaries, reports, and receipt scanning.";
    }

    return "Please log in to unlock the Savage Roast My Dashboard AI Coach and transaction analysis!";
  };

  const handleSubmit = async (e: React.FormEvent, customQuestion?: string) => {
    e.preventDefault();
    const userMessage = customQuestion || input.trim();
    if (!userMessage) return;

    setInput("");
    setMessages((prev) => [...prev, { role: "user", content: userMessage }]);
    setIsLoading(true);

    try {
      if (!isLoggedIn) {
        const response = handleBasicQuestion(userMessage);
        setMessages((prev) => [
          ...prev,
          { role: "assistant", content: response },
        ]);
        setSuggestedQuestions(BASIC_QUESTIONS);
        setIsLoading(false);
        return;
      }

      const {
        data: { session },
      } = await supabase.auth.getSession();

      let dashboardData: DashboardFinancialData | null = null;
      let dashboardContextString = "";

      if (session?.user) {
        dashboardData = await fetchRealDashboardData(session.user.id, payCycleType, salaryDay);
        dashboardContextString = `\n\nUser Live Financial Dashboard Context (Currency Symbol: ${currSym}):
- Monthly Income: ${currSym}${dashboardData.totalIncome}
- Monthly Expenses: ${currSym}${dashboardData.totalExpenses}
- Net Balance: ${currSym}${dashboardData.balance}
- Savings Rate: ${dashboardData.savingsRate}%
- Over-Budget Categories: ${JSON.stringify(dashboardData.overBudgets)}
- Recent Expenses: ${JSON.stringify(dashboardData.recentExpenses)}
- Financial Goals: ${JSON.stringify(dashboardData.goals)}`;
      }

      const currentSystemPrompt =
        personalityMode === "roast"
          ? getRoastSystemPrompt(currSym)
          : getMentorSystemPrompt(currSym);

      let botResponse = "";

      try {
        const response = await fetch(
          `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/chat`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
            },
            body: JSON.stringify({
              messages: [
                ...messages,
                {
                  role: "user",
                  content: userMessage + dashboardContextString,
                },
              ],
              systemPrompt: currentSystemPrompt,
            }),
          }
        );

        if (response.ok) {
          const data = await response.json();
          botResponse = data.choices?.[0]?.message?.content || "";
        }
      } catch (err) {
        console.error("Chat API error:", err);
      }

      // Fallback local roast generator using real dashboard data and active currency
      if (!botResponse && dashboardData) {
        if (personalityMode === "roast") {
          botResponse = generateSavageRoast(dashboardData, currSym);
        } else {
          botResponse = `**Financial Summary**: You've earned **${currSym}${dashboardData.totalIncome}** and spent **${currSym}${dashboardData.totalExpenses}** this month. Your current savings rate is **${dashboardData.savingsRate}%**. Keep staying disciplined!`;
        }
      }

      setMessages((prev) => [
        ...prev,
        { role: "assistant", content: botResponse || "Sorry, I couldn't process that request." },
      ]);

      setSuggestedQuestions(
        personalityMode === "roast" ? ROAST_PROMPTS : MENTOR_PROMPTS
      );
    } catch (error) {
      console.error("Error:", error);
      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          content: "Sorry, I encountered an error. Please try again.",
        },
      ]);
    } finally {
      setIsLoading(false);
    }
  };

  if (isCheckingAuth || /^\/(login|register|forgotPassword|reset-password|verify|assistant)/i.test(pathname)) return null;

  const roast = isLoggedIn && personalityMode === "roast";
  const chips = isLoggedIn ? suggestedQuestions : BASIC_QUESTIONS;

  return (
    <div className="fixed bottom-0 right-0 z-50 sm:bottom-5 sm:right-5">
      {isOpen ? (
        <div className="flex h-[100dvh] w-screen flex-col overflow-hidden bg-white sm:h-[min(640px,calc(100dvh-2.5rem))] sm:w-[400px] sm:rounded-[28px] sm:shadow-pop sm:ring-1 sm:ring-black/5">
          {/* Header */}
          <div className="hero-gradient !rounded-none sm:!rounded-b-none flex-shrink-0 px-5 pb-4 pt-5">
            <div className="relative z-10 flex items-start justify-between">
              <div>
                <p className="text-xs text-white/70">{!isLoggedIn ? "Expenso assistant" : roast ? "Savage mode" : "Financial mentor"}</p>
                <h3 className="mt-0.5 text-2xl font-semibold tracking-tight text-white">Penny</h3>
              </div>
              <button
                onClick={() => setIsOpen(false)}
                aria-label="Close chat"
                className="rounded-full bg-white/20 px-3 py-1 text-xs font-medium text-white backdrop-blur transition hover:bg-white/30"
              >
                Close
              </button>
            </div>
            {isLoggedIn && (
              <div className="relative z-10 mt-4 inline-flex rounded-full bg-black/25 p-1 text-xs font-medium backdrop-blur">
                {(["mentor", "roast"] as const).map((m) => (
                  <button
                    key={m}
                    onClick={() => setPersonalityMode(m)}
                    className={`rounded-full px-4 py-1.5 capitalize transition ${
                      personalityMode === m ? "bg-white text-ink" : "text-white/80 hover:text-white"
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Messages */}
          <div className="flex-1 space-y-3 overflow-y-auto bg-neutral-50 px-4 py-4">
            {messages.length === 0 && (
              <div className="pt-2">
                <p className="text-xl font-semibold leading-snug text-ink">
                  {roast ? "Ready to be humbled?" : isLoggedIn ? "What shall we look at today?" : "Ask me about Expenso."}
                </p>
                <p className="mt-1 text-sm text-neutral-500">
                  {isLoggedIn
                    ? `I read your real dashboard numbers in ${currSym}. Ask me anything about them.`
                    : "Log in to get answers based on your own spending."}
                </p>
              </div>
            )}

            {messages.map((message, index) => {
              const mine = message.role === "user";
              return (
                <div key={index} className={`flex ${mine ? "justify-end" : "justify-start"}`}>
                  <div
                    className={`max-w-[88%] px-4 py-2.5 text-sm leading-relaxed ${
                      mine
                        ? "rounded-[20px] rounded-br-md bg-ink text-white"
                        : "rounded-[20px] rounded-bl-md bg-white text-neutral-800 shadow-card"
                    }`}
                  >
                    <ReactMarkdown
                      remarkPlugins={[remarkGfm]}
                      components={{
                        p: ({ node, ...props }) => <p className="my-1 first:mt-0 last:mb-0" {...props} />,
                        ul: ({ node, ...props }) => <ul className="my-1 list-disc pl-4" {...props} />,
                        ol: ({ node, ...props }) => <ol className="my-1 list-decimal pl-4" {...props} />,
                        table: ({ node, ...props }) => (
                          <div className="my-2 overflow-x-auto rounded-xl bg-neutral-100">
                            <table className="w-full border-collapse text-left text-xs" {...props} />
                          </div>
                        ),
                        thead: ({ node, ...props }) => <thead className="text-[10px] uppercase tracking-wider text-neutral-500" {...props} />,
                        tbody: ({ node, ...props }) => <tbody className="divide-y divide-black/[0.06]" {...props} />,
                        th: ({ node, ...props }) => <th className="px-2.5 py-2 font-semibold" {...props} />,
                        td: ({ node, ...props }) => <td className="px-2.5 py-2" {...props} />,
                      }}
                    >
                      {message.content}
                    </ReactMarkdown>
                  </div>
                </div>
              );
            })}

            {isLoading && (
              <div className="flex justify-start">
                <div className="flex items-center gap-1.5 rounded-[20px] rounded-bl-md bg-white px-4 py-3 shadow-card" aria-label="Penny is typing">
                  {[0, 150, 300].map((d) => (
                    <span key={d} className="h-1.5 w-1.5 animate-bounce rounded-full bg-neutral-400" style={{ animationDelay: `${d}ms` }} />
                  ))}
                </div>
              </div>
            )}

            {!isLoading && (
              <div className="flex flex-wrap gap-2 pt-1">
                {chips.map((q, i) => (
                  <button
                    key={i}
                    onClick={(e) => handleSubmit(e, q)}
                    className="rounded-full bg-white px-3.5 py-2 text-left text-xs font-medium text-neutral-700 shadow-card transition hover:bg-neutral-100"
                  >
                    {q}
                  </button>
                ))}
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>

          {/* Input */}
          <div className="flex-shrink-0 border-t border-black/[0.06] bg-white p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            <form
              className="flex items-center gap-2 rounded-full bg-neutral-100 p-1.5 pl-4"
              onSubmit={(e) => { e.preventDefault(); handleSubmit(e as any); }}
            >
              <input
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder={isLoggedIn ? "Message Penny" : "Ask about Expenso"}
                className="min-w-0 flex-1 !border-0 !bg-transparent !p-0 text-sm !shadow-none !ring-0 placeholder-neutral-400"
              />
              <button
                type="submit"
                disabled={isLoading || !input.trim()}
                className="rounded-full bg-ink px-5 py-2 text-sm font-medium text-white transition hover:bg-neutral-800 disabled:opacity-40"
              >
                Send
              </button>
            </form>
          </div>
        </div>
      ) : (
        <button
          onClick={() => setIsOpen(true)}
          className="m-4 flex items-center gap-2.5 rounded-full bg-ink py-3 pl-4 pr-5 text-sm font-medium text-white shadow-pop transition hover:bg-neutral-800 sm:m-0"
        >
          <span className="h-2 w-2 rounded-full bg-yellow ring-4 ring-yellow/25" />
          Ask Penny
        </button>
      )}
    </div>
  );
};

export default ChatBot;
