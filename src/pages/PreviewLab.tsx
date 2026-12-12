import { useState } from "react";
import type { User } from "@supabase/supabase-js";
import Sidebar from "../components/layout/Sidebar";
import ChartFocus from "../components/charts/ChartFocus";
import SplitSheet from "../components/groups/SplitSheet";

const fakeUser = { id: "preview", email: "sam@expenso.app" } as User;

/** Temporary visual check. Not linked from the app. */
const PreviewLab = () => {
  const [chart, setChart] = useState(false);
  const [split, setSplit] = useState(false);
  return (
    <div className="min-h-screen bg-canvas lg:flex lg:gap-4 lg:p-4">
      <Sidebar user={fakeUser} open={false} onClose={() => undefined} />
      <main className="flex-1 p-6">
        <h1 className="text-2xl font-bold">Preview</h1>
        <div className="mt-4 flex gap-3">
          <button type="button" className="btn-dark" onClick={() => setChart(true)}>
            Open chart
          </button>
          <button type="button" className="btn-dark" onClick={() => setSplit(true)}>
            Open split
          </button>
        </div>
      </main>
      {chart && (
        <ChartFocus
          title="Expense Categories"
          caption="From your spending"
          points={[
            { label: "Food", value: 620, detail: "Dinner, groceries, coffee" },
            { label: "Transport", value: 180, detail: "Metro and cabs" },
            { label: "Rent", value: 900 },
            { label: "Shopping", value: 240 },
          ]}
          formatValue={(n) => `₹${n.toFixed(2)}`}
          onClose={() => setChart(false)}
        />
      )}
      {split && (
        <SplitSheet
          total={186.4}
          payer={{ id: "me", name: "You" }}
          people={[
            { id: "a", name: "Lyndsey" },
            { id: "b", name: "Iddris" },
            { id: "c", name: "Elliott" },
            { id: "d", name: "Karla" },
          ]}
          formatMoney={(n) => `₹${n.toFixed(2)}`}
          onConfirm={async () => true}
          onClose={() => setSplit(false)}
        />
      )}
    </div>
  );
};

export default PreviewLab;
