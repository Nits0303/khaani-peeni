import { useEffect } from "react";
import { TooltipProvider } from "@renderer/components/ui/tooltip";
import { attachNotificationDevHelper } from "@renderer/lib/realtime";
import { AppRouter } from "@renderer/routes/AppRouter";

const App = (): JSX.Element => {
  useEffect(() => {
    attachNotificationDevHelper();
  }, []);

  return (
    <TooltipProvider delayDuration={150}>
      <AppRouter />
    </TooltipProvider>
  );
};

export default App;
