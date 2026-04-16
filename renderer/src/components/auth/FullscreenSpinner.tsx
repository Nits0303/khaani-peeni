import { Loader2 } from "lucide-react";

export const FullscreenSpinner = (): JSX.Element => {
  return (
    <div className="flex min-h-screen items-center justify-center bg-bg-page">
      <Loader2 className="h-12 w-12 animate-spin text-accent" aria-label="Loading" />
    </div>
  );
};
