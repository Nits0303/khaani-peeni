interface PlaceholderPageProps {
  title: string;
}

export const PlaceholderPage = ({ title }: PlaceholderPageProps): JSX.Element => {
  return (
    <section className="flex min-h-0 flex-1 items-center justify-center rounded-xl border border-bg-modal bg-bg-card/40">
      <h2 className="text-3xl font-semibold text-fg-white">{title}</h2>
    </section>
  );
};
