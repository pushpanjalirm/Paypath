import { AutomationList } from "@/components/automations/automation-list";
import { PageHeader } from "@/components/page-header";

export default function Page() {
  return (
    <>
      <PageHeader title="Automations" description="Reminder sequences that chase owners for you" />
      <main className="mx-auto w-full max-w-5xl p-6">
        <AutomationList />
      </main>
    </>
  );
}
