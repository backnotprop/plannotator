/** Fields the engine's branch adds to core: this file goes when that lands. */
export {};
declare module '@plannotator/core/inbox-cloud' {
  interface InboxCloudWake {
    heard_at?: string;
    silent?: true;
    stopped?: true;
    note?: string;
  }
}
