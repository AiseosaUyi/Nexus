import { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';
import * as Y from 'yjs';
import { Observable } from 'lib0/observable';

export const REALTIME_PRIVATE = process.env.NEXT_PUBLIC_REALTIME_PRIVATE === '1';

export interface SupabaseYjsOptions {
  channelName: string;
  supabase: SupabaseClient;
  doc: Y.Doc;
}

/**
 * SupabaseYjsProvider bridges a Yjs document with a Supabase Realtime channel.
 * It handles both document synchronization and user presence.
 *
 * Lifecycle: the editor creates one provider per (node, doc) and calls
 * `connect()` in an effect and `release()` in that effect's cleanup. `release()`
 * closes the channel on the next tick, and a `connect()` in between cancels it.
 * React (dev Strict Mode) unmounts and remounts every effect once; closing
 * immediately used to leave the memoised provider holding a CLOSED channel, so
 * no live edits were sent or received for the rest of the session.
 */
export class SupabaseYjsProvider extends Observable<string> {
  private channel: RealtimeChannel | null = null;
  private supabase: SupabaseClient;
  public doc: Y.Doc;
  private channelName: string;
  private pendingClose: ReturnType<typeof setTimeout> | null = null;

  constructor({ channelName, supabase, doc }: SupabaseYjsOptions) {
    super();
    this.channelName = channelName;
    this.supabase = supabase;
    this.doc = doc;
    this.doc.on('update', this.onDocUpdate);
    this.connect();
  }

  /** Local Yjs updates go out to the other editors on the channel. */
  private onDocUpdate = (update: Uint8Array, origin: unknown) => {
    // Updates applied from the channel carry `this` as origin: don't echo them.
    if (origin === this || !this.channel) return;
    this.channel.send({
      type: 'broadcast',
      event: 'sync',
      payload: { update: Array.from(update) }, // JSON transport
    });
  };

  /** Join the channel (idempotent); cancels a pending close. */
  public connect() {
    if (this.pendingClose) {
      clearTimeout(this.pendingClose);
      this.pendingClose = null;
    }
    if (this.channel) return;

    // Private channels are authorised by RLS on realtime.messages (migration
    // 34). Gated by env so the switch happens only after that migration is
    // applied — a private join with no policies would be refused.
    const channel = this.supabase.channel(this.channelName, {
      config: {
        broadcast: { ack: true },
        presence: { key: 'editor' },
        private: REALTIME_PRIVATE,
      },
    });

    channel.on('broadcast', { event: 'sync' }, ({ payload }) => {
      if (payload && payload.update) {
        Y.applyUpdate(this.doc, new Uint8Array(payload.update), this);
      }
    });

    channel.subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        this.emit('status', [{ status: 'connected' }]);
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        console.warn(`[SupabaseYjsProvider] ${this.channelName}: ${status}; live edits paused, saves still work`);
      }
    });

    this.channel = channel;
  }

  /** Close the channel on the next tick unless `connect()` is called first. */
  public release() {
    if (this.pendingClose) return;
    this.pendingClose = setTimeout(() => {
      this.pendingClose = null;
      this.disconnect();
    }, 0);
  }

  private disconnect() {
    if (!this.channel) return;
    const channel = this.channel;
    this.channel = null;
    void this.supabase.removeChannel(channel);
  }

  /**
   * Updates the user's presence state (e.g., cursor position).
   */
  public async setPresence(state: any) {
    await this.channel?.track(state);
  }

  /**
   * Closes the channel now and stops listening to the doc. The doc itself is
   * owned by the editor and is not destroyed here.
   */
  public destroy() {
    if (this.pendingClose) {
      clearTimeout(this.pendingClose);
      this.pendingClose = null;
    }
    this.disconnect();
    this.doc.off('update', this.onDocUpdate);
    super.destroy();
  }
}
