import Dashboard from "@/components/dashboard/Dashboard";
import WorkspaceBootstrap from "@/components/auth/WorkspaceBootstrap";

export default function Home() {
  return (
    <WorkspaceBootstrap>
      <Dashboard />
    </WorkspaceBootstrap>
  );
}
