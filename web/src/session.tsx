import { createContext, useContext } from "react";

export interface SessionUser {
  id: string;
  login: string;
  role: "admin" | "manager" | "warehouse" | "fulfillment";
  warehouseId: string | null;
  guideCompleted: boolean;
  menus: string[] | null;
}

export const SessionContext = createContext<SessionUser | null>(null);

export function useSession() {
  return useContext(SessionContext);
}
