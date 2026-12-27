import { BrowserRouter as Router, Routes, Route, Navigate } from "react-router-dom";
import { Toaster } from "react-hot-toast";
import ProtectedRoute from "./components/ProtectedRoute";
import Home from "./pages/Home";
import Dashboard from "./pages/Dashboard";
import Expenses from "./pages/Expenses";
import Income from "./pages/Income";
import Budget from "./pages/Budget";
import Reports from "./pages/Reports";
import PennyPage from "./pages/PennyPage";
import Login from "./pages/Login";
import Register from "./pages/Register";
import Layout from "./components/layout/Layout";
import ReceiptScanner from "./pages/ReceiptScanner";
import Terms from "./pages/Terms";
import PrivacyPolicy from "./pages/PrivacyPolicy";
import { CurrencyProvider } from "./contexts/CurrencyContext";
import ForgotPassword from "./pages/ForgotPassword";
import ResetPassword from "./pages/ResetPassword";
import ChatBot from "./components/chat/ChatBot";
import MarketNews from "./pages/MarketNews";
import UpiSync from "./pages/UpiSync";
import Achievements from "./pages/Achievements";
import Groups from "./pages/Groups";
import GroupDetail from "./pages/GroupDetail";
import ImportStatement from "./pages/ImportStatement";
import RecurringExpenses from "./pages/RecurringExpenses";
import PaidForMe from "./pages/PaidForMe";
import RecurringExpenseSync from "./components/RecurringExpenseSync";
import CountrySync from "./components/CountrySync";
import NotFound from "./pages/NotFound";
import PreviewLab from "./pages/PreviewLab";

// Helper to reduce repetition
const PrivatePage = ({ children }: { children: React.ReactNode }) => (
  <ProtectedRoute>
    <Layout>{children}</Layout>
  </ProtectedRoute>
);

function App() {
  return (
    <CurrencyProvider>
      <Router>
        <Routes>
          {/* ── Public routes ───────────────────────── */}
          <Route path="/__preview" element={<PreviewLab />} />
          <Route path="/login" element={<Login />} />
          <Route path="/register" element={<Register />} />
          <Route path="/forgotPassword" element={<ForgotPassword />} />
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route
            path="/terms"
            element={
              <Layout>
                <Terms />
              </Layout>
            }
          />
          <Route
            path="/privacy"
            element={
              <Layout>
                <PrivacyPolicy />
              </Layout>
            }
          />

          {/* ── Public Landing Page ──────────────────── */}
          <Route
            path="/"
            element={
              <Layout>
                <Home />
              </Layout>
            }
          />

          {/* ── Protected routes: Penny Assistant (Default) ──────── */}
          <Route
            path="/assistant"
            element={
              <PrivatePage>
                <PennyPage />
              </PrivatePage>
            }
          />
          <Route
            path="/penny"
            element={
              <PrivatePage>
                <PennyPage />
              </PrivatePage>
            }
          />

          {/* ── Secondary Navigation ─────────────────── */}
          <Route
            path="/dashboard"
            element={
              <PrivatePage>
                <Dashboard />
              </PrivatePage>
            }
          />
          <Route
            path="/expenses"
            element={
              <PrivatePage>
                <Expenses />
              </PrivatePage>
            }
          />
          <Route
            path="/income"
            element={
              <PrivatePage>
                <Income />
              </PrivatePage>
            }
          />
          <Route
            path="/budget"
            element={
              <PrivatePage>
                <Budget />
              </PrivatePage>
            }
          />
          <Route
            path="/reports"
            element={
              <PrivatePage>
                <Reports />
              </PrivatePage>
            }
          />
          <Route
            path="/market"
            element={
              <PrivatePage>
                <MarketNews />
              </PrivatePage>
            }
          />
          <Route
            path="/receipt-scanner"
            element={
              <PrivatePage>
                <ReceiptScanner />
              </PrivatePage>
            }
          />
          <Route
            path="/upi-sync"
            element={
              <PrivatePage>
                <UpiSync />
              </PrivatePage>
            }
          />
          <Route
            path="/groups"
            element={
              <PrivatePage>
                <Groups />
              </PrivatePage>
            }
          />
          <Route
            path="/groups/:groupId"
            element={
              <PrivatePage>
                <GroupDetail />
              </PrivatePage>
            }
          />
          <Route
            path="/import"
            element={
              <PrivatePage>
                <ImportStatement />
              </PrivatePage>
            }
          />
          <Route
            path="/recurring"
            element={
              <PrivatePage>
                <RecurringExpenses />
              </PrivatePage>
            }
          />
          <Route
            path="/spent-on-me"
            element={
              <PrivatePage>
                <PaidForMe />
              </PrivatePage>
            }
          />
          <Route
            path="/achievements"
            element={
              <PrivatePage>
                <Achievements />
              </PrivatePage>
            }
          />

          {/* ── Graceful Redirects for Removed Features ── */}
          <Route path="/shop" element={<Navigate to="/assistant" replace />} />
          <Route path="/no-spend" element={<Navigate to="/assistant" replace />} />
          <Route path="/time-machine" element={<Navigate to="/assistant" replace />} />

          <Route path="*" element={<NotFound />} />
        </Routes>

        <ChatBot />
        <Toaster position="top-center" />
        <RecurringExpenseSync />
        <CountrySync />
      </Router>
    </CurrencyProvider>
  );
}

export default App;
