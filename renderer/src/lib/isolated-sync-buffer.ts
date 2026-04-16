import { getDeviceIdSync } from "@renderer/lib/device-id";

export type IsolatedReconcileEvent = {
  event_type: string;
  payload: unknown;
  device_id: string;
  local_sequence_number: number;
  created_at: string;
  event_id: string;
};

const buffer: IsolatedReconcileEvent[] = [];
let seq = 0;
let isolatedRecording = false;

export const setIsolatedRecording = (on: boolean): void => {
  isolatedRecording = on;
};

export const getIsolatedRecording = (): boolean => isolatedRecording;

export const pushIsolatedEvent = (event_type: string, payload: unknown): void => {
  if (!isolatedRecording) {
    return;
  }
  const event_id =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  buffer.push({
    event_type,
    payload,
    device_id: getDeviceIdSync(),
    local_sequence_number: ++seq,
    created_at: new Date().toISOString(),
    event_id,
  });
};

export const takeIsolatedEventsForReconcile = (): IsolatedReconcileEvent[] => {
  const out = [...buffer];
  buffer.length = 0;
  return out;
};
