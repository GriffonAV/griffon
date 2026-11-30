import { ThemeProvider } from "@/providers/ThemeProvider";
import { TitleBar } from "@/components/layout/TitleBar";
import { Sidebar } from "@/components/layout/Sidebar";
import { Routes, Route } from "react-router-dom";
import HomePage from "@/pages/HomePage";
import PluginPage from "@/pages/PluginPage";
import SettingsPage from "@/pages/SettingsPage";
import SchedulerPage from "@/pages/SchedulerPage";
import LogsPage from "./pages/LogsPage";
import { ThemeInitializer } from "./components/layout/ModeToggle";
import { PluginProvider } from "@/bindings/PluginContext";
import { TooltipProvider } from "@/components/ui/tooltip"
import { useDaemonNotifications } from "@/hooks/useDaemonNotifications";
import { initializeRequestManager } from "./services/requestManager";
import { SidebarProvider } from "@/providers/SidebarProvider";

export default function App() {
  useDaemonNotifications();
  initializeRequestManager();

  return (
    <PluginProvider>
      <TooltipProvider>

        <ThemeProvider defaultTheme="dark" storageKey="vite-ui-theme">
          <SidebarProvider>

            <ThemeInitializer />
            <div className="bg-sidebar flex h-screen flex-col">

              <TitleBar />
              <div className="flex flex-1 overflow-hidden">
                <Sidebar />

                <Routes>
                  <Route path="/" element={<HomePage />} />
                  <Route path="/dashboard" element={<HomePage />} />

                  <Route path="/log" element={<LogsPage />} />
                  <Route path="/scheduler" element={<SchedulerPage />} />
                  <Route path="/settings" element={<SettingsPage />} />

                  <Route path="/plugin/:name" element={<PluginPage />} />
                </Routes>

              </div>

            </div>
          </SidebarProvider>
        </ThemeProvider>
      </TooltipProvider>
    </PluginProvider>
  );
}
