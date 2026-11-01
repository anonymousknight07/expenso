/**
 * Rule-based categorisation for imported transactions.
 *
 * Merchant/description keywords map to a canonical category; the canonical
 * category is then matched to one of the user's existing categories (so a user
 * who has "Food" gets "Food", not a new "Food & Dining").
 */

export interface CategoryRule {
  category: string;
  /** Synonyms used to recognise the same category among the user's own category names. */
  aliases: string[];
  keywords: string[];
}

export const EXPENSE_RULES: CategoryRule[] = [
  {
    category: "Food & Dining",
    aliases: ["food", "dining", "restaurant", "eating out", "meals"],
    keywords: ["swiggy", "zomato", "eatsure", "dominos", "domino's", "pizza hut", "mcdonald", "kfc", "burger king", "starbucks", "cafe", "coffee", "restaurant", "dhaba", "biryani", "bakery", "chai", "tea stall", "food"],
  },
  {
    category: "Groceries",
    aliases: ["grocery", "groceries", "supermarket", "kirana"],
    keywords: ["bigbasket", "big basket", "blinkit", "grofers", "zepto", "instamart", "jiomart", "dmart", "d mart", "more retail", "reliance fresh", "nature's basket", "kirana", "supermarket", "grocery", "vegetable", "fruits", "milk", "dairy"],
  },
  {
    category: "Transportation",
    aliases: ["travel", "transport", "transportation", "commute", "cab", "fuel"],
    keywords: ["uber", "ola", "rapido", "namma yatri", "blusmart", "irctc", "redbus", "metro", "fastag", "petrol", "diesel", "fuel", "indian oil", "iocl", "hpcl", "bpcl", "shell", "makemytrip", "goibibo", "indigo", "air india", "vistara", "cab", "taxi", "auto", "parking", "toll"],
  },
  {
    category: "Shopping",
    aliases: ["shopping", "clothes", "apparel", "online shopping"],
    keywords: ["amazon", "flipkart", "myntra", "ajio", "meesho", "nykaa", "tata cliq", "snapdeal", "decathlon", "lifestyle", "shoppers stop", "croma", "reliance digital", "ikea", "lenskart"],
  },
  {
    category: "Bills & Utilities",
    aliases: ["bills", "utilities", "utility", "bill payments", "rent", "recharge"],
    keywords: ["electricity", "bescom", "tneb", "msedcl", "tata power", "adani electricity", "bses", "water bill", "gas bill", "indane", "bharat gas", "hp gas", "broadband", "wifi", "airtel", "jio", "vodafone", "bsnl", "act fibernet", "recharge", "dth", "tata play", "postpaid", "prepaid", "rent", "maintenance", "society", "insurance", "lic"],
  },
  {
    category: "Entertainment",
    aliases: ["entertainment", "subscriptions", "movies", "fun"],
    keywords: ["netflix", "prime video", "amazon prime", "hotstar", "disney", "spotify", "youtube premium", "jiocinema", "sonyliv", "zee5", "bookmyshow", "pvr", "inox", "steam", "playstation", "gaming"],
  },
  {
    category: "Healthcare",
    aliases: ["health", "healthcare", "medical", "medicine", "pharmacy"],
    keywords: ["apollo", "pharmeasy", "1mg", "netmeds", "medplus", "practo", "hospital", "clinic", "pharmacy", "chemist", "medical", "diagnostic", "lab", "dental", "doctor"],
  },
  {
    category: "Education",
    aliases: ["education", "learning", "courses", "fees"],
    keywords: ["udemy", "coursera", "byju", "unacademy", "upgrad", "school", "college", "university", "tuition", "fees", "books"],
  },
];

export const INCOME_RULES: CategoryRule[] = [
  { category: "Salary", aliases: ["salary", "pay", "wages"], keywords: ["salary", "sal cr", "payroll", "wages", "stipend"] },
  { category: "Refund", aliases: ["refund", "refunds", "cashback"], keywords: ["refund", "reversal", "cashback", "chargeback"] },
  { category: "Interest", aliases: ["interest", "investment", "dividend"], keywords: ["interest", "int.pd", "int pd", "dividend", "fd maturity"] },
  { category: "Freelance", aliases: ["freelance", "business", "consulting"], keywords: ["freelance", "upwork", "fiverr", "invoice", "consulting"] },
];

const has = (text: string, keyword: string) => {
  const k = keyword.trim();
  // short keywords must be whole words ("ola" must not match "coca cola")
  if (k.length <= 4) return new RegExp(`(^|[^a-z])${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z]|$)`).test(text);
  return text.includes(k);
};

/** Canonical category for a transaction, or null when nothing matches. */
export function suggestCategory(
  type: "expense" | "income",
  ...texts: (string | null | undefined)[]
): string | null {
  const text = texts.filter(Boolean).join(" ").toLowerCase();
  for (const rule of type === "expense" ? EXPENSE_RULES : INCOME_RULES) {
    if (rule.keywords.some((k) => has(text, k))) return rule.category;
  }
  return null;
}

/**
 * Maps a canonical category to one of the user's existing category names when
 * one clearly corresponds (case-insensitive name or a shared alias).
 */
export function matchUserCategory(canonical: string, userCategoryNames: string[]): string {
  const lower = canonical.toLowerCase();
  const exact = userCategoryNames.find((n) => n.toLowerCase() === lower);
  if (exact) return exact;
  const rule = [...EXPENSE_RULES, ...INCOME_RULES].find((r) => r.category.toLowerCase() === lower);
  const aliases = rule ? [lower, ...rule.aliases] : [lower];
  const byAlias = userCategoryNames.find((n) => {
    const name = n.toLowerCase();
    return aliases.some((a) => name === a || name.split(/[^a-z]+/).includes(a));
  });
  return byAlias ?? canonical;
}
