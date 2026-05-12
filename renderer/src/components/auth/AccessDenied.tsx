export const AccessDenied = ({ message }: { message?: string }): JSX.Element => {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-bg-modal bg-bg-card/40 p-8 text-center">
      <h2 className="text-xl font-semibold text-fg-yellow">Access Denied</h2>
      <p className="max-w-md text-fg-muted">{message ?? "You do not have permission to access this page."}</p>
    </div>
  );
};
