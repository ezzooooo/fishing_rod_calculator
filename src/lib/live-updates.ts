// Shared by the helper and the sales site. Only the names of changed lists are
// sent over this connection. The regular authenticated API supplies all records.
export function subscribeToChanges(options: {
  endpoint: string;
  ticket: () => Promise<string>;
  refresh: (topics?: string[]) => void;
}) {
  if (typeof window === "undefined") return () => {};
  let socket: WebSocket | undefined;
  let closed = false;
  let connecting = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let backoff = 1000;
  let checked = Date.now();
  const refresh = (topics?: string[]) => {
    if (closed || document.hidden) return;
    checked = Date.now();
    options.refresh(topics);
  };
  function retrySoon() {
    if (closed || retry !== undefined || document.hidden) return;
    retry = setTimeout(
      () => {
        retry = undefined;
        void connect();
      },
      backoff + Math.random() * 500,
    );
    backoff = Math.min(30000, backoff * 2);
  }
  async function connect() {
    if (closed || connecting || socket || document.hidden || !navigator.onLine) return;
    connecting = true;
    try {
      const token = await options.ticket();
      if (closed || document.hidden) return;
      const url = new URL(options.endpoint, location.href);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      const client = new WebSocket(url, ["fj-v1", token]);
      socket = client;
      client.onopen = () => {
        backoff = 1000;
        refresh(); // closes the gap between the first snapshot and joining the socket
      };
      client.onmessage = (event) => {
        try {
          const topics: unknown = JSON.parse(String(event.data));
          if (Array.isArray(topics)) refresh(topics);
        } catch {
          refresh();
        }
      };
      client.onerror = () => client.close();
      client.onclose = () => {
        if (client !== socket) return;
        socket = undefined;
        retrySoon();
      };
    } catch {
      retrySoon();
    } finally {
      connecting = false;
    }
  }
  function resume() {
    if (document.hidden) return;
    refresh();
    void connect();
  }
  function disconnect() {
    const previous = socket;
    socket = undefined;
    previous?.close();
  }
  document.addEventListener("visibilitychange", resume);
  window.addEventListener("online", resume);
  window.addEventListener("offline", disconnect);
  window.addEventListener("pagehide", disconnect);
  window.addEventListener("pageshow", resume);
  window.addEventListener("focus", resume);
  // Catch a missed push without routinely downloading the catalog. Only visible
  // disconnected tabs use the faster check. No timers refresh hidden views.
  const check = setInterval(() => {
    if (document.hidden || !navigator.onLine) return;
    const connected = socket?.readyState === WebSocket.OPEN;
    if (Date.now() - checked >= (connected ? 90000 : 8000)) refresh();
    if (!socket && !retry) void connect();
  }, 4000);
  void connect();
  return () => {
    closed = true;
    clearTimeout(retry);
    clearInterval(check);
    document.removeEventListener("visibilitychange", resume);
    window.removeEventListener("online", resume);
    window.removeEventListener("offline", disconnect);
    window.removeEventListener("pagehide", disconnect);
    window.removeEventListener("pageshow", resume);
    window.removeEventListener("focus", resume);
    disconnect();
  };
}
