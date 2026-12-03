import { ref } from 'vue';
import { createCourseLiveTicket } from '@/api/course';

export function useCourseLive({ onEvent = () => {}, onReconnect = () => {} } = {}) {
  const state = ref('idle');
  const instance = ref('');
  const event = ref(null);
  let running = false;
  let hasConnected = false;
  let retryDelay = 1000;
  let retry;
  let handshakeTimeout;
  let connection;
  let request;

  function retryConnection() {
    if (!running) return;
    state.value = 'reconnecting';
    window.clearTimeout(retry);
    retry = window.setTimeout(connect, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 12000);
  }

  async function connect() {
    if (!running) return;
    state.value = 'connecting';
    const started = new AbortController();
    request = started;
    const requestTimeout = window.setTimeout(() => started.abort(), 5000);
    try {
      const ticket = await createCourseLiveTicket(started.signal);
      if (!running || request !== started) return;
      if (!ticket) {
        state.value = 'unavailable';
        return;
      }
      const address = new URL('/api/dashboard/course-live', window.location.href);
      address.protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      address.searchParams.set('ticket', ticket);
      const socket = new WebSocket(address);
      connection = socket;
      handshakeTimeout = window.setTimeout(() => socket.close(), 7500);
      socket.onmessage = (message) => {
        if (!running || connection !== socket) return;
        let data;
        try {
          data = JSON.parse(message.data);
        } catch {
          return;
        }
        if (data.type === 'connected') {
          window.clearTimeout(handshakeTimeout);
          instance.value = data.instance;
          state.value = 'connected';
          retryDelay = 1000;
          if (hasConnected) onReconnect();
          hasConnected = true;
        } else if (['report-approved', 'quality-changed', 'equipment-changed'].includes(data.type)
            && data.eventId && event.value?.eventId !== data.eventId) {
          event.value = data;
          onEvent(data);
        }
      };
      socket.onclose = () => {
        if (connection !== socket) return;
        window.clearTimeout(handshakeTimeout);
        connection = null;
        retryConnection();
      };
    } catch {
      if (request === started) retryConnection();
    } finally {
      window.clearTimeout(requestTimeout);
      if (request === started) request = null;
    }
  }

  function start() {
    if (running) return;
    running = true;
    connect();
  }

  function stop() {
    running = false;
    window.clearTimeout(retry);
    window.clearTimeout(handshakeTimeout);
    request?.abort();
    const socket = connection;
    connection = null;
    socket?.close();
  }

  return { state, instance, event, start, stop };
}
