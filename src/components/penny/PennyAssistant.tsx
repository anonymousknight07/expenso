import React, { useState, useEffect, useRef } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  Send,
  Mic,
  MicOff,
  Sparkles,
  Plus,
  Trash2,
  Edit3,
  Check,
  X,
  TrendingDown,
  TrendingUp,
  Wallet,
  Calendar,
  Tag,
  AlertCircle,
  HelpCircle,
  ArrowRight,
  ShieldCheck,
  Cpu,
  RefreshCw,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { supabase } from "../../lib/supabase";
import { useCurrency } from "../../contexts/CurrencyContext";
import {
  conversationManager,
  ConversationTurn,
} from "../../services/conversationManager";
import {
  TransactionRecord,
  createTransaction,
  updateTransaction,
  deleteTransaction,
  TransactionDraft,
} from "../../services/transactionService";
import {
  getFinancialSummary,
  FinancialSummary,
} from "../../services/financialQueryService";
import { formatFriendlyDate } from "../../services/dateService";
import { modelAdapter, ModelHealth } from "../../services/ai/modelAdapter";
import { defaultPeriod } from "../../services/ai/periodResolver";
import { todayLocalStr } from "../../utils/dateUtils";

const SUGGESTED_PROMPTS = [
  "How much did I spend this month?",
  "How much did I earn during my last pay cycle?",
  "Which category did I spend the most on?",
  "Compare my spending this month with last month",
  "How much money do I have left from my income?",
  "What are my recurring expenses?",
  "I spent ₹450 on dinner yesterday",
  "I got my salary today",
];

export const PennyAssistant: React.FC = () => {
  const { currency, payCycleType, salaryDay } = useCurrency();
  const currSym = currency.symbol || "₹";
  const cycleSettings = { payCycleType, salaryDay };
  const statsPeriod = defaultPeriod(new Date(), cycleSettings);

  const [searchParams] = useSearchParams();
  const initialQuery = searchParams.get("q") || "";

  const [userId, setUserId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ConversationTurn[]>([]);
  const [input, setInput] = useState(initialQuery);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [speechSupported, setSpeechSupported] = useState(false);
  const [modelHealth, setModelHealth] = useState<ModelHealth | null>(null);

  // Live financial stats
  const [stats, setStats] = useState<FinancialSummary | null>(null);
  const [isLoadingStats, setIsLoadingStats] = useState(true);
  const [statsError, setStatsError] = useState(false);

  // Manual entry modal
  const [isManualModalOpen, setIsManualModalOpen] = useState(false);
  const [manualForm, setManualForm] = useState({
    type: "expense" as "expense" | "income",
    amount: "",
    description: "",
    category: "",
    date: todayLocalStr(),
  });

  // Edit transaction modal
  const [editingTransaction, setEditingTransaction] = useState<TransactionRecord | null>(null);
  const [editForm, setEditForm] = useState({
    amount: "",
    description: "",
    category: "",
    date: "",
  });

  // Delete confirmation
  const [deletingId, setDeletingId] = useState<{ id: string; type: "income" | "expense" } | null>(null);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const recognitionRef = useRef<any>(null);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages, isProcessing]);

  // Initialize Speech Recognition if supported in browser
  useEffect(() => {
    const SpeechRecognition =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

    if (SpeechRecognition) {
      setSpeechSupported(true);
      const recognition = new SpeechRecognition();
      recognition.continuous = false;
      recognition.interimResults = false;
      recognition.lang = "en-IN";

      recognition.onstart = () => setIsListening(true);
      recognition.onend = () => setIsListening(false);
      recognition.onerror = () => setIsListening(false);
      recognition.onresult = (event: any) => {
        const transcript = event.results[0][0].transcript;
        if (transcript) {
          setInput((prev) => (prev ? `${prev} ${transcript}` : transcript));
        }
      };

      recognitionRef.current = recognition;
    }
  }, []);

  const welcomeTurn = (): ConversationTurn => ({
    id: "welcome",
    sender: "penny",
    text: `Hi there! I'm **Penny**, your intelligent personal finance assistant.\n\nYou can chat with me naturally to log income and expenses, ask questions about your spending, or track your savings without filling out complicated forms.`,
    timestamp: new Date().toISOString(),
  });

  // Check auth & load financial summary. Conversation context is per user, so a
  // different account signing in on this tab starts a clean conversation.
  useEffect(() => {
    let currentUser: string | null | undefined;
    const applyUser = (uid: string | null) => {
      if (uid === currentUser) return;
      if (currentUser) conversationManager.resetState(currentUser);
      currentUser = uid;
      setUserId(uid);
      setMessages([welcomeTurn()]);
      setStats(null);
    };

    const init = async () => {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      applyUser(session?.user?.id ?? null);

      const health = await modelAdapter.checkHealth();
      setModelHealth(health);
    };
    init();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      applyUser(session?.user?.id ?? null);
    });
    return () => subscription.unsubscribe();
  }, []);

  // Live stats follow the user's current pay cycle
  useEffect(() => {
    if (userId) refreshFinancialStats(userId);
  }, [userId, payCycleType, salaryDay]);

  // If initial query provided via URL params, run it once userId is available
  useEffect(() => {
    if (initialQuery && userId && messages.length <= 1) {
      handleSend(initialQuery);
    }
  }, [userId, initialQuery]);

  const refreshFinancialStats = async (uid: string) => {
    setIsLoadingStats(true);
    try {
      const summary = await getFinancialSummary(uid, defaultPeriod(new Date(), cycleSettings));
      setStats(summary);
      setStatsError(false);
    } catch (err) {
      console.error("Error refreshing stats:", err);
      setStatsError(true);
    } finally {
      setIsLoadingStats(false);
    }
  };

  const addPennyNote = (text: string, statusBadge?: ConversationTurn["statusBadge"]) =>
    setMessages((prev) => [
      ...prev,
      { id: `penny_note_${Date.now()}`, sender: "penny", text, timestamp: new Date().toISOString(), statusBadge },
    ]);

  const toggleListening = () => {
    if (!speechSupported || !recognitionRef.current) return;
    if (isListening) {
      recognitionRef.current.stop();
    } else {
      recognitionRef.current.start();
    }
  };

  const handleSend = async (messageText?: string) => {
    const textToSend = (messageText || input).trim();
    if (!textToSend || !userId || isProcessing) return;

    setInput("");
    setIsProcessing(true);

    const userTurn: ConversationTurn = {
      id: `user_${Date.now()}`,
      sender: "user",
      text: textToSend,
      timestamp: new Date().toISOString(),
    };

    setMessages((prev) => [...prev, userTurn]);

    try {
      const res = await conversationManager.handleMessage(
        textToSend,
        userId,
        currSym,
        new Date(),
        cycleSettings
      );

      const pennyTurn: ConversationTurn = {
        id: `penny_${Date.now()}`,
        sender: "penny",
        text: res.reply,
        timestamp: new Date().toISOString(),
        transaction: res.recordedTransaction || res.updatedTransaction,
        statusBadge: res.recordedTransaction
          ? "recorded"
          : res.updatedTransaction
          ? "updated"
          : res.deletedTransactionId
          ? "deleted"
          : res.isError
          ? "error"
          : res.isAwaitingInput
          ? "clarification"
          : "query",
      };

      setMessages((prev) => [...prev, pennyTurn]);

      // If a transaction was created, updated, or deleted, refresh live stats
      if (res.recordedTransaction || res.updatedTransaction || res.deletedTransactionId) {
        await refreshFinancialStats(userId);
      }
    } catch (err: any) {
      setMessages((prev) => [
        ...prev,
        {
          id: `penny_err_${Date.now()}`,
          sender: "penny",
          text: "I ran into an unexpected error processing that. Please try again or use the manual entry option.",
          timestamp: new Date().toISOString(),
        },
      ]);
    } finally {
      setIsProcessing(false);
    }
  };

  // Handle Edit Transaction from card
  const openEditModal = (tx: TransactionRecord) => {
    setEditingTransaction(tx);
    setEditForm({
      amount: String(tx.amount),
      description: tx.description,
      category: tx.category,
      date: tx.date,
    });
  };

  const saveEditModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTransaction || !userId) return;

    const amt = parseFloat(editForm.amount);
    if (isNaN(amt) || amt <= 0) return;

    const res = await updateTransaction(userId, editingTransaction.id, editingTransaction.type, {
      amount: amt,
      description: editForm.description,
      category: editForm.category,
      date: editForm.date,
    });

    const updated = res.record;
    if (res.success && updated) {
      setMessages((prev) => [
        ...prev,
        {
          id: `penny_edit_${Date.now()}`,
          sender: "penny",
          text: `Got it! I've updated your ${updated.type} record to ${currSym}${updated.amount.toLocaleString()} for ${updated.description}.`,
          timestamp: new Date().toISOString(),
          transaction: updated,
          statusBadge: "updated",
        },
      ]);
      setEditingTransaction(null);
      await refreshFinancialStats(userId);
    } else {
      setEditingTransaction(null);
      addPennyNote(`I couldn't update that transaction: ${res.error || "unknown error"}. Nothing was changed.`, "error");
    }
  };

  // Handle Delete Transaction from card
  const confirmDelete = async () => {
    if (!deletingId || !userId) return;

    const res = await deleteTransaction(userId, deletingId.id, deletingId.type);
    if (res.success) {
      setMessages((prev) => [
        ...prev,
        {
          id: `penny_del_${Date.now()}`,
          sender: "penny",
          text: "The transaction has been deleted from your account records.",
          timestamp: new Date().toISOString(),
          statusBadge: "deleted",
        },
      ]);
      setDeletingId(null);
      await refreshFinancialStats(userId);
    } else {
      setDeletingId(null);
      addPennyNote(`I couldn't delete that transaction: ${res.error || "unknown error"}.`, "error");
    }
  };

  // Handle Manual Transaction Entry
  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userId) return;

    const amt = parseFloat(manualForm.amount);
    if (isNaN(amt) || amt <= 0) return;

    const draft: TransactionDraft = {
      type: manualForm.type,
      amount: amt,
      currency: "INR",
      description: manualForm.description || (manualForm.type === "income" ? "Income" : "Expense"),
      category: manualForm.category || (manualForm.type === "income" ? "Salary" : "General"),
      transactionDate: manualForm.date,
      confidence: 1.0,
      missingFields: [],
      requiresConfirmation: false,
    };

    const res = await createTransaction(draft, userId);
    const created = res.record;
    if (res.success && created) {
      setIsManualModalOpen(false);
      setManualForm({
        type: "expense",
        amount: "",
        description: "",
        category: "",
        date: todayLocalStr(),
      });

      const friendly = formatFriendlyDate(created.date);
      setMessages((prev) => [
        ...prev,
        {
          id: `penny_manual_${Date.now()}`,
          sender: "penny",
          text: `Recorded ${currSym}${created.amount.toLocaleString()} for ${created.description} on ${friendly} under ${created.category}.`,
          timestamp: new Date().toISOString(),
          transaction: created,
          statusBadge: "recorded",
        },
      ]);

      await refreshFinancialStats(userId);
    } else {
      addPennyNote(`I couldn't save that transaction: ${res.error || "unknown error"}. Nothing was recorded.`, "error");
    }
  };

  const statValue = (value: string) => (isLoadingStats ? "..." : statsError ? "—" : value);

  return (
    <div className="flex flex-col h-[calc(100vh-5rem)] max-w-6xl mx-auto px-4 py-4 gap-4">
      {/* ── Top Header & Live Financial Summary ────────────────────────── */}
      <div className="glass-card p-4 rounded-2xl border border-black/[0.06] shadow-xl ">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-[#d63d04] to-amber-500 flex items-center justify-center text-white text-xl shadow-lg shadow-[#ea5a0c]/30">
              🪙
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-lg font-bold text-ink tracking-wide">Penny</h1>
                <span className="text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full bg-yellow/20 text-yellow border border-yellow/30">
                  AI Personal Finance
                </span>
              </div>
              <p className="text-xs text-neutral-500">
                Natural-language expense & income tracking
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* Model status indicator */}
            <div
              className={`flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full border ${
                modelHealth?.isAvailable
                  ? "bg-emerald-500/10 text-emerald-600 border-emerald-500/30"
                  : "bg-amber-500/10 text-yellow-600 border-amber-500/30"
              }`}
              title={
                modelHealth?.isAvailable
                  ? `Connected to ${modelHealth.model} (${modelHealth.latencyMs}ms)`
                  : "Running in deterministic offline rule-based mode"
              }
            >
              <Cpu size={13} />
              <span>
                {modelHealth?.isAvailable
                  ? `AI routing: ${modelHealth.model}`
                  : "Deterministic Rule-Engine"}
              </span>
            </div>

            {/* Quick manual entry button */}
            <button
              onClick={() => setIsManualModalOpen(true)}
              className="flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-xl bg-black/[0.04] hover:bg-black/[0.07] text-ink border border-black/[0.06] transition-colors"
            >
              <Plus size={14} />
              <span>Manual Entry</span>
            </button>
          </div>
        </div>

        {/* Live Month Stats Bar */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-black/[0.06]">
          <div className="glass-inset p-2.5 rounded-xl">
            <p className="text-[10px] uppercase font-semibold text-neutral-500" title={statsPeriod.label}>
              {statsPeriod.kind === "pay_cycle" ? "This Cycle's Spend" : "This Month's Spend"}
            </p>
            <p className="text-base font-bold text-ink mt-0.5">
              {statValue(`${currSym}${(stats?.totalExpenses ?? 0).toLocaleString()}`)}
            </p>
          </div>
          <div className="glass-inset p-2.5 rounded-xl">
            <p className="text-[10px] uppercase font-semibold text-neutral-500" title={statsPeriod.label}>
              {statsPeriod.kind === "pay_cycle" ? "This Cycle's Income" : "This Month's Income"}
            </p>
            <p className="text-base font-bold text-emerald-600 mt-0.5">
              {statValue(`${currSym}${(stats?.totalIncome ?? 0).toLocaleString()}`)}
            </p>
          </div>
          <div className="glass-inset p-2.5 rounded-xl">
            <p className="text-[10px] uppercase font-semibold text-neutral-500">Net Cash Flow</p>
            <p
              className={`text-base font-bold mt-0.5 ${
                (stats?.netCashFlow || 0) >= 0 ? "text-emerald-600" : "text-red-600"
              }`}
            >
              {statValue(
                `${(stats?.netCashFlow || 0) >= 0 ? "+" : "-"}${currSym}${Math.abs(stats?.netCashFlow ?? 0).toLocaleString()}`
              )}
            </p>
          </div>
          <div className="glass-inset p-2.5 rounded-xl">
            <p className="text-[10px] uppercase font-semibold text-neutral-500">Top Spend Category</p>
            <p className="text-base font-bold text-yellow truncate mt-0.5">
              {statValue(
                stats?.biggestCategory
                  ? `${stats.biggestCategory.category} (${stats.biggestCategory.percentage}%)`
                  : "None"
              )}
            </p>
          </div>
        </div>
      </div>

      {/* ── Secondary Nav Shortcut Bar ───────────────────────────────── */}
      <div className="flex items-center justify-between text-xs text-neutral-500 px-1 overflow-x-auto gap-2">
        <span className="font-medium whitespace-nowrap">Quick Navigation:</span>
        <div className="flex items-center gap-1.5 whitespace-nowrap">
          <Link
            to="/dashboard"
            className="px-2.5 py-1 rounded-lg bg-black/[0.04] hover:bg-black/[0.04] hover:text-ink transition-colors"
          >
            Dashboard
          </Link>
          <Link
            to="/expenses"
            className="px-2.5 py-1 rounded-lg bg-black/[0.04] hover:bg-black/[0.04] hover:text-ink transition-colors"
          >
            Expenses
          </Link>
          <Link
            to="/income"
            className="px-2.5 py-1 rounded-lg bg-black/[0.04] hover:bg-black/[0.04] hover:text-ink transition-colors"
          >
            Income
          </Link>
          <Link
            to="/budget"
            className="px-2.5 py-1 rounded-lg bg-black/[0.04] hover:bg-black/[0.04] hover:text-ink transition-colors"
          >
            Budget
          </Link>
          <Link
            to="/reports"
            className="px-2.5 py-1 rounded-lg bg-black/[0.04] hover:bg-black/[0.04] hover:text-ink transition-colors"
          >
            Reports
          </Link>
        </div>
      </div>

      {/* ── Main Conversation Stream ─────────────────────────────────── */}
      <div className="flex-1 glass-card p-4 rounded-2xl overflow-y-auto space-y-4 border border-black/[0.06] shadow-inner">
        {messages.map((turn) => {
          const isUser = turn.sender === "user";

          return (
            <div
              key={turn.id}
              className={`flex flex-col ${isUser ? "items-end" : "items-start"}`}
            >
              <div
                className={`max-w-[85%] md:max-w-[70%] p-3.5 rounded-2xl text-sm leading-relaxed shadow-md ${
                  isUser
                    ? "bg-ink text-white rounded-br-md"
                    : "bg-white text-neutral-800 rounded-bl-md shadow-card"
                }`}
              >
                {!isUser && (
                  <div className="flex items-center gap-1.5 mb-1.5 text-yellow text-xs font-semibold">
                    <span>🪙 Penny</span>
                    {turn.statusBadge === "recorded" && (
                      <span className="text-[10px] px-1.5 py-0.2 rounded bg-emerald-500/20 text-emerald-600 border border-emerald-500/30">
                        Saved to DB
                      </span>
                    )}
                    {turn.statusBadge === "updated" && (
                      <span className="text-[10px] px-1.5 py-0.2 rounded bg-blue-500/20 text-sky-600 border border-blue-500/30">
                        Updated
                      </span>
                    )}
                    {turn.statusBadge === "error" && (
                      <span className="text-[10px] px-1.5 py-0.2 rounded bg-red-500/20 text-red-600 border border-red-500/30">
                        Not saved
                      </span>
                    )}
                    {turn.statusBadge === "deleted" && (
                      <span className="text-[10px] px-1.5 py-0.2 rounded bg-red-500/20 text-red-600 border border-red-500/30">
                        Deleted
                      </span>
                    )}
                  </div>
                )}

                {isUser ? (
                  <div className="whitespace-pre-wrap">{turn.text}</div>
                ) : (
                  <div className="prose  prose-sm max-w-none prose-p:my-1 prose-ul:my-1 prose-li:my-0">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{turn.text}</ReactMarkdown>
                  </div>
                )}

                {/* ── Render Interactive Transaction Card ───────────── */}
                {turn.transaction && (
                  <div className="mt-3 p-3 rounded-xl bg-black/[0.05] border border-black/[0.06] text-ink space-y-2">
                    <div className="flex items-center justify-between">
                      <span
                        className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${
                          turn.transaction.type === "income"
                            ? "bg-emerald-500/20 text-emerald-600 border border-emerald-500/30"
                            : "bg-amber-500/20 text-yellow-600 border border-amber-500/30"
                        }`}
                      >
                        {turn.transaction.type}
                      </span>
                      <span className="text-xs text-neutral-500 flex items-center gap-1">
                        <Calendar size={11} />
                        {turn.transaction.date}
                      </span>
                    </div>

                    <div className="flex items-baseline justify-between">
                      <div>
                        <p className="font-semibold text-sm">{turn.transaction.description}</p>
                        <p className="text-xs text-neutral-500 flex items-center gap-1 mt-0.5">
                          <Tag size={11} />
                          {turn.transaction.category}
                        </p>
                      </div>
                      <p
                        className={`text-lg font-extrabold ${
                          turn.transaction.type === "income" ? "text-emerald-600" : "text-ink"
                        }`}
                      >
                        {turn.transaction.type === "income" ? "+" : "-"}
                        {currSym}
                        {turn.transaction.amount.toLocaleString()}
                      </p>
                    </div>

                    {/* Quick action buttons */}
                    <div className="pt-2 border-t border-black/[0.06] flex items-center justify-end gap-2 text-xs">
                      <button
                        onClick={() => openEditModal(turn.transaction!)}
                        className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-black/[0.04] hover:bg-black/[0.07] text-neutral-700 transition-colors"
                      >
                        <Edit3 size={12} />
                        <span>Edit</span>
                      </button>
                      <button
                        onClick={() =>
                          setDeletingId({
                            id: turn.transaction!.id,
                            type: turn.transaction!.type,
                          })
                        }
                        className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-600 border border-red-500/20 transition-colors"
                      >
                        <Trash2 size={12} />
                        <span>Delete</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
              <span className="text-[10px] text-neutral-400 mt-1 px-1">
                {new Date(turn.timestamp).toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </span>
            </div>
          );
        })}

        {isProcessing && (
          <div className="flex items-start gap-2">
            <div className="glass-card border border-black/[0.06] p-3 rounded-2xl rounded-bl-none text-xs text-yellow flex items-center gap-2">
              <RefreshCw className="animate-spin" size={14} />
              <span>Penny is processing your request...</span>
            </div>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* ── Suggested Prompt Chips ────────────────────────────────────── */}
      <div className="flex items-center gap-2 overflow-x-auto py-1 scrollbar-none text-xs">
        <span className="text-neutral-500 text-[11px] whitespace-nowrap flex items-center gap-1">
          <Sparkles size={12} className="text-yellow" /> Suggestions:
        </span>
        {SUGGESTED_PROMPTS.map((prompt, idx) => (
          <button
            key={idx}
            onClick={() => handleSend(prompt)}
            disabled={isProcessing}
            className="px-3 py-1 rounded-full bg-black/[0.04] hover:bg-black/[0.04] text-neutral-600 border border-black/[0.06] hover:border-yellow/30 transition-colors whitespace-nowrap disabled:opacity-50"
          >
            {prompt}
          </button>
        ))}
      </div>

      {/* ── Prominent Conversational Input Field ──────────────────────── */}
      <div className="glass-card p-2 rounded-2xl border border-black/10 shadow-2xl bg-black/[0.05]">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSend();
          }}
          className="flex items-center gap-2"
        >
          {/* Voice Input Button */}
          {speechSupported && (
            <button
              type="button"
              onClick={toggleListening}
              className={`p-2.5 rounded-xl transition-all ${
                isListening
                  ? "bg-red-500 text-white animate-pulse shadow-lg shadow-red-500/50"
                  : "bg-black/[0.04] text-neutral-600 hover:text-ink hover:bg-black/[0.07]"
              }`}
              title={isListening ? "Listening... click to stop" : "Click to speak"}
            >
              {isListening ? <MicOff size={18} /> : <Mic size={18} />}
            </button>
          )}

          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Tell Penny what you spent or earned (e.g. 'I spent ₹450 on dinner yesterday')..."
            className="flex-1 bg-transparent px-3 py-2 text-sm text-ink placeholder-neutral-400 focus:outline-none"
            disabled={isProcessing}
          />

          <button
            type="submit"
            disabled={!input.trim() || isProcessing}
            className="p-2.5 rounded-xl bg-gradient-to-r from-[#d63d04] to-amber-500 text-white hover:opacity-90 disabled:opacity-40 transition-all shadow-md shadow-[#ea5a0c]/20"
          >
            <Send size={18} />
          </button>
        </form>
      </div>

      {/* ── Edit Modal ─────────────────────────────────────────────────── */}
      {editingTransaction && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="glass-card p-6 rounded-2xl w-full max-w-md border border-black/10 shadow-2xl">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold text-ink flex items-center gap-2">
                <Edit3 size={18} className="text-yellow" />
                Edit Transaction
              </h3>
              <button
                onClick={() => setEditingTransaction(null)}
                className="text-neutral-500 hover:text-ink"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={saveEditModal} className="space-y-4 text-sm">
              <div>
                <label className="block text-neutral-600 text-xs mb-1 font-semibold">Amount ({currSym})</label>
                <input
                  type="number"
                  step="any"
                  value={editForm.amount}
                  onChange={(e) => setEditForm({ ...editForm, amount: e.target.value })}
                  required
                  className="w-full glass-inset px-3 py-2 rounded-xl text-ink focus:outline-none border border-black/[0.06]"
                />
              </div>

              <div>
                <label className="block text-neutral-600 text-xs mb-1 font-semibold">Description</label>
                <input
                  type="text"
                  value={editForm.description}
                  onChange={(e) => setEditForm({ ...editForm, description: e.target.value })}
                  required
                  className="w-full glass-inset px-3 py-2 rounded-xl text-ink focus:outline-none border border-black/[0.06]"
                />
              </div>

              <div>
                <label className="block text-neutral-600 text-xs mb-1 font-semibold">Category</label>
                <input
                  type="text"
                  value={editForm.category}
                  onChange={(e) => setEditForm({ ...editForm, category: e.target.value })}
                  required
                  className="w-full glass-inset px-3 py-2 rounded-xl text-ink focus:outline-none border border-black/[0.06]"
                />
              </div>

              <div>
                <label className="block text-neutral-600 text-xs mb-1 font-semibold">Date</label>
                <input
                  type="date"
                  value={editForm.date}
                  onChange={(e) => setEditForm({ ...editForm, date: e.target.value })}
                  required
                  className="w-full glass-inset px-3 py-2 rounded-xl text-ink focus:outline-none border border-black/[0.06]"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingTransaction(null)}
                  className="px-4 py-2 rounded-xl bg-black/[0.04] hover:bg-black/[0.07] text-neutral-600 text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-gradient-to-r from-[#d63d04] to-amber-500 text-white text-xs font-semibold shadow-md"
                >
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Delete Confirmation Modal ──────────────────────────────────── */}
      {deletingId && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="glass-card p-6 rounded-2xl w-full max-w-sm border border-red-500/30 shadow-2xl">
            <h3 className="text-base font-bold text-ink flex items-center gap-2 mb-2">
              <AlertCircle size={18} className="text-red-600" />
              Delete Transaction?
            </h3>
            <p className="text-xs text-neutral-600 mb-4">
              Are you sure you want to delete this recorded transaction? This action cannot be undone.
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                onClick={() => setDeletingId(null)}
                className="px-3 py-1.5 rounded-xl bg-black/[0.04] text-neutral-600 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                onClick={confirmDelete}
                className="px-3 py-1.5 rounded-xl bg-red-500 hover:bg-red-600 text-white text-xs font-semibold shadow-md shadow-red-500/20"
              >
                Yes, Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Manual Entry Modal ─────────────────────────────────────────── */}
      {isManualModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="glass-card p-6 rounded-2xl w-full max-w-md border border-black/10 shadow-2xl">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold text-ink flex items-center gap-2">
                <Plus size={18} className="text-yellow" />
                Add Transaction Manually
              </h3>
              <button
                onClick={() => setIsManualModalOpen(false)}
                className="text-neutral-500 hover:text-ink"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleManualSubmit} className="space-y-4 text-sm">
              <div className="flex rounded-xl bg-black/[0.05] p-1 border border-black/[0.06]">
                <button
                  type="button"
                  onClick={() => setManualForm({ ...manualForm, type: "expense" })}
                  className={`flex-1 py-1.5 text-xs font-semibold rounded-lg transition-all ${
                    manualForm.type === "expense"
                      ? "bg-gradient-to-r from-[#d63d04] to-amber-500 text-white shadow"
                      : "text-neutral-500 hover:text-ink"
                  }`}
                >
                  Expense
                </button>
                <button
                  type="button"
                  onClick={() => setManualForm({ ...manualForm, type: "income" })}
                  className={`flex-1 py-1.5 text-xs font-semibold rounded-lg transition-all ${
                    manualForm.type === "income"
                      ? "bg-gradient-to-r from-emerald-500 to-teal-500 text-white shadow"
                      : "text-neutral-500 hover:text-ink"
                  }`}
                >
                  Income
                </button>
              </div>

              <div>
                <label className="block text-neutral-600 text-xs mb-1 font-semibold">Amount ({currSym})</label>
                <input
                  type="number"
                  step="any"
                  placeholder="e.g. 450"
                  value={manualForm.amount}
                  onChange={(e) => setManualForm({ ...manualForm, amount: e.target.value })}
                  required
                  className="w-full glass-inset px-3 py-2 rounded-xl text-ink focus:outline-none border border-black/[0.06]"
                />
              </div>

              <div>
                <label className="block text-neutral-600 text-xs mb-1 font-semibold">Description</label>
                <input
                  type="text"
                  placeholder={manualForm.type === "income" ? "e.g. Salary" : "e.g. Dinner with friends"}
                  value={manualForm.description}
                  onChange={(e) => setManualForm({ ...manualForm, description: e.target.value })}
                  required
                  className="w-full glass-inset px-3 py-2 rounded-xl text-ink focus:outline-none border border-black/[0.06]"
                />
              </div>

              <div>
                <label className="block text-neutral-600 text-xs mb-1 font-semibold">Category</label>
                <input
                  type="text"
                  placeholder={manualForm.type === "income" ? "e.g. Salary" : "e.g. Food & Dining"}
                  value={manualForm.category}
                  onChange={(e) => setManualForm({ ...manualForm, category: e.target.value })}
                  required
                  className="w-full glass-inset px-3 py-2 rounded-xl text-ink focus:outline-none border border-black/[0.06]"
                />
              </div>

              <div>
                <label className="block text-neutral-600 text-xs mb-1 font-semibold">Date</label>
                <input
                  type="date"
                  value={manualForm.date}
                  onChange={(e) => setManualForm({ ...manualForm, date: e.target.value })}
                  required
                  className="w-full glass-inset px-3 py-2 rounded-xl text-ink focus:outline-none border border-black/[0.06]"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsManualModalOpen(false)}
                  className="px-4 py-2 rounded-xl bg-black/[0.04] hover:bg-black/[0.07] text-neutral-600 text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-gradient-to-r from-[#d63d04] to-amber-500 text-white text-xs font-semibold shadow-md"
                >
                  Save Transaction
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default PennyAssistant;

