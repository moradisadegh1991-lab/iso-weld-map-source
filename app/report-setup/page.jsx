"use client";
import ReportSetup from "../../components/workflow/ReportSetup";
import { usePlatform } from "../../lib/client/platform.mjs";

export default function ReportSetupPage() {
  const { projectId, contractId } = usePlatform();
  return <ReportSetup key={contractId || projectId} />;
}
