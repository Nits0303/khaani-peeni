import type { ReactNode } from "react";

export const SettingsSectionShell = ({
  title,
  description,
  titleAction,
  children,
}: {
  title: string;
  description: string;
  titleAction?: ReactNode;
  children: ReactNode;
}): JSX.Element => {
  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold text-fg-yellow">{title}</h1>
          <p className="mt-1 text-sm text-fg-muted">{description}</p>
        </div>
        {titleAction ? <div className="flex shrink-0 items-center gap-2">{titleAction}</div> : null}
      </div>
      <div className="mt-6">{children}</div>
    </div>
  );
};
