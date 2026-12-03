import { ref, toRef } from 'vue';
import { createCourseLiveTicket } from '@/api/course';
import { architectureLive, recordLiveEvent } from '@/stores/architectureTelemetry';

const subscribers = new Set();
const state = toRef(architectureLive, 'state');
const instance = toRef(architectureLive, 'instance');

function createTransport() {
  let running = false;
  let retryDelay = 1000;
  let retry;
  let handshakeTimeout;
  let connection;
  let request;

  function retryConnection() {
    if (!running) {
      return;
    }
    instance.value = '';
    state.value = 'reconnecting';
    window.clearTimeout(retry);
    retry = window.setTimeout(connect, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 12000);
  }

  async function connect() {
    if (!running) {
      return;
    }
    state.value = 'connecting';
    const started = new AbortController();
    request = started;
    const requestTimeout = window.setTimeout(() => started.abort(), 5000);
    try {
      const ticket = await createCourseLiveTicket(started.signal);
      if (!running || request !== started) {
        return;
      }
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
        if (!running || connection !== socket) {
          return;
        }
        let data;
        try {
          data = JSON.parse(message.data);
        } catch {
          return;
        }
        if (data?.type === 'connected') {
          window.clearTimeout(handshakeTimeout);
          instance.value = data.instance;
          state.value = 'connected';
          retryDelay = 1000;
          for (const client of subscribers) {
            client.connected();
          }
        } else if (recordLiveEvent(data)) {
          for (const client of subscribers) {
            client.receive(data);
          }
        }
      };
      socket.onclose = () => {
        if (connection !== socket) {
          return;
        }
        window.clearTimeout(handshakeTimeout);
        connection = null;
        retryConnection();
      };
    } catch {
      if (request === started) {
        retryConnection();
      }
    } finally {
      window.clearTimeout(requestTimeout);
      if (request === started) {
        request = null;
      }
    }
  }

  function start() {
    if (running) {
      return;
    }
    running = true;
    connect();
  }

  function stop() {
    running = false;
    state.value = 'idle';
    instance.value = '';
    window.clearTimeout(retry);
    window.clearTimeout(handshakeTimeout);
    request?.abort();
    const socket = connection;
    connection = null;
    socket?.close();
  }

  return { start, stop };
}

// Business views and the HUD observe the same authenticated socket and event IDs.
const transport = createTransport();

export function useCourseLive({ onEvent = () => {}, onReconnect = () => {} } = {}) {
  const event = ref(null);
  let hasConnected = false;
  const client = {
    connected() {
      if (hasConnected) {
        onReconnect();
      }
      hasConnected = true;
    },
    receive(frame) {
      event.value = frame;
      onEvent(frame);
    },
  };

  function start() {
    if (!subscribers.has(client)) {
      hasConnected = state.value === 'connected';
      subscribers.add(client);
      transport.start();
    }
  }

  function stop() {
    subscribers.delete(client);
    if (!subscribers.size) {
      transport.stop();
    }
  }

  return { state, instance, event, start, stop };
}
