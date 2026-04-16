export const BootstrapErrorScreen = ({ message }: { message: string }): JSX.Element => {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-bg-page px-6 text-center">
      <h1 className="text-xl font-semibold text-fg-yellow">Cannot start khaani-peeni</h1>
      <p className="max-w-lg text-sm text-fg-muted">{message}</p>
    </div>
  );
};
