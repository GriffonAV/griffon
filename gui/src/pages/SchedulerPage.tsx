import { PageLayout } from "@/components/layout/PageLayout";
import { SchedulerSettings } from "@/components/settings/SchedulerSettings";

export default function SchedulerPage() {
  return (
    <PageLayout title="Scheduler" mode="fill">
      <SchedulerSettings />
    </PageLayout>
  );
}
