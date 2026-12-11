export const ITEM_CATEGORIES = ["general", "idea", "task"] as const;

export type ItemCategory = (typeof ITEM_CATEGORIES)[number];

export interface ItemDTO {
  id: number;
  title: string;
  category: string;
  completed: boolean;
  createdAt: string;
  updatedAt: string;
}

export type DatabaseHealthStatus =
  | "connected"
  | "needs_migration"
  | "unconfigured"
  | "error";

export interface HealthPayload {
  app: "ok";
  database: {
    status: DatabaseHealthStatus;
    latencyMs?: number;
    postgresVersion?: string;
    itemsTableReady?: boolean;
    message?: string;
  };
  timestamp: string;
}
