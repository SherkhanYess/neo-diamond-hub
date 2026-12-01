import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { SessionProvider } from './context/SessionContext'
import { BrandProvider } from './context/BrandContext'
import { PeriodProvider } from './context/PeriodContext'
import { ToastProvider } from './components/common/Toast'
import ProtectedRoute from './components/Shell/ProtectedRoute'
import AppShell from './components/Shell/AppShell'
import LoginPage from './components/Auth/LoginPage'
import SettingsLayout from './components/Settings/SettingsLayout'
import DashboardPage from './components/Dashboard/DashboardPage'
import PlanningHub from './components/Planning/PlanningHub'
import SourcesPage from './components/Marketing/SourcesPage'
import SourcePage from './components/Marketing/SourcePage'
import SalesDeptPage from './components/Sales/SalesDeptPage'
import UnitPage from './components/Sales/UnitPage'
import { SALES_CAPS } from './lib/permissions'
import TasksPage from './components/Tasks/TasksPage'
import CommercePage from './components/Commerce/CommercePage'
import ReferencePage from './components/Reference/ReferencePage'
import FinancePage from './components/Finance/FinancePage'

export default function App() {
  return (
    <SessionProvider>
      <BrandProvider>
      <PeriodProvider>
      <ToastProvider>
        <BrowserRouter>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route
              element={
                <ProtectedRoute>
                  <AppShell />
                </ProtectedRoute>
              }
            >
              <Route
                path="/"
                element={
                  <ProtectedRoute requireCap="view_reports">
                    <DashboardPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/commerce"
                element={
                  <ProtectedRoute requireCap="view_reports">
                    <CommercePage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/planning"
                element={
                  <ProtectedRoute requireCap={['view_reports', 'edit_plan', 'approve_plan', 'sales_all']}>
                    <PlanningHub />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/finance"
                element={
                  <ProtectedRoute requireCap="finance">
                    <FinancePage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/marketing"
                element={
                  <ProtectedRoute requireCap="view_reports">
                    <SourcesPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/marketing/source/:sourceId"
                element={
                  <ProtectedRoute requireCap="view_reports">
                    <SourcePage />
                  </ProtectedRoute>
                }
              />
              <Route path="/marketing/performance" element={<Navigate to="/marketing" replace />} />
              <Route
                path="/sales"
                element={
                  <ProtectedRoute requireCap={SALES_CAPS}>
                    <SalesDeptPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/sales/unit/:unitId"
                element={
                  <ProtectedRoute requireCap={SALES_CAPS}>
                    <UnitPage />
                  </ProtectedRoute>
                }
              />
              {/* Таплинк is now the «Профиль» converter inside Instagram. */}
              <Route path="/taplink" element={<Navigate to="/marketing" replace />} />
              {/* «Задачи» вместо «Журнала решений» (01.12.2026); журнал перенесён карточками. */}
              <Route path="/decisions" element={<Navigate to="/tasks" replace />} />
              <Route
                path="/tasks"
                element={
                  <ProtectedRoute>
                    <TasksPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/reference"
                element={
                  <ProtectedRoute requireCap="view_reports">
                    <ReferencePage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/settings"
                element={
                  <ProtectedRoute requireCap={['settings', 'finance']}>
                    <SettingsLayout />
                  </ProtectedRoute>
                }
              />
            </Route>
          </Routes>
        </BrowserRouter>
      </ToastProvider>
      </PeriodProvider>
      </BrandProvider>
    </SessionProvider>
  )
}
