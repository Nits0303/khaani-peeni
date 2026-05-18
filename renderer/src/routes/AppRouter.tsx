import { useEffect, useState } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { ProtectedPage, ProtectedRoute } from "@renderer/components/auth/ProtectedRoute";
import { FullscreenSpinner } from "@renderer/components/auth/FullscreenSpinner";
import { AppShell } from "@renderer/components/layout/AppShell";
import { LoginPage } from "@renderer/pages/LoginPage";
import { PlaceholderPage } from "@renderer/pages/PlaceholderPage";
import { MenuPage } from "@renderer/pages/MenuPage";
import { SetupWizard } from "@renderer/pages/SetupWizard";
import { BusinessConfigurationSection } from "@renderer/pages/settings/BusinessConfigurationSection";
import { AuditLogsSection } from "@renderer/pages/settings/AuditLogsSection";
import { NotificationPreferencesSection } from "@renderer/pages/settings/NotificationPreferencesSection";
import { BillingPreferencesSection } from "@renderer/pages/settings/BillingPreferencesSection";
import { LoyaltyProgrammeSection } from "@renderer/pages/settings/LoyaltyProgrammeSection";
import { PromoRulesSection } from "@renderer/pages/settings/PromoRulesSection";
import { DashboardPage } from "@renderer/pages/dashboard/DashboardPage";
import { NoticesSection } from "@renderer/pages/settings/NoticesSection";
import { RestaurantSettingsLayout } from "@renderer/pages/settings/RestaurantSettingsLayout";
import { StaffAndRolesSection } from "@renderer/pages/settings/StaffAndRolesSection";
import { SystemConfigurationSection } from "@renderer/pages/settings/SystemConfigurationSection";
import { TableManagementSection } from "@renderer/pages/settings/TableManagementSection";
import { BranchManagementSection } from "@renderer/pages/settings/BranchManagementSection";
import { MarkAttendanceSection } from "@renderer/pages/settings/MarkAttendanceSection";
import { ProfilePage } from "@renderer/pages/ProfilePage";
import { LanServerReconnectScreen } from "@renderer/components/auth/LanServerReconnectScreen";
import { ApiError, apiGet } from "@renderer/lib/api";
import { isElectronClient, rememberLanServerHost, tryLanCacheRedirect } from "@renderer/lib/browser-lan";
import { ensureDeviceId } from "@renderer/lib/device-id";
import { BootstrapErrorScreen } from "@renderer/components/auth/BootstrapErrorScreen";
import type { SetupStatusPayload } from "@renderer/stores/bootstrap-store";
import { useAuthStore } from "@renderer/stores/auth-store";
import { useBootstrapStore } from "@renderer/stores/bootstrap-store";
import { appRoutes } from "@renderer/routes/route-config";
import { getDefaultAuthenticatedPath } from "@renderer/lib/default-home-path";
import { IngredientUsagesModal } from "@renderer/components/stock/IngredientUsagesModal";
import { ToastContainer } from "@renderer/components/feedback/ToastContainer";
import { BillingPage } from "@renderer/pages/orders/BillingPage";
import { OrdersModulePage } from "@renderer/pages/orders/OrdersModulePage";
import { ReceiptsPage } from "@renderer/pages/receipts/ReceiptsPage";
import { StockModulePage } from "@renderer/pages/stock/StockModulePage";
import { CustomersPage } from "@renderer/pages/customers/CustomersPage";
import { AnalyticsPage } from "@renderer/pages/analytics/AnalyticsPage";
import { InfrastructureModulePage } from "@renderer/pages/infrastructure/InfrastructureModulePage";
import { BanquetBookingPage } from "@renderer/pages/orders/BanquetBookingPage";

const SetupRoute = (): JSX.Element => {
  const setupComplete = useBootstrapStore((s) => s.setupComplete);
  if (setupComplete) {
    return <Navigate to="/login" replace />;
  }
  return <SetupWizard />;
};

const LoginRoute = (): JSX.Element => {
  const setupComplete = useBootstrapStore((s) => s.setupComplete);
  const token = useAuthStore((s) => s.token);
  if (!setupComplete) {
    return <Navigate to="/setup" replace />;
  }
  if (token) {
    return <Navigate to="/" replace />;
  }
  return <LoginPage />;
};

const DefaultRedirect = (): JSX.Element => {
  const setupComplete = useBootstrapStore((s) => s.setupComplete);
  const token = useAuthStore((s) => s.token);
  if (!setupComplete) {
    return <Navigate to="/setup" replace />;
  }
  if (!token) {
    return <Navigate to="/login" replace />;
  }
  return <Navigate to="/" replace />;
};

const pageForPath = (path: string, title: string): JSX.Element => {
  const route = appRoutes.find((r) => r.path === path);
  if (route?.authOnly) {
    return (
      <ProtectedPage authOnly>
        <PlaceholderPage title={title} />
      </ProtectedPage>
    );
  }
  if (route?.anyOfPermissions?.length) {
    return (
      <ProtectedPage anyOfPermissions={route.anyOfPermissions}>
        <PlaceholderPage title={title} />
      </ProtectedPage>
    );
  }
  const permission = route?.permission ?? "ACCESS_DASHBOARD";
  return (
    <ProtectedPage permission={permission}>
      <PlaceholderPage title={title} />
    </ProtectedPage>
  );
};

const IndexPage = (): JSX.Element => {
  const permissions = useAuthStore((s) => s.permissions);
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const branchId = useAuthStore((s) => s.branchId);
  if (isSuperAdmin && branchId == null) {
    return <Navigate to="/settings/branches" replace />;
  }
  if (permissions.includes("ACCESS_DASHBOARD")) {
    return <DashboardPage />;
  }
  return <Navigate to={getDefaultAuthenticatedPath(permissions)} replace />;
};

const AppRoutes = (): JSX.Element => {
  return (
    <Routes>
      <Route path="/setup" element={<SetupRoute />} />
      <Route path="/login" element={<LoginRoute />} />
      <Route element={<ProtectedRoute />}>
        <Route element={<AppShell />}>
          <Route index element={<IndexPage />} />
          <Route
            path="orders"
            element={
              <ProtectedPage permission="ACCESS_ORDERS">
                <OrdersModulePage />
              </ProtectedPage>
            }
          />
          <Route
            path="infrastructure"
            element={
              <ProtectedPage authOnly>
                <InfrastructureModulePage />
              </ProtectedPage>
            }
          />
          <Route
            path="orders/billing/:orderId"
            element={
              <ProtectedPage permission="ACCESS_ORDERS">
                <BillingPage />
              </ProtectedPage>
            }
          />
          <Route
            path="orders/banquet/:banquetId/book"
            element={
              <ProtectedPage permission="ACCESS_ORDERS">
                <BanquetBookingPage />
              </ProtectedPage>
            }
          />
          <Route
            path="receipts"
            element={
              <ProtectedPage permission="ACCESS_RECEIPTS">
                <ReceiptsPage />
              </ProtectedPage>
            }
          />
          <Route
            path="stock"
            element={
              <ProtectedPage anyOfPermissions={["ACCESS_STOCK", "CAN_LOG_WASTAGE"]}>
                <StockModulePage />
              </ProtectedPage>
            }
          />
          <Route
            path="analytics"
            element={
              <ProtectedPage permission="ACCESS_ANALYTICS">
                <AnalyticsPage />
              </ProtectedPage>
            }
          />
          <Route
            path="menu"
            element={
              <ProtectedPage permission="ACCESS_MENU">
                <MenuPage />
              </ProtectedPage>
            }
          />
          <Route
            path="customers"
            element={
              <ProtectedPage permission="ACCESS_ORDERS">
                <CustomersPage />
              </ProtectedPage>
            }
          />
          <Route path="profile" element={<ProfilePage />} />
          <Route
            path="settings"
            element={
              <ProtectedPage permission="ACCESS_SETTINGS">
                <RestaurantSettingsLayout />
              </ProtectedPage>
            }
          >
            <Route index element={<Navigate to="tables" replace />} />
            <Route path="branches" element={<BranchManagementSection />} />
            <Route
              path="system"
              element={
                <ProtectedPage permission="CAN_CONFIGURE_SETTINGS">
                  <SystemConfigurationSection />
                </ProtectedPage>
              }
            />
            <Route
              path="business"
              element={
                <ProtectedPage permission="CAN_CONFIGURE_SETTINGS">
                  <BusinessConfigurationSection />
                </ProtectedPage>
              }
            />
            <Route
              path="tables"
              element={
                <ProtectedPage anyOfPermissions={["CAN_CONFIGURE_SETTINGS", "CAN_MANAGE_TABLES"]}>
                  <TableManagementSection />
                </ProtectedPage>
              }
            />
            <Route
              path="mark-attendance"
              element={
                <ProtectedPage permission="CAN_MANAGE_STAFF_ATTENDANCE">
                  <MarkAttendanceSection />
                </ProtectedPage>
              }
            />
            <Route
              path="staff"
              element={
                <ProtectedPage
                  anyOfPermissions={["CAN_CONFIGURE_SETTINGS", "CAN_MANAGE_STAFF", "CAN_MANAGE_ROLES"]}
                >
                  <StaffAndRolesSection />
                </ProtectedPage>
              }
            />
            <Route
              path="billing"
              element={
                <ProtectedPage permission="CAN_CONFIGURE_SETTINGS">
                  <BillingPreferencesSection />
                </ProtectedPage>
              }
            />
            <Route
              path="loyalty"
              element={
                <ProtectedPage permission="CAN_CONFIGURE_SETTINGS">
                  <LoyaltyProgrammeSection />
                </ProtectedPage>
              }
            />
            <Route
              path="promo-rules"
              element={
                <ProtectedPage permission="CAN_CONFIGURE_SETTINGS">
                  <PromoRulesSection />
                </ProtectedPage>
              }
            />
            <Route
              path="audit"
              element={
                <ProtectedPage anyOfPermissions={["CAN_CONFIGURE_SETTINGS", "CAN_VIEW_AUDIT_LOGS"]}>
                  <AuditLogsSection />
                </ProtectedPage>
              }
            />
            <Route
              path="notifications"
              element={
                <ProtectedPage permission="CAN_CONFIGURE_SETTINGS">
                  <NotificationPreferencesSection />
                </ProtectedPage>
              }
            />
            <Route
              path="notices"
              element={
                <ProtectedPage anyOfPermissions={["CAN_CONFIGURE_SETTINGS", "CAN_MANAGE_NOTICES"]}>
                  <NoticesSection />
                </ProtectedPage>
              }
            />
            <Route path="custom-fields" element={<Navigate to="/settings/system" replace />} />
          </Route>
        </Route>
      </Route>
      <Route path="*" element={<DefaultRedirect />} />
    </Routes>
  );
};

export const AppRouter = (): JSX.Element => {
  const [booting, setBooting] = useState(true);
  const [fatalMessage, setFatalMessage] = useState<string | null>(null);
  const [lanGate, setLanGate] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const run = async (): Promise<void> => {
      try {
        await ensureDeviceId();
        if (!isElectronClient()) {
          const redirected = await tryLanCacheRedirect();
          if (redirected || cancelled) {
            return;
          }
        }
        const [, status] = await Promise.all([
          useAuthStore.getState().initializeAuth(),
          apiGet<SetupStatusPayload>("/api/setup/status", null),
        ]);
        if (!cancelled) {
          useBootstrapStore.getState().applySetupStatus(status);
          if (!isElectronClient() && typeof window !== "undefined") {
            rememberLanServerHost(window.location.hostname);
          }
        }
      } catch (e) {
        if (!cancelled) {
          if (e instanceof ApiError && e.code === "DATABASE_UNAVAILABLE") {
            setFatalMessage(e.message);
          } else if (e instanceof ApiError && e.code === "NETWORK_ERROR" && !isElectronClient()) {
            setLanGate(true);
          } else {
            useBootstrapStore.getState().applySetupStatus({ setupComplete: false, activeStaff: [] });
          }
        }
      } finally {
        if (!cancelled) {
          setBooting(false);
        }
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, []);

  if (fatalMessage) {
    return <BootstrapErrorScreen message={fatalMessage} />;
  }

  if (lanGate) {
    return <LanServerReconnectScreen />;
  }

  if (booting) {
    return <FullscreenSpinner />;
  }

  return (
    <BrowserRouter>
      <ToastContainer />
      <IngredientUsagesModal />
      <AppRoutes />
    </BrowserRouter>
  );
};
