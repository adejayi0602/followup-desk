import { Navigate, Route, Routes } from 'react-router';
import { AgentLayout } from './pages/AgentLayout.tsx';
import { ChatPage } from './pages/ChatPage.tsx';
import { InboxPage } from './pages/InboxPage.tsx';
import { KnowledgePage } from './pages/KnowledgePage.tsx';
import { LoginPage } from './pages/LoginPage.tsx';
import { NewRequestPage } from './pages/NewRequestPage.tsx';
import { RequestPage } from './pages/RequestPage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';
import { SupportPage } from './pages/SupportPage.tsx';

export default function App() {
  return (
    <Routes>
      {/* Customers */}
      <Route path="/" element={<Navigate to="/support" replace />} />
      <Route path="/support" element={<SupportPage />} />
      <Route path="/c/:token" element={<ChatPage />} />
      {/* Agents */}
      <Route path="/login" element={<LoginPage />} />
      <Route path="/agent" element={<AgentLayout />}>
        <Route index element={<InboxPage />} />
        <Route path="new" element={<NewRequestPage />} />
        <Route path="requests/:id" element={<RequestPage />} />
        <Route path="knowledge" element={<KnowledgePage />} />
        <Route path="settings" element={<SettingsPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/support" replace />} />
    </Routes>
  );
}
