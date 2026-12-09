export type SdkMessageWindow = {
  mem_tag: string;
  msgs: string[];
  has_more_before: boolean;
  has_more_after: boolean;
  ui_offset?: number;
  position?: number;
  message_id?: string;
};
