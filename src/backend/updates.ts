import type {
  DurableObjectState,
  WebSocket as WorkerSocket,
  WebSocketPair as SocketPair,
} from '@cloudflare/workers-types';

declare const WebSocketPair: typeof SocketPair;
export type Audience = 'staff' | 'site';

// Private to the data Worker. Only invalidation hints travel over the sockets.
// A ticket is single-use, never an ID token. The site cannot subscribe to quote activity.
export class HelperUpdates {
  constructor(private readonly ctx: DurableObjectState) {
    ctx.storage.sql.exec(
      'CREATE TABLE IF NOT EXISTS tickets (id TEXT PRIMARY KEY, audience TEXT, expires INTEGER)',
    );
  }

  async fetch(request: Request) {
    const url = new URL(request.url);
    const db = this.ctx.storage.sql;
    if (url.pathname === '/ticket' && request.method === 'POST') {
      const ticket = crypto.randomUUID();
      db.exec('DELETE FROM tickets WHERE expires <= ?', Date.now());
      db.exec(
        'INSERT INTO tickets VALUES (?,?,?)',
        ticket,
        url.searchParams.get('for') === 'site' ? 'site' : 'staff',
        Date.now() + 30000,
      );
      return Response.json({ ticket });
    }
    if (
      url.pathname === '/api/helper/live' &&
      request.headers.get('upgrade')?.toLowerCase() === 'websocket'
    ) {
      const [protocol, ticket] = request.headers.get('sec-websocket-protocol')?.split(/,\s*/u) ?? [];
      if (protocol !== 'fj-v1' || !ticket || ticket.length !== 36) return new Response(null, { status: 401 });
      const [row] = db
        .exec<{ audience: Audience }>(
          'DELETE FROM tickets WHERE id=? AND expires>? RETURNING audience',
          ticket,
          Date.now(),
        )
        .toArray();
      if (!row) return new Response(null, { status: 403 });
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server, [row.audience]);
      return new Response(null, {
        status: 101,
        headers: { 'sec-websocket-protocol': protocol },
        webSocket: client,
      } as ResponseInit);
    }
    if (url.pathname === '/notify' && request.method === 'POST') {
      const topics = (await request.json()) as string[];
      for (const group of ['staff', 'site']) {
        const updates = group === 'site' ? topics.filter((t) => t === 'catalog') : topics;
        if (!updates.length) continue;
        const data = JSON.stringify(updates);
        for (const ws of this.ctx.getWebSockets(group)) {
          try {
            ws.send(data);
          } catch {
            /* the next connection always rechecks its revision */
          }
        }
      }
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 404 });
  }
  webSocketMessage(ws: WorkerSocket) {
    ws.close(1008, 'read only');
  }
  webSocketClose(ws: WorkerSocket) {
    try {
      ws.close(1000);
    } catch {}
  }
  webSocketError(ws: WorkerSocket) {
    try {
      ws.close(1011);
    } catch {}
  }
}
