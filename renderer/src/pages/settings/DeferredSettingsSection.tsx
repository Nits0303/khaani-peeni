import { ComingSoonSection } from "@renderer/pages/settings/ComingSoonSection";
import { SettingsSectionShell } from "@renderer/pages/settings/SettingsSectionShell";

export const DeferredSettingsSection = ({
  title,
  description,
}: {
  title: string;
  description: string;
}): JSX.Element => {
  return (
    <SettingsSectionShell title={title} description={description}>
      <ComingSoonSection />
    </SettingsSectionShell>
  );
};
