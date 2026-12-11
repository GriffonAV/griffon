import { createContext } from "react";

export type GriffonRuntime = {
  store: Record<string, unknown>;
  onAction: (action: string, event?: unknown) => Promise<void>;
  setBoundValue: (path: string, value: unknown) => void;
};

export const GriffonRuntimeContext = createContext<GriffonRuntime | null>(null);
