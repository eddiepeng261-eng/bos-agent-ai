export interface EvidenceSdkLogCapture {
    readonly data: Uint8Array | Buffer;
    readonly sourceName: 'app.log' | 'sdk.log';
    readonly format?: 'native-logg';
    readonly sourceBytes: number | null;
    readonly capturedBytes: number;
    readonly truncated: boolean;
    readonly changed: boolean;
    readonly redacted: boolean;
    readonly status: 'included' | 'missing' | 'unavailable';
  }

export interface EvidenceDetailInput {
    readonly id: string;
    readonly name: string;
    readonly scope?: string;
    readonly content: string;
    readonly authorized: boolean;
  }

export interface EvidenceAttachmentInput {
    readonly id: string;
    readonly name: string;
    readonly mimeType: string;
    readonly data: Uint8Array | Buffer;
    readonly authorized: boolean;
  }
