import type { NormalizedCallEvent } from '@erp/shared';

export interface TelephonyCredentials {
  apiUrl: string | null;
  apiKey: string | null;
  apiSalt: string | null;
  webhookToken: string;
}

export interface ProviderCallEvent extends NormalizedCallEvent {
  commandId?: string;
  /** Megafon can cancel one employee's leg after another employee answers. */
  provisionalEnd?: boolean;
  inferEndedStatus?: boolean;
}

export interface OutboundCall {
  commandId: string;
  phone: string;
  extension: string;
  sipLogin: string | null;
}

export interface RecordingSource {
  recordingExternalId: string | null;
  recordingUrl: string | null;
}

export interface DownloadedRecording {
  data: Uint8Array<ArrayBuffer>;
  mime: string;
}

export interface TelephonyAdapter {
  verifyAndParseWebhook(request: Request, path: string, credentials: TelephonyCredentials): Promise<ProviderCallEvent | null>;
  initiateCall(credentials: TelephonyCredentials, call: OutboundCall): Promise<{ externalId?: string }>;
  downloadRecording(credentials: TelephonyCredentials, recording: RecordingSource): Promise<DownloadedRecording>;
}
