import { connection } from "next/server";
import { Suspense } from "react";
import WorkspaceStarter from "@/components/WorkspaceStarter";
import { checkDatabaseHealth, listItems } from "@/lib/data";
import type { ItemDTO } from "@/lib/types";
import styles from "./page.module.css";

async function WorkspaceLoader() {
  await connection();

  const health = await checkDatabaseHealth();
  let initialItems: ItemDTO[] = [];

  if (health.database.status === "connected") {
    try {
      initialItems = await listItems();
    } catch {
      initialItems = [];
    }
  }

  return (
    <WorkspaceStarter initialHealth={health} initialItems={initialItems} />
  );
}

function WorkspaceFallback() {
  return (
    <div className={styles.fallbackShell}>
      <main className={styles.fallbackMain}>
        <div className={styles.fallbackCard}>
          Loading workspace and checking database status...
        </div>
      </main>
    </div>
  );
}

export default function HomePage() {
  return (
    <Suspense fallback={<WorkspaceFallback />}>
      <WorkspaceLoader />
    </Suspense>
  );
}
